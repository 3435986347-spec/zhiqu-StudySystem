package com.zhiqu.service.workspace;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class LocalSessionIndexTest {
    @TempDir
    Path root;

    @Test
    @DisplayName("只读这个文件夹的会话索引：标题、新的在前；坏 id 丢掉；没有索引就是空的")
    void 读索引() throws Exception {
        assertTrue(LocalSessionIndex.read(root).isEmpty());
        Path dir = root.resolve(".zhiqu");
        Files.createDirectories(dir);
        Files.writeString(dir.resolve("setup.json"), """
                {"version":1,"sessions":[
                  {"id":"20261203-120000-ab","title":"命令行里的一段","updatedAt":"2026-12-03T01:00:00Z","messages":4},
                  {"id":"../escape","title":"不该出现","updatedAt":"2026-12-03T03:00:00Z"},
                  {"id":"app-12","title":"应用里的对话","updatedAt":"2026-12-03T02:00:00Z","messages":2}
                ]}
                """);
        List<Map<String, Object>> rows = LocalSessionIndex.read(root);
        assertEquals(List.of("app-12", "20261203-120000-ab"), rows.stream().map(r -> r.get("id")).toList());
        assertEquals("应用里的对话", rows.get(0).get("title"));
        assertEquals(4, rows.get(1).get("messages"));
    }

    @Test
    @DisplayName("索引里没有的记录文件也列出来：标题用第一句用户的话")
    void 找回没有进索引的对话() throws Exception {
        Path sessions = root.resolve(".zhiqu").resolve("sessions");
        Files.createDirectories(sessions);
        Files.writeString(sessions.resolve("old-1.jsonl"), """
                {"type":"message","message":{"role":"user","content":"把月考讲评整理一下"}}
                {"type":"message","message":{"role":"assistant","content":"好"}}
                """);
        List<Map<String, Object>> rows = LocalSessionIndex.read(root);
        assertEquals(1, rows.size());
        assertEquals("old-1", rows.get(0).get("id"));
        assertEquals("把月考讲评整理一下", rows.get(0).get("title"));
    }

    @Test
    @DisplayName("没有人说过话的记录不列：空文件、只有系统塞进来的话、索引里没标题也没条数")
    void 空的未命名不列() throws Exception {
        Path dir = root.resolve(".zhiqu");
        Path sessions = dir.resolve("sessions");
        Files.createDirectories(sessions);
        Files.writeString(dir.resolve("setup.json"), """
                {"version":1,"sessions":[
                  {"id":"blank","title":"","updatedAt":"2026-12-04T03:00:00Z","messages":0},
                  {"id":"named","title":"有名字但还没说话","updatedAt":"2026-12-04T02:00:00Z","messages":0}
                ]}
                """);
        Files.writeString(sessions.resolve("empty-1.jsonl"), "");
        Files.writeString(sessions.resolve("sys-1.jsonl"), """
                {"type":"message","origin":"system","message":{"role":"user","content":"系统塞进来的"}}
                """);
        List<Map<String, Object>> rows = LocalSessionIndex.read(root);
        assertEquals(List.of("named"), rows.stream().map(r -> r.get("id")).toList());
    }

    @Test
    @DisplayName("点开一段会话只看到人说的和回答：工具输出、系统塞进来的话、跑出文件夹的链接都不进页面")
    void 读正文() throws Exception {
        assertTrue(LocalSessionIndex.readTranscript(root, "missing").isEmpty());
        assertTrue(LocalSessionIndex.readTranscript(root, "../escape").isEmpty());
        Path sessions = root.resolve(".zhiqu").resolve("sessions");
        Files.createDirectories(sessions);
        Files.writeString(sessions.resolve("ok1.jsonl"), """
                {"type":"message","message":{"role":"user","content":"帮我看一下周计划"}}
                {"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"好，"},{"type":"text","text":"先看这周。"}]}}
                {"type":"message","message":{"role":"tool","content":"秘密工具输出"}}
                {"type":"message","origin":"system","message":{"role":"user","content":"系统塞进来的"}}
                {"type":"compact","messages":[]}
                """);
        List<Map<String, Object>> rows = LocalSessionIndex.readTranscript(root, "ok1");
        assertEquals(List.of("user", "assistant"), rows.stream().map(row -> row.get("role")).toList());
        assertEquals("帮我看一下周计划", rows.get(0).get("content"));
        assertEquals("好，先看这周。", rows.get(1).get("content"));

        Path outside = Files.createTempDirectory("zhiqu-session-out");
        try {
            Files.writeString(outside.resolve("secret.jsonl"),
                    "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"不该读到\"}}");
            Files.createSymbolicLink(sessions.resolve("link1.jsonl"), outside.resolve("secret.jsonl"));
            assertTrue(LocalSessionIndex.readTranscript(root, "link1").isEmpty(), "链接指到文件夹外面，不该读到正文");
        } finally {
            Files.deleteIfExists(sessions.resolve("link1.jsonl"));
            Files.deleteIfExists(outside.resolve("secret.jsonl"));
            Files.deleteIfExists(outside);
        }
    }

    @Test
    @DisplayName("长的记录读得到最后一句：超过 2MB 不再是空的，超过 120 条留最新的，并说前面还有")
    void 长记录读到最后() throws Exception {
        Path sessions = root.resolve(".zhiqu").resolve("sessions");
        Files.createDirectories(sessions);
        StringBuilder text = new StringBuilder();
        String filler = "工".repeat(1500);   // 一条约 4.5KB：600 条约 2.7MB，过了原来的 2MB
        for (int i = 1; i <= 600; i++) {
            String role = i % 2 == 1 ? "user" : "assistant";
            text.append("{\"type\":\"message\",\"message\":{\"role\":\"").append(role)
                    .append("\",\"content\":\"第").append(i).append("句 ").append(filler).append("\"}}\n");
            text.append("{\"type\":\"tool\",\"output\":\"").append(filler).append("\"}\n");
        }
        Files.writeString(sessions.resolve("long1.jsonl"), text.toString());
        assertTrue(Files.size(sessions.resolve("long1.jsonl")) > 2_000_000);
        LocalSessionIndex.Transcript got = LocalSessionIndex.readTranscriptTail(root, "long1");
        List<Map<String, Object>> rows = got.messages();
        assertEquals(400, rows.size(), "留最新的 400 条");
        assertTrue(String.valueOf(rows.get(rows.size() - 1).get("content")).startsWith("第600句"), "最后一句没读到");
        assertTrue(String.valueOf(rows.get(0).get("content")).startsWith("第201句"), "留的不是最新的那一段");
        assertTrue(got.earlier(), "前面还有更早的，没说出来");

        Files.writeString(sessions.resolve("short1.jsonl"),
                "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"一句\"}}\n");
        LocalSessionIndex.Transcript small = LocalSessionIndex.readTranscriptTail(root, "short1");
        assertEquals(1, small.messages().size());
        assertTrue(!small.earlier(), "短的记录不该说前面还有");
    }

    @Test
    @DisplayName("本机步骤契约：保留真实思考、调用、匹配结果和已有steps，工具结果不成为聊天正文")
    @SuppressWarnings("unchecked")
    void 读步骤() throws Exception {
        Path sessions = root.resolve(".zhiqu/sessions");
        Files.createDirectories(sessions);
        Files.writeString(sessions.resolve("trace1.jsonl"), """
                {"type":"message","message":{"role":"user","content":"检查构建"}}
                {"type":"message","message":{"role":"assistant","content":"","reasoning_content":"先检查已有测试","tool_calls":[{"id":"call-1","type":"function","function":{"name":"shell","arguments":"{\\"command\\":\\"npm test\\"}"}}]}}
                {"type":"message","message":{"role":"tool","tool_call_id":"wrong","content":"不能误配的结果"}}
                {"type":"message","message":{"role":"tool","tool_call_id":"call-1","content":"真实测试输出"}}
                {"type":"message","message":{"role":"assistant","content":"检查完毕","steps":{"steps":[{"id":"saved-1","kind":"read","title":"读取","status":"ok","detail":{"path":"README.md","from":1,"to":3}}]}}}
                {"type":"message","origin":"system","message":{"role":"assistant","content":"不能进入页面","reasoning_content":"系统注入"}}
                {"type":"message","message":{"role":"user","content":"下一件事"}}
                {"type":"message","message":{"role":"tool","tool_call_id":"call-1","content":"不能串到上一轮"}}
                """);
        var transcript = LocalSessionIndex.readTranscriptTail(root, "trace1");
        var rows = transcript.messages();
        assertEquals(4, rows.size(), "空正文的工具调用丢了，或者工具结果成了独立消息");
        var action = rows.get(1);
        assertEquals("先检查已有测试", action.get("reasoning"));
        var calls = (List<Map<String, Object>>) action.get("toolCalls");
        assertEquals(1, calls.size());
        assertEquals("shell", calls.get(0).get("name"));
        assertEquals("{\"command\":\"npm test\"}", calls.get(0).get("arguments"));
        var results = (List<Map<String, Object>>) action.get("toolResults");
        assertEquals(List.of(Map.of("id", "call-1", "content", "真实测试输出")), results);
        assertTrue(rows.get(2).get("steps") instanceof Map, "已有steps没有复用");
        assertTrue(!transcript.earlier());
    }

    @Test
    @DisplayName("纯图片或空文字的用户消息仍隔开轮次，不把同编号工具结果挂回上一轮")
    @SuppressWarnings("unchecked")
    void 无文字用户仍隔开工具轮次() throws Exception {
        Path sessions = root.resolve(".zhiqu/sessions");
        Files.createDirectories(sessions);
        for (String userContent : List.of("[{\"type\":\"image_ref\",\"blob\":null}]", "\"\"")) {
            String assistant = "{\"type\":\"message\",\"message\":{\"role\":\"assistant\",\"content\":\"\",\"tool_calls\":[{\"id\":\"same\",\"function\":{\"name\":\"shell\",\"arguments\":\"{}\"}}]}}\n";
            Files.writeString(sessions.resolve("boundary.jsonl"), assistant
                    + "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":" + userContent + "}}\n"
                    + "{\"type\":\"message\",\"message\":{\"role\":\"tool\",\"tool_call_id\":\"same\",\"content\":\"不能串轮\"}}\n"
                    + assistant
                    + "{\"type\":\"message\",\"message\":{\"role\":\"tool\",\"tool_call_id\":\"same\",\"content\":\"本轮结果\"}}\n");
            var transcript = LocalSessionIndex.readTranscriptTail(root, "boundary");
            var rows = transcript.messages();
            assertEquals(2, rows.size(), "无文字user不应被硬塞进显示消息列表");
            assertTrue(!rows.get(0).containsKey("toolResults"), "工具结果越过了无文字用户消息，串到了上一轮");
            var results = (List<Map<String, Object>>) rows.get(1).get("toolResults");
            assertEquals(List.of(Map.of("id", "same", "content", "本轮结果")), results);
            assertTrue(!transcript.earlier());
        }
    }
}
