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

    /**
     * 读这一段会话里给人看的原文（第二百三十二轮）。只要 user / assistant 的文字，
     * 工具输出、系统塞进来的话、压缩标记都不进页面。链接指到文件夹外面的也不读。
     */
    public static List<Map<String, Object>> readTranscript(Path root, String id) {
        if (root == null || id == null || !id.matches("[A-Za-z0-9_-]{1,80}")) {
            return List.of();
        }
        Path realRoot;
        try {
            realRoot = root.toRealPath();
        } catch (IOException e) {
            return List.of();
        }
        Path file = realRoot.resolve(".zhiqu").resolve("sessions").resolve(id + ".jsonl");
        if (!Files.isRegularFile(file)) {
            return List.of();
        }
        Path realFile;
        try {
            realFile = file.toRealPath();
        } catch (IOException e) {
            return List.of();
        }
        if (!realFile.startsWith(realRoot)) {
            return List.of();
        }
        try {
            if (Files.size(realFile) > MAX_BYTES) {
                return List.of();
            }
            List<Map<String, Object>> out = new ArrayList<>();
            for (String line : Files.readAllLines(realFile)) {
                if (out.size() >= 120) {
                    break;
                }
                if (line == null || line.isBlank()) {
                    continue;
                }
                JsonNode tree;
                try {
                    tree = JSON.readTree(line);
                } catch (IOException e) {
                    continue;
                }
                if (tree == null || !"message".equals(text(tree.get("type")))) {
                    continue;
                }
                if ("system".equals(text(tree.get("origin")))) {
                    continue;
                }
                JsonNode message = tree.get("message");
                if (message == null || !message.isObject()) {
                    continue;
                }
                String role = text(message.get("role"));
                if (!"user".equals(role) && !"assistant".equals(role)) {
                    continue;
                }
                String content = messageText(message.get("content"));
                if (content.isEmpty()) {
                    continue;
                }
                if (content.length() > 4000) {
                    content = content.substring(0, 4000);
                }
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("role", role);
                row.put("content", content);
                out.add(row);
            }
            return out;
        } catch (IOException e) {
            return List.of();
        }
    }

    private static String messageText(JsonNode content) {
        if (content == null || content.isNull()) {
            return "";
        }
        if (content.isTextual()) {
            return content.asText().trim();
        }
        if (!content.isArray()) {
            return "";
        }
        StringBuilder text = new StringBuilder();
        for (JsonNode part : content) {
            if (part == null) {
                continue;
            }
            if (part.isTextual()) {
                text.append(part.asText());
            } else if (part.isObject() && part.path("text").isTextual()) {
                text.append(part.path("text").asText());
            }
        }
        return text.toString().trim();
    }

    private static String text(JsonNode node) {
        return node == null || !node.isTextual() ? "" : node.asText().trim();
    }
}
