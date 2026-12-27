package com.zhiqu.desktop;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import com.zhiqu.NodeRunner;
import com.zhiqu.SourceText;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

/**
 * 桌面版本机代码助手（第一百二十九轮，docs/desktop-remote-plan.md 第 2 步）：外壳（{@code LocalAgent.swift} + {@code PageView.swift} 的 zqLocal 桥）
 * 按需起 node 跑命令行的宿主。这里把外壳源码和一个检查程序一起编译，真起 node、真跑 {@code zhiqu-cli/src/host/code-host.js}、真沙箱，
 * 模型网关是这里起的假的（照 {@code HarnessController} 的回包：{@code {code, data}}、SSE 的 start / done）。选文件夹的系统框换成不开面板的桩。
 * 只在 macOS 上有意义；没有 swiftc / node 明确失败，要跳过写 {@code -Dzhiqu.skipSwiftTests=true}。
 */
class DesktopLocalAgentTest {

    private static final Path SHELL = Path.of("../deploy/desktop/macos-shell");
    private static final String TOKEN = "zqp_localAgentCheck_0123456789abcdefXYZ";
    private static final ObjectMapper JSON = new ObjectMapper();

    @TempDir
    Path tmp;

    private HttpServer server;
    private final CountDownLatch release = new CountDownLatch(1);
    /** 网关收到的每一个请求：方法、路径、Authorization 头、正文 */
    private final List<String[]> seen = new CopyOnWriteArrayList<>();

    @AfterEach
    void stop() {
        release.countDown();
        if (server != null) server.stop(0);
    }

    @Test
    @DisplayName("本机代码助手：外壳起 node 跑宿主走完一轮（模型走网关、令牌只在请求头里、写只成草稿、读不到家目录）；叫停后进程没了；"
            + "宿主没交结果就退照实说；桥只认主框架、没选过的文件夹不跑、服务器地址不听页面的、迷你窗没有")
    void 本机代码助手() throws Exception {
        Map<String, String> r = runCheck();
        for (String k : r.keySet()) assertFalse(k.startsWith("timeout."), "检查程序有一步没等到：" + k + "\n" + r);
        assertEquals("true", r.get("fixture.homeIsolated"), "Foundation 的默认家目录没有指向临时夹具");
        assertEquals("true", r.get("fixture.initialHistoryEmpty"), "临时家目录混入了外部历史记录");
        assertSnapshotContract(r);
        String gatewayUrl = "http://127.0.0.1:" + server.getAddress().getPort();

        // 第一百三十六轮：默认预算 0 = 不限，显式设置的轮数不再截到 120。
        assertEquals("0", r.get("budget.defaultRounds"));
        assertEquals("0", r.get("budget.timeoutMs"));
        assertEquals("120", r.get("budget.configuredRounds"));
        assertEquals("999", r.get("budget.clampedRounds"));
        assertTrue(r.get("bridge.run").contains("\"timeoutMs\":0"), "桥没有回传真实时间预算：" + r.get("bridge.run"));

        // 一、一轮从起到交 result
        assertEquals("true", r.get("a.available"));
        assertEquals("HOME,LANG,PATH,TMPDIR", r.get("a.envKeys"), "宿主继承了外壳的环境变量");
        assertEquals("ok", r.get("a.started"));
        assertEquals(gatewayUrl, r.get("a.payloadServer"), "交给宿主的服务器不是外壳自己的那个");
        assertEquals("false,true,false", r.get("a.decisionCapabilities"), "只有页面显式传布尔 true 才能开启本机决策");
        // 第一百四十五轮：会话记录的 id、消息号照传给宿主；认不出的不传（id 拼进文件名）
        assertEquals("app-12", r.get("a.sessionId"), "会话 id 没交给宿主：命令行的 /resume 看不见应用里的会话");
        assertEquals("31", r.get("a.historyId"), "消息号没交给宿主：没法和会话记录对账");
        assertEquals("77", r.get("a.historyIdText"));
        assertEquals("null,null,null,null,null", r.get("a.badSessionIds"), "认不出的会话 id 也交给了宿主");
        assertEquals("none,none,none", r.get("a.badHistoryIds"));
        assertEquals("A 做完了", r.get("a.conclusion"), r.toString());
        assertEquals("none", r.get("a.error"));
        assertEquals("new.txt", r.get("a.drafts"), "写文件没成草稿");
        assertEquals("false", r.get("a.diskNew"), "本机代码助手直接写了用户的磁盘（要先成草稿）");
        assertEquals("false", r.get("a.tokenLeak"), "令牌出现在交给页面的消息里");
        assertEquals("0", r.get("a.exit"));
        assertEquals("false", r.get("a.runningAfter"));
        assertTrue(r.get("a.types").contains("trace") && r.get("a.types").endsWith("result,exit"), "消息没按顺序转给页面：" + r.get("a.types"));
        List<String[]> streams = seen.stream().filter(s -> s[1].startsWith("/api/harness/model/stream")).toList();
        assertTrue(streams.size() >= 4, "网关收到的模型调用太少：" + streams.size());
        for (String[] s : seen) {
            if (s[1].equals("/__never__") || s[1].startsWith("/desktop-local-check/")) continue;
            assertEquals("Bearer " + TOKEN, s[2], s[0] + " " + s[1] + " 没带令牌");
            assertFalse(s[3].contains(TOKEN), s[1] + " 的正文里带了令牌");
        }
        String afterShell = streams.stream().map(s -> s[3]).filter(b -> b.contains("A-RUN") && b.contains("rc=")).findFirst().orElse("");
        assertTrue(!afterShell.isEmpty(), "第二次模型调用里没有命令的结果（命令没跑？）");
        assertFalse(afterShell.contains("HOME-SECRET"), "沙箱里读到了家目录");

        // 二、叫停
        assertTrue(r.get("b.busy").contains("还没完"), "跑着的时候又起了一轮：" + r.get("b.busy"));
        assertEquals("true", r.get("b.stopped"), r.toString());
        assertTrue(r.get("b.conclusion").contains("被你停下了"), r.get("b.conclusion"));
        assertEquals("true", r.get("b.processGone"), "叫停之后宿主进程还在");
        // 先说 stop、宿主自己收尾：一两秒以内。靠 5 秒后的 SIGTERM 才停下的话这里就红（stop 那一行没起作用）
        assertTrue(Double.parseDouble(r.get("b.seconds")) < 4, "叫停太慢（stop 没起作用、等到了 SIGTERM？）：" + r.get("b.seconds"));

        // 三、宿主没交 result 就退
        assertTrue(r.get("c.fatal").contains("退出码 3") && r.get("c.fatal").contains("boom"), "没照实说：" + r.get("c.fatal"));
        assertEquals("false", r.get("c.tokenLeak"), "宿主 stderr 里的令牌原样交给了页面：" + r.get("c.fatal"));

        // 四、包里缺东西
        assertEquals("false", r.get("d.available"));
        assertTrue(r.get("d.start").contains("缺"), r.get("d.start"));

        // 五、桥
        assertTrue(r.get("bridge.frame").startsWith("frame:err") && r.get("bridge.frame").contains("不认"), "页面里嵌的框也能叫外壳：" + r.get("bridge.frame"));
        assertEquals("0", r.get("bridge.framePicks"), "框里叫出了选文件夹的框");
        assertTrue(r.get("bridge.status").startsWith("status:ok") && r.get("bridge.status").contains("\"available\":true")
                && r.get("bridge.status").contains("\"folders\":[]"), r.get("bridge.status"));
        assertTrue(r.get("bridge.notPicked").startsWith("notPicked:err") && r.get("bridge.notPicked").contains("选过"), "没选过的文件夹也跑了：" + r.get("bridge.notPicked"));
        assertTrue(r.get("bridge.pickHome").startsWith("pickHome:err") && r.get("bridge.pickHome").contains("家目录"), "整个家目录当成了项目文件夹：" + r.get("bridge.pickHome"));
        assertTrue(r.get("bridge.pickCancel").contains("\"cancelled\":true"), r.get("bridge.pickCancel"));
        String projReal = tmp.resolve("work/proj").toRealPath().toString();
        assertTrue(r.get("bridge.pick").startsWith("pick:ok") && r.get("bridge.pick").replace("\\/", "/").contains("\"folder\":\"" + projReal + "\""),
                "选好的文件夹要按真实路径回给页面：" + r.get("bridge.pick") + " ≠ " + projReal);
        assertEquals(projReal, r.get("bridge.folders"), "选好的文件夹没记下（或者把家目录也记下了）");
        assertEquals("true", r.get("fixture.controlledHistory"), "默认历史目录没有读到临时夹具的受控记录");
        String rememberedReal = tmp.resolve("work/remembered-project").toRealPath().toString();
        String rememberedStatus = r.get("bridge.rememberedStatus");
        assertTrue(rememberedStatus.startsWith("rememberedStatus:ok")
                        && rememberedStatus.replace("\\/", "/").contains(rememberedReal),
                "桥没有读取临时家目录中的历史文件夹：" + rememberedStatus);
        assertEquals("true", r.get("pick.panel"), "选文件夹的框能选文件");
        // 第二百五十七轮：命令行 / 本机后端用过的文件夹不用再去系统框里选一次
        assertTrue(r.get("bridge.historyRead").startsWith("historyRead:ok"),
                "本机记录里的文件夹读不了：" + r.get("bridge.historyRead"));
        assertTrue(r.get("bridge.historyRun").startsWith("historyRun:ok"),
                "本机记录里的文件夹不能跑命令：" + r.get("bridge.historyRun"));
        assertTrue(r.get("bridge.historyStatus").contains("\"running\":false"),
                "本机记录里的文件夹跑完一轮后状态不对：" + r.get("bridge.historyStatus"));
        // 第二百五十八轮：auto 档直接写进磁盘，不再生成要用户确认的草稿（命令行 auto 一直是这样）
        assertTrue(r.get("bridge.autoRun").startsWith("autoRun:ok"), "auto 档没能起一轮：" + r.get("bridge.autoRun"));
        assertEquals("auto-direct\\n", r.get("bridge.autoRunDisk"), "auto 档没有把文件直接写进磁盘");
        assertEquals("none", r.get("bridge.autoRunDrafts"), "auto 档还生成了要确认的草稿");
        assertTrue(r.get("bridge.off").startsWith("off:err") && r.get("bridge.off").contains("档位"), r.get("bridge.off"));
        assertTrue(r.get("bridge.badToken").startsWith("badToken:err") && r.get("bridge.badToken").contains("令牌"), r.get("bridge.badToken"));
        assertTrue(r.get("bridge.run").startsWith("run:ok") && r.get("bridge.run").contains("local-1"), r.get("bridge.run"));
        assertTrue(r.get("bridge.result").contains("桥那边好了"), "桥那一轮的结果没到页面：" + r.get("bridge.result"));
        // 被叫停的那一轮没做完：同一个文件夹里的下一轮开头要带上它的工作状态（第一百三十八轮，取代 progress.md）
        assertTrue(seen.stream().anyMatch(s -> s[1].startsWith("/api/harness/model/stream") && s[3].contains("BRIDGE")
                && s[3].contains("上一轮在这个项目里没做完") && s[3].contains("HANG")), "下一轮没接上被叫停那一轮的状态卡");
        assertEquals("false", r.get("bridge.eventLeak"));
        assertEquals("local-1", r.get("bridge.runIds"));
        assertTrue(r.get("bridge.applyEscape").startsWith("applyEscape:err") && r.get("bridge.applyEscape").contains("不能写"),
                "路径能写出项目文件夹：" + r.get("bridge.applyEscape"));
        assertTrue(r.get("bridge.applyLink").startsWith("applyLink:err"), "软链指到外面也能写：" + r.get("bridge.applyLink"));
        assertEquals("false", r.get("bridge.applyLinkDisk"), "软链外面出现了文件");
        assertTrue(r.get("bridge.applyStale").startsWith("applyStale:err") && r.get("bridge.applyStale").contains("不一样"),
                "基线不符也写了：" + r.get("bridge.applyStale"));
        assertEquals("hello-project\n", r.get("bridge.applyStaleDisk").replace("\\n", "\n"), "基线不符时磁盘被改了");
        assertTrue(r.get("bridge.applyOk").startsWith("applyOk:ok"), r.get("bridge.applyOk"));
        assertEquals("next\n", r.get("bridge.applyOkDisk").replace("\\n", "\n"), "确认后没写进选过的文件夹");
        assertTrue(r.get("bridge.applyAgain").startsWith("applyAgain:ok"), "已经写过再确认一次不该失败：" + r.get("bridge.applyAgain"));
        assertTrue(r.get("bridge.read").contains("next"), "读不到刚写的文件：" + r.get("bridge.read"));
        assertTrue(r.get("bridge.readOut").startsWith("readOut:err"), "顺着软链读到了外面：" + r.get("bridge.readOut"));
        assertTrue(r.get("bridge.applyOther").startsWith("applyOther:err") && r.get("bridge.applyOther").contains("选过"),
                "没选过的文件夹也能写：" + r.get("bridge.applyOther"));
        assertTrue(seen.stream().anyMatch(s -> s[1].startsWith("/api/harness/model/stream") && s[3].contains("BRIDGE")),
                "桥那一轮没到外壳自己的网关（页面塞的 http://127.0.0.1:1 被用上了？）");
        assertSteer(r);
        assertDecision(r);
        assertTrue(r.get("bridge.mini").startsWith("mini:err") && r.get("bridge.mini").contains("没有本机代码助手"), "迷你窗也接了本机代码：" + r.get("bridge.mini"));
    }

    @Test
    @DisplayName("外壳接上本机代码助手：主窗口设 localAgent（迷你窗不设）、包里的 node 和宿主、服务器用 Server.url、退出时 SIGTERM；打包脚本带上命令行源码、编进 LocalAgent.swift")
    void 外壳接上() throws IOException {
        String shell = SourceText.stripComments(Files.readString(SHELL.resolve("ZhiquShell.swift"), StandardCharsets.UTF_8));
        assertTrue(shell.contains("webView.localAgent = LocalAgent.bundled(server: Server.url)"), "主窗口没接本机代码助手，或者服务器不是 Server.url");
        assertEquals(1, shell.split("localAgent =", -1).length - 1, "本机代码助手只给主窗口（迷你窗不接）");
        assertTrue(shell.contains("webView?.localAgent?.terminate()") && shell.contains("applicationWillTerminate"), "退出时没收掉本机代码助手");
        assertTrue(shell.contains("ignoreBrokenPipe()"), "宿主先退了时写管子的 SIGPIPE 会把应用带走");
        String agent = SourceText.stripComments(Files.readString(SHELL.resolve("LocalAgent.swift"), StandardCharsets.UTF_8));
        assertTrue(agent.contains("\"node/bin/node\"") && agent.contains("\"zhiqu-cli/src/host/code-host.js\""), "包里的位置对不上");
        String script = Files.readString(Path.of("../deploy/desktop/package-macos-native.sh"), StandardCharsets.UTF_8);
        assertTrue(script.contains("cp -R \"$ROOT/zhiqu-cli/src\" \"$APP/Contents/Resources/zhiqu-cli/src\""), "打包脚本没带上命令行源码");
        assertTrue(script.contains("cp \"$ROOT/zhiqu-cli/package.json\" \"$APP/Contents/Resources/zhiqu-cli/package.json\""),
                "没带 package.json：宿主是 ES 模块（type: module），少了它 node 不认 import");
        assertTrue(script.contains("macos-shell/LocalAgent.swift\""), "打包脚本没把 LocalAgent.swift 编进外壳");
    }

    /** 本机结构化决策（第一百六十二轮）：问题、完整答案、幂等、快照与停止后的迟到提交。 */
    private void assertDecision(Map<String, String> r) {
        assertTrue(r.get("decision.decisionRun").startsWith("decisionRun:ok"), r.get("decision.decisionRun"));
        String question = r.get("decision.question");
        assertTrue(question.contains("\"type\":\"question\"") && question.contains("采用哪种实现"), "本机问题没经外壳到页面：" + question);
        assertTrue(question.contains("q1") && question.contains("q2"), "多问题没有完整交给页面");
        assertTrue(r.get("decision.decisionInvalid").contains("\"accepted\":false"), "漏答也交给了宿主");
        assertTrue(r.get("decision.decisionEmptyOther").contains("\"accepted\":false"), "空的其他输入也交给了宿主");
        assertTrue(r.get("decision.decisionWrongRun").contains("\"accepted\":false"), "别的那一轮能回答当前问题");
        assertTrue(r.get("decision.decisionUnknown").contains("\"accepted\":false"), "没登记的问题编号也能回答");
        assertTrue(r.get("decision.decisionAnswer").contains("\"accepted\":true"), r.get("decision.decisionAnswer"));
        assertTrue(r.get("decision.decisionDuplicate").contains("\"accepted\":true")
                && r.get("decision.decisionDuplicate").contains("\"duplicate\":true"), "相同答案的重复提交不该再次唤醒宿主");
        assertTrue(r.get("decision.decisionConflict").contains("\"accepted\":false"), "冲突答案覆盖了第一次提交");
        assertTrue(r.get("decision.decisionAfter").contains("\"accepted\":false"), "运行结束后还接受迟到答案");
        assertEquals("true", r.get("decision.pendingSnapshot"), "待答问题没进 resume 快照");
        assertEquals("true", r.get("decision.resolvedSnapshot"), "已答事件没进 resume 快照，离页会重新弹出旧问题");
        assertTrue(r.get("decision.result").contains("收到本机决定"), "宿主没有收到答案：" + r.get("decision.result"));
        assertTrue(seen.stream().anyMatch(s -> s[1].startsWith("/api/harness/model/stream") && s[3].contains("DECIDE-RUN")
                        && s[3].contains("保留现有") && s[3].contains("其他输入：用真 WebKit 验证")),
                "下一次模型请求里没有用户实际选择和其他输入");
        assertEquals(2, seen.stream().filter(s -> s[1].startsWith("/api/harness/model/stream") && s[3].contains("DECIDE-RUN")).count(),
                "重复答案又唤醒了一次宿主");
        assertTrue(r.get("decision.stopReply").contains("\"accepted\":false"), "待答时停止后仍接受答案");
        assertTrue(r.get("decision.stopResult").contains("被你停下了"), "待答时停止没有正常收尾：" + r.get("decision.stopResult"));
        assertTrue(r.get("decision.nativePanel").contains("采用哪种实现") && r.get("decision.nativePanel").contains("（推荐）"),
                "真实 WKWebView 没画出本机问题或推荐标记：" + r.get("decision.nativePanel"));
        assertEquals("nativeInitialDisabled:true", r.get("decision.nativeInitialDisabled"), "推荐项被自动当成答案");
        assertEquals("nativeComplete:true:已答 2 / 2 题", r.get("decision.nativeComplete"), "真实面板的两题没有都答完");
        assertTrue(r.get("decision.nativeResult").contains("收到本机决定"), "真实面板提交后宿主没收到答案：" + r.get("decision.nativeResult"));
        assertEquals("nativePanelHidden:true", r.get("decision.nativePanelHidden"), "真实面板在本机运行结束后没有收起");
        assertTrue(seen.stream().anyMatch(s -> s[1].startsWith("/api/harness/model/stream") && s[3].contains("DECIDE-UI")
                && s[3].contains("保留现有") && s[3].contains("其他输入：用真 WebKit 验证")), "真实面板的选择没进下一次模型请求");
    }

    /** 干活中途补充（第一百五十三轮，docs/steer-plan.md 第 4 步）：页面 → 外壳 → 宿主 → 下一次模型调用；回音、送达、快照 */
    private void assertSteer(Map<String, String> r) {
        assertTrue(r.get("steer.steerRun").startsWith("steerRun:ok"), r.get("steer.steerRun"));
        assertEquals("steerSay:ok:{\"accepted\":true}", r.get("steer.steerSay"), "正在跑的那一轮没收下补充");
        assertEquals("true", r.get("steer.sayFast"), "模型调用还停着就该知道收没收下（回音被卡在模型调用后面？）");
        assertTrue(seen.stream().anyMatch(s -> s[1].startsWith("/api/harness/model/stream") && s[3].contains("STEER-RUN") && s[3].contains("STEER-ADD")),
                "补的那句没进下一次模型请求");
        assertTrue(r.get("steer.result").contains("读到补充"), "这一轮在模型读到补充之前就收尾了：" + r.get("steer.result"));
        assertTrue(r.get("steer.steeredEvent").contains("STEER-ADD 用 pytest"), "宿主说读到了哪几句，外壳没转给页面：" + r.get("steer.steeredEvent"));
        assertEquals("true", r.get("steer.steerStep"), "回答里没有「你补充」那一步");
        assertEquals("false", r.get("steer.ackLeak"), "外壳自己等的回音转给了页面");
        assertEquals("true", r.get("steer.snapshotSteered"), "快照里没有 steered：离页回来会把读到过的话又发一遍");
        assertEquals("steerWrong:ok:{\"accepted\":false}", r.get("steer.steerWrong"), "不是正在跑的那一轮也收下了");
        assertEquals("steerAfter:ok:{\"accepted\":false}", r.get("steer.steerAfter"), "这一轮结束了还收下补充（会悄悄丢掉）");
        assertTrue(r.get("steer.steerEmpty").startsWith("steerEmpty:err"), r.get("steer.steerEmpty"));
        assertTrue(r.get("steer.steerLong").startsWith("steerLong:err") && r.get("steer.steerLong").contains("4000"), r.get("steer.steerLong"));
        assertEquals("ok", r.get("steer.silentStarted"));
        assertEquals("false,false", r.get("steer.silentAccepted"), "没在跑 / 宿主不回音时要当没收下");
        double secs = Double.parseDouble(r.get("steer.silentSeconds"));
        assertTrue(secs >= 0.8 && secs < 3, "宿主不回音时没按时当没收下：" + secs);
        assertEquals("false", r.get("steer.patientAccepted"), "宿主退了，等着的回音没有当没收下（页面会一直等）");
        assertFalse(seen.stream().anyMatch(s -> s[3].contains("收尾之后") || s[3].contains("别的那一轮")), "没收下的话进了模型请求");
    }

    private static void assertSnapshotContract(Map<String, String> r) throws IOException {
        assertEquals("destroyed:true", r.get("snapshot.destroyed"), "没有真正导航销毁旧文档");
        assertEquals("true", r.get("snapshot.noTerminalEvent"), "结果仍被旧文档事件接收，没有复现离页丢结果");
        assertEquals("true", r.get("snapshot.resumeFound"), "导航后 resume 没找回本机任务快照：" + r.get("snapshot.terminal"));
        assertEquals("true", r.get("snapshot.running"));
        assertEquals("true", r.get("snapshot.runningResultNull"));
        assertEquals("true", r.get("snapshot.ackRunningKept"), "ack 删除了未结束任务");
        assertEquals("false", r.get("snapshot.finished"));
        assertEquals("400", r.get("snapshot.traceCount"));
        assertEquals("s-5", r.get("snapshot.traceFirst"));
        assertEquals("s-404", r.get("snapshot.traceLast"));
        assertEquals("done", r.get("snapshot.traceLatest"), "同 step.id 的更新没有原位替换");
        assertEquals("local-navigation", r.get("snapshot.traceRunIds"));
        assertEquals("s-100:done", r.get("snapshot.traceMiddle"), "更新中间步骤破坏了原顺序");
        JsonNode terminal = JSON.readTree(r.get("snapshot.terminal"));
        assertEquals("result", terminal.path("type").asText(), "exit 覆盖了 terminal");
        assertEquals("local-navigation", terminal.path("runId").asText());
        assertTrue(terminal.path("conclusion").asText().contains("导航后完成"));
        assertEquals("false", r.get("snapshot.leak"), "快照缓存泄漏 token 或请求/history/folder");
        assertEquals("1", r.get("snapshot.starts"), "重复 clientRunId 再次执行了宿主");
        for (String tag : new String[]{"navRun", "duplicate", "duplicateDone"}) {
            String value = r.get("snapshot." + tag);
            assertTrue(value.startsWith(tag + ":ok:") && value.contains("\"runId\":\"local-navigation\"")
                    && value.contains("\"timeoutMs\":0") && value.contains("\"maxRounds\":0"), value);
        }
        for (String tag : new String[]{"other", "busyResume", "ackedResume", "missingResume", "cached0"}) {
            assertEquals(tag + ":ok:{\"found\":false}", r.get("snapshot." + tag), "其他 runId 获得了结果或缓存未清除");
        }
        assertTrue(r.get("snapshot.busyRun").startsWith("busyRun:err:"));
        assertTrue(r.get("snapshot.missingRun").startsWith("missingRun:err:"));
        assertTrue(r.get("snapshot.duplicateBadToken").contains("令牌"), "重复 run 跳过了 token 校验");
        assertTrue(r.get("snapshot.duplicateBadFolder").contains("选过"), "重复 run 跳过了选过的文件夹校验");
        assertTrue(r.get("snapshot.ackFrameSecurity").startsWith("snapshotAckFrame:err:"));
        for (String action : new String[]{"resume", "ack"}) {
            assertTrue(r.get("snapshot.mini." + action).contains("没有本机代码助手"), "迷你窗接受了新 action " + action);
        }
        assertTrue(r.get("snapshot.blankSecurity").startsWith("blank:err:") && r.get("snapshot.blankSecurity").contains("不认"));
        assertTrue(r.get("snapshot.frameSecurity").startsWith("snapshotFrame:err:") && r.get("snapshot.frameSecurity").contains("不认"));
        for (int i = 0; i < 5; i++) assertTrue(r.get("snapshot.invalid" + i).startsWith("invalid" + i + ":err:"), "接受了非法 clientRunId");
        String fatal = r.get("snapshot.fatalResume");
        assertTrue(fatal.contains("\"type\":\"fatal\"") && fatal.contains("snapshot fatal") && !fatal.contains(TOKEN), fatal);
        assertTrue(r.get("snapshot.legacy").contains("\"runId\":\"local-3\""), "legacy 编号覆盖了已有 local-2 快照");
        for (int i = 1; i < 9; i++) {
            String cached = r.get("snapshot.cached" + i);
            assertTrue(cached.contains("\"found\":true") && cached.contains("\"type\":\"result\"")
                    && cached.contains("\"runId\":\"local-cache-" + i + "\""), cached);
        }
        assertTrue(r.get("snapshot.fullBusy").startsWith("fullBusy:err:"));
        assertEquals("fullRejected:ok:{\"found\":false}", r.get("snapshot.fullRejected"));
        assertEquals("fullEvicted:ok:{\"found\":false}", r.get("snapshot.fullEvicted"), "满缓存没有优先驱逐最旧完成任务");
        String live = r.get("snapshot.fullLiveResume");
        assertTrue(live.contains("\"found\":true") && live.contains("\"running\":true") && live.contains("\"result\":null"), "未结束任务被覆盖：" + live);
        for (String tag : new String[]{"fullKept", "fullKeptAfterFailure"}) {
            assertTrue(r.get("snapshot." + tag).contains("\"found\":true"), "启动失败驱逐了此前的快照：" + tag);
        }
        assertTrue(r.get("snapshot.fullMissing").startsWith("fullMissing:err:"));
        assertEquals("fullMissingResume:ok:{\"found\":false}", r.get("snapshot.fullMissingResume"));
        assertTrue(r.get("snapshot.boundary").contains("\"runId\":\"" + "a".repeat(100) + "\""), "拒绝了合法 100 字符编号");
    }

    private Map<String, String> runCheck() throws Exception {
        Assumptions.assumeTrue(System.getProperty("os.name", "").toLowerCase().contains("mac"), "外壳只在 macOS 上编译");
        Assumptions.assumeFalse(Boolean.getBoolean("zhiqu.skipSwiftTests"), "按 -Dzhiqu.skipSwiftTests=true 跳过");
        if (!new File("/usr/bin/swiftc").canExecute()) {
            fail("这台 Mac 上没有 swiftc（xcode-select --install），本机代码助手验不了；确实要跳过就加 -Dzhiqu.skipSwiftTests=true");
        }
        String node = absoluteNode();
        startGateway();
        Path src = Files.createDirectories(tmp.resolve("src"));
        Files.copy(Path.of("src/test/resources/swift/local-agent-check.swift"), src.resolve("main.swift"));
        for (String f : new String[]{"LocalAgent.swift", "PageView.swift", "Server.swift", "MiniPanel.swift"}) {
            Files.copy(SHELL.resolve(f), src.resolve(f));
        }
        Path bin = tmp.resolve("check");
        DesktopPageViewTest.run(600, "/usr/bin/swiftc", "-O", "-framework", "AppKit", "-framework", "WebKit", "-framework", "UserNotifications",
                "-o", bin.toString(), src.resolve("main.swift").toString(), src.resolve("LocalAgent.swift").toString(),
                src.resolve("PageView.swift").toString(), src.resolve("Server.swift").toString(), src.resolve("MiniPanel.swift").toString());
        Path work = Files.createDirectories(tmp.resolve("work"));
        Path fixtureHome = Files.createDirectories(work.resolve("home")).toRealPath();
        Path host = Path.of("../zhiqu-cli/src/host/code-host.js").toRealPath();
        // LocalHistory 的默认参数来自 NSHomeDirectory，而不来自 LocalAgent.Config.home。
        // 进程启动前同时隔离 Foundation 与 POSIX HOME，不能读取运行测试者的真实历史。
        Path log = tmp.resolve("isolated-local-agent.log");
        ProcessBuilder pb = new ProcessBuilder(bin.toString(), work.toString(), node, host.toString(),
                "http://127.0.0.1:" + server.getAddress().getPort(), TOKEN)
                .redirectErrorStream(true).redirectOutput(log.toFile());
        pb.environment().put("HOME", fixtureHome.toString());
        pb.environment().put("CFFIXED_USER_HOME", fixtureHome.toString());
        Process check = pb.start();
        check.getOutputStream().close();
        if (!check.waitFor(150, TimeUnit.SECONDS)) {
            check.destroyForcibly().waitFor(10, TimeUnit.SECONDS);
            fail("隔离的桌面检查程序超时：\n" + Files.readString(log));
        }
        String text = Files.readString(log, StandardCharsets.UTF_8);
        assertEquals(0, check.exitValue(), () -> "隔离的桌面检查程序失败：\n" + text);
        Map<String, String> map = new HashMap<>();
        for (String line : text.split("\n")) {
            int eq = line.indexOf('=');
            if (eq > 0) map.put(line.substring(0, eq), line.substring(eq + 1));
        }
        assertEquals("true", map.get("done"), "检查程序没有走完：\n" + text);
        return map;
    }

    /** LocalAgent 要绝对路径（Process 的 executableURL）；NodeRunner 找到的可能只是 PATH 上的 "node" */
    private static String absoluteNode() {
        String node = NodeRunner.findNode();
        if (node == null) fail("找不到 node（本机代码助手的宿主要它跑）；用 -Dzhiqu.nodePath=<绝对路径> 指位置");
        if (node.contains("/")) return Path.of(node).toAbsolutePath().toString();
        for (String dir : System.getenv().getOrDefault("PATH", "").split(File.pathSeparator)) {
            File f = new File(dir, node);
            if (f.canExecute()) return f.getAbsolutePath();
        }
        fail("PATH 上的 node 找不到绝对路径");
        return null;
    }

    /** 假网关：照 HarnessController 的回包。模型按用户那句话里的记号回：A-RUN 一轮三步、HANG 一直不回、BRIDGE 一句话 */
    private void startGateway() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setExecutor(Executors.newCachedThreadPool());
        server.createContext("/", this::handle);
        server.start();
    }

    private void handle(HttpExchange ex) throws IOException {
        String body = new String(ex.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
        String path = ex.getRequestURI().getPath();
        String auth = ex.getRequestHeaders().getFirst("Authorization");
        seen.add(new String[]{ex.getRequestMethod(), path, auth == null ? "" : auth, body});
        if (path.startsWith("/desktop-local-check/")) {
            String page = path.substring("/desktop-local-check/".length());
            // 用真实 ES 模块运行面板。只提供页面直接引用的本地依赖。
            if (List.of("ai/diff.js", "ai/files-util.js", "ai/folder-util.js").contains(page)) {
                reply(ex, 200, "application/javascript; charset=utf-8",
                        Files.readString(Path.of("src/main/resources/static/assets/pages").resolve(page)));
                return;
            }
            if ("native-ui.js".equals(page)) {
                String module = Files.readString(Path.of("src/main/resources/static/assets/pages/ai-assistant.js"))
                        + """
                        ;webkit.messageHandlers.t.postMessage('nativeModuleLoaded');
                        const say = s => webkit.messageHandlers.t.postMessage(s);
                        window.addEventListener('zq-local', e => say('nativeEvent:' + JSON.stringify(e.detail)));
                        const escapeHtml = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
                        bind({ state: { user: { id: 1 }, notebookId: 5, messages: [] }, $: s => document.querySelector(s), esc: escapeHtml,
                          icon: () => '', nowMs: Date.now, requestError: m => new Error(m), drafts: { clearIf: () => {} } });
                        bindDecisionPanel();
                        renderAiMessages = () => {};
                        async function startNativeDecision(folder, token) {
                          const assistant = { role: 'assistant', content: '', status: 'STREAMING', steps: { steps: [] } };
                          const st = { nb: 5, assistant, user: null, desktopInfo: {}, sameNb: () => true };
                          const reply = await localCall({ action: 'run', clientRunId: 'local-native-ui', folder, message: 'DECIDE-UI',
                            level: 'READ', model: 7, token, userDecision: true });
                          st.runId = reply.runId;
                          const result = await waitLocal(reply.runId, assistant, st.sameNb, reply.timeoutMs, st);
                          say('nativeResult:' + JSON.stringify(result));
                          say('nativePanelHidden:' + document.querySelector('#zq-decision').hidden);
                        }
                        Object.assign(window, { say, startNativeDecision });
                        say('nativeReady');
                        """;
                reply(ex, 200, "application/javascript; charset=utf-8", module);
                return;
            }
            if ("native-ui".equals(page)) {
                String html = """
                        <!doctype html><html><body><div id="zq-messages"></div><div id="zq-decision" hidden></div>
                        <script>window.addEventListener('error', e => webkit.messageHandlers.t.postMessage('nativeError:' + e.message + ':' + e.filename + ':' + e.lineno), true);</script>
                        <script type="module" src="/desktop-local-check/native-ui.js"></script></body></html>
                        """;
                reply(ex, 200, "text/html; charset=utf-8", html);
                return;
            }
            String html = """
                    <!doctype html><html><body><script>
                    const say = s => webkit.messageHandlers.t.postMessage(s);
                    async function call(tag, body) {
                      try { say(tag + ':ok:' + JSON.stringify(await webkit.messageHandlers.zqLocal.postMessage(body))); }
                      catch (e) { say(tag + ':err:' + (e && e.message || e)); }
                    }
                    window.addEventListener('zq-local', e => say('ev:' + JSON.stringify(e.detail)));
                    %s
                    say('doc:%s');
                    </script><iframe srcdoc="<script>webkit.messageHandlers.zqLocal.postMessage({action:'resume',runId:'local-navigation'}).then(r=>webkit.messageHandlers.t.postMessage('snapshotFrame:ok'),e=>webkit.messageHandlers.t.postMessage('snapshotFrame:err:' + e.message));</script>"></iframe>
                    <iframe srcdoc="<script>webkit.messageHandlers.zqLocal.postMessage({action:'ack',runId:'local-navigation'}).then(r=>webkit.messageHandlers.t.postMessage('snapshotAckFrame:ok'),e=>webkit.messageHandlers.t.postMessage('snapshotAckFrame:err:' + e.message));</script>"></iframe>
                    </body></html>
                    """.formatted("original".equals(page) ? "window.oldDocument = true;" : "", page);
            reply(ex, 200, "text/html; charset=utf-8", html);
            return;
        }
        if (!("Bearer " + TOKEN).equals(auth)) {
            reply(ex, 401, "application/json", "{\"code\":401,\"message\":\"未登录\"}");
            return;
        }
        switch (path) {
            case "/api/harness/models" -> reply(ex, 200, "application/json",
                    "{\"code\":200,\"data\":{\"models\":[{\"id\":7,\"label\":\"m\",\"modelName\":\"m\",\"toolCalling\":true,\"effectiveContextWindow\":100000}],\"defaultModelId\":7}}");
            case "/api/harness/tools" -> reply(ex, 200, "application/json", "{\"code\":200,\"data\":[]}");
            case "/api/harness/model/stream" -> stream(ex, body);
            default -> reply(ex, 404, "application/json", "{\"code\":404}");
        }
    }

    private void stream(HttpExchange ex, String body) throws IOException {
        JsonNode req = JSON.readTree(body);
        int round = 0;
        for (JsonNode m : req.path("messages")) if ("tool".equals(m.path("role").asText())) round++;
        String home = tmp.resolve("work/home").toString();
        String reply;
        // 记号只认用户最后说的那一句（第一百三十八轮）：上一轮没做完时，下一轮开头会带上状态卡，里面有上一轮用户说过的话 ——
        // 在整个请求体里找记号的话，被叫停的 HANG 那一轮会把后面每一轮都带成「一直不回」
        String said = "";
        for (JsonNode m : req.path("messages")) {
            String text = m.path("content").isTextual() ? m.path("content").asText() : "";
            if ("user".equals(m.path("role").asText()) && !text.startsWith("（") && !text.startsWith("【")) said = text;
        }
        if (said.contains("HANG")) {
            ex.getResponseHeaders().set("Content-Type", "text/event-stream");
            ex.sendResponseHeaders(200, 0);
            ex.getResponseBody().flush();
            Files.writeString(tmp.resolve("work/hang-ready"), "ready");
            try {
                release.await(60, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            ex.close();
            return;
        } else if (said.contains("A-RUN") && round == 0) {
            reply = call("shell", Map.of("command", "cat " + home + "/secret.txt; echo rc=$?"));
        } else if (said.contains("A-RUN") && round == 1) {
            reply = call("write_file", Map.of("path", "new.txt", "content", "draft-content\n"));
        } else if (said.contains("A-RUN")) {
            reply = text("A 做完了");
        } else if (said.contains("DECIDE-") && round == 0) {
            reply = call("ask_user", Map.of("questions", List.of(
                    Map.of("header", "实现", "question", "采用哪种实现", "allowOther", false, "options", List.of(
                            Map.of("label", "保留现有", "description", "非推荐项"),
                            Map.of("label", "重写", "recommended", true))),
                    Map.of("header", "验证", "question", "怎样验证", "allowOther", true, "options", List.of(
                            Map.of("label", "命令行", "recommended", true),
                            Map.of("label", "应用"))))));
        } else if (said.contains("DECIDE-") && body.contains("保留现有") && body.contains("其他输入：用真 WebKit 验证")) {
            reply = text("收到本机决定");
        } else if (said.contains("DECIDE-")) {
            reply = text("没有收到本机决定");
        } else if (said.contains("STEER-RUN") && body.contains("STEER-ADD")) {
            // 中途补充（第一百五十三轮）：补的那句进了这次请求
            reply = text("读到补充：STEER-ADD");
        } else if (said.contains("AUTORUN") && round == 0) {
            reply = call("write_file", Map.of("path", "auto.txt", "content", "auto-direct\n"));
        } else if (said.contains("AUTORUN")) {
            reply = text("自动写好了");
        } else if (said.contains("STEER-RUN")) {
            // 第一次调用停 2.5 秒：外壳在这时候把补充交给宿主
            try {
                Thread.sleep(2500);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            reply = text("先说一句");
        } else {
            reply = text("桥那边好了");
        }
        String start = "event:start\ndata:{\"contextWindow\":100000,\"droppedMessages\":0,\"elidedToolOutputs\":0}\n\n";
        reply(ex, 200, "text/event-stream", start + "event:done\ndata:" + reply + "\n\n");
    }

    private static String call(String name, Map<String, Object> args) throws IOException {
        Map<String, Object> fn = Map.of("name", name, "arguments", JSON.writeValueAsString(args));
        Map<String, Object> message = Map.of("role", "assistant", "content", "", "tool_calls", List.of(Map.of("id", "c" + name, "type", "function", "function", fn)));
        return JSON.writeValueAsString(Map.of("message", message, "finishReason", "tool_calls", "maxTokens", 16000,
                "usage", Map.of("promptTokens", 100, "completionTokens", 7, "cachedTokens", 0, "estimated", false)));
    }

    private static String text(String content) throws IOException {
        return JSON.writeValueAsString(Map.of("message", Map.of("role", "assistant", "content", content), "finishReason", "stop", "maxTokens", 16000,
                "usage", Map.of("promptTokens", 100, "completionTokens", 7, "cachedTokens", 0, "estimated", false)));
    }

    private static void reply(HttpExchange ex, int status, String type, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", type);
        ex.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = ex.getResponseBody()) {
            os.write(bytes);
        }
    }
}
