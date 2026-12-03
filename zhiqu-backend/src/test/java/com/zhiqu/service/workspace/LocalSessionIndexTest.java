package com.zhiqu.service.workspace;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class LocalSessionIndexTest {
    @TempDir
    Path root;

    @Test
    @DisplayName("只读这个文件夹的会话索引：标题、新的在前；坏 id 丢掉；没有索引就是空的")
    void 读索引() throws Exception {
        assertTrue(LocalSessionIndex.read(root).isEmpty());
        Path dir = root.resolve(".zhiqu");
        Files.createDirectories(dir);
        Files.writeString(dir.resolve("setup.json"), """
                {"version":1,"sessions":[
                  {"id":"20261203-120000-ab","title":"命令行里的一段","updatedAt":"2026-12-03T01:00:00Z","messages":4},
                  {"id":"../escape","title":"不该出现","updatedAt":"2026-12-03T03:00:00Z"},
                  {"id":"app-12","title":"应用里的对话","updatedAt":"2026-12-03T02:00:00Z","messages":2}
                ]}
                """);
        List<Map<String, Object>> rows = LocalSessionIndex.read(root);
        assertEquals(List.of("app-12", "20261203-120000-ab"), rows.stream().map(r -> r.get("id")).toList());
        assertEquals("应用里的对话", rows.get(0).get("title"));
        assertEquals(4, rows.get(1).get("messages"));
    }
}
