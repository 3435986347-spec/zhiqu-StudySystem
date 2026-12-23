package com.zhiqu.service.integration;

import com.zhiqu.common.BusinessClock;
import com.zhiqu.common.BusinessException;
import com.zhiqu.entity.StudyTask;
import com.zhiqu.service.auth.AuthLifecycleService;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

import java.security.SecureRandom;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * RFC 5545 日历集成服务：支持将四象限任务导出/生成可订阅的 .ics 日历流（兼容 Apple/Google/Outlook/飞书日历），
 * 以及将外部 .ics 日历文件解析为待确认的任务草稿。
 */
@Service
public class CalendarIcsService {

    private static final DateTimeFormatter ICS_DT = DateTimeFormatter.ofPattern("yyyyMMdd'T'HHmmss");
    private static final DateTimeFormatter ICS_DATE = DateTimeFormatter.ofPattern("yyyyMMdd");
    private static final SecureRandom RANDOM = new SecureRandom();

    private final JdbcTemplate jdbc;
    private final BusinessClock clock;

    public CalendarIcsService(JdbcTemplate jdbc, BusinessClock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    public String rotateFeedToken(Long userId) {
        byte[] raw = new byte[24];
        RANDOM.nextBytes(raw);
        String token = "zqcal_" + Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        String hash = AuthLifecycleService.sha256Hex(token);
        LocalDateTime now = clock.now();
        int updated = jdbc.update(
                "UPDATE calendar_feed_token SET token_hash = ?, enabled = 1, updated_at = ? WHERE user_id = ?",
                hash, now, userId);
        if (updated == 0) {
            jdbc.update(
                    "INSERT INTO calendar_feed_token(user_id, token_hash, enabled, created_at, updated_at) VALUES (?, ?, 1, ?, ?)",
                    userId, hash, now, now);
        }
        return token;
    }

    public Long resolveUserByFeedToken(String token) {
        if (token == null || token.isBlank()) {
            return null;
        }
        List<Long> ids = jdbc.queryForList(
                "SELECT user_id FROM calendar_feed_token WHERE token_hash = ? AND enabled = 1 LIMIT 1",
                Long.class, AuthLifecycleService.sha256Hex(token.trim()));
        return ids.isEmpty() ? null : ids.get(0);
    }

    public String renderTasksIcs(List<StudyTask> tasks, String calendarName) {
        StringBuilder sb = new StringBuilder();
        sb.append("BEGIN:VCALENDAR\r\n");
        sb.append("VERSION:2.0\r\n");
        sb.append("PRODID:-//Zhiqu Quadrant//Office Assistant//ZH\r\n");
        sb.append("CALSCALE:GREGORIAN\r\n");
        sb.append("X-WR-CALNAME:").append(escapeIcs(calendarName == null ? "知趣·象限日程" : calendarName)).append("\r\n");
        sb.append("X-WR-TIMEZONE:").append(clock.zone().getId()).append("\r\n");
        String stamp = clock.now().format(ICS_DT);
        if (tasks != null) {
            for (StudyTask t : tasks) {
                if (t == null) {
                    continue;
                }
                LocalDateTime start = t.getStartTime() != null ? t.getStartTime() : t.getDeadline();
                if (start == null) {
                    continue;
                }
                LocalDateTime end = t.getDeadline() != null && t.getDeadline().isAfter(start)
                        ? t.getDeadline() : start.plusHours(1);
                sb.append("BEGIN:VEVENT\r\n");
                sb.append("UID:zhiqu-task-").append(t.getId() == null ? Math.abs(start.hashCode()) : t.getId())
                        .append("@zhiqustudy.com\r\n");
                sb.append("DTSTAMP:").append(stamp).append("\r\n");
                sb.append("DTSTART;TZID=").append(clock.zone().getId()).append(":").append(start.format(ICS_DT)).append("\r\n");
                sb.append("DTEND;TZID=").append(clock.zone().getId()).append(":").append(end.format(ICS_DT)).append("\r\n");
                sb.append("SUMMARY:").append(escapeIcs(t.getTitle() == null ? "未命名任务" : t.getTitle())).append("\r\n");
                if (t.getDescription() != null && !t.getDescription().isBlank()) {
                    sb.append("DESCRIPTION:").append(escapeIcs(t.getDescription())).append("\r\n");
                }
                if (t.getQuadrant() != null) {
                    sb.append("CATEGORIES:Q").append(t.getQuadrant()).append("\r\n");
                }
                sb.append("END:VEVENT\r\n");
            }
        }
        sb.append("END:VCALENDAR\r\n");
        return sb.toString();
    }

    /** 解析外部 .ics 文本为待确认的任务草稿列表（不直接改库，保持草稿确认纪律）。 */
    public List<Map<String, Object>> parseIcsToTaskDrafts(String ics) {
        if (ics == null || ics.isBlank()) {
            throw new BusinessException("日历文件内容不能为空");
        }
        String unfolded = ics.replace("\r\n", "\n").replace("\r", "\n").replaceAll("\n[ \t]", "");
        List<Map<String, Object>> drafts = new ArrayList<>();
        boolean inEvent = false;
        String summary = null;
        String description = null;
        LocalDateTime start = null;
        LocalDateTime end = null;
        for (String line : unfolded.split("\n")) {
            String trimmed = line.trim();
            if ("BEGIN:VEVENT".equalsIgnoreCase(trimmed)) {
                inEvent = true;
                summary = null;
                description = null;
                start = null;
                end = null;
                continue;
            }
            if ("END:VEVENT".equalsIgnoreCase(trimmed)) {
                if (inEvent && summary != null && !summary.isBlank()) {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("title", unescapeIcs(summary));
                    item.put("description", description == null ? "" : unescapeIcs(description));
                    item.put("startTime", start == null ? null : start.toString());
                    item.put("dueDate", end == null ? (start == null ? null : start.plusHours(1).toString()) : end.toString());
                    item.put("quadrant", 2);
                    item.put("draftOnly", true);
                    drafts.add(item);
                    if (drafts.size() >= 200) {
                        break;
                    }
                }
                inEvent = false;
                continue;
            }
            if (!inEvent) {
                continue;
            }
            int colon = trimmed.indexOf(':');
            if (colon <= 0) {
                continue;
            }
            String prop = trimmed.substring(0, colon).toUpperCase(java.util.Locale.ROOT);
            String val = trimmed.substring(colon + 1);
            if (prop.equals("SUMMARY") || prop.startsWith("SUMMARY;")) {
                summary = val;
            } else if (prop.equals("DESCRIPTION") || prop.startsWith("DESCRIPTION;")) {
                description = val;
            } else if (prop.equals("DTSTART") || prop.startsWith("DTSTART;")) {
                start = parseIcsDateTime(val);
            } else if (prop.equals("DTEND") || prop.startsWith("DTEND;")) {
                end = parseIcsDateTime(val);
            }
        }
        return drafts;
    }

    private static LocalDateTime parseIcsDateTime(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String clean = raw.trim().replace("Z", "");
        try {
            if (clean.length() >= 15 && clean.charAt(8) == 'T') {
                return LocalDateTime.parse(clean.substring(0, 15), ICS_DT);
            }
            if (clean.length() >= 8) {
                return LocalDate.parse(clean.substring(0, 8), ICS_DATE).atTime(9, 0);
            }
        } catch (Exception ignored) {
            return null;
        }
        return null;
    }

    static String escapeIcs(String text) {
        return text.replace("\\", "\\\\")
                .replace("\r\n", "\\n")
                .replace("\n", "\\n")
                .replace(",", "\\,")
                .replace(";", "\\;");
    }

    static String unescapeIcs(String text) {
        return text.replace("\\n", "\n")
                .replace("\\,", ",")
                .replace("\\;", ";")
                .replace("\\\\", "\\");
    }
}
