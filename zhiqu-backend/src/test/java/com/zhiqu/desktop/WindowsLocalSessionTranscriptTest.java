package com.zhiqu.desktop;

import com.zhiqu.SourceText;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertEquals;

/** Windows 源码契约检查；不替代 Windows 上的 C# 编译和真进程验收。 */
class WindowsLocalSessionTranscriptTest {
    private static String source() throws Exception {
        return SourceText.stripComments(Files.readString(Path.of("../deploy/desktop/windows-shell/LocalSessions.cs")));
    }

    @Test
    @DisplayName("Windows 读取 assistant 的思考、调用参数和已有步骤，空正文也能保留")
    void assistant元数据() throws Exception {
        String cs = source();
        assertTrue(cs.contains("TranscriptRow(message)"), "读到的原始 message 没交给工具元数据解析");
        assertTrue(cs.contains("\"reasoning_content\"") && cs.contains("row[\"reasoning\"] = LimitTranscript(reasoning, 16000)"));
        assertTrue(cs.contains("\"tool_calls\"") && cs.contains("\"function\"") && cs.contains("row[\"toolCalls\"] = calls"));
        assertTrue(cs.contains("\"arguments\", LimitTranscript(Json.Text(function, \"arguments\") ?? string.Empty, 16000)"));
        assertTrue(cs.contains("row[\"steps\"] = steps"), "已有 steps 没保留");
        assertTrue(cs.contains("content.Length == 0 && row.Count == 2"), "只有正文的过滤条件会丢掉纯工具调用");
    }

    @Test
    @DisplayName("Windows 工具结果按调用编号并回本轮 assistant，不单独占聊天条数")
    void 工具结果归属() throws Exception {
        String cs = source();
        assertTrue(cs.matches("(?s).*if \\(Json.Text\\(row, \"role\"\\) == \"tool\"\\)\\s*\\{\\s*AttachToolResult\\(ring, row, turnMessages\\);\\s*continue;\\s*}.*if \\(ring.Count >= TailMessages\\).*"),
                "tool 结果没有在 400 条显示消息计数之前分流");
        assertTrue(cs.contains("\"tool_call_id\"") && cs.contains("LimitTranscript(content, 8000)"));
        assertTrue(cs.contains("for (int i = rows.Length - 1; i >= 0; i--)"), "没有向前匹配原 assistant");
        assertTrue(cs.contains("if (Json.Text(row, \"role\") == \"user\") return;"), "工具结果可能串到上一轮");
        assertTrue(cs.contains("Json.Text(call, \"id\") == Json.Text(result, \"id\")"), "没有按调用编号匹配");
        assertTrue(cs.contains("row[\"toolResults\"] = results") && cs.contains("results.Count < 200"));
    }

    @Test
    @DisplayName("Windows 保留原有尾读和路径边界，并明确标记过长字段")
    void 读取边界() throws Exception {
        String cs = source();
        assertTrue(cs.contains("TailBytes = 32L * 1024 * 1024") && cs.contains("TailMessages = 400"));
        assertTrue(cs.contains("File.Exists(file) && LocalPath.Under(file, real)") && cs.contains("IdShape.IsMatch(id)"));
        assertTrue(cs.contains("Json.Text(tree, \"origin\") == \"system\"") && cs.contains("Json.Text(tree, \"type\") != \"message\""));
        assertTrue(cs.contains("calls.Count >= 200") && cs.contains("LimitTranscript(content, 4000)"));
        assertTrue(cs.contains("LimitTranscript(name, 120)"));
        assertTrue(cs.contains("value.Substring(0, max) + \"…（记录过长，已截断）\""), "字段截断没有说明");
    }

    @Test
    @DisplayName("Windows 对超长调用编号双向拒绝，不截断成相同前缀后误配")
    void 超长调用编号不误配() throws Exception {
        String cs = source();
        assertEquals(2L, cs.lines().filter(line -> line.contains("callId.Length == 0 || callId.Length > 120")).count(),
                "tool_calls.id 和 tool_call_id 两头都必须拒绝超长编号");
        assertTrue(cs.contains("{ \"id\", callId }"), "正常编号必须原样关联");
    }

    @Test
    @DisplayName("Windows 纯图片 user 也切断旧调用匹配，不因空正文被过滤而串轮（源码契约）")
    void 纯图片用户消息仍切轮() throws Exception {
        String cs = source();
        String reset = "if (Json.Text(message, \"role\") == \"user\") turnMessages = 0;";
        assertTrue(cs.contains("int turnMessages = 0;") && cs.contains(reset));
        assertTrue(cs.indexOf(reset) < cs.indexOf("TranscriptRow(message)"), "过滤无文字的 user 前必须先切断上一轮匹配");
        assertTrue(cs.contains("if (Json.Text(row, \"role\") == \"assistant\") turnMessages = Math.Min(TailMessages, turnMessages + 1);"));
        assertTrue(cs.contains("if (rows.Length - 1 - i >= matchingMessages) return;"), "回找超出了本轮 assistant 范围");
    }
}
