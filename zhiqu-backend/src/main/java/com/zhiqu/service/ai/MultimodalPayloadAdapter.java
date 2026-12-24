package com.zhiqu.service.ai;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 统一多模态图像载荷适配器：补齐 Gemini（inline_data）与 OpenAI Responses（input_image）
 * 与现有 OpenAI Chat Completions / Anthropic 图像消息的协议齐平。
 */
public final class MultimodalPayloadAdapter {

    public record ImageInput(String mimeType, String base64Data) {
        public ImageInput {
            if (mimeType == null || mimeType.isBlank()) {
                mimeType = "image/png";
            }
            if (base64Data == null) {
                base64Data = "";
            }
        }

        public String dataUrl() {
            return "data:" + mimeType + ";base64," + base64Data;
        }
    }

    private MultimodalPayloadAdapter() {
    }

    public static List<Map<String, Object>> buildContentParts(String providerType, String text, List<ImageInput> images) {
        String normalized = providerType == null ? "OPENAI_COMPATIBLE" : providerType.trim().toUpperCase(Locale.ROOT);
        List<ImageInput> safeImages = images == null ? List.of() : images;
        return switch (normalized) {
            case "ANTHROPIC" -> buildAnthropicParts(text, safeImages);
            case "GEMINI" -> buildGeminiParts(text, safeImages);
            case "OPENAI_RESPONSES" -> buildOpenAiResponsesParts(text, safeImages);
            default -> buildOpenAiChatParts(text, safeImages);
        };
    }

    public static boolean supportsNativeVision(String providerType) {
        if (providerType == null || providerType.isBlank()) {
            return true;
        }
        return switch (providerType.trim().toUpperCase(Locale.ROOT)) {
            case "OPENAI_COMPATIBLE", "OPENAI_RESPONSES", "ANTHROPIC", "GEMINI", "DEEPSEEK", "SENSENOVA",
                 "OPENCODE" -> true;
            default -> false;
        };
    }

    private static List<Map<String, Object>> buildOpenAiChatParts(String text, List<ImageInput> images) {
        List<Map<String, Object>> parts = new ArrayList<>();
        if (text != null && !text.isBlank()) {
            parts.add(Map.of("type", "text", "text", text));
        }
        for (ImageInput img : images) {
            parts.add(Map.of(
                    "type", "image_url",
                    "image_url", Map.of("url", img.dataUrl())
            ));
        }
        return parts;
    }

    private static List<Map<String, Object>> buildOpenAiResponsesParts(String text, List<ImageInput> images) {
        List<Map<String, Object>> parts = new ArrayList<>();
        if (text != null && !text.isBlank()) {
            parts.add(Map.of("type", "input_text", "text", text));
        }
        for (ImageInput img : images) {
            parts.add(Map.of(
                    "type", "input_image",
                    "image_url", img.dataUrl()
            ));
        }
        return parts;
    }

    private static List<Map<String, Object>> buildAnthropicParts(String text, List<ImageInput> images) {
        List<Map<String, Object>> parts = new ArrayList<>();
        for (ImageInput img : images) {
            Map<String, Object> source = new LinkedHashMap<>();
            source.put("type", "base64");
            source.put("media_type", img.mimeType());
            source.put("data", img.base64Data());
            parts.add(Map.of("type", "image", "source", source));
        }
        if (text != null && !text.isBlank()) {
            parts.add(Map.of("type", "text", "text", text));
        }
        return parts;
    }

    private static List<Map<String, Object>> buildGeminiParts(String text, List<ImageInput> images) {
        List<Map<String, Object>> parts = new ArrayList<>();
        if (text != null && !text.isBlank()) {
            parts.add(Map.of("text", text));
        }
        for (ImageInput img : images) {
            Map<String, Object> inline = new LinkedHashMap<>();
            inline.put("mime_type", img.mimeType());
            inline.put("data", img.base64Data());
            parts.add(Map.of("inline_data", inline));
        }
        return parts;
    }
}
