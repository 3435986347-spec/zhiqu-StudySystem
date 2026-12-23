package com.zhiqu.controller;

import com.zhiqu.common.Result;
import com.zhiqu.entity.StudyTask;
import com.zhiqu.security.SecurityUtils;
import com.zhiqu.service.StudyTaskService;
import com.zhiqu.service.integration.CalendarIcsService;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/calendar")
public class CalendarIntegrationController {

    private final CalendarIcsService calendarService;
    private final StudyTaskService studyTaskService;

    public CalendarIntegrationController(CalendarIcsService calendarService, StudyTaskService studyTaskService) {
        this.calendarService = calendarService;
        this.studyTaskService = studyTaskService;
    }

    @PostMapping("/feed-token")
    public Result<Map<String, Object>> rotateFeedToken() {
        String token = calendarService.rotateFeedToken(SecurityUtils.getCurrentUserId());
        return Result.success(Map.of(
                "token", token,
                "feedUrl", "/api/calendar/feed/" + token + ".ics"
        ));
    }

    @GetMapping("/export.ics")
    public ResponseEntity<byte[]> exportMyCalendar() {
        Long userId = SecurityUtils.getCurrentUserId();
        List<StudyTask> tasks = studyTaskService.list(userId, null, null, null, null, null);
        String ics = calendarService.renderTasksIcs(tasks, "知趣·象限任务日程");
        return icsResponse(ics, "zhiqu-calendar.ics");
    }

    @GetMapping("/feed/{token}.ics")
    public ResponseEntity<byte[]> subscribeFeed(@PathVariable String token) {
        Long userId = calendarService.resolveUserByFeedToken(token);
        if (userId == null) {
            return ResponseEntity.status(404).build();
        }
        List<StudyTask> tasks = studyTaskService.list(userId, null, null, null, null, null);
        String ics = calendarService.renderTasksIcs(tasks, "知趣·象限订阅日程");
        return icsResponse(ics, "zhiqu-feed.ics");
    }

    @PostMapping("/import-preview")
    public Result<Map<String, Object>> importPreview(@RequestBody Map<String, Object> body) {
        String content = body.get("ics") == null ? "" : String.valueOf(body.get("ics"));
        List<Map<String, Object>> drafts = calendarService.parseIcsToTaskDrafts(content);
        return Result.success(Map.of("count", drafts.size(), "drafts", drafts));
    }

    private static ResponseEntity<byte[]> icsResponse(String ics, String filename) {
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "inline; filename=\"" + filename + "\"")
                .contentType(MediaType.parseMediaType("text/calendar; charset=utf-8"))
                .body(ics.getBytes(StandardCharsets.UTF_8));
    }
}
