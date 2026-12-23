package com.zhiqu.service.integration;

import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import com.zhiqu.service.auth.AuthLifecycleService;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.net.InetAddress;
import java.net.URI;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Web Push 浏览器离线订阅管理服务：补齐 service-worker.js 中预留的订阅存储、VAPID 公钥下发与安全端点校验。
 */
@Service
public class WebPushSubscriptionService {

    private final JdbcTemplate jdbc;
    private final BusinessClock clock;
    private final String vapidPublicKey;

    public WebPushSubscriptionService(JdbcTemplate jdbc,
                                      BusinessClock clock,
                                      @Value("${app.push.vapid-public-key:}") String vapidPublicKey) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.vapidPublicKey = vapidPublicKey == null ? "" : vapidPublicKey.trim();
    }

    public Map<String, Object> configStatus(Long userId) {
        Integer count = userId == null ? 0 : jdbc.queryForObject(
                "SELECT COUNT(*) FROM web_push_subscription WHERE user_id = ?", Integer.class, userId);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("enabled", !vapidPublicKey.isEmpty());
        out.put("vapidPublicKey", vapidPublicKey);
        out.put("subscriptionCount", count == null ? 0 : count);
        return out;
    }

    public Map<String, Object> subscribe(Long userId, String endpoint, String p256dh, String authKey, String userAgent) {
        String cleanEndpoint = validatePushEndpoint(endpoint);
        if (p256dh == null || p256dh.isBlank() || authKey == null || authKey.isBlank()) {
            throw new BusinessException("缺少 Web Push 加密公钥参数（p256dh / auth）");
        }
        String hash = AuthLifecycleService.sha256Hex(cleanEndpoint);
        int updated = jdbc.update(
                "UPDATE web_push_subscription SET user_id = ?, p256dh = ?, auth_key = ?, user_agent = ? WHERE endpoint_hash = ?",
                userId, p256dh.trim(), authKey.trim(), trimAgent(userAgent), hash);
        if (updated == 0) {
            jdbc.update(
                    "INSERT INTO web_push_subscription(user_id, endpoint, endpoint_hash, p256dh, auth_key, user_agent, created_at) "
                            + "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    userId, cleanEndpoint, hash, p256dh.trim(), authKey.trim(), trimAgent(userAgent), clock.now());
        }
        return Map.of("subscribed", true, "endpointHash", hash);
    }

    public Map<String, Object> unsubscribe(Long userId, String endpoint) {
        if (endpoint == null || endpoint.isBlank()) {
            int removed = jdbc.update("DELETE FROM web_push_subscription WHERE user_id = ?", userId);
            return Map.of("removed", removed);
        }
        String hash = AuthLifecycleService.sha256Hex(endpoint.trim());
        int removed = jdbc.update("DELETE FROM web_push_subscription WHERE user_id = ? AND endpoint_hash = ?", userId, hash);
        return Map.of("removed", removed);
    }

    public List<Map<String, Object>> listSubscriptions(Long userId) {
        return jdbc.queryForList(
                "SELECT endpoint_hash AS endpointHash, user_agent AS userAgent, created_at AS createdAt "
                        + "FROM web_push_subscription WHERE user_id = ? ORDER BY created_at DESC",
                userId);
    }

    /** 仅允许公网 HTTPS 推送网关，拒绝内网与回环地址（防 SSRF）。 */
    public static String validatePushEndpoint(String endpoint) {
        if (endpoint == null || endpoint.isBlank()) {
            throw new BusinessException("Web Push endpoint 不能为空");
        }
        URI uri;
        try {
            uri = URI.create(endpoint.trim());
        } catch (IllegalArgumentException e) {
            throw new BusinessException("Web Push endpoint 不是合法的 URL");
        }
        if (!"https".equalsIgnoreCase(uri.getScheme())) {
            throw new BusinessException("Web Push endpoint 必须使用 HTTPS");
        }
        if (uri.getRawUserInfo() != null) {
            throw new BusinessException("Web Push endpoint 不能包含认证信息");
        }
        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            throw new BusinessException("Web Push endpoint 缺少主机名");
        }
        String lower = host.toLowerCase(Locale.ROOT);
        if (lower.equals("localhost") || lower.endsWith(".localhost") || lower.endsWith(".local")) {
            throw new BusinessException("Web Push endpoint 不允许指向本机或内网地址");
        }
        try {
            InetAddress addr = InetAddress.getByName(host);
            if (addr.isAnyLocalAddress() || addr.isLoopbackAddress() || addr.isLinkLocalAddress() || addr.isSiteLocalAddress()) {
                throw new BusinessException("Web Push endpoint 不允许指向本机或内网地址");
            }
        } catch (java.net.UnknownHostException ignored) {
            // 离线环境跳过 DNS 解析，已拦截显式字面量私网地址
        }
        return endpoint.trim();
    }

    private static String trimAgent(String ua) {
        if (ua == null) {
            return "";
        }
        return ua.length() > 250 ? ua.substring(0, 250) : ua;
    }
}
