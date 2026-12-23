package com.zhiqu.controller;

import com.zhiqu.common.Result;
import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.billing.UsageMeteringAndBillingService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/billing")
public class BillingController {

    private final UsageMeteringAndBillingService billingService;

    public BillingController(UsageMeteringAndBillingService billingService) {
        this.billingService = billingService;
    }

    @GetMapping("/summary")
    public Result<Map<String, Object>> summary() {
        return Result.success(billingService.summary(SecurityUtils.getCurrentUserId()));
    }

    @GetMapping("/plans")
    public Result<List<Map<String, Object>>> plans() {
        return Result.success(billingService.plansCatalog());
    }
}
