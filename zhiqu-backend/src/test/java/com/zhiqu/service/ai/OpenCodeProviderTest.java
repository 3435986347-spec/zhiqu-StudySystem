package com.zhiqu.service.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import com.zhiqu.entity.AiModelConfig;
import com.zhiqu.service.ai.stream.ModelStreamRequest;
import com.zhiqu.service.ai.stream.OpenAiChatCompatibleAdapter;
import com.zhiqu.service.privacy.SensitiveCryptoService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * 第三百零七轮：OpenCode Provider（Go 套餐）。
 * 它是 OpenAI Chat Completions 的形状，但要带 x-opencode-session（不带 400 MissingSessionID）。
 * 这里用真的本机 HTTP 服务器看发出去的头，以及目录接口读回来的上下文窗口 / 思考档位。
 */
class OpenCodeProviderTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private HttpServer server;
    private final List<Map<String, String>> headers = new ArrayList<>();
    private final List<JsonNode> bodies = new ArrayList<>();

    @AfterEach
    void stop() {
        if (server != null) server.stop(0);
    }

    private String fake(String contentType, String reply) throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", ex -> {
            byte[] raw = ex.getRequestBody().readAllBytes();
            if (raw.length > 0) bodies.add(JSON.readTree(raw));
            Map<String, String> h = new LinkedHashMap<>();
            ex.getRequestHeaders().forEach((k, v) -> h.put(k.toLowerCase(Locale.ROOT), v.get(0)));
            headers.add(h);
            byte[] bytes = reply.getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", contentType);
            ex.sendResponseHeaders(200, bytes.length);
            try (OutputStream out = ex.getResponseBody()) {
                out.write(bytes);
            }
        });
        server.start();
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/chat/completions";
    }

    private static AiModelConfig config(String providerType, String url) {
        AiModelConfig c = new AiModelConfig();
        c.setProviderType(providerType);
        c.setApiUrl(url);
        c.setModelName("deepseek-v4.1-flash");
        c.setEncryptedApiKey("enc");
        return c;
    }

    @Test
    @DisplayName("OPENCODE 是独立的 Provider：归一化后不丢，和 OpenAI 兼容一样支持工具调用")
    void providerRecognized() {
        ModelProviderClient p = new ModelProviderClient(JSON, mock(SensitiveCryptoService.class), "2023-06-01", "");
        assertEquals("OPENCODE", p.normalizeProviderType("opencode"));
        AiModelConfig c = new AiModelConfig();
        c.setProviderType("OPENCODE");
        assertTrue(p.supportsToolCalling(c));
    }

    @Test
    @DisplayName("从文档抄来的 OpenCode 地址（站点根 / inference / go / openai/v1）都补成 Chat Completions")
    void normalizesDocumentedUrls() {
        String want = "https://opencode.ai/inference/go/openai/v1/chat/completions";
        for (String wrote : List.of(
                "https://opencode.ai",
                "https://opencode.ai/inference",
                "https://opencode.ai/inference/go",
                "https://opencode.ai/inference/go/",
                "https://opencode.ai/inference/go/openai/v1",
                "https://opencode.ai/inference/go/chat/completions",
                want)) {
            assertEquals(want, OpenCodeRelay.normalizeChatUrl(wrote), wrote);
        }
    }

    @Test
    @DisplayName("流式请求带 x-opencode-session（用这段对话的值）和自家 UA；别的 Provider 不多带")
    void streamHeaders() throws Exception {
        String sse = "data: {\"choices\":[{\"delta\":{\"content\":\"好\"}}]}\n\n"
                + "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
        String url = fake("text/event-stream", sse);
        new OpenAiChatCompatibleAdapter().stream(new ModelStreamRequest(
                config("OPENCODE", url), "oc_sk_key",
                List.of(Map.of("role", "user", "content", "hi")), "OFF", "2023-06-01", "zhiqu-chat-7"), e -> {
        });
        assertEquals("zhiqu-chat-7", headers.get(0).get("x-opencode-session"));
        assertEquals("zhiqu", headers.get(0).get("x-opencode-client"));
        assertEquals("zhiqu-ai/1.0", headers.get(0).get("user-agent"));

        new OpenAiChatCompatibleAdapter().stream(new ModelStreamRequest(
                config("OPENAI_COMPATIBLE", url), "sk", List.of(Map.of("role", "user", "content", "hi")),
                "OFF", "2023-06-01", "zhiqu-chat-7"), e -> {
        });
        assertFalse(headers.get(1).containsKey("x-opencode-session"), "普通 OpenAI 兼容接口不该多这个头");

        new OpenAiChatCompatibleAdapter().stream(new ModelStreamRequest(
                config("OPENCODE", url), "oc_sk_key", List.of(Map.of("role", "user", "content", "hi")),
                "OFF", "2023-06-01", null), e -> {
        });
        assertTrue(headers.get(2).get("x-opencode-session").startsWith("zhiqu-"),
                "没有对话 id 也要生成一个，不能空着");
        assertFalse(headers.get(2).get("x-opencode-session").equals("zhiqu-chat-7"));
    }

    @Test
    @DisplayName("非流的工具调用（代码 agent 那一轮）也带 x-opencode-session")
    void toolTurnHeader() throws Exception {
        String reply = "{\"choices\":[{\"finish_reason\":\"stop\",\"message\":{\"role\":\"assistant\",\"content\":\"好\"}}]}";
        String url = fake("application/json", reply);
        SensitiveCryptoService crypto = mock(SensitiveCryptoService.class);
        when(crypto.decrypt(any())).thenReturn("oc_sk_key");
        ModelProviderClient p = new ModelProviderClient(JSON, crypto, "2023-06-01", "");
        JsonNode msg = p.callToolTurn(config("OPENCODE", url),
                List.of(Map.of("role", "user", "content", "hi")),
                List.of(Map.of("type", "function", "function", Map.of("name", "x", "parameters", Map.of("type", "object")))),
                ModelProviderClient.ToolTurnLimits.QUICK);
        assertEquals("好", msg.path("content").asText());
        assertTrue(headers.get(0).containsKey("x-opencode-session"), "少了它 OpenCode 会回 400 MissingSessionID");
        assertEquals("Bearer oc_sk_key", headers.get(0).get("authorization"));
    }

    @Test
    @DisplayName("OpenCode 模型目录：只返 chat 模型，带上下文窗口、思考档位、视觉和工具标记；Key 用 Bearer 发")
    void catalog() throws Exception {
        String url = fake("application/json", "{\"data\":["
                + "{\"id\":\"deepseek-v4.1-flash\",\"name\":\"DeepSeek V4.1 Flash 1214\",\"type\":\"chat\","
                + "\"limit\":{\"context\":1000000,\"output\":384000},"
                + "\"modalities\":{\"input\":[\"text\",\"image/png\"]},"
                + "\"capabilities\":{\"reasoning\":{\"supported\":true,\"effort\":[\"low\",\"high\",\"max\"]},"
                + "\"tools\":{\"supported\":true}}},"
                + "{\"id\":\"text-embedding-3-small\",\"type\":\"embedding\"}]}");
        OpenCodeCatalog catalog = new OpenCodeCatalog(JSON, url);
        List<Map<String, Object>> rows = catalog.list("oc_sk_test");
        assertEquals(1, rows.size(), "embedding 不能混进来");
        Map<String, Object> m = rows.get(0);
        assertEquals("deepseek-v4.1-flash", m.get("id"));
        assertEquals("DeepSeek V4.1 Flash 1214", m.get("name"));
        assertEquals(1_000_000, m.get("contextWindow"));
        assertEquals(true, m.get("vision"));
        assertEquals(true, m.get("reasoning"));
        assertEquals(List.of("low", "high", "max"), m.get("reasoningEfforts"));
        assertEquals("Bearer oc_sk_test", headers.get(0).get("authorization"));
    }
}
