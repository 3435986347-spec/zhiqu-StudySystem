package com.zhiqu.service.ai;

import com.zhiqu.common.BusinessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 跨设备只读项目审阅仓储层：收口原散落在 Controller 中的裸 SQL，确保 Web 层不直接依赖 JdbcTemplate。
 */
@Repository
public class RemoteReviewRepository {

    private final JdbcTemplate jdbc;

    public RemoteReviewRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public List<Map<String, Object>> listFolderNotebooks(Long userId) {
        return jdbc.queryForList(
                "SELECT id, title, folder_path AS folderPath, device_id AS deviceId, updated_at AS updatedAt "
                        + "FROM ai_notebook WHERE user_id = ? AND deleted = 0 AND folder_path IS NOT NULL "
                        + "ORDER BY updated_at DESC LIMIT 50",
                userId);
    }

    public Map<String, Object> findNotebookWithPendingDrafts(Long userId, Long notebookId) {
        if (notebookId == null || notebookId <= 0) {
            throw new BusinessException("未找到该项目对话或无权访问");
        }
        List<Map<String, Object>> nb = jdbc.queryForList(
                "SELECT id, title, folder_path AS folderPath, device_id AS deviceId, updated_at AS updatedAt "
                        + "FROM ai_notebook WHERE id = ? AND user_id = ? AND deleted = 0 LIMIT 1",
                notebookId, userId);
        if (nb.isEmpty()) {
            throw new BusinessException("未找到该项目对话或无权访问");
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
        return out;
    }
}
