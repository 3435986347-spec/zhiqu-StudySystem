package com.zhiqu.service.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.common.BusinessException;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/** 本机聊天记录管理复用 CLI 的锁与路径校验，不在 Java 再维护一份删除规则。 */
@Component
public class LocalSessionHistory {
    private final JsCodeAgent agent;
    private final ObjectMapper json;

    public LocalSessionHistory(JsCodeAgent agent, ObjectMapper json) {
        this.agent = agent;
        this.json = json;
    }

    public Map<String, Object> delete(Path root, String id) {
        if (root == null || id == null || !id.matches("[A-Za-z0-9_-]{1,64}")) {
            throw new BusinessException("聊天记录或文件夹无效，请刷新后重试");
        }
        String node = agent.nodeBinary();
        Path host = agent.hostScript();
        Path helper = host == null ? null : host.resolveSibling("session-history.js");
        if (node == null || helper == null || !Files.isRegularFile(helper)) {
            throw new BusinessException("本机聊天管理组件不可用，请更新本机服务后重试");
        }
        Path temp = null;
        Process process = null;
        try {
            temp = Files.createTempDirectory("zhiqu-session-delete-");
            Path reply = temp.resolve("reply.json");
            ProcessBuilder pb = new ProcessBuilder(node, helper.toRealPath().toString());
            pb.environment().clear();
            pb.environment().put("PATH", Path.of(node).toAbsolutePath().getParent().toString());
            pb.environment().put("HOME", temp.toString());
            pb.environment().put("USERPROFILE", temp.toString());
            pb.environment().put("TMPDIR", temp.toString());
            pb.redirectError(ProcessBuilder.Redirect.DISCARD);
            pb.redirectOutput(reply.toFile());
            process = pb.start();
            try (var stdin = process.getOutputStream()) {
                stdin.write(json.writeValueAsBytes(Map.of("action", "deleteSession", "root", root.toRealPath().toString(), "id", id)));
                stdin.write('\n');
            }
            if (!process.waitFor(10, TimeUnit.SECONDS)) {
                throw new BusinessException("删除聊天记录超时，请刷新列表确认后重试");
            }
            if (Files.size(reply) > 64 * 1024) throw new IOException("Invalid helper response size");
            JsonNode answer = json.readTree(Files.readAllBytes(reply));
            if (answer != null && answer.hasNonNull("error")) {
                throw new BusinessException(answer.path("error").asText("删除失败，请刷新后重试"));
            }
            if (process.exitValue() != 0 || answer == null || !id.equals(answer.path("deleted").asText())) {
                throw new BusinessException("本机未确认删除成功，请刷新列表后重试");
            }
            Map<String, Object> result = new java.util.LinkedHashMap<>();
            result.put("deleted", id);
            if (answer.hasNonNull("warning")) result.put("warning", answer.path("warning").asText());
            return result;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException("删除被中断，请刷新列表确认后重试");
        } catch (IOException e) {
            throw new BusinessException("本机聊天记录未能删除，请刷新后重试");
        } finally {
            if (process != null && process.isAlive()) process.destroyForcibly();
            if (temp != null) {
                try { Files.deleteIfExists(temp.resolve("reply.json")); Files.deleteIfExists(temp); } catch (IOException ignored) { }
            }
        }
    }
}
