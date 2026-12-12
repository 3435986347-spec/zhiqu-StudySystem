package com.zhiqu.service.ai.stream;

import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.stereotype.Component;

import java.util.Locale;
import java.util.Map;
import java.util.function.Consumer;

@Component
public class SenseNovaAdapter extends OpenAiChatCompatibleAdapter {
    @Override
    public boolean supports(String providerType) {
        return "SENSENOVA".equals(providerType == null ? "" : providerType.toUpperCase(Locale.ROOT));
    }

    /** 商汤的流自有格式，没有约定的结束信号：断在半路认不出来，不强求。 */
    @Override
    protected boolean expectsEndSignal() {
        return false;
    }

    @Override
    protected void handleChunk(JsonNode root, ModelStreamRequest request, Consumer<NormalizedStreamEvent> sink,
                               StringBuilder content, StringBuilder reasoning, Map<String, Object> usage) {
        int contentBefore = content.length();
        int reasoningBefore = reasoning.length();
        super.handleChunk(root, request, sink, content, reasoning, usage);
        String superContent = content.substring(contentBefore);
        String superReasoning = reasoning.substring(reasoningBefore);
        String customText = AiStreamAdapterSupport.firstTextAt(root,
                "/delta/text",
                "/output/text",
                "/message/content",
                "/content",
                "/text");
        // 只跳过「这一帧 OpenAI 字段刚加过的同一段」；不能用全文 indexOf ——
        // 合法的重复增量（模型真的又说了一遍）会被当成重复丢掉（第三百零一轮 F20）。
        if (AiStreamAdapterSupport.hasText(customText) && !customText.equals(superContent)) {
            content.append(customText);
            sink.accept(NormalizedStreamEvent.message(customText));
        }
        if (AiStreamAdapterSupport.isReasoningRequested(request.reasoningMode())) {
            String thought = AiStreamAdapterSupport.firstTextAt(root,
                    "/delta/thinking",
                    "/delta/reasoning",
                    "/reasoning_content",
                    "/thinking");
            if (AiStreamAdapterSupport.hasText(thought) && !thought.equals(superReasoning)) {
                reasoning.append(thought);
                sink.accept(NormalizedStreamEvent.reasoning(thought));
            }
        }
    }
}
