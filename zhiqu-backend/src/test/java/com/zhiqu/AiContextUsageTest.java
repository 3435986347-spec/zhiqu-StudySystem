package com.zhiqu;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * 第二百六十五轮：AI 助手输入框下面的上下文指示器 —— 一个圆圈（灰色部分 = 上下文用了多少），
 * 点开向上拉起面板（一条按类别分色的长条 + 每类的 token 数和占比）。
 */
class AiContextUsageTest {

    @Test
    @DisplayName("真的点圆圈、真的画面板：灰段按占用比例、各段首尾相接、点别处 / Esc 收起、宿主交回的数不串对话（context-usage-check.js）")
    void 圆圈与面板的行为() throws Exception {
        assertTrue(NodeRunner.run(Path.of("src/test/resources/js/context-usage-check.js"),
                Path.of("src/main/resources/static")));
    }

    @Test
    @DisplayName("圆圈在输入框底下那条工具里、面板在输入框里；灰段和长条五类的颜色都在样式表里（浅、深各一套）；面板里不写内联样式")
    void 结构与样式() throws Exception {
        String html = Files.readString(Path.of("src/main/resources/static/ai-assistant.html"));
        int at = html.indexOf("<div id=\"zq-composer\" class=\"zq-composer\">");
        assertTrue(at > 0, "找不到输入区 #zq-composer");
        String box = PageHeadTest.elementAt(html, at, "div");
        int bar = box.indexOf("<div class=\"zq-composer-bar\">");
        assertTrue(bar > 0, "找不到输入框底下那条工具");
        String tools = PageHeadTest.elementAt(box, bar, "div");
        assertTrue(tools.contains("id=\"zq-ctx\""), "圆圈按钮不在输入框底下那条工具里");
        assertTrue(tools.contains("id=\"zq-ctx-ring\"") && tools.contains("zq-ctx-ring-track"), "圆圈没有画（灰色那一段 + 底下一圈）");
        assertTrue(box.contains("id=\"zq-ctx-panel\"") && box.indexOf("id=\"zq-ctx-panel\"") < box.indexOf("<textarea id=\"zq-draft\""),
                "面板要在输入框里面、输入框上面");
        assertEquals(1, html.split("id=\"zq-ctx\"", -1).length - 1, "圆圈按钮在页面上应该恰好一个");

        String js = SourceText.pageModule("ai-assistant.js");
        for (String fn : List.of("function contextPanelHtml", "function ctxSegments", "function paintContextUsage")) {
            assertFalse(SourceText.functionBody(js, fn).contains(".style"), fn + " 里直接改了 style（内联样式棘轮管着）");
        }
        assertFalse(SourceText.functionBody(js, "function contextPanelHtml").contains("style="), "面板里又写了内联样式");

        String css = Files.readString(Path.of("src/main/resources/static/assets/zhiqu-ui.css"));
        for (String token : List.of("--zq-ctx-system", "--zq-ctx-tools", "--zq-ctx-messages", "--zq-ctx-toolcalls", "--zq-ctx-images", "--zq-ctx-free")) {
            assertEquals(2, css.split(token + ":", -1).length - 1, token + " 应该在浅色和深色各定义一次");
        }
        assertTrue(css.contains(".zq-ctx-ring-used{fill:none;stroke:var(--zq-text3);stroke-width:3;}"), "圆圈灰色那一段没有上色");
        assertTrue(css.contains(".zq-ctx-seg.is-tool-calls{fill:var(--zq-ctx-toolcalls);}"), "长条上「工具调用与结果」那一段没有上色");
        assertTrue(css.contains(".zq-ctx-panel{position:absolute;left:0;right:0;bottom:calc(100% + 8px);"), "面板不是向上拉起的");
        assertTrue(css.contains("@media (prefers-reduced-motion:reduce){.zq-ctx-panel{animation:none;}}"), "减少动态效果时面板还在动");
    }

    @Test
    @DisplayName("两边各一份的拆分对拍：后端 ChatContextUsage 算出来的和命令行 context-usage.js 算出来的逐项相同")
    @SuppressWarnings("unchecked")
    void 两边对拍() throws Exception {
        String node = NodeRunner.findNode();
        assertTrue(node != null || Boolean.getBoolean("zhiqu.skipNodeTests"),
                "找不到 node，两边对拍没有跑 —— 这不是通过（-Dzhiqu.nodePath=<绝对路径> 指过来；确实没有用 -Dzhiqu.skipNodeTests=true 写明跳过）");
        if (node == null) return;
        Path sample = Path.of("src/test/resources/js/context-usage-sample.json");
        var mapper = new com.fasterxml.jackson.databind.ObjectMapper();
        var root = mapper.readTree(sample.toFile());
        List<String> history = new java.util.ArrayList<>();
        root.get("history").forEach((h) -> history.add(h.asText()));
        NodeRunner.Finished r = NodeRunner.execute(
                List.of(node, "src/test/resources/js/context-usage-crosscheck.js", "../zhiqu-cli/src", sample.toString()), null, 60);
        assertTrue(r.exited() && r.exitCode() == 0, "对拍脚本没跑成：" + r.out());
        var js = mapper.readTree(r.out());
        Map<String, Object> java = com.zhiqu.service.ai.ChatContextUsage.of(
                root.get("system").asText(), root.get("summary").asText(), history, root.get("window").asInt());
        assertEquals(js.get("used").asInt(), ((Integer) java.get("used")).intValue(), "已用");
        assertEquals(js.get("free").asInt(), ((Integer) java.get("free")).intValue(), "剩余");
        assertEquals(js.get("window").asInt(), ((Integer) java.get("window")).intValue(), "窗口");
        assertEquals(Boolean.TRUE, java.get("windowKnown"));
        List<Map<String, Object>> categories = (List<Map<String, Object>>) java.get("categories");
        assertEquals(categories.size(), js.get("categories").size(), "类别数");
        for (int i = 0; i < categories.size(); i++) {
            assertEquals(js.get("categories").get(i).get("key").asText(), categories.get(i).get("key"), "第 " + i + " 类");
            assertEquals(js.get("categories").get(i).get("tokens").asInt(), ((Integer) categories.get(i).get("tokens")).intValue(),
                    "「" + categories.get(i).get("label") + "」的 token 数两边不一样");
        }
    }

    @Test
    @DisplayName("数据接上：普通聊天问只读接口；代码模式用宿主交回的拆分（服务端 done、桌面本机 result 两条路都接）")
    void 数据接上() throws Exception {
        String js = SourceText.pageModule("ai-assistant.js");
        assertTrue(js.contains("ctxBtn.onclick = function () { toggleContextPanel(); };"), "圆圈按钮没接上面板");
        assertTrue(js.contains("api.get('/ai/context'"), "面板没有问后端要占用");
        assertTrue(SourceText.functionBody(js, "async function loadAiMessages").contains("refreshContextUsage()"),
                "打开 / 切换对话时没有取一次占用（圆圈会是空的）");
        assertTrue(js.contains("if (data && data.contextUsage) rememberContextUsage(data.contextUsage, st.nb);"), "服务端 done 里的上下文占用没接上");
        assertTrue(js.contains("if (result && result.contextUsage) rememberContextUsage(result.contextUsage, st.nb);"), "桌面本机宿主交回的上下文占用没接上");

        String host = Files.readString(Path.of("../zhiqu-cli/src/host/code-host.js"));
        assertTrue(host.contains("contextUsageOf(ctx)") && host.contains("contextUsage, rounds"), "宿主收尾没有交回上下文占用");
        String agent = Files.readString(Path.of("src/main/java/com/zhiqu/service/ai/JsCodeAgent.java"));
        assertTrue(agent.contains("result.get(\"contextUsage\")"), "后端没把宿主报的占用带出来");
        String gate = Files.readString(Path.of("src/main/java/com/zhiqu/service/ai/CodeWorkspaceAgent.java"));
        assertTrue(gate.contains("viaJs.conclusion(), viaJs.contextUsage()"), "服务器上跑的宿主交的占用在门这一层被丢掉了（只有桌面本机那条路有）");
        String impl = Files.readString(Path.of("src/main/java/com/zhiqu/service/impl/AiServiceImpl.java"));
        assertTrue(impl.contains("done.put(\"contextUsage\", state.codeContextUsage);"), "done 事件里没有上下文占用");
        String controller = Files.readString(Path.of("src/main/java/com/zhiqu/controller/AiController.java"));
        assertTrue(controller.contains("@GetMapping(\"/context\")"), "没有只读的上下文占用接口");
        // 用户 2026-12-06：普通聊天在服务器上能操作工具、最后输出文件给用户下载，工具表也该算进去
        assertTrue(impl.contains("tools = stored > 0 ? stored : serverToolTableTokens();"), "空闲时的工具表没有算上服务器上能用的工具");
        assertTrue(impl.contains("usage.put(\"toolsFrom\", toolsFrom);"), "没有告诉页面这个数从哪来");
        assertTrue(impl.contains("conversationMapper.saveContextUsage(conversationId, userId, toJson(row))"), "宿主报的占用没有按对话存下来");
        String mapper = Files.readString(Path.of("src/main/java/com/zhiqu/mapper/AiConversationMapper.java"));
        assertTrue(mapper.contains("saveContextUsage") && mapper.contains("context_usage_json"), "会话表没有只改这一列的写法");
        assertTrue(Files.exists(Path.of("src/main/resources/db/migration/V53__conversation_context_usage.sql")), "缺 V53 迁移");
    }
}
