package com.zhiqu.service.analytics;

import com.zhiqu.common.BusinessClock;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledIfSystemProperty;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.testcontainers.containers.MySQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.time.LocalDateTime;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

@Testcontainers
@DisabledIfSystemProperty(named = "zhiqu.skipDockerTests", matches = "true")
class ProductFunnelIntegrationTest {
    @Container
    static final MySQLContainer<?> MYSQL = new MySQLContainer<>("mysql:8.0.36");

    private JdbcTemplate jdbc;

    @BeforeEach
    void reset() {
        DriverManagerDataSource dataSource = new DriverManagerDataSource(
                MYSQL.getJdbcUrl(), MYSQL.getUsername(), MYSQL.getPassword());
        jdbc = new JdbcTemplate(dataSource);
        jdbc.execute("DROP TABLE IF EXISTS product_funnel_event");
        new ResourceDatabasePopulator(
                new ClassPathResource("db/migration/V55__auth_lifecycle_and_funnel.sql"),
                new ClassPathResource("db/migration/V59__trusted_funnel_milestones.sql"))
                .execute(dataSource);
    }

    private ProductFunnelService at(String time) {
        return new ProductFunnelService(jdbc, BusinessClock.fixedAt("Asia/Shanghai", time));
    }

    private void event(long user, String event, String time) {
        at(time).recordMilestone(event, user);
    }

    @Test
    void cohortUsesSameAccountAndRejectsUnobservedLateAndUntrustedEvents() {
        event(1, "register", "2026-12-21T09:00:00");
        event(2, "register", "2026-12-15T09:00:00"); // 老用户
        event(2, "first_ai_message", "2026-12-21T09:10:00");
        event(2, "draft_confirmed", "2026-12-21T09:11:00"); // 不能算成用户 1
        event(3, "register", "2026-12-21T10:00:00");
        event(3, "first_ai_message", "2026-12-21T10:00:00"); // 同秒，但注册记录在先
        event(3, "draft_confirmed", "2026-12-22T10:00:00"); // 恰好 24 h
        event(3, "draft_confirmed", "2026-12-23T10:00:00"); // 重复确认不覆盖首次
        event(4, "register", "2026-12-21T11:00:00");
        event(4, "draft_confirmed", "2026-12-22T11:00:01"); // 超过 24 h
        event(5, "draft_confirmed", "2026-12-21T11:59:59");
        event(5, "register", "2026-12-21T12:00:00"); // 顺序错误
        event(6, "register", "2026-12-24T12:00:00");
        event(6, "draft_confirmed", "2026-12-24T12:01:00"); // 尚未完整观察
        at("2026-12-21T09:05:00").record("draft_confirmed", "a".repeat(64), 1L, "web");
        at("2026-12-21T09:06:00").record("register", "b".repeat(64), null, "web");

        Map<String, Object> report = at("2026-12-25T10:00:00").report(5);
        assertEquals(4L, report.get("eligibleRegistrationCount"));
        assertEquals(1L, report.get("firstMessageWithin24hCount"));
        assertEquals(1L, report.get("draftConfirmedWithin24hCount"));
        assertEquals(25.0, report.get("registerToFirstMessageRate"));
        assertEquals(25.0, report.get("registerToDraftConfirmedRate24h"));
        assertEquals(1L, jdbc.queryForObject("SELECT COUNT(*) FROM product_funnel_event WHERE milestone_key=?", Long.class,
                "3:draft_confirmed"));
        assertEquals(LocalDateTime.parse("2026-12-22T10:00:00"), jdbc.queryForObject(
                "SELECT created_at FROM product_funnel_event WHERE milestone_key=?",
                (rs, row) -> rs.getTimestamp("created_at").toLocalDateTime(), "3:draft_confirmed"));
        assertTrue(((Map<?, ?>) report.get("uniqueActorsByStage")).containsKey("landing_cta"));
    }

    @Test
    void unrelatedOldUserDoesNotActivateNewRegistration() {
        event(1, "register", "2026-12-21T10:00:00");
        event(2, "register", "2026-12-10T10:00:00");
        event(2, "first_ai_message", "2026-12-21T10:05:00");
        event(2, "draft_confirmed", "2026-12-21T10:06:00");
        Map<String, Object> report = at("2026-12-25T10:00:00").report(5);
        assertEquals(1L, report.get("eligibleRegistrationCount"));
        assertEquals(0.0, report.get("registerToFirstMessageRate"));
        assertEquals(0.0, report.get("registerToDraftConfirmedRate24h"));
    }

    @Test
    void noFullObservationDoesNotClaimZeroActivation() {
        event(1, "register", "2026-12-25T08:00:00");
        Map<String, Object> report = at("2026-12-25T10:00:00").report(30);
        assertEquals(0L, report.get("eligibleRegistrationCount"));
        assertNull(report.get("registerToDraftConfirmedRate24h"));
    }
}
