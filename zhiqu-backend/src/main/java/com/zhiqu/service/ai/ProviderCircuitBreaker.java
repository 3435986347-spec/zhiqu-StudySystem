package com.zhiqu.service.ai;

import com.zhiqu.entity.AiModelConfig;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.time.Clock;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * 按模型供应商端点隔离的轻量熔断器：防止上游 429/5xx 或网络抖动触发级联雪崩，
 * 并支持在主模型熔断期间自动挑选健康备选模型回退。
 */
@Component
public class ProviderCircuitBreaker {

    public enum State {
        CLOSED, OPEN, HALF_OPEN
    }

    private static final int DEFAULT_FAILURE_THRESHOLD = 5;
    private static final long DEFAULT_OPEN_DURATION_MS = 30_000L;

    private final int failureThreshold;
    private final long openDurationMs;
    private final Clock clock;
    private final ConcurrentHashMap<String, Bucket> buckets = new ConcurrentHashMap<>();

    public ProviderCircuitBreaker() {
        this(DEFAULT_FAILURE_THRESHOLD, DEFAULT_OPEN_DURATION_MS, Clock.systemUTC());
    }

    public ProviderCircuitBreaker(int failureThreshold, long openDurationMs, Clock clock) {
        this.failureThreshold = Math.max(1, failureThreshold);
        this.openDurationMs = Math.max(1_000L, openDurationMs);
        this.clock = clock == null ? Clock.systemUTC() : clock;
    }

    public static String keyOf(AiModelConfig config) {
        if (config == null) {
            return "UNKNOWN";
        }
        String provider = config.getProviderType() == null ? "OPENAI_COMPATIBLE"
                : config.getProviderType().trim().toUpperCase(Locale.ROOT);
        String host = "default";
        if (config.getApiUrl() != null && !config.getApiUrl().isBlank()) {
            try {
                URI uri = URI.create(config.getApiUrl().trim());
                if (uri.getHost() != null) {
                    host = uri.getHost().toLowerCase(Locale.ROOT) + (uri.getPort() > 0 ? ":" + uri.getPort() : "");
                }
            } catch (Exception ignored) {
                host = "invalid";
            }
        }
        return provider + "@" + host;
    }

    public boolean allowRequest(AiModelConfig config) {
        return allowRequest(keyOf(config));
    }

    public boolean allowRequest(String key) {
        Bucket bucket = buckets.computeIfAbsent(key, ignored -> new Bucket());
        long now = clock.millis();
        synchronized (bucket) {
            if (bucket.state == State.CLOSED) {
                return true;
            }
            if (bucket.state == State.OPEN) {
                if (now >= bucket.openUntilMs) {
                    bucket.state = State.HALF_OPEN;
                    bucket.halfOpenProbeInFlight = true;
                    return true;
                }
                return false;
            }
            if (!bucket.halfOpenProbeInFlight) {
                bucket.halfOpenProbeInFlight = true;
                return true;
            }
            return false;
        }
    }

    public void recordSuccess(AiModelConfig config) {
        recordSuccess(keyOf(config));
    }

    public void recordSuccess(String key) {
        Bucket bucket = buckets.computeIfAbsent(key, ignored -> new Bucket());
        synchronized (bucket) {
            bucket.consecutiveFailures = 0;
            bucket.state = State.CLOSED;
            bucket.halfOpenProbeInFlight = false;
            bucket.totalSuccesses++;
        }
    }

    public void recordFailure(AiModelConfig config, boolean retryable) {
        recordFailure(keyOf(config), retryable);
    }

    public void recordFailure(String key, boolean retryable) {
        if (!retryable) {
            return;
        }
        Bucket bucket = buckets.computeIfAbsent(key, ignored -> new Bucket());
        long now = clock.millis();
        synchronized (bucket) {
            bucket.totalFailures++;
            bucket.consecutiveFailures++;
            bucket.lastFailureAtMs = now;
            if (bucket.state == State.HALF_OPEN || bucket.consecutiveFailures >= failureThreshold) {
                bucket.state = State.OPEN;
                bucket.openUntilMs = now + openDurationMs;
                bucket.halfOpenProbeInFlight = false;
                bucket.openTransitions++;
            }
        }
    }

    public State stateOf(String key) {
        Bucket bucket = buckets.get(key);
        if (bucket == null) {
            return State.CLOSED;
        }
        long now = clock.millis();
        synchronized (bucket) {
            if (bucket.state == State.OPEN && now >= bucket.openUntilMs) {
                return State.HALF_OPEN;
            }
            return bucket.state;
        }
    }

    /**
     * 主模型所在供应商处于熔断打开状态时，从启用模型列表里挑选同能力且健康的备选模型。
     */
    public Optional<AiModelConfig> selectHealthyFallback(AiModelConfig primary, List<AiModelConfig> candidates) {
        if (primary == null || candidates == null || candidates.isEmpty()) {
            return Optional.empty();
        }
        String primaryKey = keyOf(primary);
        for (AiModelConfig candidate : candidates) {
            if (candidate == null || candidate.getEnabled() == null || candidate.getEnabled() != 1) {
                continue;
            }
            if (primary.getId() != null && primary.getId().equals(candidate.getId())) {
                continue;
            }
            String candidateKey = keyOf(candidate);
            if (!candidateKey.equals(primaryKey) && stateOf(candidateKey) == State.CLOSED) {
                return Optional.of(candidate);
            }
        }
        return Optional.empty();
    }

    public Map<String, Object> snapshot() {
        Map<String, Object> out = new LinkedHashMap<>();
        long now = clock.millis();
        buckets.keySet().stream().sorted().forEach(key -> {
            Bucket bucket = buckets.get(key);
            if (bucket == null) {
                return;
            }
            synchronized (bucket) {
                State effective = (bucket.state == State.OPEN && now >= bucket.openUntilMs)
                        ? State.HALF_OPEN : bucket.state;
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("state", effective.name());
                row.put("consecutiveFailures", bucket.consecutiveFailures);
                row.put("totalFailures", bucket.totalFailures);
                row.put("totalSuccesses", bucket.totalSuccesses);
                row.put("openTransitions", bucket.openTransitions);
                row.put("retryAfterMs", effective == State.OPEN ? Math.max(0L, bucket.openUntilMs - now) : 0L);
                out.put(key, row);
            }
        });
        return out;
    }

    private static final class Bucket {
        State state = State.CLOSED;
        int consecutiveFailures;
        long totalFailures;
        long totalSuccesses;
        long openTransitions;
        long openUntilMs;
        long lastFailureAtMs;
        boolean halfOpenProbeInFlight;
    }
}
