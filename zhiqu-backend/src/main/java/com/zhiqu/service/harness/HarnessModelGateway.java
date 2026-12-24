package com.zhiqu.service.harness;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.common.BusinessException;
import com.zhiqu.entity.AiModelConfig;
import com.zhiqu.entity.HarnessUsage;
import com.zhiqu.mapper.HarnessUsageMapper;
import com.zhiqu.service.AiService;
import com.zhiqu.service.ai.AnthropicFormat;
import com.zhiqu.service.ai.ModelProviderClient;
import com.zhiqu.service.ai.OpenCodeRelay;
import com.zhiqu.service.ai.ProviderFailure;
import com.zhiqu.service.ai.OutputLimits;
import com.zhiqu.service.ai.ToolStreamAccumulator;
import com.zhiqu.service.ai.stream.AiStreamAdapterSupport;
import com.zhiqu.service.ai.stream.ModelStreamAdapterFactory;
import com.zhiqu.service.ai.stream.ModelStreamRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.client.RestTemplate;

import java.io.IOException;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 模型网关：命令行把整段对话和工具声明交过来，这里替它调模型、把增量原样流回去。
 *
 * <p>API Key 只在服务器上 —— 命令行拿不到、也不需要拿到。网关不跑工具、不改对话：
 * 循环在客户端，这里只做四件事：
 * <ol>
 *   <li><b>协议翻译</b>：OpenAI 兼容与 Anthropic 两种工具协议，对命令行都是同一种格式（{@link AnthropicFormat}）。</li>
 *   <li><b>按上下文窗口裁剪</b>：最后一道保险（{@link HarnessContext}），裁了多少在 {@code start} 事件里说。</li>
 *   <li><b>进度</b>：正文增量、工具名、工具参数长度都实时转出去 —— 模型写大文件时不会是一段沉默。</li>
 *   <li><b>计量</b>：每次调用记一行 {@code harness_usage}；供应商不报就估，并标 {@code estimated}。</li>
 * </ol>
 *
 * <h2>单次输出上限的回退</h2>
 *
 * <p>写一整个文件需要大的输出上限（默认 16384），但有的供应商上限更小，超了直接 400。
 * 这时按 8192 → 4096 再试 —— 只在还没有任何输出时重试（400 本来就发生在流开始之前）。
 */
@Service
public class HarnessModelGateway {
    private static final Logger log = LoggerFactory.getLogger(HarnessModelGateway.class);

    /** 默认的输出上限：和网页写回答那一次同一档（OutputLimits，第五十四轮挪过去的回退也在那里） */
    static final int DEFAULT_MAX_TOKENS = OutputLimits.ANSWER_MAX_TOKENS;
    static final int MAX_MAX_TOKENS = 32_000;
    static final int MAX_MESSAGES = 4_000;
    static final int MAX_TOTAL_CHARS = 8_000_000;
    static final int MAX_TOOLS = 256;
    /** 图单独限（第一百三十七轮）：一次请求里最多这么多张、每张 base64 最多这么多字（约 8MB 的图）。 */
    static final int MAX_IMAGES = 40;
    static final int MAX_IMAGE_CHARS = 11_500_000;
    /** 工具参数进度最多隔这么多字报一次。 */
    static final int PROGRESS_STEP_CHARS = 2_048;
    private static final Set<String> ROLES = Set.of("system", "user", "assistant", "tool");

    public interface Sink {
        void event(String name, Map<String, Object> data) throws IOException;
    }

    /**
     * 模型调用失败，带着「值不值得重试」。供应商限流（429）、服务端错误（5xx）、网络超时 / 断开是临时的，
     * 命令行在还没有输出的时候会自己重来；参数错误、Key 不对这类重试也没用。
     */
    public static final class ModelCallException extends BusinessException {
        private final boolean retryable;

        public ModelCallException(String message, boolean retryable) {
            super(message);
            this.retryable = retryable;
        }

        public boolean retryable() {
            return retryable;
        }
    }

    static boolean retryableStatus(int status) {
        return ProviderFailure.retryable(status);
    }

    /** 两次读之间最多等多久：推理模型在第一个字之前可能要想很久。 */
    static final int READ_TIMEOUT_SECONDS = 180;

    /** 客户端断开：不再往回发，也不再读上游。 */
    public static final class ClientGone extends RuntimeException {
        ClientGone(Throwable cause) {
            super(cause);
        }
    }

    private final AiService aiService;
    private final ModelProviderClient provider;
    private final ModelStreamAdapterFactory adapters;
    private final HarnessUsageMapper usageMapper;
    private final ObjectMapper json;
    private final String anthropicVersion;
    private final RestTemplate restTemplate;
    /** 命令行干活的请求用的采样温度（app.ai.harness-temperature，默认 0）；null = 跟 app.ai.temperature 一样 */
    private final Double harnessTemperature;
    /** 这个进程里被供应商拒过的：不再发 temperature / 缓存标记（键是模型 ID + 地址 + 模型名，改了配置就重新试） */
    private final Set<String> noTemperature = ConcurrentHashMap.newKeySet();
    private final Set<String> noCacheMarks = ConcurrentHashMap.newKeySet();
    /** 同上：不认 1 小时 TTL 的（第一百四十轮）—— 退回 5 分钟，标记照留 */
    private final Set<String> noLongTtl = ConcurrentHashMap.newKeySet();
    /** 同上：思考参数不收的（第一百零八轮）、回放思考被拒的（历史改过、签名失效，再带也是 400） */
    private final Set<String> noReasoning = ConcurrentHashMap.newKeySet();
    private final Set<String> noReplay = ConcurrentHashMap.newKeySet();
    private com.zhiqu.service.billing.UsageMeteringAndBillingService billingService;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    public void setBillingService(com.zhiqu.service.billing.UsageMeteringAndBillingService billingService) {
        this.billingService = billingService;
    }
    /** 请求没说档位时用的（app.ai.harness-reasoning，默认 off：第十二、五十四轮关思考的理由是真的，量过再改） */
    private final String defaultReasoning;

    public HarnessModelGateway(AiService aiService, ModelProviderClient provider, ModelStreamAdapterFactory adapters,
                               HarnessUsageMapper usageMapper, ObjectMapper json,
                               @Value("${app.ai.anthropic-version:2023-06-01}") String anthropicVersion,
                               @Value("${app.ai.harness-temperature:0}") String harnessTemperature,
                               @Value("${app.ai.harness-reasoning:off}") String harnessReasoning) {
        this.harnessTemperature = parseTemperature(harnessTemperature);
        this.defaultReasoning = com.zhiqu.service.ai.stream.ReasoningEffort.normalize(harnessReasoning);
        this.aiService = aiService;
        this.provider = provider;
        this.adapters = adapters;
        this.usageMapper = usageMapper;
        this.json = json;
        this.anthropicVersion = anthropicVersion;
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(10_000);
        factory.setReadTimeout(READ_TIMEOUT_SECONDS * 1000);
        this.restTemplate = new RestTemplate(factory);
    }

    /** 请求体校验 + 规整。纯函数，判据直接喂。 */
    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> validMessages(Object raw) {
        if (!(raw instanceof List<?> list) || list.isEmpty()) {
            throw new BusinessException("messages 不能为空");
        }
        if (list.size() > MAX_MESSAGES) {
            throw new BusinessException("对话太长（" + list.size() + " 条），请先压缩（/compact）");
        }
        List<Map<String, Object>> out = new ArrayList<>();
        long chars = 0;
        int images = 0;
        for (Object item : list) {
            if (!(item instanceof Map<?, ?> m)) {
                throw new BusinessException("messages 里每一项都要是对象");
            }
            String role = String.valueOf(m.get("role"));
            if (!ROLES.contains(role)) {
                throw new BusinessException("不认识的消息角色：" + role);
            }
            Object content = m.get("content");
            chars += textChars(content);
            images += imageCount(content);
            Object calls = m.get("tool_calls");
            chars += calls == null ? 0 : String.valueOf(calls).length();
            Object thought = m.get(ReasoningHistory.CONTENT);
            chars += thought == null ? 0 : String.valueOf(thought).length();
            out.add(new LinkedHashMap<>((Map<String, Object>) m));
        }
        if (chars > MAX_TOTAL_CHARS) {
            throw new BusinessException("对话内容太大，请先压缩（/compact）");
        }
        if (images > MAX_IMAGES) {
            throw new BusinessException("对话里的图太多（" + images + " 张，最多 " + MAX_IMAGES + " 张），请先压缩（/compact）");
        }
        return out;
    }

    /**
     * 内容里的文字有多少字。<b>图的 base64 不算</b>（第一百三十七轮）：原来对内容块数组直接 String.valueOf 再数长度，
     * 一张 6.8MB 的截图是 932 万字，一张就超过 {@link #MAX_TOTAL_CHARS}，回「对话内容太大，请先压缩」——
     * 而压缩压不掉最近那张图，用户每说一次「继续」都原地打转。图另有张数和单张大小的上限。
     */
    static long textChars(Object content) {
        if (content == null) return 0;
        if (content instanceof String s) return s.length();
        if (content instanceof List<?> parts) {
            long n = 0;
            for (Object p : parts) {
                if (p instanceof Map<?, ?> part) {
                    if (isImage(part)) {
                        int size = imageChars(part);
                        if (size > MAX_IMAGE_CHARS) {
                            throw new BusinessException("有一张图太大（约 " + (size / 1_400_000) + "MB），把截图的宽高调小再试");
                        }
                    } else if (part.get("text") != null) {
                        n += String.valueOf(part.get("text")).length();
                    } else {
                        n += String.valueOf(part).length();
                    }
                } else if (p != null) {
                    n += String.valueOf(p).length();
                }
            }
            return n;
        }
        return String.valueOf(content).length();
    }

    private static boolean isImage(Map<?, ?> part) {
        String type = String.valueOf(part.get("type"));
        return "image_url".equals(type) || "image".equals(type);
    }

    private static int imageChars(Map<?, ?> part) {
        Object url = part.get("image_url") instanceof Map<?, ?> u ? u.get("url") : null;
        if (url == null && part.get("source") instanceof Map<?, ?> src) url = src.get("data");
        return url == null ? 0 : String.valueOf(url).length();
    }

    static int imageCount(Object content) {
        if (!(content instanceof List<?> parts)) return 0;
        int n = 0;
        for (Object p : parts) {
            if (p instanceof Map<?, ?> part && isImage(part)) n++;
        }
        return n;
    }

    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> validTools(Object raw) {
        if (raw == null) return List.of();
        if (!(raw instanceof List<?> list)) {
            throw new BusinessException("tools 必须是数组");
        }
        if (list.size() > MAX_TOOLS) {
            throw new BusinessException("工具太多（" + list.size() + " 个）");
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (Object item : list) {
            if (!(item instanceof Map<?, ?> m) || !(m.get("function") instanceof Map<?, ?>)) {
                throw new BusinessException("tools 里每一项都要是 {type:function, function:{name, parameters}}");
            }
            out.add((Map<String, Object>) m);
        }
        return out;
    }

    /** 输出上限：客户端要多少给多少，但不超过硬上限、也不超过窗口的一半（要给输入留地方）。 */
    public static Double parseTemperature(String value) {
        if (value == null || value.isBlank()) return null;
        try {
            return Double.parseDouble(value.trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    static int maxTokens(Object requested, int window) {
        int want = requested instanceof Number n ? n.intValue() : DEFAULT_MAX_TOKENS;
        want = Math.max(256, Math.min(want, MAX_MAX_TOKENS));
        return Math.max(256, Math.min(want, window / 2));
    }

    public void stream(Long userId, Map<String, Object> body, Sink sink) {
        stream(userId, body, sink, true);
    }

    /**
     * metered = false：不记进命令行的用量表（第九十五轮）。网页代码模式跑命令行那份循环时模型也走这里，
     * 但它不是命令行的调用 —— 记进去，命令行 /usage「今天（命令行）」就把网页的也算上了；网页代码模式原来就不记这张表。
     */
    public void stream(Long userId, Map<String, Object> body, Sink sink, boolean metered) {
        List<Map<String, Object>> messages = validMessages(body.get("messages"));
        List<Map<String, Object>> tools = validTools(body.get("tools"));
        Long modelId = body.get("modelId") instanceof Number n ? n.longValue() : null;
        AiModelConfig config = aiService.resolveModel(userId, modelId);
        if (billingService != null) {
            billingService.assertSystemModelQuotaAllowed(userId, config);
        }
        String type = provider.normalizeProviderType(config.getProviderType());
        // OpenCode 要的 x-opencode-session：命令行把自己的会话 id 放在 body.sessionId 里带上来（同一段对话固定一个值）。
        String sessionId = body.get("sessionId") instanceof String s && !s.isBlank()
                ? "zhiqu-" + userId + "-" + s.trim() : null;
        if (!tools.isEmpty() && !provider.supportsToolCalling(config)) {
            throw new BusinessException("模型「" + label(config) + "」不支持工具调用，命令行读写文件、跑命令都靠它。"
                    + "请用 /model 换一个 OpenAI 兼容或 Anthropic 的模型");
        }
        // 被拒过的记住（第一百零四轮）：Opus 5.5 不收 temperature，原来每一轮都要先挨一个 400 再重试
        String remembered = config.getId() + "|" + config.getApiUrl() + "|" + config.getModelName();
        String effort = noReasoning.contains(remembered) ? ReasoningHistory.OFF
                : ReasoningHistory.resolve(body.get("reasoning"), defaultReasoning);
        boolean replay = !noReplay.contains(remembered);
        int window = HarnessContext.effectiveWindow(config.getContextWindowTokens());
        int maxTokens = ReasoningHistory.outputLimit(maxTokens(body.get("maxTokens"), window), effort, MAX_MAX_TOKENS, window);
        HarnessContext.Trimmed trimmed = HarnessContext.trim(messages,
                window - maxTokens - HarnessContext.SAFETY_TOKENS);

        Map<String, Object> start = new LinkedHashMap<>();
        Map<String, Object> model = new LinkedHashMap<>();
        model.put("id", config.getId());
        model.put("label", label(config));
        model.put("modelName", config.getModelName());
        model.put("providerType", type);
        start.put("model", model);
        start.put("contextWindow", window);
        start.put("maxTokens", maxTokens);
        start.put("estimatedPromptTokens", trimmed.estimatedTokens());
        start.put("droppedMessages", trimmed.droppedMessages());
        start.put("elidedToolOutputs", trimmed.elidedToolOutputs());
        send(sink, "start", start);

        ToolStreamAccumulator acc = new ToolStreamAccumulator(new Forwarder(sink));
        int usedMaxTokens = maxTokens;
        RuntimeException last = null;
        // 第八十九轮：写代码要稳 —— 不设温度时 DeepSeek 默认 1.0，同一题每次走不同的路
        Double temperature = harnessTemperature != null ? harnessTemperature : provider.configuredTemperature();
        if (noTemperature.contains(remembered)) temperature = null;
        boolean cacheMarks = PromptCacheMarks.applies(type, config.getModelName()) && !noCacheMarks.contains(remembered);
        boolean droppedMarks = false;
        boolean longTtl = cacheMarks && !noLongTtl.contains(remembered);
        boolean droppedTtl = false;
        List<Integer> limits = OutputLimits.fallbackLimits(maxTokens);
        for (int i = 0; i < limits.size(); i++) {
            int limit = limits.get(i);
            try {
                usedMaxTokens = limit;
                call(config, type, trimmed.messages(), tools, limit, temperature, cacheMarks, longTtl, effort, replay, acc, sessionId);
                if (droppedTtl && !droppedMarks) noLongTtl.add(remembered);   // 退回 5 分钟就成了：这家不认 1 小时
                if (droppedMarks) noCacheMarks.add(remembered);   // 去掉标记才成功：这个供应商不收，以后不再标
                last = null;
                break;
            } catch (RestClientResponseException e) {
                String detail = provider.extractAiErrorDetail(e.getResponseBodyAsString());
                if (temperature != null && ModelProviderClient.rejectsTemperature(e.getStatusCode().value(), e.getResponseBodyAsString()) && acc.outputChars() == 0) {
                    log.info("模型不认 temperature，去掉它重试：{}", detail);
                    temperature = null;
                    noTemperature.add(remembered);
                    i--;
                    continue;
                }
                // 思考相关的被拒（第一百零八轮）：先去掉回放（历史改过、签名失效），还不行就关掉思考。记住，下一轮不再挨这个 400
                if (acc.outputChars() == 0 && ReasoningHistory.rejected(e.getStatusCode().value(), e.getResponseBodyAsString())
                        && !OutputLimits.rejectsMaxTokens(e.getStatusCode().value(), e.getResponseBodyAsString())) {
                    if (replay && ReasoningHistory.hasReplay(trimmed.messages(), config.getModelName())) {
                        log.info("回放思考被拒，去掉它重试：{}", detail);
                        replay = false;
                        noReplay.add(remembered);
                        i--;
                        continue;
                    }
                    if (!ReasoningHistory.OFF.equals(effort)) {
                        log.info("模型不收思考档位 {}，关掉重试：{}", effort, detail);
                        effort = ReasoningHistory.OFF;
                        noReasoning.add(remembered);
                        i--;
                        continue;
                    }
                }
                if (OutputLimits.rejectsMaxTokens(e.getStatusCode().value(), e.getResponseBodyAsString()) && acc.outputChars() == 0) {
                    log.info("模型拒绝了输出上限 {}，降一档重试：{}", limit, detail);
                    last = new BusinessException("模型拒绝了输出上限：" + detail);
                    continue;
                }
                // 中转不一定认缓存标记，报的错也不一定提到它：带着标记被 400 就去掉重试一次，还是 400 就照常报错
                // 先退回 5 分钟（1 小时是后来才有的，中转不一定认），还不行才整个去掉
                if (cacheMarks && longTtl && (e.getStatusCode().value() == 400 || e.getStatusCode().value() == 422) && acc.outputChars() == 0) {
                    log.info("带 1 小时缓存标记被拒，退回 5 分钟重试：{}", detail);
                    longTtl = false;
                    droppedTtl = true;
                    i--;
                    continue;
                }
                if (cacheMarks && (e.getStatusCode().value() == 400 || e.getStatusCode().value() == 422) && acc.outputChars() == 0) {
                    log.info("带缓存标记被拒，去掉它重试：{}", detail);
                    cacheMarks = false;
                    droppedMarks = true;
                    i--;
                    continue;
                }
                // 与网页聊天同一套说法（ProviderFailure）：按状态码说人话，供应商的原因附在后面、遮住 key
                throw new ModelCallException(provider.formatAiHttpError(e, config), retryableStatus(e.getStatusCode().value()));
            } catch (org.springframework.web.client.ResourceAccessException e) {
                // 原来一律「连不上模型服务：I/O error on POST request for "http://…"」—— 接口地址、异常原文一起给到终端，
                // 流里有一段坏 JSON 也说成「连不上」并让命令行重试
                log.warn("命令行模型调用失败：{}", e.toString());
                throw new ModelCallException(ProviderFailure.io(e, READ_TIMEOUT_SECONDS), ProviderFailure.retryableIo(e));
            }
        }
        if (last != null) {
            throw last;
        }
        if (acc.outputChars() == 0 && !"length".equals(acc.finishReason())) {
            // 空回答原来照样发 done：命令行那一轮一个字都不打就结束了。可以重试 —— 多半是供应商那一下抽风
            throw new ModelCallException("模型这次什么都没说（返回了空回答）", true);
        }

        boolean estimated = acc.promptTokens() == null || acc.completionTokens() == null;
        int promptTokens = acc.promptTokens() != null ? acc.promptTokens() : trimmed.estimatedTokens();
        int completionTokens = acc.completionTokens() != null ? acc.completionTokens()
                : HarnessContext.estimateTokens(acc.text()) + (int) Math.ceil((acc.outputChars() - acc.text().length()) / 3.5);
        // 缓存命中数只在供应商报了、而且不是估算的时候给（第九十三轮）：命令行据此说命中了多少，评测代理按命中价结算
        Integer cachedTokens = estimated || acc.cachedTokens() == null ? null : Math.min(Math.max(acc.cachedTokens(), 0), promptTokens);
        if (metered) {
            recordUsage(userId, config, promptTokens, completionTokens, cachedTokens, estimated, acc.finishReason());
        }
        if (billingService != null) {
            try {
                billingService.recordUsage(userId, metered ? "CLI_HARNESS" : "WEB_CODE", config,
                        promptTokens, completionTokens, cachedTokens, estimated, null);
            } catch (Exception e) {
                log.warn("统一用量账本写入失败（不影响返回）：{}", e.toString());
            }
        }

        Map<String, Object> usage = new LinkedHashMap<>();
        usage.put("promptTokens", promptTokens);
        usage.put("completionTokens", completionTokens);
        if (cachedTokens != null) {
            usage.put("cachedTokens", cachedTokens);
        }
        usage.put("estimated", estimated);
        Map<String, Object> done = new LinkedHashMap<>();
        done.put("message", ReasoningHistory.attach(acc.message(), acc.reasoning(), acc.thinkingBlocks(), config.getModelName()));
        done.put("finishReason", acc.finishReason());
        done.put("maxTokens", usedMaxTokens);
        done.put("usage", usage);
        send(sink, "done", done);
    }

    private static String label(AiModelConfig config) {
        String name = config.getDisplayName() == null || config.getDisplayName().isBlank()
                ? config.getModelName() : config.getDisplayName();
        return name == null ? "未命名模型" : name;
    }

    private void call(AiModelConfig config, String type, List<Map<String, Object>> messages,
                      List<Map<String, Object>> tools, int maxTokens, Double temperature, boolean cacheMarks, boolean longTtl,
                      String effort, boolean replay, ToolStreamAccumulator acc, String sessionId) {
        // URL 格式校验：API URL 是用户自己填的。与其它出站请求一样，校验放在真正发请求的这一层
        provider.validateProviderRequestUrl(config.getApiUrl());
        if ("ANTHROPIC".equals(type)) {
            streamAnthropic(config, ReasoningHistory.forAnthropic(messages, config.getModelName(), replay), tools, maxTokens, temperature, cacheMarks, longTtl, effort, acc);
        } else if ("OPENAI_COMPATIBLE".equals(type) || "VLLM_OPENAI_COMPATIBLE".equals(type) || "OLLAMA".equals(type)
                || OpenCodeRelay.isOpenCode(type)) {
            streamOpenAi(config, ReasoningHistory.forOpenAi(messages, config.getModelName(),
                    ReasoningHistory.mustEcho(config.getModelName(), effort)), tools, maxTokens, temperature, cacheMarks, longTtl, effort, acc, sessionId);
        } else {
            // 其余协议（Gemini、Responses…）只走纯文本：上面已经保证了这里 tools 为空
            adapters.getAdapter(type).stream(
                    new ModelStreamRequest(config, provider.decryptedApiKey(config),
                            ReasoningHistory.forOpenAi(messages, config.getModelName(), false), "OFF", anthropicVersion, sessionId),
                    event -> {
                        if ("message.delta".equals(event.type())) acc.onPlainText(event.text());
                    });
        }
    }

    private void streamOpenAi(AiModelConfig config, List<Map<String, Object>> messages,
                              List<Map<String, Object>> tools, int maxTokens, Double temperature, boolean cacheMarks, boolean longTtl,
                              String effort, ToolStreamAccumulator acc, String sessionId) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", config.getModelName());
        body.put("messages", cacheMarks ? PromptCacheMarks.markOpenAi(messages, longTtl) : messages);
        body.put("max_tokens", maxTokens);
        body.put("stream", true);
        if (!tools.isEmpty()) {
            body.put("tools", tools);
            body.put("tool_choice", "auto");
        }
        if (temperature != null) body.put("temperature", temperature);
        AiStreamAdapterSupport.applyOpenAiReasoningOptions(config, body, effort);
        String apiKey = provider.decryptedApiKey(config);
        restTemplate.execute(provider.resolveChatCompletionsUrl(config.getApiUrl()), HttpMethod.POST, request -> {
            request.getHeaders().setContentType(MediaType.APPLICATION_JSON);
            if (apiKey != null && !apiKey.isBlank()) {
                request.getHeaders().setBearerAuth(apiKey);
            }
            OpenCodeRelay.applyHeaders(request.getHeaders(), config.getProviderType(), sessionId);
            json.writeValue(request.getBody(), body);
        }, response -> {
            requireComplete(AiStreamAdapterSupport.readSse(response, json, (event, root, end) -> acc.onOpenAiChunk(root)), acc);
            return null;
        });
    }

    private void streamAnthropic(AiModelConfig config, List<Map<String, Object>> messages,
                                 List<Map<String, Object>> tools, int maxTokens, Double temperature, boolean cacheMarks, boolean longTtl,
                                 String effort, ToolStreamAccumulator acc) {
        AnthropicFormat.Request converted = AnthropicFormat.fromOpenAi(messages, json);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", config.getModelName());
        body.put("max_tokens", maxTokens);
        if (!converted.system().isBlank()) {
            body.put("system", cacheMarks ? PromptCacheMarks.markedSystem(converted.system(), longTtl) : converted.system());
        }
        body.put("messages", cacheMarks ? PromptCacheMarks.markLastAnthropic(converted.messages()) : converted.messages());
        if (!tools.isEmpty()) {
            body.put("tools", provider.toAnthropicTools(tools));
            body.put("tool_choice", Map.of("type", "auto"));
        }
        body.put("stream", true);
        if (temperature != null) body.put("temperature", temperature);
        // off 什么都不发：Opus 5.5 的思考关不掉（发 disabled 是 400），用模型自己的默认
        AiStreamAdapterSupport.applyAnthropicThinking(body, effort, config.getModelName());
        restTemplate.execute(provider.resolveAnthropicMessagesUrl(config.getApiUrl()), HttpMethod.POST, request -> {
            request.getHeaders().putAll(provider.anthropicHeaders(config));
            json.writeValue(request.getBody(), body);
        }, response -> {
            requireComplete(AiStreamAdapterSupport.readSse(response, json, (event, root, end) -> {
                acc.onAnthropicEvent(root);
                if ("message_stop".equals(root.path("type").asText(""))) {
                    end.markEnded();
                }
            }), acc);
            return null;
        });
    }

    /**
     * 流读完了，核对它是不是真的说完了（第十九轮）：原来连接断在半路也照样发 done —— 半截的工具调用参数被当成完整的交给命令行，
     * 地址填成官网（回一页 HTML）得到的是一个空的 done。可以重试的前提是还一个字都没收到，否则命令行会把前面那截再收一遍。
     */
    private static void requireComplete(AiStreamAdapterSupport.StreamEnd end, ToolStreamAccumulator acc) {
        String notAStream = end.notAStreamMessage();
        if (notAStream != null) {
            throw new ModelCallException(notAStream, false);
        }
        if (end.dataLines() > 0 && !end.ended() && !acc.providerSaidFinish()) {
            throw new ModelCallException("模型的回答没说完，连接就断了", acc.outputChars() == 0);
        }
    }

    private void recordUsage(Long userId, AiModelConfig config, int prompt, int completion, Integer cached, boolean estimated, String finish) {
        try {
            HarnessUsage row = new HarnessUsage();
            row.setUserId(userId);
            row.setModelConfigId(config.getId());
            row.setModelName(config.getModelName());
            row.setPromptTokens(prompt);
            row.setCompletionTokens(completion);
            row.setCachedTokens(cached);
            row.setEstimated(estimated ? 1 : 0);
            row.setFinishReason(finish);
            row.setCreatedAt(LocalDateTime.now());
            usageMapper.insert(row);
        } catch (Exception e) {
            // 计量失败不能让已经拿到的回答作废
            log.warn("记录命令行用量失败 userId={} err={}", userId, e.getMessage());
        }
    }

    private static void send(Sink sink, String name, Map<String, Object> data) {
        try {
            sink.event(name, data);
        } catch (IOException e) {
            throw new ClientGone(e);
        }
    }

    /** 把累加器的事件转给客户端；工具参数的进度按字数节流。 */
    private static final class Forwarder implements ToolStreamAccumulator.Listener {
        private final Sink sink;
        private final Map<Integer, Integer> lastReported = new LinkedHashMap<>();

        Forwarder(Sink sink) {
            this.sink = sink;
        }

        @Override
        public void onText(String delta) {
            send(sink, "delta", Map.of("text", delta));
        }

        @Override
        public void onReasoning(String delta) {
            send(sink, "reasoning", Map.of("text", delta));
        }

        @Override
        public void onToolStart(int index, String id, String name) {
            Map<String, Object> data = new LinkedHashMap<>();
            data.put("index", index);
            data.put("id", id);
            data.put("name", name);
            send(sink, "tool_call", data);
        }

        @Override
        public void onToolArgs(int index, int totalChars) {
            int last = lastReported.getOrDefault(index, 0);
            if (totalChars - last >= PROGRESS_STEP_CHARS) {
                lastReported.put(index, totalChars);
                send(sink, "tool_progress", Map.of("index", index, "chars", totalChars));
            }
        }
    }
}
