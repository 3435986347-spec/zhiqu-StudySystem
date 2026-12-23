package com.zhiqu.service.auth;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import com.zhiqu.common.PasswordRules;
import com.zhiqu.entity.SysUser;
import com.zhiqu.mapper.SysUserMapper;
import com.zhiqu.service.harness.AccessTokenService;
import com.zhiqu.service.support.DistributedStateStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 账号生命周期增强服务：自助找回密码（哈希落库、防枚举、重置后吊销全量 JWT 与 zqp_）、
 * 可插拔 OAuth 授权状态管理，以及轻量注册防刷挑战。
 */
@Service
public class AuthLifecycleService {

    private static final Logger log = LoggerFactory.getLogger(AuthLifecycleService.class);
    private static final SecureRandom RANDOM = new SecureRandom();

    private final SysUserMapper userMapper;
    private final JdbcTemplate jdbc;
    private final PasswordEncoder passwordEncoder;
    private final AccessTokenService accessTokenService;
    private final DistributedStateStore stateStore;
    private final BusinessClock clock;
    private final boolean challengeEnabled;
    private final int resetTtlMinutes;
    private final String githubClientId;
    private final String feishuAppId;

    public AuthLifecycleService(SysUserMapper userMapper,
                                JdbcTemplate jdbc,
                                PasswordEncoder passwordEncoder,
                                AccessTokenService accessTokenService,
                                DistributedStateStore stateStore,
                                BusinessClock clock,
                                @Value("${app.auth.challenge-enabled:false}") boolean challengeEnabled,
                                @Value("${app.auth.reset-ttl-minutes:15}") int resetTtlMinutes,
                                @Value("${app.auth.oauth.github-client-id:}") String githubClientId,
                                @Value("${app.auth.oauth.feishu-app-id:}") String feishuAppId) {
        this.userMapper = userMapper;
        this.jdbc = jdbc;
        this.passwordEncoder = passwordEncoder;
        this.accessTokenService = accessTokenService;
        this.stateStore = stateStore;
        this.clock = clock;
        this.challengeEnabled = challengeEnabled;
        this.resetTtlMinutes = Math.max(5, Math.min(60, resetTtlMinutes));
        this.githubClientId = githubClientId == null ? "" : githubClientId.trim();
        this.feishuAppId = feishuAppId == null ? "" : feishuAppId.trim();
    }

    /**
     * 申请自助密码重置。无论用户名/邮箱是否存在，返回文案始终一致，防止枚举注册账号。
     */
    public Map<String, Object> requestPasswordReset(String account) {
        if (account == null || account.isBlank()) {
            throw new BusinessException("请填写用户名或已绑定邮箱");
        }
        String trimmed = account.trim();
        SysUser user = userMapper.selectOne(new LambdaQueryWrapper<SysUser>()
                .eq(SysUser::getUsername, trimmed)
                .or()
                .eq(SysUser::getEmail, trimmed)
                .last("LIMIT 1"));
        if (user != null && (user.getStatus() == null || user.getStatus() != 0)) {
            String rawToken = randomToken(32);
            String hash = sha256Hex(rawToken);
            LocalDateTime now = clock.now();
            LocalDateTime expires = now.plusMinutes(resetTtlMinutes);
            jdbc.update("INSERT INTO password_reset_token(user_id, token_hash, channel, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
                    user.getId(), hash, user.getEmail() != null && !user.getEmail().isBlank() ? "EMAIL" : "MANUAL", expires, now);
            log.info("已为用户 {} 生成一次性密码重置凭证（有效期 {} 分钟，渠道={}）",
                    user.getId(), resetTtlMinutes, user.getEmail() != null ? "EMAIL" : "MANUAL");
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("accepted", true);
        out.put("expiresInMinutes", resetTtlMinutes);
        out.put("message", "如果该账号存在且状态正常，重置链接/验证码已发送，请在 " + resetTtlMinutes + " 分钟内完成密码重置");
        return out;
    }

    @Transactional
    public Map<String, Object> confirmPasswordReset(String rawToken, String newPassword) {
        if (rawToken == null || rawToken.isBlank()) {
            throw new BusinessException("重置凭证不能为空");
        }
        PasswordRules.requireStorable(newPassword);
        String hash = sha256Hex(rawToken.trim());
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, user_id, expires_at, used_at FROM password_reset_token WHERE token_hash = ? LIMIT 1",
                hash);
        if (rows.isEmpty()) {
            throw new BusinessException("重置凭证无效或已失效，请重新申请");
        }
        Map<String, Object> row = rows.get(0);
        if (row.get("used_at") != null) {
            throw new BusinessException("该重置凭证已使用，请重新申请");
        }
        LocalDateTime expiresAt = (LocalDateTime) row.get("expires_at");
        LocalDateTime now = clock.now();
        if (expiresAt == null || expiresAt.isBefore(now)) {
            throw new BusinessException("重置凭证已过期，请重新申请");
        }
        Long tokenId = ((Number) row.get("id")).longValue();
        Long userId = ((Number) row.get("user_id")).longValue();
        int marked = jdbc.update("UPDATE password_reset_token SET used_at = ? WHERE id = ? AND used_at IS NULL", now, tokenId);
        if (marked != 1) {
            throw new BusinessException("该重置凭证已使用，请重新申请");
        }
        if (userMapper.changePassword(userId, passwordEncoder.encode(newPassword)) != 1) {
            throw new BusinessException("账号不存在或状态异常，无法重置密码");
        }
        accessTokenService.revokeAll(userId);
        return Map.of("reset", true, "message", "密码已重置，所有旧设备登录与个人访问令牌已失效，请使用新密码登录");
    }

    public List<Map<String, Object>> enabledOAuthProviders() {
        List<Map<String, Object>> providers = new ArrayList<>();
        if (!githubClientId.isEmpty()) {
            providers.add(Map.of("id", "github", "name", "GitHub"));
        }
        if (!feishuAppId.isEmpty()) {
            providers.add(Map.of("id", "feishu", "name", "飞书"));
        }
        return providers;
    }

    public Map<String, Object> createOAuthAuthorizeUrl(String provider, String redirectUri) {
        String p = provider == null ? "" : provider.trim().toLowerCase(Locale.ROOT);
        if (redirectUri == null || redirectUri.isBlank()) {
            throw new BusinessException("缺少 OAuth 回调地址");
        }
        String state = randomToken(24);
        stateStore.putIfAbsent("oauth:state:" + p + ":" + state, "1", Duration.ofMinutes(10));
        String encodedRedirect = URLEncoder.encode(redirectUri.trim(), StandardCharsets.UTF_8);
        String url;
        if ("github".equals(p) && !githubClientId.isEmpty()) {
            url = "https://github.com/login/oauth/authorize?client_id=" + URLEncoder.encode(githubClientId, StandardCharsets.UTF_8)
                    + "&redirect_uri=" + encodedRedirect + "&scope=read:user%20user:email&state=" + state;
        } else if ("feishu".equals(p) && !feishuAppId.isEmpty()) {
            url = "https://open.feishu.cn/open-apis/authen/v1/authorize?app_id=" + URLEncoder.encode(feishuAppId, StandardCharsets.UTF_8)
                    + "&redirect_uri=" + encodedRedirect + "&state=" + state;
        } else {
            throw new BusinessException("当前服务未开启「" + p + "」第三方登录");
        }
        return Map.of("provider", p, "state", state, "authorizeUrl", url);
    }

    public boolean verifyOAuthState(String provider, String state) {
        if (provider == null || state == null || state.isBlank()) {
            return false;
        }
        String key = "oauth:state:" + provider.trim().toLowerCase(Locale.ROOT) + ":" + state.trim();
        return "1".equals(stateStore.get(key));
    }

    public Map<String, Object> issueChallenge() {
        int a = 3 + RANDOM.nextInt(15);
        int b = 2 + RANDOM.nextInt(12);
        String id = randomToken(16);
        stateStore.putIfAbsent("auth:challenge:" + id, String.valueOf(a + b), Duration.ofMinutes(5));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("enabled", challengeEnabled);
        out.put("challengeId", id);
        out.put("question", a + " + " + b + " = ?");
        out.put("expiresInSeconds", 300);
        return out;
    }

    public boolean verifyChallenge(String challengeId, String answer) {
        if (!challengeEnabled) {
            return true;
        }
        if (challengeId == null || challengeId.isBlank() || answer == null || answer.isBlank()) {
            return false;
        }
        String expected = stateStore.get("auth:challenge:" + challengeId.trim());
        return expected != null && expected.equals(answer.trim());
    }

    public static String sha256Hex(String raw) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(md.digest(raw.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String randomToken(int bytes) {
        byte[] buf = new byte[bytes];
        RANDOM.nextBytes(buf);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(buf);
    }
}
