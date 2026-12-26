package com.zhiqu.service.auth;

import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import com.zhiqu.entity.SysUser;
import com.zhiqu.mapper.SysUserMapper;
import com.zhiqu.service.analytics.ProductFunnelService;
import com.zhiqu.service.harness.AccessTokenService;
import com.zhiqu.service.support.DistributedStateStore;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class AuthLifecycleAndFunnelTest {

    @Test
    @DisplayName("密码重置防枚举、凭证哈希存储，确认重置后同步吊销全部个人访问令牌")
    void passwordResetFlowIsSecureAndRevokesTokens() {
        SysUserMapper users = mock(SysUserMapper.class);
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        AccessTokenService accessTokens = mock(AccessTokenService.class);
        DistributedStateStore store = new DistributedStateStore(null);
        BusinessClock clock = new BusinessClock("Asia/Shanghai");

        AuthLifecycleService svc = new AuthLifecycleService(
                users, jdbc, new BCryptPasswordEncoder(), accessTokens, store, clock,
                true, 15, "gh-client-123", "");

        // 不存在的账号与存在的账号返回完全一致的中性提示（防枚举）
        when(users.selectOne(any())).thenReturn(null);
        Map<String, Object> miss = svc.requestPasswordReset("ghost@example.com");
        assertEquals(true, miss.get("accepted"));

        SysUser u = new SysUser();
        u.setId(7L);
        u.setUsername("alice");
        u.setEmail("alice@example.com");
        u.setStatus(1);
        when(users.selectOne(any())).thenReturn(u);
        Map<String, Object> hit = svc.requestPasswordReset("alice@example.com");
        assertEquals(miss.get("message"), hit.get("message"));
        ArgumentCaptor<String> hashCap = ArgumentCaptor.forClass(String.class);
        verify(jdbc).update(anyString(), eq(7L), hashCap.capture(), eq("EMAIL"), any(LocalDateTime.class), any(LocalDateTime.class));
        assertEquals(64, hashCap.getValue().length(), "落库必须是 SHA-256 哈希而非明文凭证");

        // 确认重置：改密码 + 吊销 zqp_ 令牌
        String raw = "sample-reset-token-xyz";
        String expectedHash = AuthLifecycleService.sha256Hex(raw);
        when(jdbc.queryForList(anyString(), eq(expectedHash))).thenReturn(List.of(
                Map.of("id", 99L, "user_id", 7L, "expires_at", clock.now().plusMinutes(10))
        ));
        when(jdbc.update(anyString(), any(LocalDateTime.class), eq(99L))).thenReturn(1);
        when(users.changePassword(eq(7L), anyString())).thenReturn(1);

        Map<String, Object> confirmed = svc.confirmPasswordReset(raw, "NewPass123!");
        assertEquals(true, confirmed.get("reset"));
        verify(accessTokens).revokeAll(7L);

        // OAuth 授权地址与一次性 state 校验
        assertEquals(1, svc.enabledOAuthProviders().size());
        Map<String, Object> auth = svc.createOAuthAuthorizeUrl("github", "https://zhiqustudy.com/oauth/cb");
        assertTrue(String.valueOf(auth.get("authorizeUrl")).startsWith("https://github.com/login/oauth/authorize"));
        assertTrue(svc.verifyOAuthState("github", String.valueOf(auth.get("state"))));
        assertFalse(svc.verifyOAuthState("github", "forged-state"));

        // 防刷算术挑战
        Map<String, Object> ch = svc.issueChallenge();
        String q = String.valueOf(ch.get("question")); // "a + b = ?"
        String[] parts = q.replace("= ?", "").trim().split("\\+");
        String sum = String.valueOf(Integer.parseInt(parts[0].trim()) + Integer.parseInt(parts[1].trim()));
        assertTrue(svc.verifyChallenge(String.valueOf(ch.get("challengeId")), sum));
        assertFalse(svc.verifyChallenge(String.valueOf(ch.get("challengeId")), "99999"));
    }

    @Test
    @DisplayName("转化漏斗只接受白名单事件并使用可信注册队列计算激活率")
    void funnelEnforcesAllowlistAndCalculatesConversion() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        ProductFunnelService funnel = new ProductFunnelService(jdbc, new BusinessClock("Asia/Shanghai"));

        assertThrows(BusinessException.class, () -> funnel.record("arbitrary_event", "a".repeat(32), null, "web"));
        funnel.record("register", "a".repeat(64), 1L, "web");
        verify(jdbc).update(anyString(), eq("register"), eq("a".repeat(64)), eq(1L), eq("web"), any(LocalDateTime.class));

        when(jdbc.queryForList(anyString(), any(LocalDateTime.class))).thenReturn(List.of(
                Map.of("eventName", "register", "totalEvents", 100L, "uniqueActors", 100L),
                Map.of("eventName", "first_ai_message", "totalEvents", 65L, "uniqueActors", 42L)
        ));
        when(jdbc.queryForMap(anyString(), any(LocalDateTime.class), any(LocalDateTime.class))).thenReturn(
                Map.of("registrations", 10L, "firstMessages", 3L, "confirmedDrafts", 2L));
        Map<String, Object> report = funnel.report(30);
        assertEquals(30.0, report.get("registerToFirstMessageRate"));
        assertEquals(20.0, report.get("registerToDraftConfirmedRate24h"));
        assertEquals(100L, ((Map<?, ?>) report.get("uniqueActorsByStage")).get("register"));
    }
}
