package com.zhiqu.controller;

import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.harness.HarnessRemoteTools;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 远程 Streamable HTTP MCP 服务端点（{@code POST /api/harness/mcp}）：
 * 复用 {@code zqp_} 个人访问令牌（仅 HARNESS 作用域可达，DESKTOP_CODE 令牌被 {@code HarnessPaths} 拒绝），
 * 暴露与 {@code zhiqu mcp}（stdio）一致的 8 个工具及草稿确认安全纪律，方便网页端 Claude / 自动化平台远程接入。
 */
@RestController
@RequestMapping("/api/harness")
public class RemoteMcpController {

    public static final String PROTOCOL_VERSION = "2025-06-18";
    public static final Set<String> EXPOSED_TOOLS = Set.of(
            "search_wiki", "read_wiki_page", "create_wiki_patch",
            "list_tasks", "update_task_status", com.zhiqu.service.ai.StudyPlanTool.NAME,
            "read_memory", "propose_memory"
    );
    private static final Set<String> READ_ONLY = Set.of("search_wiki", "read_wiki_page", "list_tasks", "read_memory");
    private static final Set<String> DIRECT_WRITE = Set.of("update_task_status");

    private final HarnessRemoteTools remoteTools;

    public RemoteMcpController(HarnessRemoteTools remoteTools) {
        this.remoteTools = remoteTools;
    }

    @PostMapping(value = "/mcp", consumes = MediaType.APPLICATION_JSON_VALUE, produces = MediaType.APPLICATION_JSON_VALUE)
    public Map<String, Object> handleRpc(@RequestBody Map<String, Object> request) {
        Object id = request == null ? null : request.get("id");
        if (request == null || !"2.0".equals(request.get("jsonrpc")) || !(request.get("method") instanceof String method)) {
            return rpcError(id, -32600, "Invalid Request");
        }
        Long userId = SecurityUtils.getCurrentUserId();
        @SuppressWarnings("unchecked")
        Map<String, Object> params = request.get("params") instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();

        return switch (method) {
            case "initialize" -> rpcOk(id, Map.of(
                    "protocolVersion", PROTOCOL_VERSION,
                    "capabilities", Map.of("tools", Map.of("listChanged", false)),
                    "serverInfo", Map.of("name", "zhiqu-remote-mcp", "title", "知趣·象限远程 MCP", "version", "1.0.0"),
                    "instructions", "知趣·象限远程办公 MCP：写 Wiki、建计划和长期记忆仅生成草稿，需用户在应用内确认。"
            ));
            case "ping" -> rpcOk(id, Map.of());
            case "tools/list" -> rpcOk(id, Map.of("tools", buildToolDescriptors()));
            case "tools/call" -> handleToolCall(id, userId, params);
            default -> rpcError(id, -32601, "Method not found: " + method);
        };
    }

    private List<Map<String, Object>> buildToolDescriptors() {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> raw : remoteTools.tools()) {
            @SuppressWarnings("unchecked")
            Map<String, Object> fn = raw.get("function") instanceof Map<?, ?> m ? (Map<String, Object>) m : raw;
            String name = String.valueOf(fn.get("name"));
            if (!EXPOSED_TOOLS.contains(name)) {
                continue;
            }
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("name", name);
            item.put("description", fn.getOrDefault("description", ""));
            item.put("inputSchema", fn.getOrDefault("parameters", Map.of("type", "object", "properties", Map.of())));
            item.put("annotations", Map.of(
                    "readOnlyHint", READ_ONLY.contains(name),
                    "destructiveHint", DIRECT_WRITE.contains(name),
                    "openWorldHint", false
            ));
            out.add(item);
        }
        return out;
    }

    private Map<String, Object> handleToolCall(Object id, Long userId, Map<String, Object> params) {
        String name = params.get("name") == null ? "" : String.valueOf(params.get("name"));
        if (!EXPOSED_TOOLS.contains(name)) {
            return toolText(id, "没有这个远程工具：" + name, true);
        }
        @SuppressWarnings("unchecked")
        Map<String, Object> args = params.get("arguments") instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
        String sessionId = params.get("sessionId") == null ? "remote-mcp-" + userId : String.valueOf(params.get("sessionId"));
        try {
            Map<String, Object> res = remoteTools.call(userId, sessionId, name, args);
            String content = res == null || res.get("content") == null ? "" : String.valueOf(res.get("content"));
            return toolText(id, content, false);
        } catch (Exception e) {
            return toolText(id, "调用失败：" + e.getMessage(), true);
        }
    }

    private static Map<String, Object> rpcOk(Object id, Object result) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("jsonrpc", "2.0");
        out.put("id", id);
        out.put("result", result);
        return out;
    }

    private static Map<String, Object> rpcError(Object id, int code, String message) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("jsonrpc", "2.0");
        out.put("id", id);
        out.put("error", Map.of("code", code, "message", message));
        return out;
    }

    private static Map<String, Object> toolText(Object id, String text, boolean isError) {
        return rpcOk(id, Map.of(
                "content", List.of(Map.of("type", "text", "text", text)),
                "isError", isError
        ));
    }
}
