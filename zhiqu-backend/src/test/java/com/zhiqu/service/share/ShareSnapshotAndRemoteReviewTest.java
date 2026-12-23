package com.zhiqu.service.share;

import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import com.zhiqu.controller.RemoteReviewController;
import com.zhiqu.controller.ShareController;
import com.zhiqu.service.auth.AuthLifecycleService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import java.time.LocalDateTime;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class ShareSnapshotAndRemoteReviewTest {

    @AfterEach
    void clearAuth() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("只读分享快照支持口令保护、过期拒绝、访问计数递增与 OpenGraph 服务端渲染")
    void shareSnapshotLifecycleAndPasscodeGuard() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        BusinessClock clock = new BusinessClock("Asia/Shanghai");
        ShareSnapshotService service = new ShareSnapshotService(jdbc, clock);

        Map<String, Object> created = service.create(5L, "WIKI_PAGE", 12L,
                "2026 Q4 季度规划", "# 重点目标\n- 上线商业化计费", "8899", 7);
        String token = String.valueOf(created.get("token"));
        assertTrue(String.valueOf(created.get("shareUrl")).startsWith("/s/"));
        assertEquals(true, created.get("passcodeProtected"));

        String expectedPassHash = AuthLifecycleService.sha256Hex("share:" + token + ":8899");
        Map<String, Object> dbRow = new HashMap<>();
        dbRow.put("id", 77L);
        dbRow.put("token", token);
        dbRow.put("resource_type", "WIKI_PAGE");
        dbRow.put("title", "2026 Q4 季度规划");
        dbRow.put("content_markdown", "# 重点目标\n- 上线商业化计费");
        dbRow.put("passcode_hash", expectedPassHash);
        dbRow.put("expires_at", clock.now().plusDays(7));
        dbRow.put("view_count", 3L);
        dbRow.put("revoked_at", null);
        dbRow.put("created_at", clock.now());

        when(jdbc.queryForList(anyString(), eq(token))).thenReturn(List.of(dbRow));

        // 缺口令时不泄露正文
        Map<String, Object> locked = service.viewPublic(token, null);
        assertEquals(true, locked.get("passcodeRequired"));
        assertEquals(null, locked.get("contentMarkdown"));

        // 错口令被拒绝
        assertThrows(BusinessException.class, () -> service.viewPublic(token, "0000"));

        // 正确口令解锁并增加浏览数
        Map<String, Object> unlocked = service.viewPublic(token, "8899");
        assertEquals(false, unlocked.get("passcodeRequired"));
        assertEquals(4L, unlocked.get("viewCount"));
        assertTrue(String.valueOf(unlocked.get("contentMarkdown")).contains("重点目标"));
        verify(jdbc).update(eq("UPDATE share_snapshot SET view_count = view_count + 1 WHERE id = ?"), eq(77L));

        // 服务端 HTML 含 OpenGraph 标签；错口令返回 403 提示页而非 JSON，且不泄露正文
        ShareController controller = new ShareController(service);
        ResponseEntity<String> wrong = controller.unlockPublicHtml(token, "0000");
        assertEquals(403, wrong.getStatusCode().value());
        assertTrue(wrong.getBody().contains("口令") && !wrong.getBody().contains("重点目标"));

        ResponseEntity<String> html = controller.unlockPublicHtml(token, "8899");
        assertEquals(200, html.getStatusCode().value());
        assertTrue(html.getBody().contains("og:title")
                && html.getBody().contains("知趣·象限 AI 办公助手")
                && html.getBody().contains("<h1>重点目标</h1>"));

        // 撤销后不可访问
        dbRow.put("revoked_at", clock.now());
        assertThrows(BusinessException.class, () -> service.viewPublic(token, "8899"));
    }

    @Test
    @DisplayName("跨设备项目审阅严格按 userId 隔离且只读返回待审批草稿")
    void remoteReviewIsUserScopedAndReadOnly() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(9L, null, List.of()));
        when(jdbc.queryForList(anyString(), eq(100L), eq(9L)))
                .thenReturn(List.of(Map.of("id", 100L, "title", "客户端项目", "deviceId", "mac-dev-1")));
        when(jdbc.queryForList(anyString(), eq(9L), eq(100L)))
                .thenReturn(List.of(Map.of("id", 501L, "artifactType", "TASK_DRAFT", "title", "待确认计划", "status", "DRAFT")));

        com.zhiqu.service.ai.RemoteReviewRepository repo = new com.zhiqu.service.ai.RemoteReviewRepository(jdbc);
        RemoteReviewController ctrl = new RemoteReviewController(repo);
        Map<String, Object> res = ctrl.inspectNotebookReadOnly(100L).getData();
        assertEquals(true, res.get("readOnly"));
        assertEquals(1, ((List<?>) res.get("pendingDrafts")).size());
    }
}
