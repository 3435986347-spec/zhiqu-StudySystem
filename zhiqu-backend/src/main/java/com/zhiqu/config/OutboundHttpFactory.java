package com.zhiqu.config;

import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestTemplate;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;

/**
 * 统一池化出站 HTTP 客户端工厂：按业务域（LLM / RAG / SEARCH / WEBHOOK）共享基于 JDK 17
 * {@link HttpClient} 的连接池与显式连接/读超时，禁用自动重定向（防 SSRF 302 绕过），
 * 取代各处散落的裸 {@code SimpleClientHttpRequestFactory}。
 */
public final class OutboundHttpFactory {

    public enum Domain {
        LLM, RAG, SEARCH, WEBHOOK
    }

    private static final ConcurrentHashMap<String, HttpClient> CLIENTS = new ConcurrentHashMap<>();

    private OutboundHttpFactory() {
    }

    public static HttpClient sharedClient(Domain domain, int connectTimeoutMs) {
        int safeConnect = Math.max(500, connectTimeoutMs);
        String key = domain.name() + ":" + safeConnect;
        return CLIENTS.computeIfAbsent(key, ignored -> HttpClient.newBuilder()
                .connectTimeout(Duration.ofMillis(safeConnect))
                .followRedirects(HttpClient.Redirect.NEVER)
                .version(HttpClient.Version.HTTP_1_1)
                .executor(Executors.newCachedThreadPool(r -> {
                    Thread t = new Thread(r, "http-pool-" + domain.name().toLowerCase());
                    t.setDaemon(true);
                    return t;
                }))
                .build());
    }

    public static JdkClientHttpRequestFactory requestFactory(Domain domain, int connectTimeoutMs, int readTimeoutMs) {
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(sharedClient(domain, connectTimeoutMs));
        factory.setReadTimeout(Duration.ofMillis(Math.max(500, readTimeoutMs)));
        return factory;
    }

    public static RestTemplate restTemplate(Domain domain, int connectTimeoutMs, int readTimeoutMs) {
        return new RestTemplate(requestFactory(domain, connectTimeoutMs, readTimeoutMs));
    }

    public static RestClient.Builder restClientBuilder(Domain domain, int connectTimeoutMs, int readTimeoutMs) {
        return RestClient.builder().requestFactory(requestFactory(domain, connectTimeoutMs, readTimeoutMs));
    }
}
