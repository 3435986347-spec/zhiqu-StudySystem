package com.zhiqu.service.billing;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import com.zhiqu.entity.AiModelConfig;
import com.zhiqu.entity.AiUsageLedger;
import com.zhiqu.entity.UserEntitlement;
import com.zhiqu.mapper.AiUsageLedgerMapper;
import com.zhiqu.mapper.UserEntitlementMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * 统一三端（Web / Desktop / CLI）用量账本与系统模型免费试用/分层配额服务。
 *
 * <p>BYOK（用户自己的 API Key）始终免受平台配额限制；系统模型按账号日/月额度硬控，
 * 让运营方可以安全开启「注册即体验」而不必承担开放注册下的无限账单风险。
 */
@Service
public class UsageMeteringAndBillingService {

    public static final String TIER_FREE = "FREE";
    public static final String TIER_PRO = "PRO";
    public static final String TIER_ENTERPRISE = "ENTERPRISE";

    /** 参考成本核算口径（微元/token）：未命中输入 2 微元、命中缓存输入 0.3 微元、输出 8 微元。 */
    private static final double MICRO_CNY_PER_UNCACHED_INPUT = 2.0;
    private static final double MICRO_CNY_PER_CACHED_INPUT = 0.3;
    private static final double MICRO_CNY_PER_OUTPUT = 8.0;

    private final UserEntitlementMapper entitlementMapper;
    private final AiUsageLedgerMapper ledgerMapper;
    private final BusinessClock clock;
    private final long freeMonthlyQuota;
    private final long freeDailyQuota;
    private final long proMonthlyQuota;
    private final long proDailyQuota;
    private final boolean enforceSystemQuota;

    public UsageMeteringAndBillingService(UserEntitlementMapper entitlementMapper,
                                          AiUsageLedgerMapper ledgerMapper,
                                          BusinessClock clock,
                                          @Value("${app.billing.free-monthly-system-tokens:200000}") long freeMonthlyQuota,
                                          @Value("${app.billing.free-daily-system-tokens:50000}") long freeDailyQuota,
                                          @Value("${app.billing.pro-monthly-system-tokens:5000000}") long proMonthlyQuota,
                                          @Value("${app.billing.pro-daily-system-tokens:500000}") long proDailyQuota,
                                          @Value("${app.billing.enforce-system-quota:true}") boolean enforceSystemQuota) {
        this.entitlementMapper = entitlementMapper;
        this.ledgerMapper = ledgerMapper;
        this.clock = clock;
        this.freeMonthlyQuota = Math.max(0L, freeMonthlyQuota);
        this.freeDailyQuota = Math.max(0L, freeDailyQuota);
        this.proMonthlyQuota = Math.max(0L, proMonthlyQuota);
        this.proDailyQuota = Math.max(0L, proDailyQuota);
        this.enforceSystemQuota = enforceSystemQuota;
    }

    public UserEntitlement getOrInitEntitlement(Long userId) {
        UserEntitlement existing = entitlementMapper.selectOne(
                new LambdaQueryWrapper<UserEntitlement>().eq(UserEntitlement::getUserId, userId));
        if (existing != null) {
            return existing;
        }
        LocalDate today = clock.today();
        UserEntitlement created = new UserEntitlement();
        created.setUserId(userId);
        created.setPlanTier(TIER_FREE);
        created.setMonthlySystemTokenQuota(freeMonthlyQuota);
        created.setDailySystemTokenQuota(freeDailyQuota);
        created.setBonusSystemTokens(0L);
        created.setPeriodStart(today.withDayOfMonth(1));
        created.setPeriodEnd(today.withDayOfMonth(today.lengthOfMonth()));
        created.setStatus("ACTIVE");
        try {
            entitlementMapper.insert(created);
            return created;
        } catch (DuplicateKeyException ignored) {
            return entitlementMapper.selectOne(
                    new LambdaQueryWrapper<UserEntitlement>().eq(UserEntitlement::getUserId, userId));
        }
    }

    /**
     * 调用系统模型前的硬额度校验；用户自带 API Key（ownerType != SYSTEM）始终放行。
     */
    public void assertSystemModelQuotaAllowed(Long userId, AiModelConfig model) {
        if (!enforceSystemQuota || userId == null || model == null) {
            return;
        }
        if (!"SYSTEM".equalsIgnoreCase(model.getOwnerType())) {
            return;
        }
        UserEntitlement ent = getOrInitEntitlement(userId);
        if (!"ACTIVE".equalsIgnoreCase(ent.getStatus())) {
            throw new BusinessException("当前账号的系统模型试用权限已暂停，请在「设置 → AI 模型」中配置你自己的模型 Key");
        }
        LocalDate today = clock.today();
        LocalDateTime dayStart = today.atStartOfDay();
        LocalDateTime monthStart = today.withDayOfMonth(1).atStartOfDay();
        long dailyUsed = ledgerMapper.sumTokensSince(userId, "SYSTEM", dayStart);
        long dailyCap = ent.getDailySystemTokenQuota() == null ? freeDailyQuota : ent.getDailySystemTokenQuota();
        if (dailyCap > 0 && dailyUsed >= dailyCap) {
            throw new BusinessException("今日系统模型试用额度已用完（" + dailyUsed + " / " + dailyCap
                    + " tokens）。明天自动恢复，或升级套餐 / 在「设置 → AI 模型」中配置自己的 API Key 继续使用");
        }
        long monthlyUsed = ledgerMapper.sumTokensSince(userId, "SYSTEM", monthStart);
        long monthlyCap = (ent.getMonthlySystemTokenQuota() == null ? freeMonthlyQuota : ent.getMonthlySystemTokenQuota())
                + (ent.getBonusSystemTokens() == null ? 0L : ent.getBonusSystemTokens());
        if (monthlyCap > 0 && monthlyUsed >= monthlyCap) {
            throw new BusinessException("本月系统模型额度已用完（" + monthlyUsed + " / " + monthlyCap
                    + " tokens）。请升级套餐或前往「设置 → AI 模型」绑定你自己的模型 Key");
        }
    }

    public static long estimateCostMicroCny(int promptTokens, int completionTokens, Integer cachedTokens) {
        int safePrompt = Math.max(0, promptTokens);
        int safeCompletion = Math.max(0, completionTokens);
        int safeCached = cachedTokens == null ? 0 : Math.max(0, Math.min(safePrompt, cachedTokens));
        int uncached = safePrompt - safeCached;
        return Math.round(uncached * MICRO_CNY_PER_UNCACHED_INPUT
                + safeCached * MICRO_CNY_PER_CACHED_INPUT
                + safeCompletion * MICRO_CNY_PER_OUTPUT);
    }

    public void recordUsage(Long userId, String channel, AiModelConfig model,
                            int promptTokens, int completionTokens, Integer cachedTokens,
                            boolean estimated, Long conversationId) {
        if (userId == null) {
            return;
        }
        AiUsageLedger row = new AiUsageLedger();
        row.setUserId(userId);
        row.setChannel(channel == null || channel.isBlank() ? "WEB_CHAT" : channel.trim().toUpperCase(Locale.ROOT));
        row.setOwnerType(model != null && "SYSTEM".equalsIgnoreCase(model.getOwnerType()) ? "SYSTEM" : "USER");
        row.setModelId(model == null ? null : model.getId());
        row.setModelName(model == null ? null : model.getModelName());
        row.setPromptTokens(Math.max(0, promptTokens));
        row.setCompletionTokens(Math.max(0, completionTokens));
        row.setCachedTokens(cachedTokens);
        row.setEstimatedCostMicroCny(estimateCostMicroCny(promptTokens, completionTokens, cachedTokens));
        row.setEstimated(estimated ? 1 : 0);
        row.setConversationId(conversationId);
        row.setCreatedAt(clock.now());
        ledgerMapper.insert(row);
    }

    public Map<String, Object> summary(Long userId) {
        UserEntitlement ent = getOrInitEntitlement(userId);
        LocalDate today = clock.today();
        long dailyUsed = ledgerMapper.sumTokensSince(userId, "SYSTEM", today.atStartOfDay());
        long monthlyUsed = ledgerMapper.sumTokensSince(userId, "SYSTEM", today.withDayOfMonth(1).atStartOfDay());
        long dailyCap = ent.getDailySystemTokenQuota() == null ? freeDailyQuota : ent.getDailySystemTokenQuota();
        long monthlyCap = (ent.getMonthlySystemTokenQuota() == null ? freeMonthlyQuota : ent.getMonthlySystemTokenQuota())
                + (ent.getBonusSystemTokens() == null ? 0L : ent.getBonusSystemTokens());

        List<Map<String, Object>> channels = ledgerMapper.aggregateByChannelSince(
                userId, today.minusDays(30).atStartOfDay());
        long totalPrompt = 0L;
        long totalCompletion = 0L;
        long totalCached = 0L;
        long totalCostMicroCny = 0L;
        for (Map<String, Object> row : channels) {
            totalPrompt += numberOf(row.get("promptTokens"));
            totalCompletion += numberOf(row.get("completionTokens"));
            totalCached += numberOf(row.get("cachedTokens"));
            totalCostMicroCny += numberOf(row.get("costMicroCny"));
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("planTier", ent.getPlanTier());
        out.put("status", ent.getStatus());
        out.put("dailySystemQuota", dailyCap);
        out.put("dailySystemUsed", dailyUsed);
        out.put("dailySystemRemaining", Math.max(0L, dailyCap - dailyUsed));
        out.put("monthlySystemQuota", monthlyCap);
        out.put("monthlySystemUsed", monthlyUsed);
        out.put("monthlySystemRemaining", Math.max(0L, monthlyCap - monthlyUsed));
        out.put("bonusSystemTokens", ent.getBonusSystemTokens() == null ? 0L : ent.getBonusSystemTokens());
        out.put("last30DaysPromptTokens", totalPrompt);
        out.put("last30DaysCompletionTokens", totalCompletion);
        out.put("last30DaysCachedTokens", totalCached);
        out.put("cacheHitRate", totalPrompt > 0 ? Math.round((totalCached * 10000.0) / totalPrompt) / 100.0 : 0.0);
        out.put("last30DaysEstimatedCostCny", Math.round(totalCostMicroCny / 10_000.0) / 100.0);
        out.put("byChannel", channels);
        return out;
    }

    public List<Map<String, Object>> plansCatalog() {
        return List.of(
                Map.of("tier", TIER_FREE, "name", "个人免费版", "monthlyPriceCny", 0,
                        "monthlySystemTokens", freeMonthlyQuota, "dailySystemTokens", freeDailyQuota,
                        "highlights", List.of("注册即享系统模型试用额度", "支持无限自带 API Key（BYOK）", "四象限任务、知识 Wiki 与桌面应用")),
                Map.of("tier", TIER_PRO, "name", "专业办公版", "monthlyPriceCny", 39,
                        "monthlySystemTokens", proMonthlyQuota, "dailySystemTokens", proDailyQuota,
                        "highlights", List.of("25 倍系统模型月度高速额度", "三端（网页 / 桌面 / CLI）统一计量与优先并发", "日历同步、Web Push 与只读分享链接")),
                Map.of("tier", TIER_ENTERPRISE, "name", "团队与私有部署版", "monthlyPriceCny", 199,
                        "monthlySystemTokens", proMonthlyQuota * 5, "dailySystemTokens", proDailyQuota * 5,
                        "highlights", List.of("独立配额与多成员治理", "支持自托管内网模型与 MCP 企业集成", "专属容灾备份与 SLA 支持"))
        );
    }

    public UserEntitlement adminUpdateEntitlement(Long userId, String planTier, Long monthlyQuota,
                                                  Long dailyQuota, Long bonusTokens, String status) {
        if (userId == null || userId <= 0) {
            throw new BusinessException("无效的用户编号");
        }
        String normalizedTier = null;
        if (planTier != null && !planTier.isBlank()) {
            normalizedTier = planTier.trim().toUpperCase(Locale.ROOT);
            if (!java.util.Set.of(TIER_FREE, TIER_PRO, TIER_ENTERPRISE).contains(normalizedTier)) {
                throw new BusinessException("不支持的套餐档位，仅支持 FREE / PRO / ENTERPRISE");
            }
        }
        String normalizedStatus = null;
        if (status != null && !status.isBlank()) {
            normalizedStatus = status.trim().toUpperCase(Locale.ROOT);
            if (!java.util.Set.of("ACTIVE", "SUSPENDED").contains(normalizedStatus)) {
                throw new BusinessException("不支持的权益状态，仅支持 ACTIVE / SUSPENDED");
            }
        }
        UserEntitlement ent = getOrInitEntitlement(userId);
        if (normalizedTier != null) {
            ent.setPlanTier(normalizedTier);
            if (monthlyQuota == null) {
                ent.setMonthlySystemTokenQuota(TIER_PRO.equals(normalizedTier) ? proMonthlyQuota
                        : TIER_ENTERPRISE.equals(normalizedTier) ? proMonthlyQuota * 5 : freeMonthlyQuota);
            }
            if (dailyQuota == null) {
                ent.setDailySystemTokenQuota(TIER_PRO.equals(normalizedTier) ? proDailyQuota
                        : TIER_ENTERPRISE.equals(normalizedTier) ? proDailyQuota * 5 : freeDailyQuota);
            }
        }
        if (monthlyQuota != null && monthlyQuota >= 0) {
            ent.setMonthlySystemTokenQuota(monthlyQuota);
        }
        if (dailyQuota != null && dailyQuota >= 0) {
            ent.setDailySystemTokenQuota(dailyQuota);
        }
        if (bonusTokens != null && bonusTokens >= 0) {
            ent.setBonusSystemTokens(bonusTokens);
        }
        if (normalizedStatus != null) {
            ent.setStatus(normalizedStatus);
        }
        ent.setUpdatedAt(clock.now());
        entitlementMapper.updateById(ent);
        return ent;
    }

    private static long numberOf(Object v) {
        return v instanceof Number n ? n.longValue() : 0L;
    }
}
