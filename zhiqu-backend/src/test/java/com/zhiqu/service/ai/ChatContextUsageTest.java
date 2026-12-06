package com.zhiqu.service.ai;

import com.zhiqu.service.harness.HarnessContext;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 第二百六十五轮：普通聊天这一轮会带多少上下文（上下文占用面板的数从这里来）。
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
}
