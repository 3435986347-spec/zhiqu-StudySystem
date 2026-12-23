package com.zhiqu.controller;

import com.zhiqu.common.Result;
import com.zhiqu.security.SecurityUtils;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 跨设备只读项目审阅视图：弥补 V52 设备隔离后手机/其他网页端无法跟踪桌面项目进度与待审批草稿的断层，
 * 只读返回进度与草稿，不开放远端磁盘执行权限。
 */
@RestController
@RequestMapping("/api/ai/remote-review")
public class RemoteReviewController {

    private final JdbcTemplate jdbc;

    public RemoteReviewController(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @GetMapping("/notebooks")
    public Result<List<Map<String, Object>>> listCrossDeviceNotebooks() {
        Long userId = SecurityUtils.getCurrentUserId();
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, title, folder_path AS folderPath, device_id AS deviceId, updated_at AS updatedAt "
                        + "FROM ai_notebook WHERE user_id = ? AND deleted = 0 AND folder_path IS NOT NULL "
                        + "ORDER BY updated_at DESC LIMIT 50",
                userId);
        return Result.success(rows);
    }

    @GetMapping("/notebooks/{notebookId}")
    public Result<Map<String, Object>> inspectNotebookReadOnly(@PathVariable Long notebookId) {
        if (notebookId == null || notebookId <= 0) {
            throw new com.zhiqu.common.BusinessException("未找到该项目对话或无权访问");
        }
        Long userId = SecurityUtils.getCurrentUserId();
        List<Map<String, Object>> nb = jdbc.queryForList(
                "SELECT id, title, folder_path AS folderPath, device_id AS deviceId, updated_at AS updatedAt "
                        + "FROM ai_notebook WHERE id = ? AND user_id = ? AND deleted = 0 LIMIT 1",
                notebookId, userId);
        if (nb.isEmpty()) {
            throw new com.zhiqu.common.BusinessException("未找到该项目对话或无权访问");
        }
        List<Map<String, Object>> pendingDrafts = jdbc.queryForList(
                "SELECT a.id, a.artifact_type AS artifactType, a.title, a.status, a.created_at AS createdAt "
                        + "FROM ai_agent_artifact a INNER JOIN ai_agent_run r ON a.run_id = r.id "
                        + "WHERE r.user_id = ? AND r.notebook_id = ? AND a.status = 'DRAFT' "
                        + "ORDER BY a.created_at DESC LIMIT 30",
                userId, notebookId);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("notebook", nb.get(0));
        out.put("readOnly", true);
        out.put("pendingDrafts", pendingDrafts);
        return Result.success(out);
    }
}
