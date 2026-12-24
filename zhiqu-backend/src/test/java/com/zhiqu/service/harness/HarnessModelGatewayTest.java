package com.zhiqu.service.harness;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import com.zhiqu.common.BusinessException;
import com.zhiqu.entity.AiModelConfig;
import com.zhiqu.entity.HarnessUsage;
import com.zhiqu.mapper.HarnessUsageMapper;
import com.zhiqu.service.AiService;
import com.zhiqu.service.ai.ModelProviderClient;
import com.zhiqu.service.ai.stream.ModelStreamAdapterFactory;
import com.zhiqu.service.privacy.SensitiveCryptoService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * 模型网关用真的 HTTP 跑：本机起一个假模型，按两家供应商真实的流式格式回。
 * 断言落在「命令行收到了什么事件」「供应商收到了什么请求」这两头，中间怎么实现不管。
 */
class HarnessModelGatewayTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private HttpServer server;
    private final List<JsonNode> requests = Collections.synchronizedList(new ArrayList<>());
    private final List<Map<String, String>> headers = Collections.synchronizedList(new ArrayList<>());

    @AfterEach
    void stop() {
        if (server != null) server.stop(0);
    }

    /** 起假模型：handler 拿到请求体，返回 {状态码, 响应体}。 */
    private String fakeModel(Function<JsonNode, Object[]> handler) throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", ex -> {
            JsonNode body = JSON.readTree(ex.getRequestBody().readAllBytes());
            requests.add(body);
            Map<String, String> h = new LinkedHashMap<>();
            ex.getRequestHeaders().forEach((k, v) -> h.put(k.toLowerCase(), v.get(0)));
            headers.add(h);
            Object[] reply = handler.apply(body);
            byte[] bytes = ((String) reply[1]).getBytes(StandardCharsets.UTF_8);
            ex.getResponseHeaders().add("Content-Type", reply.length > 2 ? (String) reply[2]
                    : (int) reply[0] == 200 ? "text/event-stream" : "application/json");
            ex.sendResponseHeaders((int) reply[0], bytes.length);
            try (OutputStream out = ex.getResponseBody()) {
                out.write(bytes);
            }
        });
        server.start();
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    private static String sse(String... datas) {
        StringBuilder sb = new StringBuilder();
        for (String d : datas) sb.append("data: ").append(d).append("\n\n");
        return sb.toString();
    }

    private final AiService aiService = mock(AiService.class);
    private String harnessTemperature = "0";
    private String harnessReasoning = "off";
    private final HarnessUsageMapper usageMapper = mock(HarnessUsageMapper.class);

    private HarnessModelGateway gateway() {
        SensitiveCryptoService crypto = mock(SensitiveCryptoService.class);
        when(crypto.decrypt(any())).thenReturn("sk-test");
        ModelProviderClient provider = new ModelProviderClient(JSON, crypto, "2023-06-01", "");
        return new HarnessModelGateway(aiService, provider, new ModelStreamAdapterFactory(List.of()), usageMapper, JSON, "2023-06-01", harnessTemperature, harnessReasoning);
    }

    private AiModelConfig model(String type, String url, Integer window) {
        AiModelConfig c = new AiModelConfig();
        c.setId(7L);
        c.setProviderType(type);
        c.setApiUrl(url);
        c.setModelName("fake-model");
        c.setDisplayName("假模型");
        c.setEncryptedApiKey("enc");
        c.setEnabled(1);
        c.setContextWindowTokens(window);
        when(aiService.resolveModel(anyLong(), any())).thenReturn(c);
        return c;
    }

    private static final List<Map<String, Object>> TOOLS = List.of(Map.of("type", "function",
            "function", Map.of("name", "write_file", "parameters", Map.of("type", "object"))));

    private static Map<String, Object> body(List<Map<String, Object>> messages) {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("messages", messages);
        b.put("tools", TOOLS);
        return b;
    }

    private static final List<Map<String, Object>> ASK = List.of(
            Map.of("role", "system", "content", "你是 zhiqu"),
            Map.of("role", "user", "content", "做个小游戏"));

    private final List<String> events = new ArrayList<>();
    private final Map<String, Map<String, Object>> last = new LinkedHashMap<>();

    private HarnessModelGateway.Sink sink() {
        return (name, data) -> {
            events.add(name);
            last.put(name, data);
        };
    }

    @Test
    @DisplayName("OpenAI：工具名一到就报、参数长了就报进度、done 里是拼好的完整调用；请求带着工具与 16384 上限")
    @SuppressWarnings("unchecked")
    void openAi() throws Exception {
        String big = "x".repeat(5000);
        String url = fakeModel(b -> new Object[]{200, sse(
                "{\"choices\":[{\"delta\":{\"content\":\"好的\"}}]}",
                "{\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":\"write_file\",\"arguments\":\"{\\\"path\\\":\\\"g/index.html\\\",\\\"content\\\":\\\"\"}}]}}]}",
                "{\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"" + big + "\"}}]}}]}",
                "{\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"}\"}}]}}]}",
                "{\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}],\"usage\":{\"prompt_tokens\":50,\"completion_tokens\":1300}}",
                "[DONE]")});
        model("OPENAI_COMPATIBLE", url, null);
        gateway().stream(1L, body(ASK), sink());

        assertEquals("start", events.get(0));
        // 先断言两个都在：indexOf 找不到是 -1，只比先后的话「tool_call 根本没发」也会通过（扰动 T10 照出来的）
        assertTrue(events.contains("tool_call") && events.contains("tool_progress"), "工具名与参数进度都要转出去：" + events);
        assertTrue(events.indexOf("tool_call") < events.indexOf("tool_progress"), "工具名要先于参数进度：" + events);
        assertEquals("done", events.get(events.size() - 1));
        Map<String, Object> done = last.get("done");
        assertEquals("tool_calls", done.get("finishReason"));
        Map<String, Object> call = ((List<Map<String, Object>>) ((Map<String, Object>) done.get("message")).get("tool_calls")).get(0);
        String args = String.valueOf(((Map<String, Object>) call.get("function")).get("arguments"));
        assertEquals(5000, JSON.readTree(args).path("content").asText().length(), "参数没有拼完整");

        JsonNode sent = requests.get(0);
        assertEquals(16384, sent.path("max_tokens").asInt());
        assertTrue(sent.has("temperature") && sent.path("temperature").asDouble() == 0.0, "命令行干活的请求默认温度 0（第八十九轮）：" + sent.path("temperature"));
        assertTrue(sent.path("stream").asBoolean());
        assertEquals("write_file", sent.path("tools").path(0).path("function").path("name").asText());
        assertEquals("Bearer sk-test", headers.get(0).get("authorization"), "API Key 由服务器带上");

        ArgumentCaptor<HarnessUsage> usage = ArgumentCaptor.forClass(HarnessUsage.class);
        verify(usageMapper).insert(usage.capture());
        assertEquals(50, usage.getValue().getPromptTokens());
        assertEquals(1300, usage.getValue().getCompletionTokens());
        assertEquals(0, usage.getValue().getEstimated());
        assertEquals(null, usage.getValue().getCachedTokens(), "供应商没报缓存：记 null，不记 0");
        assertFalse(((Map<String, Object>) done.get("usage")).containsKey("cachedTokens"), "没报缓存就不给 cachedTokens：" + done.get("usage"));
    }

    @Test
    @DisplayName("网页代码模式走这里调模型（第九十五轮）：不记进命令行的用量表")
    void 不计量() throws Exception {
        String url = fakeModel(b -> new Object[]{200, sse("{\"choices\":[{\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}],"
                + "\"usage\":{\"prompt_tokens\":10,\"completion_tokens\":1}}", "[DONE]")});
        model("OPENAI_COMPATIBLE", url, null);
        gateway().stream(1L, body(ASK), sink(), false);
        assertEquals("done", events.get(events.size() - 1));
        verify(usageMapper, never()).insert(any(HarnessUsage.class));
    }

    @Test
    @DisplayName("缓存命中数（第九十三轮）：供应商报了就放进 done 的 usage、记进用量表；估算的用量不带它")
    @SuppressWarnings("unchecked")
    void 缓存命中数() throws Exception {
        String url = fakeModel(b -> new Object[]{200, sse(
                "{\"choices\":[{\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}],"
                        + "\"usage\":{\"prompt_tokens\":3000,\"completion_tokens\":7,\"prompt_cache_hit_tokens\":2816,\"prompt_cache_miss_tokens\":184}}",
                "[DONE]")});
        model("OPENAI_COMPATIBLE", url, null);
        gateway().stream(1L, body(ASK), sink());
        Map<String, Object> reported = (Map<String, Object>) last.get("done").get("usage");
        assertEquals(3000, reported.get("promptTokens"));
        assertEquals(2816, reported.get("cachedTokens"));
        ArgumentCaptor<HarnessUsage> row = ArgumentCaptor.forClass(HarnessUsage.class);
        verify(usageMapper).insert(row.capture());
        assertEquals(2816, row.getValue().getCachedTokens());
    }

    @Test
    @DisplayName("供应商嫌输出上限太大（400）：降到 8192 重试一次，这次成功就不报错")
    void 上限回退() throws Exception {
        String url = fakeModel(b -> b.path("max_tokens").asInt() > 8192
                ? new Object[]{400, "{\"error\":{\"message\":\"max_tokens must be less than or equal to 8192\"}}"}
                : new Object[]{200, sse("{\"choices\":[{\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}]}")});
        model("OPENAI_COMPATIBLE", url, null);
        gateway().stream(1L, body(ASK), sink());
        assertEquals(List.of(16384, 8192), requests.stream().map(r -> r.path("max_tokens").asInt()).toList());
        assertEquals(8192, last.get("done").get("maxTokens"));
        assertFalse(events.contains("error"));
    }

    @Test
    @DisplayName("第八十九轮：供应商不认 temperature（400 里提到它）—— 去掉它原样重试一次，这次成功就不报错；输出上限不变")
    void 温度不认就去掉() throws Exception {
        String url = fakeModel(b -> b.has("temperature")
                ? new Object[]{400, "{\"error\":{\"message\":\"Unsupported value: 'temperature' does not support 0 with this model.\"}}"}
                : new Object[]{200, sse("{\"choices\":[{\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}]}")});
        model("OPENAI_COMPATIBLE", url, null);
        gateway().stream(1L, body(ASK), sink());
        assertEquals(2, requests.size(), "只重试一次");
        assertTrue(requests.get(0).has("temperature"));
        assertFalse(requests.get(1).has("temperature"), "重试时去掉 temperature");
        assertEquals(List.of(16384, 16384), requests.stream().map(r -> r.path("max_tokens").asInt()).toList(), "温度的事不降输出上限");
        assertFalse(events.contains("error"));
    }

    @Test
    @DisplayName("第八十九轮：harness-temperature 留空就跟 app.ai.temperature（默认空 = 不发）；提到 temperature 的 400 在没发温度时不重试")
    void 温度留空不发() throws Exception {
        harnessTemperature = "";
        String url = fakeModel(b -> new Object[]{400, "{\"error\":{\"message\":\"temperature is deprecated for this model\"}}"});
        model("OPENAI_COMPATIBLE", url, null);
        assertThrows(HarnessModelGateway.ModelCallException.class, () -> gateway().stream(1L, body(ASK), sink()));
        assertEquals(1, requests.size());
        assertFalse(requests.get(0).has("temperature"));
    }

    @Test
    @DisplayName("别的 400 不重试，原样说出供应商的原因，并标成「重试也没用」")
    void 别的错误不重试() throws Exception {
        String url = fakeModel(b -> new Object[]{400, "{\"error\":{\"message\":\"invalid api key\"}}"});
        model("OPENAI_COMPATIBLE", url, null);
        HarnessModelGateway.ModelCallException e = assertThrows(HarnessModelGateway.ModelCallException.class,
                () -> gateway().stream(1L, body(ASK), sink()));
        assertTrue(e.getMessage().contains("invalid api key"), e.getMessage());
        assertFalse(e.retryable());
        assertEquals(1, requests.size());
    }

    @Test
    @DisplayName("供应商 503 / 429、连不上：标成可重试（命令行在还没输出时会自己重来）")
    void 临时错误可重试() throws Exception {
        String url = fakeModel(b -> new Object[]{503, "{\"error\":{\"message\":\"overloaded\"}}"});
        model("OPENAI_COMPATIBLE", url, null);
        assertTrue(assertThrows(HarnessModelGateway.ModelCallException.class,
                () -> gateway().stream(1L, body(ASK), sink())).retryable());
        server.stop(0);
        server = null;
        model("OPENAI_COMPATIBLE", "http://127.0.0.1:1", null);
        HarnessModelGateway.ModelCallException down = assertThrows(HarnessModelGateway.ModelCallException.class,
                () -> gateway().stream(1L, body(ASK), sink()));
        assertTrue(down.retryable(), down.getMessage());
        assertTrue(HarnessModelGateway.retryableStatus(429));
        assertFalse(HarnessModelGateway.retryableStatus(401));
    }

    @Test
    @DisplayName("Anthropic：system 在顶层、工具结果变成 tool_result、x-api-key 由服务器带上；回来的是 OpenAI 格式")
    @SuppressWarnings("unchecked")
    void anthropic() throws Exception {
        String url = fakeModel(b -> new Object[]{200, sse(
                "{\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":9}}}",
                "{\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"t1\",\"name\":\"write_file\",\"input\":{}}}",
                "{\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"path\\\":\\\"a.html\\\"}\"}}",
                "{\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"},\"usage\":{\"output_tokens\":5}}")});
        model("ANTHROPIC", url, null);
        List<Map<String, Object>> loop = new ArrayList<>(ASK);
        loop.add(Map.of("role", "assistant", "content", "", "tool_calls", List.of(
                Map.of("id", "t0", "type", "function", "function", Map.of("name", "list_files", "arguments", "{}")))));
        loop.add(Map.of("role", "tool", "tool_call_id", "t0", "content", "（空目录）"));
        gateway().stream(1L, body(loop), sink());

        JsonNode sent = requests.get(0);
        assertEquals("你是 zhiqu", sent.path("system").path(0).path("text").asText(), "Anthropic 的系统提示是带缓存标记的块（第一百零四轮）");
        assertEquals("tool_result", sent.path("messages").path(2).path("content").path(0).path("type").asText(), sent.toString());
        assertEquals("write_file", sent.path("tools").path(0).path("name").asText());
        assertTrue(sent.path("tools").path(0).has("input_schema"));
        assertEquals("sk-test", headers.get(0).get("x-api-key"));
        assertEquals(0.0, sent.path("temperature").asDouble(-1), "Anthropic 那条也带温度 0（不认时同样去掉重试）");
        Map<String, Object> msg = (Map<String, Object>) last.get("done").get("message");
        assertEquals("t1", ((List<Map<String, Object>>) msg.get("tool_calls")).get(0).get("id"));
        assertEquals("tool_calls", last.get("done").get("finishReason"));
    }

    @Test
    @DisplayName("不支持工具调用的模型带着工具来：直接说清楚，一个请求都不发")
    void 不支持工具() throws Exception {
        String url = fakeModel(b -> new Object[]{200, sse()});
        model("GEMINI", url, null);
        BusinessException e = assertThrows(BusinessException.class, () -> gateway().stream(1L, body(ASK), sink()));
        assertTrue(e.getMessage().contains("不支持工具调用"), e.getMessage());
        assertTrue(requests.isEmpty());
    }

    @Test
    @DisplayName("本机模型不需要额外开关：实际收到请求并返回完整回答")
    void localModelEndpoint() throws Exception {
        String url = fakeModel(b -> new Object[]{200, sse(
                "{\"choices\":[{\"delta\":{\"content\":\"本机模型回答\"},\"finish_reason\":\"stop\"}]}", "[DONE]")});
        model("OPENAI_COMPATIBLE", url, null);
        assertDoesNotThrow(() -> gateway().stream(1L, body(ASK), sink()));
        assertEquals(1, requests.size(), "本机模型应实际收到请求");
        assertEquals("本机模型回答", ((Map<?, ?>) last.get("done").get("message")).get("content"));
        verify(usageMapper).insert(any(HarnessUsage.class));
    }

    @Test
    @DisplayName("按模型的上下文窗口裁：窗口小的模型，最早的几轮被丢掉，start 里说出丢了几条")
    void 按窗口裁() throws Exception {
        String url = fakeModel(b -> new Object[]{200, sse("{\"choices\":[{\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}]}")});
        model("OPENAI_COMPATIBLE", url, 8000);
        List<Map<String, Object>> longChat = new ArrayList<>();
        longChat.add(Map.of("role", "system", "content", "系统"));
        for (int i = 0; i < 20; i++) {
            longChat.add(Map.of("role", "user", "content", "第" + i + "轮" + "字".repeat(500)));
            longChat.add(Map.of("role", "assistant", "content", "答".repeat(500)));
        }
        gateway().stream(1L, body(longChat), sink());
        int dropped = ((Number) last.get("start").get("droppedMessages")).intValue();
        assertTrue(dropped > 0, "窗口 8000 的模型不该收到 2 万字");
        assertEquals(longChat.size() - dropped, requests.get(0).path("messages").size());
        assertEquals(4000, last.get("start").get("maxTokens"), "输出上限不超过窗口的一半");
    }

    @Test
    @DisplayName("命令行断开（发事件失败）：抛 ClientGone，不再往下读")
    void 断开() throws Exception {
        String url = fakeModel(b -> new Object[]{200, sse(
                "{\"choices\":[{\"delta\":{\"content\":\"一\"}}]}", "{\"choices\":[{\"delta\":{\"content\":\"二\"}}]}")});
        model("OPENAI_COMPATIBLE", url, null);
        List<String> seen = new ArrayList<>();
        assertThrows(HarnessModelGateway.ClientGone.class, () -> gateway().stream(1L, body(ASK), (name, data) -> {
            seen.add(name);
            if ("delta".equals(name)) throw new IOException("Broken pipe");
        }));
        assertEquals(List.of("start", "delta"), seen, "断开之后不该再发");
        verify(usageMapper, never()).insert(any(HarnessUsage.class));
    }

    // ── 第十九轮：供应商那一侧不配合 ─────────────────────────────────────

    private HarnessModelGateway.ModelCallException failure(Function<JsonNode, Object[]> handler) throws Exception {
        model("OPENAI_COMPATIBLE", fakeModel(handler), null);
        HarnessModelGateway.ModelCallException e = assertThrows(HarnessModelGateway.ModelCallException.class,
                () -> gateway().stream(1L, body(ASK), sink()));
        assertFalse(events.contains("done"), "出了错就不该再发 done：" + events);
        for (String leak : List.of("http://", "I/O error", "Source:", "sk-test")) {
            assertFalse(e.getMessage().contains(leak), "给终端的话里不该有「" + leak + "」：" + e.getMessage());
        }
        return e;
    }

    @Test
    @DisplayName("说到一半连接断了（没有 [DONE]、没有 finish_reason）：不发 done，说「没说完」；已经输出过就不可重试（重来会重复），还没输出过可以")
    void 说到一半断开() throws Exception {
        HarnessModelGateway.ModelCallException after = failure(b -> new Object[]{200, sse(
                "{\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"c1\",\"function\":{\"name\":\"write_file\",\"arguments\":\"{\\\"path\\\":\"}}]}}]}")});
        assertTrue(after.getMessage().contains("没说完"), after.getMessage());
        assertFalse(after.retryable(), "半截的工具调用已经转给命令行了");
        server.stop(0);
        events.clear();
        HarnessModelGateway.ModelCallException before = failure(b -> new Object[]{200, sse(
                "{\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}")});
        assertTrue(before.getMessage().contains("没说完"), before.getMessage());
        assertTrue(before.retryable(), "一个字都还没收到：可以原样重来");
    }

    @Test
    @DisplayName("有 finish_reason 没有 [DONE]：算说完了（有的供应商不发 [DONE]）")
    void 只有finishReason() throws Exception {
        model("OPENAI_COMPATIBLE", fakeModel(b -> new Object[]{200, sse(
                "{\"choices\":[{\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}]}")}), null);
        gateway().stream(1L, body(ASK), sink());
        assertEquals("done", events.get(events.size() - 1));
    }

    @Test
    @DisplayName("接口地址填成了官网（200 回一页 HTML）：说地址可能填错了，不可重试（原来是一个空的 done）")
    void 回的是网页() throws Exception {
        HarnessModelGateway.ModelCallException e = failure(b -> new Object[]{200, "<!doctype html><html><body>Welcome</body></html>", "text/html"});
        assertTrue(e.getMessage().contains("「接口地址」可能填错了"), e.getMessage());
        assertFalse(e.retryable());
    }

    @Test
    @DisplayName("空回答（直接 [DONE]）：说什么都没说，可以重试（原来发一个空的 done，那一轮一个字不打就结束）")
    void 空回答() throws Exception {
        HarnessModelGateway.ModelCallException e = failure(b -> new Object[]{200, sse("[DONE]")});
        assertTrue(e.getMessage().contains("什么都没说"), e.getMessage());
        assertTrue(e.retryable());
    }

    @Test
    @DisplayName("流里一块 JSON 坏了：说数据格式不对、不可重试（原来说成「连不上模型服务：I/O error on POST request for http://…」还标可重试）")
    void 坏JSON() throws Exception {
        HarnessModelGateway.ModelCallException e = failure(b -> new Object[]{200,
                "data: {\"choices\":[{\"delta\":{\"content\":\"坏\n\n"});
        assertTrue(e.getMessage().contains("不是合法的 JSON"), e.getMessage());
        assertFalse(e.retryable());
    }

    @Test
    @DisplayName("key 错（401，报错里回显了 key）：说「API Key 不对」，key 遮住")
    void key错() throws Exception {
        HarnessModelGateway.ModelCallException e = failure(b -> new Object[]{401,
                "{\"error\":{\"message\":\"Incorrect API key provided: sk-test\"}}"});
        assertTrue(e.getMessage().contains("API Key 不对"), e.getMessage());
        assertFalse(e.retryable());
    }
    // ── 第一百零四轮：给 Claude 标缓存（用户：Opus 5.5 命中率只有 9%）。DeepSeek 自动缓存，Claude 不标就是全价 ──

    private static final String OK_CHUNK = "{\"choices\":[{\"delta\":{\"content\":\"好\"},\"finish_reason\":\"stop\"}]}";

    private List<Map<String, Object>> toolLoop() {
        List<Map<String, Object>> loop = new ArrayList<>(ASK);
        loop.add(Map.of("role", "assistant", "content", "", "tool_calls", List.of(
                Map.of("id", "t0", "type", "function", "function", Map.of("name", "list_files", "arguments", "{}")))));
        loop.add(Map.of("role", "tool", "tool_call_id", "t0", "content", "（空目录）"));
        return loop;
    }

    private static int marks(JsonNode request) {
        return request.toString().split("cache_control", -1).length - 1;
    }

    @Test
    @DisplayName("Anthropic 接口：系统提示和最后一条消息的最后一块带 cache_control（滚动），别处不标")
    void Anthropic标缓存() throws Exception {
        String url = fakeModel(b -> new Object[]{200, sse(
                "{\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":10,\"cache_read_input_tokens\":900,\"cache_creation_input_tokens\":90}}}",
                "{\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"好\"}}",
                "{\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":5}}")});
        model("ANTHROPIC", url, null);
        gateway().stream(1L, body(toolLoop()), sink());
        JsonNode sent = requests.get(0);
        assertEquals("ephemeral", sent.path("system").path(0).path("cache_control").path("type").asText(), sent.toString());
        JsonNode messages = sent.path("messages");
        JsonNode lastBlock = messages.path(messages.size() - 1).path("content").path(0);
        assertEquals("tool_result", lastBlock.path("type").asText());
        assertEquals("ephemeral", lastBlock.path("cache_control").path("type").asText(), sent.toString());
        assertEquals(2, marks(sent), "只标两处：" + sent);
        Map<?, ?> usage = (Map<?, ?>) last.get("done").get("usage");
        assertEquals(900, usage.get("cachedTokens"), "命中数要报回去：" + usage);
        assertEquals(1000, usage.get("promptTokens"), "输入的总数含缓存读写：" + usage);
    }

    @Test
    @DisplayName("OpenAI 兼容接口 + 模型名带 claude（中转）：系统提示和最后一条消息拆成带 cache_control 的块；中转照搬的 cache_read_input_tokens 也认")
    void 中转的Claude标缓存() throws Exception {
        String url = fakeModel(b -> new Object[]{200, sse(OK_CHUNK,
                "{\"choices\":[],\"usage\":{\"prompt_tokens\":1000,\"completion_tokens\":5,\"cache_read_input_tokens\":800}}")});
        model("OPENAI_COMPATIBLE", url, null).setModelName("Claude-opus-5-5");
        HarnessModelGateway gateway = gateway();
        gateway.stream(1L, body(toolLoop()), sink());
        gateway.stream(1L, body(toolLoop()), sink());
        assertEquals(2, marks(requests.get(1)), "成功了下一次还要接着标：" + requests.get(1));
        JsonNode sent = requests.get(0);
        JsonNode messages = sent.path("messages");
        assertEquals("你是 zhiqu", messages.path(0).path("content").path(0).path("text").asText(), sent.toString());
        assertEquals("ephemeral", messages.path(0).path("content").path(0).path("cache_control").path("type").asText());
        JsonNode lastMessage = messages.path(messages.size() - 1);
        assertEquals("tool", lastMessage.path("role").asText());
        assertEquals("（空目录）", lastMessage.path("content").path(0).path("text").asText());
        assertEquals("ephemeral", lastMessage.path("content").path(0).path("cache_control").path("type").asText());
        assertTrue(messages.path(1).path("content").isTextual(), "中间的消息不动：" + sent);
        assertEquals(2, marks(sent));
        assertEquals(800, ((Map<?, ?>) last.get("done").get("usage")).get("cachedTokens"));
    }

    @Test
    @DisplayName("第三处断点和 1 小时：系统提示用 1 小时；上一次压缩留下的那一段（摘要 + 还回去的工作状态）的结尾标一处；最后一条照旧。只认 5 分钟的中转退回去并记住")
    void 三处断点和一小时() throws Exception {
        String url = fakeModel(b -> b.toString().contains("\"ttl\"")
                ? new Object[]{400, "{\"error\":{\"message\":\"cache_control.ttl: Extra inputs are not permitted\"}}"}
                : new Object[]{200, sse(
                "{\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":10}}}",
                "{\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"好\"}}",
                "{\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":5}}")});
        model("ANTHROPIC", url, null);
        List<Map<String, Object>> compacted = new ArrayList<>();
        compacted.add(Map.of("role", "system", "content", "你是 zhiqu"));
        compacted.add(Map.of("role", "user", "content", "【之前对话的摘要（已压缩，原文 40 条）】\n#### 第 1 段\n## 目标\n改天空"));
        compacted.add(Map.of("role", "assistant", "content", "好的，我已经了解之前的进展，接着做。"));
        compacted.add(Map.of("role", "user", "content", "（对话刚压缩过。下面是命令行记着的工作状态……）\n\n## 工作状态"));
        compacted.add(Map.of("role", "assistant", "content", "接着改"));
        compacted.add(Map.of("role", "user", "content", "继续"));
        HarnessModelGateway gateway = gateway();
        gateway.stream(1L, body(compacted), sink());
        assertEquals(2, requests.size(), "带 1 小时被拒，退回 5 分钟就成了");
        JsonNode first = requests.get(0);
        assertEquals("1h", first.path("system").path(0).path("cache_control").path("ttl").asText(), "系统提示那一段用 1 小时：" + first);
        JsonNode sent = requests.get(1);
        assertTrue(sent.path("system").path(0).path("cache_control").path("ttl").isMissingNode(), "退回 5 分钟：不带 ttl");
        assertEquals(3, marks(sent), "三处：系统提示、压缩留下的那一段的结尾、最后一条：" + sent);
        JsonNode messages = sent.path("messages");
        int marked = -1;
        for (int i = 0; i < messages.size() - 1; i++) {
            if (messages.path(i).toString().contains("cache_control")) marked = i;
        }
        assertTrue(messages.path(marked).toString().contains("对话刚压缩过"), "第三处要标在还回去的工作状态那条上（它后面才是会变的）：" + messages.path(marked));
        assertTrue(first.path("messages").toString().contains("cache_control") && !first.path("messages").toString().contains("\"ttl\""),
                "历史里的断点还是 5 分钟（用户定的：整段用不用 1 小时量过再定）");
        gateway.stream(1L, body(compacted), sink());
        assertEquals(3, requests.size(), "记住了：这家不认 1 小时，下一次直接带 5 分钟的");
        assertEquals(3, marks(requests.get(2)));
        assertFalse(requests.get(2).toString().contains("\"ttl\""));
        // 没压缩过的对话：没有第三处
        assertEquals(-1, PromptCacheMarks.boundary(toolLoop()));
        // 只有摘要、没有还回去的那条（没有工作状态时）：标在摘要上
        assertEquals(1, PromptCacheMarks.boundary(compacted.subList(0, 3)));
    }

    @Test
    @DisplayName("DeepSeek 这类自动缓存的不标：请求和原来一模一样")
    void 别的模型不标() throws Exception {
        String url = fakeModel(b -> new Object[]{200, sse(OK_CHUNK)});
        model("OPENAI_COMPATIBLE", url, null).setModelName("deepseek-flash");
        gateway().stream(1L, body(toolLoop()), sink());
        assertEquals(0, marks(requests.get(0)), requests.get(0).toString());
        assertTrue(requests.get(0).path("messages").path(0).path("content").isTextual());
    }

    @Test
    @DisplayName("中转不认缓存标记（400，不一定提到它）：去掉重试一次，成功就记住、下一次不再标；还是 400 就照常报错、也不记（错不在标记）")
    void 标记被拒就记住() throws Exception {
        String url = fakeModel(b -> b.toString().contains("cache_control")
                ? new Object[]{400, "{\"error\":{\"message\":\"messages[0].content must be a string\"}}"}
                : new Object[]{200, sse(OK_CHUNK)});
        model("OPENAI_COMPATIBLE", url, null).setModelName("claude-opus-5-5");
        HarnessModelGateway gateway = gateway();
        gateway.stream(1L, body(ASK), sink());
        // 第一百四十轮起先退回 5 分钟再去掉：带 1 小时、带 5 分钟、不带
        assertEquals(3, requests.size(), "一次带 1 小时、一次带 5 分钟、一次不带");
        assertTrue(requests.get(0).toString().contains("\"ttl\":\"1h\"") && !requests.get(1).toString().contains("ttl") && marks(requests.get(1)) > 0);
        assertFalse(events.contains("error"));
        gateway.stream(1L, body(ASK), sink());
        assertEquals(4, requests.size(), "记住了：这次一上来就不带，不再挨 400");
        assertEquals(0, marks(requests.get(3)));
    }

    @Test
    @DisplayName("别的原因的 400：去掉标记也不行就照常报错，下一次还标（不能因为一次坏请求就永远不缓存）")
    void 别的400不记() throws Exception {
        String url = fakeModel(b -> new Object[]{400, "{\"error\":{\"message\":\"invalid request\"}}"});
        model("OPENAI_COMPATIBLE", url, null).setModelName("claude-opus-5-5");
        HarnessModelGateway gateway = gateway();
        assertThrows(RuntimeException.class, () -> gateway.stream(1L, body(ASK), sink()));
        assertEquals(3, requests.size());
        assertThrows(RuntimeException.class, () -> gateway.stream(1L, body(ASK), sink()));
        assertTrue(marks(requests.get(3)) > 0 && requests.get(3).toString().contains("\"ttl\":\"1h\""), "不该记住：下一次还带标记，1 小时也还带");
    }

    @Test
    @DisplayName("温度被拒也记住（Opus 5.5 不收 temperature，原来每一轮都先挨一个 400）")
    void 温度被拒就记住() throws Exception {
        String url = fakeModel(b -> b.has("temperature")
                ? new Object[]{400, "{\"error\":{\"message\":\"temperature is not supported on this model\"}}"}
                : new Object[]{200, sse(OK_CHUNK)});
        model("OPENAI_COMPATIBLE", url, null);
        HarnessModelGateway gateway = gateway();
        gateway.stream(1L, body(ASK), sink());
        gateway.stream(1L, body(ASK), sink());
        assertEquals(3, requests.size(), "第二次不该再挨 400");
        assertFalse(requests.get(2).has("temperature"));
    }

    @Test
    @DisplayName("OpenCode：走 OpenAI 协议并带 x-opencode-session（用命令行带上来的会话 id）；没有 id 也生成一个，不能空着")
    void openCode() throws Exception {
        String url = fakeModel(b -> new Object[]{200, sse(OK_CHUNK)});
        model("OPENCODE", url, null);
        Map<String, Object> withSession = body(ASK);
        withSession.put("sessionId", "sess-a");
        gateway().stream(1L, withSession, sink());
        assertEquals("done", events.get(events.size() - 1));
        assertEquals("zhiqu-1-sess-a", headers.get(0).get("x-opencode-session"));
        assertEquals("zhiqu", headers.get(0).get("x-opencode-client"));
        assertEquals("zhiqu-ai/1.0", headers.get(0).get("user-agent"));

        events.clear();
        headers.clear();
        model("OPENCODE", url, null);
        gateway().stream(1L, body(ASK), sink());
        String random = headers.get(0).get("x-opencode-session");
        assertTrue(random != null && random.startsWith("zhiqu-"), "没有 sessionId 时也要生成一个值：" + random);
        assertFalse(random.equals("zhiqu-1-sess-a"));
    }
}
