package com.zhiqu.service.ai;

import com.zhiqu.service.harness.HarnessContext;

import java.time.LocalDateTime;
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

    /**
     * 一次真正发出去的请求带了多少（第二百六十九轮修正）：按角色拆成五类，和命令行 {@code splitMessages} 同一个口径 ——
     * system 归「系统提示」，tool 消息和 tool_calls 归「工具调用与结果」，图按张归「图片」，其余文字归「消息」。
     * 工具表由调用方给（最终回答那次请求不带，是 0）。
     *
     * <p>每一轮收尾时按对话存一份（source = chat），面板空闲时显示它 —— 估算只数得到系统提示、摘要和历史，
     * 少了这一轮临时检索的资料、Wiki / 工作区 / 任务数据块、核对结论、计划提示、补充的话和图片。
     */
    public static Map<String, Object> ofMessages(List<Map<String, Object>> messages, Integer windowTokens, int tools) {
        int[] tokens = new int[CATEGORIES.length];
        for (Map<String, Object> m : messages == null ? List.<Map<String, Object>>of() : messages) {
            String role = String.valueOf(m.get("role"));
            int[] parts = contentParts(m.get("content"));
            if ("tool".equals(role)) tokens[3] += MESSAGE_OVERHEAD + parts[0];
            else if ("system".equals(role)) tokens[0] += MESSAGE_OVERHEAD + parts[0];
            else tokens[2] += MESSAGE_OVERHEAD + parts[0];
            tokens[4] += parts[1];
            if (m.get("tool_calls") != null) tokens[3] += HarnessContext.estimateTokens(String.valueOf(m.get("tool_calls")));
            if (m.get("reasoning_content") != null) tokens[2] += HarnessContext.estimateTokens(String.valueOf(m.get("reasoning_content")));
        }
        tokens[1] = Math.max(0, tools);
        return fromTokens(tokens, HarnessContext.effectiveWindow(windowTokens), windowTokens != null && windowTokens > 0);
    }

    /** 一条消息的内容按「文字 / 图」拆开：图按张算（不按 base64 的字数），内容块里的文字照字数估。 */
    private static int[] contentParts(Object content) {
        if (content == null) {
            return new int[]{0, 0};
        }
        if (content instanceof String text) {
            return new int[]{HarnessContext.estimateTokens(text), 0};
        }
        if (content instanceof List<?> parts) {
            int text = 0;
            int images = 0;
            for (Object p : parts) {
                if (p instanceof Map<?, ?> part) {
                    String type = String.valueOf(part.get("type"));
                    if ("image_url".equals(type) || "image".equals(type) || "image_ref".equals(type)) {
                        images += HarnessContext.IMAGE_TOKENS;
                    } else if (part.get("text") != null) {
                        text += HarnessContext.estimateTokens(String.valueOf(part.get("text")));
                    } else {
                        text += HarnessContext.estimateTokens(String.valueOf(part));
                    }
                } else if (p != null) {
                    text += HarnessContext.estimateTokens(String.valueOf(p));
                }
            }
            return new int[]{text, images};
        }
        return new int[]{HarnessContext.estimateTokens(String.valueOf(content)), 0};
    }

    /** 五个类别的键和名字，顺序固定：清洗外面报来的那份时也照这个顺序重排。 */
    private static final String[][] CATEGORIES = {
            {"system", "系统提示"}, {"tools", "工具"}, {"messages", "消息"},
            {"toolCalls", "工具调用与结果"}, {"images", "图片"}
    };

    /** 报来的窗口夹住的上限：比任何真实模型的上下文窗口都大，报得离谱的不至于把界面撑坏。 */
    private static final int MAX_REPORTED_WINDOW = 4_000_000;

    /**
     * 认一份外面报来的上下文占用（第二百六十九轮：命令行随存档带来的、宿主收尾交回的）。形状不对返回 null —— 不存、也不给页面。
     *
     * <p>只认那五类（认不出的类别丢掉，认不出的条目跳过）；token 必须是非负数；已用和剩余照五类重算，不信报来的合计；
     * 窗口夹在 [1, 400 万]。少报一项、报了个负数、窗口不是正数 —— 都当没有。
     */
    public static Map<String, Object> sanitize(Object reported) {
        if (!(reported instanceof Map<?, ?> raw) || !(raw.get("categories") instanceof List<?> list) || list.isEmpty()) {
            return null;
        }
        int[] tokens = new int[CATEGORIES.length];
        boolean any = false;
        for (Object item : list) {
            if (!(item instanceof Map<?, ?> row)) {
                continue;
            }
            int index = indexOfCategory(row.get("key"));
            if (index < 0) {
                continue;
            }
            Integer value = nonNegativeInt(row.get("tokens"));
            if (value == null) {
                return null;
            }
            tokens[index] = value;
            any = true;
        }
        if (!any) {
            return null;
        }
        Integer window = reportedWindow(raw.get("window"));
        if (window == null) {
            return null;
        }
        return fromTokens(tokens, window, Boolean.TRUE.equals(raw.get("windowKnown")));
    }

    /** 存进 {@code ai_conversation.context_usage_json} 的那一层：占用 + 谁报的 + 到哪条消息为止 + 时间。 */
    public static Map<String, Object> envelope(Map<String, Object> usage, String source, Long uptoMessageId, String at) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("at", at);
        row.put("usage", usage);
        row.put("source", source);
        row.put("uptoMessageId", uptoMessageId);
        return row;
    }

    /**
     * 那份报告对这段对话还成立吗（第二百六十九轮）。报了「到哪条消息为止」就比消息号：之后又说过话就不成立；
     * 老数据（第二百六十五轮那版）没有消息号，比时间；两边都比不了（对话里没有消息、或报告没时间）当作还成立。
     */
    public static boolean isCurrent(Long reportedUpto, LocalDateTime reportedAt, Long newestId, LocalDateTime newestAt) {
        if (reportedUpto != null && newestId != null) {
            return newestId <= reportedUpto;
        }
        if (reportedAt != null && newestAt != null) {
            return !newestAt.isAfter(reportedAt);
        }
        return true;
    }

    /**
     * 存着的那一行（{@code context_usage_json} 解析出来的）对这段对话还成立吗？成立就返回给页面的那份，带上谁报的、什么时候报的；
     * 洗不出占用、已经过期（之后又说过话）、不是对象 —— 都返回 null，调用方照旧估算。
     *
     * @param newestId  这段对话最新一条消息的 id（没有消息传 null）
     * @param newestAt  这段对话最新一条消息的时间
     */
    public static Map<String, Object> reported(Map<String, Object> row, Long newestId, LocalDateTime newestAt) {
        if (row == null) {
            return null;
        }
        Map<String, Object> usage = sanitize(row.get("usage"));
        if (usage == null) {
            return null;
        }
        Long upto = row.get("uptoMessageId") instanceof Number number ? number.longValue() : null;
        LocalDateTime at = parseAt(row.get("at"));
        if (!isCurrent(upto, at, newestId, newestAt)) {
            return null;
        }
        String source = row.get("source") instanceof String text && !text.isBlank() ? text : "host";
        Map<String, Object> out = new LinkedHashMap<>(usage);
        out.put("available", true);
        out.put("mode", "reported");
        out.put("toolsFrom", "lastRun");
        out.put("reportedBy", source);
        out.put("reportedAt", row.get("at"));
        return out;
    }

    /**
     * 这份报告能不能拿来画现在这一轮。纯聊天（{@code plainChat}）只认普通聊天自己存的那份：
     * 代码循环和命令行报的工具表，纯聊天的下一次请求不带。
     */
    public static boolean fitsRequest(Map<String, Object> reported, boolean plainChat) {
        if (reported == null) {
            return false;
        }
        return !plainChat || "chat".equals(reported.get("reportedBy"));
    }

    /** 报告里的时间（ISO 本地时间）；读不出来当没有。 */
    private static LocalDateTime parseAt(Object value) {
        if (!(value instanceof String text) || text.isBlank()) {
            return null;
        }
        try {
            return LocalDateTime.parse(text);
        } catch (Exception e) {
            return null;
        }
    }

    private static Map<String, Object> fromTokens(int[] tokens, int window, boolean windowKnown) {
        long used = 0;
        List<Map<String, Object>> categories = new ArrayList<>();
        for (int i = 0; i < CATEGORIES.length; i++) {
            used += tokens[i];
            categories.add(category(CATEGORIES[i][0], CATEGORIES[i][1], tokens[i]));
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("window", window);
        out.put("windowKnown", windowKnown);
        out.put("used", (int) Math.min(Integer.MAX_VALUE, used));
        out.put("free", (int) Math.max(0L, window - used));
        out.put("categories", categories);
        return out;
    }

    private static int indexOfCategory(Object key) {
        for (int i = 0; i < CATEGORIES.length; i++) {
            if (CATEGORIES[i][0].equals(key)) {
                return i;
            }
        }
        return -1;
    }

    /** token：非负、不能超过 int；小数四舍五入。不是数字、负数、离谱的大数都返回 null。 */
    private static Integer nonNegativeInt(Object value) {
        if (!(value instanceof Number number)) {
            return null;
        }
        double d = number.doubleValue();
        if (Double.isNaN(d) || d < 0 || d > Integer.MAX_VALUE) {
            return null;
        }
        return (int) Math.round(d);
    }

    /** 窗口：至少 1，超过上限就夹住。不是数字、不是正数返回 null。 */
    private static Integer reportedWindow(Object value) {
        if (!(value instanceof Number number)) {
            return null;
        }
        double d = number.doubleValue();
        if (Double.isNaN(d) || d < 1) {
            return null;
        }
        return (int) Math.min(MAX_REPORTED_WINDOW, Math.round(d));
    }
}
