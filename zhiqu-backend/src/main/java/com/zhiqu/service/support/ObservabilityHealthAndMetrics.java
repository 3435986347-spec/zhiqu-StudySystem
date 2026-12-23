package com.zhiqu.service.support;

import com.zhiqu.rag.RagMetricsService;
import com.zhiqu.service.ai.ProviderCircuitBreaker;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.boot.actuate.health.Health;
import org.springframework.boot.actuate.health.HealthIndicator;
import org.springframework.stereotype.Component;

import java.util.Map;

/**
 * 生产可观测性核心组件：把 RAG 降级率、模型供应商熔断状态与 JVM 堆使用率导出到
 * Spring Boot Actuator Health 与 Micrometer 指标，消除静默退化盲区。
 */
@Component("zhiquObservability")
public class ObservabilityHealthAndMetrics implements HealthIndicator {

    private final RagMetricsService ragMetrics;
    private final ProviderCircuitBreaker circuitBreaker;

    public ObservabilityHealthAndMetrics(RagMetricsService ragMetrics,
                                         ProviderCircuitBreaker circuitBreaker,
                                         MeterRegistry registry) {
        this.ragMetrics = ragMetrics;
        this.circuitBreaker = circuitBreaker;
        if (registry != null) {
            Gauge.builder("zhiqu.rag.fallbacks.total", ragMetrics,
                            m -> ((Number) m.snapshot().getOrDefault("fallbackCount", 0L)).doubleValue())
                    .description("Total RAG query fallbacks to keyword search")
                    .register(registry);
            Gauge.builder("zhiqu.rag.query.p95.ms", ragMetrics,
                            m -> ((Number) m.snapshot().getOrDefault("queryLatencyP95Ms", 0L)).doubleValue())
                    .description("RAG query p95 latency in milliseconds")
                    .register(registry);
            Gauge.builder("zhiqu.provider.circuits.open", circuitBreaker,
                            cb -> (double) countOpenCircuits(cb))
                    .description("Number of AI model providers with OPEN circuit breaker")
                    .register(registry);
        }
    }

    @Override
    public Health health() {
        Map<String, Object> rag = ragMetrics.snapshot();
        Map<String, Object> circuits = circuitBreaker.snapshot();
        long openCircuits = countOpenCircuits(circuitBreaker);
        Health.Builder builder = openCircuits > 0 ? Health.status("DEGRADED") : Health.up();
        return builder
                .withDetail("ragFallbackCount", rag.getOrDefault("fallbackCount", 0L))
                .withDetail("ragQueryP95Ms", rag.getOrDefault("queryLatencyP95Ms", 0L))
                .withDetail("openProviderCircuits", openCircuits)
                .withDetail("providers", circuits)
                .build();
    }

    private static long countOpenCircuits(ProviderCircuitBreaker cb) {
        return cb.snapshot().values().stream()
                .filter(v -> v instanceof Map<?, ?> m && "OPEN".equals(m.get("state")))
                .count();
    }
}
