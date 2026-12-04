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
    private static final int TAIL_BYTES = 32 * 1024 * 1024;
    private static final int TAIL_MESSAGES = 400;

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
     * 读这一段会话里给人看的原文；助手的已有步骤、思考和调用元数据一并保留。
     * 工具结果只按调用编号附着助手，系统塞进来的话、压缩标记不进页面；不跟文件夹外的链接。
     */
    public static List<Map<String, Object>> readTranscript(Path root, String id) {
        return readTranscriptTail(root, id).messages();
    }

    /** 读到的那一段，和前面是不是还有更早的（页面在顶上说一句）。 */
    public record Transcript(List<Map<String, Object>> messages, boolean earlier) {
        static final Transcript EMPTY = new Transcript(List.of(), false);
    }

    /**
     * 第二百三十九轮：原来超过 2MB 的记录整个读成空、超过 120 条只留最前面的 120 条 ——
     * 用了一阵的对话一点开要么空白、要么停在开头，最新的看不到。现在从文件尾部读（最多最后 32MB），
     * 留最新的 400 条。macOS、Windows 外壳的 LocalSessions 是同一条界。
     */
    public static Transcript readTranscriptTail(Path root, String id) {
        if (root == null || id == null || !id.matches("[A-Za-z0-9_-]{1,80}")) {
            return Transcript.EMPTY;
        }
        Path realRoot;
        try {
            realRoot = root.toRealPath();
        } catch (IOException e) {
            return Transcript.EMPTY;
        }
        Path file = realRoot.resolve(".zhiqu").resolve("sessions").resolve(id + ".jsonl");
        if (!Files.isRegularFile(file)) {
            return Transcript.EMPTY;
        }
        Path realFile;
        try {
            realFile = file.toRealPath();
        } catch (IOException e) {
            return Transcript.EMPTY;
        }
        if (!realFile.startsWith(realRoot)) {
            return Transcript.EMPTY;
        }
        try (java.nio.channels.FileChannel channel = java.nio.channels.FileChannel.open(realFile, java.nio.file.StandardOpenOption.READ)) {
            long size = channel.size();
            long start = Math.max(0L, size - TAIL_BYTES);
            java.nio.ByteBuffer buf = java.nio.ByteBuffer.allocate((int) (size - start));
            channel.position(start);
            while (buf.hasRemaining() && channel.read(buf) >= 0) {
                // 读满为止
            }
            String text = new String(buf.array(), 0, buf.position(), java.nio.charset.StandardCharsets.UTF_8);
            boolean earlier = start > 0;
            if (earlier) {
                // 从中间切进来的第一行是半行（也可能切在一个汉字中间），丢掉
                int nl = text.indexOf('\n');
                text = nl < 0 ? "" : text.substring(nl + 1);
            }
            java.util.ArrayDeque<Map<String, Object>> ring = new java.util.ArrayDeque<>();
            int turnMessages = 0;
            for (String line : text.split("\n")) {
                Map<String, Object> row = transcriptRow(line);
                if (row == null) {
                    continue;
                }
                if ("user".equals(row.get("role"))) {
                    // 纯图片/空文字也是新的一轮，只是不占可显示消息的名额。
                    turnMessages = 0;
                    if ("".equals(row.get("content"))) continue;
                }
                if ("tool".equals(row.get("role"))) {
                    attachToolResult(ring, row, turnMessages);
                    continue;
                }
                if (ring.size() >= TAIL_MESSAGES) {
                    ring.pollFirst();
                    earlier = true;
                }
                ring.addLast(row);
                if ("assistant".equals(row.get("role"))) turnMessages = Math.min(TAIL_MESSAGES, turnMessages + 1);
            }
            return new Transcript(new ArrayList<>(ring), earlier);
        } catch (IOException e) {
            return Transcript.EMPTY;
        }
    }

    private static Map<String, Object> transcriptRow(String line) {
        if (line == null || line.isBlank()) {
            return null;
        }
        JsonNode tree;
        try {
            tree = JSON.readTree(line);
        } catch (IOException e) {
            return null;
        }
        if (tree == null || !"message".equals(text(tree.get("type")))) {
            return null;
        }
        if ("system".equals(text(tree.get("origin")))) {
            return null;
        }
        JsonNode message = tree.get("message");
        if (message == null || !message.isObject()) {
            return null;
        }
        String role = text(message.get("role"));
        if (!"user".equals(role) && !"assistant".equals(role) && !"tool".equals(role)) {
            return null;
        }
        String content = messageText(message.get("content"));
        if ("tool".equals(role)) {
            String callId = text(message.get("tool_call_id"));
            return callId.isEmpty() || callId.length() > 120 ? null : Map.of("role", "tool", "id", callId, "content", limit(content, 8000));
        }
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("role", role);
        row.put("content", limit(content, 4000));
        if ("assistant".equals(role)) {
            String reasoning = messageText(message.get("reasoning_content"));
            if (reasoning.isEmpty()) reasoning = messageText(message.get("reasoning"));
            if (!reasoning.isEmpty()) row.put("reasoning", limit(reasoning, 16000));
            List<Map<String, Object>> calls = new ArrayList<>();
            JsonNode toolCalls = message.path("tool_calls");
            if (toolCalls.isArray()) for (JsonNode call : toolCalls) {
                if (calls.size() >= 200) break;
                String callId = text(call.get("id"));
                JsonNode fn = call.path("function");
                String name = text(fn.get("name"));
                if (callId.isEmpty() || callId.length() > 120 || name.isEmpty()) continue;
                JsonNode arguments = fn.get("arguments");
                calls.add(Map.of("id", callId, "name", limit(name, 120),
                        "arguments", limit(arguments != null && arguments.isTextual() ? arguments.asText() : "", 16000)));
            }
            if (!calls.isEmpty()) row.put("toolCalls", calls);
            JsonNode trace = message.get("steps");
            if (trace != null && (trace.isObject() || trace.isArray())) row.put("steps", JSON.convertValue(trace, Object.class));
        }
        return content.isEmpty() && row.size() == 2 && !"user".equals(role) ? null : row;
    }

    @SuppressWarnings("unchecked")
    private static void attachToolResult(java.util.ArrayDeque<Map<String, Object>> rows, Map<String, Object> result, int matchingMessages) {
        var iterator = rows.descendingIterator();
        while (iterator.hasNext() && matchingMessages-- > 0) {
            var row = iterator.next();
            if ("user".equals(row.get("role"))) return;
            var calls = (List<Map<String, Object>>) row.get("toolCalls");
            if (calls == null || calls.stream().noneMatch(call -> call.get("id").equals(result.get("id")))) continue;
            var results = (List<Map<String, Object>>) row.computeIfAbsent("toolResults", unused -> new ArrayList<>());
            if (results.size() < 200) results.add(Map.of("id", result.get("id"), "content", result.get("content")));
            return;
        }
    }

    private static String limit(String value, int max) {
        return value.length() <= max ? value : value.substring(0, max) + "…（记录过长，已截断）";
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
