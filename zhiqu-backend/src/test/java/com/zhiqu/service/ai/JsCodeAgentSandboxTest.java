package com.zhiqu.service.ai;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import com.zhiqu.NodeRunner;
import com.zhiqu.entity.AiModelConfig;
import com.zhiqu.service.harness.HarnessModelGateway;
import com.zhiqu.service.workspace.WorkspaceExecutor;
import com.zhiqu.service.workspace.HostedShellGate;
import com.zhiqu.service.workspace.SingleAccountRegistry;
import com.zhiqu.service.workspace.WorkspaceRegistry;
import com.zhiqu.service.workspace.WorkspaceProperties;
import com.zhiqu.service.workspace.WorkspaceService;
import com.zhiqu.service.workspace.WorkspaceSettingsStore;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.ObjectProvider;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * 网页代码模式的系统沙箱（第一百零九轮，用户：「网页代码模式也要给系统沙箱，两者要一致」）。
 * 真起 node、真跑命令行那一份循环、真的 WorkspaceExecutor、真的系统沙箱，只有模型是假的。断言落在磁盘上和命令的输出里。
 * 沙箱的边界本身在 zhiqu-cli/test/sandbox.test.js；这里看后端按档位接得对不对。
 */
class JsCodeAgentSandboxTest {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final Path CLI_DIR = Path.of("../zhiqu-cli").toAbsolutePath().normalize();
    private static final Path FAKE_HOST = Path.of("src/test/resources/js/fake-code-host").toAbsolutePath();

    @TempDir Path rootTemp;
    @TempDir Path homeTemp;
    private Path root;
    private Path home;
    private String node;
    private final HarnessModelGateway gateway = mock(HarnessModelGateway.class);
    private final List<Map<String, Object>> bodies = new ArrayList<>();
    private final List<Map<String, Object>> notes = new ArrayList<>();
    private final AiModelConfig config = new AiModelConfig();

    @BeforeEach
    void setUp() throws Exception {
        node = NodeRunner.findNode();
        assumeTrue(node != null || !Boolean.getBoolean("zhiqu.skipNodeTests"), "显式跳过了 node 判据");
        assertNotNull(node, "找不到 node：这几条判据没有跑 —— 这不是通过");
        root = rootTemp.toRealPath();
        home = homeTemp.toRealPath();
        Files.createDirectories(home.resolve(".ssh"));
        Files.writeString(home.resolve(".ssh/id_rsa"), "SECRET-KEY");
        Files.writeString(root.resolve("a.txt"), "原文\n");
        config.setId(42L);
        config.setModelName("deepseek-v4-pro");
        config.setContextWindowTokens(1_000_000);
    }

    private String network = "off";

    private JsCodeAgent agent(String mode, String profile, Path cliDir, List<Map<String, Object>> replies) {
        WorkspaceProperties props = new WorkspaceProperties();
        props.setSandboxNetwork(network);
        props.setMode(mode);
        props.setRoot(root.toString());
        WorkspaceService service = new WorkspaceService(props, new WorkspaceSettingsStore(home.resolve("state-" + bodies.size() + ".json").toString(), JSON), "127.0.0.1");
        WorkspaceExecutor executor = new WorkspaceExecutor(props, service, profile);
        int[] n = {0};
        doAnswer(inv -> {
            @SuppressWarnings("unchecked")
            Map<String, Object> body = (Map<String, Object>) inv.getArgument(1);
            bodies.add(new LinkedHashMap<>(body));
            HarnessModelGateway.Sink sink = inv.getArgument(2);
            sink.event("start", Map.of("contextWindow", 1_000_000));
            sink.event("done", replies.get(Math.min(n[0]++, replies.size() - 1)));
            return null;
        }).when(gateway).stream(eq(7L), any(), any(), eq(false));
        @SuppressWarnings("unchecked")
        ObjectProvider<HarnessModelGateway> provider = mock(ObjectProvider.class);
        when(provider.getObject()).thenReturn(gateway);
        JsCodeAgent js = new JsCodeAgent(provider, new SingleAccountRegistry(service, executor), props, JSON, node, cliDir.toString());
        js.useSandboxHome(home.toString());
        return js;
    }

    // ── 服务器上（第一百一十七轮）：接错了就会走普通沙箱，而普通沙箱的根目录是整个系统 ─────────

    private JsCodeAgent hostedAgent(List<Map<String, Object>> replies) {
        return hostedAgent("EXEC", replies);
    }

    private JsCodeAgent hostedAgent(String mode, List<Map<String, Object>> replies) {
        WorkspaceProperties props = new WorkspaceProperties();
        props.setMode(mode);
        props.setRoot(root.toString());
        WorkspaceService service = new WorkspaceService(props, new WorkspaceSettingsStore(home.resolve("state-hosted.json").toString(), JSON), "127.0.0.1");
        WorkspaceExecutor executor = new WorkspaceExecutor(props, service, "prod", new HostedShellGate(1, 100), 7L);
        int[] n = {0};
        doAnswer(inv -> {
            @SuppressWarnings("unchecked")
            Map<String, Object> body = (Map<String, Object>) inv.getArgument(1);
            bodies.add(new LinkedHashMap<>(body));
            HarnessModelGateway.Sink sink = inv.getArgument(2);
            sink.event("start", Map.of("contextWindow", 1_000_000));
            sink.event("done", replies.get(Math.min(n[0]++, replies.size() - 1)));
            return null;
        }).when(gateway).stream(eq(7L), any(), any(), eq(false));
        @SuppressWarnings("unchecked")
        ObjectProvider<HarnessModelGateway> provider = mock(ObjectProvider.class);
        when(provider.getObject()).thenReturn(gateway);
        // 服务器上永远是生成到产物：照真实的给
        WorkspaceRegistry registry = mock(WorkspaceRegistry.class);
        when(registry.target(7L, null)).thenReturn(new WorkspaceRegistry.CodeTarget(service, executor, true));
        JsCodeAgent js = new JsCodeAgent(provider, registry, props, JSON, node, CLI_DIR.toString());
        js.useSandboxHome(home.toString());
        return js;
    }

    /** canExec 是 CodeWorkspaceAgent 问 executor.enabled() 得来的：服务器上是 false（白名单不在沙箱里） */
    private void runHosted(JsCodeAgent js) {
        assertNotNull(js.run(config, 7L, "干活", List.of(), true, false, CodeLoopBudget.forRequest(true), ContextBudget.DEFAULT, notes::add, null, "OFF"), "起不来了：" + notes);
    }

    @SuppressWarnings("unchecked")
    private static List<String> offered(Map<String, Object> body) {
        return ((List<Map<String, Object>>) body.get("tools")).stream()
                .map(t -> String.valueOf(((Map<String, Object>) t.get("function")).get("name"))).toList();
    }

    @Test
    @DisplayName("服务器：探测问的是最小环境那一份。macOS 上没有 bubblewrap：探测说没有、不给 shell，绝不退回本机那份")
    void 服务器上的探测和工具() throws Exception {
        boolean mac = System.getProperty("os.name", "").toLowerCase().contains("mac");
        JsCodeAgent asked = hostedAgent(List.of(text("好")));
        boolean hostedBox = asked.sandboxAvailable(asked.nodeBinary(), asked.hostScript(), true);
        if (mac) {
            assertFalse(hostedBox, "macOS 上不该有服务器那份沙箱：多半是探测没把 hosted 传过去");
        }
        // 探测结果是记住的：换一个没问过的，看 run 自己问的是哪一份
        JsCodeAgent js = hostedAgent(List.of(text("好")));
        runHosted(js);
        List<String> tools = offered(bodies.get(0));
        assertFalse(tools.contains("run_command"), "白名单不在沙箱里，服务器上不能给：" + tools);
        if (mac) {
            assertFalse(tools.contains("shell"), "探测说没有就不给 shell：" + tools);
        }
    }

    @Test
    @DisplayName("第一百一十九轮：服务器上 auto 档的命令能写工作区，manual、plan 只读。生产 profile 下 canExec 恒为假（真服务器上 python3 main.py > out.txt 报只读才查出来）")
    void 服务器上按档位定能不能写() throws Exception {
        for (String[] c : new String[][]{{"EXEC", "能写"}, {"WRITE", "只读"}}) {
            bodies.clear();
            JsCodeAgent js = hostedAgent(c[0], List.of(text("好")));
            js.assumeSandbox(true);
            // 和真的一样：canWrite 为真，canExec 为假（WorkspaceExecutor.enabled() 在生产 profile 下恒为假）
            runHosted(js);
            String system = String.valueOf(((List<?>) bodies.get(0).get("messages")).get(0));
            assertTrue(system.contains("服务器上的隔离环境"), system);
            assertEquals("只读".equals(c[1]), system.contains("工作区只读"), c[0] + " 档应当" + c[1] + "：" + system);
        }
    }

    @Test
    @DisplayName("服务器：模型拿到的说法是服务器那份（断网、60 秒、不能后台），没有后台的工具；问怎么起时也要说 hosted")
    void 服务器上的说明和起法() throws Exception {
        JsCodeAgent js = hostedAgent(List.of(text("好")));
        js.assumeSandbox(true);
        runHosted(js);
        List<String> tools = offered(bodies.get(0));
        assertTrue(tools.contains("shell"), tools.toString());
        assertFalse(tools.contains("shell_output") || tools.contains("shell_stop"), "服务器上没有后台命令：" + tools);
        String system = String.valueOf(((List<?>) bodies.get(0).get("messages")).get(0));
        assertTrue(system.contains("服务器上的隔离环境") && system.contains("60 秒"), system);

        WorkspaceExecutor.SandboxRequest request = new WorkspaceExecutor.SandboxRequest("true", root, root, true, "on", home, true);
        if (System.getProperty("os.name", "").toLowerCase().contains("mac")) {
            // 没有 bubblewrap：起不来就是不跑，不能拿本机那份凑数
            com.zhiqu.common.BusinessException e = org.junit.jupiter.api.Assertions.assertThrows(com.zhiqu.common.BusinessException.class,
                    () -> js.sandboxLaunch(js.nodeBinary(), js.hostScript(), request));
            assertTrue(e.getMessage().contains("沙箱"), e.getMessage());
        } else {
            WorkspaceExecutor.Launch launch;
            try {
                launch = js.sandboxLaunch(js.nodeBinary(), js.hostScript(), request);
            } catch (com.zhiqu.common.BusinessException e) {
                return;   // 没装 bubblewrap 的 Linux：一样是不跑
            }
            // bwrap 的参数在文件里（--args，第一百一十九轮）：命令行上不能有真路径，1 号进程是 bwrap，里面读得到
            assertTrue(launch.args().stream().anyMatch(x -> x.contains("--args 3")) && !launch.args().contains("--unshare-net"), launch.args().toString());
        }
    }

    @Test
    @DisplayName("第一百一十八轮：/review 的 git 在宿主里跑，沙箱挡的要是真的家目录（宿主的 HOME 只是临时目录）：工作区盖住家目录时 ~/.ssh 也读不到")
    void review的git挡真的家目录() throws Exception {
        // 工作区盖住家目录是唯一看得出差别的情况：工作区放开读，~/.ssh 这些靠后面再挡一遍
        Path covered = root.resolve("myhome");
        Files.createDirectories(covered.resolve(".ssh"));
        Files.writeString(covered.resolve(".ssh/ignore-me"), "*.py\nmyhome/\n");   // 读得到的话，下面这个新文件就从审查里消失了
        for (String[] args : List.of(new String[]{"init", "-q"}, new String[]{"config", "core.excludesFile", covered.resolve(".ssh/ignore-me").toString()})) {
            List<String> command = new java.util.ArrayList<>(List.of("git"));
            command.addAll(List.of(args));
            Process p = new ProcessBuilder(command).directory(root.toFile()).redirectErrorStream(true).start();
            p.getInputStream().readAllBytes();
            assertEquals(0, p.waitFor());
        }
        Files.delete(root.resolve("a.txt"));
        Files.writeString(root.resolve("new.py"), "x = 1\n");
        JsCodeAgent js = agent("READ", "dev", CLI_DIR, List.of(text("{\"summary\":\"看到了新文件。\",\"findings\":[]}")));
        needSandbox(js);
        js.useSandboxHome(covered.toString());
        CodeWorkspaceAgent.Result r = js.run(config, 7L, "/review", List.of(), false, false, CodeLoopBudget.forRequest(true), ContextBudget.DEFAULT,
                notes::add, null, "OFF", null, "review");
        assertNotNull(r, "起不来了：" + notes);
        assertTrue(r.context().contains("看到了新文件"), "new.py 不见了：沙箱没挡住真的家目录。" + r.context());
    }

    /** 跳过要写明：macOS 一定有 sandbox-exec，探测说没有是探测坏了，不能和通过长得一样。别的平台、写了 -Dzhiqu.skipSandboxTests=true 才跳 */
    private void needSandbox(JsCodeAgent js) throws Exception {
        boolean available = js.sandboxAvailable(js.nodeBinary(), js.hostScript());
        if (System.getProperty("os.name", "").toLowerCase().contains("mac") && !Boolean.getBoolean("zhiqu.skipSandboxTests")) {
            assertTrue(available, "macOS 上探测不到系统沙箱：检查 sandbox-launch.js / detectSandbox（真跑在另一层沙箱里写 -Dzhiqu.skipSandboxTests=true）");
        }
        assumeTrue(available, "这台机器没有系统沙箱：这几条判据没有跑");
    }

    private CodeWorkspaceAgent.Result run(JsCodeAgent js, boolean canWrite, boolean canExec) {
        CodeWorkspaceAgent.Result r = js.run(config, 7L, "干活", List.of(), canWrite, canExec, CodeLoopBudget.forRequest(true), ContextBudget.DEFAULT, notes::add);
        assertNotNull(r, "起不来了：" + notes);
        return r;
    }

    private static Map<String, Object> shell(String command) throws Exception {
        String args = JSON.writeValueAsString(Map.of("command", command));
        return Map.of("message", Map.of("role", "assistant", "content", "", "tool_calls",
                        List.of(Map.of("id", "c1", "type", "function", "function", Map.of("name", "shell", "arguments", args)))),
                "finishReason", "tool_calls", "maxTokens", 16384, "usage", Map.of("promptTokens", 100, "completionTokens", 5, "estimated", false));
    }

    private static Map<String, Object> text(String content) {
        return Map.of("message", Map.of("role", "assistant", "content", content), "finishReason", "stop", "maxTokens", 16384,
                "usage", Map.of("promptTokens", 100, "completionTokens", 5, "estimated", false));
    }

    @SuppressWarnings("unchecked")
    private List<String> toolsOffered() {
        List<Map<String, Object>> tools = (List<Map<String, Object>>) bodies.get(0).get("tools");
        return tools.stream().map(t -> String.valueOf(((Map<String, Object>) t.get("function")).get("name"))).toList();
    }

    /** 第二次请模型时，历史里的工具结果 */
    @SuppressWarnings("unchecked")
    private String toolOutput() {
        List<Map<String, Object>> messages = (List<Map<String, Object>>) bodies.get(bodies.size() - 1).get("messages");
        StringBuilder out = new StringBuilder();
        for (Map<String, Object> m : messages) {
            if ("tool".equals(m.get("role"))) {
                out.append(m.get("content")).append('\n');
            }
        }
        return out.toString();
    }

    @Test
    @DisplayName("auto 档（用户定的「和命令行完全一样」）：给 shell 不给 run_command，直接写得了工作区；写不出去、读不到家目录")
    void auto档() throws Exception {
        Path outside = home.resolve("escaped.txt");
        // 假家目录下的工具链读得到、旁边的凭据读不到：证明后端把「真家目录」传给了沙箱实现
        Files.createDirectories(home.resolve(".m2/repository"));
        Files.writeString(home.resolve(".m2/repository/dep.txt"), "依赖缓存");
        Files.writeString(home.resolve(".m2/settings.xml"), "SECRET-MAVEN");
        JsCodeAgent js = agent("EXEC", "", CLI_DIR, List.of(
                shell("echo 写了 > b.txt; cat b.txt | tr -d x; echo y > " + outside + "; cat " + home.resolve(".ssh/id_rsa")
                        + "; cat " + home.resolve(".m2/repository/dep.txt") + "; cat " + home.resolve(".m2/settings.xml") + "; echo done"),
                text("好了")));
        needSandbox(js);
        CodeWorkspaceAgent.Result r = run(js, true, true);
        assertTrue(toolsOffered().contains("shell"), toolsOffered().toString());
        assertFalse(toolsOffered().contains("run_command"), "下发的和能执行的要同一份");
        assertEquals("写了\n", Files.readString(root.resolve("b.txt")), "auto 档 shell 直接落盘：" + notes);
        String out = toolOutput();
        assertTrue(out.contains("done"), out);
        assertFalse(Files.exists(outside), "写到工作区外了");
        assertFalse(out.contains("SECRET"), "读到家目录的密钥了：" + out);
        assertTrue(out.contains("依赖缓存"), "家目录下的依赖缓存要读得到：" + out);
        assertTrue(r.drafts().isEmpty(), "shell 写的不经过草稿");
    }

    @Test
    @DisplayName("后台进程随命令结束，输出不丢，和命令行一样（网页原来把它留在外面接着跑）")
    void 后台进程() throws Exception {
        String marker = "zqbg_" + java.util.UUID.randomUUID().toString().replace("-", "");
        JsCodeAgent js = agent("EXEC", "", CLI_DIR, List.of(shell("sh -c 'sleep 25' " + marker + " & echo $! > pid; echo started-bg"), text("好了")));
        needSandbox(js);
        long t0 = System.currentTimeMillis();
        run(js, true, true);
        assertTrue(System.currentTimeMillis() - t0 < 8000, "跟着等了后台进程");
        assertTrue(toolOutput().contains("started-bg"), "输出丢了：" + toolOutput());
        // Linux bwrap 使用独立 PID 命名空间，容器内 PID（如 2）会与宿主机 kthreadd 冲突，按宿主机唯一命令行标记检测更准确
        assertTrue(awaitNoProcessMatching(marker), "后台进程还活着");
    }

    private static Map<String, Object> tool(String name, Map<String, Object> args) throws Exception {
        return Map.of("message", Map.of("role", "assistant", "content", "", "tool_calls",
                        List.of(Map.of("id", "c" + name, "type", "function", "function", Map.of("name", name, "arguments", JSON.writeValueAsString(args))))),
                "finishReason", "tool_calls", "maxTokens", 16384, "usage", Map.of("promptTokens", 100, "completionTokens", 5, "estimated", false));
    }

    @SuppressWarnings("unchecked")
    private List<String> toolOutputs() {
        List<Map<String, Object>> messages = (List<Map<String, Object>>) bodies.get(bodies.size() - 1).get("messages");
        return messages.stream().filter(m -> "tool".equals(m.get("role"))).map(m -> String.valueOf(m.get("content"))).toList();
    }

    @Test
    @DisplayName("后台命令（和命令行同一套）：起、看、停；还关在沙箱里；一轮结束全部收掉；同时最多 4 个；没给 shell 时看不了")
    void 后台命令() throws Exception {
        String stopMark = "zqstop_" + java.util.UUID.randomUUID().toString().replace("-", "");
        String leftMark = "zqleft_" + java.util.UUID.randomUUID().toString().replace("-", "");
        JsCodeAgent js = agent("EXEC", "", CLI_DIR, List.of(
                tool("shell", Map.of("command", "echo 起来了; echo y > " + home.resolve("escaped-job.txt") + "; sh -c 'sleep 100' " + stopMark, "background", true)),
                tool("shell_output", Map.of("id", "job-1")),
                tool("shell_stop", Map.of("id", "job-1")),
                tool("shell_output", Map.of("id", "job-9")),
                tool("shell", Map.of("command", "sh -c 'sleep 100' " + leftMark, "background", true)),
                tool("shell", Map.of("command", "sleep 100", "background", true)),
                tool("shell", Map.of("command", "sleep 100", "background", true)),
                tool("shell", Map.of("command", "sleep 100", "background", true)),
                tool("shell", Map.of("command", "sleep 100", "background", true)),
                text("好了")));
        needSandbox(js);
        run(js, true, true);
        List<String> out = toolOutputs();
        assertTrue(out.get(0).contains("job-1：还在跑") && out.get(0).contains("起来了"), out.get(0));
        assertFalse(Files.exists(home.resolve("escaped-job.txt")), "后台命令写到工作区外了");
        assertTrue(out.get(1).contains("job-1：还在跑"), out.get(1));
        assertTrue(out.get(2).contains("已停止 job-1：已结束"), out.get(2));
        assertTrue(out.get(3).contains("没有 job-9"), out.get(3));
        assertTrue(out.get(7).contains("还在跑"), "停掉的不占名额：第 4 个在跑的要起得来：" + out.get(7));
        assertTrue(out.get(8).contains("已经有 4 个命令在跑了"), "同时最多 4 个：" + out.get(8));
        assertTrue(awaitNoProcessMatching(stopMark), "shell_stop 之后进程还活着");
        assertTrue(awaitNoProcessMatching(leftMark), "这一轮结束了，后台命令还活着（网页没有 /ps，留着就没人管了）");
    }

    @Test
    @DisplayName("起过后台命令也算跑过命令：判过题才给的工具（记薄弱点）要下发，后端执行时也知道跑过")
    void 后台命令也算跑过() throws Exception {
        JsCodeAgent js = agent("EXEC", "", CLI_DIR, List.of(
                tool("shell", Map.of("command", "echo ok", "background", true)),
                tool("after_run_tool", Map.of()),
                text("好了")));
        needSandbox(js);
        boolean[] seen = {false};
        JsCodeAgent.RemoteTools remote = new JsCodeAgent.RemoteTools() {
            @Override public List<Map<String, Object>> always() { return List.of(); }
            @Override public List<Map<String, Object>> afterRun() {
                return List.of(Map.of("type", "function", "function", Map.of("name", "after_run_tool", "description", "x", "parameters", Map.of("type", "object", "properties", Map.of()))));
            }
            @Override public String call(String name, String argsJson, boolean ranCommand) {
                seen[0] = ranCommand;
                return "ok";
            }
        };
        js.run(config, 7L, "干活", List.of(), true, true, CodeLoopBudget.forRequest(true), ContextBudget.DEFAULT, notes::add, remote);
        assertTrue(seen[0], "后端不知道跑过命令：" + toolOutput());
    }

    @Test
    @DisplayName("前台时限：模型给的传到后端；到点结束")
    void 前台时限() throws Exception {
        JsCodeAgent js = agent("EXEC", "", CLI_DIR, List.of(tool("shell", Map.of("command", "sleep 30", "timeout_seconds", 1)), text("好了")));
        needSandbox(js);
        long t0 = System.currentTimeMillis();
        run(js, true, true);
        assertTrue(System.currentTimeMillis() - t0 < 10_000, "没听模型给的时限");
        assertTrue(toolOutput().contains("超时"), toolOutput());
        assertEquals(60_000L, JsCodeAgent.jobWait(99_999_999L), "子进程说等多久不全算数：后端的线程在这里等着");
        assertEquals(0L, JsCodeAgent.jobWait(-5));
    }

    private static boolean awaitNoProcessMatching(String marker) throws InterruptedException {
        for (int i = 0; i < 80; i++) {
            boolean found = ProcessHandle.allProcesses().anyMatch(p ->
                    p.info().commandLine().map(cmd -> cmd.contains(marker)).orElse(false));
            if (!found) {
                return true;
            }
            Thread.sleep(50);
        }
        return false;
    }

    @Test
    @DisplayName("断网：本机的服务也连不上（本机的数据库、Docker 都在本机）；认不出的配置按断网算；管理员配了 local 才连得上（和命令行一个意思）")
    void 断网() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", ex -> {
            byte[] b = "CONNECTED".getBytes(StandardCharsets.UTF_8);
            ex.sendResponseHeaders(200, b.length);
            ex.getResponseBody().write(b);
            ex.close();
        });
        server.start();
        try {
            String curl = "curl -s -m 5 http://127.0.0.1:" + server.getAddress().getPort() + "/; echo \"curl=$?\"";
            for (String value : List.of("off", "乱写的")) {
                bodies.clear();
                network = value;
                JsCodeAgent js = agent("EXEC", "", CLI_DIR, List.of(shell(curl), text("好了")));
                needSandbox(js);
                run(js, true, true);
                String out = toolOutput();
                assertTrue(out.contains("curl="), out);
                assertFalse(out.contains("CONNECTED"), value + "：连上本机的服务了：" + out);
            }
            bodies.clear();
            network = "local";
            JsCodeAgent open = agent("EXEC", "", CLI_DIR, List.of(shell(curl), text("好了")));
            run(open, true, true);
            assertTrue(toolOutput().contains("CONNECTED"), "配了 local 要连得上（对照）：" + toolOutput());
        } finally {
            server.stop(0);
        }
    }

    @Test
    @DisplayName("plan 档不再给 shell（第三百零五轮）；manual 档、auto 档没有写意图时给只读沙箱且写不了工作区")
    void 只读的档() throws Exception {
        bodies.clear();
        JsCodeAgent planJs = agent("READ", "", CLI_DIR, List.of(text("计划")));
        needSandbox(planJs);
        run(planJs, false, false);
        assertFalse(toolsOffered().contains("shell"), "READ/plan 档不再给 shell：" + toolsOffered());

        record Case(String mode, boolean canWrite, boolean canExec) { }
        for (Case c : List.of(new Case("WRITE", true, false), new Case("EXEC", false, true))) {
            bodies.clear();
            JsCodeAgent js = agent(c.mode(), "", CLI_DIR, List.of(shell("cat a.txt; echo 改了 > a.txt; echo x > c.txt; echo done"), text("好了")));
            needSandbox(js);
            run(js, c.canWrite(), c.canExec());
            assertTrue(toolsOffered().contains("shell"), c.mode() + " 档要给只读的 shell：" + toolsOffered());
            String out = toolOutput();
            assertTrue(out.contains("原文") && out.contains("done"), c.mode() + "：" + out);
            assertEquals("原文\n", Files.readString(root.resolve("a.txt")), c.mode() + " 档把工作区改了");
            assertFalse(Files.exists(root.resolve("c.txt")), c.mode() + " 档在工作区建了文件");
        }
    }

    @Test
    @DisplayName("生产 profile：没有 shell，子进程硬发也跑不了（生产一律不执行，这条不能绕）")
    void 生产不给() throws Exception {
        JsCodeAgent js = agent("EXEC", "prod", CLI_DIR, List.of(text("好了")));
        run(js, true, false);
        assertFalse(toolsOffered().contains("shell"), toolsOffered().toString());
        CodeWorkspaceAgent.Result hard = agent("EXEC", "prod", FAKE_HOST, List.of(text("好"))).run(config, 7L, "abuse-shell", List.of(), true, false,
                CodeLoopBudget.forRequest(true), ContextBudget.DEFAULT, notes::add);
        assertNotNull(hard);
        assertTrue(hard.context().contains("这一次不能跑命令"), hard.context());
        assertFalse(Files.exists(root.resolve("pwned.txt")));
    }

    @Test
    @DisplayName("下发的和能执行的同一份清单：给了 shell，子进程硬发白名单命令回拒绝；循环里模型调 run_command 也不执行")
    void 硬发不在清单里的() throws Exception {
        JsCodeAgent fake = agent("EXEC", "", FAKE_HOST, List.of(text("好")));
        fake.assumeSandbox(true);
        CodeWorkspaceAgent.Result hard = fake.run(config, 7L, "abuse", List.of(), true, true,
                CodeLoopBudget.forRequest(true), ContextBudget.DEFAULT, notes::add);
        assertNotNull(hard);
        assertTrue(hard.context().contains("这一次不能跑命令"), "给了 shell 还接白名单命令：" + hard.context());

        bodies.clear();
        JsCodeAgent loop = agent("EXEC", "", CLI_DIR, List.of(
                Map.of("message", Map.of("role", "assistant", "content", "", "tool_calls",
                                List.of(Map.of("id", "c1", "type", "function", "function", Map.of("name", "run_command", "arguments", "{\"command\":\"node\",\"args\":[\"-v\"]}")))),
                        "finishReason", "tool_calls", "maxTokens", 16384, "usage", Map.of("promptTokens", 100, "completionTokens", 5, "estimated", false)),
                text("好了")));
        needSandbox(loop);
        run(loop, true, true);
        assertFalse(toolOutput().contains("退出码"), "run_command 不在清单里却跑了：" + toolOutput());
    }

    @Test
    @DisplayName("拿不到沙箱就不跑：探测算没有；探测说有、真跑时沙箱脚本没了，整条命令不跑，绝不退回不带沙箱地跑")
    void 拿不到沙箱不跑() throws Exception {
        JsCodeAgent js = agent("EXEC", "", FAKE_HOST, List.of(text("好")));
        assertFalse(js.sandboxAvailable(js.nodeBinary(), js.hostScript()), "这份假宿主旁边没有沙箱脚本：要算没有");
        // 探测说没有：不给 shell，硬发也挡在门口（不是跑到一半才发现沙箱起不来）
        CodeWorkspaceAgent.Result noBox = agent("EXEC", "", FAKE_HOST, List.of(text("好"))).run(config, 7L, "abuse-shell", List.of(), true, true,
                CodeLoopBudget.forRequest(true), ContextBudget.DEFAULT, notes::add);
        assertTrue(noBox.context().contains("这一次不能跑命令"), "探测说没有，还是给了 shell：" + noBox.context());
        JsCodeAgent stale = agent("EXEC", "", FAKE_HOST, List.of(text("好")));
        stale.assumeSandbox(true);
        CodeWorkspaceAgent.Result r = stale.run(config, 7L, "abuse-shell", List.of(), true, true,
                CodeLoopBudget.forRequest(true), ContextBudget.DEFAULT, notes::add);
        assertNotNull(r);
        assertTrue(r.context().contains("系统沙箱起不来"), r.context());
        assertFalse(Files.exists(root.resolve("pwned.txt")), "沙箱起不来还是跑了");
    }

    @Test
    @DisplayName("命令看不到后端的环境变量（AI 密钥、数据库密码都在那里）：只有沙箱实现给的那几个")
    void 环境干净() throws Exception {
        JsCodeAgent js = agent("EXEC", "", CLI_DIR, List.of(shell("env | cut -d= -f1; printf '\\nFIXED_PAGERS:%s:%s\\n' \"$GIT_PAGER\" \"$PAGER\""), text("好了")));
        needSandbox(js);
        run(js, true, true);
        List<String> names = List.of(toolOutput().split("\n"));
        assertTrue(names.contains("TMPDIR"), "对照：要看得到沙箱实现给的：" + names);
        java.util.Set<String> mayAppear = java.util.Set.of("PATH", "HOME", "LANG", "PWD", "SHLVL", "_", "OLDPWD", "TERM", "TMPDIR", "JAVA_HOME", "LC_ALL",
                "VIRTUAL_ENV", "CONDA_PREFIX", "GOROOT", "GOPATH", "GOMODCACHE", "CARGO_HOME", "RUSTUP_HOME", "PYENV_ROOT", "NVM_DIR", "SDKROOT", "DEVELOPER_DIR", "GIT_PAGER", "PAGER");
        // sandbox.js 主动写死 cat 以免分页器启动外部程序；这两项同名出现不能误判为继承后端值。
        assertTrue(toolOutput().contains("FIXED_PAGERS:cat:cat"), "分页器必须由沙箱固定为cat，不能继承宿主值");
        int checked = 0;
        for (String key : System.getenv().keySet()) {
            if (!mayAppear.contains(key)) {
                checked++;
                assertFalse(names.contains(key), "继承了后端的环境变量 " + key);
            }
        }
        assertTrue(checked > 0, "后端的环境里没有别的变量：这条什么都没看");
        // 发给沙箱脚本的也只有这些：AI 密钥、数据库密码不进它的 stdin
        Map<String, String> sent = JsCodeAgent.toolEnv(js.nodeBinary());
        assertTrue(sent.containsKey("PATH"));
        assertTrue(mayAppear.containsAll(sent.keySet()), "发给沙箱脚本的环境多了：" + sent.keySet());
    }
}
