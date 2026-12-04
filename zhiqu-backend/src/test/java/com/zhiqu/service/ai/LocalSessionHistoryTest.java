package com.zhiqu.service.ai;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.NodeRunner;
import com.zhiqu.common.BusinessException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class LocalSessionHistoryTest {
    @TempDir Path dir;
    private final ObjectMapper json = new ObjectMapper();
    private static final Path CLI = Path.of("../zhiqu-cli").toAbsolutePath().normalize();

    private LocalSessionHistory service(String node) {
        return new LocalSessionHistory(new JsCodeAgent(null, null, null, json, node, CLI.toString()), json);
    }

    private Path fixture() throws Exception {
        Path root = Files.createDirectories(dir.resolve("project")).toRealPath();
        Path records = Files.createDirectories(root.resolve(".zhiqu/sessions"));
        Files.writeString(records.resolve("chosen.jsonl"), "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"one\"}}\n");
        Files.writeString(records.resolve("other.jsonl"), "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"two\"}}\n");
        Files.writeString(root.resolve(".zhiqu/setup.json"), "{\"version\":1,\"lastSessionId\":\"chosen\",\"sessions\":[{\"id\":\"chosen\",\"title\":\"one\"},{\"id\":\"other\",\"title\":\"two\"}]}");
        Files.writeString(root.resolve("source.txt"), "project source");
        return root;
    }

    @Test void 实际Node辅助进程只删除指定记录并更新索引() throws Exception {
        Path root = fixture();
        assertEquals(Map.of("deleted", "chosen"), service(NodeRunner.findNode()).delete(root, "chosen"));
        assertFalse(Files.exists(root.resolve(".zhiqu/sessions/chosen.jsonl")));
        assertTrue(Files.exists(root.resolve(".zhiqu/sessions/other.jsonl")));
        assertEquals("project source", Files.readString(root.resolve("source.txt")));
        var index = json.readTree(root.resolve(".zhiqu/setup.json").toFile());
        assertEquals("other", index.path("lastSessionId").asText());
        assertEquals(1, index.path("sessions").size());
    }

    @Test void 活进程锁拒删且不会改动记录() throws Exception {
        Path root = fixture();
        Files.writeString(root.resolve(".zhiqu/sessions/chosen.turn.lock"), "{\"pid\":" + ProcessHandle.current().pid() + ",\"who\":\"cli\"}");
        assertThrows(BusinessException.class, () -> service(NodeRunner.findNode()).delete(root, "chosen"));
        assertTrue(Files.exists(root.resolve(".zhiqu/sessions/chosen.jsonl")));
        assertTrue(Files.readString(root.resolve(".zhiqu/setup.json")).contains("chosen"));
    }

    @Test void 无Node或无效ID失败关闭且不触碰文件() throws Exception {
        Path root = fixture();
        LocalSessionHistory unavailable = service(dir.resolve("missing-node").toString());
        assertThrows(BusinessException.class, () -> unavailable.delete(root, "chosen"));
        assertThrows(BusinessException.class, () -> service(NodeRunner.findNode()).delete(root, "../source"));
        assertTrue(Files.exists(root.resolve(".zhiqu/sessions/chosen.jsonl")));
        assertEquals("project source", Files.readString(root.resolve("source.txt")));
    }

    @Test void 辅助进程错误或答非所问不能假报成功() throws Exception {
        Path root = fixture();
        Path scripts = Files.createDirectories(dir.resolve("helper"));
        Path host = Files.writeString(scripts.resolve("code-host.js"), "");
        JsCodeAgent agent = mock(JsCodeAgent.class);
        when(agent.hostScript()).thenReturn(host);
        String node = new JsCodeAgent(null, null, null, json, NodeRunner.findNode(), CLI.toString()).nodeBinary();
        when(agent.nodeBinary()).thenReturn(node);
        LocalSessionHistory helper = new LocalSessionHistory(agent, json);
        for (String reply : new String[] {"{\"deleted\":\"other\"}", "{\"error\":\"record is busy\"}", "{}"}) {
            Files.writeString(scripts.resolve("session-history.js"), "process.stdin.resume();process.stdin.on('end',()=>process.stdout.write(" + json.writeValueAsString(reply) + "));");
            assertThrows(BusinessException.class, () -> helper.delete(root, "chosen"));
            assertTrue(Files.exists(root.resolve(".zhiqu/sessions/chosen.jsonl")));
        }
    }
}
