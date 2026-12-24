package com.zhiqu.service.ai.stream;

import com.zhiqu.entity.AiModelConfig;

import java.util.List;
import java.util.Map;

public record ModelStreamRequest(
        AiModelConfig config,
        String apiKey,
        List<Map<String, Object>> messages,
        String reasoningMode,
        String anthropicVersion,
        /** OpenCode 的 x-opencode-session（同一段对话稳定）；别的 Provider 用不到。 */
        String sessionId
) {
}
