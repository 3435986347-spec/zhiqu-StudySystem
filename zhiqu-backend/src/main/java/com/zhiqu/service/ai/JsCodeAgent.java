package com.zhiqu.service.ai;

import com.zhiqu.service.ai.stream.ReasoningEffort;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.common.BusinessException;
import com.zhiqu.common.Texts;
import com.zhiqu.entity.AiModelConfig;
import com.zhiqu.service.harness.HarnessContext;
import com.zhiqu.service.harness.HarnessModelGateway;
import com.zhiqu.service.workspace.ArtifactFiles;
import com.zhiqu.service.workspace.WorkspaceExecutor;
import com.zhiqu.service.workspace.WorkspaceProperties;
import com.zhiqu.service.workspace.WorkspaceRegistry;
import com.zhiqu.service.workspace.WorkspaceService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.File;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;

/**
 * 网页 / 桌面应用的代码模式跑命令行那一份循环（第九十四轮，用户 2026-11-02 定的「一份 JS，后端用子进程跑」）。
 *
 * <p>门（管理员、工作区档位、写意图、能不能执行、生产 profile）在 {@link CodeWorkspaceAgent#run} 里判完才到这里。
 * 这里起 node 跑 {@code zhiqu-cli/src/host/code-host.js}，一行一个 JSON：
 * <ul>
 *   <li>子进程请调模型 → {@link HarnessModelGateway}（同一个进程里调，温度、输出上限、不思考、上下文裁剪和命令行同一条路）；
 *       用哪个模型这里说了算，子进程给的 modelId 不认。</li>
 *   <li>子进程请跑命令 → {@link WorkspaceExecutor}（服务器上执行命令只有这一处；不能执行时这里直接回拒绝）。</li>
 *   <li>子进程请用户决策 → {@link DecisionPort}（问题与答案都再核一遍；解决事件先落回放，再回 question_result）。</li>
 *   <li>轨迹一步一句；收尾交回结论、草稿 —— 草稿的路径照写入规矩再判一遍，照旧成 CODE_DRAFT，用户确认才落盘。</li>
 * </ul>
 * 子进程不继承环境变量（HOME 是自己的临时目录、PATH 只有 node 那一个目录）；到了时间预算整组杀掉；协议里认不出的东西就停，不猜。
 * 第 1 步放在 {@code app.ai.code-agent.engine=js} 后面，默认还是 Java 的循环；起不来（没有 node、没有脚本）返回 null，调用方退回 Java 的循环。
 */
@Component
public class JsCodeAgent {

    private static final Logger log = LoggerFactory.getLogger(JsCodeAgent.class);
    /** 一行协议的上限：一份草稿最多几百 KB，再大就是出了错 */
    static final int MAX_LINE_CHARS = 8_000_000;
    static final String HOST_SCRIPT = "src/host/code-host.js";
    /** 沙箱只有一份实现（zhiqu-cli/src/tools/sandbox.js）：后端问这个脚本「这条命令怎么起」，不在 Java 里再写一份（第一百零九轮） */
    static final String SANDBOX_SCRIPT = "sandbox-launch.js";
    /** 不是秘密的工具链变量（和 sandbox.js 的 TOOLCHAIN_ENV 同一份）：mvn 要 JAVA_HOME，虚拟环境要 VIRTUAL_ENV。AI 密钥、数据库密码一律不传 */
    private static final List<String> TOOLCHAIN_ENV = List.of("JAVA_HOME", "GOROOT", "GOPATH", "GOMODCACHE", "CARGO_HOME", "RUSTUP_HOME",
            "PYENV_ROOT", "NVM_DIR", "VIRTUAL_ENV", "CONDA_PREFIX", "SDKROOT", "DEVELOPER_DIR", "LC_ALL", "LANG");

    private final ObjectProvider<HarnessModelGateway> gateway;
    private final WorkspaceRegistry workspaces;
    private final WorkspaceProperties workspaceProperties;
    private final ObjectMapper json;
    private final String node;
    private final String cliDir;

    public JsCodeAgent(ObjectProvider<HarnessModelGateway> gateway, WorkspaceRegistry workspaces,
                       WorkspaceProperties workspaceProperties, ObjectMapper json,
                       @Value("${app.ai.code-agent.node:node}") String node,
                       @Value("${app.ai.code-agent.cli-dir:}") String cliDir) {
        this.gateway = gateway;
        this.workspaces = workspaces;
        this.workspaceProperties = workspaceProperties;
        this.json = json;
        this.node = node == null || node.isBlank() ? "node" : node.trim();
        this.cliDir = cliDir == null ? "" : cliDir.trim();
    }

    /**
     * 命令行那份循环里的远程工具（第九十五轮：Wiki 工具、把里程碑排成任务）—— 照旧由 {@link CodeWorkspaceAgent} 那一套执行，这里只转。
     * 下发和执行同一份清单：{@link #always()} 一直给，{@link #afterRun()} 真的跑过一次命令才给（宿主每一轮重建工具表），{@link #call} 执行时照样核。
     */
    public interface RemoteTools {
        List<Map<String, Object>> always();

        List<Map<String, Object>> afterRun();

        String call(String name, String argsJson, boolean ranCommand);
    }

    /** 宿主脚本找得到（zhiqu-cli 目录或 JAR 里带的）；node 找不到时 run 返回 null */
    public boolean enabled() {
        return hostScript() != null;
    }

    /**
     * 宿主脚本。cli-dir 没配时按工作目录找 zhiqu-cli（第九十五轮：开发时从仓库根或 zhiqu-backend 起都找得到）；
     * 桌面应用的工作目录是 /、网页服务器部署没带命令行源码 —— 找不到就退回 Java 的循环（第 3 步打包之前桌面上照旧是 Java）。
     */
    Path hostScript() {
        List<Path> candidates = new ArrayList<>();
        if (!cliDir.isEmpty()) {
            candidates.add(Path.of(cliDir));
        } else {
            Path here = Path.of(System.getProperty("user.dir", ".")).toAbsolutePath();
            candidates.add(here.resolve("zhiqu-cli"));
            candidates.add(here.resolveSibling("zhiqu-cli"));
        }
        for (Path dir : candidates) {
            Path script = dir.toAbsolutePath().normalize().resolve(HOST_SCRIPT);
            if (Files.isRegularFile(script)) {
                return script;
            }
        }
        // 第九十六轮：都没有（桌面应用、网页服务器部署）就用 JAR 里带的那一份（pom 的 bundle-zhiqu-cli）
        Path bundledDir = bundledCliDir();
        return bundledDir == null ? null : bundledDir.resolve(HOST_SCRIPT);
    }

    /** JAR 里带的命令行源码解到临时目录 —— 解一次；没带（老 JAR）是 null */
    private volatile Path bundled;

    Path bundledCliDir() {
        Path known = bundled;
        if (known != null && Files.isRegularFile(known.resolve(HOST_SCRIPT))) {
            return known;
        }
        synchronized (this) {
            if (bundled != null && Files.isRegularFile(bundled.resolve(HOST_SCRIPT))) {
                return bundled;
            }
            try {
                org.springframework.core.io.Resource[] all = new org.springframework.core.io.support.PathMatchingResourcePatternResolver(
                        getClass().getClassLoader()).getResources("classpath*:zhiqu-cli/**");
                Path root = null;
                for (org.springframework.core.io.Resource r : all) {
                    String url = r.getURL().toString();
                    int at = url.lastIndexOf("/zhiqu-cli/");
                    String rel = at < 0 ? "" : java.net.URLDecoder.decode(url.substring(at + "/zhiqu-cli/".length()), StandardCharsets.UTF_8);
                    if (rel.isEmpty() || rel.endsWith("/") || !r.isReadable()) {
                        continue;   // 目录
                    }
                    if (root == null) {
                        root = Files.createTempDirectory("zhiqu-cli-");
                    }
                    Path target = root.resolve(rel).normalize();
                    if (!target.startsWith(root)) {
                        continue;
                    }
                    Files.createDirectories(target.getParent());
                    try (var in = r.getInputStream()) {
                        Files.copy(in, target, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                    }
                }
                bundled = root != null && Files.isRegularFile(root.resolve(HOST_SCRIPT)) ? root : null;
            } catch (IOException e) {
                log.warn("JAR 里带的命令行源码解不出来：{}", e.toString());
                bundled = null;
            }
            return bundled;
        }
    }

    /** node 的绝对路径：给的就是绝对路径就用它，否则从 PATH 里找；找不到是 null */
    String nodeBinary() {
        Path given = Path.of(node);
        if (given.isAbsolute()) {
            return Files.isExecutable(given) ? given.toString() : null;
        }
        String path = System.getenv("PATH");
        if (path == null) {
            return null;
        }
        boolean windows = System.getProperty("os.name", "").toLowerCase().contains("win");
        for (String dir : path.split(File.pathSeparator)) {
            for (String name : windows ? List.of(node + ".exe", node) : List.of(node)) {
                Path candidate = Path.of(dir, name);
                if (Files.isExecutable(candidate) && !Files.isDirectory(candidate)) {
                    return candidate.toAbsolutePath().toString();
                }
            }
        }
        return null;
    }

    /**
     * 跑一轮。起不来返回 null（调用方退回 Java 的循环）；起来了以后出什么错都只影响这一轮的代码上下文，不拖垮主回答。
     *
     * @param history 最近的对话（{@link CodeWorkspaceAgent#recentHistory} 截过的）
     */
    public CodeWorkspaceAgent.Result run(AiModelConfig config, Long userId, String userMessage, List<Map<String, Object>> history,
                                         boolean canWrite, boolean canExec, CodeLoopBudget budget, ContextBudget limits,
                                         Consumer<Map<String, Object>> onStep) {
        return run(config, userId, userMessage, history, canWrite, canExec, budget, limits, onStep, null);
    }

    public CodeWorkspaceAgent.Result run(AiModelConfig config, Long userId, String userMessage, List<Map<String, Object>> history,
                                         boolean canWrite, boolean canExec, CodeLoopBudget budget, ContextBudget limits,
                                         Consumer<Map<String, Object>> onStep, RemoteTools remote) {
        return run(config, userId, userMessage, history, canWrite, canExec, budget, limits, onStep, remote, ReasoningEffort.OFF);
    }

    public CodeWorkspaceAgent.Result run(AiModelConfig config, Long userId, String userMessage, List<Map<String, Object>> history,
                                         boolean canWrite, boolean canExec, CodeLoopBudget budget, ContextBudget limits,
                                         Consumer<Map<String, Object>> onStep, RemoteTools remote, String reasoningMode) {
        return run(config, userId, userMessage, history, canWrite, canExec, budget, limits, onStep, remote, reasoningMode, null);
    }

    public CodeWorkspaceAgent.Result run(AiModelConfig config, Long userId, String userMessage, List<Map<String, Object>> history,
                                         boolean canWrite, boolean canExec, CodeLoopBudget budget, ContextBudget limits,
                                         Consumer<Map<String, Object>> onStep, RemoteTools remote, String reasoningMode, Long conversationId) {
        return run(config, userId, userMessage, history, canWrite, canExec, budget, limits, onStep, remote, reasoningMode, conversationId, null);
    }

    /** command：网页输入框里打的 init / review（第一百一十八轮），提示和审查都在 host/code-host.js，用的是命令行那一份 */
    public CodeWorkspaceAgent.Result run(AiModelConfig config, Long userId, String userMessage, List<Map<String, Object>> history,
                                         boolean canWrite, boolean canExec, CodeLoopBudget budget, ContextBudget limits,
                                         Consumer<Map<String, Object>> onStep, RemoteTools remote, String reasoningMode, Long conversationId,
                                         String command) {
        return run(config, userId, userMessage, history, canWrite, canExec, budget, limits, onStep, remote, reasoningMode, conversationId, command, null);
    }

    /**
     * steer：用户干活中途补的话从这里递给宿主（第一百五十二轮，{@link SteerPort}）。null = 这一轮不收补充。
     * 宿主读到时交来一行 steered，转成 {@code phase=steered} 的叙述（调用方据此告诉页面「已送达」）。
     */
    public CodeWorkspaceAgent.Result run(AiModelConfig config, Long userId, String userMessage, List<Map<String, Object>> history,
                                         boolean canWrite, boolean canExec, CodeLoopBudget budget, ContextBudget limits,
                                         Consumer<Map<String, Object>> onStep, RemoteTools remote, String reasoningMode, Long conversationId,
                                         String command, SteerPort steer) {
        return run(config, userId, userMessage, history, canWrite, canExec, budget, limits, onStep, remote, reasoningMode, conversationId, command, steer, null);
    }

    public CodeWorkspaceAgent.Result run(AiModelConfig config, Long userId, String userMessage, List<Map<String, Object>> history,
                                         boolean canWrite, boolean canExec, CodeLoopBudget budget, ContextBudget limits,
                                         Consumer<Map<String, Object>> onStep, RemoteTools remote, String reasoningMode, Long conversationId,
                                         String command, SteerPort steer, DecisionPort decisions) {
        return run(config, userId, userMessage, history, canWrite, canExec, budget, limits, onStep, remote,
                reasoningMode, conversationId, command, steer, decisions, null);
    }

    /**
     * level：这一轮页面请求的 READ / WRITE / EXEC（已由 {@link CodeWorkspaceAgent} 按工作区收窄）。
     * null 保持旧行为，用工作区自己的有效档位；宿主据此下发 plan / ask / auto 的工具表和
     * exit_plan_mode —— 不能再用工作区默认档覆盖页面上的 plan。
     */
    public CodeWorkspaceAgent.Result run(AiModelConfig config, Long userId, String userMessage, List<Map<String, Object>> history,
                                         boolean canWrite, boolean canExec, CodeLoopBudget budget, ContextBudget limits,
                                         Consumer<Map<String, Object>> onStep, RemoteTools remote, String reasoningMode, Long conversationId,
                                         String command, SteerPort steer, DecisionPort decisions, String level) {
        Path script = hostScript();
        String nodeBin = nodeBinary();
        // 这个账号自己的文件夹和档位（第一百一十五轮起分账号），或者这段对话的临时空间，这一轮从头到尾用同一份
        WorkspaceRegistry.CodeTarget target = workspaces.target(userId, conversationId);
        WorkspaceService workspace = target.service();
        WorkspaceExecutor executor = target.executor();
        Path root = workspace.access().root();
        if (script == null || nodeBin == null || root == null) {
            log.warn("代码模式的 JS 循环起不来（node={} script={}），退回 Java 的循环", nodeBin, script);
            return null;
        }
        Map<String, ArtifactFiles.Stamp> before = target.artifact() ? ArtifactFiles.snapshot(root) : Map.of();
        Path home;
        Process process;
        try {
            home = Files.createTempDirectory("zhiqu-code-host-");
            ProcessBuilder pb = new ProcessBuilder(nodeBin, script.toRealPath().toString());   // 真实路径：临时目录可能在软链下
            // 不继承环境变量：HOME 是自己的空目录（仓库里带的配置文件不会被当成全局配置），PATH 只有 node 那一个目录
            pb.environment().clear();
            pb.environment().put("HOME", home.toString());
            // /review 的 git 是宿主自己跑的（第一百一十八轮，关在只读沙箱里），要找得到；别的时候宿主什么命令都不跑
            pb.environment().put("PATH", "review".equals(command) ? toolEnv(nodeBin).get("PATH") : Path.of(nodeBin).getParent().toString());
            pb.directory(home.toFile());
            pb.redirectError(home.resolve("stderr.log").toFile());
            process = pb.start();
        } catch (IOException e) {
            log.warn("代码模式的 JS 循环起不来，退回 Java 的循环：{}", e.toString());
            return null;
        }
        Process child = process;
        Thread watchdog = new Thread(() -> {
            try {
                // 0 = 不限（第一百三十六轮，用户要把限时去掉）：等它自己结束，不再到点整组杀掉。
                // 卡死由单次模型调用的读超时和用户点停兜住 —— 墙钟掐断只会留下半成品，下一次还得从头再来。
                boolean overdue = budget.millis() > 0 && !child.waitFor(budget.millis() + 5_000, TimeUnit.MILLISECONDS);
                if (budget.millis() <= 0) {
                    child.waitFor();
                }
                if (overdue) {
                    log.warn("代码模式的 JS 循环超出时间预算，整组结束 userId={}", userId);
                    child.descendants().forEach(ProcessHandle::destroyForcibly);
                    child.destroyForcibly();
                }
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }, "code-host-watchdog");
        watchdog.setDaemon(true);
        watchdog.start();

        // 这台机器有系统沙箱就给 shell（第一百零九轮，和命令行一致）。能写工作区要 auto 档（EXEC）+ 这一轮有写意图；plan、manual 是只读沙箱
        boolean canShell = executor.shellEnabled() && sandboxAvailable(nodeBin, script, executor.hostedShell());
        // canExec 是「能不能跑白名单命令」，生产 profile 下恒为假：服务器上要看档位本身，不然 auto 档的命令连 /work 都写不了（第一百一十九轮在真服务器上跑出来的）
        boolean execTier = canExec || (executor.hostedShell() && workspace.access().effectiveMode().allowsExec());
        boolean shellWrite = canShell && execTier && canWrite;
        Map<String, Object> model = new LinkedHashMap<>();
        model.put("id", config.getId());
        model.put("label", config.getDisplayName() == null || config.getDisplayName().isBlank() ? config.getModelName() : config.getDisplayName());
        model.put("modelName", config.getModelName());
        model.put("effectiveContextWindow", HarnessContext.effectiveWindow(config.getContextWindowTokens()));
        // 填没填窗口也告诉宿主（第二百六十五轮）：它报的上下文占用要照实说「按默认算」还是按填的算
        model.put("contextWindowTokens", config.getContextWindowTokens());
        Map<String, Object> run = new LinkedHashMap<>();
        run.put("type", "run");
        run.put("root", root.toString());
        run.put("artifact", target.artifact());
        run.put("hosted", executor.hostedShell());
        run.put("message", userMessage);
        run.put("command", command);
        run.put("home", sandboxHome);   // 宿主的 HOME 是临时目录，沙箱要挡的是真的家目录（~/.ssh 这些）
        run.put("history", history == null ? List.of() : history);
        run.put("canWrite", canWrite);
        run.put("canExec", canExec);
        run.put("canShell", canShell);
        run.put("shellWrite", shellWrite);
        run.put("sandboxNetwork", workspaceProperties.getSandboxNetwork());
        run.put("commands", canExec ? workspaceProperties.getAllowedCommands() : List.of());
        run.put("maxRounds", budget.rounds());
        run.put("effort", ReasoningEffort.cliName(reasoningMode));
        run.put("timeoutMs", budget.millis());
        run.put("model", model);
        run.put("remoteTools", remote == null ? List.of() : remote.always());
        run.put("remoteToolsAfterRun", remote == null ? List.of() : remote.afterRun());
        run.put("userDecision", decisions != null);
        // 页面上的 plan / manual / auto。宿主据此下发 exit_plan_mode，不再把 plan 档当成 auto。
        // 页面请求的档位（已收窄）优先；没有就退回工作区有效档位，兼容旧的调用方。
        run.put("level", level == null || level.isBlank() ? workspace.access().effectiveMode().name() : level);

        Map<String, WorkspaceExecutor.Background> jobs = new LinkedHashMap<>();
        Map<String, CompletableFuture<Boolean>> acks = new ConcurrentHashMap<>();
        JsonNode result = null;
        // 读的那一头归下面的读线程：它读到结束（宿主退出 / 被杀）自己关。不放进 try-with-resources ——
        // 主线程走出这里时要关它，而读线程正卡在 readLine 里攥着同一把锁，宿主又要到 finally 才被杀：两边互等，永远不结束（第一百五十二轮自己撞到的）
        BufferedReader in = new BufferedReader(new InputStreamReader(child.getInputStream(), StandardCharsets.UTF_8));
        try (BufferedWriter out = new BufferedWriter(new OutputStreamWriter(child.getOutputStream(), StandardCharsets.UTF_8))) {
            Channel channel = new Channel(out);
            if (steer == null) {
                run.put("steer", List.of());
                channel.send(run);
            } else {
                // 起来之前收着的补充随 run 交过去；从这里起补的话直接说给宿主（HTTP 线程写一行 say，等这个读循环交来 say_ack）
                IOException[] failed = {null};
                steer.start(initial -> {
                    run.put("steer", initial);
                    try {
                        channel.send(run);
                    } catch (IOException e) {
                        failed[0] = e;
                    }
                }, text -> sayToHost(channel, acks, text));
                if (failed[0] != null) {
                    throw failed[0];
                }
            }
            boolean[] ranCommand = {false};
            // 读宿主的输出单独一个线程（第一百五十二轮）。下面这个循环替宿主调模型、跑命令时是阻塞的（一次几十秒到几分钟），
            // 宿主早就回了 say_ack，可那期间没人读 —— 等不到就当「没收下」，页面把话排进队列、这一轮结束又发一遍，
            // 而宿主其实收下了、模型也读到了（本机后端 + 真浏览器里撞到的：同一句话进了这一轮，又成了下一轮）。
            // 这里 say_ack 一到就交接；别的行照原来的顺序交给下面的循环
            BlockingQueue<String> lines = new LinkedBlockingQueue<>();
            String eof = new String("eof");   // 只认这一个对象（宿主写一行 "eof" 不算）
            AtomicReference<IOException> readFailed = new AtomicReference<>();
            Thread reader = new Thread(() -> {
                try {
                    String l;
                    while ((l = in.readLine()) != null) {
                        if (l.length() <= MAX_LINE_CHARS && l.contains("\"say_ack\"") && takeAck(l, acks)) {
                            continue;
                        }
                        lines.add(l);
                    }
                } catch (IOException e) {
                    readFailed.set(e);
                } finally {
                    lines.add(eof);
                    try {
                        in.close();
                    } catch (IOException ignored) {
                        // 已经断了
                    }
                }
            }, "code-host-reader");
            reader.setDaemon(true);
            reader.start();
            while (true) {
                String line = lines.take();
                if (line == eof) {
                    if (readFailed.get() != null) {
                        throw readFailed.get();
                    }
                    break;
                }
                if (line.length() > MAX_LINE_CHARS) {
                    throw new IllegalStateException("子进程的一行太长");
                }
                JsonNode msg = json.readTree(line);
                String type = msg.path("type").asText("");
                // 宿主已经不收了：它要的东西（调模型、跑命令、远程工具）不再做，只把它写出来的读完（trace、result）
                if (channel.gone() && ("model".equals(type) || "exec".equals(type) || "tool".equals(type) || "question".equals(type))) {
                    continue;
                }
                try {
                if ("model".equals(type)) {
                    callModel(config, userId, msg, channel);
                } else if ("exec".equals(type)) {
                    // 下发的和能执行的同一份清单：给了 shell 就不再接白名单的命令，没给 shell 就不接 shell
                    ranCommand[0] |= msg.hasNonNull("job")
                            ? job(msg, jobs, channel)
                            : msg.path("shell").asBoolean(false)
                            ? shell(executor, msg, canShell, shellWrite, nodeBin, script, jobs, channel)
                            : exec(executor, msg, canExec && !canShell, channel);
                } else if ("tool".equals(type)) {
                    tool(msg, remote, ranCommand[0], channel);
                } else if ("question".equals(type)) {
                    question(msg, decisions, onStep, channel);
                } else if ("step".equals(type)) {
                    narrate(onStep, Map.of("phase", "call", "tool", "", "message", Texts.limitRaw(msg.path("text").asText(""), 400)));
                } else if ("trace".equals(type)) {
                    // 回答里按顺序列出的一步（第一百二十七轮）：照形状收、按上限截，认不出的字段不要（TraceSteps.sanitize）
                    // 不是对象就丢（不能让一条坏步骤让 convertValue 抛出来、把整轮停掉）
                    @SuppressWarnings("unchecked")
                    Map<String, Object> traced = msg.path("step").isObject()
                            ? TraceSteps.sanitize(json.convertValue(msg.path("step"), Map.class)) : null;
                    if (traced != null) {
                        narrate(onStep, Map.of("phase", "trace", "trace", traced));
                    }
                } else if ("steered".equals(type)) {
                    // 模型读到了这几句补充（原话）：调用方告诉页面「已送达」
                    narrate(onStep, Map.of("phase", "steered", "texts", texts(msg.path("texts"))));
                } else if ("result".equals(type)) {
                    result = msg;
                    break;
                } else if ("fatal".equals(type)) {
                    log.warn("代码模式的 JS 循环出错：{}", msg.path("message").asText(""));
                    narrate(onStep, Map.of("phase", "error", "message", "工具循环中断：" + Texts.limitRaw(msg.path("message").asText(""), 400)));
                    break;
                } else {
                    // 认不出就停，不猜
                    log.warn("代码模式的 JS 循环发来认不出的消息：{}", Texts.limitRaw(type, 40));
                    break;
                }
                } catch (HostGone | HarnessModelGateway.ClientGone gone) {
                    // 回给宿主的那一下写不进去：它停了（多半是到了时间预算）。接着读它已经写出来的
                    log.info("代码模式的宿主已经停了，接着读它写出来的 userId={}", userId);
                }
            }
        } catch (Exception e) {
            log.warn("代码模式的 JS 循环失败（不影响主回答） userId={} err={}", userId, e.toString());
            narrate(onStep, Map.of("phase", "error", "message", "工具循环中断：" + e.getMessage()));
        } finally {
            // 补充的口子收掉：宿主交回的没读到的放回去（调用方交给最终回答那一步）；还在等回音的一律当没收下
            if (steer != null) {
                steer.finish(result == null ? List.of() : texts(result.path("leftover")));
            }
            acks.values().forEach(ack -> ack.complete(false));
            // 这一轮起的后台命令不留过夜（网页没有 /ps，留着就没人管了）
            jobs.values().forEach(WorkspaceExecutor.Background::stop);
            child.descendants().forEach(ProcessHandle::destroyForcibly);
            child.destroyForcibly();
            watchdog.interrupt();
            if (result == null) {
                // 子进程没交回结果：它的 stderr 是唯一的线索，临时目录删掉之前记下来（第九十九轮 review：第九十六轮软链那回一声不响退出，原来什么都没留下）
                log.warn("代码模式的 JS 循环没交回结果 userId={} stderr 末尾：{}", userId, stderrTail(home.resolve("stderr.log")));
            }
            deleteQuietly(home);
        }
        if (result == null) {
            narrate(onStep, Map.of("phase", "error", "message", "工具循环中断：代码模式的循环没交回结果（后端日志里有它的错误输出）"));
            // 回答照实说（第一百二十八轮）：原来交空的，最终回答那一步另调模型、照「这一轮没有改文件」编一段 —— 可它可能已经写了文件、跑过命令。
            // 生成到产物时，临时空间里真有变化的照样收（存成产物），别的就只说断了、做过的步骤在上面
            List<ArtifactFiles.Generated> changed = target.artifact() ? ArtifactFiles.changes(root, before) : List.of();
            String said = "代码模式的循环半路断了，没交回结论（做过的步骤见上面）。"
                    + (changed.isEmpty() ? "" : "已经生成的文件：" + changed.stream().map(g -> "`" + g.path() + "`").collect(java.util.stream.Collectors.joining("、")) + "。")
                    + "说「继续」我接着做。";
            return new CodeWorkspaceAgent.Result("", List.of(), null, canWrite, List.of(), !changed.isEmpty(), changed, said);
        }
        log.info("代码模式的 JS 循环收尾 userId={}：{} 轮、草稿 {} 份、结论：{}", userId, result.path("rounds").asInt(),
                result.path("drafts").size(), Texts.limitRaw(result.path("text").asText(""), 200));
        return new CodeWorkspaceAgent.Result(Texts.limitRaw(result.path("context").asText(""), limits.codeContextChars()),
                drafts(workspace, result.path("drafts"), canWrite), null, canWrite, List.of(), result.path("writeCalls").asInt(0) > 0,
                target.artifact() ? ArtifactFiles.changes(root, before) : List.of(),
                // 宿主只给这一次新说的、没出错没被打断的结论（code-host.js）；最终回答原样用它
                Texts.limitRaw(result.path("conclusion").asText(""), limits.codeContextChars()),
                // 上下文占用（第二百六十五轮）：宿主报了才带，老版本没有这一项
                result.get("contextUsage"));
    }

    /** 等宿主回 say_ack 最多这么久。它读 stdin 是事件循环里的一件小事，正常是毫秒级；等不到当没收下（话留在页面的队列里，不丢） */
    static final long SAY_ACK_MS = 5_000;
    private static final AtomicLong SAY_SEQ = new AtomicLong();

    /** 往宿主说一句，等它回 say_ack。不抛：写不进去、超时、被打断都算没收下 */
    private boolean sayToHost(Channel channel, Map<String, CompletableFuture<Boolean>> acks, String text) {
        String id = "say" + SAY_SEQ.incrementAndGet();
        CompletableFuture<Boolean> ack = new CompletableFuture<>();
        acks.put(id, ack);
        try {
            Map<String, Object> say = new LinkedHashMap<>();
            say.put("type", "say");
            say.put("id", id);
            say.put("text", text);
            channel.send(say);
            return Boolean.TRUE.equals(ack.get(SAY_ACK_MS, TimeUnit.MILLISECONDS));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        } catch (Exception e) {
            return false;
        } finally {
            acks.remove(id);
        }
    }

    /** 读线程上：这一行是宿主的 say_ack 就交给等着的那一句（返回 true = 处理掉了，不进主循环） */
    private boolean takeAck(String line, Map<String, CompletableFuture<Boolean>> acks) {
        try {
            JsonNode msg = json.readTree(line);
            if (!"say_ack".equals(msg.path("type").asText(""))) {
                return false;
            }
            CompletableFuture<Boolean> ack = acks.remove(msg.path("id").asText(""));
            if (ack != null) {
                ack.complete(msg.path("accepted").asBoolean(false));
            }
            return true;
        } catch (IOException e) {
            return false;   // 不是 JSON：交给主循环照原来的规矩停
        }
    }

    /** 宿主交来的一串原话（不是数组就当没有；每句按补充的上限截） */
    private static List<String> texts(JsonNode node) {
        List<String> out = new ArrayList<>();
        if (node != null && node.isArray()) {
            for (JsonNode t : node) {
                if (t.isTextual() && !t.asText().isBlank()) {
                    out.add(Texts.limitRaw(t.asText(), 4000));
                }
            }
        }
        return out;
    }

    /** 一行一个 JSON 写给子进程（模型的事件和命令的结果都从这里走） */
    /**
     * 往宿主写。<b>写不进去不抛</b>（第一百二十八轮，线上撞到的）：宿主到了时间预算自己停下、把 result 写进管子就退了，
     * 这边还在把模型的流转给它 —— 一写就是「Stream closed」。原来这个异常一路抛到读循环外面，管子里那行 result 没人读，
     * 整轮当成「什么都没做」：步骤里明明新建了文件、跑过测试，回答却照「这一轮没有改文件」另写了一段（用户：「后面和前面完全是割裂的」）。
     * 现在记下「宿主不收了」，模型那边停下（gone() 让网关不再转），读循环照常读到 EOF。
     */
    private final class Channel {
        private final BufferedWriter out;
        private volatile boolean gone;

        Channel(BufferedWriter out) {
            this.out = out;
        }

        synchronized void send(Map<String, Object> msg) throws IOException {
            if (gone) {
                throw new HostGone();
            }
            try {
                out.write(json.writeValueAsString(msg));
                out.write('\n');
                out.flush();
            } catch (IOException e) {
                gone = true;
                throw new HostGone();
            }
        }

        boolean gone() {
            return gone;
        }
    }

    /** 宿主不收了（停了 / 退了）：发给它的东西不用再发，但它已经写出来的还要读完 */
    static final class HostGone extends IOException {
        HostGone() {
            super("宿主已经停了，不再收消息");
        }
    }

    private void callModel(AiModelConfig config, Long userId, JsonNode msg, Channel channel) throws IOException {
        String id = msg.path("id").asText("");
        Map<String, Object> body = json.convertValue(msg.path("body"), new TypeReference<Map<String, Object>>() {});
        if (body == null) {
            body = new LinkedHashMap<>();
        }
        body.put("modelId", config.getId());   // 用哪个模型这里说了算
        try {
            gateway.getObject().stream(userId, body, (name, data) -> {
                Map<String, Object> event = new LinkedHashMap<>();
                event.put("type", "event");
                event.put("id", id);
                event.put("name", name);
                event.put("data", data);
                channel.send(event);
            }, false);   // 不记进命令行的用量表：这不是命令行的调用
        } catch (HarnessModelGateway.ModelCallException e) {
            channel.send(error(id, e.getMessage(), e.retryable()));
        } catch (BusinessException e) {
            channel.send(error(id, e.getMessage(), false));
        }
    }

    private void question(JsonNode msg, DecisionPort decisions, Consumer<Map<String, Object>> onStep, Channel channel) throws IOException {
        if (decisions == null) {
            throw new BusinessException("这个客户端不支持结构化决策");
        }
        String id = msg.path("id").asText("");
        List<Map<String, Object>> raw = json.convertValue(msg.path("questions"), new TypeReference<List<Map<String, Object>>>() {});
        List<Map<String, Object>> questions = decisions.offer(id, raw, response -> {
            try {
                channel.send(response);
            } catch (IOException e) {
                throw new UncheckedIOException(e);
            }
        });
        narrate(onStep, Map.of("phase", "decision", "decisionId", id, "questions", questions));
    }

    /** 远程工具：交给 CodeWorkspaceAgent 那一套执行；出错照实说给模型 */
    private void tool(JsonNode msg, RemoteTools remote, boolean ranCommand, Channel channel) throws IOException {
        Map<String, Object> reply = new LinkedHashMap<>();
        reply.put("type", "tool_result");
        reply.put("id", msg.path("id").asText(""));
        String name = msg.path("name").asText("");
        JsonNode args = msg.path("arguments");
        String argsJson = args.isTextual() ? args.asText() : args.isMissingNode() ? "{}" : args.toString();
        try {
            reply.put("content", remote == null ? "没有叫 " + name + " 的工具。" : remote.call(name, argsJson, ranCommand));
        } catch (RuntimeException e) {
            reply.put("content", "工具执行失败：" + e.getMessage());
        }
        channel.send(reply);
    }

    /**
     * 这台机器有没有能用的系统沙箱：问一次记住（真跑一次，嵌套沙箱、用户命名空间被关时算没有）。没有就退回白名单的 run_command，和命令行一样。
     */
    boolean sandboxAvailable(String nodeBin, Path hostScript) {
        return sandboxAvailable(nodeBin, hostScript, false);
    }

    /** hosted：问的是服务器上那份最小环境。一个后端只会问其中一种（生产 profile 决定），记一份就够 */
    boolean sandboxAvailable(String nodeBin, Path hostScript, boolean hosted) {
        Boolean known = sandboxKnown;
        if (known != null) {
            return known;
        }
        boolean available = false;
        try {
            Map<String, Object> request = new LinkedHashMap<>();
            request.put("probe", true);
            request.put("hosted", hosted);
            request.put("env", toolEnv(nodeBin));
            available = askSandbox(nodeBin, hostScript, request).path("box").isObject();
        } catch (Exception e) {
            log.warn("探测系统沙箱失败，代码模式退回白名单命令：{}", e.toString());
        }
        sandboxKnown = available;
        if (!available) {
            log.info("这台机器没有可用的系统沙箱，代码模式跑命令退回白名单");
        }
        return available;
    }

    private volatile Boolean sandboxKnown;
    /** 真家目录：沙箱默认读不到的那个。判据换成假的，不碰用户真的 ~/.ssh */
    private volatile String sandboxHome = System.getProperty("user.home");

    void useSandboxHome(String home) {
        this.sandboxHome = home;
    }

    /** 判据用：假子进程旁边没有沙箱脚本，要看「给了 shell」时后端的门 */
    void assumeSandbox(boolean available) {
        this.sandboxKnown = available;
    }

    /** 命令能看到的工具链：后端自己的 PATH，加上 node 在的地方和常见的安装位置（桌面应用从 Finder 起时 PATH 只有系统目录） */
    static Map<String, String> toolEnv(String nodeBin) {
        Map<String, String> env = new LinkedHashMap<>();
        List<String> dirs = new ArrayList<>();
        String path = System.getenv("PATH");
        if (path != null) {
            dirs.addAll(List.of(path.split(File.pathSeparator)));
        }
        dirs.add(Path.of(nodeBin).getParent().toString());
        for (String dir : List.of("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin")) {
            if (Files.isDirectory(Path.of(dir))) {
                dirs.add(dir);
            }
        }
        env.put("PATH", String.join(File.pathSeparator, new java.util.LinkedHashSet<>(dirs)));
        for (String key : TOOLCHAIN_ENV) {
            String value = System.getenv(key);
            if (value != null && !value.isBlank()) {
                env.put(key, value);
            }
        }
        return env;
    }

    /** 问沙箱实现。输入全部来自后端；这个进程只回答，不跑命令。 */
    private JsonNode askSandbox(String nodeBin, Path hostScript, Map<String, Object> request) throws IOException, InterruptedException {
        Path helper = hostScript.toRealPath().resolveSibling(SANDBOX_SCRIPT);
        if (!Files.isRegularFile(helper)) {
            throw new IOException("找不到 " + helper);
        }
        ProcessBuilder pb = new ProcessBuilder(nodeBin, helper.toString());
        pb.environment().clear();
        pb.environment().put("PATH", Path.of(nodeBin).getParent().toString());
        pb.environment().put("HOME", System.getProperty("java.io.tmpdir"));
        pb.environment().put("TMPDIR", System.getProperty("java.io.tmpdir"));
        pb.redirectError(ProcessBuilder.Redirect.DISCARD);
        Process p = pb.start();
        try (var stdin = p.getOutputStream()) {
            stdin.write(json.writeValueAsBytes(request));
        }
        byte[] out = p.getInputStream().readAllBytes();
        if (!p.waitFor(15, TimeUnit.SECONDS)) {
            p.destroyForcibly();
            throw new IOException("沙箱脚本没有回答");
        }
        JsonNode answer = json.readTree(out);
        if (answer.hasNonNull("error")) {
            throw new IOException(answer.path("error").asText());
        }
        return answer;
    }

    /** @return 真的跑了（交给了执行器、没被拒） */
    private boolean shell(WorkspaceExecutor executor, JsonNode msg, boolean canShell, boolean shellWrite, String nodeBin, Path hostScript, Map<String, WorkspaceExecutor.Background> jobs, Channel channel) throws IOException {
        Map<String, Object> reply = new LinkedHashMap<>();
        reply.put("type", "exec_result");
        reply.put("id", msg.path("id").asText(""));
        if (!canShell) {
            reply.put("error", "这一次不能跑命令。");
            channel.send(reply);
            return false;
        }
        try {
            if (msg.path("background").asBoolean(false)) {
                if (jobs.values().stream().filter(WorkspaceExecutor.Background::running).count() >= MAX_JOBS) {
                    reply.put("error", "后台已经有 " + MAX_JOBS + " 个命令在跑了，先用 shell_stop 停掉不用的。");
                    channel.send(reply);
                    return false;
                }
                WorkspaceExecutor.Background started = executor.startShell(msg.path("command").asText(""), msg.path("cwd").asText(""), shellWrite,
                        request -> sandboxLaunch(nodeBin, hostScript, request));
                String id = "job-" + (jobs.size() + 1);
                jobs.put(id, started);
                log.info("代码模式起后台命令 {}：{}", id, Texts.limitRaw(msg.path("command").asText(""), 200));
                putSnapshot(reply, id, started.read(jobWait(msg.path("waitMs").asLong(0))));
                channel.send(reply);
                return true;
            }
            WorkspaceExecutor.ExecResult r = executor.shell(msg.path("command").asText(""), msg.path("cwd").asText(""), shellWrite,
                    request -> sandboxLaunch(nodeBin, hostScript, request), msg.path("timeoutMs").asLong(0));
            log.info("代码模式跑 shell {} → 退出码 {}（{}ms）", Texts.limitRaw(r.command(), 200), r.exitCode(), r.millis());
            reply.put("exitCode", r.exitCode());
            reply.put("output", r.output() + (r.truncated() ? "\n（输出太长，已截断 —— 这不是全部）" : ""));
            reply.put("timedOut", r.timedOut());
            reply.put("millis", r.millis());
        } catch (BusinessException e) {
            log.info("代码模式的 shell 被拒：{}", e.getMessage());
            reply.put("error", "没有运行：" + e.getMessage());
            channel.send(reply);
            return false;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            reply.put("error", "已中断");
            channel.send(reply);
            return false;
        }
        channel.send(reply);
        return true;
    }

    /** 一轮最多几个后台命令；shell_output 最多等多久（和命令行 MAX_WAIT_SECONDS 一样） */
    private static final int MAX_JOBS = 4;
    private static final long MAX_JOB_WAIT_MS = 60_000L;

    /** 子进程说等多久不全算数：后端的线程在这里等着 */
    static long jobWait(long asked) {
        return Math.max(0, Math.min(asked, MAX_JOB_WAIT_MS));
    }

    private static void putSnapshot(Map<String, Object> reply, String id, WorkspaceExecutor.Background.Snapshot s) {
        reply.put("jobId", id);
        reply.put("running", s.running());
        reply.put("exitCode", s.exitCode());
        reply.put("stopped", s.stopped());
        reply.put("output", s.output());
        reply.put("skipped", s.skipped());
        reply.put("more", s.more());
        reply.put("millis", s.millis());
    }

    /** shell_output、shell_stop：只认这一轮自己起的 */
    private boolean job(JsonNode msg, Map<String, WorkspaceExecutor.Background> jobs, Channel channel) throws IOException {
        Map<String, Object> reply = new LinkedHashMap<>();
        reply.put("type", "exec_result");
        reply.put("id", msg.path("id").asText(""));
        String jobId = msg.path("jobId").asText("");
        WorkspaceExecutor.Background target = jobs.get(jobId);
        if (target == null) {
            reply.put("error", "没有 " + jobId + " 这个后台命令（现在有：" + String.join("、", jobs.keySet()) + "）。");
            channel.send(reply);
            return false;
        }
        try {
            putSnapshot(reply, jobId, "stop".equals(msg.path("job").asText(""))
                    ? target.stop()
                    : target.read(jobWait(msg.path("waitMs").asLong(0))));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            reply.put("error", "已中断");
        }
        channel.send(reply);
        return false;
    }

    WorkspaceExecutor.Launch sandboxLaunch(String nodeBin, Path hostScript, WorkspaceExecutor.SandboxRequest r) {
        Map<String, Object> request = new LinkedHashMap<>();
        request.put("command", r.command());
        request.put("root", r.root().toString());
        request.put("cwd", r.cwd().toString());
        request.put("policy", r.write() ? "workspace-write" : "read-only");
        request.put("network", r.network());   // 认不出的值由沙箱实现按断网算
        request.put("home", sandboxHome);
        request.put("env", toolEnv(nodeBin));
        request.put("privateDir", r.privateDir().toString());
        request.put("hosted", r.hosted());
        try {
            JsonNode answer = askSandbox(nodeBin, hostScript, request);
            List<String> args = new ArrayList<>();
            answer.path("args").forEach(a -> args.add(a.asText("")));
            Map<String, String> env = new LinkedHashMap<>();
            answer.path("env").fields().forEachRemaining(e -> env.put(e.getKey(), e.getValue().asText("")));
            if (answer.path("binary").asText("").isEmpty()) {
                throw new IOException("沙箱脚本没有给出怎么起");
            }
            return new WorkspaceExecutor.Launch(answer.path("binary").asText(), args, env);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BusinessException("执行被中断");
        } catch (IOException e) {
            // 拿不到沙箱就不跑：绝不退回不带沙箱地跑
            throw new BusinessException("系统沙箱起不来，这条命令没有运行：" + e.getMessage());
        }
    }

    /** @return 真的跑了（交给了执行器、没被拒） */
    private boolean exec(WorkspaceExecutor executor, JsonNode msg, boolean canExec, Channel channel) throws IOException {
        Map<String, Object> reply = new LinkedHashMap<>();
        reply.put("type", "exec_result");
        reply.put("id", msg.path("id").asText(""));
        if (!canExec) {
            reply.put("error", "这一次不能跑命令。");
            channel.send(reply);
            return false;
        }
        List<String> args = new ArrayList<>();
        msg.path("args").forEach(a -> args.add(a.asText("")));
        try {
            WorkspaceExecutor.ExecResult r = executor.exec(msg.path("command").asText(""), args, msg.path("cwd").asText(""));
            log.info("代码模式跑命令 {} {} → 退出码 {}（{}ms）", r.command(), r.args(), r.exitCode(), r.millis());
            reply.put("exitCode", r.exitCode());
            reply.put("output", r.output() + (r.truncated() ? "\n（输出太长，已截断 —— 这不是全部）" : ""));
            reply.put("timedOut", r.timedOut());
            reply.put("millis", r.millis());
        } catch (BusinessException e) {
            log.info("代码模式跑命令 {} 被拒：{}", msg.path("command").asText(""), e.getMessage());
            reply.put("error", "没有运行：" + e.getMessage());
            channel.send(reply);
            return false;
        }
        channel.send(reply);
        return true;
    }

    private static Map<String, Object> error(String id, String message, boolean retryable) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("type", "error");
        m.put("id", id);
        m.put("message", message == null ? "模型调用失败" : message);
        m.put("retryable", retryable);
        return m;
    }

    /** 子进程交回的草稿：路径照写入规矩再判一遍（不合法的丢掉、记日志），形状和 Java 循环出的一样 */
    List<Map<String, Object>> drafts(WorkspaceService workspace, JsonNode nodes, boolean canWrite) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (!canWrite || !nodes.isArray()) {
            return out;
        }
        for (JsonNode d : nodes) {
            String path = d.path("path").asText("");
            try {
                workspace.checkWritable(path);
            } catch (BusinessException e) {
                log.warn("JS 循环交回的草稿路径不合法，丢掉：{} —— {}", path, e.getMessage());
                continue;
            }
            Map<String, Object> draft = new LinkedHashMap<>();
            draft.put("path", path);
            draft.put("content", d.path("content").asText(""));
            draft.put("baseline", d.path("baseline").asText(WorkspaceService.ABSENT));
            draft.put("creating", WorkspaceService.ABSENT.equals(d.path("baseline").asText(WorkspaceService.ABSENT)));
            List<String> dirs = new ArrayList<>();
            d.path("newDirectories").forEach(x -> dirs.add(x.asText("")));
            if (!dirs.isEmpty()) {
                draft.put("newDirectories", dirs);
            }
            out.add(draft);
        }
        return out;
    }

    private static void narrate(Consumer<Map<String, Object>> onStep, Map<String, Object> note) {
        if (onStep == null) {
            return;
        }
        try {
            onStep.accept(note);
        } catch (RuntimeException e) {
            log.debug("步骤叙述发送失败（不影响工具循环）：{}", e.toString());
        }
    }

    /** stderr 的最后 2000 字（读不到是空串） */
    static String stderrTail(Path file) {
        try {
            String text = Files.readString(file, StandardCharsets.UTF_8).strip();
            return text.length() > 2000 ? "…" + text.substring(text.length() - 2000) : text;
        } catch (IOException | RuntimeException e) {
            return "";
        }
    }

    private static void deleteQuietly(Path dir) {
        try (var walk = Files.walk(dir)) {
            walk.sorted(java.util.Comparator.reverseOrder()).forEach(p -> p.toFile().delete());
        } catch (IOException ignored) {
            // 临时目录，删不掉也无妨
        }
    }
}
