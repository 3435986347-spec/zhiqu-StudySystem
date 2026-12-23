package com.zhiqu.service.outbox;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import com.zhiqu.security.rbac.DeclarativeRbacAspect;
import com.zhiqu.security.rbac.Permission;
import com.zhiqu.security.rbac.RequirePermission;
import com.zhiqu.security.rbac.WorkspaceContext;
import com.zhiqu.service.AdminGuard;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class OutboxAndRbacTest {

    @AfterEach
    void cleanup() {
        WorkspaceContext.clear();
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("Outbox 投递成功标记 PUBLISHED，异常失败按指数退避延后重试")
    void outboxPublishesAndBacksOffOnFailure() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        DomainOutboxService outbox = new DomainOutboxService(jdbc, new ObjectMapper(), new BusinessClock("Asia/Shanghai"), null);

        List<DomainOutboxService.OutboxEvent> received = new ArrayList<>();
        outbox.registerHandler("WIKI_UPDATED", received::add);
        outbox.registerHandler("FAIL_EVENT", ev -> { throw new RuntimeException("downstream down"); });

        when(jdbc.queryForList(anyString(), any(LocalDateTime.class), anyInt())).thenReturn(List.of(
                Map.of("id", 1L, "event_type", "WIKI_UPDATED", "aggregate_type", "WIKI", "aggregate_id", "12",
                        "user_id", 7L, "payload_json", "{\"pageId\":12}", "attempts", 0),
                Map.of("id", 2L, "event_type", "FAIL_EVENT", "aggregate_type", "TASK", "aggregate_id", "9",
                        "user_id", 7L, "payload_json", "{}", "attempts", 1)
        ));

        int published = outbox.dispatchBatch(10);
        assertEquals(1, published);
        assertEquals(1, received.size());
        verify(jdbc).update(eq("UPDATE domain_outbox_event SET status = 'PUBLISHED', published_at = ? WHERE id = ?"), any(LocalDateTime.class), eq(1L));
        verify(jdbc).update(eq("UPDATE domain_outbox_event SET attempts = ?, next_attempt_at = ? WHERE id = ?"), eq(2), any(LocalDateTime.class), eq(2L));
    }

    @Test
    @DisplayName("声明式 RBAC 切面准确校验平台管理员与 Workspace 角色权限矩阵")
    void declarativeRbacEnforcesWorkspaceAndAdminRoles() throws Exception {
        AdminGuard adminGuard = mock(AdminGuard.class);
        DeclarativeRbacAspect aspect = new DeclarativeRbacAspect(adminGuard);
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(5L, null, List.of()));

        RequirePermission writePerm = SampleEndpoint.class.getDeclaredMethod("writeDoc").getAnnotation(RequirePermission.class);
        RequirePermission adminPerm = SampleEndpoint.class.getDeclaredMethod("adminOp").getAnnotation(RequirePermission.class);

        // VIEWER 无写权限
        WorkspaceContext.set(new WorkspaceContext.Snapshot(100L, 5L, "VIEWER", false));
        assertThrows(BusinessException.class, () -> aspect.enforce(writePerm));

        // EDITOR 具备写权限
        WorkspaceContext.set(new WorkspaceContext.Snapshot(100L, 5L, "EDITOR", false));
        assertDoesNotThrow(() -> aspect.enforce(writePerm));

        // 平台管理员走 AdminGuard
        aspect.enforce(adminPerm);
        verify(adminGuard).requireAdmin(5L);
    }

    static class SampleEndpoint {
        @RequirePermission(Permission.WORKSPACE_WRITE)
        void writeDoc() {}

        @RequirePermission(Permission.PLATFORM_ADMIN)
        void adminOp() {}
    }
}
