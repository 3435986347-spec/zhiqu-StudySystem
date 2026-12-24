package com.zhiqu.service.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.zhiqu.common.BusinessException;
import com.zhiqu.entity.AiModelConfig;
import com.zhiqu.service.privacy.SensitiveCryptoService;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 从 {@code AiServiceImpl} 拆出的模型元数据与 Anthropic 载荷支持层：
 * 收口模型展示名清洗、供应商推断、URL/能力归一化、前端模型行视图与 Anthropic 消息格式转换。
 */
public final class AiModelMetadataSupport {

    public record AnthropicExtract(String content, String reasoningSummary) {
    }

    private AiModelMetadataSupport() {
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    public static Map<String, Object> modelRow(AiModelConfig model, boolean system,
                                               ModelProviderClient provider,
                                               SensitiveCryptoService cryptoService) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", model.getId());
        row.put("ownerType", system ? "SYSTEM" : model.getOwnerType());
        row.put("providerType", model.getProviderType());
        String displayName = cleanModelDisplayName(model.getDisplayName());
        row.put("displayName", displayName);
        row.put("apiUrl", model.getApiUrl());
        row.put("apiKeyMasked", cryptoService.maskSecret(model.getEncryptedApiKey()));
        row.put("modelName", model.getModelName());
        row.put("capabilities", model.getCapabilities());
        row.put("capabilityProbeStatus", hasText(model.getCapabilityProbeStatus()) ? model.getCapabilityProbeStatus() : "UNTESTED");
        row.put("visionStatus", hasText(model.getVisionStatus()) ? model.getVisionStatus() : "UNTESTED");
        row.put("reasoningStatus", hasText(model.getReasoningStatus()) ? model.getReasoningStatus() : "UNTESTED");
        row.put("lastProbeAt", model.getLastProbeAt());
        row.put("enabled", model.getEnabled() != null && model.getEnabled() == 1);
        row.put("isDefault", model.getIsDefault() != null && model.getIsDefault() == 1);
        row.put("toolCalling", provider.supportsToolCalling(model));
        row.put("contextWindowTokens", model.getContextWindowTokens());
        row.put("label", displayName + (system ? "（系统）" : "（我的）"));
        row.put("createdAt", model.getCreatedAt());
        row.put("updatedAt", model.getUpdatedAt());
        return row;
    }

    public static boolean hasCapability(AiModelConfig model, String capability) {
        String caps = model == null || model.getCapabilities() == null ? "" : model.getCapabilities().toUpperCase(Locale.ROOT);
        if (caps.contains(capability.toUpperCase(Locale.ROOT))) {
            return true;
        }
        String name = model == null || model.getModelName() == null ? "" : model.getModelName().toLowerCase(Locale.ROOT);
        return "VISION".equalsIgnoreCase(capability)
                && (name.contains("vision") || name.contains("vl") || name.contains("4o") || name.contains("claude-3"));
    }

    public static String cleanModelDisplayName(String value) {
        String text = hasText(value) ? value.trim() : "我的模型";
        while (text.endsWith("（我的）") || text.endsWith("(我的)") || text.endsWith("（系统）") || text.endsWith("(系统)")) {
            text = text
                    .replaceAll("（我的）$", "")
                    .replaceAll("\\(我的\\)$", "")
                    .replaceAll("（系统）$", "")
                    .replaceAll("\\(系统\\)$", "")
                    .trim();
        }
        return hasText(text) ? text : "我的模型";
    }

    public static String inferProviderType(String apiUrl) {
        String url = apiUrl == null ? "" : apiUrl.toLowerCase(Locale.ROOT);
        if (url.contains("opencode.ai")) {
            return OpenCodeRelay.PROVIDER_TYPE;
        }
        if (url.contains("anthropic.com")) {
            return "ANTHROPIC";
        }
        if (url.contains("generativelanguage.googleapis.com") || url.contains("gemini")) {
            return "GEMINI";
        }
        if (url.contains("sensenova") || url.contains("sensetime")) {
            return "SENSENOVA";
        }
        if (url.contains("11434") || url.contains("ollama")) {
            return "OLLAMA";
        }
        if (url.endsWith("/responses") || url.contains("/responses")) {
            return "OPENAI_RESPONSES";
        }
        return "OPENAI_COMPATIBLE";
    }

    public static String normalizeProviderApiUrl(String apiUrl, String providerType, ModelProviderClient provider) {
        String type = provider.normalizeProviderType(providerType);
        String url = hasText(apiUrl) ? apiUrl.trim() : defaultApiUrl(type, provider);
        if ("ANTHROPIC".equals(type)) {
            return provider.resolveAnthropicMessagesUrl(url);
        }
        if ("GEMINI".equals(type)) {
            return url;
        }
        if ("OPENAI_RESPONSES".equals(type)) {
            while (url.endsWith("/")) {
                url = url.substring(0, url.length() - 1);
            }
            if (url.endsWith("/responses")) {
                return url;
            }
            if (url.endsWith("/v1")) {
                return url + "/responses";
            }
            return url + "/v1/responses";
        }
        if ("OLLAMA".equals(type) && !url.endsWith("/chat/completions")) {
            while (url.endsWith("/")) {
                url = url.substring(0, url.length() - 1);
            }
            if (url.endsWith("/v1")) {
                return url + "/chat/completions";
            }
            return url + "/v1/chat/completions";
        }
        if (OpenCodeRelay.isOpenCode(type)) {
            return OpenCodeRelay.normalizeChatUrl(url);
        }
        return provider.resolveChatCompletionsUrl(url);
    }

    public static String defaultApiUrl(String providerType, ModelProviderClient provider) {
        return switch (provider.normalizeProviderType(providerType)) {
            case "ANTHROPIC" -> "https://api.anthropic.com/v1/messages";
            case "OLLAMA" -> "http://localhost:11434/v1/chat/completions";
            case "GEMINI" -> "https://generativelanguage.googleapis.com/v1beta";
            case "OPENAI_RESPONSES" -> "https://api.openai.com/v1/responses";
            case "SENSENOVA" -> "https://api.sensenova.cn/v1/chat/completions";
            case OpenCodeRelay.PROVIDER_TYPE -> OpenCodeRelay.DEFAULT_API_URL;
            default -> "https://api.openai.com/v1/chat/completions";
        };
    }

    public static String defaultModelName(String providerType, ModelProviderClient provider) {
        return switch (provider.normalizeProviderType(providerType)) {
            case "ANTHROPIC" -> "claude-3-5-sonnet-latest";
            case "OLLAMA" -> "llama3.1";
            case "GEMINI" -> "gemini-1.5-pro";
            case "SENSENOVA" -> "SenseNova-6.7-Flash-Lite";
            case OpenCodeRelay.PROVIDER_TYPE -> OpenCodeRelay.DEFAULT_MODEL_NAME;
            default -> "gpt-4o-mini";
        };
    }

    public static String normalizeCapabilities(String value) {
        if (!hasText(value)) {
            return "TEXT";
        }
        String upper = value.toUpperCase(Locale.ROOT);
        List<String> caps = new ArrayList<>();
        if (upper.contains("TEXT")) caps.add("TEXT");
        if (upper.contains("VISION")) caps.add("VISION");
        if (upper.contains("EMBED")) caps.add("EMBEDDING");
        if (upper.contains("WEB") || upper.contains("SEARCH") || upper.contains("联网")) caps.add("WEB_SEARCH");
        if (upper.contains("REASON") || upper.contains("THINK")) caps.add("REASONING");
        return caps.isEmpty() ? "TEXT" : String.join(",", caps);
    }

    public static Map<String, Object> anthropicBody(AiModelConfig config,
                                                    List<Map<String, Object>> messages,
                                                    ModelProviderClient provider) {
        StringBuilder system = new StringBuilder();
        List<Map<String, Object>> anthMessages = new ArrayList<>();
        for (Map<String, Object> message : messages) {
            String role = String.valueOf(message.getOrDefault("role", ""));
            Object content = message.get("content");
            if ("system".equals(role)) {
                if (content != null) {
                    if (system.length() > 0) {
                        system.append("\n\n");
                    }
                    system.append(content);
                }
            } else if ("user".equals(role) || "assistant".equals(role)) {
                anthMessages.add(Map.of("role", role, "content", String.valueOf(content == null ? "" : content)));
            }
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", config.getModelName());
        body.put("max_tokens", ModelProviderClient.MODEL_MAX_TOKENS);
        provider.applyTemperature(body);
        if (system.length() > 0) {
            body.put("system", system.toString());
        }
        body.put("messages", anthMessages);
        return body;
    }

    public static List<Map<String, Object>> toAnthropicContentBlocks(List<Map<String, Object>> userContent) {
        List<Map<String, Object>> blocks = new ArrayList<>();
        for (Map<String, Object> item : userContent) {
            String type = String.valueOf(item.getOrDefault("type", ""));
            if ("text".equals(type)) {
                blocks.add(Map.of("type", "text", "text", String.valueOf(item.getOrDefault("text", ""))));
            } else if ("image_url".equals(type) && item.get("image_url") instanceof Map<?, ?> imageUrl) {
                String url = String.valueOf(imageUrl.get("url"));
                int comma = url.indexOf(',');
                String meta = comma > 0 ? url.substring(0, comma) : "";
                String data = comma > 0 ? url.substring(comma + 1) : url;
                String mediaType = "image/png";
                if (meta.startsWith("data:") && meta.contains(";")) {
                    mediaType = meta.substring(5, meta.indexOf(';'));
                }
                blocks.add(Map.of(
                        "type", "image",
                        "source", Map.of(
                                "type", "base64",
                                "media_type", mediaType,
                                "data", data
                        )
                ));
            }
        }
        return blocks;
    }

    public static AnthropicExtract extractAnthropicResult(JsonNode root) {
        JsonNode content = root.get("content");
        if (content != null && content.isArray()) {
            List<String> parts = new ArrayList<>();
            List<String> thinking = new ArrayList<>();
            for (JsonNode item : content) {
                String type = item.path("type").asText("");
                if ("thinking".equals(type)) {
                    String thought = item.path("thinking").asText("");
                    if (hasText(thought)) {
                        thinking.add(thought);
                    }
                } else {
                    JsonNode text = item.get("text");
                    if (text != null && text.isTextual() && hasText(text.asText())) {
                        parts.add(text.asText());
                    }
                }
            }
            if (!parts.isEmpty()) {
                String reasoning = String.join("\n", thinking);
                if (reasoning.length() > 2000) {
                    reasoning = reasoning.substring(0, 2000);
                }
                return new AnthropicExtract(String.join("\n", parts), reasoning);
            }
        }
        String raw = root.toString();
        throw new BusinessException("Anthropic 接口返回内容为空：" + (raw.length() > 500 ? raw.substring(0, 500) : raw));
    }
}
