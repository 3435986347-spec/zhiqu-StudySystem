package com.zhiqu.service.ai;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.entity.AiModelConfig;
import com.zhiqu.service.privacy.SensitiveCryptoService;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class AiModelMetadataSupportTest {

    @Test
    @DisplayName("抽离的 AiModelMetadataSupport 准确处理名称清洗、供应商推断、URL 归一化与 Anthropic 思考块提取")
    void metadataAndAnthropicHelpersWorkIndependently() throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        ModelProviderClient provider = new ModelProviderClient(mapper, new SensitiveCryptoService("zhiqu-dev-master-key-change-in-production-2026"), "2023-06-01", "");

        assertEquals("DeepSeek", AiModelMetadataSupport.cleanModelDisplayName("DeepSeek（我的）（系统）"));
        assertEquals("ANTHROPIC", AiModelMetadataSupport.inferProviderType("https://api.anthropic.com/v1/messages"));
        assertEquals("GEMINI", AiModelMetadataSupport.inferProviderType("https://generativelanguage.googleapis.com/v1beta"));
        assertEquals("OPENAI_RESPONSES", AiModelMetadataSupport.inferProviderType("https://api.openai.com/v1/responses"));
        assertEquals("https://api.openai.com/v1/responses",
                AiModelMetadataSupport.normalizeProviderApiUrl("https://api.openai.com/v1", "OPENAI_RESPONSES", provider));
        assertEquals("TEXT,VISION,REASONING", AiModelMetadataSupport.normalizeCapabilities("text,vision,thinking"));

        AiModelConfig cfg = new AiModelConfig();
        cfg.setModelName("gpt-4o");
        assertTrue(AiModelMetadataSupport.hasCapability(cfg, "VISION"));

        var parsed = AiModelMetadataSupport.extractAnthropicResult(mapper.readTree(
                "{\"content\":[{\"type\":\"thinking\",\"thinking\":\"先核对参数\"},{\"type\":\"text\",\"text\":\"完成\"}]}"));
        assertEquals("完成", parsed.content());
        assertEquals("先核对参数", parsed.reasoningSummary());

        Map<String, Object> body = AiModelMetadataSupport.anthropicBody(cfg, List.of(
                Map.of("role", "system", "content", "sys"),
                Map.of("role", "user", "content", "hi")), provider);
        assertEquals("sys", body.get("system"));
    }
}
