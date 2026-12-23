package com.zhiqu.service.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 四端宿主协议一致性契约守卫：确保 code-host.js、Java JsCodeAgent、macOS LocalAgent.swift、
 * Windows LocalAgent.cs 均对齐 conformance/code-host-protocol.schema.json 中的消息类型定义。
 */
class CodeHostProtocolConformanceTest {

    @Test
    @DisplayName("四端宿主（JS / Java / macOS Swift / Windows C#）与共享协议 Schema 一致")
    void allFourHostsConformToProtocolSchema() throws Exception {
        Path root = Path.of("..");
        Path schemaPath = root.resolve("conformance/code-host-protocol.schema.json");
        assertTrue(Files.isRegularFile(schemaPath), "缺少共享宿主协议 Schema");
        JsonNode schema = new ObjectMapper().readTree(Files.readString(schemaPath, StandardCharsets.UTF_8));
        assertEquals("1.0", schema.path("version").asText());

        String jsHost = Files.readString(root.resolve("zhiqu-cli/src/host/code-host.js"), StandardCharsets.UTF_8);
        String javaHost = Files.readString(Path.of("src/main/java/com/zhiqu/service/ai/JsCodeAgent.java"), StandardCharsets.UTF_8)
                + "\n" + Files.readString(Path.of("src/main/java/com/zhiqu/service/ai/DecisionPort.java"), StandardCharsets.UTF_8);
        String swiftHost = Files.readString(root.resolve("deploy/desktop/macos-shell/LocalAgent.swift"), StandardCharsets.UTF_8);
        String csharpHost = Files.readString(root.resolve("deploy/desktop/windows-shell/LocalAgent.cs"), StandardCharsets.UTF_8);

        for (JsonNode n : schema.path("inboundTypes")) {
            String type = n.asText();
            assertTrue(jsHost.contains("'" + type + "'"), "code-host.js 缺少入站消息类型：" + type);
        }
        for (JsonNode n : schema.path("outboundTypes")) {
            String type = n.asText();
            assertTrue(jsHost.contains("'" + type + "'"), "code-host.js 缺少出站消息类型：" + type);
        }
        for (JsonNode n : schema.path("desktopShellOutboundTypes")) {
            String type = n.asText();
            assertTrue(swiftHost.contains("\"" + type + "\""), "LocalAgent.swift 缺少出站消息处理：" + type);
            assertTrue(csharpHost.contains("\"" + type + "\""), "LocalAgent.cs 缺少出站消息处理：" + type);
        }
        for (JsonNode n : schema.path("desktopShellInboundTypes")) {
            String type = n.asText();
            assertTrue(swiftHost.contains("\"" + type + "\""), "LocalAgent.swift 缺少入站消息发送：" + type);
            assertTrue(csharpHost.contains("\"" + type + "\""), "LocalAgent.cs 缺少入站消息发送：" + type);
        }
        for (String javaRequired : new String[]{"run", "say", "event", "error", "exec_result", "tool_result", "question_result"}) {
            assertTrue(javaHost.contains("\"" + javaRequired + "\""), "JsCodeAgent.java 缺少消息类型：" + javaRequired);
        }
    }
}
