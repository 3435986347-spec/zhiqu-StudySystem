package com.zhiqu.service.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.common.BusinessException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.client.RestTemplate;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * OpenCode Go 的模型目录（第三百零七轮）：
 * {@code GET https://opencode.ai/inference/go/v1/models}。
 *
 * <p>表单里的「获取模型」用它：拿回来的 id、显示名、上下文窗口、是否支持图片和思考档位，
 * 选一个就能把「模型名称 / 显示名称 / 上下文窗口」和 capabilities 填上。
 * 地址固定是 OpenCode 的官方目录，不拿用户填的 API 地址去拉（免得变成一个 SSRF 口子）。
 */
@Component
public class OpenCodeCatalog {
    static final String DEFAULT_URL = "https://opencode.ai/inference/go/v1/models";

    private final RestTemplate restTemplate;
    private final ObjectMapper objectMapper;
    private final String url;

    public OpenCodeCatalog(ObjectMapper objectMapper,
                           @Value("${app.ai.opencode.models-url:https://opencode.ai/inference/go/v1/models}") String url) {
        this.objectMapper = objectMapper;
        this.url = url == null || url.isBlank() ? DEFAULT_URL : url.trim();
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(10_000);
        factory.setReadTimeout(20_000);
        this.restTemplate = new RestTemplate(factory);
    }

    /** 只留 type=chat 的模型（34 个里 21 个能用 Chat Completions，其余走 Console 的协议翻译也行）。 */
    public List<Map<String, Object>> list(String apiKey) {
        HttpHeaders headers = new HttpHeaders();
        headers.setAccept(List.of(MediaType.APPLICATION_JSON));
        headers.set(HttpHeaders.USER_AGENT, "zhiqu-ai/1.0");
        if (apiKey != null && !apiKey.isBlank()) {
            headers.setBearerAuth(apiKey.trim());
        }
        try {
            ResponseEntity<String> response = restTemplate.exchange(url, HttpMethod.GET,
                    new HttpEntity<>(headers), String.class);
            return parse(response.getBody());
        } catch (RestClientResponseException e) {
            throw new BusinessException(ProviderFailure.http(e.getStatusCode().value(),
                    e.getResponseBodyAsString(), null, apiKey));
        } catch (BusinessException e) {
            throw e;
        } catch (Exception e) {
            throw new BusinessException("获取 OpenCode 模型列表失败：" + ProviderFailure.io(e, 20));
        }
    }

    private List<Map<String, Object>> parse(String body) {
        JsonNode root;
        try {
            root = objectMapper.readTree(body == null ? "" : body);
        } catch (Exception e) {
            throw new BusinessException("OpenCode 模型列表的返回不是 JSON，没法读");
        }
        JsonNode data = root.path("data");
        if (!data.isArray()) {
            throw new BusinessException("OpenCode 模型列表的返回里没有 data");
        }
        List<Map<String, Object>> rows = new ArrayList<>();
        for (JsonNode m : data) {
            if (!"chat".equals(m.path("type").asText(""))) {
                continue;
            }
            String id = m.path("id").asText("").trim();
            if (id.isEmpty()) {
                continue;
            }
            JsonNode capabilities = m.path("capabilities");
            JsonNode reasoning = capabilities.path("reasoning");
            List<String> efforts = new ArrayList<>();
            for (JsonNode effort : reasoning.path("effort")) {
                if (effort.isTextual() && !effort.asText().isBlank()) {
                    efforts.add(effort.asText());
                }
            }
            boolean vision = false;
            for (JsonNode input : m.path("modalities").path("input")) {
                if (input.asText("").startsWith("image/")) {
                    vision = true;
                    break;
                }
            }
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", id);
            row.put("name", m.path("name").asText(id));
            row.put("description", m.path("description").asText(""));
            row.put("contextWindow", m.path("limit").path("context").asInt(0));
            row.put("maxOutput", m.path("limit").path("output").asInt(0));
            row.put("vision", vision);
            row.put("reasoning", reasoning.path("supported").asBoolean(false));
            row.put("reasoningEfforts", efforts);
            row.put("tools", capabilities.path("tools").path("supported").asBoolean(false));
            rows.add(row);
        }
        return rows;
    }
}
