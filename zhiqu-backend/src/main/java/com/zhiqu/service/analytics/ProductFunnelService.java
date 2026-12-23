package com.zhiqu.service.analytics;

import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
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

    public Map<String, Object> report(int days) {
        int safeDays = Math.max(1, Math.min(90, days));
        LocalDateTime since = clock.today().minusDays(safeDays - 1L).atStartOfDay();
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
        long registered = uniqueByStage.get("register");
        long activated = uniqueByStage.get("first_ai_message");
        double activationRate = registered > 0 ? Math.round((activated * 10000.0) / registered) / 100.0 : 0.0;

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("days", safeDays);
        out.put("since", since.toString());
        out.put("uniqueActorsByStage", uniqueByStage);
        out.put("totalEventsByStage", totalByStage);
        out.put("registerToFirstMessageRate", activationRate);
        return out;
    }
}
