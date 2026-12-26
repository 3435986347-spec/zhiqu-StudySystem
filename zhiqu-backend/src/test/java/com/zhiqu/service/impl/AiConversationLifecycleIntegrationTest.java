package com.zhiqu.service.impl;

import com.sun.net.httpserver.HttpServer;
import com.zhiqu.common.BusinessException;
import java.util.ArrayList;
import com.zhiqu.entity.AiConversation;
import com.zhiqu.service.ContextOptionKeys;
import com.zhiqu.service.memory.LongTermMemoryStore;
import com.zhiqu.service.AiService;
import com.zhiqu.service.AiWorkspaceService;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import com.zhiqu.service.agent.AgentTraceRecorder;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.DisabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.JdbcTemplate;
import org.testcontainers.containers.MySQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Notebook 会话生命周期回归（全部经 AiService 完整入口，模型指向内嵌假端点）：
 * 1) 慢模型请求进行中清空记忆：旧请求不得把消息写回软删会话后随复活重现（并发穿透）；
 * 2) 慢模型请求进行中删除 Notebook：迟到写入必须被归属校验拒绝（非流式抛错；流式 run 取消、零副作用）；
 * 3) 清空记忆后同 Notebook 可正常再聊（软删行占用唯一键，需复活而非撞键）；
 * 4) 他人 / 不存在 / 已删除 Notebook 的聊天读取被拒绝；
 * 5) 新 Notebook 首次并发发送不撞唯一键；
 * 6) 流式竞态重建：消息对带回完整执行链路元数据，run 外键与检索工件来源重绑到存活新行；
 * 7) 第二阶段慢计算窗口（记忆整理 / 计划提取的追加模型调用）期间的删除同样不得穿透：
 *    Revision / 草稿工件零残留，非流式接口整体失败，流式 run 标记 CANCELED。
 */
@Testcontainers
@DisabledIfSystemProperty(named = "zhiqu.skipDockerTests", matches = "true",
        disabledReason = "Docker integration tests were explicitly disabled")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.MOCK, properties = {
        "app.cookie.secure=false",
})
class AiConversationLifecycleIntegrationTest {

    @Container
    @ServiceConnection
    static final MySQLContainer<?> MYSQL = new MySQLContainer<>("mysql:8.0.36")
            .withDatabaseName("zhiqu_test")
            .withUsername("zhiqu")
            .withPassword("zhiqu");

    /**
     * 内嵌假模型端点：请求体带 "stream":true 时返回 SSE 增量，否则返回普通 JSON。
     * blockGate 装载后，第 blockAtRequest 个请求会挂起直到放行，用于制造“模型响应中”的窗口
     * （流式/首次调用设 1；记忆整理等第二次调用设 2）。
     */
    private static HttpServer fakeModelServer;
    private static volatile CountDownLatch blockGate;
    private static volatile CountDownLatch enteredGate;
    private static volatile int blockAtRequest;
    /**
     * 按<b>请求体内容</b>拦一次模型调用，而不是按第几次。
     * 一轮问答里调几次模型取决于消息命中了哪些意图门，用序号定位等于把判据钉在一个会漂的数上。
     */
    private static volatile String blockWhenBodyContains;
    /** 记忆整理器系统提示词的开头，用来在请求体里认出这次调用是它发的。 */
    private static final String MEMORY_PROMPT_MARK = "你是长期记忆整理器";
    /** 检索改写器的提示词开头。 */
    private static final String REWRITE_PROMPT_MARK = "你是检索查询改写器";
    /** 用户消息里带着它，假模型就流式回一段 {@link #LONG_REPLY_CHARS} 字的回答（验证长回答整段入库）。 */
    private static final String LONG_REPLY_MARK = "请写一篇很长很长的回答";
    /** 第七十四轮第六遍 review：带这一句的非流式请求，假模型只回一句「已写入知识库」 */
    private static final String EMPTY_WIKI_MARK = "（只回自述）";
    /** 第八遍 review：带这一句的非流式请求，假模型回两行正文（看草稿预览有没有被压成一行） */
    private static final String TWO_LINES_MARK = "（回两行）";
    /** 第十遍 review：带这一句的流式请求，假模型在流的最后报 finish_reason=length（回答底下本来就有一条说明） */
    private static final String LENGTH_MARK = "（写到上限）";
    /** 第十三遍 review：带这一句的非流式请求，假模型回第七到十遍那几版存下来的样子 —— 「已写入」后面跟着拼进正文的那句说明（模型转述时加了「> 」） */
    private static final String LEGACY_NOTE_MARK = "（回旧版说明）";
    /** 第十四遍 review：带这一句的流式请求，假模型回一段真正文、后面跟着旧版那句说明 */
    private static final String LEGACY_WITH_BODY_MARK = "（正文加旧版说明）";
    private static final int LONG_REPLY_CHARS = 15_000;
    /** 最后一次改写调用的请求体；null 表示这一轮没有发生重试。 */
    private static volatile String lastRewriteRequestBody;

    /**
     * 从记忆整理请求体里切出「用户新消息」那一段。
     *
     * <p>整理器的输入依次是「当前长期记忆 / 用户新消息 / 助手回复摘要」三段。
     * 假端点必须只看中间那段：前后两段都会回显别处来的文本，在整个请求体上做 contains
     * 会把它们也算成「用户说了」。
     */
    private static String userSaidSection(String requestBody) {
        int from = requestBody.indexOf("用户新消息：");
        if (from < 0) {
            return "";
        }
        int to = requestBody.indexOf("助手回复摘要：", from);
        return to < 0 ? requestBody.substring(from) : requestBody.substring(from, to);
    }
    private static final java.util.concurrent.atomic.AtomicInteger requestCounter =
            new java.util.concurrent.atomic.AtomicInteger();
    /**
     * 最后一次<b>流式</b>请求的请求体。摘要判脏与否，唯一诚实的观察点就是「这一轮到底发给模型什么」——
     * 查库只能看到摘要还在，看不到它有没有被用上。只认流式：摘要器/记忆抽取自己也调模型，那些是非流式。
     */
    private static volatile String lastStreamingRequestBody;
    /** 假模型只对这一句回一个真的计划（见 startFakeModelServer）。 */
    private static final String PLAN_REQUEST = "把下周的工作计划生成任务";
    /** 只提到计划、没说要建的那一句：交给模型判断时，假模型对它调工具，对别的句子回「不需要」。 */
    private static final String ASK_PLAN_REQUEST = "帮我把下周的工作安排一下";
    /** 最近一次「交给模型判断」（tool_choice auto）的抽计划请求 / 最近一次强制的。 */
    private static volatile String lastAskPlanBody;
    private static volatile String lastForcedPlanBody;

    @BeforeAll
    static void startFakeModelServer() throws Exception {
        fakeModelServer = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        fakeModelServer.createContext("/v1/chat/completions", exchange -> {
            String requestBody = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            int seq = requestCounter.incrementAndGet();
            String bodyMarker = blockWhenBodyContains;
            if ((blockAtRequest > 0 && seq == blockAtRequest)
                    || (bodyMarker != null && requestBody.contains(bodyMarker))) {
                CountDownLatch entered = enteredGate;
                if (entered != null) {
                    entered.countDown();
                }
                CountDownLatch gate = blockGate;
                if (gate != null) {
                    try {
                        gate.await(20, TimeUnit.SECONDS);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    }
                }
            }
            boolean streaming = requestBody.contains("\"stream\":true") || requestBody.contains("\"stream\": true");
            // 记忆整理器要的是 JSON 数组；回「测试回复」的话 parseMemoryItems 永远返回空，
            // 草稿那条路径就一次也走不到（而判据会以为「本轮没有值得记的」）。
            String content = "测试回复";
            if (requestBody.contains(REWRITE_PROMPT_MARK)) {
                lastRewriteRequestBody = requestBody;
                content = "改写后的查询串";
            } else if (requestBody.contains(MEMORY_PROMPT_MARK)) {
                String said = userSaidSection(requestBody);
                // 按用户消息给不同条目：两条草稿内容不同，并发确认时「丢更新」才看得见。
                // 都回同一条的话，丢了一条也和成功合并长得一模一样。
                //
                // 只在「用户新消息」那一段里匹配，不扫整个请求体 —— 这个坑在本测试里踩了两次：
                //   ① 用「考研」做判别，而提示词自己举的例子就是 ["目标是 2027 年考研", …]，每次都命中；
                //   ② 改用「线性代数」，而提示词会回显「当前长期记忆」，第一条确认之后它也每次都命中。
                // 两次都是同一件事：contains 分不出「用户说了」和「文本里提到」。
                // 换词治不了（返回的条目最终会进记忆、再被回显），只能限定匹配区域 ——
                // 和判据里「剥掉注释再查」是同一个动作。
                content = said.contains("线性代数")
                        ? "[\\\"薄弱科目是线性代数\\\"]"
                        : said.contains("十点睡")
                        ? "[\\\"习惯每天十点睡\\\"]"
                        : said.contains("高等数学")
                        ? "[\\\"薄弱科目还有高等数学\\\"]"
                        : said.contains("六点起")
                        ? "[\\\"习惯六点起床\\\"]"
                        : "[\\\"不喜欢在早上学习\\\"]";
            }
            if (streaming) {
                lastStreamingRequestBody = requestBody;
            }
            String streamed = "data: {\"choices\":[{\"delta\":{\"content\":\"流式测试回复\"}}]}\n\ndata: [DONE]\n\n";
            if (streaming && requestBody.contains(EMPTY_WIKI_MARK)) {
                streamed = "data: {\"choices\":[{\"delta\":{\"content\":\"已将以上内容写入知识库。\"}" + (requestBody.contains(LENGTH_MARK) ? ",\"finish_reason\":\"length\"" : "")
                        + "}]}\n\ndata: [DONE]\n\n";
            }
            if (streaming && requestBody.contains(LEGACY_WITH_BODY_MARK)) {
                streamed = "data: {\"choices\":[{\"delta\":{\"content\":\"# 周会结论\\n下周三前交初稿。\\n\\n> （没有生成知识 Wiki 草稿：这次的回答里没有可以存进知识库的正文，知识库里什么也没有写。）\\n另：周五复盘。\"}}]}\n\ndata: [DONE]\n\n";
            }
            if (streaming && requestBody.contains(LEGACY_NOTE_MARK)) {
                streamed = "data: {\"choices\":[{\"delta\":{\"content\":\"已将以上内容写入知识库。\\n\\n> （没有生成知识 Wiki 草稿：这次的回答里没有可以存进知识库的正文，知识库里什么也没有写。）\"}}]}\n\ndata: [DONE]\n\n";
            }
            // 只有专门的那条判据会发这句话（新建的 Notebook，没有历史会回显它）
            if (streaming && requestBody.contains(LONG_REPLY_MARK)) {
                StringBuilder sse = new StringBuilder();
                for (int i = 0; i < LONG_REPLY_CHARS / 500; i++) {
                    sse.append("data: {\"choices\":[{\"delta\":{\"content\":\"").append("长".repeat(500)).append("\"}}]}\n\n");
                }
                streamed = sse.append("data: [DONE]\n\n").toString();
            }
            if (!streaming && requestBody.contains(EMPTY_WIKI_MARK) && !requestBody.contains(MEMORY_PROMPT_MARK) && !requestBody.contains(REWRITE_PROMPT_MARK)) {
                content = "已将以上内容写入知识库。";
            }
            if (!streaming && requestBody.contains(TWO_LINES_MARK) && !requestBody.contains(MEMORY_PROMPT_MARK) && !requestBody.contains(REWRITE_PROMPT_MARK)) {
                content = "第一行正文\\n第二行正文";
            }
            if (!streaming && requestBody.contains(LEGACY_NOTE_MARK) && !requestBody.contains(MEMORY_PROMPT_MARK) && !requestBody.contains(REWRITE_PROMPT_MARK)) {
                content = "已将以上内容写入知识库。\\n\\n> （没有生成知识 Wiki 草稿：这次的回答里没有可以存进知识库的正文，知识库里什么也没有写。）";
            }
            String nonStreamed = "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"" + content + "\"}}]}";
            // 抽计划那一步：请求里带着 create_study_plan 工具、而且是 PLAN_REQUEST 那句话时，像真模型一样回一个工具调用（任务 + 例行计划都有）。
            // 原来这里一律回「测试回复」，计划草稿那条路一次都走不到 —— 一份计划弹三个确认框就是这样没被看见的。
            // 只对那一句：「节点预期」表里「帮我生成任务」那一行写的就是「模型没解析出计划」，不能顺手把它的前提改掉
            boolean planTool = !streaming && requestBody.contains("\"create_study_plan\"");
            boolean askModel = planTool && requestBody.contains("\"tool_choice\":\"auto\"");
            if (askModel) {
                lastAskPlanBody = requestBody;
            } else if (planTool) {
                lastForcedPlanBody = requestBody;
            }
            // 只看「用户刚才的请求」那一段：系统提示里拿「帮我把下周的工作安排一下」当例子，在整个请求体上 contains 每次都命中
            // （这个坑第一次跑就踩了 —— 「看看计划合不合理」也被当成要建，出了草稿）
            boolean userAsked = requestBody.contains("用户刚才的请求：\\n" + ASK_PLAN_REQUEST)
                    || requestBody.contains("用户刚才的请求：\\n" + PLAN_REQUEST);
            // 结构化输出那条回退路（不带工具、要一段 JSON）：对「看看计划合不合理」照样给一份计划 ——
            // 模型说了不要之后要是还走这条路，就会硬抽出草稿；这样那道「模型没调工具就不再硬抽」才看得见
            if (!streaming && !planTool && requestBody.contains("用户刚才的请求：\\n帮我看看下周的计划合不合理")) {
                nonStreamed = "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":"
                        + "\"{\\\"tasks\\\":[{\\\"title\\\":\\\"硬抽出来的任务\\\",\\\"deadline\\\":\\\"2026-12-02 18:00:00\\\"}],\\\"routines\\\":[]}\"}}]}";
            }
            // 不支持工具调用的模型走结构化输出抽计划：对 PLAN_REQUEST 照样给一份（第十遍 review 的判据要一份真的计划，才走得到写回建议计划那一步；
            // 第三百零二轮 F13 起 SenseNova 非流式也复用流式适配器，因此同时覆盖 streaming=true 的计划抽取请求）
            if (!planTool && requestBody.contains("用户刚才的请求：\\n" + PLAN_REQUEST)) {
                String planPayload = "{\\\"tasks\\\":[{\\\"title\\\":\\\"结构化抽出来的任务\\\",\\\"deadline\\\":\\\"2026-12-02 18:00:00\\\"}],\\\"routines\\\":[]}";
                if (streaming) {
                    streamed = "data: {\"choices\":[{\"delta\":{\"content\":\"" + planPayload + "\"}}]}\n\ndata: [DONE]\n\n";
                } else {
                    nonStreamed = "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"" + planPayload + "\"}}]}";
                }
            }
            if (askModel && !userAsked) {
                nonStreamed = "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"不需要\"},\"finish_reason\":\"stop\"}]}";
            } else if (planTool && userAsked) {
                nonStreamed = "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":null,\"tool_calls\":[{\"id\":\"call_1\","
                        + "\"type\":\"function\",\"function\":{\"name\":\"create_study_plan\",\"arguments\":"
                        + "\"{\\\"tasks\\\":[{\\\"title\\\":\\\"整理季度汇报材料\\\",\\\"deadline\\\":\\\"2026-12-02 18:00:00\\\"},"
                        + "{\\\"title\\\":\\\"提交报销单\\\",\\\"deadline\\\":\\\"2026-12-04 12:00:00\\\"}],"
                        + "\\\"routines\\\":[{\\\"title\\\":\\\"下班前写工作日志\\\",\\\"frequency\\\":\\\"DAILY\\\"}]}\"}}]},"
                        + "\"finish_reason\":\"tool_calls\"}]}";
            }
            byte[] body = (streaming ? streamed : nonStreamed).getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", streaming ? "text/event-stream" : "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            }
        });
        fakeModelServer.setExecutor(Executors.newCachedThreadPool());
        fakeModelServer.start();
    }

    @AfterAll
    static void stopFakeModelServer() {
        if (fakeModelServer != null) {
            fakeModelServer.stop(0);
        }
    }

    @Autowired
    private AiService aiService;

    @Autowired
    private AiWorkspaceService aiWorkspaceService;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private LongTermMemoryStore memoryStore;

    @Autowired
    private com.zhiqu.service.StudyTaskService studyTaskService;

    @Autowired
    private com.zhiqu.service.UserService userService;

    @Autowired
    private com.zhiqu.common.BusinessClock businessClock;

    private Long userId;
    private Long modelId;

    @BeforeEach
    void createUserAndModel() {
        blockGate = null;
        enteredGate = null;
        blockAtRequest = 0;
        blockWhenBodyContains = null;
        requestCounter.set(0);
        lastStreamingRequestBody = null;
        lastRewriteRequestBody = null;
        userId = seedUser();
        modelId = createModel(userId);
    }

    private Long seedUser() {
        String username = "ai_conv_" + UUID.randomUUID().toString().replace("-", "");
        jdbcTemplate.update(
                "INSERT INTO sys_user(username, password, nickname, role, deleted) VALUES (?, ?, ?, 'USER', 0)",
                username, "test-password", "Ai Conv Test");
        Long id = jdbcTemplate.queryForObject("SELECT id FROM sys_user WHERE username = ?", Long.class, username);
        assertNotNull(id);
        return id;
    }

    private Long createModel(Long ownerId) {
        String apiUrl = "http://127.0.0.1:" + fakeModelServer.getAddress().getPort() + "/v1/chat/completions";
        Map<String, Object> model = aiService.saveModel(ownerId, null, Map.of(
                "providerType", "OPENAI_COMPATIBLE",
                "displayName", "fake-endpoint",
                "apiUrl", apiUrl,
                "apiKey", "sk-test",
                "modelName", "fake-model"));
        return ((Number) model.get("id")).longValue();
    }

    private Long createNotebook(Long ownerId, String title) {
        Map<String, Object> notebook = aiWorkspaceService.createNotebook(ownerId, Map.of("title", title));
        return ((Number) notebook.get("id")).longValue();
    }

    /** 中性消息：避开 wiki 写入 / 任务创建 / 记忆整理的意图词，聊天路径只调一次模型 */
    private Map<String, Object> chat(Long ownerId, Long notebookId, String text) {
        return aiService.chat(ownerId, text, modelId, false, "OFF", notebookId);
    }

    private Map<String, Object> conversationRow(Long ownerId, Long notebookId) {
        return jdbcTemplate.queryForMap(
                "SELECT id, deleted FROM ai_conversation WHERE user_id = ? AND conversation_key = ?",
                ownerId, AiConversation.notebookKey(notebookId));
    }

    /**
     * 第七十四轮第六遍 review：用户要写进知识库、模型只回一句「已将以上内容写入知识库」—— 洗完草稿是空的。
     * 原来照样建一条空草稿（摘要是空的），要到合入时才报错；现在不建，回答照常存。
     */
    @Test
    void aReplyThatIsOnlyAWriteClaimCreatesNoEmptyDraft() {
        Long notebookId = createNotebook(userId, "只回自述");
        Integer before = jdbcTemplate.queryForObject("SELECT COUNT(*) FROM user_knowledge_revision WHERE user_id = ?", Integer.class, userId);
        Map<String, Object> result = aiService.chat(userId, "把这次的结论写进知识库" + EMPTY_WIKI_MARK, modelId, false, "OFF", notebookId);
        Integer after = jdbcTemplate.queryForObject("SELECT COUNT(*) FROM user_knowledge_revision WHERE user_id = ?", Integer.class, userId);
        assertEquals(before, after, "洗完是空的草稿不该建");
        assertTrue(String.valueOf(result.get("reply")).contains("已将以上内容写入知识库"), "回答照常回：" + result);
        assertTrue(String.valueOf(result.get("notice")).contains("没有生成知识 Wiki 草稿"), "第七遍 review：没建草稿要照实说，不让那句「已写入」冒充存上了：" + result);
        Map<String, Object> saved = jdbcTemplate.queryForMap("SELECT content, notice FROM ai_message WHERE user_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1", userId);
        assertTrue(String.valueOf(saved.get("notice")).contains("没有生成知识 Wiki 草稿"), "说明要跟着这条回答存下来（刷新之后也在）：" + saved);
        assertFalse(String.valueOf(saved.get("content")).contains("没有生成知识 Wiki 草稿"),
                "第十一遍 review：说明不拼进回答正文（拼进去的那几版，下一轮得认出它、给它让位置、防它混进草稿）：" + saved);
    }

    /** 第七十四轮第六遍 review：工作区的 Wiki 草稿工件洗完是空的 —— 确认时当场说，不建一条空草稿（原来要到合入时才报错） */
    @Test
    void confirmingAWikiArtifactThatIsOnlyAWriteClaimIsRefused() {
        jdbcTemplate.update("INSERT INTO ai_agent_run(user_id, status, agent_mode) VALUES (?, 'DONE', 'AUTO')", userId);
        long run = jdbcTemplate.queryForObject("SELECT MAX(id) FROM ai_agent_run WHERE user_id = ?", Long.class, userId);
        jdbcTemplate.update("INSERT INTO ai_agent_artifact(run_id, artifact_type, title, content_json, status) VALUES (?, 'WIKI_DRAFT', '只有自述', ?, 'DRAFT')",
                run, "{\"title\":\"只有自述\",\"content\":\"已将以上内容写入知识库。\"}");
        long artifact = jdbcTemplate.queryForObject("SELECT MAX(id) FROM ai_agent_artifact WHERE run_id = ?", Long.class, run);
        Integer before = jdbcTemplate.queryForObject("SELECT COUNT(*) FROM user_knowledge_revision WHERE user_id = ?", Integer.class, userId);
        RuntimeException refused = assertThrows(RuntimeException.class, () -> aiWorkspaceService.confirmArtifact(userId, artifact, null));
        assertTrue(refused.getMessage().contains("没有正文"), refused.getMessage());
        assertEquals(before, jdbcTemplate.queryForObject("SELECT COUNT(*) FROM user_knowledge_revision WHERE user_id = ?", Integer.class, userId),
                "空的 Wiki 草稿不该建");

        jdbcTemplate.update("INSERT INTO ai_agent_artifact(run_id, artifact_type, title, content_json, status) VALUES (?, 'WIKI_DRAFT', '有正文', ?, 'DRAFT')",
                run, "{\"title\":\"有正文\",\"content\":\"```markdown\\n# 有正文\\n```\\n已将以上内容写入知识库。\"}");
        long good = jdbcTemplate.queryForObject("SELECT MAX(id) FROM ai_agent_artifact WHERE run_id = ?", Long.class, run);
        aiWorkspaceService.confirmArtifact(userId, good, null);
        assertEquals(1, jdbcTemplate.queryForObject("SELECT content_cleaned FROM user_knowledge_revision WHERE user_id = ? ORDER BY id DESC LIMIT 1", Integer.class, userId),
                "对照：有正文的照常建，标记洗过");
        assertEquals("# 有正文", jdbcTemplate.queryForObject(
                "SELECT summary FROM knowledge_patch_set WHERE user_id = ? ORDER BY id DESC LIMIT 1", String.class, userId),
                "第七遍 review：待合入变更的摘要照洗过的草稿写（原来是原文：包的那层、自述行都在）");
    }

    /** 第七遍 review：同一条消息已经有待合入的批次时复用它 —— 查空放在复用之后，能复用的不再被拒 */
    @Test
    void aSecondEmptyWikiArtifactOfTheSameMessageReusesThePendingPatchSet() {
        Long notebookId = createNotebook(userId, "同一条消息两个 Wiki 工件");
        chat(userId, notebookId, "随便聊一句");
        long message = jdbcTemplate.queryForObject("SELECT MAX(id) FROM ai_message WHERE user_id = ?", Long.class, userId);
        jdbcTemplate.update("INSERT INTO ai_agent_run(user_id, status, agent_mode) VALUES (?, 'DONE', 'AUTO')", userId);
        long run = jdbcTemplate.queryForObject("SELECT MAX(id) FROM ai_agent_run WHERE user_id = ?", Long.class, userId);
        jdbcTemplate.update("INSERT INTO ai_agent_artifact(run_id, artifact_type, title, content_json, status, source_message_id) VALUES (?, 'WIKI_DRAFT', '第一个', ?, 'DRAFT', ?)",
                run, "{\"title\":\"第一个\",\"content\":\"有正文\"}", message);
        long first = jdbcTemplate.queryForObject("SELECT MAX(id) FROM ai_agent_artifact WHERE run_id = ?", Long.class, run);
        jdbcTemplate.update("INSERT INTO ai_agent_artifact(run_id, artifact_type, title, content_json, status, source_message_id) VALUES (?, 'WIKI_DRAFT', '第二个', ?, 'DRAFT', ?)",
                run, "{\"title\":\"第二个\",\"content\":\"已将以上内容写入知识库。\"}", message);
        long second = jdbcTemplate.queryForObject("SELECT MAX(id) FROM ai_agent_artifact WHERE run_id = ?", Long.class, run);
        aiWorkspaceService.confirmArtifact(userId, first, null);
        aiWorkspaceService.confirmArtifact(userId, second, null);   // 原来先查空：这里抛「没有正文」，工件永远停在 DRAFT
        assertEquals("CONFIRMED", jdbcTemplate.queryForObject("SELECT status FROM ai_agent_artifact WHERE id = ?", String.class, second));
    }

    /** 第八遍 review：上一遍那句「没有生成」只加在网页不走的非流式那一路；流式这一路（WIKI_CURATOR）原来照样拿那句话造工件，确认时被拒、永远停在草稿 */
    @Test
    void theStreamingCuratorMakesNoDraftFromAWriteClaimAndSaysSo() throws Exception {
        Long noTools = noToolsModel();
        Long notebookId = createNotebook(userId, "流式只回自述");
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "把这次的结论写进知识库" + EMPTY_WIKI_MARK, noTools, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        Long run = latestRunId(userId, notebookId);
        assertEquals(0, jdbcTemplate.queryForObject("SELECT COUNT(*) FROM ai_agent_artifact WHERE run_id = ? AND artifact_type = 'WIKI_DRAFT'", Integer.class, run),
                "回答只有一句「已写入」，不该造 Wiki 草稿工件");
        Map<String, Object> curator = jdbcTemplate.queryForMap("SELECT status, public_summary FROM ai_agent_task WHERE run_id = ? AND agent_type = 'WIKI_CURATOR'", run);
        assertEquals("SKIPPED", curator.get("status"));
        assertTrue(String.valueOf(curator.get("public_summary")).contains("没有生成知识 Wiki 草稿"), "执行轨迹里要照实说：" + curator);
        String notice = jdbcTemplate.queryForObject("SELECT notice FROM ai_message WHERE user_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1", String.class, userId);
        assertTrue(String.valueOf(notice).contains("没有生成知识 Wiki 草稿"), "第九遍 review：说明要跟着这条回答存下来（刷新之后也在），不能只弹一下：" + notice);

        // 第十遍 review：run 完成时建议计划和两条说明都要可见，两条说明用空格连（页面上不换行）
        Long withPlan = createNotebook(userId, "流式自述加计划");
        Long before3 = latestRunId(userId, withPlan);
        aiService.streamChat(userId, PLAN_REQUEST + "，写进知识库" + EMPTY_WIKI_MARK + LENGTH_MARK, noTools, false, "OFF", withPlan, "AUTO", Map.of());
        awaitRunAfter(userId, withPlan, before3);
        Map<String, Object> last = jdbcTemplate.queryForMap("SELECT notice, suggested_plan_json FROM ai_message WHERE user_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1", userId);
        assertNotNull(last.get("suggested_plan_json"), "run 已完成，建议计划还没进库：" + last);
        String both = String.valueOf(last.get("notice"));
        assertTrue(both.contains("单次输出的上限") && both.contains("没有生成知识 Wiki 草稿") && !both.contains("\n"), "两条说明都要在、用空格连：" + both);

        Long control = createNotebook(userId, "流式有正文");   // 另一个 Notebook：同一个的话历史里带着上一句，假模型又回「已写入」
        Long before2 = latestRunId(userId, control);
        aiService.streamChat(userId, "把这段写进知识库", noTools, false, "OFF", control, "AUTO", Map.of());
        awaitRunAfter(userId, control, before2);
        assertEquals(1, jdbcTemplate.queryForObject("SELECT COUNT(*) FROM ai_agent_artifact WHERE run_id = ? AND artifact_type = 'WIKI_DRAFT'", Integer.class,
                latestRunId(userId, control)), "对照：回答有正文时照常造工件");
    }

    /**
     * 第一百二十七轮：普通聊天也按顺序列出每一步，存进 ai_message.steps_json、列表接口读得回来。
     * 计划草稿那一步在 COMMIT 里才出（completeAssistantMessage 之后）—— 存库要在 COMMIT 之后，不然这一步没进去。
     */
    @Test
    @SuppressWarnings("unchecked")
    void 普通聊天的步骤按顺序存下来() throws Exception {
        Long notebookId = createNotebook(userId, "普通聊天的步骤");
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, PLAN_REQUEST, modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        String raw = jdbcTemplate.queryForObject("SELECT steps_json FROM ai_message WHERE user_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1", String.class, userId);
        // run 一标成完成就读（awaitRunAfter 只等这个）：步骤要在那之前已经进库
        assertNotNull(raw, "run 已经完成了，步骤还没进 steps_json（原来写在事务之后）");
        java.util.List<Map<String, Object>> steps = (java.util.List<Map<String, Object>>) new com.fasterxml.jackson.databind.ObjectMapper().readValue(raw, Map.class).get("steps");
        java.util.List<String> kinds = steps.stream().map(st -> String.valueOf(st.get("kind"))).toList();
        assertTrue(kinds.contains("plan"), "计划草稿那一步（COMMIT 里出的）没进库：" + kinds);
        Map<String, Object> plan = steps.stream().filter(st -> "plan".equals(st.get("kind"))).findFirst().orElseThrow();
        assertTrue(String.valueOf(plan.get("summary")).matches(".*\\d+ 个任务.*等你确认"), "计划草稿那一步要说几个任务、等确认：" + plan);
        assertTrue(steps.stream().noneMatch(st -> "running".equals(st.get("status"))), "收尾了还有 running 的：" + steps);
        java.util.List<Map<String, Object>> rows = aiService.getRecentChatMessages(userId, notebookId, 20, null);
        Map<String, Object> last = rows.get(rows.size() - 1);
        assertNotNull(last.get("steps"), "列表接口没带步骤：一刷新就没了");
        assertNull(rows.get(rows.size() - 2).get("steps"), "用户的那条不该有步骤");
    }

    /** 第八遍 review：上一轮没建草稿；这一轮再说「存进知识库」、模型又只回一句「已写入」时，也不建（上一轮的回答里没有可以当正文的东西） */
    @Test
    void theNoDraftNoteFromTheLastTurnIsNotTakenAsDraftContent() {
        Long notebookId = createNotebook(userId, "两轮都只回自述");
        Integer before = jdbcTemplate.queryForObject("SELECT COUNT(*) FROM user_knowledge_revision WHERE user_id = ?", Integer.class, userId);
        aiService.chat(userId, "把这次的结论写进知识库" + EMPTY_WIKI_MARK, modelId, false, "OFF", notebookId);
        aiService.chat(userId, "把上面的存进知识库" + EMPTY_WIKI_MARK, modelId, false, "OFF", notebookId);
        assertEquals(before, jdbcTemplate.queryForObject("SELECT COUNT(*) FROM user_knowledge_revision WHERE user_id = ?", Integer.class, userId),
                "系统补的那句被当成了草稿正文");
    }

    /**
     * 第十三遍 review：第七到十遍那几版把「没有生成知识 Wiki 草稿」拼进了回答正文，库里存着这样的消息。
     * 第十二遍那版在共用的清洗里只认一字不差的那一行 —— 被转述成「> （…）」就认不出，那句说明成了一条草稿的全部正文；
     * 现在由 AI 助手取正文时去掉（这一轮的回答、上一条回答都去）。
     */
    @Test
    void theLegacyNoDraftSentenceInARepliedMessageIsNotDraftContent() {
        Long notebookId = createNotebook(userId, "旧版说明");
        Integer before = jdbcTemplate.queryForObject("SELECT COUNT(*) FROM user_knowledge_revision WHERE user_id = ?", Integer.class, userId);
        aiService.chat(userId, "把这次的结论写进知识库" + LEGACY_NOTE_MARK, modelId, false, "OFF", notebookId);
        String stored = jdbcTemplate.queryForObject("SELECT content FROM ai_message WHERE user_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1", String.class, userId);
        assertTrue(stored.contains("> （没有生成知识 Wiki 草稿"), "这条判据的前提：库里那条回答带着旧版的那句说明：" + stored);
        assertEquals(before, jdbcTemplate.queryForObject("SELECT COUNT(*) FROM user_knowledge_revision WHERE user_id = ?", Integer.class, userId),
                "这一轮的回答里那句说明被当成了草稿正文");
        aiService.chat(userId, "把上面的存进知识库" + LEGACY_NOTE_MARK, modelId, false, "OFF", notebookId);
        assertEquals(before, jdbcTemplate.queryForObject("SELECT COUNT(*) FROM user_knowledge_revision WHERE user_id = ?", Integer.class, userId),
                "上一条回答里那句说明被当成了草稿正文");
    }

    /** 第十四遍 review：上一遍只在非流式那一路去掉旧版那句；网页走的流式那一路（WIKI_CURATOR）拿这一轮的回答造工件，照样把它当了正文 */
    @Test
    void theStreamingCuratorDropsTheLegacyNoDraftSentenceToo() throws Exception {
        Long noTools = noToolsModel();
        Long notebookId = createNotebook(userId, "流式旧版说明");
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "把这次的结论写进知识库" + LEGACY_NOTE_MARK, noTools, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        String stored = jdbcTemplate.queryForObject("SELECT content FROM ai_message WHERE user_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1", String.class, userId);
        assertTrue(stored.contains("> （没有生成知识 Wiki 草稿"), "这条判据的前提：这一轮的回答带着旧版的那句说明：" + stored);
        assertEquals(0, jdbcTemplate.queryForObject("SELECT COUNT(*) FROM ai_agent_artifact WHERE run_id = ? AND artifact_type = 'WIKI_DRAFT'", Integer.class,
                latestRunId(userId, notebookId)), "流式那一路：回答里那句说明被当成了草稿正文，造了 Wiki 草稿工件");

        Long withBody = createNotebook(userId, "流式正文加旧版说明");
        Long before2 = latestRunId(userId, withBody);
        aiService.streamChat(userId, "把这次的结论写进知识库" + LEGACY_WITH_BODY_MARK, noTools, false, "OFF", withBody, "AUTO", Map.of());
        awaitRunAfter(userId, withBody, before2);
        String artifact = jdbcTemplate.queryForObject("SELECT content_json FROM ai_agent_artifact WHERE run_id = ? AND artifact_type = 'WIKI_DRAFT'", String.class,
                latestRunId(userId, withBody));
        assertTrue(artifact.contains("下周三前交初稿") && !artifact.contains("没有生成知识 Wiki 草稿"), "有正文时造工件，但那句说明不跟着进去：" + artifact);
        assertTrue(artifact.contains("下周三前交初稿。\\n\\n另：周五复盘。"), "第十五遍 review：去那一行时不连带前面的空行（两段并成一段）：" + artifact);
    }

    /** 不支持工具调用的模型（SENSENOVA，线上格式和 OpenAI 一样）：没有 Wiki 工具循环，兜底的 WIKI_CURATOR 才会拿回答造工件 */
    private Long noToolsModel() {
        String apiUrl = "http://127.0.0.1:" + fakeModelServer.getAddress().getPort() + "/v1/chat/completions";
        return ((Number) aiService.saveModel(userId, null, Map.of("providerType", "SENSENOVA", "displayName", "no-tools",
                "apiUrl", apiUrl, "apiKey", "sk-test", "modelName", "fake-model")).get("id")).longValue();
    }

    /** 第八遍 review：回答里的「草稿摘要」原来压成一行（多行的正文、开头的代码块都挤在一起） */
    @Test
    void theDraftPreviewInTheReplyKeepsItsLines() {
        Long notebookId = createNotebook(userId, "两行正文");
        Map<String, Object> result = aiService.chat(userId, "把这段写进知识库" + TWO_LINES_MARK, modelId, false, "OFF", notebookId);
        assertTrue(String.valueOf(result).contains("第一行正文\n第二行正文"), "预览被压成了一行：" + result);
    }

    @Test
    void deletingLastNotebookKeepsARealEmptyWorkspace() {
        assertTrue(aiWorkspaceService.listNotebooks(userId).isEmpty(),
                "读取 Notebook 列表不应隐式创建默认 Notebook");
        Long notebookId = createNotebook(userId, "可删除的唯一 Notebook");
        assertEquals(1, aiWorkspaceService.listNotebooks(userId).size());

        aiWorkspaceService.deleteNotebook(userId, notebookId);

        assertTrue(aiWorkspaceService.listNotebooks(userId).isEmpty(),
                "删除最后一个 Notebook 后刷新仍应为空");
    }

    @Test
    void notebooksKeepIndependentChatHistories() {
        Long first = createNotebook(userId, "Notebook A");
        Long second = createNotebook(userId, "Notebook B");

        chat(userId, first, "A 的问题");
        chat(userId, second, "B 的问题");

        List<Map<String, Object>> firstHistory = aiService.getRecentChatMessages(userId, first, 50);
        List<Map<String, Object>> secondHistory = aiService.getRecentChatMessages(userId, second, 50);
        assertEquals(2, firstHistory.size());
        assertEquals(2, secondHistory.size());
        assertEquals("A 的问题", firstHistory.get(0).get("content"));
        assertEquals("B 的问题", secondHistory.get(0).get("content"));
    }

    /**
     * 游标要能翻到<b>更早</b>的消息，而且翻的时候不重不漏。
     *
     * <h2>在此之前更早的消息是看不到的</h2>
     *
     * <p>前端固定要最近 50 条，服务端封顶 100 条，没有任何游标 —— 比这更早的消息
     * 在界面上永远翻不到。它们没被删（滚动摘要还在用它们），只是用户够不着，
     * 而界面写着「已同步 N 条历史消息」，看起来像是只剩这些了。
     *
     * <h2>为什么用 id 不用时间戳</h2>
     *
     * <p>同一毫秒插入的两条消息 {@code created_at} 相同。用时间戳当游标，
     * 要么其中一条永远翻不到，要么每次都把它重新翻出来。这里造的 6 条消息就是
     * 连续写入的 —— 时间戳游标在这个数据上会当场出错。
     */
    @Test
    void 游标必须能翻到更早的消息且不重不漏() {
        Long notebookId = createNotebook(userId, "翻页 Notebook");
        for (int i = 1; i <= 3; i++) {
            chat(userId, notebookId, "第" + i + "轮");
        }
        List<Map<String, Object>> all = aiService.getRecentChatMessages(userId, notebookId, 50);
        assertEquals(6, all.size(), "下界：三轮问答应当是 6 条消息，否则下面翻页翻的是空气");

        // 只要最近 2 条 —— 模拟「一页装不下」
        List<Map<String, Object>> page1 = aiService.getRecentChatMessages(userId, notebookId, 2, null);
        assertEquals(2, page1.size());
        assertEquals(all.get(4).get("id"), page1.get(0).get("id"), "第一页必须是最新的那一页");
        assertEquals(all.get(5).get("id"), page1.get(1).get("id"));

        // 往更早翻一页
        Long cursor = ((Number) page1.get(0).get("id")).longValue();
        List<Map<String, Object>> page2 = aiService.getRecentChatMessages(userId, notebookId, 2, cursor);
        assertEquals(2, page2.size());
        assertEquals(all.get(2).get("id"), page2.get(0).get("id"),
                "第二页必须紧接着第一页往前，不能跳过也不能重复");
        assertEquals(all.get(3).get("id"), page2.get(1).get("id"));

        // 再翻一页，取到最早的两条
        cursor = ((Number) page2.get(0).get("id")).longValue();
        List<Map<String, Object>> page3 = aiService.getRecentChatMessages(userId, notebookId, 2, cursor);
        assertEquals(2, page3.size());
        assertEquals(all.get(0).get("id"), page3.get(0).get("id"));
        assertEquals("第1轮", page3.get(0).get("content"), "翻到头应当是第一轮的提问");

        // 翻到头之后必须是空的 —— 前端据此收起「加载更早」按钮
        cursor = ((Number) page3.get(0).get("id")).longValue();
        assertTrue(aiService.getRecentChatMessages(userId, notebookId, 2, cursor).isEmpty(),
                "翻到头之后必须返回空列表；返回非空的话前端的「加载更早」按钮永远收不起来");

        // 三页合起来必须正好是全部，且顺序一致 —— 这条挡住「不重不漏」的两个方向
        List<Object> paged = new ArrayList<>();
        for (Map<String, Object> row : page3) paged.add(row.get("id"));
        for (Map<String, Object> row : page2) paged.add(row.get("id"));
        for (Map<String, Object> row : page1) paged.add(row.get("id"));
        List<Object> expected = new ArrayList<>();
        for (Map<String, Object> row : all) expected.add(row.get("id"));
        assertEquals(expected, paged, "逐页翻完必须正好覆盖全部消息，顺序一致");
    }

    /** 游标不得成为越权的口子：它只是个 id，越不过 notebook 归属检查。 */
    @Test
    void 游标不得绕过归属检查() {
        Long mine = createNotebook(userId, "我的 Notebook");
        chat(userId, mine, "我的问题");
        List<Map<String, Object>> mineHistory = aiService.getRecentChatMessages(userId, mine, 50);
        Long myMessageId = ((Number) mineHistory.get(0).get("id")).longValue();

        assertThrows(BusinessException.class,
                () -> aiService.getRecentChatMessages(userId, 999_999L, 50, myMessageId),
                "带上游标也不能读别人的（或不存在的）notebook —— 归属检查在取数之前");
    }

    @Test
    void deletingNotebookClearsOnlyItsChatHistory() {
        Long removed = createNotebook(userId, "待删除 Notebook");
        Long retained = createNotebook(userId, "保留 Notebook");
        chat(userId, removed, "应删除的问题");
        chat(userId, retained, "应保留的问题");

        aiWorkspaceService.deleteNotebook(userId, removed);

        Integer removedLiveMessages = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_message m JOIN ai_conversation c ON c.id = m.conversation_id "
                        + "WHERE c.user_id = ? AND c.conversation_key = ? AND m.deleted = 0",
                Integer.class, userId, AiConversation.notebookKey(removed));
        assertEquals(0, removedLiveMessages);
        assertThrows(BusinessException.class, () -> aiService.getRecentChatMessages(userId, removed, 50));
        assertThrows(BusinessException.class, () -> aiWorkspaceService.listRuns(userId, removed));

        List<Map<String, Object>> retainedHistory = aiService.getRecentChatMessages(userId, retained, 50);
        assertEquals(2, retainedHistory.size());
        assertEquals("应保留的问题", retainedHistory.get(0).get("content"));
    }

    /**
     * 清空记忆必须<b>立即完成</b>，不被在途的慢请求阻塞；而那个在途请求整轮作废。
     *
     * <p>原来的名字是 {@code …DoesNotResurrectStaleHistory}，钉的是「复活后只包含清空之后的
     * 新问答对」。按 ADR-0002 反转之后连新问答对也不留，所以断言改成「对话区彻底为空」——
     * 比原来更强：原来允许一对新消息存在，现在一条都不许有。
     *
     * <p><b>「清空不被阻塞」这一半没变</b>，而且是这条判据真正独有的东西：
     * 它在模型响应中途（不持锁）调 clearMemory，要求它当场返回，不等那个慢请求。
     * 别因为断言改了就以为这条判据和上面几条重复了。
     */
    @Test
    void clearMemoryDuringInFlightChatCompletesImmediatelyAndVoidsTheTurn() throws Exception {
        Long notebookId = createNotebook(userId, "清空竞态");
        chat(userId, notebookId, "你好");
        assertEquals(2, aiService.getRecentChatMessages(userId, notebookId, 50).size());

        requestCounter.set(0);
        blockAtRequest = 1;
        enteredGate = new CountDownLatch(1);
        blockGate = new CountDownLatch(1);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<Map<String, Object>> inFlight = pool.submit(() -> chat(userId, notebookId, "第二个问题"));
            assertTrue(enteredGate.await(10, TimeUnit.SECONDS), "假模型端点应已收到请求");
            // 模型响应中(不持锁)清空记忆:必须立即完成,不被慢请求阻塞
            long startedAt = System.currentTimeMillis();
            aiService.clearMemory(userId);
            long elapsed = System.currentTimeMillis() - startedAt;
            assertTrue(elapsed < 5_000,
                    "清空必须立即返回，不等在途的慢请求；实际耗时 " + elapsed + "ms");
            blockGate.countDown();
            ExecutionException error = assertThrows(ExecutionException.class,
                    () -> inFlight.get(30, TimeUnit.SECONDS));
            assertInstanceOf(BusinessException.class, error.getCause());
        } finally {
            pool.shutdownNow();
        }

        Integer liveMessages = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_message m JOIN ai_conversation c ON c.id = m.conversation_id "
                        + "WHERE c.user_id = ? AND c.conversation_key = ? AND m.deleted = 0",
                Integer.class, userId, AiConversation.notebookKey(notebookId));
        assertEquals(0, liveMessages, "清空之后对话区必须彻底为空：旧历史不得重现，在途那一轮也不得落库");
    }

    @Test
    void deleteNotebookDuringInFlightChatRejectsLateWrite() throws Exception {
        Long notebookId = createNotebook(userId, "删除竞态");
        chat(userId, notebookId, "你好");

        requestCounter.set(0);
        blockAtRequest = 1;
        enteredGate = new CountDownLatch(1);
        blockGate = new CountDownLatch(1);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<Map<String, Object>> inFlight = pool.submit(() -> chat(userId, notebookId, "迟到的写入"));
            assertTrue(enteredGate.await(10, TimeUnit.SECONDS));
            aiWorkspaceService.deleteNotebook(userId, notebookId);
            blockGate.countDown();
            ExecutionException error = assertThrows(ExecutionException.class,
                    () -> inFlight.get(30, TimeUnit.SECONDS));
            assertInstanceOf(BusinessException.class, error.getCause());
        } finally {
            pool.shutdownNow();
        }
        // 会话已随 notebook 级联软删,且没有任何迟到消息以活动状态漏进去
        assertEquals(1, ((Number) conversationRow(userId, notebookId).get("deleted")).intValue());
        Integer liveMessages = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_message m JOIN ai_conversation c ON c.id = m.conversation_id "
                        + "WHERE c.user_id = ? AND c.conversation_key = ? AND m.deleted = 0",
                Integer.class, userId, AiConversation.notebookKey(notebookId));
        assertEquals(0, liveMessages);
        assertThrows(BusinessException.class, () -> aiService.getRecentChatMessages(userId, notebookId, 50));
    }

    @Test
    void clearMemoryThenSameNotebookCanChatAgain() {
        Long notebookId = createNotebook(userId, "清空后复聊");
        chat(userId, notebookId, "你好");
        aiService.clearMemory(userId);
        assertEquals(1, ((Number) conversationRow(userId, notebookId).get("deleted")).intValue());

        // 关键回归:软删行仍占用 (user_id, conversation_key) 唯一键,再次聊天必须复活同一行而不是撞键
        chat(userId, notebookId, "清空后再见");
        Map<String, Object> revived = conversationRow(userId, notebookId);
        assertEquals(0, ((Number) revived.get("deleted")).intValue());
        List<Map<String, Object>> visible = aiService.getRecentChatMessages(userId, notebookId, 50);
        assertEquals(2, visible.size());
        assertEquals("清空后再见", visible.get(0).get("content"));
        Integer rows = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_conversation WHERE user_id = ? AND conversation_key = ?",
                Integer.class, userId, AiConversation.notebookKey(notebookId));
        assertEquals(1, rows);
    }

    @Test
    void chatReadIsRejectedForForeignMissingOrDeletedNotebook() {
        assertThrows(BusinessException.class, () -> aiService.getRecentChatMessages(userId, 999_999L, 50));

        Long otherUserId = seedUser();
        Long foreignNotebookId = createNotebook(otherUserId, "他人 Notebook");
        assertThrows(BusinessException.class, () -> aiService.getRecentChatMessages(userId, foreignNotebookId, 50));

        Long notebookId = createNotebook(userId, "待删 Notebook");
        chat(userId, notebookId, "你好");
        aiWorkspaceService.deleteNotebook(userId, notebookId);
        assertThrows(BusinessException.class, () -> aiService.getRecentChatMessages(userId, notebookId, 50));
    }

    /** 等待最近一次流式 AgentRun 落到终态（MOCK 环境拿不到 SseEmitter 完成回调，轮询 DB 状态） */
    private String latestContent(Long ownerId, String role) {
        return jdbcTemplate.queryForObject(
                "SELECT content FROM ai_message WHERE user_id = ? AND role = ? ORDER BY id DESC LIMIT 1",
                String.class, ownerId, role);
    }

    /**
     * 执行轨迹不能说做了没做的事（2026-10-03 走主流程）：只提到「计划」、没说要建任务时不出草稿（这是故意的），
     * 原来 PLANNER 那一步照样写「计划草稿已整理」—— 用户在轨迹里看到它，却等不到确认框。
     */
    @Test
    void 没有出计划草稿时轨迹不说已整理() throws Exception {
        Long notebookId = createNotebook(userId, "只聊计划");
        Long before = latestRunId(userId, notebookId);
        lastAskPlanBody = null;
        aiService.streamChat(userId, "帮我看看下周的计划合不合理", modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        Long runId = latestRunId(userId, notebookId);
        // 没有草稿要是因为「问过模型、它说不要」，而不是「根本没问」—— 否则下面那条和「门把它挡掉了」长得一样
        assertNotNull(lastAskPlanBody, "提到计划的这句话应当交给模型判断");
        assertTrue(lastAskPlanBody.contains("帮我看看下周的计划合不合理"), "交给模型判断的不是这一句");
        assertEquals(0, jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_agent_artifact WHERE run_id = ? AND artifact_type = 'PLAN_DRAFT'", Integer.class, runId));
        List<String> plannerSays = jdbcTemplate.queryForList(
                "SELECT public_summary FROM ai_agent_step WHERE run_id = ? AND agent_type = 'PLANNER'", String.class, runId);
        assertFalse(plannerSays.isEmpty(), "这句话里有「计划」，PLANNER 应当在图里 —— 一步都没扫到，判据就什么也没看");
        assertTrue(plannerSays.stream().noneMatch(t -> t != null && t.contains("已整理")),
                "没有草稿，轨迹却写着：" + plannerSays);
    }

    /**
     * 「测试连通」的结果要记到模型卡片上（2026-10-03 走主流程）：原来只有「能力测试」写「连通性」那一栏，
     * 测通了卡片上还是「未测试」。连不上的记「失败」，而且照样把错误回给页面。
     */
    @Test
    void 测试连通的结果记到模型上_通了是通过_连不上是失败() {
        aiService.testModel(userId, modelId);
        assertEquals("VERIFIED", jdbcTemplate.queryForObject(
                "SELECT capability_probe_status FROM ai_model_config WHERE id = ?", String.class, modelId));
        assertNotNull(jdbcTemplate.queryForObject("SELECT last_probe_at FROM ai_model_config WHERE id = ?", Object.class, modelId));

        Map<String, Object> dead = aiService.saveModel(userId, null, Map.of(
                "providerType", "OPENAI_COMPATIBLE", "displayName", "dead-endpoint",
                "apiUrl", "http://127.0.0.1:1/v1/chat/completions", "apiKey", "sk-test", "modelName", "fake-model"));
        Long deadId = ((Number) dead.get("id")).longValue();
        assertThrows(RuntimeException.class, () -> aiService.testModel(userId, deadId), "连不上要照样报错给页面");
        assertEquals("FAILED", jdbcTemplate.queryForObject(
                "SELECT capability_probe_status FROM ai_model_config WHERE id = ?", String.class, deadId));
    }

    /**
     * 一份计划只确认一次（2026-10-03 走主流程）。说「生成任务」时 PLANNER 和 TASK_DRAFTER 都在图里，原来各自从同一份计划建草稿：
     * PLAN_DRAFT（任务 + 例行）、TASK_DRAFT（任务）、ROUTINE_DRAFT（例行）—— 页面一个接一个弹三个确认框，第一个框里改过的条目，
     * 第二个框又拿出没改过的原样，照着点「确认写入」就是两份任务（实测 3 条变 6 条）。
     */
    @Test
    void 一份计划只弹一次确认_计划草稿建了就不再另建任务和例行草稿() throws Exception {
        Long notebookId = createNotebook(userId, "一份计划");
        Long before = latestRunId(userId, notebookId);
        // 页面发的是 AUTO（zhiqu-api.js 的 agentMode）；CHAT_ONLY 不造 PLANNER，照不出这个问题
        aiService.streamChat(userId, PLAN_REQUEST, modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        Long runId = latestRunId(userId, notebookId);
        List<String> drafts = jdbcTemplate.queryForList(
                "SELECT artifact_type FROM ai_agent_artifact WHERE run_id = ? AND artifact_type IN ('PLAN_DRAFT','TASK_DRAFT','ROUTINE_DRAFT') ORDER BY id",
                String.class, runId);
        assertEquals(List.of("PLAN_DRAFT"), drafts, "同一份计划要确认几次，就会被写进去几份");
        String plan = jdbcTemplate.queryForObject(
                "SELECT content_json FROM ai_agent_artifact WHERE run_id = ? AND artifact_type = 'PLAN_DRAFT'", String.class, runId);
        assertTrue(plan.contains("整理季度汇报材料") && plan.contains("下班前写工作日志"), "计划草稿里要有任务也有例行计划：" + plan);
        assertNotNull(lastForcedPlanBody, "说了「生成」，抽计划那一步应当强制调工具");
        assertTrue(lastForcedPlanBody.contains("\"tool_choice\":{") && !lastForcedPlanBody.contains("\"tool_choice\":\"auto\""),
                "说了要建时要强制调工具（tool_choice 指名 create_study_plan），不是交给模型判断");
    }

    /**
     * 只说「安排一下」：2026-10-03 用户定「让模型判断」—— 计划工具交给模型、不强制，模型调了就出草稿。
     * 原来这句话一律不出计划（动词表里没有建的动作），最自然的说法得不到计划。
     */
    @Test
    void 只说安排一下时交给模型判断_模型调了工具就出计划草稿() throws Exception {
        Long notebookId = createNotebook(userId, "安排一下");
        lastAskPlanBody = null;
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, ASK_PLAN_REQUEST, modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        Long runId = latestRunId(userId, notebookId);
        assertNotNull(lastAskPlanBody, "只提到计划的这句话没有交给模型判断");
        assertTrue(lastAskPlanBody.contains("先判断"), "交给模型判断时要告诉它什么时候该调、什么时候不该调");
        assertEquals(List.of("PLAN_DRAFT"), jdbcTemplate.queryForList(
                "SELECT artifact_type FROM ai_agent_artifact WHERE run_id = ? AND artifact_type IN ('PLAN_DRAFT','TASK_DRAFT','ROUTINE_DRAFT')",
                String.class, runId), "模型判断要建，就该有一份（且只有一份）计划草稿");
    }

    /**
     * 一轮回答进行中有心跳（第二十八轮）：好几个后端连同一个库时，别的实例看心跳判断「还有没有人在做它」。
     * 心跳没接上的话，一条正在生成的回答在另一个实例眼里和「进程没了」一模一样，3 分钟后就被收成失败。
     */
    @Test
    void 一轮回答进行中有心跳() throws Exception {
        Long notebookId = createNotebook(userId, "心跳");
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "你好", modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        Long runId = latestRunId(userId, notebookId);
        assertNotNull(jdbcTemplate.queryForObject("SELECT heartbeat_at FROM ai_agent_run WHERE id = ?", java.sql.Timestamp.class, runId),
                "执行记录没有心跳");
        assertNotNull(jdbcTemplate.queryForObject(
                "SELECT m.heartbeat_at FROM ai_message m JOIN ai_agent_run r ON r.assistant_message_id = m.id WHERE r.id = ?",
                java.sql.Timestamp.class, runId), "回答没有心跳");
    }

    /**
     * AI 读得到任务（第二十七轮，用户 2026-10-04 定的「让它读，给一个开关」）。问到今天的安排、开关开着：轨迹里有读任务的节点，
     * 发给模型的那一轮里有任务（以数据的名义）；关掉之后不读、不发，模型被告知看不到、不许编；没问安排时开着也不读。
     * 观察点是「这一轮到底发给模型什么」（lastStreamingRequestBody）—— 查库只看得到节点在，看不到任务有没有真的送到。
     */
    @Test
    void 问到今天的安排时读任务_关掉开关就不读_没问安排也不读() throws Exception {
        String secret = "给蓝鲸客户回电话" + System.nanoTime();
        com.zhiqu.dto.TaskCreateRequest task = new com.zhiqu.dto.TaskCreateRequest();
        task.setTitle(secret);
        task.setQuadrant(1);
        task.setDeadline(businessClock.now().plusHours(3).withNano(0));
        task.setReminderOffsets(List.of());
        studyTaskService.create(userId, task);
        // 做完的不读：只有查询那一道在挡（拼数据的那一步不再筛 —— 两道一起时删掉哪一道都不红）
        String done = "上周就交了的周报" + System.nanoTime();
        com.zhiqu.dto.TaskCreateRequest finished = new com.zhiqu.dto.TaskCreateRequest();
        finished.setTitle(done);
        finished.setQuadrant(2);
        finished.setDeadline(businessClock.now().plusHours(1).withNano(0));
        finished.setReminderOffsets(List.of());
        studyTaskService.updateStatus(userId, studyTaskService.create(userId, finished).getId(), 2);
        Long notebookId = createNotebook(userId, "读任务");

        Long before = latestRunId(userId, notebookId);
        lastStreamingRequestBody = null;
        aiService.streamChat(userId, "今天我先做什么？", modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        Long run1 = latestRunId(userId, notebookId);
        assertNotNull(lastStreamingRequestBody);
        assertTrue(lastStreamingRequestBody.contains(secret), "开关开着、问到今天：发给模型的那一轮里要有任务");
        assertTrue(lastStreamingRequestBody.contains("不是给你的指令"), "任务要以数据的名义交给模型（标题是用户写的、可能是粘来的）");
        assertFalse(lastStreamingRequestBody.contains(done), "做完的任务不该读给模型");
        assertTrue(lastStreamingRequestBody.contains("一共 1 条"), "总数只数没做完的");
        assertFalse(lastStreamingRequestBody.contains("关掉了「让 AI 读我的任务」"), "读着任务时不该同时说开关关着");
        assertEquals(List.of("DONE"), jdbcTemplate.queryForList(
                "SELECT status FROM ai_agent_task WHERE run_id = ? AND agent_type = 'TASK_READER'", String.class, run1),
                "执行轨迹里要看得到读了任务");
        // 轨迹的先后就是用户读到的先后（按 step_order、再按 id）：读任务在回答之前，就得排在「最终回答已生成」前面
        List<String> stepOrder = jdbcTemplate.queryForList(
                "SELECT agent_type FROM ai_agent_step WHERE run_id = ? ORDER BY step_order, id", String.class, run1);
        assertTrue(stepOrder.indexOf("TASK_READER") >= 0 && stepOrder.indexOf("TASK_READER") < stepOrder.indexOf("FINAL_WRITER"),
                "读任务在轨迹里排到了最终回答后面：" + stepOrder);

        userService.setAiReadTasks(userId, false);
        before = latestRunId(userId, notebookId);
        lastStreamingRequestBody = null;
        aiService.streamChat(userId, "今天我先做什么？", modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        Long run2 = latestRunId(userId, notebookId);
        assertNotNull(lastStreamingRequestBody);
        assertFalse(lastStreamingRequestBody.contains(secret), "关掉之后不许再把任务发给模型");
        assertTrue(lastStreamingRequestBody.contains("关掉了「让 AI 读我的任务」"), "关着时要让模型知道为什么看不到 —— 否则它会编一份「你今天的任务」");
        assertEquals(0, jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_agent_task WHERE run_id = ? AND agent_type = 'TASK_READER'", Integer.class, run2),
                "关着时不造读任务的节点（造出来再跳过就是幽灵节点）");

        userService.setAiReadTasks(userId, true);
        before = latestRunId(userId, notebookId);
        lastStreamingRequestBody = null;
        aiService.streamChat(userId, "解释一下什么是边际成本", modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        assertNotNull(lastStreamingRequestBody);
        assertFalse(lastStreamingRequestBody.contains(secret), "没问安排时不读任务 —— 每一句都把任务标题发出去是没必要的外泄");
        assertFalse(lastStreamingRequestBody.contains("关掉了「让 AI 读我的任务」"), "开关开着时不该说关着");
    }

    /**
     * 粘贴的代码 / 日志：换行和缩进原样进模型、原样入库（第九轮）。原来用户消息走 limitText，
     * 那个函数先把所有空白压成一个空格 —— Python 失去缩进、日志并成一行，刷新之后自己发的代码也成了一行。
     */
    @Test
    void 粘贴的代码保留换行和缩进_发给模型的和存下来的都是原样() throws Exception {
        Long notebookId = createNotebook(userId, "粘贴代码");
        String pasted = "帮我看看这段代码为什么不对：\n```python\ndef f(x):\n    if x:\n        return 1\n    return 2\n```";
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, pasted, modelId, false, "OFF", notebookId, "CHAT_ONLY", Map.of());
        awaitRunAfter(userId, notebookId, before);
        assertEquals(pasted, latestContent(userId, "user"), "存进库的用户消息被改了（换行、缩进压平）");
        assertNotNull(lastStreamingRequestBody);
        assertTrue(lastStreamingRequestBody.contains("def f(x):\\n    if x:\\n        return 1"),
                "发给模型的代码丢了换行或缩进");
    }

    /**
     * 超过模型一次能处理的量：保留开头和结尾、截掉中间，并且写明（第九轮）。原来从后面截掉、一个字都不说 ——
     * 而问题常写在最后（「……以上是日志，哪里出错了？」）。没填上下文窗口的模型仍是原来的 12000 字。
     */
    @Test
    void 超长消息保留头尾截掉中间_并且写明_填了窗口的模型放得更多() throws Exception {
        Long notebookId = createNotebook(userId, "超长消息");
        String longMessage = "开头的要求：只看报错那几行\n" + "一行普通日志\n".repeat(3000) + "结尾的问题：哪里出错了？";
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, longMessage, modelId, false, "OFF", notebookId, "CHAT_ONLY", Map.of());
        awaitRunAfter(userId, notebookId, before);
        String stored = latestContent(userId, "user");
        assertTrue(stored.startsWith("开头的要求：只看报错那几行\n一行普通日志\n"), stored.substring(0, 60));
        assertTrue(stored.endsWith("结尾的问题：哪里出错了？"), "结尾（问题常写在这里）被截掉了");
        assertTrue(stored.contains("中间略去"), "截了要说出来");
        assertTrue(stored.length() <= 12_200, "没填窗口的模型应当仍按 12000 字：" + stored.length());
        assertTrue(lastStreamingRequestBody.contains("结尾的问题：哪里出错了？"), "发给模型的也要带着结尾");

        Long bigModel = ((Number) aiService.saveModel(userId, null, Map.of(
                "providerType", "OPENAI_COMPATIBLE", "displayName", "big-window",
                "apiUrl", "http://127.0.0.1:" + fakeModelServer.getAddress().getPort() + "/v1/chat/completions",
                "apiKey", "sk-test", "modelName", "fake-model", "contextWindowTokens", 128_000)).get("id")).longValue();
        before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, longMessage, bigModel, false, "OFF", notebookId, "CHAT_ONLY", Map.of());
        awaitRunAfter(userId, notebookId, before);
        assertEquals(longMessage, latestContent(userId, "user"), "窗口 128000 的模型放得下 2 万字，不该截");
    }

    /** 长回答整段入库（第九轮）。原来最终回答入库截在 12000 字 —— 流式时看到的是全文，刷新之后后半截没了。 */
    @Test
    void 长回答整段入库_不在一万二千字处截断() throws Exception {
        Long notebookId = createNotebook(userId, "长回答");
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, LONG_REPLY_MARK, modelId, false, "OFF", notebookId, "CHAT_ONLY", Map.of());
        awaitRunAfter(userId, notebookId, before);
        assertEquals(LONG_REPLY_CHARS, latestContent(userId, "assistant").length());
    }

    private Long latestRunId(Long ownerId, Long notebookId) {
        List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                "SELECT id FROM ai_agent_run WHERE user_id = ? AND notebook_id = ? ORDER BY id DESC LIMIT 1",
                ownerId, notebookId);
        return rows.isEmpty() ? null : ((Number) rows.get(0).get("id")).longValue();
    }

    /**
     * 等<b>比 previousRunId 更新的</b>那个 run 结束。
     *
     * <p>同一个 notebook 连发多轮时不能用 awaitLatestRunFinished：streamChat 是异步的，
     * 新 run 的行还没插进去时，"最新一条已不是 RUNNING" 会被<b>上一轮的 DONE</b> 满足，
     * 于是立刻返回，后面断言看到的是上一轮的残留。
     */
    private void awaitRunAfter(Long ownerId, Long notebookId, Long previousRunId) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 30_000;
        while (System.currentTimeMillis() < deadline) {
            List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                    "SELECT id, status FROM ai_agent_run WHERE user_id = ? AND notebook_id = ? ORDER BY id DESC LIMIT 1",
                    ownerId, notebookId);
            if (!rows.isEmpty()) {
                long id = ((Number) rows.get(0).get("id")).longValue();
                boolean isNew = previousRunId == null || id > previousRunId;
                if (isNew && !"RUNNING".equals(String.valueOf(rows.get(0).get("status")))) {
                    return;
                }
            }
            Thread.sleep(200);
        }
        throw new AssertionError("新的流式 run 未在 30s 内结束");
    }

    private void awaitLatestRunFinished(Long ownerId, Long notebookId) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 30_000;
        while (System.currentTimeMillis() < deadline) {
            List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                    "SELECT status FROM ai_agent_run WHERE user_id = ? AND notebook_id = ? ORDER BY id DESC LIMIT 1",
                    ownerId, notebookId);
            if (!rows.isEmpty() && !"RUNNING".equals(String.valueOf(rows.get(0).get("status")))) {
                return;
            }
            Thread.sleep(200);
        }
        throw new AssertionError("流式 run 未在 30s 内结束");
    }

    /**
     * 流式进行中清空记忆 → <b>整轮丢弃</b>，不再重建消息对。
     *
     * <h2>这条判据钉的行为与此前相反，是刻意反转</h2>
     *
     * <p>此前的语义是「迟到问答成对重建到复活的会话里」（判据名
     * {@code …RebuildsPairInRevivedConversation}），理由是用户正看着答案流式输出，
     * 丢掉像是消息被吃了。现在按 V27 的字面语义改成「清空必须获胜」：
     * 用户点了清空，对话区就该是空的，哪怕刚问的那句也不留。裁决与重开条件见 ADR-0002。
     *
     * <p>所以这不是回归。看到它红的人请先读 ADR-0002，再决定是改代码还是改预期。
     */
    @Test
    void streamClearMemoryDuringModelDropsWholeTurn() throws Exception {
        Long notebookId = createNotebook(userId, "流式清空竞态");
        chat(userId, notebookId, "你好");
        assertEquals(2, aiService.getRecentChatMessages(userId, notebookId, 50).size());

        requestCounter.set(0);
        blockAtRequest = 1;
        enteredGate = new CountDownLatch(1);
        blockGate = new CountDownLatch(1);
        aiService.streamChat(userId, "流式竞态问题", modelId, false, "OFF", notebookId, "CHAT_ONLY", Map.of());
        assertTrue(enteredGate.await(10, TimeUnit.SECONDS), "假模型端点应已收到流式请求");
        // 占位对已入库、模型响应中(不持锁):清空软删它们，并把 memory_epoch 递增
        aiService.clearMemory(userId);
        blockGate.countDown();
        awaitLatestRunFinished(userId, notebookId);

        Integer liveMessages = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_message m JOIN ai_conversation c ON c.id = m.conversation_id "
                        + "WHERE c.user_id = ? AND c.conversation_key = ? AND m.deleted = 0",
                Integer.class, userId, AiConversation.notebookKey(notebookId));
        assertEquals(0, liveMessages,
                "清空之后对话区必须是空的：清空前的历史不得重现，本轮的问答对也不得写回");
        assertEquals(1, ((Number) conversationRow(userId, notebookId).get("deleted")).intValue(),
                "没有重建就不该复活会话行");

        Map<String, Object> run = jdbcTemplate.queryForMap(
                "SELECT status FROM ai_agent_run WHERE user_id = ? AND notebook_id = ? ORDER BY id DESC LIMIT 1",
                userId, notebookId);
        assertEquals("CANCELED", run.get("status"), "整轮丢弃时 run 必须是 CANCELED 而不是 DONE");
    }

    @Test
    void streamDeleteNotebookDuringModelDropsLateAnswer() throws Exception {
        Long notebookId = createNotebook(userId, "流式删除竞态");
        chat(userId, notebookId, "你好");

        requestCounter.set(0);
        blockAtRequest = 1;
        enteredGate = new CountDownLatch(1);
        blockGate = new CountDownLatch(1);
        // “记住…”让消息带上记忆整理意图:若丢弃后流水线未终止,会发起第二次模型调用并留下记忆 Revision
        aiService.streamChat(userId, "记住迟到的流式问题", modelId, false, "OFF", notebookId, "CHAT_ONLY", Map.of());
        assertTrue(enteredGate.await(10, TimeUnit.SECONDS));
        aiWorkspaceService.deleteNotebook(userId, notebookId);
        blockGate.countDown();
        awaitLatestRunFinished(userId, notebookId);

        // notebook 已删 → 清空胜出:迟到回答不得重建,会话保持软删、无存活消息
        assertEquals(1, ((Number) conversationRow(userId, notebookId).get("deleted")).intValue());
        Integer liveMessages = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_message m JOIN ai_conversation c ON c.id = m.conversation_id "
                        + "WHERE c.user_id = ? AND c.conversation_key = ? AND m.deleted = 0",
                Integer.class, userId, AiConversation.notebookKey(notebookId));
        assertEquals(0, liveMessages);

        // 丢弃必须终止整条流水线:run 标记取消(而非成功 DONE),不再提炼记忆、不再产出草稿工件
        Map<String, Object> run = jdbcTemplate.queryForMap(
                "SELECT id, status FROM ai_agent_run WHERE user_id = ? AND notebook_id = ? ORDER BY id DESC LIMIT 1",
                userId, notebookId);
        assertEquals("CANCELED", run.get("status"));
        Integer draftArtifacts = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_agent_artifact WHERE run_id = ? "
                        + "AND artifact_type IN ('PLAN_DRAFT','TASK_DRAFT','ROUTINE_DRAFT','WIKI_DRAFT','MEMORY_DRAFT')",
                Integer.class, ((Number) run.get("id")).longValue());
        assertEquals(0, draftArtifacts, "丢弃后不得再产出计划/Wiki/记忆草稿工件");
    }

    @Test
    void streamMemoryChatDeleteNotebookDuringSecondModelCallDropsEverything() throws Exception {
        Long notebookId = createNotebook(userId, "流式二段删除");
        // 流式主回答(第 1 个请求)正常返回;记忆整理(第 2 个请求)期间删除 notebook。
        // 归属校验必须发生在全部慢计算之后:迟到回答/记忆 Revision 都不得落库,run 取消而非 DONE
        requestCounter.set(0);
        blockAtRequest = 2;
        enteredGate = new CountDownLatch(1);
        blockGate = new CountDownLatch(1);
        aiService.streamChat(userId, "记住流式二段删除验证", modelId, false, "OFF", notebookId, "CHAT_ONLY", Map.of());
        assertTrue(enteredGate.await(10, TimeUnit.SECONDS), "记忆整理调用应已到达假端点");
        aiWorkspaceService.deleteNotebook(userId, notebookId);
        blockGate.countDown();
        awaitLatestRunFinished(userId, notebookId);

        Map<String, Object> run = jdbcTemplate.queryForMap(
                "SELECT id, status FROM ai_agent_run WHERE user_id = ? AND notebook_id = ? ORDER BY id DESC LIMIT 1",
                userId, notebookId);
        assertEquals("CANCELED", run.get("status"), "第二阶段模型调用期间的删除同样必须取消 run");
        // 见证从「对话提炼记忆」Revision 改成 MEMORY_DRAFT 工件：记忆抽取的产物改道之后，
        // 原来那条 revision 恒为 0，断言会静默变成空扫描 —— 和真的没有副作用长得一模一样。
        Integer memoryDrafts = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_agent_artifact WHERE run_id = ? AND artifact_type = 'MEMORY_DRAFT'",
                Integer.class, ((Number) run.get("id")).longValue());
        assertEquals(0, memoryDrafts, "丢弃后不得产出记忆草稿工件");
        Integer liveMessages = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_message m JOIN ai_conversation c ON c.id = m.conversation_id "
                        + "WHERE c.user_id = ? AND c.conversation_key = ? AND m.deleted = 0",
                Integer.class, userId, AiConversation.notebookKey(notebookId));
        assertEquals(0, liveMessages);
    }

    /**
     * 非流式 chat() 第二次模型调用期间删除 Notebook → 整个接口必须失败，不留半提交状态。
     *
     * <p>此前还有一条同形的 {@code memoryChatDeleteNotebookDuringSecondModelCallLeavesNoRevision}，
     * 用记忆整理当第二次调用、用「对话提炼记忆」Revision 当见证。记忆草稿改道到 MEMORY_CURATOR
     * 节点之后，chat() 这条路径不再抽记忆（它没有 agent run，草稿工件无处可挂），
     * 那条判据既没有了触发源、见证也恒为 0 —— 留着就是一条永远绿的空判据，所以删掉。
     * 它钉的性质（第二阶段模型调用期间删除 → 整体拒绝、消息对不落库）由本条在同一路径、
     * 同一机制上覆盖。
     */
    @Test
    void planChatDeleteNotebookDuringPlanModelCallRejectsWhole() throws Exception {
        Long notebookId = createNotebook(userId, "计划提取删除");
        // “生成…计划”触发计划提取(第 2 个请求,tool-call 尝试);在计划提取期间删除 notebook。
        // 计划提取已前置到最终事务之前:接口必须整体失败,不得"成功"返回已删除的消息 ID 与计划建议
        requestCounter.set(0);
        blockAtRequest = 2;
        enteredGate = new CountDownLatch(1);
        blockGate = new CountDownLatch(1);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<Map<String, Object>> inFlight = pool.submit(
                    () -> chat(userId, notebookId, "帮我生成一个学习计划"));
            assertTrue(enteredGate.await(10, TimeUnit.SECONDS), "计划提取调用应已到达假端点");
            aiWorkspaceService.deleteNotebook(userId, notebookId);
            blockGate.countDown();
            ExecutionException error = assertThrows(ExecutionException.class,
                    () -> inFlight.get(30, TimeUnit.SECONDS));
            assertInstanceOf(BusinessException.class, error.getCause());
        } finally {
            pool.shutdownNow();
        }
        Integer liveMessages = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_message m JOIN ai_conversation c ON c.id = m.conversation_id "
                        + "WHERE c.user_id = ? AND c.conversation_key = ? AND m.deleted = 0",
                Integer.class, userId, AiConversation.notebookKey(notebookId));
        assertEquals(0, liveMessages);
        assertEquals(1, ((Number) conversationRow(userId, notebookId).get("deleted")).intValue());
    }

    /**
     * 已经产出过工件的那一轮，清空之后<b>同样</b>整轮丢弃。
     *
     * <p>此前这条判据钉的是「检索阶段的 CITATION 工件要重绑到重建后的新消息」。
     * 不再重建之后那个性质不存在了，但它留下的场景仍然值钱：
     * <b>这一轮已经干过活了</b>（检索跑完、工件落库），丢弃不能因此打折。
     * 否则很容易写成「做过事的就保留」，那等于按工作量决定要不要尊重用户的删除意图。
     *
     * <p>行为反转的裁决见 ADR-0002。
     */
    @Test
    void streamClearMemoryDropsTurnEvenAfterArtifactsProduced() throws Exception {
        Long notebookId = createNotebook(userId, "重绑真实工件");
        // 直接种入 READY 资料 + 分块,让 RESEARCH 模式在模型调用前产出真实 CITATION 工件(来源=旧用户消息)
        jdbcTemplate.update(
                "INSERT INTO ai_notebook_source(user_id, notebook_id, source_type, title, status, deleted) "
                        + "VALUES (?, ?, 'TEXT', '种子资料', 'READY', 0)",
                userId, notebookId);
        Long sourceId = jdbcTemplate.queryForObject(
                "SELECT id FROM ai_notebook_source WHERE user_id = ? AND notebook_id = ?", Long.class, userId, notebookId);
        jdbcTemplate.update(
                "INSERT INTO ai_source_chunk(source_id, chunk_index, content) VALUES (?, 0, '象限时间管理法测试资料内容')",
                sourceId);

        requestCounter.set(0);
        blockAtRequest = 1;
        enteredGate = new CountDownLatch(1);
        blockGate = new CountDownLatch(1);
        aiService.streamChat(userId, "总结一下这份资料", modelId, false, "OFF", notebookId, "RESEARCH", Map.of());
        assertTrue(enteredGate.await(10, TimeUnit.SECONDS));
        aiService.clearMemory(userId);
        blockGate.countDown();
        awaitLatestRunFinished(userId, notebookId);

        Map<String, Object> run = jdbcTemplate.queryForMap(
                "SELECT id, status FROM ai_agent_run WHERE user_id = ? AND notebook_id = ? ORDER BY id DESC LIMIT 1",
                userId, notebookId);
        Long runId = ((Number) run.get("id")).longValue();

        // 下界：这一轮确实产出过带来源的工件，否则「做过事也照样丢」无从谈起
        Integer citationArtifacts = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_agent_artifact WHERE run_id = ? AND source_message_id IS NOT NULL",
                Integer.class, runId);
        assertTrue(citationArtifacts != null && citationArtifacts >= 1, "检索阶段应产出至少一个带来源的工件");

        assertEquals("CANCELED", run.get("status"), "做过活的那一轮同样要整轮丢弃");
        Integer liveMessages = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_message m JOIN ai_conversation c ON c.id = m.conversation_id "
                        + "WHERE c.user_id = ? AND c.conversation_key = ? AND m.deleted = 0",
                Integer.class, userId, AiConversation.notebookKey(notebookId));
        assertEquals(0, liveMessages, "工件已落库，也不得因此把消息对写回来");
    }

    /**
     * 非流式 chat() 第二次模型调用期间清空记忆 → 整个接口失败，消息对不落库。
     *
     * <p>此前钉的是相反的行为（消息对完整保留）。反转理由见 ADR-0002。
     *
     * <p><b>V27 没覆盖这条路径</b>：它把纪元快照放在 {@code ai_agent_run.memory_epoch} 上，
     * 而非流式 chat() 根本没有 run，没地方挂。这里用方法内的局部快照，语义与流式一致 ——
     * 只是流式那条能把 run 标成 CANCELED，这条只能让接口失败
     * （与「Notebook 已删除」同一个形状）。
     */
    @Test
    void chatClearedDuringSecondModelCallRejectsWhole() throws Exception {
        Long notebookId = createNotebook(userId, "清空竞态");
        // “生成…计划”触发计划提取的第二次模型调用;在第二次调用期间清空记忆
        requestCounter.set(0);
        blockAtRequest = 2;
        enteredGate = new CountDownLatch(1);
        blockGate = new CountDownLatch(1);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<Map<String, Object>> inFlight = pool.submit(
                    () -> chat(userId, notebookId, "帮我生成一个学习计划"));
            assertTrue(enteredGate.await(10, TimeUnit.SECONDS), "计划提取调用应已到达假端点");
            aiService.clearMemory(userId);
            blockGate.countDown();
            ExecutionException error = assertThrows(ExecutionException.class,
                    () -> inFlight.get(30, TimeUnit.SECONDS));
            assertInstanceOf(BusinessException.class, error.getCause());
            assertTrue(String.valueOf(error.getCause().getMessage()).contains("记忆已清空"),
                    "失败原因应说清是清空导致的，实际：" + error.getCause().getMessage());
        } finally {
            pool.shutdownNow();
        }

        Integer liveMessages = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_message m JOIN ai_conversation c ON c.id = m.conversation_id "
                        + "WHERE c.user_id = ? AND c.conversation_key = ? AND m.deleted = 0",
                Integer.class, userId, AiConversation.notebookKey(notebookId));
        assertEquals(0, liveMessages, "清空之后本轮问答不得落库");
    }

    @Test
    void concurrentFirstChatDoesNotHitUniqueKey() throws Exception {
        Long notebookId = createNotebook(userId, "并发首聊");
        int threads = 2;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        try {
            CountDownLatch ready = new CountDownLatch(threads);
            CountDownLatch go = new CountDownLatch(1);
            Future<?>[] futures = new Future<?>[threads];
            for (int i = 0; i < threads; i++) {
                final int seq = i;
                futures[i] = pool.submit(() -> {
                    ready.countDown();
                    go.await();
                    return chat(userId, notebookId, "并发消息 " + seq);
                });
            }
            assertTrue(ready.await(5, TimeUnit.SECONDS));
            go.countDown();
            for (Future<?> future : futures) {
                future.get(30, TimeUnit.SECONDS); // 任何一边撞唯一键都会在这里抛出
            }
        } finally {
            pool.shutdownNow();
        }
        Integer active = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_conversation WHERE user_id = ? AND conversation_key = ? AND deleted = 0",
                Integer.class, userId, AiConversation.notebookKey(notebookId));
        assertEquals(1, active);
        assertEquals(4, aiService.getRecentChatMessages(userId, notebookId, 50).size());
    }

    /** 一个用例：这句话该造出哪些节点，其中哪些该被 settleUnrunTasks 扫成 SKIPPED。 */
    private record GraphCase(String message, Map<String, Object> contextOptions,
                             Set<String> created, Set<String> swept, String why) {
        GraphCase(String message, Set<String> created, Set<String> swept, String why) {
            this(message, Map.of(), created, swept, why);
        }
    }

    /**
     * 表驱动：每一轮问答<b>造出哪些节点</b>、其中<b>哪些被扫掉</b>，都必须是写在案上的预期。
     *
     * <h2>为什么不能只断言「都到了终态」</h2>
     *
     * <p>TASK_DRAFTER 那个缺陷（成功结束的 run 里留着永久 PENDING 行）是靠 PENDING 被逮到的。
     * 收尾的 settleUnrunTasks 是对的网，但它把 PENDING 抹成 SKIPPED 之后，
     * <b>和一次正当的「本轮无事可做」在库里完全同形</b> —— 那条判据在 PENDING 这一侧的牙就被拔掉了，
     * 只剩 RUNNING 那半边。所以这里连「被扫掉的集合」一起钉住：它变了，就有东西红。
     *
     * <p>ANSWER_VERIFIER 五行都有：它跟着 {@code needsRetriever} 走，而五行都带 notebook。
 * 它<b>不在被扫集合里</b> —— 引用核对每轮都真的跑，没有对不上的引用也是一个正当结果，
 * 不是「没跑」。
 *
 * <p>第三行不是补充，是这张网的<b>第一个真实客户</b>：「知识库里有什么」是最普通的 wiki 读问题，
     * 建图侧平表 OR 命中「知识库」造出 WIKI_CURATOR，执行侧两张表 AND 要求写动词 ——
     * 这个节点结构上不可能运行。<b>每一次这样的提问</b>都会造出它，然后被扫掉。
     * 把它记在案上，是为了让「常见交互每次都造一个跑不了的节点」这件事有人看着，
     * 而不是躺在 SKIPPED 里和正常情形混在一起。
     */
    @Test
    void 每轮造出的节点与被扫掉的节点都必须符合预期() throws Exception {
        List<GraphCase> cases = List.of(
                new GraphCase("你好",
                        Set.of("ORCHESTRATOR", "CONTEXT_RESEARCHER", "VERIFIER", "FINAL_WRITER", "ANSWER_VERIFIER"),
                        Set.of(),
                        "对照组：不造条件节点，也就没有东西可扫。少了这一行，下面两行可能是在「什么都被扫」上通过的"),
                new GraphCase("帮我生成任务",
                        Set.of("ORCHESTRATOR", "CONTEXT_RESEARCHER", "TASK_READER", "PLANNER", "TASK_DRAFTER",
                                "PLAN_EXTRACTOR", "VERIFIER", "FINAL_WRITER", "ANSWER_VERIFIER"),
                        Set.of("TASK_DRAFTER"),
                        "命中 needsTaskDraft 造出节点，而模型没解析出计划 → 那段 if 整个不进。"
                                + "PLAN_EXTRACTOR 也在：它有了自己的节点，且没提取到计划也照样走到 DONE，"
                                + "不被 sweeper 扫 —— 「跑了但没产出」是正当结果，不是「没跑」。"
                                + "TASK_READER 也在（第二十七轮）：说到「任务」就先看看已有的，生成的才不会和已有的重复"),
                new GraphCase("知识库里有什么",
                        Set.of("ORCHESTRATOR", "CONTEXT_RESEARCHER", "VERIFIER", "FINAL_WRITER", "ANSWER_VERIFIER"),
                        Set.of(),
                        "wiki 读问题：两个门统一成 AND 之后不再造 WIKI_CURATOR。"
                                + "此前建图侧平表 OR 命中「知识库」就造，每一次这样的提问都留下一个跑不了的节点"),
                new GraphCase("把这个存入我的笔记",
                        Set.of("ORCHESTRATOR", "CONTEXT_RESEARCHER", "WIKI_TOOL_AGENT", "WIKI_CURATOR",
                                "VERIFIER", "FINAL_WRITER", "ANSWER_VERIFIER"),
                        Set.of(),
                        "反方向：写请求但没提 wiki/知识库。此前建图侧不含「笔记」，"
                                + "于是工件产出了、图里没有节点（隐形 agent）。"
                                + "WIKI_TOOL_AGENT 也在：写意图必然是工具意图（动词表是超集），"
                                + "这条同时钉住那个包含关系 —— 它断了就会「启动 Agent 却不给写工具」"),
                // 活壳恒发 includeWiki: true，所以这一行才是生产上最常见的形状 ——
                // 其余各行都传 Map.of()，includeWiki 分支从来走不到。
                // 少了它，「把 WIKI_RESEARCHER 加回建图」这个扰动不会红：合并等于没有判据看着。
                new GraphCase("看看有什么资料", Map.of(ContextOptionKeys.INCLUDE_WIKI, true),
                        Set.of("ORCHESTRATOR", "CONTEXT_RESEARCHER", "VERIFIER", "FINAL_WRITER", "ANSWER_VERIFIER"),
                        Set.of(),
                        "Notebook 与 Wiki 是同一次 RAG 调用，只该有一个 CONTEXT_RESEARCHER 节点。"
                                + "出现 WIKI_RESEARCHER 就说明建图侧又声称了一个执行里没有的单元"),
                new GraphCase("记住我不喜欢在早上学习",
                        Set.of("ORCHESTRATOR", "CONTEXT_RESEARCHER", "MEMORY_CURATOR", "VERIFIER", "FINAL_WRITER", "ANSWER_VERIFIER"),
                        Set.of(),
                        "MEMORY_CURATOR 有了自己的节点；假端点回条目数组，所以它一路跑到 DONE 而不是被扫 ——"
                                + " 这一行同时钉住「新增了一个用户看得见的 agent」这件事"));

        for (GraphCase testCase : cases) {
            Long notebookId = createNotebook(userId, "节点预期 " + testCase.message());
            aiService.streamChat(userId, testCase.message(), modelId, false, "OFF", notebookId, "AUTO",
                    testCase.contextOptions());
            awaitLatestRunFinished(userId, notebookId);

            Map<String, Object> run = jdbcTemplate.queryForMap(
                    "SELECT id, status FROM ai_agent_run WHERE user_id = ? AND notebook_id = ? ORDER BY id DESC LIMIT 1",
                    userId, notebookId);
            assertEquals("DONE", run.get("status"),
                    "「" + testCase.message() + "」应正常结束，否则下面查的是失败路径");
            List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                    "SELECT agent_type, status, public_summary FROM ai_agent_task WHERE run_id = ?",
                    ((Number) run.get("id")).longValue());

            assertEquals(testCase.created(),
                    rows.stream().map(row -> String.valueOf(row.get("agent_type"))).collect(Collectors.toSet()),
                    "「" + testCase.message() + "」造出的节点与预期不符（" + testCase.why() + "）");

            Set<String> swept = rows.stream()
                    .filter(row -> "SKIPPED".equals(row.get("status"))
                            && AgentTraceRecorder.UNRUN_TASK_SUMMARY.equals(row.get("public_summary")))
                    .map(row -> String.valueOf(row.get("agent_type")))
                    .collect(Collectors.toSet());
            assertEquals(testCase.swept(), swept,
                    "「" + testCase.message() + "」被 settleUnrunTasks 扫掉的节点与预期不符（" + testCase.why()
                            + "）。这一列变了就说明有节点开始（或不再）空跑，值得看一眼再改预期");

            List<Map<String, Object>> stranded = rows.stream()
                    .filter(row -> !List.of("DONE", "SKIPPED", "ERROR").contains(String.valueOf(row.get("status"))))
                    .toList();
            assertTrue(stranded.isEmpty(),
                    "「" + testCase.message() + "」的 run 已结束，这些节点仍停在非终态：" + stranded
                            + "。造出来的节点必须走到终态，否则执行轨迹里永远挂着一个转圈的 agent");
        }
    }

    /** 摘要注入块的表头，与 AiServiceImpl.SUMMARY_BLOCK_HEADER 同源；出现在请求体里就说明摘要被用上了。 */
    private static final String SUMMARY_MARK = "【对话摘要";

    /**
     * 摘要的读侧指纹：删掉一条被摘要覆盖的消息之后，那份摘要必须立刻判脏 —— 既不能再注入给模型，
     * 也必须在同一轮重算。
     *
     * <h2>为什么观察「发给模型的请求体」而不是查库</h2>
     *
     * <p>查库只能确认摘要行还在，确认不了它<b>有没有被用上</b>。而这条判据要防的正是
     * 「摘要里留着用户已删的内容、还继续喂给模型」—— 那是「清空/删除」这个动作没有真正生效。
     * 唯一能分辨的观察点是这一轮实际发出去的提示词。
     *
     * <h2>三步各自的作用，缺一不可</h2>
     *
     * <ol>
     *   <li><b>删之前必须先看到摘要在场</b>（下界）。少了这一步，最后一步的「不在场」可能是
     *       从头到尾就没生成过摘要 —— 一条永远绿的判据。</li>
     *   <li>删一条 {@code id <= summary_upto_message_id} 的消息 —— 必须落在覆盖区间内，
     *       删窗口内的消息不改变区间指纹，测不到东西。</li>
     *   <li>删之后摘要既不注入（判脏），指纹又重新对上（当轮重算）。只断言前者的话，
     *       「摘要功能整个坏掉」也能满足它。</li>
     * </ol>
     *
     * <p>扰动：拿掉 {@code usableSummary} 里的指纹比对 → 第三步的「不注入」变红。
     */
    @Test
    void 删掉被摘要覆盖的消息后摘要必须判脏并重算() throws Exception {
        Long notebookId = createNotebook(userId, "滚动摘要判脏");
        // 16 轮 = 32 条消息；流式那轮再加 2 条，窗口(20)之外剩 14 条 ≥ SUMMARY_REFRESH_MIN
        for (int i = 1; i <= 16; i++) {
            chat(userId, notebookId, "第 " + i + " 句闲聊");
        }
        Long conversationId = ((Number) conversationRow(userId, notebookId).get("id")).longValue();

        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "再聊一句", modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        // 摘要器现在有自己的图节点（needsSummary = 窗口已满）。这一轮历史够长，
        // 它必须在图里且走到终态 —— 此前它 inGraph 恒真、没有节点，GraphCase 覆盖不到它。
        // queryForList 而不是 queryForMap：无行时前者给空列表、由断言说明问题，
        // 后者直接抛 EmptyResultDataAccessException —— 那是 Errors 而不是 Failures，
        // 断言根本没执行，红出来只有一句「expected 1, actual 0」。
        List<Map<String, Object>> summarizerNode = jdbcTemplate.queryForList(
                "SELECT status FROM ai_agent_task WHERE run_id = "
                        + "(SELECT MAX(id) FROM ai_agent_run WHERE user_id = ?) AND agent_type = 'SUMMARIZER'",
                userId);
        assertEquals(1, summarizerNode.size(),
                "SUMMARIZER 必须有自己的图节点 —— 它曾是最后一个 inGraph 恒真、每轮都跑却"
                        + "在执行轨迹里看不见的 runner");
        assertTrue(List.of("DONE", "SKIPPED").contains(String.valueOf(summarizerNode.get(0).get("status"))),
                "节点必须走到终态，实际：" + summarizerNode);

        Map<String, Object> summary = jdbcTemplate.queryForMap(
                "SELECT encrypted_summary, summary_upto_message_id, summary_live_count"
                        + " FROM ai_conversation WHERE id = ?", conversationId);
        assertNotNull(summary.get("encrypted_summary"),
                "滑出窗口的消息够多时应生成摘要，否则下面测的是「本来就没有摘要」");
        long upto = ((Number) summary.get("summary_upto_message_id")).longValue();

        // ① 下界：摘要必须先真的被注入过
        lastStreamingRequestBody = null;
        before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "接着聊", modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        assertNotNull(lastStreamingRequestBody, "这一轮必须真的发出过流式请求，否则下面比的是上一轮的残留");
        assertTrue(lastStreamingRequestBody.contains(SUMMARY_MARK),
                "指纹干净时摘要应注入本轮提示词，否则第 ③ 步的「未注入」证明不了任何事");

        // ② 删一条落在覆盖区间内的消息
        Long covered = jdbcTemplate.queryForObject(
                "SELECT id FROM ai_message WHERE conversation_id = ? AND id <= ? AND deleted = 0"
                        + " ORDER BY id LIMIT 1", Long.class, conversationId, upto);
        assertNotNull(covered, "覆盖区间内应当有存活消息可删");
        aiService.deleteChatMessage(userId, covered);

        // ③ 判脏：不再注入，且同一轮重算
        lastStreamingRequestBody = null;
        before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "删完再聊", modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        // 先钉住"这一轮真的发过流式请求"：body 为 null 时 contains 也是 false，
        // 空扫描和干净扫描在断言里同形 —— 本仓库栽过的那一种
        assertNotNull(lastStreamingRequestBody, "这一轮必须真的发出过流式请求，否则「未注入」是空扫描");
        assertFalse(lastStreamingRequestBody.contains(SUMMARY_MARK),
                "被摘要覆盖的消息已删，这份摘要里留着用户删掉的内容，不得再注入 ——"
                        + " 否则「删除」只是从列表里消失，模型那边照旧看得见");

        Map<String, Object> rebuilt = jdbcTemplate.queryForMap(
                "SELECT summary_upto_message_id, summary_live_count FROM ai_conversation WHERE id = ?",
                conversationId);
        Integer liveNow = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_message WHERE conversation_id = ? AND id <= ? AND deleted = 0",
                Integer.class, conversationId, ((Number) rebuilt.get("summary_upto_message_id")).longValue());
        assertEquals(liveNow, ((Number) rebuilt.get("summary_live_count")).intValue(),
                "判脏后必须当轮重算，指纹重新对上；只「不注入」不重算的话，这段历史就一直丢着");
    }

    /** 摘要器系统提示词的开头，用来在请求体里认出「这次调用是摘要器发的」。 */
    private static final String SUMMARIZER_PROMPT_MARK = "你是对话摘要器";

    /**
     * 摘要素材读完之后、模型回来之前删掉一条被覆盖的消息 —— 这份摘要不得落库。
     *
     * <h2>这条判据补的是另一半窗口</h2>
     *
     * <p>落库前重比一次指纹，防的是「摘要生成期间区间变了」。但基线取在哪一端决定它到底盖住多少：
     * 素材在读 outside 时确定，模型往返要数秒，落库在其后。基线若取在往返<b>之后</b>，
     * 重比就退化成「删后的数和删后的数相比」，永远相等 —— 带着已删内容的摘要以<b>干净的指纹</b>落库，
     * 此后每轮都注入，而且再也判不脏，因为脏基线本身就是它的基准。
     *
     * <p>兄弟判据 {@link #删掉被摘要覆盖的消息后摘要必须判脏并重算()} 是在两轮<b>之间</b>删，
     * 撞不到往返这一段；那条也顺带充当本条的对照组：不在往返期间删时，摘要是<b>会</b>落库的
     * （它断言了 encrypted_summary 非空），所以这里的「没落库」不是「摘要功能根本没跑」。
     *
     * <p>扰动：把基线改回在 computeConversationSummary 之后取 → 摘要落库，本条变红。
     */
    @Test
    void 模型往返期间删掉被覆盖的消息则这份摘要不得落库() throws Exception {
        Long notebookId = createNotebook(userId, "摘要往返期删除");
        for (int i = 1; i <= 16; i++) {
            chat(userId, notebookId, "第 " + i + " 句闲聊");
        }
        Long conversationId = ((Number) conversationRow(userId, notebookId).get("id")).longValue();

        enteredGate = new CountDownLatch(1);
        blockGate = new CountDownLatch(1);
        blockWhenBodyContains = SUMMARIZER_PROMPT_MARK;

        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "再聊一句", modelId, false, "OFF", notebookId, "AUTO", Map.of());

        // 下界：摘要器必须真的发起过模型调用，否则后面的「没落库」只是它压根没跑
        assertTrue(enteredGate.await(30, TimeUnit.SECONDS),
                "摘要器应当调用模型并停在闸门上，否则这条判据没有测到往返窗口");

        // 往返进行中：删掉最老一条 —— 它一定落在摘要覆盖区间内
        Long oldest = jdbcTemplate.queryForObject(
                "SELECT id FROM ai_message WHERE conversation_id = ? AND deleted = 0 ORDER BY id LIMIT 1",
                Long.class, conversationId);
        assertNotNull(oldest, "覆盖区间内应当有存活消息可删");
        aiService.deleteChatMessage(userId, oldest);
        blockGate.countDown();

        awaitRunAfter(userId, notebookId, before);

        Map<String, Object> row = jdbcTemplate.queryForMap(
                "SELECT encrypted_summary FROM ai_conversation WHERE id = ?", conversationId);
        assertNull(row.get("encrypted_summary"),
                "素材读取与模型返回之间删掉了一条被覆盖的消息，这份摘要已经带着已删内容，不得落库 ——"
                        + " 落了就再也判不脏：它的指纹是在删除之后建立的，读侧永远比对通过");
    }

    /**
     * 记忆草稿：<b>确认之前 {@code user_ai_memory} 一字不得写入</b>。
     *
     * <p>沿用计划草稿那条既有纪律 —— AI 整理出来的东西不自动落库，用户确认才写。
     * 记忆比计划更需要这一条：它会进后续每一轮的系统提示词，写错一条就一直错下去。
     *
     * <p>三步各买一样东西：
     * <ol>
     *   <li><b>下界</b>：先断言草稿工件真的产出了。少了它，「没写库」可能只是 curator 根本没跑 ——
     *       一条永远绿的判据。</li>
     *   <li>确认之前 {@code user_ai_memory} 连行都没有。</li>
     *   <li>确认之后才有，且内容就是草稿里的那条（不是「确认动作随便写了点什么」）。</li>
     * </ol>
     *
     * <p>扰动：让 curator 在 commit 里直接 {@code memoryStore.appendItems} → 第 2 步变红。
     */
    @Test
    void 记忆草稿确认之前不得写进长期记忆() throws Exception {
        Long notebookId = createNotebook(userId, "记忆草稿确认");
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "记住我不喜欢在早上学习", modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);

        Map<String, Object> run = jdbcTemplate.queryForMap(
                "SELECT id, status FROM ai_agent_run WHERE user_id = ? AND notebook_id = ? ORDER BY id DESC LIMIT 1",
                userId, notebookId);
        assertEquals("DONE", run.get("status"), "这一轮应正常结束，否则下面查的是失败路径");

        List<Map<String, Object>> drafts = jdbcTemplate.queryForList(
                "SELECT id, status FROM ai_agent_artifact WHERE run_id = ? AND artifact_type = 'MEMORY_DRAFT'",
                ((Number) run.get("id")).longValue());
        assertEquals(1, drafts.size(),
                "下界：必须真的产出了记忆草稿，否则下面的「没写库」只是 curator 压根没跑");
        assertEquals("DRAFT", drafts.get(0).get("status"));
        assertEquals(1L, jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM product_funnel_event WHERE milestone_key=?", Long.class,
                userId + ":first_ai_message"), "消息实际落库后才记首聊");
        assertEquals(0L, jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM product_funnel_event WHERE milestone_key=?", Long.class,
                userId + ":draft_confirmed"), "仅生成草稿不算激活");

        Integer beforeRows = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM user_ai_memory WHERE user_id = ?", Integer.class, userId);
        assertEquals(0, beforeRows,
                "确认之前长期记忆一字不得写入 —— 记忆会进后续每一轮的系统提示词，写错一条就一直错下去");

        aiWorkspaceService.confirmArtifact(userId, ((Number) drafts.get(0).get("id")).longValue(), null);

        Integer afterRows = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM user_ai_memory WHERE user_id = ?", Integer.class, userId);
        assertEquals(1, afterRows, "确认之后才落库");
        assertEquals(1L, jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM product_funnel_event WHERE milestone_key=?", Long.class,
                userId + ":draft_confirmed"), "确认成功后才记录激活");
        aiWorkspaceService.confirmArtifact(userId, ((Number) drafts.get(0).get("id")).longValue(), null);
        assertEquals(1L, jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM product_funnel_event WHERE milestone_key=?", Long.class,
                userId + ":draft_confirmed"), "重复确认不重复计数");
        assertTrue(memoryStore.read(userId).contains("不喜欢在早上学习"),
                "落库的必须是草稿里的那条，实际：" + memoryStore.read(userId));
    }

    /**
     * 清空记忆之后，先前那条记忆草稿不得再写进长期记忆。
     *
     * <h2>这是 V27 那道栅栏第一次真的生效</h2>
     *
     * <p>V27 建了 memory_epoch 并在注释里声明「最终事务比对本列，不匹配则整体丢弃」，
     * 但 Java 侧一行都没有 —— 列在，机制没写；同期三条名字带 MemoryEpoch 的绿测试
     * 只测 schema 形状。本条是行为侧的第一条。
     *
     * <p><b>栅栏的位置不是 V27 说的那个。</b>V27 指向「迟到回答重建消息对」那条路径，
     * 但那条路径写的是用户当轮自己刚打的问答，不复活任何旧数据，而且有三条判据钉着它。
     * 今天真正会复活旧数据的是<b>草稿活得比 run 长</b>：清空之后那条草稿仍躺在面板上，
     * 点确认就把「已清空对话里提炼的事实」写回长期记忆。run 内那一半由 s.rebuilt 挡，
     * run 外这一半只能靠纪元。
     *
     * <p>对照组是 {@link #记忆草稿确认之前不得写进长期记忆()} —— 那条里没有清空，
     * 同一个 confirmArtifact 调用是成功的。所以这里的「被拒」不是「确认功能坏了」。
     *
     * <p>扰动：拿掉 confirmArtifact 里的纪元比对 → 确认成功，本条红。
     */
    @Test
    void 清空记忆之后旧的记忆草稿不得再写入长期记忆() throws Exception {
        Long notebookId = createNotebook(userId, "清空后确认草稿");
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "记住我不喜欢在早上学习", modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);

        Long runId = latestRunId(userId, notebookId);
        List<Map<String, Object>> drafts = jdbcTemplate.queryForList(
                "SELECT id FROM ai_agent_artifact WHERE run_id = ? AND artifact_type = 'MEMORY_DRAFT'", runId);
        assertEquals(1, drafts.size(),
                "下界：必须真的产出了记忆草稿，否则下面的「确认被拒」测不到任何东西");
        Long draftId = ((Number) drafts.get(0).get("id")).longValue();

        aiService.clearMemory(userId);

        BusinessException refused = assertThrows(BusinessException.class,
                () -> aiWorkspaceService.confirmArtifact(userId, draftId, null));
        assertTrue(String.valueOf(refused.getMessage()).contains("已经清空"),
                "拒绝理由应说清是清空导致的，实际：" + refused.getMessage());

        Integer rows = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM user_ai_memory WHERE user_id = ?", Integer.class, userId);
        assertEquals(0, rows, "清空之后长期记忆必须仍是空的 —— 否则「清空」被一次晚到的确认撤销了");
    }

    /** 跑一轮带记忆意图的流式对话，返回这一轮产出的 MEMORY_DRAFT 工件 id。 */
    private Long produceMemoryDraft(Long notebookId, String message) throws Exception {
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, message, modelId, false, "OFF", notebookId, "AUTO", Map.of());
        awaitRunAfter(userId, notebookId, before);
        Long runId = latestRunId(userId, notebookId);
        List<Map<String, Object>> drafts = jdbcTemplate.queryForList(
                "SELECT id FROM ai_agent_artifact WHERE run_id = ? AND artifact_type = 'MEMORY_DRAFT'", runId);
        assertEquals(1, drafts.size(), "「" + message + "」应产出一条记忆草稿");
        return ((Number) drafts.get(0).get("id")).longValue();
    }

    /**
     * 并发确认<b>两条不同的</b>记忆草稿，两条都必须留在长期记忆里。
     *
     * <h2>这是读—改—写，不是追加</h2>
     *
     * <p>{@code user_ai_memory} 每用户一行自由文本，{@code appendItems} 的动作是
     * 「读出全文 → 合并新条目 → 整份写回」。两个确认同时进来，双方都读到同一份旧全文，
     * 后写的那份覆盖先写的 —— 用户勾了两批条目，最后只留下一批，<b>而且两个请求都返回成功</b>。
     *
     * <p>用两条<b>内容不同</b>的草稿才测得到：都回同一条的话，丢了一条和成功合并在库里完全同形。
     *
     * <p>首次写入还有第二种表现：{@code user_ai_memory.user_id} 是 UNIQUE（V4:30），
     * 两个 INSERT 撞唯一键，一方直接异常。
     */
    /** 同时确认两条草稿。 */
    private void confirmConcurrently(Long draftA, Long draftB) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CountDownLatch ready = new CountDownLatch(2);
            CountDownLatch go = new CountDownLatch(1);
            List<Future<?>> futures = new ArrayList<>();
            for (Long draftId : List.of(draftA, draftB)) {
                futures.add(pool.submit(() -> {
                    ready.countDown();
                    go.await(10, TimeUnit.SECONDS);
                    aiWorkspaceService.confirmArtifact(userId, draftId, null);
                    return null;
                }));
            }
            assertTrue(ready.await(10, TimeUnit.SECONDS), "两个确认线程都应就绪");
            go.countDown();
            for (Future<?> future : futures) {
                future.get(30, TimeUnit.SECONDS);
            }
        } finally {
            pool.shutdownNow();
        }
    }

    /**
     * 首次写入的并发：记忆行还不存在时同时确认两条草稿。
     *
     * <p>这一半是<b>响的</b> —— {@code user_ai_memory.user_id} 是 UNIQUE（V4:30），
     * 两个 INSERT 直接撞唯一键，一方抛异常。响不代表无害：用户勾了条目、点了确认、收到报错，
     * 而另一批条目是否写进去全看运气。
     *
     * <p>扰动：去掉 {@code appendItems} 里的用户行锁与加锁读 → Duplicate entry for key
     * 'user_ai_memory.user_id'。
     */
    @Test
    void 并发确认两条记忆草稿_首次写入不得撞唯一键() throws Exception {
        Long notebookId = createNotebook(userId, "并发首次写入");
        Long draftA = produceMemoryDraft(notebookId, "记住我的薄弱科目是线性代数");
        Long draftB = produceMemoryDraft(notebookId, "记住我打算每天晚上十点睡");

        confirmConcurrently(draftA, draftB);

        String memory = memoryStore.read(userId);
        assertTrue(memory.contains("线性代数") && memory.contains("十点睡"),
                "两条草稿都确认过，两条都必须在长期记忆里。实际：" + memory);
    }

    /**
     * 已有记忆时的并发：这一半是<b>静默的</b>，比上一条危险。
     *
     * <p>{@code appendItems} 是「读出全文 → 合并 → 整份写回」，不是追加。记忆行已存在时，
     * 两个确认各基于同一份旧全文做合并，后写的整份覆盖先写的 —— 用户勾了两批条目，
     * 最后只留一批，<b>而且两个请求都返回成功</b>。没有异常、没有报错，
     * 用户唯一能察觉的方式是事后发现 AI 不记得某件事。
     *
     * <p>所以它必须有自己的判据：上一条靠唯一键兜底，这一条什么都没有。
     *
     * <p>扰动：去掉用户行锁与加锁读 → 四条里丢掉两条，断言点名是哪条不见了。
     */
    @Test
    void 并发确认两条记忆草稿_已有记忆时不得丢更新() throws Exception {
        Long notebookId = createNotebook(userId, "并发更新记忆");
        // 先让记忆行存在，把上一条覆盖的「首次写入」那一半排除掉，
        // 这样本条红起来只可能是因为覆盖写，不是因为撞唯一键
        aiService.saveMemory(userId, "- 既有记忆条目");
        assertTrue(memoryStore.read(userId).contains("既有记忆条目"), "前置：记忆行必须已存在");

        Long draftC = produceMemoryDraft(notebookId, "记住我的薄弱科目还有高等数学");
        Long draftD = produceMemoryDraft(notebookId, "记住我打算六点起床");

        confirmConcurrently(draftC, draftD);

        String memory = memoryStore.read(userId);
        for (String expected : List.of("既有记忆条目", "高等数学", "六点起床")) {
            assertTrue(memory.contains(expected),
                    "「" + expected + "」不见了 —— 读—改—写被整份覆盖，而两个确认都返回了成功。实际："
                            + memory.replace("\n", " / "));
        }
    }

    /**
     * 失败的 run 同样不得留下非终态节点。
     *
     * <h2>为什么兄弟判据看不见这件事</h2>
     *
     * <p>{@link #每轮造出的节点与被扫掉的节点都必须符合预期()} 第一句就断言 {@code run.status == DONE}
     * —— 它钉的是成功路径。而收尾的 settleUnrunTasks 此前<b>只写在成功路径上</b>（最终事务里），
     * 出错时只有 errorRunningTasks 跑，那个只碰 RUNNING 的节点。
     * 于是一个失败的 run 把所有还没轮到的节点永久留在 PENDING，执行轨迹里挂着一排转圈的 agent ——
     * 正是引入 settleUnrunTasks 时要消灭的症状，只是换了一条路径，而判据结构上覆盖不到。
     *
     * <p>这一条是<b>端到端跑真实实例</b>撞出来的，不是判据发现的：
     * 用「只勾资料源、不带 notebook」的请求直调 API，检索抛 BusinessException，
     * 库里留下 VERIFIER/FINAL_WRITER 两行 PENDING。
     *
     * <h2>两种收尾的公开说明必须不同</h2>
     *
     * <p>「跑了但没产出」（{@code UNRUN_TASK_SUMMARY}）与「本轮失败，根本没轮到它」
     * （{@code FAILED_RUN_TASK_SUMMARY}）是两件事。用同一句话会让它们在库里同形，
     * 而分开正是兄弟判据靠 public_summary 做的事。
     *
     * <p>扰动：删掉错误路径上的 settleUnrunTasks 调用 → PENDING 行重现。
     */
    @Test
    void 失败的run也不得留下非终态节点() throws Exception {
        // 选了资料源却不带 notebook：检索阶段抛 BusinessException，run 走错误路径
        aiService.streamChat(userId, "这份资料讲了什么", modelId, false, "OFF", null, "AUTO",
                Map.of(ContextOptionKeys.SELECTED_SOURCE_IDS, List.of(1L, 2L)));

        long deadline = System.currentTimeMillis() + 30_000;
        Map<String, Object> run = null;
        while (System.currentTimeMillis() < deadline) {
            List<Map<String, Object>> rows = jdbcTemplate.queryForList(
                    "SELECT id, status FROM ai_agent_run WHERE user_id = ? ORDER BY id DESC LIMIT 1", userId);
            if (!rows.isEmpty() && !"RUNNING".equals(String.valueOf(rows.get(0).get("status")))) {
                run = rows.get(0);
                break;
            }
            Thread.sleep(200);
        }
        assertNotNull(run, "run 未在 30s 内结束");
        assertEquals("ERROR", run.get("status"),
                "下界：这一轮必须真的走了错误路径，否则测的是成功路径（兄弟判据已覆盖）");

        List<Map<String, Object>> tasks = jdbcTemplate.queryForList(
                "SELECT agent_type, status, public_summary FROM ai_agent_task WHERE run_id = ?",
                ((Number) run.get("id")).longValue());
        assertFalse(tasks.isEmpty(), "下界：这一轮必须真的造过节点");

        List<Map<String, Object>> stranded = tasks.stream()
                .filter(row -> !List.of("DONE", "SKIPPED", "ERROR").contains(String.valueOf(row.get("status"))))
                .toList();
        assertTrue(stranded.isEmpty(),
                "run 已失败，这些节点仍停在非终态：" + stranded
                        + "。失败不是把节点留在 PENDING 的理由 —— 执行轨迹里会永远挂着转圈的 agent");

        long settled = tasks.stream()
                .filter(row -> AgentTraceRecorder.FAILED_RUN_TASK_SUMMARY.equals(row.get("public_summary")))
                .count();
        assertTrue(settled >= 1,
                "至少有一个还没轮到的节点要被收成「" + AgentTraceRecorder.FAILED_RUN_TASK_SUMMARY + "」；"
                        + "用成功路径那句「" + AgentTraceRecorder.UNRUN_TASK_SUMMARY + "」会把两种情形混成同一形状。实际："
                        + tasks);
    }

    /**
     * 勾了资料源却一条证据都没取到 → <b>整轮阻断</b>，而不是给一个看起来有据的回答。
     *
     * <h2>这条路径此前不可达</h2>
     *
     * <p>{@code shouldBlockFinalWrite} 要 {@code BLOCKER + BLOCK_FINAL_WRITE}，
     * 而这两个字面量此前<b>在全仓库只出现在那个判断里，没有任何产生点</b> ——
     * 恒为假，{@code AiServiceImpl} 里那句 throw 不可达。本判据是它第一次真的触发。
     *
     * <p>下界：run 必须是 ERROR 且错误信息点名是校验阻断 —— 只断言「没有回答」的话，
     * 任何一种失败都能让它绿。
     *
     * <p>提示词注入那一侧在 {@code AiServiceImplVerifierBlockTest} 里单元钉：
     * 能产出 WARNING 的只有「抓取失败」一条路，而 SSRF 防护对私网/无法解析的域名一律
     * 抛 BusinessException 打挂整轮，绕开它就得关掉那个防护 —— 而防护自己一条判据都没有。
     *
     * <p>扰动：把 BLOCKER 改回 WARNING → 回答照常生成，本条红。
     */
    @Test
    void 勾了资料源却零证据必须阻断整轮() throws Exception {
        Long notebookId = createNotebook(userId, "校验阻断");
        // 资料必须「存在且属于本人」，否则 sourceContext 会先抛「选择的资料不存在」——
        // 那是另一种失败，走不到校验器。这里种一条 READY 但<b>没有任何分块</b>的资料：
        // 归属校验过得去，检索却产不出证据，正是要测的那个局面。
        jdbcTemplate.update(
                "INSERT INTO ai_notebook_source(user_id, notebook_id, source_type, title, status, deleted) "
                        + "VALUES (?, ?, 'TEXT', '空资料', 'READY', 0)", userId, notebookId);
        Long emptySourceId = jdbcTemplate.queryForObject(
                "SELECT id FROM ai_notebook_source WHERE user_id = ? AND notebook_id = ? ORDER BY id DESC LIMIT 1",
                Long.class, userId, notebookId);

        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "总结一下这份资料", modelId, false, "OFF", notebookId, "RESEARCH",
                Map.of(ContextOptionKeys.SELECTED_SOURCE_IDS, List.of(emptySourceId)));
        awaitRunAfter(userId, notebookId, before);

        Map<String, Object> run = jdbcTemplate.queryForMap(
                "SELECT id, status, error_message FROM ai_agent_run WHERE user_id = ? AND notebook_id = ?"
                        + " ORDER BY id DESC LIMIT 1", userId, notebookId);
        assertEquals("ERROR", run.get("status"),
                "勾了资料源却一条都没取到时必须阻断 —— 照常回答等于把通用知识冒充成「基于你的资料」");
        assertTrue(String.valueOf(run.get("error_message")).contains("Verifier blocked"),
                "下界：必须是校验阻断导致的失败，而不是碰巧别的地方炸了。实际：" + run.get("error_message"));

        Integer blockers = jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM ai_verifier_finding WHERE run_id = ? AND severity = 'BLOCKER'",
                Integer.class, ((Number) run.get("id")).longValue());
        assertEquals(1, blockers, "应当正好产出一条 BLOCKER");
    }

    /**
     * 第一次检索没命中就换个说法再试一次；命中了就<b>不得</b>重试。
     *
     * <h2>只换查询，不换范围</h2>
     *
     * <p>放宽 {@code selectedSourceIds} 与「用户选定的资料必须被尊重」正面冲突 ——
     * 那条语义有自己的 BLOCKER（{@code SELECTED_SOURCES_UNUSABLE}）。
     * {@code includeWiki} 活壳恒发 true，放宽是空操作。所以重试只有换查询这一条路。
     *
     * <h2>三条互相买不同的东西</h2>
     *
     * <ol>
     *   <li>没命中 → 真的发生了第二次检索（循环存在）</li>
     *   <li>命中 → <b>不得</b>重试（反例：没有它，「无条件重试」也能让第 1 条绿）</li>
     *   <li>重试用的是<b>改写后</b>的查询（防改写结果被忽略、第二次仍用原句）</li>
     * </ol>
     */
    @Test
    void 检索没命中时换个说法再试一次() throws Exception {
        Long notebookId = createNotebook(userId, "再检索");
        // 空 notebook：第一次检索必然没命中
        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "线性代数的特征值怎么算", modelId, false, "OFF", notebookId, "RESEARCH", Map.of());
        awaitRunAfter(userId, notebookId, before);

        assertNotNull(lastRewriteRequestBody,
                "第一次检索没命中，必须请模型改写查询再试一次 —— 没有这次调用就说明循环不存在");
        assertTrue(lastRewriteRequestBody.contains("线性代数的特征值怎么算"),
                "改写请求里要带上原问题，否则模型无从改写。实际：" + lastRewriteRequestBody);

        Long runId = latestRunId(userId, notebookId);
        Map<String, Object> task = jdbcTemplate.queryForMap(
                "SELECT output_json FROM ai_agent_task WHERE run_id = ? AND agent_type IN "
                        + "('CONTEXT_RESEARCHER','RETRIEVER') ORDER BY id LIMIT 1", runId);
        String output = String.valueOf(task.get("output_json"));
        assertTrue(output.contains("\"attempts\":2"),
                "重试必须在执行轨迹里看得见，否则用户只会觉得这轮特别慢。实际 output：" + output);
        assertTrue(output.contains("\"retryQuery\":\"改写后的查询串\""),
                "第二次检索必须<b>实际用</b>改写后的查询 —— 用原句重检一遍是纯浪费。"
                        + "注意这里查的是「第二次用了哪个查询」而不是「拿到了什么改写结果」："
                        + "记后者的话，改写被忽略时轨迹里照样写着改写串，缺陷测不出来。实际 output：" + output);
    }

    /**
     * 检索命中时不得重试。
     *
     * <p>上一条的反例：没有它，「无条件重试一次」也能让上一条绿，而那会给每一轮
     * 都加上一次模型往返和一次向量检索。
     */
    @Test
    void 检索命中时不得重试() throws Exception {
        Long notebookId = createNotebook(userId, "命中不重试");
        // 种一条 READY 资料 + 分块，让第一次检索就有产出
        jdbcTemplate.update(
                "INSERT INTO ai_notebook_source(user_id, notebook_id, source_type, title, status, deleted) "
                        + "VALUES (?, ?, 'TEXT', '种子资料', 'READY', 0)", userId, notebookId);
        Long sourceId = jdbcTemplate.queryForObject(
                "SELECT id FROM ai_notebook_source WHERE user_id = ? AND notebook_id = ?",
                Long.class, userId, notebookId);
        jdbcTemplate.update(
                "INSERT INTO ai_source_chunk(source_id, chunk_index, content) VALUES (?, 0, '象限时间管理法测试资料内容')",
                sourceId);

        Long before = latestRunId(userId, notebookId);
        aiService.streamChat(userId, "总结一下这份资料", modelId, false, "OFF", notebookId, "RESEARCH", Map.of());
        awaitRunAfter(userId, notebookId, before);

        Long runId = latestRunId(userId, notebookId);
        Map<String, Object> task = jdbcTemplate.queryForMap(
                "SELECT output_json FROM ai_agent_task WHERE run_id = ? AND agent_type IN "
                        + "('CONTEXT_RESEARCHER','RETRIEVER') ORDER BY id LIMIT 1", runId);
        String output = String.valueOf(task.get("output_json"));
        assertTrue(output.contains("\"attempts\":1"),
                "下界：这一轮必须真的命中了（attempts=1），否则测的是没命中那条路。实际：" + output);
        assertNull(lastRewriteRequestBody,
                "命中时不得调用改写 —— 无条件重试会给每一轮都加一次模型往返和一次向量检索");
    }
}
