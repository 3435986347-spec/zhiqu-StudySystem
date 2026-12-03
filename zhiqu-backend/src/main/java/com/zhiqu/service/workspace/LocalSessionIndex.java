package com.zhiqu.service.workspace;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 只读工作区里命令行和应用写在 {@code .zhiqu/setup.json} 的会话索引（第二百三十轮）。
 * 不读 jsonl 正文，也不跟出这个文件夹的符号链接。
 */
public final class LocalSessionIndex {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final int MAX_BYTES = 2_000_000;
    private static final int MAX_SESSIONS = 80;

    private LocalSessionIndex() {
    }

    public static List<Map<String, Object>> read(Path root) {
        if (root == null) return List.of();
        Path realRoot;
        try {
            realRoot = root.toRealPath();
        } catch (IOException e) {
            return List.of();
        }
        Path index = realRoot.resolve(".zhiqu").resolve("setup.json");
        if (!Files.isRegularFile(index)) return List.of();
        Path realIndex;
        try {
            realIndex = index.toRealPath();
        } catch (IOException e) {
            return List.of();
        }
        if (!realIndex.startsWith(realRoot)) return List.of();
        try {
            if (Files.size(realIndex) > MAX_BYTES) return List.of();
            JsonNode tree = JSON.readTree(realIndex.toFile());
            JsonNode sessions = tree == null ? null : tree.get("sessions");
            if (sessions == null || !sessions.isArray()) return List.of();
            List<Map<String, Object>> out = new ArrayList<>();
            for (JsonNode node : sessions) {
                if (out.size() >= MAX_SESSIONS) break;
                if (node == null || !node.isObject()) continue;
                String id = text(node.get("id"));
                if (id.isEmpty() || !id.matches("[A-Za-z0-9_-]{1,80}")) continue;
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("id", id);
                String title = text(node.get("title"));
                row.put("title", title.isEmpty() ? "未命名对话" : title.substring(0, Math.min(80, title.length())));
                row.put("updatedAt", text(node.get("updatedAt")));
                row.put("messages", node.path("messages").asInt(0));
                out.add(row);
            }
            out.sort(Comparator.comparing((Map<String, Object> row) -> String.valueOf(row.get("updatedAt"))).reversed());
            return out;
        } catch (IOException e) {
            return List.of();
        }
    }

    private static String text(JsonNode node) {
        return node == null || !node.isTextual() ? "" : node.asText().trim();
    }
}
