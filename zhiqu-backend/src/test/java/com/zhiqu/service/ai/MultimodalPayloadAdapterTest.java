package com.zhiqu.service.ai;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class MultimodalPayloadAdapterTest {

    @Test
    @DisplayName("OpenAI / Responses / Anthropic / Gemini 四种视觉载荷协议全部齐平")
    void buildsVisionPayloadsForAllProviders() {
        MultimodalPayloadAdapter.ImageInput img = new MultimodalPayloadAdapter.ImageInput("image/png", "iVBORw0KGgo=");

        List<Map<String, Object>> openai = MultimodalPayloadAdapter.buildContentParts("OPENAI_COMPATIBLE", "看图", List.of(img));
        assertEquals(2, openai.size());
        assertEquals("image_url", openai.get(1).get("type"));

        List<Map<String, Object>> responses = MultimodalPayloadAdapter.buildContentParts("OPENAI_RESPONSES", "看图", List.of(img));
        assertEquals("input_text", responses.get(0).get("type"));
        assertEquals("input_image", responses.get(1).get("type"));
        assertEquals("data:image/png;base64,iVBORw0KGgo=", responses.get(1).get("image_url"));

        List<Map<String, Object>> anthropic = MultimodalPayloadAdapter.buildContentParts("ANTHROPIC", "看图", List.of(img));
        assertEquals("image", anthropic.get(0).get("type"));
        assertEquals("text", anthropic.get(1).get("type"));

        List<Map<String, Object>> gemini = MultimodalPayloadAdapter.buildContentParts("GEMINI", "看图", List.of(img));
        assertEquals("看图", gemini.get(0).get("text"));
        @SuppressWarnings("unchecked")
        Map<String, Object> inline = (Map<String, Object>) gemini.get(1).get("inline_data");
        assertEquals("image/png", inline.get("mime_type"));
        assertEquals("iVBORw0KGgo=", inline.get("data"));

        assertTrue(MultimodalPayloadAdapter.supportsNativeVision("GEMINI"));
        assertTrue(MultimodalPayloadAdapter.supportsNativeVision("OPENAI_RESPONSES"));
        assertTrue(MultimodalPayloadAdapter.supportsNativeVision("OPENCODE"));
    }
}
