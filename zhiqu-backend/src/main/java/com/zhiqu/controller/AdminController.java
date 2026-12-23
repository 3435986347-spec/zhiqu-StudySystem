package com.zhiqu.controller;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.zhiqu.common.BusinessException;
import com.zhiqu.common.Result;
import com.zhiqu.entity.RuntimeIssue;
import com.zhiqu.entity.SysUser;
import com.zhiqu.entity.UserFeedback;
import com.zhiqu.mapper.RuntimeIssueMapper;
import com.zhiqu.mapper.SysUserMapper;
import com.zhiqu.mapper.UserFeedbackMapper;
import com.zhiqu.rag.RagAdminService;
import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.AdminGuard;
import com.zhiqu.service.RuntimeFlagService;
import com.zhiqu.service.SharedPlanEventService;
import com.zhiqu.service.SharedPlanService;
import com.zhiqu.service.TrafficMonitorService;
import com.zhiqu.service.harness.AccessTokenService;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.security.SecureRandom;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/admin")
public class AdminController {
    private final AdminGuard adminGuard;
    private final TrafficMonitorService trafficMonitorService;
    private final SysUserMapper userMapper;
    private final UserFeedbackMapper feedbackMapper;
    private final RuntimeIssueMapper runtimeIssueMapper;
    private final SharedPlanService sharedPlanService;
    private final SharedPlanEventService eventService;
    private final PasswordEncoder passwordEncoder;
    private final RagAdminService ragAdminService;
    private final com.zhiqu.rag.RagIndexJobService ragIndexJobService;
    private final RuntimeFlagService runtimeFlagService;
    private final AccessTokenService accessTokenService;
    private final com.zhiqu.service.ai.ProviderCircuitBreaker providerCircuitBreaker;
    private final com.zhiqu.service.desktop.DesktopDownloads desktopDownloads;
    private com.zhiqu.service.billing.UsageMeteringAndBillingService billingService;
    private com.zhiqu.service.analytics.ProductFunnelService funnelService;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    public void setBillingService(com.zhiqu.service.billing.UsageMeteringAndBillingService billingService) {
        this.billingService = billingService;
    }

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    public void setFunnelService(com.zhiqu.service.analytics.ProductFunnelService funnelService) {
        this.funnelService = funnelService;
    }

    public AdminController(AdminGuard adminGuard,
                           TrafficMonitorService trafficMonitorService,
                           SysUserMapper userMapper,
                           UserFeedbackMapper feedbackMapper,
                           RuntimeIssueMapper runtimeIssueMapper,
                           SharedPlanService sharedPlanService,
                           SharedPlanEventService eventService,
                           PasswordEncoder passwordEncoder,
                           RagAdminService ragAdminService,
                           com.zhiqu.rag.RagIndexJobService ragIndexJobService,
                           RuntimeFlagService runtimeFlagService,
                           AccessTokenService accessTokenService) {
        this(adminGuard, trafficMonitorService, userMapper, feedbackMapper, runtimeIssueMapper,
                sharedPlanService, eventService, passwordEncoder, ragAdminService, ragIndexJobService,
                runtimeFlagService, accessTokenService, null, null);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public AdminController(AdminGuard adminGuard,
                           TrafficMonitorService trafficMonitorService,
                           SysUserMapper userMapper,
                           UserFeedbackMapper feedbackMapper,
                           RuntimeIssueMapper runtimeIssueMapper,
                           SharedPlanService sharedPlanService,
                           SharedPlanEventService eventService,
                           PasswordEncoder passwordEncoder,
                           RagAdminService ragAdminService,
                           com.zhiqu.rag.RagIndexJobService ragIndexJobService,
                           RuntimeFlagService runtimeFlagService,
                           AccessTokenService accessTokenService,
                           com.zhiqu.service.ai.ProviderCircuitBreaker providerCircuitBreaker,
                           com.zhiqu.service.desktop.DesktopDownloads desktopDownloads) {
        this.adminGuard = adminGuard;
        this.trafficMonitorService = trafficMonitorService;
        this.userMapper = userMapper;
        this.feedbackMapper = feedbackMapper;
        this.runtimeIssueMapper = runtimeIssueMapper;
        this.sharedPlanService = sharedPlanService;
        this.eventService = eventService;
        this.passwordEncoder = passwordEncoder;
        this.ragAdminService = ragAdminService;
        this.ragIndexJobService = ragIndexJobService;
        this.runtimeFlagService = runtimeFlagService;
        this.accessTokenService = accessTokenService;
        this.providerCircuitBreaker = providerCircuitBreaker;
        this.desktopDownloads = desktopDownloads;
    }

    @GetMapping("/observability")
    public Result<Map<String, Object>> observability() {
        requireAdmin();
        Runtime rt = Runtime.getRuntime();
        Map<String, Object> jvm = new LinkedHashMap<>();
        jvm.put("usedHeapMb", (rt.totalMemory() - rt.freeMemory()) / (1024 * 1024));
        jvm.put("maxHeapMb", rt.maxMemory() / (1024 * 1024));
        jvm.put("availableProcessors", rt.availableProcessors());
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("jvm", jvm);
        data.put("providerCircuits", providerCircuitBreaker == null ? Map.of() : providerCircuitBreaker.snapshot());
        data.put("desktopParity", desktopDownloads == null ? Map.of() : desktopDownloads.parityReport());
        return Result.success(data);
    }

    @GetMapping("/funnel")
    public Result<Map<String, Object>> funnel(@RequestParam(defaultValue = "30") int days) {
        requireAdmin();
        if (funnelService == null) {
            return Result.success(Map.of("days", days, "uniqueActorsByStage", Map.of()));
        }
        return Result.success(funnelService.report(days));
    }

    @PutMapping("/users/{id}/entitlement")
    public Result<Map<String, Object>> updateUserEntitlement(@PathVariable Long id,
                                                             @RequestBody Map<String, Object> body) {
        requireAdmin();
        if (billingService == null) {
            throw new BusinessException("计费配额服务未就绪");
        }
        String planTier = body.get("planTier") == null ? null : String.valueOf(body.get("planTier"));
        Long monthlyQuota = body.get("monthlySystemTokenQuota") instanceof Number n ? n.longValue() : null;
        Long dailyQuota = body.get("dailySystemTokenQuota") instanceof Number n ? n.longValue() : null;
        Long bonusTokens = body.get("bonusSystemTokens") instanceof Number n ? n.longValue() : null;
        String status = body.get("status") == null ? null : String.valueOf(body.get("status"));
        var updated = billingService.adminUpdateEntitlement(id, planTier, monthlyQuota, dailyQuota, bonusTokens, status);
        Map<String, Object> res = new LinkedHashMap<>();
        res.put("userId", updated.getUserId());
        res.put("planTier", updated.getPlanTier());
        res.put("monthlySystemTokenQuota", updated.getMonthlySystemTokenQuota());
        res.put("dailySystemTokenQuota", updated.getDailySystemTokenQuota());
        res.put("bonusSystemTokens", updated.getBonusSystemTokens());
        res.put("status", updated.getStatus());
        return Result.success(res);
    }

    @GetMapping("/overview")
    public Result<Map<String, Object>> overview() {
        requireAdmin();
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("traffic", trafficMonitorService.snapshot());
        data.put("userCount", userMapper.selectCount(new LambdaQueryWrapper<SysUser>()));
        data.put("feedbackOpenCount", feedbackMapper.selectCount(new LambdaQueryWrapper<UserFeedback>()
                .eq(UserFeedback::getStatus, "OPEN")));
        data.put("runtimeIssueOpenCount", runtimeIssueMapper.selectCount(new LambdaQueryWrapper<RuntimeIssue>()
                .eq(RuntimeIssue::getStatus, "OPEN")));
        return Result.success(data);
    }

    @GetMapping("/traffic")
    public Result<Map<String, Object>> traffic() {
        requireAdmin();
        return Result.success(trafficMonitorService.snapshot());
    }

    @GetMapping("/users")
    public Result<Map<String, Object>> users(@RequestParam(defaultValue = "1") long page,
                                             @RequestParam(defaultValue = "20") long size,
                                             @RequestParam(required = false) String keyword,
                                             @RequestParam(required = false) String role,
                                             @RequestParam(required = false) Integer status) {
        requireAdmin();
        long safePage = Math.max(1, page);
        long safeSize = Math.min(100, Math.max(10, size));
        LambdaQueryWrapper<SysUser> query = new LambdaQueryWrapper<SysUser>()
                .orderByDesc(SysUser::getCreatedAt);
        if (keyword != null && !keyword.isBlank()) {
            String kw = keyword.trim();
            query.and(q -> q.like(SysUser::getUsername, kw).or().like(SysUser::getNickname, kw));
        }
        if (role != null && !role.isBlank()) {
            query.eq(SysUser::getRole, role.trim().toUpperCase());
        }
        if (status != null) {
            query.eq(SysUser::getStatus, status);
        }
        Page<SysUser> result = userMapper.selectPage(new Page<>(safePage, safeSize), query);
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("records", result.getRecords().stream().map(this::userRow).toList());
        data.put("total", result.getTotal());
        data.put("page", result.getCurrent());
        data.put("size", result.getSize());
        data.put("pages", result.getPages());
        return Result.success(data);
    }

    @GetMapping("/users/{id}")
    public Result<Map<String, Object>> userDetail(@PathVariable Long id) {
        requireAdmin();
        SysUser user = userMapper.selectById(id);
        return Result.success(user == null ? new LinkedHashMap<>() : userRow(user));
    }

    @PutMapping("/users/{id}/status")
    public Result<Void> updateUserStatus(@PathVariable Long id, @RequestParam Integer status) {
        requireAdmin();
        Long currentUserId = SecurityUtils.getCurrentUserId();
        if (id != null && id.equals(currentUserId)) {
            throw new BusinessException("不能禁用当前登录的管理员账号");
        }
        SysUser user = userMapper.selectById(id);
        if (user == null) {
            throw new BusinessException("账号不存在或已删除");
        }
        if (userMapper.updateStatus(user.getId(), status != null && status == 0 ? 0 : 1) != 1) {
            throw new BusinessException("账号状态没有改成，请刷新后重试");
        }
        // 禁用时连同个人访问令牌一起撤；updateStatus 的 SQL 还会把 token_epoch 推进一格，
        // 这样重新启用后禁用前签发的 JWT 也不会复活（第三百零一轮 F2）。
        if (status != null && status == 0) {
            accessTokenService.revokeAll(user.getId());
        }
        return Result.success();
    }

    @PostMapping("/users/{id}/reset-password")
    public Result<Map<String, Object>> resetPassword(@PathVariable Long id) {
        requireAdmin();
        SysUser user = userMapper.selectById(id);
        if (user == null) {
            throw new BusinessException("账号不存在或已删除");
        }
        String tempPassword = randomPassword();
        // 重置 = 这个人之前签发的登录令牌全部作废（V37）；一条语句只动密码相关的几列
        userMapper.changePassword(user.getId(), passwordEncoder.encode(tempPassword));
        // 个人访问令牌不看 token_epoch，单独撤（第三百零一轮 F2）
        accessTokenService.revokeAll(user.getId());
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("tempPassword", tempPassword);
        return Result.success(data);
    }

    @DeleteMapping("/users/{id}")
    public Result<Void> deleteUser(@PathVariable Long id) {
        requireAdmin();
        Long currentUserId = SecurityUtils.getCurrentUserId();
        if (id != null && id.equals(currentUserId)) {
            throw new BusinessException("不能删除当前登录的管理员账号");
        }
        SysUser user = userMapper.selectById(id);
        if (user == null) {
            throw new BusinessException("账号不存在或已删除");
        }
        userMapper.deleteById(id);
        return Result.success();
    }

    @GetMapping("/users/{id}/feedback")
    public Result<List<UserFeedback>> userFeedback(@PathVariable Long id,
                                                   @RequestParam(required = false) String status) {
        requireAdmin();
        LambdaQueryWrapper<UserFeedback> query = new LambdaQueryWrapper<UserFeedback>()
                .eq(UserFeedback::getUserId, id)
                .orderByDesc(UserFeedback::getCreatedAt);
        applyStatus(query, UserFeedback::getStatus, status);
        return Result.success(feedbackMapper.selectList(query));
    }

    @GetMapping("/users/{id}/runtime-issues")
    public Result<List<RuntimeIssue>> userRuntimeIssues(@PathVariable Long id,
                                                        @RequestParam(required = false) String status) {
        requireAdmin();
        LambdaQueryWrapper<RuntimeIssue> query = new LambdaQueryWrapper<RuntimeIssue>()
                .eq(RuntimeIssue::getUserId, id)
                .orderByDesc(RuntimeIssue::getCreatedAt);
        applyStatus(query, RuntimeIssue::getStatus, status);
        return Result.success(runtimeIssueMapper.selectList(query));
    }

    @GetMapping("/feedback")
    public Result<List<UserFeedback>> feedback(@RequestParam(required = false) String status) {
        requireAdmin();
        LambdaQueryWrapper<UserFeedback> query = new LambdaQueryWrapper<UserFeedback>()
                .orderByDesc(UserFeedback::getCreatedAt);
        if (status != null && !status.isBlank()) {
            query.eq(UserFeedback::getStatus, status.trim().toUpperCase());
        }
        return Result.success(feedbackMapper.selectList(query));
    }

    @PutMapping("/feedback/{id}/close")
    public Result<Void> closeFeedback(@PathVariable Long id) {
        requireAdmin();
        UserFeedback feedback = feedbackMapper.selectById(id);
        if (feedback != null) {
            feedback.setStatus("CLOSED");
            feedbackMapper.updateById(feedback);
        }
        return Result.success();
    }

    @GetMapping("/runtime-issues")
    public Result<List<RuntimeIssue>> runtimeIssues(@RequestParam(required = false) String status) {
        requireAdmin();
        LambdaQueryWrapper<RuntimeIssue> query = new LambdaQueryWrapper<RuntimeIssue>()
                .orderByDesc(RuntimeIssue::getCreatedAt);
        if (status != null && !status.isBlank()) {
            query.eq(RuntimeIssue::getStatus, status.trim().toUpperCase());
        }
        return Result.success(runtimeIssueMapper.selectList(query));
    }

    @PutMapping("/runtime-issues/{id}/close")
    public Result<Void> closeRuntimeIssue(@PathVariable Long id) {
        requireAdmin();
        RuntimeIssue issue = runtimeIssueMapper.selectById(id);
        if (issue != null) {
            issue.setStatus("CLOSED");
            runtimeIssueMapper.updateById(issue);
        }
        return Result.success();
    }

    @GetMapping("/shared-plans")
    public Result<List<Map<String, Object>>> sharedPlans(@RequestParam(required = false) String status,
                                                        @RequestParam(required = false) String q,
                                                        @RequestParam(required = false) String sort,
                                                        @RequestParam(required = false) String order) {
        requireAdmin();
        return Result.success(sharedPlanService.adminList(status, q, sort, order));
    }

    @GetMapping("/shared-plans/{id}")
    public Result<Map<String, Object>> sharedPlanDetail(@PathVariable Long id) {
        requireAdmin();
        return Result.success(sharedPlanService.adminDetail(id));
    }

    @PutMapping("/shared-plans/{id}/review")
    public Result<Void> reviewSharedPlan(@PathVariable Long id,
                                         @RequestParam String action,
                                         @RequestParam(required = false) String note) {
        requireAdmin();
        sharedPlanService.review(SecurityUtils.getCurrentUserId(), id, action, note);
        return Result.success();
    }

    @PutMapping("/shared-plans/{id}")
    public Result<Map<String, Object>> updateSharedPlan(@PathVariable Long id,
                                                        @RequestBody Map<String, Object> body) {
        requireAdmin();
        return Result.success(sharedPlanService.adminUpdate(id, body));
    }

    @DeleteMapping("/shared-plans/{id}")
    public Result<Void> deleteSharedPlan(@PathVariable Long id) {
        requireAdmin();
        sharedPlanService.deleteByAdmin(id);
        return Result.success();
    }

    @GetMapping("/rag/status")
    public Result<Map<String, Object>> ragStatus() {
        requireAdmin();
        return Result.success(ragAdminService.status());
    }

    @GetMapping("/rag/jobs")
    public Result<List<Map<String, Object>>> ragJobs(@RequestParam(required = false) String status) {
        requireAdmin();
        return Result.success(ragAdminService.jobs(status));
    }

    @PostMapping("/rag/jobs/{id}/retry")
    public Result<Map<String, Object>> retryRagJob(@PathVariable Long id) {
        requireAdmin();
        return Result.success(ragAdminService.retry(id));
    }

    @PostMapping("/rag/sources/{id}/reindex")
    public Result<Map<String, Object>> reindexRagSource(@PathVariable Long id) {
        requireAdmin();
        return Result.success(ragAdminService.reindexSource(id));
    }

    @PostMapping("/rag/rebuild")
    public Result<Map<String, Object>> rebuildRagIndex() {
        requireAdmin();
        return Result.success(ragAdminService.rebuild());
    }

    /**
     * 触发一次全量投影对账。
     *
     * <p><b>只入队，不内联执行。</b>对账要解密全部用户的全部 Wiki 页，放在 HTTP 请求里会占着
     * 连接跑几分钟，且失败后没有重试语义 —— 走作业队列才拿得到租约、重试与 DEAD 告警。
     *
     * <p>回滚之后<b>必须</b>调一次：回滚期间 Wiki 钩子不存在，用户照常编辑，投影表静默变旧，
     * 没有任何报错（那时根本没有代码在看它）。缺了这一步，索引会安静地停在回滚开始的那一刻。
     */
    @PostMapping("/rag/reconcile-units")
    public Result<String> reconcileRagUnits() {
        requireAdmin();
        ragIndexJobService.enqueueReconcileUnits();
        return Result.success("已入队全量对账作业");
    }

    @PostMapping("/rag/generations/{id}/activate")
    public Result<Map<String, Object>> activateRagGeneration(@PathVariable Long id) {
        requireAdmin();
        return Result.success(ragAdminService.activate(id));
    }

    @PostMapping("/rag/generations/{id}/discard")
    public Result<Map<String, Object>> discardFailedRagGeneration(@PathVariable Long id) {
        requireAdmin();
        return Result.success(ragAdminService.discardFailedGeneration(id));
    }

    /**
     * 运行时开关。停机切换 runbook 第 1 步与第 10 步靠它翻转 producer-frozen / worker-mode——
     * Spring Boot 不热读 application.yml，改 yaml 必须重启才生效。
     */
    @GetMapping("/runtime-flags")
    public Result<List<Map<String, Object>>> runtimeFlags() {
        requireAdmin();
        return Result.success(runtimeFlagService.describeAll());
    }

    @PutMapping("/runtime-flags/{key}")
    public Result<List<Map<String, Object>>> updateRuntimeFlag(@PathVariable("key") String key,
                                                               @RequestBody Map<String, Object> body) {
        requireAdmin();
        Object value = body == null ? null : body.get("value");
        runtimeFlagService.set(key, value == null ? null : String.valueOf(value),
                String.valueOf(SecurityUtils.getCurrentUserId()));
        return Result.success(runtimeFlagService.describeAll());
    }

    @GetMapping("/events")
    public SseEmitter events() {
        requireAdmin();
        return eventService.subscribeAdmin();
    }

    private void requireAdmin() {
        adminGuard.requireAdmin(SecurityUtils.getCurrentUserId());
    }

    private static final char[] PWD_ALPHABET =
            "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789".toCharArray();

    private String randomPassword() {
        SecureRandom random = new SecureRandom();
        StringBuilder sb = new StringBuilder(10);
        for (int i = 0; i < 10; i++) {
            sb.append(PWD_ALPHABET[random.nextInt(PWD_ALPHABET.length)]);
        }
        return sb.toString();
    }

    private Map<String, Object> userRow(SysUser user) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", user.getId());
        row.put("username", user.getUsername());
        row.put("nickname", user.getNickname());
        row.put("role", user.getRole() == null ? "USER" : user.getRole());
        row.put("status", user.getStatus() == null ? 1 : user.getStatus());
        row.put("email", user.getEmail());
        row.put("avatar", user.getAvatar());
        row.put("achievementPoints", user.getAchievementPoints());
        row.put("totalStudyMinutes", user.getTotalStudyMinutes());
        row.put("consecutiveDays", user.getConsecutiveDays());
        row.put("feedbackCount", feedbackMapper.selectCount(new LambdaQueryWrapper<UserFeedback>()
                .eq(UserFeedback::getUserId, user.getId())));
        row.put("feedbackOpenCount", feedbackMapper.selectCount(new LambdaQueryWrapper<UserFeedback>()
                .eq(UserFeedback::getUserId, user.getId())
                .eq(UserFeedback::getStatus, "OPEN")));
        row.put("runtimeIssueCount", runtimeIssueMapper.selectCount(new LambdaQueryWrapper<RuntimeIssue>()
                .eq(RuntimeIssue::getUserId, user.getId())));
        row.put("runtimeIssueOpenCount", runtimeIssueMapper.selectCount(new LambdaQueryWrapper<RuntimeIssue>()
                .eq(RuntimeIssue::getUserId, user.getId())
                .eq(RuntimeIssue::getStatus, "OPEN")));
        row.put("createdAt", user.getCreatedAt());
        row.put("updatedAt", user.getUpdatedAt());
        return row;
    }

    private <T> void applyStatus(LambdaQueryWrapper<T> query,
                                 com.baomidou.mybatisplus.core.toolkit.support.SFunction<T, String> column,
                                 String status) {
        if (status != null && !status.isBlank()) {
            query.eq(column, status.trim().toUpperCase());
        }
    }
}
