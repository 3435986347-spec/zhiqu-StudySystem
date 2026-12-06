package com.zhiqu.service.ai;

import com.zhiqu.service.harness.HarnessContext;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 普通聊天这一轮会带多少上下文（第二百六十五轮）：系统提示、滚动摘要、聊天记录各占多少 token。
 *
 * <p>纯函数：给什么算什么，不读库、不调模型。网页 / 桌面应用的「上下文占用」面板和接口都用它。
 * 口径和 {@link HarnessContext#estimateTokens} 一致（中日韩一字一个，其余 3.5 字一个；宁可高估），
 * 和命令行那份（zhiqu-cli/src/context-usage.js）是同一个算法 —— 改一边要改另一边。
 *
 * <p>最终回答那一次请求确实不带工具表（callAiApiStream 只传 messages），但普通聊天在服务器上能操作工具（知识库三件套、计划工具、
 * 代码工作区），所以「工具」算的是这一段对话能用的工具表；工具循环跑起来之后，调用与结果由宿主报（见 done 里的 contextUsage）。
 */
public final class ChatContextUsage {

    /** 每条消息除了正文还有角色与分隔符，按 4 个 token 算（和 HarnessContext.estimateMessage 一样）。 */
    private static final int MESSAGE_OVERHEAD = 4;

    private ChatContextUsage() {
    }

    /**
     * @param systemPrompt 这一轮的系统提示（已拼好长期记忆）
     * @param summaryBlock 滚动摘要数据块的原文；没有摘要传 null
     * @param history      预算内会发出去的聊天记录正文（每条一段文字）
     * @param windowTokens 模型填的上下文窗口；没填传 null —— 界面上要照实说「按默认算」，不给假的百分比
     */
    public static Map<String, Object> of(String systemPrompt, String summaryBlock, List<String> history, Integer windowTokens) {
        return of(systemPrompt, summaryBlock, history, windowTokens, 0, 0, 0);
    }

    /**
     * 带上工具那几类（第二百六十五轮，用户：普通聊天在服务器上能操作工具、最后输出文件给用户下载，也该算进去）。
     *
     * @param tools     这一段对话在服务器上能用的工具表（token）；模型不支持工具调用时是 0
     * @param toolCalls 工具调用与结果（token）；空闲时下一轮还不带，是 0
     * @param images    图片（token，按张）
     */
    public static Map<String, Object> of(String systemPrompt, String summaryBlock, List<String> history, Integer windowTokens,
                                         int tools, int toolCalls, int images) {
        int system = MESSAGE_OVERHEAD + HarnessContext.estimateTokens(systemPrompt);
        int messages = 0;
        if (summaryBlock != null && !summaryBlock.isBlank()) {
            messages += MESSAGE_OVERHEAD + HarnessContext.estimateTokens(summaryBlock);
        }
        for (String text : history) {
            messages += MESSAGE_OVERHEAD + HarnessContext.estimateTokens(text);
        }
        int window = HarnessContext.effectiveWindow(windowTokens);
        int toolTokens = Math.max(0, tools);
        int callTokens = Math.max(0, toolCalls);
        int imageTokens = Math.max(0, images);
        int used = system + messages + toolTokens + callTokens + imageTokens;
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("available", true);
        out.put("mode", "chat");
        out.put("window", window);
        out.put("windowKnown", windowTokens != null && windowTokens > 0);
        out.put("used", used);
        out.put("free", Math.max(0, window - used));
        out.put("historyMessages", history.size());
        List<Map<String, Object>> categories = new ArrayList<>();
        categories.add(category("system", "系统提示", system));
        categories.add(category("tools", "工具", toolTokens));
        categories.add(category("messages", "消息", messages));
        categories.add(category("toolCalls", "工具调用与结果", callTokens));
        categories.add(category("images", "图片", imageTokens));
        out.put("categories", categories);
        return out;
    }

    private static Map<String, Object> category(String key, String label, int tokens) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("key", key);
        row.put("label", label);
        row.put("tokens", tokens);
        return row;
    }
}
