package com.zhiqu;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 网页请求的超时与重试、聊天流的心跳帧与空闲超时 —— 行为判据跑在 node 上，直接加载发布的 zhiqu-api.js。
 * 判据本体：src/test/resources/js/request-check.js。
 */
class RequestResilienceTest {

    @Test
    @DisplayName("请求：GET 安全重试；写操作带幂等键，回应丢了用同一个键重来、再不行照实说「不确定」并留着键；超时、非 JSON 说人话；SSE 心跳帧与空闲超时；聊天流连不上 / 断在半路说中文；断线接回等网回来")
    void 请求与流() throws Exception {
        NodeRunner.run(Path.of("src/test/resources/js/request-check.js"), NodeRunner.API_JS);
    }

    @Test
    @DisplayName("写操作都经过 request()：「同一个写请求没回来前不重发」住在那里，直接 fetch 的写操作会绕开它（只许聊天流，它有自己的发送中保护）")
    void 写操作不绕过request() throws Exception {
        Path root = Path.of("src/main/resources/static");
        // assets 下的脚本一个不落（第三十轮起拆出去的模块也是活的前端：原来只列壳和 zhiqu-ui.js，模块里直接 fetch 写操作 / 现生成键都看不见）
        List<Path> files = new ArrayList<>();
        try (Stream<Path> js = Files.walk(root.resolve("assets"))) {
            js.filter(p -> p.toString().endsWith(".js") && !p.toString().contains("/vendor/")).sorted().forEach(files::add);
        }
        assertTrue(files.size() >= 6, "assets 下只扫到 " + files.size() + " 个脚本");
        try (Stream<Path> html = Files.list(root)) {
            html.filter(p -> p.toString().endsWith(".html")).forEach(files::add);
        }
        Pattern call = Pattern.compile("fetch\\(([^;]{0,400})");
        Pattern write = Pattern.compile("method\\s*:\\s*['\"](POST|PUT|DELETE|PATCH)['\"]");
        int seen = 0;
        List<String> bypass = new ArrayList<>();
        for (Path f : files) {
            String code = com.zhiqu.SourceText.stripComments(Files.readString(f));
            Matcher m = call.matcher(code);
            while (m.find()) {
                seen++;
                String args = m.group(1);
                // 访客统计是独立的公开采集协议，必须 omit 凭证、不重试；不能交给带登录令牌的业务 request()。
                boolean anonymousPing = f.getFileName().toString().equals("zhiqu-analytics.js") && args.contains("'/_pinglet/ping'");
                if (write.matcher(args).find() && !args.contains("'/ai/chat/stream'") && !anonymousPing) {
                    bypass.add(f.getFileName() + "：fetch(" + args.substring(0, Math.min(120, args.length())));
                }
            }
        }
        assertTrue(seen >= 4, "只扫到 " + seen + " 处 fetch —— 扫空了？（request 自己、导出、下载、聊天流至少 4 处）");
        assertTrue(bypass.isEmpty(), "这些写操作直接调 fetch，绕开了 request() 的「同一个写请求没回来前不重发」：\n" + String.join("\n", bypass));
    }

    @Test
    @DisplayName("接线：断着网点发送 —— 本地先摆上的两条撤掉、字放回输入框、照实说没发出去；断线接回和「万一发到了」都等网回来再拉（第二十二轮）")
    void 断网发送的接线() throws Exception {
        String js = SourceText.pageModule("ai-assistant.js");   // 第三十七轮起 AI 助手是模块
        int at = js.indexOf("async function sendAiMessage(queuedText)");
        String send = js.substring(at, js.indexOf("function whenOnline(fn)", at));
        assertTrue(send.contains("if (!st.gotEvent && e && e.beforeResponse) {") && send.contains("state.messages.splice(at - 1, 2);")
                && send.contains("这句没发出去"), "断着网点发送时没撤掉本地那两条 / 没说没发出去：\n" + send);
        assertTrue(send.contains("if (disconnected || notSent) whenOnline("), "断线接回只试一次（网还断着就停在那）");
    }

    @Test
    @DisplayName("幂等键交给 request()；套用计划、番茄钟、ZIP 导入及本机聊天存档持有跨重试稳定键")
    void 键交给request() throws Exception {
        Path root = Path.of("src/main/resources/static");
        // assets 下的脚本一个不落（第三十轮起拆出去的模块也是活的前端：原来只列壳和 zhiqu-ui.js，模块里直接 fetch 写操作 / 现生成键都看不见）
        List<Path> files = new ArrayList<>();
        try (Stream<Path> js = Files.walk(root.resolve("assets"))) {
            js.filter(p -> p.toString().endsWith(".js") && !p.toString().contains("/vendor/")).sorted().forEach(files::add);
        }
        assertTrue(files.size() >= 6, "assets 下只扫到 " + files.size() + " 个脚本");
        try (Stream<Path> html = Files.list(root)) {
            html.filter(p -> p.toString().endsWith(".html")).forEach(files::add);
        }
        Pattern own = Pattern.compile("\\{\\s*'Idempotency-Key'\\s*:[^}]*}");
        List<String> found = new ArrayList<>();
        for (Path f : files) {
            Matcher m = own.matcher(com.zhiqu.SourceText.stripComments(Files.readString(f)));
            while (m.find()) {
                found.add(f.getFileName() + "：" + m.group());
            }
        }
        // 按文件名排了再比：扫的是整个 assets 目录，先后跟着目录结构走，不是这条判据关心的
        assertTrue(found.stream().sorted().toList().equals(List.of(
                        "ai-assistant.js：{ 'Idempotency-Key': 'desktop-turn-' + st.runId }",
                        "knowledge-wiki.js：{ 'Idempotency-Key': confirmedKey }",
                        "shared-plans.js：{ 'Idempotency-Key': applyKey + ':' + startDate.trim() }",
                        "zhiqu-api.js：{ 'Idempotency-Key': x.key }")),
                "自己带键的写请求应当只有 ZIP 导入、套用计划、番茄钟待补记及跨页面本机聊天存档，实际：\n" + String.join("\n", found));
    }
}
