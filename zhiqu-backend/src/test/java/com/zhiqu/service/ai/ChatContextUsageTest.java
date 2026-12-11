package com.zhiqu.service.ai;

import com.zhiqu.service.harness.HarnessContext;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 第二百六十五轮：普通聊天这一轮会带多少上下文（上下文占用面板的数从这里来）。
 * 第二百六十九轮：命令行 / 宿主报来的那份要洗一遍才存，存的时候带来源和「到哪条消息为止」。
 */
class ChatContextUsageTest {

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> categories(Map<String, Object> usage) {
        return (List<Map<String, Object>>) usage.get("categories");
    }

    @Test
    @DisplayName("五类齐全、顺序固定；系统提示和聊天记录按字数估；普通聊天不带工具表，那几类是 0")
    void 口径() {
        Map<String, Object> usage = ChatContextUsage.of("你是助手。", null, List.of("你好", "在"), 128_000);
        int system = 4 + HarnessContext.estimateTokens("你是助手。");
        int messages = 4 + HarnessContext.estimateTokens("你好") + 4 + HarnessContext.estimateTokens("在");
        assertEquals(List.of("system", "tools", "messages", "toolCalls", "images"),
                categories(usage).stream().map((c) -> c.get("key")).toList());
        assertEquals(system + messages, usage.get("used"));
        assertEquals(128_000 - system - messages, usage.get("free"));
        assertEquals(2, usage.get("historyMessages"));
        assertEquals(Map.of("key", "system", "label", "系统提示", "tokens", system), categories(usage).get(0));
        assertEquals(0, categories(usage).get(1).get("tokens"), "普通聊天的请求不带工具表");
        assertEquals(messages, categories(usage).get(2).get("tokens"));
        assertEquals(0, categories(usage).get(3).get("tokens"));
        assertEquals(0, categories(usage).get(4).get("tokens"));
        assertEquals(Boolean.TRUE, usage.get("windowKnown"));
    }

    @Test
    @DisplayName("普通聊天在服务器上能操作工具：工具表算进「工具」，已用跟着涨；工具调用与结果、图片由调用方给（空闲时是 0）")
    void 工具表() {
        Map<String, Object> usage = ChatContextUsage.of("系统", null, List.of("你好"), 64_000, 1_200, 0, 0);
        assertEquals(1_200, categories(usage).get(1).get("tokens"));
        assertEquals(4 + HarnessContext.estimateTokens("系统") + 4 + HarnessContext.estimateTokens("你好") + 1_200, usage.get("used"));
        Map<String, Object> run = ChatContextUsage.of("系统", null, List.of(), 64_000, 1_200, 800, 2_400);
        assertEquals(800, categories(run).get(3).get("tokens"));
        assertEquals(2_400, categories(run).get(4).get("tokens"));
        assertEquals(0, categories(ChatContextUsage.of("系统", null, List.of(), 64_000, -5, -1, -9)).get(1).get("tokens"), "负数当 0");
    }

    @Test
    @DisplayName("滚动摘要算进「消息」；模型没填上下文窗口时按默认算并标出来（不给假的百分比）；超了剩余是 0 不是负数")
    void 摘要与窗口() {
        String block = "【对话摘要】\n更早的对话\n【对话摘要结束】";
        Map<String, Object> withSummary = ChatContextUsage.of("系统", block, List.of(), null);
        assertEquals(4 + HarnessContext.estimateTokens(block), categories(withSummary).get(2).get("tokens"));
        assertEquals(HarnessContext.DEFAULT_WINDOW, withSummary.get("window"));
        assertEquals(Boolean.FALSE, withSummary.get("windowKnown"), "没填窗口要标出来");

        Map<String, Object> over = ChatContextUsage.of("系统", null, List.of("字".repeat(200_000)), 64_000);
        assertEquals(0, over.get("free"));
        assertTrue((Integer) over.get("used") > 64_000);
        assertFalse(over.containsKey("percent"), "占比由界面按窗口算，这里不编一个");
    }

    @Test
    @DisplayName("清洗（第二百六十九轮）：只认五类、token 非负、已用和剩余照五类重算、窗口夹住；形状不对的一律不认")
    void 清洗() {
        Map<String, Object> reported = new LinkedHashMap<>();
        reported.put("window", 100_000);
        reported.put("windowKnown", true);
        reported.put("used", 999_999);   // 报的数不算数：照五类重算
        reported.put("free", 1);
        reported.put("categories", List.of(
                Map.of("key", "system", "label", "系统提示", "tokens", 2_000),
                Map.of("key", "tools", "tokens", 9_600.0),
                Map.of("key", "messages", "tokens", 318),
                Map.of("key", "toolCalls", "tokens", 500),
                Map.of("key", "images", "tokens", 300),
                Map.of("key", "secret", "tokens", 12_345),   // 认不出的类别丢掉
                "不是对象"));
        Map<String, Object> clean = ChatContextUsage.sanitize(reported);
        assertNotNull(clean, "一份正常的报告不该被拒");
        assertEquals(List.of("system", "tools", "messages", "toolCalls", "images"),
                categories(clean).stream().map((c) -> c.get("key")).toList());
        assertEquals(List.of(2_000, 9_600, 318, 500, 300),
                categories(clean).stream().map((c) -> c.get("tokens")).toList());
        assertEquals(12_718, clean.get("used"), "已用要照五类重算，不能信报来的那个");
        assertEquals(100_000 - 12_718, clean.get("free"));
        assertEquals(100_000, clean.get("window"));
        assertEquals(Boolean.TRUE, clean.get("windowKnown"));

        // 窗口离谱地大：夹住
        Map<String, Object> huge = new LinkedHashMap<>(reported);
        huge.put("window", 9_000_000_000L);
        assertEquals(4_000_000, ChatContextUsage.sanitize(huge).get("window"));

        // 没填窗口：照实标出来
        Map<String, Object> unknown = new LinkedHashMap<>(reported);
        unknown.remove("windowKnown");
        assertEquals(Boolean.FALSE, ChatContextUsage.sanitize(unknown).get("windowKnown"));

        // 形状不对的一律不认：不是对象、没有类别、类别里一个认识的都没有、窗口不是正数、token 是负数
        assertNull(ChatContextUsage.sanitize(null));
        assertNull(ChatContextUsage.sanitize("上下文"));
        assertNull(ChatContextUsage.sanitize(Map.of("window", 100_000)));
        assertNull(ChatContextUsage.sanitize(Map.of("window", 100_000, "categories", List.of())));
        assertNull(ChatContextUsage.sanitize(Map.of("window", 100_000, "categories", List.of(Map.of("key", "secret", "tokens", 1)))));
        assertNull(ChatContextUsage.sanitize(Map.of("window", 0, "categories", List.of(Map.of("key", "system", "tokens", 1)))));
        assertNull(ChatContextUsage.sanitize(Map.of("window", "abc", "categories", List.of(Map.of("key", "system", "tokens", 1)))));
        assertNull(ChatContextUsage.sanitize(Map.of("window", 100_000, "categories", List.of(Map.of("key", "system", "tokens", -1)))));
        assertNull(ChatContextUsage.sanitize(Map.of("window", 100_000, "categories", List.of(Map.of("key", "system", "tokens", "很多")))));
    }

    @Test
    @DisplayName("信封（第二百六十九轮）：占用 + 谁报的 + 到哪条消息为止 + 时间；读的人一眼看得出来源")
    void 信封() {
        Map<String, Object> usage = Map.of("used", 1);
        assertEquals(Map.of("at", "2026-12-07T10:00:00", "usage", usage, "source", "cli", "uptoMessageId", 42L),
                ChatContextUsage.envelope(usage, "cli", 42L, "2026-12-07T10:00:00"));
        Map<String, Object> noUpto = ChatContextUsage.envelope(usage, "host", null, "2026-12-07T10:00:00");
        assertEquals("host", noUpto.get("source"));
        assertNull(noUpto.get("uptoMessageId"), "没报到哪条消息为止就如实是空");
        assertEquals("2026-12-07T10:00:00", noUpto.get("at"));
    }

    @Test
    @DisplayName("一次真正发出去的请求（第二百六十九轮修正）：按角色拆成五类；图按张、工具消息和 tool_calls 进「工具调用与结果」；没填窗口照默认")
    void 实际请求() {
        String summary = "【对话摘要】\n更早的对话\n【对话摘要结束】";
        String data = "这一轮检索到的资料：" + "字".repeat(100);
        List<Map<String, Object>> messages = List.of(
                Map.of("role", "system", "content", "你是助手。"),
                Map.of("role", "system", "content", "计划提示"),
                Map.of("role", "user", "content", summary),
                Map.of("role", "user", "content", "你好"),
                Map.of("role", "assistant", "content", "在"),
                Map.of("role", "user", "content", data),
                Map.of("role", "user", "content", List.of(
                        Map.of("type", "text", "text", "看这张"),
                        Map.of("type", "image_url", "image_url", Map.of("url", "data:image/png;base64,AAA")))),
                Map.of("role", "assistant", "content", "", "tool_calls",
                        List.of(Map.of("id", "1", "type", "function", "function", Map.of("name", "read_file", "arguments", "{}")))),
                Map.of("role", "tool", "tool_call_id", "1", "content", "内".repeat(300)));
        Map<String, Object> usage = ChatContextUsage.ofMessages(messages, 64_000, 0);
        int per = 4 + HarnessContext.estimateTokens("你是助手。");
        int system = per + 4 + HarnessContext.estimateTokens("计划提示");
        int text = 4 + HarnessContext.estimateTokens(summary) + 4 + HarnessContext.estimateTokens("你好")
                + 4 + HarnessContext.estimateTokens("在") + 4 + HarnessContext.estimateTokens(data)
                + 4 + HarnessContext.estimateTokens("看这张") + 4;   // 带 tool_calls 的那条助手消息：正文是空的，只剩角色与分隔符
        int calls = HarnessContext.estimateTokens(String.valueOf(messages.get(7).get("tool_calls")))
                + 4 + HarnessContext.estimateTokens("内".repeat(300));
        assertEquals(List.of("system", "tools", "messages", "toolCalls", "images"),
                categories(usage).stream().map((c) -> c.get("key")).toList());
        assertEquals(List.of(system, 0, text, calls, HarnessContext.IMAGE_TOKENS),
                categories(usage).stream().map((c) -> c.get("tokens")).toList());
        assertEquals(system + text + calls + HarnessContext.IMAGE_TOKENS, usage.get("used"));
        assertEquals(64_000 - (system + text + calls + HarnessContext.IMAGE_TOKENS), usage.get("free"));
        assertEquals(Boolean.TRUE, usage.get("windowKnown"));

        // 工具表由调用方给（最终回答那次请求不带，是 0）；没填窗口照默认并标出来；空请求也画得出来
        assertEquals(1_200, categories(ChatContextUsage.ofMessages(messages, 64_000, 1_200)).get(1).get("tokens"));
        Map<String, Object> unknown = ChatContextUsage.ofMessages(List.of(Map.of("role", "user", "content", "你好")), null, 0);
        assertEquals(HarnessContext.DEFAULT_WINDOW, unknown.get("window"));
        assertEquals(Boolean.FALSE, unknown.get("windowKnown"));
        assertEquals(4 + HarnessContext.estimateTokens("你好"), unknown.get("used"));
        assertEquals(0, ChatContextUsage.ofMessages(null, 64_000, 0).get("used"));
    }

    @Test
    @DisplayName("报告（第二百六十九轮）：洗得出、还成立才给页面，并带上谁报的；过期、认不出、不是对象的都不给")
    void 报告() {
        Map<String, Object> usage = Map.of("window", 100_000, "windowKnown", true,
                "categories", List.of(Map.of("key", "messages", "tokens", 1_000)));
        LocalDateTime at = LocalDateTime.of(2026, 12, 7, 10, 0);
        Map<String, Object> row = Map.of("at", "2026-12-07T10:00:00", "usage", usage, "source", "cli", "uptoMessageId", 7L);
        Map<String, Object> out = ChatContextUsage.reported(row, 7L, at);
        assertNotNull(out, "正好报到最新那条：要给页面");
        assertEquals(1_000, out.get("used"));
        assertEquals(100_000, out.get("window"));
        assertEquals(Boolean.TRUE, out.get("available"));
        assertEquals("cli", out.get("reportedBy"), "没告诉页面是谁报的");
        assertTrue(ChatContextUsage.fitsRequest(out, false), "代码模式仍用命令行报的那份");
        assertFalse(ChatContextUsage.fitsRequest(out, true), "纯聊天不该拿命令行的工具表来画");
        Map<String, Object> chatReport = new java.util.LinkedHashMap<>(out);
        chatReport.put("reportedBy", "chat");
        assertTrue(ChatContextUsage.fitsRequest(chatReport, true), "纯聊天用自己上一轮实际请求的那份");
        assertEquals("lastRun", out.get("toolsFrom"));
        assertEquals("2026-12-07T10:00:00", out.get("reportedAt"));
        assertNull(ChatContextUsage.reported(row, 8L, at.plusMinutes(5)), "之后又说过话：那份报告不该再拿来画");
        assertNull(ChatContextUsage.reported(Map.of("at", "x", "usage", Map.of()), 7L, at), "认不出的不给");
        assertNull(ChatContextUsage.reported(Map.of("source", "cli"), 7L, at), "没有占用那一项不给");
        assertNull(ChatContextUsage.reported(null, 7L, at));
        // 老数据（第二百六十五轮那版：没有 source 和消息号）：比时间；来源按宿主算
        Map<String, Object> legacy = Map.of("at", "2026-12-07T10:00:00", "usage", usage);
        assertEquals("host", ChatContextUsage.reported(legacy, 9L, at.minusSeconds(1)).get("reportedBy"));
        assertNull(ChatContextUsage.reported(legacy, 9L, at.plusSeconds(1)), "老数据也按时间判过期");
    }

    @Test
    @DisplayName("时效（第二百六十九轮）：报了到哪条消息为止就比消息号，之后又说过话就不成立；老数据没有号就比时间")
    void 时效() {
        LocalDateTime at = LocalDateTime.of(2026, 12, 7, 10, 0);
        assertTrue(ChatContextUsage.isCurrent(10L, at, 10L, at), "正好报到最新那条：成立");
        assertTrue(ChatContextUsage.isCurrent(10L, at, 9L, at.minusMinutes(1)));
        assertFalse(ChatContextUsage.isCurrent(10L, at, 11L, at.plusMinutes(1)), "之后又说过话：那份报告不该再拿来画");
        assertFalse(ChatContextUsage.isCurrent(10L, at, 12L, at.minusMinutes(1)), "消息号说了算，时间更早也不成立");
        // 老数据（第二百六十五轮那版没有消息号）：比时间
        assertTrue(ChatContextUsage.isCurrent(null, at, 11L, at.minusSeconds(1)));
        assertTrue(ChatContextUsage.isCurrent(null, at, 11L, at));
        assertFalse(ChatContextUsage.isCurrent(null, at, 11L, at.plusSeconds(1)));
        // 两边都比不了（对话里没有消息、或报告没时间）：当作还成立
        assertTrue(ChatContextUsage.isCurrent(null, null, null, null));
        assertTrue(ChatContextUsage.isCurrent(10L, at, null, null));
    }
}
