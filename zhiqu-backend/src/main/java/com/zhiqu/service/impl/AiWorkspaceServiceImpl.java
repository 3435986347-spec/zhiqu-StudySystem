package com.zhiqu.service.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.zhiqu.common.BusinessException;
import com.zhiqu.entity.AiArtifactFile;
import com.zhiqu.service.workspace.ArtifactFiles;
import com.zhiqu.service.workspace.WorkspaceRegistry;
import com.zhiqu.service.workspace.WorkspaceService;
import com.zhiqu.dto.TaskCreateRequest;
import com.zhiqu.entity.*;
import com.zhiqu.mapper.*;
import com.zhiqu.rag.ContextBudgeter;
import com.zhiqu.rag.ContextCandidateHydrator;
import com.zhiqu.rag.RagIndexJobService;
import com.zhiqu.rag.RagContentHashService;
import com.zhiqu.rag.RagMetricsService;
import com.zhiqu.rag.RagProperties;
import com.zhiqu.rag.RagRetriever;
import com.zhiqu.rag.CandidateKeys;
import com.zhiqu.rag.ScopeSelection;
import com.zhiqu.rag.SourceScopeResolver;
import com.zhiqu.service.ContextOptionKeys;
import com.zhiqu.service.AgentBlackboardService;
import com.zhiqu.service.AgentTaskGraphService;
import com.zhiqu.service.AiWorkspaceService;
import com.zhiqu.service.ai.ChatContextUsage;
import com.zhiqu.service.ai.ChatImageAttachments;
import com.zhiqu.service.ai.DesktopTurnFiles;
import com.zhiqu.service.ai.PrivateUploadPathGuard;
import com.zhiqu.service.RoutineService;
import com.zhiqu.service.StudyTaskService;
import com.zhiqu.service.ai.WebResearchService;
import com.zhiqu.service.ai.WebSearchProvider;
import com.zhiqu.service.memory.LongTermMemoryStore;
import com.zhiqu.service.memory.MemoryDraftRows;
import com.zhiqu.service.privacy.SensitiveCryptoService;
import com.zhiqu.service.support.ConversationLockRegistry;
import com.zhiqu.util.FileParseUtil;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.multipart.MultipartFile;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.*;

@Service
public class AiWorkspaceServiceImpl implements AiWorkspaceService {
    private static final org.slf4j.Logger log =
            org.slf4j.LoggerFactory.getLogger(AiWorkspaceServiceImpl.class);

    private static final int CHUNK_SIZE = 2200;
    private static final int CHUNK_OVERLAP = 180;
    private static final int MAX_CONTEXT_CHUNKS = 8;
    private static final DateTimeFormatter DATE_TIME_FORMATTER = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    /** 原件私有存储目录：不在 /uploads/** 公开映射内，只能经鉴权下载端点访问 */
    @Value("${app.private-upload-dir:private-uploads}")
    private String privateUploadDir;

    private final LongTermMemoryStore memoryStore;
    private final AiNotebookMapper notebookMapper;
    private final AiNotebookSourceMapper sourceMapper;
    private final AiSourceChunkMapper chunkMapper;
    private final AiAgentRunMapper runMapper;
    private final AiAgentStepMapper stepMapper;
    private final AiAgentArtifactMapper artifactMapper;
    private final AiMessageMapper messageMapper;
    private final AiConversationMapper conversationMapper;
    /** 会话临界区互斥(与 AiServiceImpl 共用):删除 Notebook 需与聊天落库串行 */
    private final ConversationLockRegistry conversationLocks;
    private final TransactionTemplate deleteTx;
    /** 和 deleteTx 同一个事务管理器。桌面这一轮的落库用它，锁在事务外面 */
    private final TransactionTemplate writeTx;
    /** 计划草稿逐条落库：每条一个独立事务，一条失败不把整个确认标成 rollback-only（第三百零一轮 F33）。 */
    private final TransactionTemplate itemTx;
    private final KnowledgeSourceMapper knowledgeSourceMapper;
    private final KnowledgePatchSetMapper knowledgePatchSetMapper;
    private final UserKnowledgeRevisionMapper knowledgeRevisionMapper;
    private final UserKnowledgePageMapper knowledgePageMapper;
    private final SysUserMapper userMapper;
    private final WebResearchService webResearchService;
    private final SensitiveCryptoService cryptoService;
    private final StudyTaskService studyTaskService;
    private final RoutineService routineService;
    private final AgentTaskGraphService taskGraphService;
    private final AgentBlackboardService blackboardService;
    private final RagIndexJobService ragIndexJobService;
    private final RagContentHashService ragContentHashService;
    private final SourceScopeResolver sourceScopeResolver;
    private final WorkspaceRegistry workspaces;
    private final com.zhiqu.mapper.AiArtifactFileMapper artifactFileMapper;
    private final com.zhiqu.rag.RagUnitRegistry ragUnitRegistry;
    private final RagRetriever ragRetriever;
    private final ContextCandidateHydrator contextCandidateHydrator;
    private final ContextBudgeter contextBudgeter;
    private final RagProperties ragProperties;
    private final RagMetricsService ragMetricsService;
    private final ObjectMapper objectMapper;
    private com.zhiqu.service.analytics.ProductFunnelService funnelService;

    @org.springframework.beans.factory.annotation.Autowired
    public void setFunnelService(com.zhiqu.service.analytics.ProductFunnelService funnelService) {
        this.funnelService = funnelService;
    }

    public AiWorkspaceServiceImpl(LongTermMemoryStore memoryStore,
                                  SysUserMapper userMapper,
                                  AiNotebookMapper notebookMapper,
                                  AiNotebookSourceMapper sourceMapper,
                                  AiSourceChunkMapper chunkMapper,
                                  AiAgentRunMapper runMapper,
                                  AiAgentStepMapper stepMapper,
                                  AiAgentArtifactMapper artifactMapper,
                                  AiMessageMapper messageMapper,
                                  AiConversationMapper conversationMapper,
                                  KnowledgeSourceMapper knowledgeSourceMapper,
                                  KnowledgePatchSetMapper knowledgePatchSetMapper,
                                  UserKnowledgeRevisionMapper knowledgeRevisionMapper,
                                  UserKnowledgePageMapper knowledgePageMapper,
                                  WebResearchService webResearchService,
                                  SensitiveCryptoService cryptoService,
                                  StudyTaskService studyTaskService,
                                  RoutineService routineService,
                                  AgentTaskGraphService taskGraphService,
                                  AgentBlackboardService blackboardService,
                                  RagIndexJobService ragIndexJobService,
                                  RagContentHashService ragContentHashService,
                                  WorkspaceRegistry workspaces,
                                  com.zhiqu.mapper.AiArtifactFileMapper artifactFileMapper,
                                  SourceScopeResolver sourceScopeResolver,
                                  com.zhiqu.rag.RagUnitRegistry ragUnitRegistry,
                                  RagRetriever ragRetriever,
                                  ContextCandidateHydrator contextCandidateHydrator,
                                  ContextBudgeter contextBudgeter,
                                  RagProperties ragProperties,
                                  RagMetricsService ragMetricsService,
                                  ConversationLockRegistry conversationLocks,
                                  PlatformTransactionManager transactionManager,
                                  ObjectMapper objectMapper) {
        this.memoryStore = memoryStore;
        this.userMapper = userMapper;
        this.notebookMapper = notebookMapper;
        this.sourceMapper = sourceMapper;
        this.chunkMapper = chunkMapper;
        this.runMapper = runMapper;
        this.stepMapper = stepMapper;
        this.artifactMapper = artifactMapper;
        this.messageMapper = messageMapper;
        this.conversationMapper = conversationMapper;
        this.conversationLocks = conversationLocks;
        this.deleteTx = new TransactionTemplate(transactionManager);
        this.writeTx = new TransactionTemplate(transactionManager);
        this.itemTx = new TransactionTemplate(transactionManager);
        this.itemTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.knowledgeSourceMapper = knowledgeSourceMapper;
        this.knowledgePatchSetMapper = knowledgePatchSetMapper;
        this.knowledgeRevisionMapper = knowledgeRevisionMapper;
        this.knowledgePageMapper = knowledgePageMapper;
        this.webResearchService = webResearchService;
        this.cryptoService = cryptoService;
        this.studyTaskService = studyTaskService;
        this.routineService = routineService;
        this.taskGraphService = taskGraphService;
        this.blackboardService = blackboardService;
        this.ragIndexJobService = ragIndexJobService;
        this.ragContentHashService = ragContentHashService;
        this.sourceScopeResolver = sourceScopeResolver;
        this.workspaces = workspaces;
        this.artifactFileMapper = artifactFileMapper;
        this.ragUnitRegistry = ragUnitRegistry;
        this.ragRetriever = ragRetriever;
        this.contextCandidateHydrator = contextCandidateHydrator;
        this.contextBudgeter = contextBudgeter;
        this.ragProperties = ragProperties;
        this.ragMetricsService = ragMetricsService;
        this.objectMapper = objectMapper;
    }

    @Override
    public List<Map<String, Object>> listNotebooks(Long userId) {
        return notebookMapper.selectList(new LambdaQueryWrapper<AiNotebook>()
                        .eq(AiNotebook::getUserId, userId)
                        .orderByDesc(AiNotebook::getUpdatedAt)
                        .orderByDesc(AiNotebook::getId))
                .stream().map(this::notebookRow).toList();
    }

    @Override
    @Transactional
    public Map<String, Object> createNotebook(Long userId, Map<String, Object> body) {
        AiNotebook notebook = new AiNotebook();
        notebook.setUserId(userId);
        notebook.setTitle(limit(text(body.get("title"), "默认 Notebook"), 120));
        notebook.setDescription(limit(text(body.get("description"), ""), 500));
        String folder = text(body.get("folderPath"), "").trim();
        if (!folder.isEmpty()) {
            notebook.setFolderPath(limit(folder, 1024));
            String device = normalizeDeviceId(body.get("deviceId"));
            if (!device.isEmpty()) notebook.setDeviceId(device);
        }
        notebook.setStatus("ACTIVE");
        notebookMapper.insert(notebook);
        return notebookRow(notebookMapper.selectById(notebook.getId()));
    }

    @Override
    @Transactional
    public Map<String, Object> updateNotebook(Long userId, Long id, Map<String, Object> body) {
        AiNotebook notebook = ownedNotebook(userId, id);
        if (body.containsKey("title")) {
            notebook.setTitle(limit(text(body.get("title"), notebook.getTitle()), 120));
        }
        if (body.containsKey("description")) {
            notebook.setDescription(limit(text(body.get("description"), ""), 500));
        }
        // 只补空着的文件夹。已经归到一个文件夹的不再被这次请求挪走；空字符串也不把已有的清掉。
        if (body.containsKey("folderPath")) {
            String incoming = text(body.get("folderPath"), "").trim();
            boolean blank = notebook.getFolderPath() == null || notebook.getFolderPath().isBlank();
            if (blank && !incoming.isEmpty() && incoming.indexOf('\n') < 0 && incoming.indexOf('\0') < 0) {
                String folder = limit(incoming, 1024);
                String device = normalizeDeviceId(body.get("deviceId"));
                LambdaUpdateWrapper<AiNotebook> bind = new LambdaUpdateWrapper<AiNotebook>()
                        .eq(AiNotebook::getUserId, userId)
                        .eq(AiNotebook::getId, id)
                        .and(w -> w.isNull(AiNotebook::getFolderPath).or().eq(AiNotebook::getFolderPath, ""))
                        .set(AiNotebook::getFolderPath, folder);
                if (!device.isEmpty()) bind.set(AiNotebook::getDeviceId, device);
                int wrote = notebookMapper.update(null, bind);
                if (wrote == 1) {
                    notebook.setFolderPath(folder);
                    if (!device.isEmpty()) notebook.setDeviceId(device);
                }
            }
        }
        notebookMapper.updateById(notebook);
        return notebookRow(notebookMapper.selectById(id));
    }

    @Override
    public boolean renameNotebookIfUnchanged(Long userId, Long id, String expectedTitle, String nextTitle) {
        if (userId == null || id == null || expectedTitle == null || nextTitle == null || nextTitle.isBlank()) {
            return false;
        }
        String next = limit(nextTitle.trim(), 120);
        if (next.equals(expectedTitle)) {
            return false;
        }
        int rows = notebookMapper.update(null, new LambdaUpdateWrapper<AiNotebook>()
                .eq(AiNotebook::getUserId, userId)
                .eq(AiNotebook::getId, id)
                .eq(AiNotebook::getTitle, expectedTitle)
                .set(AiNotebook::getTitle, next));
        return rows == 1;
    }

    @Override
    public void deleteNotebook(Long userId, Long id) {
        // 用户锁 + 短事务(先锁后开事务):与聊天「会话解析+落库」临界区串行,慢模型旧请求无法穿透写入已删会话
        conversationLocks.runWithUserLock(userId, () -> deleteTx.executeWithoutResult(tx -> {
            AiNotebook notebook = ownedNotebook(userId, id);
            // 级联清理：分块、私有原件、source 行，最后删 notebook，避免孤儿数据与磁盘泄漏
            List<AiNotebookSource> sources = sourceMapper.selectList(new LambdaQueryWrapper<AiNotebookSource>()
                    .eq(AiNotebookSource::getUserId, userId)
                    .eq(AiNotebookSource::getNotebookId, notebook.getId()));
            ragIndexJobService.enqueueDeleteNotebook(userId, notebook.getId());
            for (AiNotebookSource source : sources) {
                chunkMapper.delete(new LambdaQueryWrapper<AiSourceChunk>()
                        .eq(AiSourceChunk::getSourceId, source.getId()));
                deleteStoredFile(userId, source.getFilePath());
                sourceMapper.deleteById(source.getId());
            }
            notebookMapper.deleteById(notebook.getId());
            // 该 notebook 的专属会话与聊天记录一并软删，否则已删 notebook 的聊天仍可被读取/续写
            AiConversation conversation = conversationMapper.selectOne(new LambdaQueryWrapper<AiConversation>()
                    .eq(AiConversation::getUserId, userId)
                    .eq(AiConversation::getConversationKey, AiConversation.notebookKey(notebook.getId())));
            if (conversation != null) {
                messageMapper.delete(new LambdaQueryWrapper<AiMessage>()
                        .eq(AiMessage::getUserId, userId)
                        .eq(AiMessage::getConversationId, conversation.getId()));
                artifactFileMapper.delete(new LambdaQueryWrapper<AiArtifactFile>()
                        .eq(AiArtifactFile::getUserId, userId)
                        .eq(AiArtifactFile::getConversationId, conversation.getId()));
                workspaces.deleteSpace(userId, conversation.getId());
                conversationMapper.deleteById(conversation.getId());
            }
        }));
    }

    @Override
    public AiNotebook requireOwnedNotebook(Long userId, Long id) {
        return ownedNotebook(userId, id);
    }

    @Override
    @Transactional
    public void deleteSource(Long userId, Long notebookId, Long sourceId) {
        ownedNotebook(userId, notebookId);
        AiNotebookSource source = sourceMapper.selectOne(new LambdaQueryWrapper<AiNotebookSource>()
                .eq(AiNotebookSource::getUserId, userId)
                .eq(AiNotebookSource::getNotebookId, notebookId)
                .eq(AiNotebookSource::getId, sourceId));
        if (source == null) {
            throw new BusinessException("资料不存在或无权限访问");
        }
        ragIndexJobService.enqueueDeleteSource(userId, notebookId, sourceId);
        chunkMapper.delete(new LambdaQueryWrapper<AiSourceChunk>()
                .eq(AiSourceChunk::getSourceId, source.getId()));
        deleteStoredFile(userId, source.getFilePath());
        sourceMapper.deleteById(source.getId());
    }

    @Override
    @Transactional
    public AiNotebook ensureDefaultNotebook(Long userId) {
        AiNotebook existing = notebookMapper.selectOne(new LambdaQueryWrapper<AiNotebook>()
                .eq(AiNotebook::getUserId, userId)
                .orderByAsc(AiNotebook::getId)
                .last("LIMIT 1"));
        if (existing != null) {
            return existing;
        }
        AiNotebook notebook = new AiNotebook();
        notebook.setUserId(userId);
        notebook.setTitle("默认 Notebook");
        notebook.setDescription("AI 助手的默认资料工作区");
        notebook.setStatus("ACTIVE");
        notebookMapper.insert(notebook);
        return notebook;
    }

    @Override
    public List<Map<String, Object>> listSources(Long userId, Long notebookId) {
        Long resolvedNotebookId = resolveNotebookId(userId, notebookId);
        return sourceMapper.selectList(new LambdaQueryWrapper<AiNotebookSource>()
                        .eq(AiNotebookSource::getUserId, userId)
                        .eq(AiNotebookSource::getNotebookId, resolvedNotebookId)
                        .orderByDesc(AiNotebookSource::getUpdatedAt)
                        .orderByDesc(AiNotebookSource::getId))
                .stream().map(this::sourceRow).toList();
    }

    @Override
    public List<Map<String, Object>> attachmentSnapshots(Long userId, Long notebookId, java.util.Collection<Long> sourceIds) {
        if (userId == null || notebookId == null || sourceIds == null || sourceIds.isEmpty()) {
            return List.of();
        }
        List<Long> wanted = new ArrayList<>();
        for (Long id : sourceIds) {
            if (id != null && !wanted.contains(id)) {
                wanted.add(id);
            }
            if (wanted.size() >= 8) {
                break;
            }
        }
        if (wanted.isEmpty()) {
            return List.of();
        }
        Long resolvedNotebookId = resolveNotebookId(userId, notebookId);
        Map<Long, AiNotebookSource> byId = new java.util.HashMap<>();
        for (AiNotebookSource source : sourceMapper.selectList(new LambdaQueryWrapper<AiNotebookSource>()
                .eq(AiNotebookSource::getUserId, userId)
                .eq(AiNotebookSource::getNotebookId, resolvedNotebookId)
                .in(AiNotebookSource::getId, wanted))) {
            byId.put(source.getId(), source);
        }
        List<Map<String, Object>> out = new ArrayList<>();
        for (Long id : wanted) {
            AiNotebookSource source = byId.get(id);
            if (source == null) {
                continue;
            }
            String title = source.getTitle() == null ? "文件" : source.getTitle().trim();
            if (title.length() > 80) {
                title = title.substring(0, 80);
            }
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", source.getId());
            row.put("title", title.isEmpty() ? "文件" : title);
            row.put("sourceType", source.getSourceType() == null ? "FILE" : source.getSourceType());
            out.add(row);
        }
        return out;
    }

    @Override
    public List<ChatImageAttachments.LoadedImage> loadAttachedImages(
            Long userId, Long notebookId, java.util.Collection<Long> sourceIds) {
        if (sourceIds == null || sourceIds.isEmpty()) {
            return List.of();
        }
        Long resolvedNotebookId = resolveNotebookId(userId, notebookId);
        List<AiNotebookSource> sources = sourceMapper.selectList(new LambdaQueryWrapper<AiNotebookSource>()
                .eq(AiNotebookSource::getUserId, userId)
                .eq(AiNotebookSource::getNotebookId, resolvedNotebookId)
                .eq(AiNotebookSource::getSourceType, "IMAGE")
                .in(AiNotebookSource::getId, sourceIds));

        List<ChatImageAttachments.LoadedImage> loaded = new ArrayList<>();
        for (AiNotebookSource source : sources) {
            // 一律经守卫解析：file_path 是库里的字符串，一次坏写入就能让它指向别人的目录，
            // 而那一行在归属上仍然合法 —— 行级校验拦不住它，只有路径守卫能。
            String name = source.getTitle() == null ? "image" : source.getTitle();
            Path file = validatedSourceFile(userId, source.getFilePath());
            byte[] bytes = null;
            if (file != null) {
                try {
                    bytes = Files.readAllBytes(file);
                } catch (IOException e) {
                    log.warn("读取图片原件失败 source={}：{}", source.getId(), e.toString());
                }
            }
            // 读不到的也要进列表（bytes 为空），不能 continue 掉 —— ChatImageAttachments.build
            // 只能说出它<b>收到了</b>的东西。这里原来的注释写着「build 会把少了几张说给模型」，
            // 但读不到的图在这一步就被丢了，build 根本不知道它存在；模型于是只会说「看不到图」。
            loaded.add(bytes == null || bytes.length == 0
                    ? ChatImageAttachments.unreadable(source.getId(), name)
                    : new ChatImageAttachments.LoadedImage(source.getId(), name, bytes));
        }
        return loaded;
    }

    @Override
    @Transactional
    public Map<String, Object> createSource(Long userId, Long notebookId, Map<String, Object> body) {
        Long resolvedNotebookId = resolveNotebookId(userId, notebookId);
        String url = text(body.get("url"), "");
        String content = text(body.get("content"), "");
        String title = limit(text(body.get("title"), url.isBlank() ? "手动笔记" : url), 180);
        String sourceType = text(body.get("sourceType"), url.isBlank() ? "MANUAL_NOTE" : "WEB_URL").toUpperCase(Locale.ROOT);
        AiNotebookSource source = createSourceShell(userId, resolvedNotebookId, sourceType, title, url, null);
        try {
            source.setStatus("PARSING");
            sourceMapper.updateById(source);
            String parsed = content;
            if (!url.isBlank()) {
                WebSearchProvider.SearchResult fetched = webResearchService.fetch(url);
                source.setTitle(limit(text(fetched.title(), title), 180));
                if (!"OK".equalsIgnoreCase(fetched.status())) {
                    throw new BusinessException(fetched.snippet());
                }
                parsed = fetched.snippet();
            }
            source.setContentHash(writeChunks(source, parsed, Map.of("sourceType", sourceType)));
            source.setStatus("READY");
            source.setParseError(null);
            source.setIndexStatus("PENDING");
            source.setIndexError(null);
            sourceMapper.updateById(source);
        } catch (Exception e) {
            source.setStatus("ERROR");
            source.setParseError(limit(errorMessage(e), 1000));
            source.setIndexStatus("NOT_INDEXED");
            sourceMapper.updateById(source);
        }
        if ("READY".equals(source.getStatus())) ragIndexJobService.enqueueSource(source);
        return sourceRow(sourceMapper.selectById(source.getId()));
    }

    @Override
    @Transactional
    public Map<String, Object> uploadSource(Long userId, Long notebookId, MultipartFile file) {
        if (file == null || file.isEmpty()) {
            throw new BusinessException("文件不能为空");
        }
        Long resolvedNotebookId = resolveNotebookId(userId, notebookId);
        String fileName = file.getOriginalFilename() == null ? "未命名文件" : file.getOriginalFilename();
        AiNotebookSource source = createSourceShell(userId, resolvedNotebookId, inferSourceType(file.getContentType(), fileName),
                limit(fileName, 180), null, null);
        // 原件落盘（私有目录），供下载与视觉读取。
        //
        // 落盘失败时两类资料的后果不一样，不能一视同仁：
        //   - 文本类（PDF / 文档）：文本已经从上传流里抽出来了，问答照常可用，
        //     只是下载原件会回落为「导出解析文本」—— 降级，不是坏掉。
        //   - 图片：没有任何文本可回退，原件就是它的全部内容。落盘失败 = 这份资料不可用。
        //
        // 这里原来是 `catch (Exception ignored) {}`，而下面对图片照样标 UPLOADED ——
        // 2026-09-23 桌面版就这样出过事：应用从 Finder 启动时工作目录是 /，相对路径
        // private-uploads 解析成只读的 /private-uploads，每一次写都失败、每一次都被吞掉。界面显示
        // 「图片已附到下一条消息」，库里 file_path 是 NULL，模型读不到、下载也没有。
        String storeError = null;
        try {
            // 落盘目录与读取校验用同一处定义：两边各写一遍 "ai-sources" 的话，
            // 改其中一个就会让所有已落盘的原件全部读不出来（校验永远不匹配），
            // 而下载会静默回落到「导出解析文本」—— 没有任何报错，只是原件消失了
            Path dir = new PrivateUploadPathGuard(privateUploadRoot()).userRoot(userId);
            Files.createDirectories(dir);
            Path target = dir.resolve(source.getId() + "-" + sanitizeStoredName(fileName));
            Files.copy(file.getInputStream(), target, StandardCopyOption.REPLACE_EXISTING);
            source.setFilePath(target.toString());
            sourceMapper.updateById(source);
        } catch (Exception e) {
            storeError = e.getClass().getSimpleName() + ": " + e.getMessage();
            // 至少要说出来 —— 这一行日志当时要是在，这个 bug 第一次就能定位
            log.warn("资料原件落盘失败 source={} uploadRoot={}：{}", source.getId(), privateUploadRoot(), storeError);
        }
        if ("IMAGE".equals(source.getSourceType())) {
            if (storeError != null) {
                // 图片落盘失败就是不可用 —— 标 ERROR 并说清原因，前端据此计入「失败」，
                // 不会再把它当成已附上的图片挂到消息上（那就是用户看到的「幽灵附件」）。
                source.setStatus("ERROR");
                source.setParseError(limit("图片原件保存失败，无法交给模型识别：" + storeError, 1000));
                source.setIndexStatus("NOT_INDEXED");
                sourceMapper.updateById(source);
                return sourceRow(sourceMapper.selectById(source.getId()));
            }
            // 图片只存档原件，不做内容解析（无分块 → 不进检索），问答时作为视觉内容块直接交给模型
            source.setStatus("UPLOADED");
            source.setParseError(null);
            source.setIndexStatus("NOT_INDEXED");
            sourceMapper.updateById(source);
            return sourceRow(sourceMapper.selectById(source.getId()));
        }
        try {
            source.setStatus("PARSING");
            sourceMapper.updateById(source);
            String parsed = extractFileText(file);
            source.setContentHash(writeChunks(source, parsed, Map.of("fileName", fileName)));
            source.setStatus("READY");
            source.setParseError(null);
            source.setIndexStatus("PENDING");
            source.setIndexError(null);
            sourceMapper.updateById(source);
        } catch (Exception e) {
            source.setStatus("ERROR");
            source.setParseError(limit(errorMessage(e), 1000));
            source.setIndexStatus("NOT_INDEXED");
            sourceMapper.updateById(source);
        }
        if ("READY".equals(source.getStatus())) ragIndexJobService.enqueueSource(source);
        return sourceRow(sourceMapper.selectById(source.getId()));
    }

    @Override
    public Map<String, Object> downloadSource(Long userId, Long notebookId, Long sourceId) {
        ownedNotebook(userId, notebookId);
        AiNotebookSource source = sourceMapper.selectOne(new LambdaQueryWrapper<AiNotebookSource>()
                .eq(AiNotebookSource::getUserId, userId)
                .eq(AiNotebookSource::getNotebookId, notebookId)
                .eq(AiNotebookSource::getId, sourceId));
        if (source == null) {
            throw new BusinessException("资料不存在或无权限访问");
        }
        Map<String, Object> result = new LinkedHashMap<>();
        // 优先给原件；没有原件（URL/手动笔记/历史数据）则导出解析文本。
        // filePath 来自 DB，不直接信任：必须落在本用户的私有目录内才允许读取。
        Path path = validatedSourceFile(userId, source.getFilePath());
        if (path != null) {
            try {
                result.put("bytes", Files.readAllBytes(path));
                String probed = Files.probeContentType(path);
                result.put("contentType", probed == null ? "application/octet-stream" : probed);
                result.put("filename", source.getTitle() == null ? path.getFileName().toString() : source.getTitle());
                return result;
            } catch (Exception e) {
                throw new BusinessException("原件读取失败：" + e.getMessage());
            }
        }
        List<AiSourceChunk> chunks = chunkMapper.selectList(new LambdaQueryWrapper<AiSourceChunk>()
                .eq(AiSourceChunk::getSourceId, source.getId())
                .orderByAsc(AiSourceChunk::getChunkIndex));
        if (chunks.isEmpty()) {
            throw new BusinessException("该资料没有可下载的内容");
        }
        StringBuilder text = new StringBuilder();
        if (source.getUrl() != null && !source.getUrl().isBlank()) {
            text.append("来源网址：").append(source.getUrl()).append("\n\n");
        }
        for (AiSourceChunk chunk : chunks) {
            text.append(chunk.getContent() == null ? "" : chunk.getContent());
        }
        String base = source.getTitle() == null || source.getTitle().isBlank() ? "资料" : source.getTitle();
        result.put("bytes", text.toString().getBytes(StandardCharsets.UTF_8));
        result.put("contentType", "text/plain;charset=UTF-8");
        result.put("filename", base.toLowerCase().endsWith(".txt") ? base : base + ".txt");
        return result;
    }

    private Path privateUploadRoot() {
        Path configured = Paths.get(privateUploadDir);
        if (configured.isAbsolute()) {
            return configured.normalize();
        }
        return Paths.get(System.getProperty("user.dir")).toAbsolutePath().resolve(configured).normalize();
    }

    /**
     * 校验 DB 里的 filePath 确实位于本用户的私有目录下（防路径穿越/符号链接逃逸），
     * 合法且文件存在时返回规范化路径，否则返回 null（调用方回退导出解析文本）。
     */
    /**
     * 校验规则收在 {@link PrivateUploadPathGuard} 里，那三个条件在那里各有判据看着。
     * 留在这个私有方法里时它零覆盖，而删掉其中任意一条都不会让下载功能坏掉。
     */
    private Path validatedSourceFile(Long userId, String filePath) {
        return new PrivateUploadPathGuard(privateUploadRoot()).resolveOwnedFile(userId, filePath);
    }

    /** 删除私有原件（仅限本用户目录内的文件），失败静默——DB 清理不因磁盘异常中断 */
    private void deleteStoredFile(Long userId, String filePath) {
        Path path = validatedSourceFile(userId, filePath);
        if (path == null) {
            return;
        }
        try {
            Files.deleteIfExists(path);
        } catch (Exception ignored) {
        }
    }

    private String sanitizeStoredName(String name) {
        String cleaned = String.valueOf(name).replaceAll("[\\\\/:*?\"<>|\\r\\n]", "_").trim();
        if (cleaned.isBlank()) {
            cleaned = "file";
        }
        return cleaned.length() > 120 ? cleaned.substring(cleaned.length() - 120) : cleaned;
    }

    @Override
    public List<Map<String, Object>> sourceContext(Long userId, Long notebookId, Map<String, Object> contextOptions) {
        List<Long> selectedIds = longList(contextOptions == null ? null : contextOptions.get(ContextOptionKeys.SELECTED_SOURCE_IDS));
        if (notebookId == null) {
            if (!selectedIds.isEmpty()) {
                throw new BusinessException("Notebook is required when selecting sources.");
            }
            if (includeWikiRequested(contextOptions)) {
                return wikiContext(userId, contextOptions);
            }
            return List.of();
        }
        ScopeSelection scope = sourceScopeResolver.resolve(userId, notebookId, selectedIds);
        List<AiNotebookSource> sources = scope.notebookSources();
        String query = text(contextOptions == null ? null : contextOptions.get(ContextOptionKeys.QUERY), "");
        RagRetriever.RetrievalResult retrieval = ragRetriever.retrieve(
                UUID.randomUUID().toString(), userId, scope, query);
        List<Map<String, Object>> vectorRows = contextCandidateHydrator.hydrate(
                userId, notebookId, scope, retrieval);
        // 两种「向量路径没产出行」必须可被机器区分 —— 此前它们共用 NO_VALID_VECTOR_CANDIDATE，
        // 而一个是正常状况、一个是缺陷信号，运维看到的却是同一个值（DISABLED_OR_TOKEN_MISSING 那一族）。
        //   NO_VECTOR_CANDIDATE     sidecar 一条都没返回 —— 就是没匹配上，正常。
        //   ALL_CANDIDATES_DROPPED  返回了，但回填一条都没留下 —— 坏密文、归属不匹配、陈旧 chunkId。
        // 检索本身仍算成功（方案 1：局部失败不放大成全局降级），要不要叠加关键词兜底由下面那段决定；
        // 分成两个原因之后，「向量路径的产出」与「关键词兜底的产出」在数据里始终分得开，
        // 不必靠一个计数器去反推。
        if (retrieval.available() && vectorRows.isEmpty() && ragProperties.isFallbackEnabled()) {
            ragMetricsService.recordFallback(retrieval.candidates().isEmpty()
                    ? "NO_VECTOR_CANDIDATE" : "ALL_CANDIDATES_DROPPED");
        }

        Set<Long> legacySourceIds = new LinkedHashSet<>();
        if (ragProperties.isFallbackEnabled()) {
            if (!retrieval.available() || vectorRows.isEmpty()) {
                sources.forEach(source -> legacySourceIds.add(source.getId()));
            } else {
                sources.stream().map(AiNotebookSource::getId)
                        .filter(id -> !retrieval.indexedSourceIds().contains(id))
                        .forEach(legacySourceIds::add);
            }
        }
        List<Map<String, Object>> legacyRows = legacyContextRows(sources, legacySourceIds, query);
        if (!selectedIds.isEmpty()) {
            legacyRows.forEach(row -> {
                if (selectedIds.contains(parseLong(row.get(CandidateKeys.SOURCE_ID), null))) row.put(CandidateKeys.EXPLICIT, true);
            });
        }
        List<Map<String, Object>> supplements = new ArrayList<>(legacyRows);
        // 触发条件与 :458 以及仓内另外两处（AiServiceImpl:994、MultiAgentOrchestratorImpl:35）
        // 对齐：**显式选页隐含「包含 Wiki」**。此前这里只看 includeWiki，于是「只给
        // selectedWikiPageIds、不给 includeWiki」时 :458 那条路会返回 Wiki 行、这条路一行不加 ——
        // 同一个生产者、两个调用点、两套触发条件。三处里两处用的是 OR，缺的是这一处。
        if (includeWikiRequested(contextOptions)) {
            supplements.addAll(wikiContext(userId, contextOptions));
        }
        // 口径写在方法名里。step 4 放宽：数的是范围里的全部单元（跨命名空间），不再只数 NOTEBOOK_SOURCE。
        // 这个数**必须来自 ScopeSelection**，不能从 candidates 反推 —— 后者就是
        // ContextBudgeter 里 distinct(sourceKey) 已经在做的事，两者取 max 之后等于没放宽，
        // 而「范围里有一个零候选的单元」正是配额唯一该被撑开的场景。
        List<Map<String, Object>> selected =
                contextBudgeter.select(vectorRows, supplements, scope.scopedUnitCount());
        ragMetricsService.recordCandidateFlow(vectorRows.size(), selected.size());
        return selected;
    }

    private List<Map<String, Object>> legacyContextRows(List<AiNotebookSource> sources,
                                                        Set<Long> sourceIds,
                                                        String query) {
        if (sourceIds == null || sourceIds.isEmpty()) return List.of();
        List<Map<String, Object>> rows = new ArrayList<>();
        for (AiNotebookSource source : sources) {
            if (!sourceIds.contains(source.getId())) continue;
            List<AiSourceChunk> chunks = chunkMapper.selectList(new LambdaQueryWrapper<AiSourceChunk>()
                    .eq(AiSourceChunk::getSourceId, source.getId())
                    .orderByAsc(AiSourceChunk::getChunkIndex)
                    .last("LIMIT " + Math.max(2, MAX_CONTEXT_CHUNKS * 3)));
            for (AiSourceChunk chunk : chunks) {
                Map<String, Object> row = new LinkedHashMap<>();
                row.put(CandidateKeys.SOURCE_ID, source.getId());
                row.put("title", source.getTitle());
                row.put(CandidateKeys.SOURCE_TYPE, source.getSourceType());
                row.put(CandidateKeys.CHUNK_INDEX, chunk.getChunkIndex());
                row.put(CandidateKeys.CHUNK_ID, chunk.getId());
                row.put("content", chunk.getContent());
                row.put("retrievalMode", "LEGACY");
                rows.add(row);
            }
        }
        return sortContextRows(rows, query);
    }

    /**
     * 建完图之后按真实形态订正 {@code execution_mode}。
     *
     * <p>beginRun 时图还没建，那一刻写的 SERIAL 只是占位。此前这个字段恒为 SERIAL 且零处读取 ——
     * 一个与实际执行无关、却会让读者以为系统从不并发的常量。
     */
    @Override
    @Transactional
    public void markExecutionMode(AiAgentRun run, boolean parallel) {
        if (run == null) {
            return;
        }
        String mode = parallel ? "PARALLEL" : "SERIAL";
        if (mode.equals(run.getExecutionMode())) {
            return;
        }
        run.setExecutionMode(mode);
        AiAgentRun patch = new AiAgentRun();
        patch.setId(run.getId());
        patch.setExecutionMode(mode);
        runMapper.updateById(patch);
    }

    @Override
    @Transactional
    public AiAgentRun beginRun(Long userId, Long notebookId, String agentMode, Map<String, Object> contextOptions,
                               AiMessage userMessage, AiMessage assistantMessage) {
        return beginRun(userId, notebookId, agentMode, contextOptions, userMessage, assistantMessage, null);
    }

    @Override
    @Transactional
    public AiAgentRun beginRun(Long userId, Long notebookId, String agentMode, Map<String, Object> contextOptions,
                               AiMessage userMessage, AiMessage assistantMessage, Long memoryEpoch) {
        Long resolvedNotebookId = notebookId == null ? null : ownedNotebook(userId, notebookId).getId();
        AiAgentRun run = new AiAgentRun();
        run.setUserId(userId);
        run.setNotebookId(resolvedNotebookId);
        run.setUserMessageId(userMessage == null ? null : userMessage.getId());
        run.setAssistantMessageId(assistantMessage == null ? null : assistantMessage.getId());
        run.setStatus("RUNNING");
        run.setAgentMode(normalizeAgentMode(agentMode));
        // 纪元快照：这一轮产出的记忆草稿，确认时要拿它和用户活值比对。
        // 中间用户清空过记忆的话，草稿就是从已被清掉的对话里提炼的，不能再落库。
        run.setMemoryEpoch(memoryEpoch != null ? memoryEpoch : userMapper.currentMemoryEpoch(userId));
        run.setContextOptionsJson(toJson(contextOptions == null ? Map.of() : contextOptions));
        // 建图在 beginRun 之后，此刻还不知道本轮有没有并发组 —— 先按顺序写，
        // 建完图由 markExecutionMode 按真实形态订正。不在这里猜。
        run.setExecutionMode("SERIAL");
        run.setMaxParallelTasks(3);
        // 记真值：SSE emitter 用的就是这个常量。此前这里写 120 而 emitter 是 300 秒 ——
        // 两个独立的数，且记下来的那个从来不对。
        run.setTimeoutSeconds((int) (AiWorkspaceService.STREAM_TIMEOUT_MS / 1000));
        runMapper.insert(run);
        if (userMessage != null) {
            userMessage.setAgentRunId(run.getId());
            messageMapper.updateById(userMessage);
        }
        if (assistantMessage != null) {
            assistantMessage.setAgentRunId(run.getId());
            messageMapper.updateById(assistantMessage);
        }
        return run;
    }

    @Override
    @Transactional
    public AiAgentStep startStep(Long runId, String agentType, int order, String publicSummary) {
        return startStep(runId, null, agentType, order, publicSummary);
    }

    @Override
    @Transactional
    public AiAgentStep startStep(Long runId, Long taskId, String agentType, int order, String publicSummary) {
        AiAgentStep step = new AiAgentStep();
        step.setRunId(runId);
        step.setTaskId(taskId);
        step.setAgentType(agentType);
        step.setStepOrder(order);
        step.setAttemptNo(1);
        step.setStatus("RUNNING");
        step.setPublicSummary(limit(publicSummary, 500));
        step.setStartedAt(LocalDateTime.now());
        stepMapper.insert(step);
        return step;
    }

    @Override
    @Transactional
    public void completeStep(AiAgentStep step, String publicSummary, String outputSummary) {
        if (step == null) {
            return;
        }
        step.setStatus("DONE");
        step.setPublicSummary(limit(publicSummary, 500));
        step.setOutputSummary(limit(outputSummary, 1000));
        step.setCompletedAt(LocalDateTime.now());
        stepMapper.updateById(step);
    }

    @Override
    @Transactional
    public void skipStep(Long runId, String agentType, int order, String publicSummary) {
        skipStep(runId, null, agentType, order, publicSummary);
    }

    @Override
    @Transactional
    public void skipStep(Long runId, Long taskId, String agentType, int order, String publicSummary) {
        AiAgentStep step = new AiAgentStep();
        step.setRunId(runId);
        step.setTaskId(taskId);
        step.setAgentType(agentType);
        step.setStepOrder(order);
        step.setAttemptNo(1);
        step.setStatus("SKIPPED");
        step.setPublicSummary(limit(publicSummary, 500));
        step.setCompletedAt(LocalDateTime.now());
        stepMapper.insert(step);
    }

    @Override
    @Transactional
    public void errorStep(AiAgentStep step, Exception error) {
        if (step == null) {
            return;
        }
        step.setStatus("ERROR");
        step.setErrorMessage(limit(errorMessage(error), 500));
        step.setCompletedAt(LocalDateTime.now());
        stepMapper.updateById(step);
    }

    @Override
    @Transactional
    public AiAgentArtifact createArtifact(Long runId, Long stepId, String artifactType, String title,
                                          Map<String, Object> content, Long sourceMessageId) {
        AiAgentArtifact artifact = new AiAgentArtifact();
        artifact.setRunId(runId);
        artifact.setStepId(stepId);
        artifact.setArtifactType(artifactType);
        artifact.setTitle(limit(title, 180));
        artifact.setContentJson(toJson(content == null ? Map.of() : content));
        artifact.setStatus("DRAFT");
        artifact.setSourceMessageId(sourceMessageId);
        artifactMapper.insert(artifact);
        return artifact;
    }

    @Override
    @Transactional
    public AiAgentArtifact saveGeneratedFiles(Long runId, Long stepId, Long userId, Long conversationId,
                                              List<ArtifactFiles.Generated> files, Long sourceMessageId) {
        if (files == null || files.isEmpty()) {
            return null;
        }
        AiAgentArtifact artifact = createArtifact(runId, stepId, "GENERATED_FILES", "生成了 " + files.size() + " 个文件", Map.of("files", List.of()), sourceMessageId);
        List<Map<String, Object>> rows = new ArrayList<>();
        long room = ArtifactFiles.MAX_ACCOUNT_BYTES - artifactFileMapper.totalBytes(userId);
        for (ArtifactFiles.Generated each : files) {
            ArtifactFiles.Generated g = each.content() != null && each.content().length > room
                    ? each.notStored("这个账号的产物空间用完了（200MB）") : each;
            Long fileId = null;
            if (g.content() != null) {
                room -= g.content().length;
                AiArtifactFile row = new AiArtifactFile();
                row.setArtifactId(artifact.getId());
                row.setUserId(userId);
                row.setConversationId(conversationId);
                row.setPath(limit(g.path(), 512));
                row.setSizeBytes((long) g.content().length);
                row.setSha256(g.sha256());
                row.setContent(g.content());
                artifactFileMapper.insert(row);
                fileId = row.getId();
            }
            rows.add(ArtifactFiles.row(fileId, g));
        }
        artifact.setContentJson(toJson(Map.of("files", rows)));
        artifact.setStatus("READY");   // 不用确认：没碰用户的东西
        artifactMapper.updateById(artifact);
        return artifact;
    }

    @Override
    public void prepareArtifactSpace(Long userId, Long conversationId) {
        WorkspaceRegistry.CodeTarget target = workspaces.target(userId, conversationId);
        if (!target.artifact() || target.service().access().root() == null) {
            return;
        }
        java.nio.file.Path root = target.service().access().root();
        try (var entries = java.nio.file.Files.list(root)) {
            if (entries.findAny().isPresent()) {
                return;   // 还在：不覆盖（命令可能在这之后又改过）
            }
        } catch (java.io.IOException e) {
            return;
        }
        for (Long id : artifactFileMapper.latestIds(userId, conversationId)) {
            AiArtifactFile file = artifactFileMapper.selectById(id);
            java.nio.file.Path to = file == null ? null : root.resolve(file.getPath()).normalize();
            if (to == null || !to.startsWith(root)) {
                continue;
            }
            try {
                java.nio.file.Files.createDirectories(to.getParent());
                java.nio.file.Files.write(to, file.getContent());
            } catch (java.io.IOException e) {
                log.warn("恢复临时空间失败 {}：{}", file.getPath(), e.toString());
            }
        }
    }

    @Override
    public List<Map<String, Object>> generatedFiles(Long userId, Long notebookId) {
        AiConversation conversation = conversationMapper.selectOne(new LambdaQueryWrapper<AiConversation>()
                .eq(AiConversation::getUserId, userId)
                .eq(AiConversation::getConversationKey, notebookId == null ? AiConversation.DEFAULT_KEY : AiConversation.notebookKey(notebookId)));
        if (conversation == null) {
            return List.of();
        }
        return artifactFileMapper.latestRows(userId, conversation.getId()).stream().map(f -> {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", f.getId());
            row.put("artifactId", f.getArtifactId());
            row.put("path", f.getPath());
            row.put("size", f.getSizeBytes());
            if (f.getSourceMessageId() != null) {
                row.put("sourceMessageId", f.getSourceMessageId());
            }
            return row;
        }).toList();
    }

    @Override
    public AiArtifactFile artifactFile(Long userId, Long artifactId, Long fileId) {
        AiArtifactFile file = artifactFileMapper.selectById(fileId);
        // 三个都要对：这个文件属于这个产物、属于这个账号。说法一样，不告诉别人这个 id 存不存在
        if (file == null || !Objects.equals(file.getArtifactId(), artifactId) || !Objects.equals(file.getUserId(), userId)) {
            throw new BusinessException("文件不存在或无权限访问");
        }
        return file;
    }

    @Override
    @Transactional
    public void completeRun(AiAgentRun run, AiMessage assistantMessage) {
        if (run == null) {
            return;
        }
        run.setAssistantMessageId(assistantMessage == null ? run.getAssistantMessageId() : assistantMessage.getId());
        run.setStatus("DONE");
        run.setCompletedAt(LocalDateTime.now());
        run.setErrorMessage(null);
        runMapper.updateById(run);
    }

    @Override
    @Transactional
    public void errorRun(AiAgentRun run, Exception error) {
        if (run == null) {
            return;
        }
        run.setStatus("ERROR");
        run.setCompletedAt(LocalDateTime.now());
        run.setErrorMessage(limit(errorMessage(error), 500));
        runMapper.updateById(run);
    }

    @Override
    @Transactional
    public void rebindRunMessages(AiAgentRun run, AiMessage userMessage, AiMessage assistantMessage) {
        if (run == null || userMessage == null || assistantMessage == null) {
            return;
        }
        Long staleUserMessageId = run.getUserMessageId();
        run.setUserMessageId(userMessage.getId());
        run.setAssistantMessageId(assistantMessage.getId());
        runMapper.updateById(run);
        // 检索阶段已产出的 artifact 以旧用户消息为来源，一并改指存活的新行，避免执行轨迹悬挂在软删消息上
        if (staleUserMessageId != null && !staleUserMessageId.equals(userMessage.getId())) {
            artifactMapper.update(null, new LambdaUpdateWrapper<AiAgentArtifact>()
                    .eq(AiAgentArtifact::getRunId, run.getId())
                    .eq(AiAgentArtifact::getSourceMessageId, staleUserMessageId)
                    .set(AiAgentArtifact::getSourceMessageId, userMessage.getId()));
        }
    }

    @Override
    @Transactional
    public void cancelRun(AiAgentRun run, String reason) {
        if (run == null) {
            return;
        }
        run.setStatus("CANCELED");
        run.setCompletedAt(LocalDateTime.now());
        run.setErrorMessage(limit(reason, 500));
        runMapper.updateById(run);
    }

    @Override
    public Map<String, Object> getRun(Long userId, Long runId) {
        AiAgentRun run = ownedRun(userId, runId);
        return runRow(run, true);
    }

    @Override
    public List<Map<String, Object>> listRuns(Long userId, Long notebookId) {
        if (notebookId != null) {
            ownedNotebook(userId, notebookId);
        }
        LambdaQueryWrapper<AiAgentRun> query = new LambdaQueryWrapper<AiAgentRun>()
                .eq(AiAgentRun::getUserId, userId)
                .orderByDesc(AiAgentRun::getCreatedAt)
                .last("LIMIT 50");
        if (notebookId != null) {
            query.eq(AiAgentRun::getNotebookId, notebookId);
        }
        return runMapper.selectList(query).stream().map(run -> runRow(run, false)).toList();
    }

    @Override
    @Transactional
    public Map<String, Object> confirmArtifact(Long userId, Long id, Map<String, Object> editedPlan) {
        AiAgentArtifact artifact = artifactMapper.selectByIdForUpdate(id);
        if (artifact == null) {
            throw new BusinessException("草稿不存在");
        }
        AiAgentRun run = ownedRun(userId, artifact.getRunId());
        if ("CONFIRMED".equals(artifact.getStatus())) {
            return artifactRow(artifact, run);
        }
        if (!"DRAFT".equals(artifact.getStatus())) {
            throw new BusinessException("该草稿不能确认");
        }
        if ("WIKI_DRAFT".equals(artifact.getArtifactType())) {
            KnowledgePatchSet patchSet = ensureWikiPatchSet(userId, artifact, run);
            artifact.setTargetType("WIKI_PATCH_SET");
            artifact.setTargetId(patchSet.getId());
        } else if ("PLAN_DRAFT".equals(artifact.getArtifactType())
                || "TASK_DRAFT".equals(artifact.getArtifactType())
                || "ROUTINE_DRAFT".equals(artifact.getArtifactType())) {
            // 用户在确认弹窗里“修改”过：以提交的条目覆盖草稿内容后再落库，
            // 并把覆盖后的内容写回 artifact，使产物记录与实际创建的任务一致。
            applyPlanEdits(artifact, editedPlan);
            Map<String, Object> result = confirmPlanArtifact(userId, artifact);
            artifact.setContentJson(toJson(merge(parseMap(artifact.getContentJson()), Map.of("confirmResult", result))));
            artifact.setTargetType(text(result.get("targetType"), "PLAN_BATCH"));
            artifact.setTargetId(parseLong(result.get("targetId"), artifact.getId()));
        } else if ("CODE_DRAFT".equals(artifact.getArtifactType())) {
            // 落盘。基线校验在 WorkspaceService.write 里：草稿记的是「agent 读到这个文件时」
            // 的内容指纹，从那一刻到用户点确认可能隔着几分钟，这段时间里用户完全可能
            // 在自己的编辑器里改了同一个文件。不校验就是用旧内容把新内容整份吃掉。
            List<Map<String, Object>> written = confirmCodeArtifact(userId, artifact, editedPlan);
            artifact.setContentJson(toJson(merge(parseMap(artifact.getContentJson()),
                    Map.of("writtenFiles", written.stream().map(f -> f.get("path")).toList()))));
            artifact.setTargetType("WORKSPACE_FILES");
            artifact.setTargetId(artifact.getId());
        } else if ("MEMORY_DRAFT".equals(artifact.getArtifactType())) {
            // 「清空必须获胜」：草稿活得比 run 长，用户清空记忆之后这条草稿仍躺在面板上，
            // 点确认就会把「已清空对话里提炼出来的事实」写回长期记忆 —— 那是真正的数据复活。
            // run 开始时快照的纪元与用户活值不符，说明中间清空过，拒绝。
            //
            // 覆盖边界（写在判断旁边，别让它变成第二句 V27）：本检查<b>不</b>覆盖
            // 「读活值与写记忆之间恰好插进一次 clearMemory」那个事务内的毫秒级窗口 ——
            // clearMemory 持 conversationLocks 的用户锁，confirmArtifact 不持（它是 @Transactional，
            // 仓库既有次序是锁在事务外，在事务里再套锁是反的）。与 upsertMemory 同形状。
            // 它消掉的是「草稿整个生命周期都能复活记忆」，不是「清空必然获胜」。
            Long snapshot = run.getMemoryEpoch();
            Long live = userMapper.currentMemoryEpoch(userId);
            if (snapshot != null && live != null && !snapshot.equals(live)) {
                throw new BusinessException("这条记忆草稿来自你已经清空的对话，不能再写入长期记忆");
            }
            // 与计划草稿同一条纪律：确认之前 user_ai_memory 一字不动。
            // 用户在弹窗里逐条勾选，这里以提交的条目为准；没带 body 就整份接受。
            // 草稿是加 / 改 / 作废（第一百四十三轮，MemoryDraftRows）；请求体只能在草稿里挑，不能多出别的改动
            Map<String, Object> draftContent = parseMap(artifact.getContentJson());
            List<?> draftRows = draftContent.get("items") instanceof List<?> l ? l : List.of();
            List<LongTermMemoryStore.Change> changes = MemoryDraftRows.changes(draftRows,
                    editedPlan == null ? null : editedPlan.get("items"));
            String source = "CLI".equals(draftContent.get("source")) ? LongTermMemoryStore.SOURCE_CLI : LongTermMemoryStore.SOURCE_WEB;
            List<String> done = changes.isEmpty() ? List.of() : memoryStore.apply(userId, changes, source);
            artifact.setContentJson(toJson(merge(draftContent, Map.of("confirmedItems", done))));
            artifact.setTargetType("USER_AI_MEMORY");
            artifact.setTargetId(artifact.getId());
        } else {
            artifact.setTargetType(artifact.getArtifactType());
            artifact.setTargetId(artifact.getId());
        }
        artifact.setStatus("CONFIRMED");
        artifactMapper.updateById(artifact);
        if (funnelService != null) {
            funnelService.recordMilestone("draft_confirmed", userId);
        }
        return artifactRow(artifactMapper.selectById(id), run);
    }

    /**
     * 把代码草稿落到磁盘上。
     *
     * <h2>一个文件写失败时，整批都不写</h2>
     *
     * <p>先把每个文件都校验一遍（路径合法、基线相符），全部通过了再逐个写。
     * 逐个「校验并写」的话，第三个文件基线不符时前两个已经落盘了 ——
     * 用户看到一条报错，却不知道自己的工作目录已经被改了一半，
     * 而那一半改动属于一个他并没有完整确认的方案。
     *
     * <p>这不是事务：写到第二个文件时磁盘满了仍然会留下半批。
     * 但它消掉了唯一一种<b>可预见</b>的半批（基线不符），而那正是最常发生的一种。
     *
     * <p>请求体带 {@code files} 时以它为准（用户在弹窗里取消勾选了某些文件），
     * 与计划草稿「省略 body 即按原样应用」的既有约定一致。
     */
    private List<Map<String, Object>> confirmCodeArtifact(Long userId, AiAgentArtifact artifact, Map<String, Object> body) {
        Map<String, Object> content = parseMap(artifact.getContentJson());
        Object stored = content.get("files");
        List<Map<String, Object>> files = new ArrayList<>();
        if (stored instanceof List<?> list) {
            for (Object row : list) {
                if (row instanceof Map<?, ?> map) {
                    files.add(castRow(map));
                }
            }
        }
        Object chosen = body == null ? null : body.get("files");
        if (chosen instanceof List<?> picked && !picked.isEmpty()) {
            Set<String> keep = new LinkedHashSet<>();
            for (Object row : picked) {
                if (row instanceof Map<?, ?> map && map.get("path") != null) {
                    keep.add(String.valueOf(map.get("path")));
                }
            }
            // 只用请求体挑<b>哪些</b>文件，内容仍以草稿为准 ——
            // 让请求体决定写进磁盘的内容，等于开了一条绕过整个 agent 的任意写入口。
            files = files.stream().filter(f -> keep.contains(String.valueOf(f.get("path")))).toList();
        }
        if (files.isEmpty()) {
            throw new BusinessException("这份草稿没有要写入的文件");
        }
        // 桌面应用的草稿写在用户自己的电脑上（外壳的 apply）。这里不碰服务器的磁盘。
        // 没带 desktopApplied 就不标已确认：那是还没在桌面里写过。
        if (Boolean.TRUE.equals(content.get("desktop"))) {
            if (body == null || !Boolean.TRUE.equals(body.get("desktopApplied"))) {
                throw new BusinessException("这份草稿要在桌面应用里确认，才会写进你的电脑");
            }
            return files;
        }
        // 「先全部校验、再逐个写」的规则住在 WorkspaceService.writeAll 里，不在这里重写一遍。
        workspaces.service(userId).writeAll(files.stream()   // 写进确认的这个账号自己选的文件夹
                .map(f -> new WorkspaceService.PendingWrite(
                        String.valueOf(f.get("path")),
                        f.get("content") == null ? "" : String.valueOf(f.get("content")),
                        f.get("baseline") == null ? null : String.valueOf(f.get("baseline"))))
                .toList());
        return files;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> castRow(Map<?, ?> map) {
        return (Map<String, Object>) map;
    }

    /**
     * 把用户在确认弹窗里“修改”后的条目覆盖到草稿内容上（仅计划类草稿）。
     * 只接受 tasks / routines 两个列表；未提供则保持原草稿不变（向后兼容旧的无 body 确认）。
     * 条目本身仍走 toTaskCreateRequest/routineService 的字段校验与用户隔离，不放大权限。
     */
    private void applyPlanEdits(AiAgentArtifact artifact, Map<String, Object> editedPlan) {
        if (editedPlan == null) return;
        boolean hasTasks = editedPlan.get("tasks") instanceof List<?>;
        boolean hasRoutines = editedPlan.get("routines") instanceof List<?>;
        if (!hasTasks && !hasRoutines) return;
        Map<String, Object> content = parseMap(artifact.getContentJson());
        if (hasTasks) {
            content.put("tasks", mapList(editedPlan.get("tasks")));
            content.remove("suggestedTasks");
        }
        if (hasRoutines) {
            content.put("routines", mapList(editedPlan.get("routines")));
            content.remove("suggestedRoutines");
        }
        artifact.setContentJson(toJson(content));
    }

    private Map<String, Object> confirmPlanArtifact(Long userId, AiAgentArtifact artifact) {
        Map<String, Object> content = parseMap(artifact.getContentJson());
        List<Map<String, Object>> tasks = mapList(firstNonNull(content.get("tasks"), content.get("suggestedTasks")));
        List<Map<String, Object>> routines = mapList(firstNonNull(content.get("routines"), content.get("suggestedRoutines")));
        if ("TASK_DRAFT".equals(artifact.getArtifactType()) && tasks.isEmpty()) {
            tasks = List.of(content);
        }
        if ("ROUTINE_DRAFT".equals(artifact.getArtifactType()) && routines.isEmpty()) {
            routines = List.of(content);
        }

        List<Long> taskIds = new ArrayList<>();
        List<Long> routineIds = new ArrayList<>();
        List<Map<String, Object>> failures = new ArrayList<>();

        for (Map<String, Object> task : tasks) {
            try {
                TaskCreateRequest request = toTaskCreateRequest(task);
                if (request.getRepeatWeeks() != null && request.getRepeatWeeks() > 1 && request.getStartTime() != null) {
                    // 每条一个独立事务：业务异常被 catch 住时，外层事务不会已经被标成 rollback-only
                    List<StudyTask> created = itemTx.execute(status -> studyTaskService.createRepeated(userId, request));
                    if (created != null) {
                        for (StudyTask item : created) {
                            taskIds.add(item.getId());
                        }
                    }
                } else {
                    StudyTask created = itemTx.execute(status -> studyTaskService.create(userId, request));
                    if (created != null) taskIds.add(created.getId());
                }
            } catch (Exception e) {
                failures.add(Map.of(
                        "type", "TASK",
                        "title", text(task.get("title"), "Untitled task"),
                        "error", limit(errorMessage(e), 300)
                ));
            }
        }

        for (Map<String, Object> routine : routines) {
            try {
                Map<String, Object> body = new LinkedHashMap<>(routine);
                body.put("title", text(body.get("title"), "AI routine"));
                StudyRoutine created = itemTx.execute(status -> routineService.create(userId, body));
                if (created != null) routineIds.add(created.getId());
            } catch (Exception e) {
                failures.add(Map.of(
                        "type", "ROUTINE",
                        "title", text(routine.get("title"), "Untitled routine"),
                        "error", limit(errorMessage(e), 300)
                ));
            }
        }

        int requestedCount = tasks.size() + routines.size();
        int createdCount = taskIds.size() + routineIds.size();
        if (requestedCount == 0) {
            throw new BusinessException("No task or routine draft found.");
        }
        if (createdCount == 0) {
            throw new BusinessException("No draft item was created successfully.");
        }

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("createdTasks", taskIds.size());
        result.put("createdRoutines", routineIds.size());
        result.put("taskIds", taskIds);
        result.put("routineIds", routineIds);
        result.put("failures", failures);
        if (taskIds.size() == 1 && routineIds.isEmpty()) {
            result.put("targetType", "TASK");
            result.put("targetId", taskIds.get(0));
        } else if (routineIds.size() == 1 && taskIds.isEmpty()) {
            result.put("targetType", "ROUTINE");
            result.put("targetId", routineIds.get(0));
        } else {
            result.put("targetType", "PLAN_BATCH");
            result.put("targetId", artifact.getId());
        }
        return result;
    }

    private TaskCreateRequest toTaskCreateRequest(Map<String, Object> item) {
        TaskCreateRequest request = new TaskCreateRequest();
        request.setTitle(text(item.get("title"), "AI task"));
        request.setDescription(text(item.get("description"), null));
        request.setQuadrant(clamp(parseInteger(firstNonNull(item.get("quadrant"), item.get("suggestedQuadrant")), 2), 1, 4));
        request.setPriority(clamp(parseInteger(item.get("priority"), 1), 0, 3));
        request.setStatus(clamp(parseInteger(item.get("status"), 0), 0, 2));
        request.setStartTime(parseDateTime(item.get("startTime")));
        request.setDurationMinutes(parseInteger(item.get("durationMinutes"), null));
        request.setRepeatWeeks(parseInteger(item.get("repeatWeeks"), null));
        request.setTaskType(text(item.get("taskType"), null));
        request.setDifficulty(clamp(parseInteger(item.get("difficulty"), 3), 1, 5));
        request.setAiReminderReason(text(firstNonNull(item.get("aiReminderReason"), item.get("reminderReason")), null));
        request.setReminderOffsets(parseIntegerList(firstNonNull(item.get("reminderOffsets"), item.get("suggestedReminderOffsets"))));
        request.setDeadline(parseDateTime(item.get("deadline")));
        request.setReminderTime(parseDateTime(item.get("reminderTime")));
        return request;
    }

    @Override
    @Transactional
    public Map<String, Object> discardArtifact(Long userId, Long id) {
        AiAgentArtifact artifact = artifactMapper.selectByIdForUpdate(id);
        if (artifact == null) {
            throw new BusinessException("草稿不存在");
        }
        AiAgentRun run = ownedRun(userId, artifact.getRunId());
        if (!"CONFIRMED".equals(artifact.getStatus())) {
            artifact.setStatus("DISCARDED");
            artifactMapper.updateById(artifact);
        }
        return artifactRow(artifactMapper.selectById(id), run);
    }

    private AiNotebookSource createSourceShell(Long userId, Long notebookId, String sourceType, String title,
                                               String url, String filePath) {
        AiNotebookSource source = new AiNotebookSource();
        source.setUserId(userId);
        source.setNotebookId(notebookId);
        source.setSourceType(sourceType);
        source.setTitle(title);
        source.setUrl(url);
        source.setFilePath(filePath);
        source.setStatus("UPLOADED");
        source.setIndexStatus("NOT_INDEXED");
        sourceMapper.insert(source);
        return source;
    }

    private String writeChunks(AiNotebookSource source, String content, Map<String, Object> metadata) {
        String text = content == null ? "" : content.trim();
        if (text.isBlank()) {
            throw new BusinessException("资料内容为空，无法解析");
        }
        int index = 0;
        List<String> parentChunkTexts = new ArrayList<>();
        for (String chunk : splitChunks(text)) {
            AiSourceChunk entity = new AiSourceChunk();
            entity.setSourceId(source.getId());
            entity.setKnowledgeSourceId(source.getKnowledgeSourceId());
            entity.setChunkIndex(index++);
            entity.setContent(chunk);
            entity.setMetadataJson(toJson(metadata == null ? Map.of() : metadata));
            chunkMapper.insert(entity);
            parentChunkTexts.add(chunk);
        }
        return ragContentHashService.hashChunkTexts(parentChunkTexts);
    }

    private List<String> splitChunks(String text) {
        List<String> chunks = new ArrayList<>();
        int start = 0;
        while (start < text.length()) {
            int end = Math.min(text.length(), start + CHUNK_SIZE);
            chunks.add(text.substring(start, end));
            if (end >= text.length()) {
                break;
            }
            start = Math.max(end - CHUNK_OVERLAP, start + 1);
        }
        return chunks;
    }

    private String extractFileText(MultipartFile file) throws Exception {
        String contentType = file.getContentType();
        String fileName = file.getOriginalFilename() == null ? "" : file.getOriginalFilename();
        if (FileParseUtil.isPdf(contentType)) {
            return FileParseUtil.extractPdfText(file);
        }
        if (FileParseUtil.isExcel(contentType, fileName)) {
            return FileParseUtil.extractExcelText(file);
        }
        if (FileParseUtil.isText(contentType, fileName)) {
            return new String(file.getBytes(), StandardCharsets.UTF_8);
        }
        throw new BusinessException("当前 Notebook v1 仅支持 PDF、Excel、CSV、Markdown、JSON 和文本资料");
    }

    private String inferSourceType(String contentType, String fileName) {
        if (FileParseUtil.isPdf(contentType)) return "PDF";
        if (FileParseUtil.isExcel(contentType, fileName)) return "EXCEL";
        if (isImageUpload(contentType, fileName)) return "IMAGE";
        return "TEXT";
    }

    private boolean isImageUpload(String contentType, String fileName) {
        if (FileParseUtil.isImage(contentType)) return true;
        // 部分浏览器/客户端上传时 contentType 是 octet-stream，按后缀兜底
        String lower = fileName == null ? "" : fileName.toLowerCase();
        return lower.endsWith(".png") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")
                || lower.endsWith(".gif") || lower.endsWith(".webp") || lower.endsWith(".bmp");
    }

    /**
     * 「这次问答要不要带上 Wiki」——<b>两个调用点共用的唯一判断</b>。
     *
     * <p>{@code includeWiki} 单独<b>什么都不做</b>：{@code wikiContext} 在
     * {@code selectedWikiPageIds} 为空时返回空表。所以真正决定有没有 Wiki 行的是选择本身，
     * 而 {@code includeWiki} 是它的一个别名开关。三处判断里 {@code AiServiceImpl:994} 与
     * {@code MultiAgentOrchestratorImpl:35} 都写的是 OR，这里收敛成同一个式子。
     *
     * <p>识别点复用：<b>条件里出现 {@code ||} 而另一个同源调用点没有</b>，多半是漏了一边，
     * 不是两边本该不同 —— 这是该识别点在本仓库的第四个实例。
     */
    private boolean includeWikiRequested(Map<String, Object> contextOptions) {
        if (contextOptions == null) return false;
        return Boolean.TRUE.equals(contextOptions.get(ContextOptionKeys.INCLUDE_WIKI))
                || !longList(contextOptions.get(ContextOptionKeys.SELECTED_WIKI_PAGE_IDS)).isEmpty();
    }

    private List<Map<String, Object>> wikiContext(Long userId, Map<String, Object> contextOptions) {
        List<Long> selectedIds = longList(contextOptions.get(ContextOptionKeys.SELECTED_WIKI_PAGE_IDS));
        if (selectedIds.isEmpty()) {
            return List.of();
        }
        List<UserKnowledgePage> pages = knowledgePageMapper.selectList(new LambdaQueryWrapper<UserKnowledgePage>()
                .eq(UserKnowledgePage::getUserId, userId)
                .in(UserKnowledgePage::getId, selectedIds));
        if (pages.size() != selectedIds.size()) {
            throw new BusinessException("选择的 Wiki 页面不存在或无权限访问");
        }
        List<Map<String, Object>> rows = new ArrayList<>();
        for (UserKnowledgePage page : pages) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put(CandidateKeys.SOURCE_ID, CandidateKeys.wikiSourceId(page.getId()));
            row.put("title", page.getTitle());
            row.put(CandidateKeys.SOURCE_TYPE, "WIKI_PAGE");
            row.put(CandidateKeys.CHUNK_INDEX, 0);
            row.put("content", limit(text(page.getContentSummary(), page.getTitle()), 1600));
            row.put(CandidateKeys.EXPLICIT, true);
            rows.add(row);
        }
        return rows;
    }

    private KnowledgePatchSet ensureWikiPatchSet(Long userId, AiAgentArtifact artifact, AiAgentRun run) {
        if ("WIKI_PATCH_SET".equals(artifact.getTargetType()) && artifact.getTargetId() != null) {
            KnowledgePatchSet existing = knowledgePatchSetMapper.selectOne(new LambdaQueryWrapper<KnowledgePatchSet>()
                    .eq(KnowledgePatchSet::getUserId, userId)
                    .eq(KnowledgePatchSet::getId, artifact.getTargetId()));
            if (existing != null) {
                return existing;
            }
        }
        Map<String, Object> content = parseMap(artifact.getContentJson());
        String title = limit(text(content.get("title"), artifact.getTitle()), 120);
        String raw = text(content.get("content"), text(content.get("markdown"), artifact.getTitle()));
        String body = limit(raw, 5000);
        Long sourceMessageId = artifact.getSourceMessageId();
        KnowledgePatchSet pending = null;
        if (sourceMessageId != null) {
            pending = knowledgePatchSetMapper.selectOne(new LambdaQueryWrapper<KnowledgePatchSet>()
                    .eq(KnowledgePatchSet::getUserId, userId)
                    .eq(KnowledgePatchSet::getSourceMessageId, sourceMessageId)
                    .eq(KnowledgePatchSet::getStatus, "PENDING")
                    .eq(KnowledgePatchSet::getTriggerType, "AGENT")
                    .last("LIMIT 1"));
        }
        if (pending != null) {
            return pending;
        }
        // 先洗再截（第七十四轮第六遍 review：先截到 5000 字会截掉收尾的围栏，包的那层就剥不掉了）；洗完是空的当场说。
        // 放在「同一条消息已经有待合入的批次就复用」之后（第七遍：放在前面的话，能复用的也被拒了）
        com.zhiqu.service.knowledge.WikiDrafts.Body draft = com.zhiqu.service.knowledge.WikiDrafts.require(raw, null, 5000, title);

        KnowledgeSource source = new KnowledgeSource();
        source.setUserId(userId);
        source.setSourceType("AGENT");
        source.setTitle("Agent 草稿来源：" + title);
        source.setSourceRef("agent-run:" + run.getId() + "/artifact:" + artifact.getId());
        source.setEncryptedContent(cryptoService.encrypt(body));
        source.setEncryptionVersion("v1");
        source.setContentSummary(limit(draft.text().replaceAll("\\s+", " "), 780));   // 摘要照洗过的草稿写，和确认框里看到的一样
        source.setMessageId(sourceMessageId);
        source.setImmutableHash(sha256(source.getSourceRef() + "\n" + body));
        knowledgeSourceMapper.insert(source);

        KnowledgePatchSet patchSet = new KnowledgePatchSet();
        patchSet.setUserId(userId);
        patchSet.setTitle(title);
        patchSet.setSummary(limit(draft.text().replaceAll("\\s+", " "), 900));
        patchSet.setStatus("PENDING");
        patchSet.setTriggerType("AGENT");
        patchSet.setSourceMessageId(sourceMessageId);
        knowledgePatchSetMapper.insert(patchSet);

        UserKnowledgeRevision revision = com.zhiqu.service.knowledge.WikiDrafts.pending(userId, patchSet.getId(), title, draft, cryptoService);
        revision.setSourceMessageId(sourceMessageId);
        knowledgeRevisionMapper.insert(revision);
        return patchSet;
    }

    @Override
    public Map<String, Object> archiveDesktopTurn(Long userId, Map<String, Object> body) {
        DesktopTurnFiles.Parsed turn = DesktopTurnFiles.parse(body);
        // 上下文占用（第二百六十九轮）：本机宿主跑完交回的那份，按对话存一份；认不出来当没有
        Map<String, Object> usage = ChatContextUsage.sanitize(body.get("contextUsage"));
        return conversationLocks.withUserLock(userId, () -> writeTx.execute(status -> insertDesktopTurn(userId, turn, usage)));
    }

    /** 用户消息、回答、步骤，有草稿再挂一轮和一份只在桌面里确认的 CODE_DRAFT */
    private Map<String, Object> insertDesktopTurn(Long userId, DesktopTurnFiles.Parsed turn, Map<String, Object> usage) {
        if (turn.notebookId() != null) {
            ownedNotebook(userId, turn.notebookId());
        }
        String key = turn.notebookId() == null ? AiConversation.DEFAULT_KEY : AiConversation.notebookKey(turn.notebookId());
        conversationMapper.upsertActive(userId, key,
                turn.notebookId() == null ? "默认对话" : "Notebook " + turn.notebookId() + " 对话");
        AiConversation conversation = conversationMapper.selectOne(new LambdaQueryWrapper<AiConversation>()
                .eq(AiConversation::getUserId, userId)
                .eq(AiConversation::getConversationKey, key));
        if (conversation == null) {
            throw new BusinessException("对话没有建起来");
        }
        AiMessage userMessage = doneMessage(userId, conversation.getId(), "user", turn.message());
        String conclusion = turn.conclusion().isBlank() ? "（没有结论）" : turn.conclusion();
        AiMessage assistant = doneMessage(userId, conversation.getId(), "assistant", conclusion);
        messageMapper.saveSteps(assistant.getId(), userId, toJson(turn.steps()));
        if (usage != null) {
            try {
                conversationMapper.saveContextUsage(conversation.getId(), userId,
                        toJson(ChatContextUsage.envelope(usage, "desktop", assistant.getId(), LocalDateTime.now().toString())));
            } catch (Exception e) {
                log.warn("上下文占用没存上（不影响回答） conversationId={} err={}", conversation.getId(), e.toString());
            }
        }
        Long artifactId = null;
        if (!turn.files().isEmpty()) {
            Map<String, Object> options = new LinkedHashMap<>();
            options.put("desktop", true);
            if (!turn.command().isEmpty()) {
                options.put("codeCommand", turn.command());
            }
            AiAgentRun run = beginRun(userId, turn.notebookId(), "AUTO", options, userMessage, assistant);
            Map<String, Object> content = new LinkedHashMap<>();
            content.put("desktop", true);
            content.put("folder", turn.folder());
            content.put("files", turn.files());
            AiAgentArtifact artifact = createArtifact(run.getId(), null, "CODE_DRAFT",
                    "改了 " + turn.files().size() + " 个文件", content, assistant.getId());
            completeRun(run, assistant);
            artifactId = artifact.getId();
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("userMessageId", userMessage.getId());
        out.put("assistantMessageId", assistant.getId());
        if (artifactId != null) {
            out.put("artifactId", artifactId);
        }
        return out;
    }

    private AiMessage doneMessage(Long userId, Long conversationId, String role, String content) {
        AiMessage message = new AiMessage();
        message.setUserId(userId);
        message.setConversationId(conversationId);
        message.setRole(role);
        message.setContent(content);
        message.setStatus("DONE");
        message.setRequestId(UUID.randomUUID().toString());
        message.setReasoningMode("OFF");
        message.setWebSearchEnabled(false);
        message.setCompletedAt(LocalDateTime.now());
        messageMapper.insert(message);
        if ("user".equals(role) && funnelService != null) {
            funnelService.recordMilestone("first_ai_message", userId);
        }
        return message;
    }

    private AiNotebook ownedNotebook(Long userId, Long id) {
        if (id == null) {
            throw new BusinessException("Notebook 不存在");
        }
        AiNotebook notebook = notebookMapper.selectOne(new LambdaQueryWrapper<AiNotebook>()
                .eq(AiNotebook::getUserId, userId)
                .eq(AiNotebook::getId, id));
        if (notebook == null) {
            throw new BusinessException("Notebook 不存在或无权限访问");
        }
        return notebook;
    }

    private AiAgentRun ownedRun(Long userId, Long id) {
        if (id == null) {
            throw new BusinessException("AgentRun 不存在");
        }
        AiAgentRun run = runMapper.selectOne(new LambdaQueryWrapper<AiAgentRun>()
                .eq(AiAgentRun::getUserId, userId)
                .eq(AiAgentRun::getId, id));
        if (run == null) {
            throw new BusinessException("AgentRun 不存在或无权限访问");
        }
        if (run.getNotebookId() != null) {
            ownedNotebook(userId, run.getNotebookId());
        }
        return run;
    }

    private Long resolveNotebookId(Long userId, Long notebookId) {
        return notebookId == null ? ensureDefaultNotebook(userId).getId() : ownedNotebook(userId, notebookId).getId();
    }

    private Map<String, Object> notebookRow(AiNotebook notebook) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", notebook.getId());
        row.put("title", notebook.getTitle());
        row.put("description", notebook.getDescription());
        if (notebook.getFolderPath() != null && !notebook.getFolderPath().isBlank()) {
            row.put("folderPath", notebook.getFolderPath());
        }
        if (notebook.getDeviceId() != null && !notebook.getDeviceId().isBlank()) {
            row.put("deviceId", notebook.getDeviceId());
        }
        row.put("status", notebook.getStatus());
        row.put("createdAt", notebook.getCreatedAt());
        row.put("updatedAt", notebook.getUpdatedAt());
        row.put("sourceCount", sourceMapper.selectCount(new LambdaQueryWrapper<AiNotebookSource>()
                .eq(AiNotebookSource::getNotebookId, notebook.getId())
                .eq(AiNotebookSource::getUserId, notebook.getUserId())));
        return row;
    }

    private Map<String, Object> sourceRow(AiNotebookSource source) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", source.getId());
        row.put("notebookId", source.getNotebookId());
        row.put("knowledgeSourceId", source.getKnowledgeSourceId());
        row.put(CandidateKeys.SOURCE_TYPE, source.getSourceType());
        row.put("title", source.getTitle());
        row.put("url", source.getUrl());
        row.put("status", source.getStatus());
        row.put("parseError", source.getParseError());
        row.put("contentHash", source.getContentHash());
        // 读投影，不写回旧列。ai_notebook_source.index_status 是 15 写 / 1 读，
        // 而那一读就是这里（前端拿它画一个圆点的颜色）。给它再挂第 16 个写入方只为让点变色，
        // 与投影表「收敛重复状态」的存在意义相反。翻转这一个读取点，新增零个写入方。
        // 回落是必需的：V29 只建表不填数据，投影行由 RECONCILE_UNITS 作业枚举，
        // 对账跑完前本表是空的；未被对账到的资料同理。
        String projectedIndexStatus = ragUnitRegistry.indexStatusOf(
                com.zhiqu.rag.RagNamespace.NOTEBOOK_SOURCE, source.getId());
        // 空白与不存在同样回落：空状态不是信息，把它当成「有值」会让界面显示一片空白，
        // 而那看起来像「没索引」而不是「读错了地方」。
        row.put("indexStatus", projectedIndexStatus != null && !projectedIndexStatus.isBlank()
                ? projectedIndexStatus : source.getIndexStatus());
        row.put("indexVersion", source.getIndexVersion());
        row.put("indexError", source.getIndexError());
        row.put("indexedAt", source.getIndexedAt());
        row.put("hasFile", source.getFilePath() != null && !source.getFilePath().isBlank());
        row.put("createdAt", source.getCreatedAt());
        row.put("updatedAt", source.getUpdatedAt());
        row.put("chunkCount", chunkMapper.selectCount(new LambdaQueryWrapper<AiSourceChunk>()
                .eq(AiSourceChunk::getSourceId, source.getId())));
        return row;
    }

    private Map<String, Object> runRow(AiAgentRun run, boolean details) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", run.getId());
        row.put("userMessageId", run.getUserMessageId());
        row.put("assistantMessageId", run.getAssistantMessageId());
        row.put("notebookId", run.getNotebookId());
        row.put("status", run.getStatus());
        row.put("agentMode", run.getAgentMode());
        row.put("contextOptions", parseMap(run.getContextOptionsJson()));
        row.put("executionMode", run.getExecutionMode());
        row.put("maxParallelTasks", run.getMaxParallelTasks());
        row.put("timeoutSeconds", run.getTimeoutSeconds());
        row.put("createdAt", run.getCreatedAt());
        row.put("completedAt", run.getCompletedAt());
        row.put("errorMessage", run.getErrorMessage());
        if (details) {
            row.put("tasks", taskGraphService.listTaskRows(run.getId()));
            row.put("steps", stepMapper.selectList(new LambdaQueryWrapper<AiAgentStep>()
                    .eq(AiAgentStep::getRunId, run.getId())
                    .orderByAsc(AiAgentStep::getStepOrder)
                    .orderByAsc(AiAgentStep::getId)).stream().map(this::stepRow).toList());
            row.put("artifacts", artifactMapper.selectList(new LambdaQueryWrapper<AiAgentArtifact>()
                    .eq(AiAgentArtifact::getRunId, run.getId())
                    .orderByAsc(AiAgentArtifact::getId)).stream().map(item -> artifactRow(item, run)).toList());
            row.put("claims", blackboardService.listClaimRows(run.getId()));
            row.put("evidence", blackboardService.listEvidenceRows(run.getId()));
            row.put("verifierFindings", blackboardService.listFindingRows(run.getId()));
        }
        return row;
    }

    private Map<String, Object> stepRow(AiAgentStep step) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", step.getId());
        row.put("runId", step.getRunId());
        row.put("taskId", step.getTaskId());
        row.put("agentType", step.getAgentType());
        row.put("stepOrder", step.getStepOrder());
        row.put("parallelGroupId", step.getParallelGroupId());
        row.put("attemptNo", step.getAttemptNo());
        row.put("status", step.getStatus());
        row.put("publicSummary", step.getPublicSummary());
        row.put("errorMessage", step.getErrorMessage());
        row.put("startedAt", step.getStartedAt());
        row.put("completedAt", step.getCompletedAt());
        return row;
    }

    private Map<String, Object> artifactRow(AiAgentArtifact artifact, AiAgentRun run) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", artifact.getId());
        row.put("runId", artifact.getRunId());
        row.put("stepId", artifact.getStepId());
        row.put("artifactType", artifact.getArtifactType());
        row.put("title", artifact.getTitle());
        row.put("content", parseMap(artifact.getContentJson()));
        row.put("status", artifact.getStatus());
        row.put("targetType", artifact.getTargetType());
        row.put("targetId", artifact.getTargetId());
        row.put("sourceMessageId", artifact.getSourceMessageId());
        row.put("createdAt", artifact.getCreatedAt());
        row.put("updatedAt", artifact.getUpdatedAt());
        return row;
    }

    private String normalizeAgentMode(String mode) {
        String value = text(mode, "AUTO").toUpperCase(Locale.ROOT);
        return Set.of("AUTO", "CHAT_ONLY", "RESEARCH", "PLAN").contains(value) ? value : "AUTO";
    }

    private List<Long> longList(Object value) {
        if (!(value instanceof List<?> list)) {
            return List.of();
        }
        List<Long> result = new ArrayList<>();
        for (Object item : list) {
            try {
                result.add(Long.parseLong(String.valueOf(item)));
            } catch (Exception ignored) {
            }
        }
        return result;
    }

    private List<Map<String, Object>> sortContextRows(List<Map<String, Object>> rows, String query) {
        if (rows == null || rows.size() <= 1 || query == null || query.isBlank()) {
            return rows == null ? List.of() : rows;
        }
        List<String> terms = queryTerms(query);
        if (terms.isEmpty()) {
            return rows;
        }
        List<Map<String, Object>> sorted = new ArrayList<>(rows);
        sorted.sort(Comparator
                .comparingInt((Map<String, Object> row) -> scoreContextRow(row, terms))
                .reversed()
                .thenComparing(row -> String.valueOf(row.getOrDefault("title", ""))));
        return sorted;
    }

    private List<String> queryTerms(String query) {
        String normalized = query.toLowerCase(Locale.ROOT)
                .replaceAll("[^\\p{IsHan}a-z0-9]+", " ")
                .trim();
        if (normalized.isBlank()) {
            return List.of();
        }
        List<String> result = new ArrayList<>();
        for (String term : normalized.split("\\s+")) {
            if (term.length() >= 2 && !result.contains(term)) {
                result.add(term);
            }
        }
        return result.size() > 12 ? result.subList(0, 12) : result;
    }

    private int scoreContextRow(Map<String, Object> row, List<String> terms) {
        String haystack = (String.valueOf(row.getOrDefault("title", "")) + "\n"
                + String.valueOf(row.getOrDefault("content", ""))).toLowerCase(Locale.ROOT);
        int score = 0;
        for (String term : terms) {
            if (haystack.contains(term)) {
                score++;
            }
        }
        return score;
    }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> mapList(Object value) {
        if (!(value instanceof List<?> list)) {
            return List.of();
        }
        List<Map<String, Object>> result = new ArrayList<>();
        for (Object item : list) {
            if (item instanceof Map<?, ?> map) {
                Map<String, Object> row = new LinkedHashMap<>();
                for (Map.Entry<?, ?> entry : map.entrySet()) {
                    if (entry.getKey() != null) {
                        row.put(String.valueOf(entry.getKey()), entry.getValue());
                    }
                }
                result.add(row);
            }
        }
        return result;
    }

    private Object firstNonNull(Object first, Object second) {
        return first != null ? first : second;
    }

    private Integer parseInteger(Object value, Integer fallback) {
        if (value == null || String.valueOf(value).isBlank()) {
            return fallback;
        }
        try {
            return Integer.parseInt(String.valueOf(value).trim());
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private Long parseLong(Object value, Long fallback) {
        if (value == null || String.valueOf(value).isBlank()) {
            return fallback;
        }
        try {
            return Long.parseLong(String.valueOf(value).trim());
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private int clamp(Integer value, int min, int max) {
        int safeValue = value == null ? min : value;
        return Math.max(min, Math.min(max, safeValue));
    }

    private LocalDateTime parseDateTime(Object value) {
        if (value == null || String.valueOf(value).isBlank()) {
            return null;
        }
        String text = String.valueOf(value).trim();
        try {
            return LocalDateTime.parse(text, DATE_TIME_FORMATTER);
        } catch (DateTimeParseException ignored) {
        }
        try {
            return LocalDateTime.parse(text);
        } catch (DateTimeParseException ignored) {
        }
        try {
            return LocalDate.parse(text).atTime(23, 59);
        } catch (DateTimeParseException ignored) {
            return null;
        }
    }

    private List<Integer> parseIntegerList(Object value) {
        List<Integer> result = new ArrayList<>();
        if (value == null) {
            return result;
        }
        if (value instanceof List<?> list) {
            for (Object item : list) {
                Integer parsed = parseInteger(item, null);
                if (parsed != null && parsed >= 0 && parsed <= 365 && !result.contains(parsed)) {
                    result.add(parsed);
                }
            }
            return result;
        }
        for (String part : String.valueOf(value).split(",")) {
            Integer parsed = parseInteger(part.trim(), null);
            if (parsed != null && parsed >= 0 && parsed <= 365 && !result.contains(parsed)) {
                result.add(parsed);
            }
        }
        return result;
    }

    private Map<String, Object> merge(Map<String, Object> base, Map<String, Object> extra) {
        Map<String, Object> result = new LinkedHashMap<>();
        if (base != null) {
            result.putAll(base);
        }
        if (extra != null) {
            result.putAll(extra);
        }
        return result;
    }

    private Map<String, Object> parseMap(String json) {
        if (json == null || json.isBlank()) {
            return new LinkedHashMap<>();
        }
        try {
            return objectMapper.readValue(json, new TypeReference<LinkedHashMap<String, Object>>() {});
        } catch (Exception e) {
            return new LinkedHashMap<>();
        }
    }

    private String toJson(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (Exception e) {
            return "{}";
        }
    }

    private String text(Object value, String fallback) {
        String result = value == null ? "" : String.valueOf(value).trim();
        return result.isBlank() ? fallback : result;
    }

    /**
     * 文件夹对话带的设备号（第二百五十四轮）。页面生成，服务端不解释：只收 8–64 位字母、数字、下划线和连字符，
     * 别的（空、太长、带换行）一律当成没带。旧数据没有设备号，页面按「这台电脑知道这个文件夹」来认；
     * 一个坏参数不该让创建/补记文件夹 500，所以这里是归一化而不是抛错。
     */
    static String normalizeDeviceId(Object raw) {
        String id = raw == null ? "" : String.valueOf(raw).trim();
        return id.matches("[A-Za-z0-9_-]{8,64}") ? id : "";
    }

    private String limit(String value, int max) {
        String text = value == null ? "" : value;
        return text.length() <= max ? text : text.substring(0, max);
    }

    private String errorMessage(Exception e) {
        return e == null || e.getMessage() == null ? "处理失败" : e.getMessage();
    }

    private String sha256(String text) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] bytes = digest.digest(String.valueOf(text).getBytes(StandardCharsets.UTF_8));
            StringBuilder builder = new StringBuilder();
            for (byte item : bytes) {
                builder.append(String.format("%02x", item));
            }
            return builder.toString();
        } catch (Exception e) {
            return Integer.toHexString(String.valueOf(text).hashCode());
        }
    }
}
