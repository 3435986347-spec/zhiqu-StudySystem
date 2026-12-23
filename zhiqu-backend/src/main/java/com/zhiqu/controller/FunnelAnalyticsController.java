package com.zhiqu.controller;

import com.zhiqu.common.Result;
import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.analytics.ProductFunnelService;
import com.zhiqu.service.auth.AuthLifecycleService;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * 匿名产品转化漏斗上报入口：仅接受白名单内的固定事件名和脱敏哈希标识。
 */
@RestController
@RequestMapping("/api/analytics")
public class FunnelAnalyticsController {

    private final ProductFunnelService funnelService;

    public FunnelAnalyticsController(ProductFunnelService funnelService) {
        this.funnelService = funnelService;
    }

    @PostMapping("/event")
    public Result<Map<String, Object>> recordEvent(@RequestBody Map<String, Object> body) {
        String event = body.get("event") == null ? "" : String.valueOf(body.get("event"));
        String surface = body.get("surface") == null ? "web" : String.valueOf(body.get("surface"));
        Long userId = null;
        try {
            userId = SecurityUtils.getCurrentUserId();
        } catch (Exception ignored) {
            // 公开页未登录访客
        }
        String rawActor = body.get("actorId") == null ? "" : String.valueOf(body.get("actorId")).trim();
        String actorHash = !rawActor.isEmpty()
                ? AuthLifecycleService.sha256Hex("actor:" + rawActor)
                : (userId != null ? AuthLifecycleService.sha256Hex("user:" + userId) : "");
        funnelService.record(event, actorHash, userId, surface);
        return Result.success(Map.of("accepted", true));
    }
}
