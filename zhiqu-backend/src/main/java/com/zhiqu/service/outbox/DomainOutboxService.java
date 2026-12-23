package com.zhiqu.service.outbox;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.common.BusinessClock;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;

/**
 * 事务性发件箱（Transactional Outbox）服务：
 * 业务写操作在同一本地事务中调用 {@link #enqueue} 写入 {@code domain_outbox_event}，
 * 异步投递器按批拉取并分发给已注册领域处理器及 Redis Stream，带指数退避重试与死信隔离。
 */
@Service
public class DomainOutboxService {

    private static final Logger log = LoggerFactory.getLogger(DomainOutboxService.class);
    private static final int MAX_ATTEMPTS = 6;

    public record OutboxEvent(long id, String eventType, String aggregateType, String aggregateId,
                              Long userId, String payloadJson, int attempts) {
    }

    private final JdbcTemplate jdbc;
    private final ObjectMapper objectMapper;
    private final BusinessClock clock;
    private final StringRedisTemplate redis;
    private final Map<String, Consumer<OutboxEvent>> handlers = new ConcurrentHashMap<>();

    public DomainOutboxService(JdbcTemplate jdbc, ObjectMapper objectMapper, BusinessClock clock) {
        this(jdbc, objectMapper, clock, null);
    }

    @Autowired
    public DomainOutboxService(JdbcTemplate jdbc, ObjectMapper objectMapper, BusinessClock clock,
                               @Autowired(required = false) StringRedisTemplate redis) {
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
        this.clock = clock;
        this.redis = redis;
    }

    public void registerHandler(String eventType, Consumer<OutboxEvent> handler) {
        handlers.put(eventType, handler);
    }

    @Transactional
    public void enqueue(String eventType, String aggregateType, String aggregateId, Long userId, Object payload) {
        String json;
        try {
            json = objectMapper.writeValueAsString(payload == null ? Map.of() : payload);
        } catch (Exception e) {
            throw new IllegalArgumentException("Outbox payload 序列化失败", e);
        }
        LocalDateTime now = clock.now();
        jdbc.update("INSERT INTO domain_outbox_event(event_type, aggregate_type, aggregate_id, user_id, payload_json, "
                        + "status, attempts, next_attempt_at, created_at) VALUES (?, ?, ?, ?, ?, 'PENDING', 0, ?, ?)",
                eventType, aggregateType, aggregateId, userId, json, now, now);
    }

    @Scheduled(fixedDelay = 5_000L, initialDelay = 15_000L)
    public void scheduledDispatch() {
        try {
            dispatchBatch(50);
        } catch (Exception e) {
            log.debug("Outbox 投递批次跳过：{}", e.toString());
        }
    }

    public int dispatchBatch(int limit) {
        LocalDateTime now = clock.now();
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, event_type, aggregate_type, aggregate_id, user_id, payload_json, attempts "
                        + "FROM domain_outbox_event WHERE status = 'PENDING' AND next_attempt_at <= ? "
                        + "ORDER BY id ASC LIMIT ?",
                now, Math.max(1, Math.min(200, limit)));
        int published = 0;
        for (Map<String, Object> row : rows) {
            OutboxEvent ev = new OutboxEvent(
                    ((Number) row.get("id")).longValue(),
                    String.valueOf(row.get("event_type")),
                    String.valueOf(row.get("aggregate_type")),
                    String.valueOf(row.get("aggregate_id")),
                    row.get("user_id") instanceof Number n ? n.longValue() : null,
                    String.valueOf(row.get("payload_json")),
                    ((Number) row.get("attempts")).intValue()
            );
            try {
                Consumer<OutboxEvent> handler = handlers.get(ev.eventType());
                if (handler != null) {
                    handler.accept(ev);
                }
                mirrorToRedisStream(ev);
                jdbc.update("UPDATE domain_outbox_event SET status = 'PUBLISHED', published_at = ? WHERE id = ?", now, ev.id());
                published++;
            } catch (Exception e) {
                int nextAttempts = ev.attempts() + 1;
                if (nextAttempts >= MAX_ATTEMPTS) {
                    jdbc.update("UPDATE domain_outbox_event SET status = 'DEAD', attempts = ? WHERE id = ?", nextAttempts, ev.id());
                } else {
                    long backoffSec = Math.min(300L, (1L << nextAttempts) * 5L);
                    jdbc.update("UPDATE domain_outbox_event SET attempts = ?, next_attempt_at = ? WHERE id = ?",
                            nextAttempts, now.plusSeconds(backoffSec), ev.id());
                }
                log.warn("Outbox 事件投递失败 id={} type={} attempts={}: {}", ev.id(), ev.eventType(), nextAttempts, e.toString());
            }
        }
        return published;
    }

    private void mirrorToRedisStream(OutboxEvent ev) {
        if (redis == null) {
            return;
        }
        try {
            redis.opsForStream().add("zhiqu:domain:events", Map.of(
                    "eventId", String.valueOf(ev.id()),
                    "eventType", ev.eventType(),
                    "aggregateType", ev.aggregateType(),
                    "aggregateId", ev.aggregateId(),
                    "payload", ev.payloadJson()
            ));
        } catch (Exception ignored) {
            // Redis 不可达时由进程内处理器完成投递，不阻断 Outbox
        }
    }
}
