package com.zhiqu.service.ai;

import com.zhiqu.entity.AiModelConfig;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ProviderCircuitBreakerTest {

    private static AiModelConfig model(long id, String provider, String url) {
        AiModelConfig m = new AiModelConfig();
        m.setId(id);
        m.setProviderType(provider);
        m.setApiUrl(url);
        m.setEnabled(1);
        return m;
    }

    @Test
    @DisplayName("连续可重试失败达阈值后熔断打开，冷却结束后进入半开探活并可在成功后恢复")
    void opensAfterThresholdAndRecoversAfterCooldown() {
        AtomicLong nowMs = new AtomicLong(1_000_000L);
        Clock clock = new Clock() {
            @Override public ZoneOffset getZone() { return ZoneOffset.UTC; }
            @Override public Clock withZone(java.time.ZoneId zone) { return this; }
            @Override public Instant instant() { return Instant.ofEpochMilli(nowMs.get()); }
        };
        ProviderCircuitBreaker cb = new ProviderCircuitBreaker(3, 10_000L, clock);
        AiModelConfig primary = model(1L, "OPENAI_COMPATIBLE", "https://api.example.com/v1/chat/completions");

        assertTrue(cb.allowRequest(primary));
        cb.recordFailure(primary, false); // 非重试类错误（如 400）不触发熔断
        assertEquals(ProviderCircuitBreaker.State.CLOSED, cb.stateOf(ProviderCircuitBreaker.keyOf(primary)));

        cb.recordFailure(primary, true);
        cb.recordFailure(primary, true);
        assertTrue(cb.allowRequest(primary));
        cb.recordFailure(primary, true); // 第 3 次触发熔断
        assertEquals(ProviderCircuitBreaker.State.OPEN, cb.stateOf(ProviderCircuitBreaker.keyOf(primary)));
        assertFalse(cb.allowRequest(primary), "熔断期间应快速拒绝");

        // 冷却结束进入 HALF_OPEN，仅允许 1 个探活请求
        nowMs.addAndGet(10_001L);
        assertEquals(ProviderCircuitBreaker.State.HALF_OPEN, cb.stateOf(ProviderCircuitBreaker.keyOf(primary)));
        assertTrue(cb.allowRequest(primary), "半开首个探活请求应放行");
        assertFalse(cb.allowRequest(primary), "半开并发第二个请求应拦截");

        cb.recordSuccess(primary);
        assertEquals(ProviderCircuitBreaker.State.CLOSED, cb.stateOf(ProviderCircuitBreaker.keyOf(primary)));
        assertTrue(cb.allowRequest(primary));
    }

    @Test
    @DisplayName("主供应商熔断时自动挑选不同端点的健康备选模型")
    void selectsHealthyFallbackModel() {
        ProviderCircuitBreaker cb = new ProviderCircuitBreaker(1, 30_000L, Clock.systemUTC());
        AiModelConfig primary = model(1L, "OPENAI_COMPATIBLE", "https://down.example.com/v1/chat/completions");
        AiModelConfig sameHost = model(2L, "OPENAI_COMPATIBLE", "https://down.example.com/v1/chat/completions");
        AiModelConfig backup = model(3L, "ANTHROPIC", "https://api.anthropic.com/v1/messages");

        cb.recordFailure(primary, true);
        Optional<AiModelConfig> picked = cb.selectHealthyFallback(primary, List.of(primary, sameHost, backup));
        assertTrue(picked.isPresent());
        assertEquals(3L, picked.get().getId());
    }
}
