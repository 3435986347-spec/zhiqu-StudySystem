package com.zhiqu.service.analytics;

import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 隐私合规产品转化漏斗服务：仅接收白名单内的固定漏斗事件与哈希匿名标识，
 * 不存 URL/查询串/PII，弥补 Pinglet 只有公开页 PV 而看不到激活与 7 日留存的盲区。
 */
@Service
public class ProductFunnelService {

    public static final List<String> FUNNEL_STAGES = List.of(
            "landing_cta",
            "register",
            "first_ai_message",
            "draft_confirmed",
            "desktop_download",
            "cli_login"
    );
    private static final Set<String> ALLOWED_EVENTS = Set.copyOf(FUNNEL_STAGES);
    private static final Set<String> ACCOUNT_MILESTONES = Set.of("register", "first_ai_message", "draft_confirmed");
    private static final int ACTIVATION_HOURS = 24;
    private static final Set<String> ALLOWED_SURFACES = Set.of("web", "desktop", "cli");

    private final JdbcTemplate jdbc;
    private final BusinessClock clock;

    public ProductFunnelService(JdbcTemplate jdbc, BusinessClock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    public void record(String eventName, String actorHash, Long userId, String surface) {
        String ev = eventName == null ? "" : eventName.trim().toLowerCase(Locale.ROOT);
        if (!ALLOWED_EVENTS.contains(ev)) {
            throw new BusinessException("不支持的漏斗事件名");
        }
        if (actorHash == null || !actorHash.matches("^[0-9a-fA-F]{16,64}$")) {
            throw new BusinessException("无效的匿名参与者标识");
        }
        String surf = surface == null ? "web" : surface.trim().toLowerCase(Locale.ROOT);
        if (!ALLOWED_SURFACES.contains(surf)) {
            surf = "web";
        }
        jdbc.update("INSERT INTO product_funnel_event(event_name, actor_hash, user_id, surface, created_at) VALUES (?, ?, ?, ?, ?)",
                ev, actorHash.toLowerCase(Locale.ROOT), userId, surf, clock.now());
    }

    /**
     * 只由实际完成注册、聊天落库、草稿确认的服务端业务路径调用。
     * 客户端上报不会写 milestone_key，不能影响真实账号转化率。
     * 账号 + 事件唯一：重试、跨设备和并发不改变首次时间。
     * 与业务写入共用事务，回滚时不会留下成功事件；不记录正文。
     */
    public void recordMilestone(String eventName, Long userId) {
        if (eventName == null || !ACCOUNT_MILESTONES.contains(eventName) || userId == null || userId <= 0) {
            throw new BusinessException("无效的账号漏斗事件");
        }
        jdbc.update("""
                INSERT INTO product_funnel_event
                    (event_name, actor_hash, user_id, surface, created_at, milestone_key)
                VALUES (?, ?, ?, 'server', ?, ?)
                ON DUPLICATE KEY UPDATE milestone_key = milestone_key
                """, eventName, accountHash(userId),
                userId, clock.now(), userId + ":" + eventName);
    }

    public Map<String, Object> report(int days) {
        int safeDays = Math.max(1, Math.min(90, days));
        LocalDateTime now = clock.now();
        LocalDateTime since = now.toLocalDate().minusDays(safeDays - 1L).atStartOfDay();
        LocalDateTime observedThrough = now.minusHours(ACTIVATION_HOURS);
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT event_name AS eventName, COUNT(*) AS totalEvents, COUNT(DISTINCT actor_hash) AS uniqueActors "
                        + "FROM product_funnel_event WHERE created_at >= ? GROUP BY event_name",
                since);
        Map<String, Long> uniqueByStage = new LinkedHashMap<>();
        Map<String, Long> totalByStage = new LinkedHashMap<>();
        for (String stage : FUNNEL_STAGES) {
            uniqueByStage.put(stage, 0L);
            totalByStage.put(stage, 0L);
        }
        for (Map<String, Object> row : rows) {
            String stage = String.valueOf(row.get("eventName"));
            if (uniqueByStage.containsKey(stage)) {
                uniqueByStage.put(stage, ((Number) row.get("uniqueActors")).longValue());
                totalByStage.put(stage, ((Number) row.get("totalEvents")).longValue());
            }
        }
        // 独立阶段人数只能表示活动量，不能相除当作转化率。
        // 仅纳入有可信注册事件且完整观察 24h 的账号；历史客户端事件
        // 仍可显示在阶段计数中，但不冒充可信历史队列。
        Map<String, Object> cohort = jdbc.queryForMap("""
                SELECT COUNT(*) AS registrations,
                       COALESCE(SUM(CASE WHEN m.created_at >= r.created_at
                           AND m.created_at <= TIMESTAMPADD(HOUR, 24, r.created_at)
                           AND (m.created_at > r.created_at OR m.id > r.id)
                           THEN 1 ELSE 0 END), 0) AS firstMessages,
                       COALESCE(SUM(CASE WHEN d.created_at >= r.created_at
                           AND d.created_at <= TIMESTAMPADD(HOUR, 24, r.created_at)
                           AND (d.created_at > r.created_at OR d.id > r.id)
                           THEN 1 ELSE 0 END), 0) AS confirmedDrafts
                FROM product_funnel_event r
                LEFT JOIN product_funnel_event m
                    ON m.milestone_key = CONCAT(r.user_id, ':first_ai_message')
                LEFT JOIN product_funnel_event d
                    ON d.milestone_key = CONCAT(r.user_id, ':draft_confirmed')
                WHERE r.event_name = 'register' AND r.milestone_key IS NOT NULL
                    AND r.created_at >= ? AND r.created_at <= ?
                """, since, observedThrough);
        long registered = ((Number) cohort.get("registrations")).longValue();
        long firstMessages = ((Number) cohort.get("firstMessages")).longValue();
        long confirmedDrafts = ((Number) cohort.get("confirmedDrafts")).longValue();

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("days", safeDays);
        out.put("since", since.toString());
        out.put("uniqueActorsByStage", uniqueByStage);
        out.put("totalEventsByStage", totalByStage);
        out.put("cohortObservedThrough", observedThrough.toString());
        out.put("activationWindowHours", ACTIVATION_HOURS);
        out.put("eligibleRegistrationCount", registered);
        out.put("firstMessageWithin24hCount", firstMessages);
        out.put("draftConfirmedWithin24hCount", confirmedDrafts);
        // 保留旧键，但用同一账号的 24h 转化率取代原来的独立人数相除。
        out.put("registerToFirstMessageRate", rate(firstMessages, registered));
        out.put("registerToDraftConfirmedRate24h", rate(confirmedDrafts, registered));
        return out;
    }

    private static String accountHash(Long userId) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(("user:" + userId).getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static Double rate(long converted, long registered) {
        // 没有完整观察的注册样本，与有样本但无人转化（0%）是两回事。
        return registered == 0 ? null : Math.round(converted * 10000.0 / registered) / 100.0;
    }
}
