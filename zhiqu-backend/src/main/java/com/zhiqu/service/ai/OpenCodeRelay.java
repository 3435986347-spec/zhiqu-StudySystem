package com.zhiqu.service.ai;

import org.springframework.http.HttpHeaders;

import java.util.Locale;
import java.util.UUID;

/**
 * OpenCode 的 Console / Go 网关（第三百零七轮）。
 *
 * <p>说话的方式就是 OpenAI 的 Chat Completions，但每个请求还强制带 {@code x-opencode-session}
 * （不带回 HTTP 400 MissingSessionID）；另外 Go 文档要求客户端报上自己的名字。所以 Provider
 * 单列一个「OpenCode」：地址默认 Go 的 chat completions，请求时补这三个头。
 */
public final class OpenCodeRelay {

    public static final String PROVIDER_TYPE = "OPENCODE";
    /** 表单地址留空时用它；按量付费的入口只是把 /go 去掉。 */
    public static final String DEFAULT_API_URL = "https://opencode.ai/inference/go/openai/v1/chat/completions";
    /** 目录里 DeepSeek V4.1 Flash 1214 的 ID；只作模型名留空时的兜底。 */
    public static final String DEFAULT_MODEL_NAME = "deepseek-v4.1-flash";

    private OpenCodeRelay() {
    }

    public static boolean isOpenCode(String providerType) {
        return PROVIDER_TYPE.equals(providerType == null ? "" : providerType.trim().toUpperCase(Locale.ROOT));
    }

    /**
     * 从文档里抄来的各种写法都落到 Chat Completions：
     * 站点根 / {@code …/inference} / {@code …/inference/go} / {@code …/openai/v1} 都补全；已经是 /chat/completions 的不动。
     */
    public static String normalizeChatUrl(String apiUrl) {
        String url = apiUrl == null ? "" : apiUrl.trim();
        while (url.endsWith("/")) {
            url = url.substring(0, url.length() - 1);
        }
        if (url.endsWith("/chat/completions")) {
            // 少抄了 /openai/v1 的（…/inference/go/chat/completions）：补上，别再 404
            if (url.contains("/inference/go/") && !url.contains("/inference/go/openai/v1/")) {
                return url.replace("/inference/go/", "/inference/go/openai/v1/");
            }
            return url;
        }
        if (url.endsWith("/openai/v1")) {
            return url + "/chat/completions";
        }
        if (url.endsWith("/inference/go")) {
            return url + "/openai/v1/chat/completions";
        }
        if (url.endsWith("/inference")) {
            return url + "/go/openai/v1/chat/completions";
        }
        if (url.equals("https://opencode.ai") || url.equals("http://opencode.ai")) {
            return url + "/inference/go/openai/v1/chat/completions";
        }
        return url + "/chat/completions";
    }

    /** 给 OpenCode 的模型请求补上网关要的头；别的 Provider 什么都不做。 */
    public static void applyHeaders(HttpHeaders headers, String providerType) {
        applyHeaders(headers, providerType, null);
    }

    /**
     * @param sessionId 这个对话的稳定 id（OpenCode 拿它把同一段对话固定到同一台后端、命中前缀缓存）。
     *                  没有就新生成一个：OpenCode 只要求这个头存在、值不透明。
     */
    public static void applyHeaders(HttpHeaders headers, String providerType, String sessionId) {
        if (!isOpenCode(providerType)) {
            return;
        }
        headers.set("x-opencode-session",
                sessionId == null || sessionId.isBlank() ? "zhiqu-" + UUID.randomUUID() : sessionId);
        headers.set("x-opencode-client", "zhiqu");
        headers.set(HttpHeaders.USER_AGENT, "zhiqu-ai/1.0");
    }
}
