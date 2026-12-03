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
        List<Map<String, Object>> out = new ArrayList<>();
        Path index = realRoot.resolve(".zhiqu").resolve("setup.json");
        try {
            if (Files.isRegularFile(index)) {
                Path realIndex = index.toRealPath();
                if (realIndex.startsWith(realRoot) && Files.size(realIndex) <= MAX_BYTES) {
                    JsonNode tree = JSON.readTree(realIndex.toFile());
                    JsonNode sessions = tree == null ? null : tree.get("sessions");
                    if (sessions != null && sessions.isArray()) {
                        for (JsonNode node : sessions) {
                            if (out.size() >= MAX_SESSIONS) break;
                            if (node == null || !node.isObject()) continue;
                            String id = text(node.get("id"));
                            if (id.isEmpty() || !id.matches("[A-Za-z0-9_-]{1,80}")) continue;
                            String title = text(node.get("title"));
                            int messages = node.path("messages").asInt(0);
                            String shown = title.isEmpty() ? "未命名对话" : title.substring(0, Math.min(80, title.length()));
                            if (!listed(shown, messages)) continue;
                            Map<String, Object> row = new LinkedHashMap<>();
                            row.put("id", id);
                            row.put("title", shown);
                            row.put("updatedAt", text(node.get("updatedAt")));
                            row.put("messages", messages);
                            out.add(row);
                        }
                    }
                }
            }
        } catch (IOException ignored) {
            // 索引坏了就只靠下面的记录文件
        }
        addOrphans(realRoot, out);
        out.sort(Comparator.comparing((Map<String, Object> row) -> String.valueOf(row.get("updatedAt"))).reversed());
        return out;
    }

    /** 索引里没有、但 sessions 里还有 jsonl 的对话。命令行就是这样把记录找回来的。 */
    private static void addOrphans(Path realRoot, List<Map<String, Object>> out) {
        java.util.Set<String> known = new java.util.HashSet<>();
        for (Map<String, Object> row : out) known.add(String.valueOf(row.get("id")));
        Path sessions = realRoot.resolve(".zhiqu").resolve("sessions");
        if (!Files.isDirectory(sessions)) return;
        Path realSessions;
        try {
            realSessions = sessions.toRealPath();
        } catch (IOException e) {
            return;
        }
        if (!realSessions.startsWith(realRoot)) return;
        try (var stream = Files.newDirectoryStream(realSessions, "*.jsonl")) {
            for (Path file : stream) {
                if (out.size() >= MAX_SESSIONS) break;
                String name = file.getFileName().toString();
                if (!name.endsWith(".jsonl")) continue;
                String id = name.substring(0, name.length() - ".jsonl".length());
                if (known.contains(id) || !id.matches("[A-Za-z0-9_-]{1,80}")) continue;
                Path realFile;
                try {
                    realFile = file.toRealPath();
                } catch (IOException e) {
                    continue;
                }
                if (!realFile.startsWith(realRoot)) continue;
                String title = firstUserTitle(realFile);
                if (!listed(title, 0)) continue;
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("id", id);
                row.put("title", title);
                row.put("updatedAt", Files.getLastModifiedTime(realFile).toInstant().toString());
                row.put("messages", 0);
                out.add(row);
                known.add(id);
            }
        } catch (IOException ignored) {
            // 列不出来就保持索引里已有的
        }
    }

    private static String firstUserTitle(Path file) {
        try (var reader = Files.newBufferedReader(file)) {
            String line;
            int budget = 64 * 1024;
            while ((line = reader.readLine()) != null && budget > 0) {
                budget -= line.length();
                if (line.isBlank()) continue;
                JsonNode tree;
                try {
                    tree = JSON.readTree(line);
                } catch (IOException e) {
                    continue;
                }
                if (tree == null || !"message".equals(text(tree.get("type")))) continue;
                if ("system".equals(text(tree.get("origin")))) continue;
                JsonNode message = tree.get("message");
                if (message == null || !"user".equals(text(message.get("role")))) continue;
                String content = messageText(message.get("content"));
                if (!content.isEmpty()) {
                    return content.substring(0, Math.min(40, content.length()));
                }
            }
        } catch (IOException ignored) {
            // 读不到标题就用占位
        }
        return "未命名对话";
    }

    /** 没人说过话、标题也还是占位的，不进左侧列表。有名字、或已经有消息的留下。 */
    private static boolean listed(String title, int messages) {
        if (messages > 0) return true;
        if (title == null) return false;
        String trimmed = title.trim();
        return !trimmed.isEmpty() && !"未命名对话".equals(trimmed) && !"未命名聊天".equals(trimmed);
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
