package com.zhiqu.service.support;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.common.BusinessClock;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcTemplate;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class AiMessageArchiveServiceTest {

    @Test
    @DisplayName("超期大 steps_json 被 gzip 压缩归档落盘，库内更新为精简归档索引")
    void archivesOversizedOldStepsToGzipAndShrinksDbColumn(@TempDir Path dir) throws Exception {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        String bigSteps = "[" + "{\"kind\":\"tool\",\"text\":\"" + "x".repeat(5000) + "\"}" + "]";
        when(jdbc.queryForList(anyString(), any(LocalDateTime.class), anyInt(), anyInt()))
                .thenReturn(List.of(Map.of("id", 101L, "conversation_id", 7L, "steps_json", bigSteps)));
        when(jdbc.update(eq("UPDATE ai_message SET steps_json = ? WHERE id = ?"), anyString(), eq(101L)))
                .thenReturn(1);

        BusinessClock clock = new BusinessClock("Asia/Shanghai");
        AiMessageArchiveService service = new AiMessageArchiveService(
                jdbc, new ObjectMapper(), clock, true, 90, 200, dir.toString());

        int count = service.archiveOlderThan(clock.now().minusDays(90));
        assertEquals(1, count);

        ArgumentCaptor<String> stubCap = ArgumentCaptor.forClass(String.class);
        verify(jdbc).update(eq("UPDATE ai_message SET steps_json = ? WHERE id = ?"), stubCap.capture(), eq(101L));
        String stub = stubCap.getValue();
        assertTrue(stub.contains("\"archived\":true") && stub.length() < 300, "库内应只留紧凑归档索引：" + stub);

        Path archiveDir = dir.resolve("archives").resolve("ai-steps");
        List<Path> files = Files.list(archiveDir).toList();
        assertEquals(1, files.size());
        try (GZIPInputStream gz = new GZIPInputStream(Files.newInputStream(files.get(0)))) {
            String restored = new String(gz.readAllBytes());
            assertTrue(restored.contains("101") && restored.contains("x".repeat(100)));
        }
    }
}
