package com.zhiqu.security;

import com.zhiqu.service.concurrency.RedisRateLimiter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 20)
public class RateLimitFilter extends OncePerRequestFilter {
    private final RedisRateLimiter redisRateLimiter;
    private final ClientIpResolver clientIpResolver;
    /**
     * Redis 挂掉时的降级限流。清理逻辑收在 {@link LocalRateWindows} 里 ——
     * 此前这里是个只增不减的 map，每个来过的 IP 永久占一个条目。
     */
    private final LocalRateWindows localWindows = new LocalRateWindows();

    public RateLimitFilter(RedisRateLimiter redisRateLimiter, ClientIpResolver clientIpResolver) {
        this.redisRateLimiter = redisRateLimiter;
        this.clientIpResolver = clientIpResolver;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request,
                                    HttpServletResponse response,
                                    FilterChain filterChain) throws ServletException, IOException {
        String path = pathOf(request);
        Limit limit = limitFor(request.getMethod(), path);
        if (limit != null && !allow(clientIpResolver.resolve(request) + ":" + limit.key, limit.maxRequests, limit.windowMs)) {
            response.setStatus(429);
            response.setCharacterEncoding(StandardCharsets.UTF_8.name());
            response.setContentType("application/json;charset=UTF-8");
            response.getWriter().write("{\"code\":429,\"message\":\"请求过于频繁，请稍后再试\",\"data\":null}");
            return;
        }
        filterChain.doFilter(request, response);
    }

    /**
     * 用解码后的 servletPath 分桶，不用原始 requestURI：Tomcat 的 getRequestURI() 保留 %XX，
     * 而 Spring MVC 按解码后的路径匹配 —— /api/auth/%6cogin 会进 login，却只算通用 api 桶（第三百零一轮 F1）。
     * servletPath 为空（默认 servlet）时才退回 requestURI。
     */
    static String pathOf(HttpServletRequest request) {
        String servletPath = request.getServletPath();
        return servletPath != null && !servletPath.isEmpty() ? servletPath : request.getRequestURI();
    }

    Limit limitFor(String method, String path) {
        if (path.equals("/api/auth/login") || path.equals("/api/auth/register")
                || path.startsWith("/api/auth/password-reset/")) {
            return new Limit("auth", 12, 60_000);
        }
        if (path.equals("/api/feedback")) {
            return new Limit("feedback", 6, 60_000);
        }
        if (path.equals("/api/runtime-issue/client")) {
            return new Limit("runtime-issue", 10, 60_000);
        }
        // 设备码登录：start 与 poll 不需要登录，按 IP 单独一个桶。轮询间隔 3 秒，一分钟 20 次；
        // 留一点余量，但远小于 180 —— deviceCode 有 256 位熵，挡的不是猜码，是被当成免费的探活接口
        if (path.startsWith("/api/harness/device/")) {
            return new Limit("harness-device", 30, 60_000);
        }
        // 命令行的循环一轮一次模型调用，工具跑得快的时候一分钟二三十轮是正常的 —— 不和网页的 ai 桶挤
        if (path.equals("/api/harness/model/stream")) {
            return new Limit("harness-model", 60, 60_000);
        }
        // AI 这一桶挡的是贵的那些（发消息调模型、上传解析、抓网页），所以只算写操作。原来 /api/ai/** 一律算进来：
        // AI 助手打开一次就有 6 个读（Notebook、模型、资料、消息、执行轨迹…），刷新六七次就被锁一分钟、整页「加载失败」；
        // 回答到一半刷新后页面每 2 秒轮询一次消息，长回答一分多钟就把这一桶用完（第十五轮刷新暴力测试撞见的）。读走下面的通用桶
        if (path.startsWith("/api/ai/") && !"GET".equalsIgnoreCase(method)) {
            return new Limit("ai", 40, 60_000);
        }
        if (path.startsWith("/api/")) {
            return new Limit("api", 180, 60_000);
        }
        return null;
    }

    private boolean allow(String key, int maxRequests, long windowMs) {
        try {
            return redisRateLimiter.allow(key, maxRequests, windowMs);
        } catch (Exception e) {
            return localWindows.allow(key, maxRequests, windowMs);
        }
    }


    record Limit(String key, int maxRequests, long windowMs) {
    }
}
