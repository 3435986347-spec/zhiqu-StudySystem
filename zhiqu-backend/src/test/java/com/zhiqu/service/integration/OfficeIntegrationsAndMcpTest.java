package com.zhiqu.service.integration;

import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import com.zhiqu.controller.RemoteMcpController;
import com.zhiqu.entity.StudyTask;
import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.harness.HarnessPaths;
import com.zhiqu.service.harness.HarnessRemoteTools;
import com.zhiqu.service.notification.ChannelEndpoints;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class OfficeIntegrationsAndMcpTest {

    @AfterEach
    void clearSecurity() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("RFC 5545 日历 .ics 导出与导入草稿往返正确（含转义与多行折叠）")
    void icsExportAndImportRoundtrip() {
        CalendarIcsService svc = new CalendarIcsService(mock(JdbcTemplate.class), new BusinessClock("Asia/Shanghai"));
        StudyTask task = new StudyTask();
        task.setId(42L);
        task.setTitle("季度复盘, 确认 OKR");
        task.setDescription("整理 Q4 重点交付;\n核对指标");
        task.setQuadrant(1);
        task.setStartTime(LocalDateTime.of(2026, 12, 25, 10, 0));
        task.setDeadline(LocalDateTime.of(2026, 12, 25, 11, 30));

        String ics = svc.renderTasksIcs(List.of(task), "知趣办公日程");
        assertTrue(ics.contains("BEGIN:VCALENDAR"));
        assertTrue(ics.contains("SUMMARY:季度复盘\\, 确认 OKR"));
        assertTrue(ics.contains("CATEGORIES:Q1"));

        List<Map<String, Object>> drafts = svc.parseIcsToTaskDrafts(ics);
        assertEquals(1, drafts.size());
        assertEquals("季度复盘, 确认 OKR", drafts.get(0).get("title"));
        assertEquals(true, drafts.get(0).get("draftOnly"));
        assertTrue(String.valueOf(drafts.get(0).get("description")).contains("核对指标"));
    }

    @Test
    @DisplayName("飞书与钉钉 Webhook 严格白名单拦截内网、仿冒域名与非法路径")
    void feishuAndDingTalkWhitelistsBlockSsrf() {
        assertDoesNotThrow(() -> ChannelEndpoints.requireFeishuWebhook("https://open.feishu.cn/open-apis/bot/v2/hook/abc123"));
        assertDoesNotThrow(() -> ChannelEndpoints.requireDingTalkWebhook("https://oapi.dingtalk.com/robot/send?access_token=xyz"));

        assertThrows(BusinessException.class, () -> ChannelEndpoints.requireFeishuWebhook("http://127.0.0.1:8001/open-apis/bot/v2/hook/x"));
        assertThrows(BusinessException.class, () -> ChannelEndpoints.requireFeishuWebhook("https://open.feishu.cn.evil.com/open-apis/bot/v2/hook/x"));
        assertThrows(BusinessException.class, () -> ChannelEndpoints.requireDingTalkWebhook("https://oapi.dingtalk.com/other/path"));
    }

    @Test
    @DisplayName("Web Push 端点校验只放行公网 HTTPS，拒绝回环/内网地址")
    void webPushRejectsLoopbackAndHttp() {
        assertDoesNotThrow(() -> WebPushSubscriptionService.validatePushEndpoint("https://fcm.googleapis.com/fcm/send/abc"));
        assertThrows(BusinessException.class, () -> WebPushSubscriptionService.validatePushEndpoint("http://fcm.googleapis.com/fcm/send/abc"));
        assertThrows(BusinessException.class, () -> WebPushSubscriptionService.validatePushEndpoint("https://localhost/push"));
        assertThrows(BusinessException.class, () -> WebPushSubscriptionService.validatePushEndpoint("https://127.0.0.1/push"));
    }

    @Test
    @DisplayName("远程 HTTP MCP 端点遵循白名单工具集且仅放行 HARNESS 作用域令牌")
    void remoteMcpHandlesRpcAndScope() {
        assertTrue(HarnessPaths.allowsScope("HARNESS", "POST", "/api/harness/mcp"));
        assertFalse(HarnessPaths.allowsScope("DESKTOP_CODE", "POST", "/api/harness/mcp"));

        HarnessRemoteTools tools = mock(HarnessRemoteTools.class);
        when(tools.tools()).thenReturn(List.of(
                Map.of("type", "function", "function", Map.of("name", "search_wiki", "description", "搜知识库")),
                Map.of("type", "function", "function", Map.of("name", "internal_secret_tool", "description", "不应暴露"))
        ));
        when(tools.call(7L, "remote-mcp-7", "search_wiki", Map.of("query", "Q4"))).thenReturn(Map.of("content", "找到 2 页"));

        SecurityContextHolder.getContext().setAuthentication(
                new UsernamePasswordAuthenticationToken(7L, null, List.of()));
        RemoteMcpController mcp = new RemoteMcpController(tools);

        Map<String, Object> init = mcp.handleRpc(Map.of("jsonrpc", "2.0", "id", 1, "method", "initialize"));
        @SuppressWarnings("unchecked")
        Map<String, Object> initRes = (Map<String, Object>) init.get("result");
        assertEquals(RemoteMcpController.PROTOCOL_VERSION, initRes.get("protocolVersion"));

        Map<String, Object> list = mcp.handleRpc(Map.of("jsonrpc", "2.0", "id", 2, "method", "tools/list"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> exposed = (List<Map<String, Object>>) ((Map<?, ?>) list.get("result")).get("tools");
        assertEquals(1, exposed.size());
        assertEquals("search_wiki", exposed.get(0).get("name"));

        Map<String, Object> call = mcp.handleRpc(Map.of("jsonrpc", "2.0", "id", 3, "method", "tools/call",
                "params", Map.of("name", "search_wiki", "arguments", Map.of("query", "Q4"))));
        assertTrue(call.toString().contains("找到 2 页"));
    }
}
