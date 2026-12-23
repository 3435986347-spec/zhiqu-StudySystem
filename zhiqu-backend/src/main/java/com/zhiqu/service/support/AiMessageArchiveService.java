package com.zhiqu.service.support;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.common.BusinessClock;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.io.BufferedOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPOutputStream;

/**
 * {@code ai_message.steps_json} 冷数据归档服务：将超过保留期的冗长步骤追踪压缩落盘，
 * 在库内保留精简归档索引，防止 MEDIUMTEXT 无限膨胀拖垮 192MB Buffer Pool 与夜间备份。
 */
@Service
public class AiMessageArchiveService {

    private static final Logger log = LoggerFactory.getLogger(AiMessageArchiveService.class);
    static final int MIN_STEPS_CHARS_TO_ARCHIVE = 4096;

    private final JdbcTemplate jdbc;
    private final ObjectMapper objectMapper;
    private final BusinessClock clock;
    private final boolean enabled;
    private final int retentionDays;
    private final int batchSize;
    private final Path archiveRoot;

    public AiMessageArchiveService(JdbcTemplate jdbc,
                                   ObjectMapper objectMapper,
                                   BusinessClock clock,
                                   @Value("${app.ai.archive.enabled:false}") boolean enabled,
                                   @Value("${app.ai.archive.retention-days:90}") int retentionDays,
                                   @Value("${app.ai.archive.batch-size:200}") int batchSize,
                                   @Value("${app.upload-dir:uploads}") String uploadDir) {
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
        this.clock = clock;
        this.enabled = enabled;
        this.retentionDays = Math.max(7, retentionDays);
        this.batchSize = Math.max(10, Math.min(2000, batchSize));
        this.archiveRoot = Path.of(uploadDir).toAbsolutePath().normalize().resolve("archives").resolve("ai-steps");
    }

    @Scheduled(cron = "0 30 3 * * *")
    public void scheduledArchive() {
        if (!enabled) {
            return;
        }
        try {
            int archived = archiveOlderThan(clock.now().minusDays(retentionDays));
            if (archived > 0) {
                log.info("ai_message 冷步骤归档完成：archived={}", archived);
            }
        } catch (Exception e) {
            log.warn("ai_message 冷步骤归档失败：{}", e.toString());
        }
    }

    public int archiveOlderThan(LocalDateTime cutoff) throws IOException {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT id, conversation_id, steps_json FROM ai_message "
                        + "WHERE deleted = 0 AND created_at < ? AND steps_json IS NOT NULL "
                        + "AND CHAR_LENGTH(steps_json) >= ? AND steps_json NOT LIKE '{\"archived\":true%' "
                        + "ORDER BY id ASC LIMIT ?",
                cutoff, MIN_STEPS_CHARS_TO_ARCHIVE, batchSize);
        if (rows.isEmpty()) {
            return 0;
        }
        Files.createDirectories(archiveRoot);
        String fileName = "ai-steps-" + clock.today() + "-" + System.currentTimeMillis() + ".jsonl.gz";
        Path target = archiveRoot.resolve(fileName);
        Path tmp = archiveRoot.resolve("." + fileName + ".tmp");
        try (GZIPOutputStream gz = new GZIPOutputStream(new BufferedOutputStream(Files.newOutputStream(tmp)))) {
            for (Map<String, Object> row : rows) {
                byte[] line = (objectMapper.writeValueAsString(row) + "\n").getBytes(StandardCharsets.UTF_8);
                gz.write(line);
            }
        }
        Files.move(tmp, target);

        int updated = 0;
        for (Map<String, Object> row : rows) {
            Long id = ((Number) row.get("id")).longValue();
            String raw = String.valueOf(row.get("steps_json"));
            Map<String, Object> stub = new LinkedHashMap<>();
            stub.put("archived", true);
            stub.put("archiveFile", fileName);
            stub.put("originalChars", raw.length());
            stub.put("archivedAt", clock.now().toString());
            updated += jdbc.update("UPDATE ai_message SET steps_json = ? WHERE id = ?",
                    objectMapper.writeValueAsString(stub), id);
        }
        return updated;
    }
}
