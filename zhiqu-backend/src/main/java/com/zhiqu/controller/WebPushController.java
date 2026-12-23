package com.zhiqu.controller;

import com.zhiqu.common.Result;
import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.integration.WebPushSubscriptionService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@RequestMapping("/api/push")
public class WebPushController {

    private final WebPushSubscriptionService pushService;

    public WebPushController(WebPushSubscriptionService pushService) {
        this.pushService = pushService;
    }

    @GetMapping("/status")
    public Result<Map<String, Object>> status() {
        return Result.success(pushService.configStatus(SecurityUtils.getCurrentUserId()));
    }

    @PostMapping("/subscribe")
    public Result<Map<String, Object>> subscribe(@RequestBody Map<String, Object> body, HttpServletRequest request) {
        String endpoint = body.get("endpoint") == null ? "" : String.valueOf(body.get("endpoint"));
        @SuppressWarnings("unchecked")
        Map<String, Object> keys = body.get("keys") instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
        String p256dh = keys.get("p256dh") == null ? String.valueOf(body.getOrDefault("p256dh", "")) : String.valueOf(keys.get("p256dh"));
        String auth = keys.get("auth") == null ? String.valueOf(body.getOrDefault("auth", "")) : String.valueOf(keys.get("auth"));
        String ua = request == null ? "" : request.getHeader("User-Agent");
        return Result.success(pushService.subscribe(SecurityUtils.getCurrentUserId(), endpoint, p256dh, auth, ua));
    }

    @DeleteMapping("/subscribe")
    public Result<Map<String, Object>> unsubscribe(@RequestParam(required = false) String endpoint) {
        return Result.success(pushService.unsubscribe(SecurityUtils.getCurrentUserId(), endpoint));
    }
}
