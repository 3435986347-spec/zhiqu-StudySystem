package com.zhiqu.service;

import com.zhiqu.entity.UserAiConfig;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.List;
import java.util.Map;

public interface AiService {
    /** 获取用户 AI 配置 */
    UserAiConfig getConfig(Long userId);

    /** 保存/更新用户 AI 配置 */
    void saveConfig(Long userId, String apiUrl, String apiKey, String modelName);

    /** 调用 AI 分析文本文件内容，返回结构化任务列表 */
    List<Map<String, Object>> analyzeContent(Long userId, String content, String fileName);

    /** 调用 AI 分析图片内容（Base64），返回结构化任务列表 */
    List<Map<String, Object>> analyzeImage(Long userId, String base64Image, String mediaType, String fileName);

    /** 普通对话 */
    Map<String, Object> chat(Long userId, String message);

    /** 指定模型普通对话 */
    Map<String, Object> chat(Long userId, String message, Long modelConfigId);

    Map<String, Object> chat(Long userId, String message, Long modelConfigId,
                             Boolean enableWebSearch, String reasoningMode, Long notebookId);

    SseEmitter streamChat(Long userId, String message, Long modelConfigId,
                          Boolean enableWebSearch, String reasoningMode);

    SseEmitter streamChat(Long userId, String message, Long modelConfigId,
                          Boolean enableWebSearch, String reasoningMode,
                          Long notebookId, String agentMode, Map<String, Object> contextOptions);

    /** 模型列表，包含系统模型和个人模型 */
    Map<String, Object> listModels(Long userId);

    /**
     * 给自己的模型设上下文窗口（命令行 /window，第十二轮）。只改这一列、只能改自己的（USER、没删的），
     * 范围与网页那一处同一个 {@link com.zhiqu.service.ai.ContextBudget#validate}。返回设好的窗口。
     */
    Integer setContextWindow(Long userId, Long modelId, Object tokens);

    /**
     * 按用户解析一个可用的模型（id 为空 = 用户的默认模型，再退到系统模型）。
     * 与聊天用的是同一个判定：没启用、没 API Key 都会抛出同样的提示。命令行的模型网关用它。
     */
    com.zhiqu.entity.AiModelConfig resolveModel(Long userId, Long modelConfigId);

    /**
     * 把一段对话追加到某个 Notebook 的会话里（命令行会话的存档）。只收 user / assistant 两种角色，
     * 与网页聊天走同一把用户锁、同一个写入路径 —— 清空记忆、删 Notebook 与它串行。
     *
     * @return 新写入的消息 id
     */
    List<Long> appendArchivedMessages(Long userId, Long notebookId, List<Map<String, Object>> messages, Object contextUsage);

    /**
     * 把外面报来的上下文占用按对话存一份（第二百六十九轮：命令行 /usage、恢复会话时推来的那份）。
     * 对话还不存在（这段会话从没存过档）就什么都不做 —— 报一次占用不该凭空建一段对话。认不出的占用也不存。
     *
     * @param source 谁报的（cli / host / desktop / chat）
     */
    void saveReportedContextUsage(Long userId, Long notebookId, Object contextUsage, String source);

    /** 同上，不带上下文占用（老的调用方）。 */
    default List<Long> appendArchivedMessages(Long userId, Long notebookId, List<Map<String, Object>> messages) {
        return appendArchivedMessages(userId, notebookId, messages, null);
    }

    /** 新增或更新个人模型 */
    Map<String, Object> saveModel(Long userId, Long id, Map<String, Object> body);

    /** 删除个人模型 */
    void deleteModel(Long userId, Long id);

    /** 测试模型连通性 */
    Map<String, Object> testModel(Long userId, Long id);

    Map<String, Object> probeModel(Long userId, Long id);

    /** 获取长期记忆与最近对话摘要 */
    Map<String, Object> getMemory(Long userId);

    /** 上下文占用（第二百六十五轮）：这一轮会带多少上下文、各类占多少。只读，不调模型。 */
    Map<String, Object> contextUsage(Long userId, Long notebookId, Long modelConfigId, boolean plainChat);

    /** 不标明是不是纯聊天时，代码循环报来的那份还能用。 */
    default Map<String, Object> contextUsage(Long userId, Long notebookId, Long modelConfigId) {
        return contextUsage(userId, notebookId, modelConfigId, false);
    }

    /** 获取最近聊天记录（会话按 notebook 隔离，notebookId 为空时读历史默认会话） */
    default List<Map<String, Object>> getRecentChatMessages(Long userId, Long notebookId, int limit) {
        return getRecentChatMessages(userId, notebookId, limit, null);
    }

    /**
     * 同上，但可以往<b>更早</b>翻：只返回 id 小于 {@code before} 的消息。
     *
     * <p>在此之前没有游标，前端固定要最近 50 条，服务端封顶 100 条 ——
     * 比这更早的消息在界面上<b>永远看不到</b>。它们没被删，滚动摘要也仍在用它们，
     * 但用户翻不回去，而界面还写着「已同步 N 条历史消息」，看起来像是只剩这些了。
     *
     * <p>用 id 而不是时间戳作游标：id 严格递增且唯一，同一毫秒内的两条消息不会互相遮住。
     *
     * @param before 只取 id 小于它的消息；为空表示从最新开始
     */
    List<Map<String, Object>> getRecentChatMessages(Long userId, Long notebookId, int limit, Long before);

    /**
     * 命令行接着应用里的对话（第一百四十七轮，docs/app-resume-plan.md 第 3 步）：只有文字 ——
     * 还能用的滚动摘要（{@code summary}，没有就是 null），加上它没覆盖到的最近几条问答（{@code messages}：id、role、content，按时间顺序）。
     * notebookId 为 null 是默认对话。不是这个用户的对话抛 {@link com.zhiqu.common.BusinessException}。
     */
    Map<String, Object> conversationHandoff(Long userId, Long notebookId, int limit);

    /** 一条回答的全部步骤（带每一步的细节：命令输出、diff）。列表接口里只有一行一步（第一百二十七轮）；只认自己的消息 */
    Map<String, Object> getMessageSteps(Long userId, Long messageId);

    /** 删除单条聊天消息 */
    void deleteChatMessage(Long userId, Long messageId);

    /**
     * 用第一句话给还没起名的对话起标题，并写回去。已经有名字就原样返回，失败返回空串。
     * 桌面本机这一轮不走 streamChat，页面在发出第一句时调这个，不必等整轮结束。
     */
    String suggestChatTitle(Long userId, Long notebookId, String message);

    /** 手动保存长期记忆 */
    void saveMemory(Long userId, String memoryText);

    /** 清空长期记忆和短期对话历史 */
    void clearMemory(Long userId);
}
