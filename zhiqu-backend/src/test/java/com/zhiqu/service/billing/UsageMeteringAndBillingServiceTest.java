package com.zhiqu.service.billing;

import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import com.zhiqu.entity.AiModelConfig;
import com.zhiqu.entity.AiUsageLedger;
import com.zhiqu.entity.UserEntitlement;
import com.zhiqu.mapper.AiUsageLedgerMapper;
import com.zhiqu.mapper.UserEntitlementMapper;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class UsageMeteringAndBillingServiceTest {

    private static AiModelConfig model(String ownerType) {
        AiModelConfig m = new AiModelConfig();
        m.setId(ownerType.equals("SYSTEM") ? -1L : 10L);
        m.setOwnerType(ownerType);
        m.setModelName("deepseek-chat");
        return m;
    }

    private static UserEntitlement freeEnt(long userId, long daily, long monthly, long bonus) {
        UserEntitlement ent = new UserEntitlement();
        ent.setId(1L);
        ent.setUserId(userId);
        ent.setPlanTier("FREE");
        ent.setDailySystemTokenQuota(daily);
        ent.setMonthlySystemTokenQuota(monthly);
        ent.setBonusSystemTokens(bonus);
        ent.setStatus("ACTIVE");
        ent.setPeriodStart(LocalDate.of(2026, 12, 1));
        ent.setPeriodEnd(LocalDate.of(2026, 12, 31));
        return ent;
    }

    @Test
    @DisplayName("用户自带 API Key（BYOK）永不受平台试用配额拦截")
    void byokNeverBlockedBySystemQuota() {
        UserEntitlementMapper entMapper = mock(UserEntitlementMapper.class);
        AiUsageLedgerMapper ledgerMapper = mock(AiUsageLedgerMapper.class);
        UsageMeteringAndBillingService service = new UsageMeteringAndBillingService(
                entMapper, ledgerMapper, new BusinessClock("Asia/Shanghai"), 200_000, 50_000, 5_000_000, 500_000, true);

        assertDoesNotThrow(() -> service.assertSystemModelQuotaAllowed(1L, model("USER")));
    }

    @Test
    @DisplayName("系统模型按账号日/月额度拦截，赠送额度包可平滑扩展月度可用额")
    void systemModelQuotaEnforcedWithBonusExtension() {
        UserEntitlementMapper entMapper = mock(UserEntitlementMapper.class);
        AiUsageLedgerMapper ledgerMapper = mock(AiUsageLedgerMapper.class);
        when(entMapper.selectOne(any())).thenReturn(freeEnt(1L, 50_000, 200_000, 0));
        when(ledgerMapper.sumTokensSince(eq(1L), eq("SYSTEM"), any(LocalDateTime.class)))
                .thenReturn(50_000L);

        UsageMeteringAndBillingService service = new UsageMeteringAndBillingService(
                entMapper, ledgerMapper, new BusinessClock("Asia/Shanghai"), 200_000, 50_000, 5_000_000, 500_000, true);

        BusinessException dailyEx = assertThrows(BusinessException.class,
                () -> service.assertSystemModelQuotaAllowed(1L, model("SYSTEM")));
        assertTrue(dailyEx.getMessage().contains("今日系统模型试用额度已用完"));

        // 日内未超但月内超，加上 100k bonus 后放行
        when(entMapper.selectOne(any())).thenReturn(freeEnt(1L, 50_000, 200_000, 100_000));
        when(ledgerMapper.sumTokensSince(eq(1L), eq("SYSTEM"), any(LocalDateTime.class)))
                .thenReturn(10_000L, 250_000L);
        assertDoesNotThrow(() -> service.assertSystemModelQuotaAllowed(1L, model("SYSTEM")));
    }

    @Test
    @DisplayName("统一账本按缓存命中折算成本并汇总三端明细")
    void recordsCacheDiscountedCostAndSummarizesAcrossChannels() {
        UserEntitlementMapper entMapper = mock(UserEntitlementMapper.class);
        AiUsageLedgerMapper ledgerMapper = mock(AiUsageLedgerMapper.class);
        when(entMapper.selectOne(any())).thenReturn(freeEnt(1L, 50_000, 200_000, 0));
        when(ledgerMapper.sumTokensSince(eq(1L), eq("SYSTEM"), any(LocalDateTime.class))).thenReturn(1_000L, 2_000L);
        when(ledgerMapper.aggregateByChannelSince(eq(1L), any(LocalDateTime.class))).thenReturn(List.of(
                Map.of("channel", "CLI_HARNESS", "ownerType", "SYSTEM", "calls", 3L,
                        "promptTokens", 10_000L, "completionTokens", 2_000L, "cachedTokens", 8_000L, "costMicroCny", 22_400L)
        ));

        UsageMeteringAndBillingService service = new UsageMeteringAndBillingService(
                entMapper, ledgerMapper, new BusinessClock("Asia/Shanghai"), 200_000, 50_000, 5_000_000, 500_000, true);

        // 10000 prompt (8000 cached + 2000 uncached) + 1000 completion
        // = 2000*2 + 8000*0.3 + 1000*8 = 4000 + 2400 + 8000 = 14400 micro CNY
        assertEquals(14_400L, UsageMeteringAndBillingService.estimateCostMicroCny(10_000, 1_000, 8_000));

        service.recordUsage(1L, "WEB_CHAT", model("SYSTEM"), 10_000, 1_000, 8_000, false, 77L);
        ArgumentCaptor<AiUsageLedger> cap = ArgumentCaptor.forClass(AiUsageLedger.class);
        verify(ledgerMapper).insert(cap.capture());
        assertEquals("WEB_CHAT", cap.getValue().getChannel());
        assertEquals("SYSTEM", cap.getValue().getOwnerType());
        assertEquals(14_400L, cap.getValue().getEstimatedCostMicroCny());

        Map<String, Object> summary = service.summary(1L);
        assertEquals("FREE", summary.get("planTier"));
        assertEquals(80.0, summary.get("cacheHitRate"));
        assertEquals(49_000L, summary.get("dailySystemRemaining"));

        // 非法或超长档位/状态参数必须被业务校验拦截（避免落库截断 500）
        assertThrows(BusinessException.class, () -> service.adminUpdateEntitlement(1L, "X".repeat(64), null, null, null, null));
        assertThrows(BusinessException.class, () -> service.adminUpdateEntitlement(1L, null, null, null, null, "Y".repeat(64)));
    }
}
