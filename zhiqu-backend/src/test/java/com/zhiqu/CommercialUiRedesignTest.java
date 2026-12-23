package com.zhiqu;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 商业视角 10 项 UI 优化与重绘守卫：核对落地页定价与交互、登录/找回密码、套餐与额度可视化、
 * 模型预设向导、Wiki 顶栏收敛与一键分享、AI 跨端审阅、看板日历订阅、统计周报分享、
 * 任务四象限拖拽矩阵、桌面三端对比以及移动端底部导航栏均已真实接线。
 */
class CommercialUiRedesignTest {

    private static final Path STATIC = Path.of("src/main/resources/static");

    private static String read(String rel) throws Exception {
        return Files.readString(STATIC.resolve(rel), StandardCharsets.UTF_8);
    }

    @Test
    @DisplayName("UI #1 / #2 / #9：落地页定价+可交互场景+截图放大、登录找回密码与 OAuth、桌面三端对比与模板精选")
    void acquisitionAndOnboardingSurfacesWired() throws Exception {
        String home = read("index.html");
        assertTrue(home.contains("id=\"zq-pricing\"") && home.contains("专业办公版"), "落地页缺少定价区");
        assertTrue(home.contains("id=\"zq-pick-roles\"") && home.contains("id=\"zq-pick-try-btn\""), "角色×事情交互体验未接线");
        assertTrue(home.contains("zq-trust-strip") && home.contains("zq-shot-zoom"), "缺少安全信任条或首屏截图放大预览");

        String apiJs = read("assets/zhiqu-api.js");
        assertTrue(apiJs.contains("/auth/oauth/providers") && apiJs.contains("/auth/password-reset/request"), "登录弹窗缺少 OAuth 或找回密码接线");
        assertTrue(apiJs.contains("zq-dl-matrix") && apiJs.contains("桌面原生版"), "桌面下载弹窗缺少三端能力对比矩阵");

        String plans = read("shared-plans.html");
        assertTrue(plans.contains("id=\"zq-plan-featured\""), "参考计划页缺少办公精选场景快捷条");
    }

    @Test
    @DisplayName("UI #3 / #4：侧栏套餐入口、AI 额度预警条、设置「套餐与用量」分栏与 4 家模型快捷预设")
    void monetizationAndSettingsSurfacesWired() throws Exception {
        String uiJs = read("assets/zhiqu-ui.js");
        assertTrue(uiJs.contains("#settings/billing") && uiJs.contains("套餐与用量"), "头像菜单缺少套餐与用量入口");
        String aiHtml = read("ai-assistant.html");
        assertTrue(aiHtml.contains("id=\"zq-quota-banner\"") && aiHtml.contains("id=\"zq-remote-review-btn\""), "AI 助手缺少额度预警条或跨端审阅入口");

        String settingsJs = read("assets/settings.js");
        assertTrue(settingsJs.contains("['billing', '套餐与用量']") && settingsJs.contains("/billing/summary"), "设置中心缺少套餐与用量分栏");
        assertTrue(settingsJs.contains("data-preset=\"deepseek\"") && settingsJs.contains("data-preset=\"anthropic\""), "模型配置缺少快捷预设向导");
    }

    @Test
    @DisplayName("UI #5 / #6 / #7 / #8 / #10：Wiki 一键分享与更多收纳、看板日历订阅、统计周报分享、四象限拖拽与移动端底栏")
    void retentionAndPlgSurfacesWired() throws Exception {
        String wikiHtml = read("knowledge-wiki.html");
        assertTrue(wikiHtml.contains("id=\"zq-wiki-share\"") && wikiHtml.contains("class=\"zq-more-menu\""), "Wiki 顶栏未收敛或缺少分享入口");
        assertTrue(read("assets/pages/knowledge-wiki.js").contains("api.post('/shares'"), "Wiki 分享未接入 /api/shares");

        assertTrue(read("dashboard.html").contains("id=\"zq-cal-sync\""), "看板缺少 .ics 日历订阅按钮");
        assertTrue(read("statistics.html").contains("id=\"zq-stat-share\""), "统计页缺少周复盘分享按钮");

        String tasksHtml = read("tasks.html");
        assertTrue(tasksHtml.contains("data-task-view=\"matrix\"") && tasksHtml.contains("id=\"zq-task-matrix\"") && tasksHtml.contains("id=\"zq-task-ics\""),
                "任务页缺少四象限矩阵视图或 .ics 导入入口");
        assertTrue(read("assets/pages/tasks.js").contains("data-drop-quad"), "任务四象限矩阵缺少拖拽投放逻辑");

        assertTrue(read("assets/zhiqu-ui.js").contains("zq-mobile-bar"), "移动端缺少底部 4 Tab 导航栏");
    }
}
