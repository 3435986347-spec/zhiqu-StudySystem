package com.zhiqu.service.ai.stream;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.common.BusinessException;
import com.zhiqu.service.ai.OutputLimits;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.client.RestTemplate;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Consumer;

@Component
public class AnthropicMessagesAdapter implements ModelStreamAdapter {
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final RestTemplate restTemplate = AiStreamAdapterSupport.timeoutRestTemplate();

    @Value("${app.ai.temperature:}")
    private String temperature;

    @Override
    public boolean supports(String providerType) {
        return "ANTHROPIC".equals(providerType == null ? "" : providerType.toUpperCase(Locale.ROOT));
    }

    @Override
    public ModelStreamResult stream(ModelStreamRequest request, Consumer<NormalizedStreamEvent> sink) {
        StringBuilder content = new StringBuilder();
        StringBuilder reasoning = new StringBuilder();
        Map<String, Object> usage = new LinkedHashMap<>();
        try {
            Map<String, Object> body = anthropicBody(request);
            body.put("stream", true);
            AiStreamAdapterSupport.applyAnthropicThinking(body, request.reasoningMode(), request.config().getModelName());
            // 输出上限和 OpenAI 兼容那边、命令行同一档（OutputLimits，第五十四轮）；不收就降一档再来
            AiStreamAdapterSupport.StreamEnd end = null;
            RestClientResponseException rejected = null;
            for (int limit : OutputLimits.fallbackLimits(OutputLimits.ANSWER_MAX_TOKENS)) {
                body.put("max_tokens", limit);
                try {
                    end = restTemplate.execute(
                            AiStreamAdapterSupport.resolveAnthropicMessagesUrl(request.config().getApiUrl()),
                            HttpMethod.POST,
                            httpRequest -> {
                                httpRequest.getHeaders().putAll(anthropicHeaders(request));
                                objectMapper.writeValue(httpRequest.getBody(), body);
                            },
                            response -> AiStreamAdapterSupport.readSse(response, objectMapper, (event, root, streamEnd) -> {
                                handleEvent(root, request, sink, content, reasoning, usage);
                                String type = root.path("type").asText("");
                                JsonNode stop = root.at("/delta/stop_reason");
                                if (stop.isTextual()) {
                                    streamEnd.finish(stop.asText());
                                }
                                if ("message_stop".equals(type)) {
                                    streamEnd.finish(null);
                                }
                            }));
                    rejected = null;
                    break;
                } catch (RestClientResponseException e) {
                    if (OutputLimits.rejectsMaxTokens(e.getStatusCode().value(), e.getResponseBodyAsString())
                            && content.length() == 0 && reasoning.length() == 0) {
                        rejected = e;
                        continue;
                    }
                    throw e;
                }
            }
            if (rejected != null) {
                throw rejected;
            }
            AiStreamAdapterSupport.requireComplete(end, true);
            return new ModelStreamResult(content.toString(), reasoning.toString(), usage, end.finishReason);
        } catch (BusinessException e) {
            throw e;
        } catch (RestClientResponseException e) {
            throw AiStreamAdapterSupport.httpError(e, request.apiKey());
        } catch (Exception e) {
            throw AiStreamAdapterSupport.ioError(e);
        }
    }

    private void handleEvent(JsonNode root, ModelStreamRequest request, Consumer<NormalizedStreamEvent> sink,
                             StringBuilder content, StringBuilder reasoning, Map<String, Object> usage) {
        String type = root.path("type").asText("");
        if ("error".equals(type)) {
            throw AiStreamAdapterSupport.inStreamError(root, request.apiKey());
        }
        JsonNode delta = root.path("delta");
        String deltaType = delta.path("type").asText("");
        if ("text_delta".equals(deltaType)) {
            String text = delta.path("text").asText("");
            if (AiStreamAdapterSupport.hasContent(text)) {
                content.append(text);
                sink.accept(NormalizedStreamEvent.message(text));
            }
        }
        if (AiStreamAdapterSupport.isReasoningRequested(request.reasoningMode()) &&
                ("thinking_delta".equals(deltaType) || deltaType.contains("thinking"))) {
            String thought = AiStreamAdapterSupport.firstText(delta.path("thinking"), delta.path("text"));
            if (AiStreamAdapterSupport.hasContent(thought)) {
                reasoning.append(thought);
                sink.accept(NormalizedStreamEvent.reasoning(thought));
            }
        }
        if ("citations_delta".equals(deltaType) && delta.has("citation")) {
            sink.accept(NormalizedStreamEvent.citation(citationFromNode(delta.path("citation"))));
        }
        if (root.has("usage")) {
            JsonNode node = root.path("usage");
            // Anthropic 的 message_start 回 input/cache，message_delta 只回 output：
            // 原来每一帧都 clear，后面的 output 把前面的 input 抹掉（第三百零一轮 F15）。合并。
            int input = node.has("input_tokens") ? node.path("input_tokens").asInt() : intValue(usage.get("promptTokens"));
            int output = node.has("output_tokens") ? node.path("output_tokens").asInt() : intValue(usage.get("completionTokens"));
            int cached = node.has("cache_read_input_tokens")
                    ? node.path("cache_read_input_tokens").asInt() : intValue(usage.get("cachedTokens"));
            int cacheWrite = node.has("cache_creation_input_tokens")
                    ? node.path("cache_creation_input_tokens").asInt() : 0;
            if (node.has("input_tokens") || node.has("output_tokens")
                    || node.has("cache_read_input_tokens") || !usage.isEmpty()) {
                Map<String, Object> row = new LinkedHashMap<>(usage);
                // promptTokens 算总输入（含缓存读/写），cachedTokens 只是命中那一部分；和 OpenAI 的口径一致。
                row.put("promptTokens", input + cached + cacheWrite);
                row.put("completionTokens", output);
                row.put("cachedTokens", cached);
                row.put("totalTokens", input + cached + cacheWrite + output);
                usage.clear();
                usage.putAll(row);
                sink.accept(NormalizedStreamEvent.usage(row));
            }
        }
    }

    private static int intValue(Object value) {
        return value instanceof Number number ? number.intValue() : 0;
    }

    private HttpHeaders anthropicHeaders(ModelStreamRequest request) {
        if (!AiStreamAdapterSupport.hasText(request.apiKey())) {
            throw new BusinessException("Anthropic 模型缺少 API Key");
        }
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(org.springframework.http.MediaType.APPLICATION_JSON);
        headers.set("x-api-key", request.apiKey());
        headers.set("anthropic-version", request.anthropicVersion());
        return headers;
    }

    private Map<String, Object> anthropicBody(ModelStreamRequest request) {
        StringBuilder system = new StringBuilder();
        List<Map<String, Object>> anthMessages = new ArrayList<>();
        for (Map<String, Object> message : request.messages()) {
            String role = String.valueOf(message.getOrDefault("role", ""));
            Object content = message.get("content");
            if ("system".equals(role)) {
                if (content != null) {
                    if (system.length() > 0) system.append("\n\n");
                    system.append(content);
                }
            } else if ("user".equals(role) || "assistant".equals(role)) {
                anthMessages.add(Map.of("role", role, "content", String.valueOf(content == null ? "" : content)));
            }
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", request.config().getModelName());
        body.put("max_tokens", OutputLimits.ANSWER_MAX_TOKENS);   // stream() 里按回退的几档再改
        AiStreamAdapterSupport.applyTemperature(body, temperature);
        if (system.length() > 0) body.put("system", system.toString());
        body.put("messages", anthMessages);
        return body;
    }

    private Map<String, Object> citationFromNode(JsonNode node) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("title", AiStreamAdapterSupport.firstText(node.path("title"), node.path("cited_text")));
        row.put("url", node.path("url").asText(""));
        row.put("snippet", AiStreamAdapterSupport.firstText(node.path("snippet"), node.path("cited_text")));
        row.put("sourceType", "MODEL_CITATION");
        row.put("status", "OK");
        return row;
    }
}
