package com.zhiqu.service.share;

import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import com.zhiqu.service.auth.AuthLifecycleService;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.security.SecureRandom;
import java.time.LocalDateTime;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 可控对外只读分享快照服务：将 Wiki 页面、AI 产物文档或计划快照生成带口令/有效期的短链，
 * 与用户主加密表完全解耦，支持随时吊销，并自带品牌转化落款（PLG 增长触点）。
 */
@Service
public class ShareSnapshotService {

    private static final Set<String> ALLOWED_TYPES = Set.of("WIKI_PAGE", "ARTIFACT", "PLAN");
    private static final int MAX_CONTENT_CHARS = 200_000;
    private static final SecureRandom RANDOM = new SecureRandom();

    private final JdbcTemplate jdbc;
    private final BusinessClock clock;

    public ShareSnapshotService(JdbcTemplate jdbc, BusinessClock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    public Map<String, Object> create(Long userId, String resourceType, Long resourceId,
                                      String title, String contentMarkdown, String passcode, Integer expiresInDays) {
        String type = resourceType == null || resourceType.isBlank()
                ? "WIKI_PAGE" : resourceType.trim().toUpperCase(Locale.ROOT);
        if (!ALLOWED_TYPES.contains(type)) {
            throw new BusinessException("不支持的分享资源类型：" + type);
        }
        if (title == null || title.isBlank()) {
            throw new BusinessException("分享标题不能为空");
        }
        if (contentMarkdown == null || contentMarkdown.isBlank()) {
            throw new BusinessException("分享内容不能为空");
        }
        String safeTitle = title.trim().length() > 200 ? title.trim().substring(0, 200) : title.trim();
        String safeBody = contentMarkdown.length() > MAX_CONTENT_CHARS
                ? contentMarkdown.substring(0, MAX_CONTENT_CHARS) : contentMarkdown;
        String token = randomToken();
        String passHash = passcode != null && !passcode.isBlank()
                ? AuthLifecycleService.sha256Hex("share:" + token + ":" + passcode.trim()) : null;
        LocalDateTime now = clock.now();
        LocalDateTime expiresAt = (expiresInDays != null && expiresInDays > 0)
                ? now.plusDays(Math.min(365, expiresInDays)) : null;

        jdbc.update("INSERT INTO share_snapshot(token, user_id, resource_type, resource_id, title, content_markdown, "
                        + "passcode_hash, expires_at, view_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
                token, userId, type, resourceId, safeTitle, safeBody, passHash, expiresAt, now);

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("token", token);
        out.put("shareUrl", "/s/" + token);
        out.put("apiUrl", "/api/public/shares/" + token);
        out.put("title", safeTitle);
        out.put("resourceType", type);
        out.put("passcodeProtected", passHash != null);
        out.put("expiresAt", expiresAt);
        return out;
    }

    public List<Map<String, Object>> listMine(Long userId) {
        return jdbc.queryForList(
                "SELECT token, resource_type AS resourceType, resource_id AS resourceId, title, "
                        + "CASE WHEN passcode_hash IS NOT NULL THEN 1 ELSE 0 END AS passcodeProtected, "
                        + "expires_at AS expiresAt, view_count AS viewCount, revoked_at AS revokedAt, created_at AS createdAt "
                        + "FROM share_snapshot WHERE user_id = ? ORDER BY created_at DESC LIMIT 100",
                userId);
    }

    public Map<String, Object> revoke(Long userId, String token) {
        int rows = jdbc.update(
                "UPDATE share_snapshot SET revoked_at = ? WHERE token = ? AND user_id = ? AND revoked_at IS NULL",
                clock.now(), token, userId);
        if (rows == 0) {
            throw new BusinessException("分享链接不存在或已失效");
        }
        return Map.of("revoked", true, "token", token);
    }

    public Map<String, Object> viewPublic(String token, String passcode) {
        if (token == null || token.isBlank()) {
            throw new BusinessException("无效的分享链接");
        }
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, token, resource_type, title, content_markdown, passcode_hash, expires_at, view_count, revoked_at, created_at "
                        + "FROM share_snapshot WHERE token = ? LIMIT 1",
                token.trim());
        if (rows.isEmpty()) {
            throw new BusinessException("分享链接不存在");
        }
        Map<String, Object> row = rows.get(0);
        if (row.get("revoked_at") != null) {
            throw new BusinessException("该分享链接已被作者撤销");
        }
        LocalDateTime expiresAt = (LocalDateTime) row.get("expires_at");
        if (expiresAt != null && expiresAt.isBefore(clock.now())) {
            throw new BusinessException("该分享链接已过期");
        }
        String storedHash = (String) row.get("passcode_hash");
        if (storedHash != null && !storedHash.isBlank()) {
            if (passcode == null || passcode.isBlank()) {
                Map<String, Object> locked = new LinkedHashMap<>();
                locked.put("passcodeRequired", true);
                locked.put("title", row.get("title"));
                locked.put("resourceType", row.get("resource_type"));
                return locked;
            }
            String providedHash = AuthLifecycleService.sha256Hex("share:" + token.trim() + ":" + passcode.trim());
            if (!storedHash.equals(providedHash)) {
                throw new BusinessException("访问口令不正确");
            }
        }
        Long id = ((Number) row.get("id")).longValue();
        jdbc.update("UPDATE share_snapshot SET view_count = view_count + 1 WHERE id = ?", id);
        long views = ((Number) row.get("view_count")).longValue() + 1L;

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("passcodeRequired", false);
        out.put("token", row.get("token"));
        out.put("resourceType", row.get("resource_type"));
        out.put("title", row.get("title"));
        out.put("contentMarkdown", row.get("content_markdown"));
        out.put("viewCount", views);
        out.put("createdAt", row.get("created_at"));
        out.put("brand", "知趣·象限 AI 办公助手");
        return out;
    }

    private static String randomToken() {
        byte[] buf = new byte[18];
        RANDOM.nextBytes(buf);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(buf);
    }
}
