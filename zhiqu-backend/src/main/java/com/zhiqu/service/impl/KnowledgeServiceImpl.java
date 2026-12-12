package com.zhiqu.service.impl;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.zhiqu.common.BusinessException;
import com.zhiqu.common.VersionConflictException;
import com.zhiqu.common.MarkdownCanonicalizer;
import com.zhiqu.entity.KnowledgeOperationLog;
import com.zhiqu.entity.KnowledgePageLink;
import com.zhiqu.entity.KnowledgePatchSet;
import com.zhiqu.entity.KnowledgeSource;
import com.zhiqu.entity.UserKnowledgePage;
import com.zhiqu.entity.UserKnowledgeRevision;
import com.zhiqu.mapper.KnowledgeOperationLogMapper;
import com.zhiqu.mapper.KnowledgePageLinkMapper;
import com.zhiqu.mapper.KnowledgePatchSetMapper;
import com.zhiqu.mapper.KnowledgeSourceMapper;
import com.zhiqu.mapper.SysUserMapper;
import com.zhiqu.mapper.UserKnowledgePageMapper;
import com.zhiqu.mapper.UserKnowledgeRevisionMapper;
import com.zhiqu.service.KnowledgePageSnapshot;
import com.zhiqu.service.KnowledgeService;
import com.zhiqu.service.knowledge.WikiDrafts;
import com.zhiqu.service.privacy.SensitiveCryptoService;
import com.zhiqu.util.FileParseUtil;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

@Service
public class KnowledgeServiceImpl implements KnowledgeService {
    private static final Pattern WIKI_LINK_PATTERN = Pattern.compile("\\[\\[([^\\]\\n]{1,120})]]");
    private static final long MAX_SOURCE_UPLOAD_BYTES = 20L * 1024L * 1024L;
    /** 同一页接着改，10 分钟内的「更新知识页」合成一条（writeUpdateLog） */
    private static final long UPDATE_LOG_MERGE_MINUTES = 10;
    /**
     * Raw Source 原文最多存多少字。原来粘贴 12000、上传 20000 —— 两个数字，而且截了一个字都不说：
     * 两百页的 PDF 导进来只剩前几页，用户以为整份都在自己的 Wiki 里。现在一个上限，截了就在回包里说出来。
     */
    static final int MAX_SOURCE_CHARS = 20000;

    private final UserKnowledgePageMapper pageMapper;
    private final SysUserMapper userMapper;
    private final UserKnowledgeRevisionMapper revisionMapper;
    private final KnowledgeSourceMapper sourceMapper;
    private final KnowledgePatchSetMapper patchSetMapper;
    private final KnowledgePageLinkMapper linkMapper;
    private final KnowledgeOperationLogMapper operationLogMapper;
    private final SensitiveCryptoService cryptoService;
    private final com.zhiqu.rag.RagIndexJobService ragIndexJobService;

    public KnowledgeServiceImpl(UserKnowledgePageMapper pageMapper,
                                SysUserMapper userMapper,
                                UserKnowledgeRevisionMapper revisionMapper,
                                KnowledgeSourceMapper sourceMapper,
                                KnowledgePatchSetMapper patchSetMapper,
                                KnowledgePageLinkMapper linkMapper,
                                KnowledgeOperationLogMapper operationLogMapper,
                                SensitiveCryptoService cryptoService,
                                com.zhiqu.rag.RagIndexJobService ragIndexJobService) {
        this.pageMapper = pageMapper;
        this.userMapper = userMapper;
        this.revisionMapper = revisionMapper;
        this.sourceMapper = sourceMapper;
        this.patchSetMapper = patchSetMapper;
        this.linkMapper = linkMapper;
        this.operationLogMapper = operationLogMapper;
        this.cryptoService = cryptoService;
        this.ragIndexJobService = ragIndexJobService;
    }

    @Override
    public List<Map<String, Object>> listPages(Long userId) {
        return pageMapper.selectList(new LambdaQueryWrapper<UserKnowledgePage>()
                .eq(UserKnowledgePage::getUserId, userId)
                .orderByAsc(UserKnowledgePage::getSortOrder)
                .orderByDesc(UserKnowledgePage::getUpdatedAt))
                .stream().map(this::pageRow).toList();
    }

    @Override
    public List<Map<String, Object>> tree(Long userId) {
        List<UserKnowledgePage> pages = pageMapper.selectList(treeColumns(new LambdaQueryWrapper<UserKnowledgePage>())
                .eq(UserKnowledgePage::getUserId, userId)
                .orderByAsc(UserKnowledgePage::getSortOrder)
                .orderByDesc(UserKnowledgePage::getUpdatedAt));
        Map<Long, Map<String, Object>> nodes = new LinkedHashMap<>();
        for (UserKnowledgePage page : pages) {
            nodes.put(page.getId(), treeNode(page));
        }
        List<Map<String, Object>> roots = new ArrayList<>();
        for (UserKnowledgePage page : pages) {
            Map<String, Object> node = nodes.get(page.getId());
            Long parentId = page.getParentId();
            if (parentId != null && nodes.containsKey(parentId)) {
                @SuppressWarnings("unchecked")
                List<Map<String, Object>> children = (List<Map<String, Object>>) nodes.get(parentId).get("children");
                children.add(node);
            } else {
                roots.add(node);
            }
        }
        sortTree(roots);
        return roots;
    }

    @Override
    public List<Map<String, Object>> documentTree(Long userId) {
        ensureSystemPages(userId);
        List<UserKnowledgePage> pages = pageMapper.selectList(treeColumns(new LambdaQueryWrapper<UserKnowledgePage>())
                .eq(UserKnowledgePage::getUserId, userId)
                .orderByAsc(UserKnowledgePage::getSortOrder)
                .orderByDesc(UserKnowledgePage::getUpdatedAt));
        Map<Long, Map<String, Object>> nodes = new LinkedHashMap<>();
        for (UserKnowledgePage page : pages) {
            nodes.put(page.getId(), documentNode(page));
        }
        List<Map<String, Object>> roots = new ArrayList<>();
        for (UserKnowledgePage page : pages) {
            Map<String, Object> node = nodes.get(page.getId());
            Long parentId = page.getParentId();
            if (parentId != null && nodes.containsKey(parentId)) {
                @SuppressWarnings("unchecked")
                List<Map<String, Object>> children = (List<Map<String, Object>>) nodes.get(parentId).get("children");
                children.add(node);
            } else {
                roots.add(node);
            }
        }
        sortTree(roots);
        return roots;
    }

    @Override
    @Transactional
    public Map<String, Object> workspace(Long userId) {
        ensureSystemPages(userId);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("tree", documentTree(userId));
        result.put("links", listLinks(userId));
        result.put("sources", listSources(userId, 20));
        result.put("recentLogs", listOperationLogs(userId, 30));
        result.put("pendingPatchSets", listPatchSets(userId, "PENDING"));
        result.put("graph", graph(userId));
        return result;
    }

    @Override
    public Map<String, Object> detail(Long userId, Long id) {
        return pageRow(ownedPage(userId, id));
    }

    @Override
    @Transactional
    public Map<String, Object> savePage(Long userId, Long id, Map<String, Object> body) {
        if (body == null) body = Map.of();
        if (id == null || body.containsKey("parentId")) {
            lockKnowledgeTree(userId);
        }
        UserKnowledgePage page = null;
        if (id != null) {
            page = ownedPage(userId, id);
            assertExpectedVersion(page, requiredVersion(body));
        }
        if (page == null) {
            page = new UserKnowledgePage();
            page.setUserId(userId);
        }
        String title = required(body.get("title"), "标题不能为空");
        // 只查空不 trim：required() 会去掉首尾空白（结尾的换行、开头的缩进都是正文）
        Object rawContent = body.get("content");
        if (rawContent == null || rawContent.toString().isBlank()) throw new BusinessException("内容不能为空");
        String content = userMarkdown(rawContent.toString());
        // 系统页按标题维护（ensureSystemPage 以标题查找），改名会导致重复建页，后端强制拦截
        boolean systemPage = page.getId() != null && isSystemKnowledgePage(page);
        if (systemPage && !title.trim().equals(page.getTitle())) {
            throw new BusinessException("系统页（index / log / Wiki 维护规则）不允许改名");
        }
        // 普通页占用系统保留标题会和 ensureSystemPage 的按标题查找相撞
        if (!systemPage && isSystemPageTitle(title)) {
            throw new BusinessException("「index / log / Wiki 维护规则」是系统保留标题，请换一个");
        }
        page.setTitle(limit(title, 120));
        if (systemPage) {
            // 系统页锁定结构属性：忽略请求里的 parentId/pageType/pinned，
            // 否则可先把 pageType 改成 NOTE 再绕过删除/改名保护
            page.setSortOrder(defaultInt(body.get("sortOrder"), page.getSortOrder() == null ? 0 : page.getSortOrder()));
        } else {
            // 字段缺省则保留旧值，避免更新正文时把子页挪到根节点或重置类型
            Long parentId = body.containsKey("parentId") ? parseLong(body.get("parentId")) : page.getParentId();
            validateParentAssignment(userId, page.getId(), parentId);
            page.setParentId(parentId);
            String keepType = page.getPageType() != null ? page.getPageType() : "NOTE";
            page.setPageType(limit(value(body.get("pageType"), keepType).toUpperCase(), 40));
            page.setSortOrder(defaultInt(body.get("sortOrder"), page.getSortOrder() == null ? 0 : page.getSortOrder()));
            int keepPinned = page.getPinned() != null ? page.getPinned() : 0;
            page.setPinned(body.containsKey("pinned") ? (booleanValue(body.get("pinned")) ? 1 : 0) : keepPinned);
        }
        page.setEncryptedContent(cryptoService.encrypt(content));
        page.setContentSummary(limit(content.replaceAll("\\s+", " ").trim(), 500));
        page.setEncryptionVersion("v1");
        if (page.getId() == null) {
            pageMapper.insert(page);
            writeLog(userId, "page.create", page.getId(), null, null, "创建知识页：" + page.getTitle(), page.getContentSummary());
        } else {
            updatePageOrThrow(page);
            writeUpdateLog(userId, page);
        }
        syncPageLinks(userId, page.getId(), content);
        enqueueRagUnitSync(userId, page);
        return pageRow(pageMapper.selectById(page.getId()));
    }

    /**
     * 知识页内容变化后同步 RAG 投影 —— <b>只写一行 job，不碰投影表、不解密</b>。
     *
     * <p>为什么不在这里直接调 {@code RagUnitRegistry}：它用的 {@code TransactionTemplate} 是
     * 默认 {@code REQUIRED}，会<b>加入</b>本方法所在的事务（这些写路径全是 {@code @Transactional}，
     * 其中几条还持着 {@code lockKnowledgeTree(userId)}）。于是一次投影写失败会把用户的知识页保存
     * 整个回滚 —— RAG 的记账故障变成核心功能故障，而且用户看到的是一个与知识页无关的报错。
     * 更尖锐的是它与投影层的设计直接冲突：那边刻意让「非解密异常逃出 reconcileAll」，
     * 对对账作业是对的（转 RETRY/DEAD 并告警），对同步钩子却是有害的。
     *
     * <p>但入队<b>必须</b>留在事务里：这是事务性 outbox，job 行与业务变更原子提交。
     * 挪到事务外就换成了另一种故障——「页保存了但永远没被索引」。
     *
     * <p>页变成不入索引的类型（系统页 / GUIDE）或占用了系统保留标题时，发的是退役作业，
     * 否则那份向量会一直留在库里被检索到。
     */
    private void enqueueRagUnitSync(Long userId, UserKnowledgePage page) {
        if (page == null || page.getId() == null) return;
        if (com.zhiqu.rag.RagNamespace.isExcludedWikiPage(page.getPageType(), page.getTitle())) {
            ragIndexJobService.enqueueWikiPageRemoved(userId, page.getId());
        } else {
            ragIndexJobService.enqueueWikiPageChanged(userId, page.getId());
        }
    }

    @Override
    @Transactional
    public Map<String, Object> movePage(Long userId, Long id, Map<String, Object> body) {
        lockKnowledgeTree(userId);
        UserKnowledgePage page = ownedPage(userId, id);
        assertExpectedVersion(page, requiredVersion(body));
        if (isSystemKnowledgePage(page)) {
            throw new BusinessException("系统页（index / log / Wiki 维护规则）不允许移动");
        }
        Long parentId = parseLong(body == null ? null : body.get("parentId"));
        validateParentAssignment(userId, page.getId(), parentId);

        int targetIndex = Math.max(0, defaultInt(body == null ? null : body.get("sortOrder"), 0));
        // 用显式 UPDATE 写 parent_id：移到根时 parentId 是 null，updateById 会整列跳过，
        // 页面看起来「移动成功」其实没动，兄弟排序还按旧位置写了一轮（第三百零一轮 F36）。
        int moved = pageMapper.reparentByVersion(userId, page.getId(), parentId, targetIndex * 10, page.getVersion());
        if (moved != 1) throw knowledgePageConflict();
        page.setParentId(parentId);
        page.setVersion(page.getVersion() + 1);

        List<UserKnowledgePage> siblings = siblingPages(userId, parentId);
        siblings.removeIf(item -> item.getId().equals(page.getId()));
        siblings.add(Math.min(targetIndex, siblings.size()), page);
        for (int i = 0; i < siblings.size(); i++) {
            UserKnowledgePage item = siblings.get(i);
            item.setSortOrder(i * 10);
            updatePageOrThrow(item);
        }
        return pageRow(pageMapper.selectById(page.getId()));
    }

    @Override
    @Transactional
    public void deletePage(Long userId, Long id, Integer version) {
        lockKnowledgeTree(userId);
        UserKnowledgePage page = ownedPageForUpdate(userId, id);
        assertExpectedVersion(page, version);
        if (isSystemKnowledgePage(page)) {
            throw new BusinessException("系统页（index / log / Wiki 维护规则）不允许删除");
        }
        int movedChildren = deletePageAndReparentChildren(userId, page);
        writeLog(userId, "page.delete", page.getId(), null, null, "删除知识页：" + page.getTitle(), null);
        if (movedChildren > 0) {
            writeLog(userId, "page.children.reparent", page.getId(), null, null,
                    "迁移被删除页面的子页", "已将 " + movedChildren + " 个直接子页迁移到上级目录");
        }
    }

    @Override
    public List<Map<String, Object>> listRevisions(Long userId) {
        return listRevisions(userId, "PENDING");
    }

    @Override
    public List<Map<String, Object>> listRevisions(Long userId, String status) {
        LambdaQueryWrapper<UserKnowledgeRevision> query = new LambdaQueryWrapper<UserKnowledgeRevision>()
                .eq(UserKnowledgeRevision::getUserId, userId)
                .orderByDesc(UserKnowledgeRevision::getCreatedAt);
        if (status != null && !status.isBlank()) {
            query.eq(UserKnowledgeRevision::getStatus, status.trim().toUpperCase());
        } else {
            query.eq(UserKnowledgeRevision::getStatus, "PENDING");
        }
        return revisionMapper.selectList(query).stream().map(this::revisionRow).toList();
    }

    @Override
    @Transactional
    public Map<String, Object> approveRevision(Long userId, Long id) {
        UserKnowledgeRevision revision = lockRevisionForUpdate(userId, id);
        assertStandaloneRevision(revision);
        if (!"PENDING".equals(revision.getStatus())) {
            return resolvedRevisionResult(revision);
        }
        applyRevisionInternal(userId, revision, Map.of(), false);
        return revisionRow(revisionMapper.selectById(revision.getId()));
    }

    @Override
    @Transactional
    public Map<String, Object> applyRevision(Long userId, Long id, Map<String, Object> body) {
        if (body == null) {
            body = Map.of();
        }
        UserKnowledgeRevision revision = lockRevisionForUpdate(userId, id);
        assertStandaloneRevision(revision);
        if (!"PENDING".equals(revision.getStatus())) {
            return resolvedRevisionResult(revision);
        }
        return applyRevisionInternal(userId, revision, body, true);
    }

    @Override
    @Transactional
    public void rejectRevision(Long userId, Long id) {
        UserKnowledgeRevision revision = lockRevisionForUpdate(userId, id);
        assertStandaloneRevision(revision);
        if (!"PENDING".equals(revision.getStatus())) {
            if ("REJECTED".equals(revision.getStatus())) {
                return;
            }
            throw new BusinessException("该建议已处理");
        }
        revision.setStatus("REJECTED");
        revisionMapper.updateById(revision);
    }

    @Override
    public List<Map<String, Object>> listPatchSets(Long userId, String status) {
        LambdaQueryWrapper<KnowledgePatchSet> query = new LambdaQueryWrapper<KnowledgePatchSet>()
                .eq(KnowledgePatchSet::getUserId, userId)
                .orderByDesc(KnowledgePatchSet::getCreatedAt);
        if (status != null && !status.isBlank()) {
            query.eq(KnowledgePatchSet::getStatus, status.trim().toUpperCase());
        }
        return patchSetMapper.selectList(query).stream().map(this::patchSetRow).toList();
    }

    @Override
    @Transactional
    public Map<String, Object> createPatchSet(Long userId, Map<String, Object> body) {
        return createPatchSetInternal(userId, body, Map.of(), false);
    }

    @Override
    @Transactional
    public Map<String, Object> createPatchSet(Long userId, Map<String, Object> body,
                                               Map<Long, KnowledgePageSnapshot> trustedSnapshotsByPageId) {
        return createPatchSetInternal(userId, body, trustedSnapshotsByPageId, true);
    }

    private Map<String, Object> createPatchSetInternal(Long userId, Map<String, Object> body,
                                                        Map<Long, KnowledgePageSnapshot> trustedSnapshotsByPageId,
                                                        boolean trustedInternalRequest) {
        if (body == null) body = Map.of();
        if (trustedSnapshotsByPageId == null) trustedSnapshotsByPageId = Map.of();
        KnowledgePatchSet patchSet = new KnowledgePatchSet();
        patchSet.setUserId(userId);
        patchSet.setTitle(limit(value(body.get("title"), "Wiki 变更建议"), 180));
        patchSet.setSummary(limit(value(body.get("summary"), value(body.get("description"), "")), 1200));
        patchSet.setTriggerType(limit(value(body.get("triggerType"), "MANUAL").toUpperCase(), 40));
        patchSet.setStatus("PENDING");
        patchSetMapper.insert(patchSet);

        // 每一项都要是对象：原来直接强转，数组里放一个字符串就 ClassCastException 500（第三百零一轮 F39）。
        List<Map<String, Object>> items = new ArrayList<>();
        if (body.get("items") instanceof List<?> list) {
            for (Object item : list) {
                if (!(item instanceof Map<?, ?> map)) {
                    throw new BusinessException("items 里每一项都要是一个对象");
                }
                @SuppressWarnings("unchecked")
                Map<String, Object> typed = (Map<String, Object>) map;
                items.add(typed);
            }
        }
        if (items.isEmpty()) {
            String pageTitle = limit(value(body.get("pageTitle"), patchSet.getTitle()), 120);
            revisionMapper.insert(WikiDrafts.pending(userId, patchSet.getId(), pageTitle,
                    WikiDrafts.require(markdownValue(body.get("content"), patchSet.getSummary()), null, Integer.MAX_VALUE, pageTitle), cryptoService));
        } else {
            for (Map<String, Object> item : items) {
                Long targetPageId = parseLong(item.get("pageId"));
                String baseContent = null;   // 改已有的页：原页正文，清洗时留着原页里本来就有的行
                String baseHash = null;
                Integer baseVersion = null;
                if (targetPageId != null) {
                    if (trustedInternalRequest) {
                        KnowledgePageSnapshot snapshot = trustedSnapshotsByPageId.get(targetPageId);
                        if (snapshot == null || !targetPageId.equals(snapshot.pageId())) {
                            throw new BusinessException("目标知识页缺少可信读取快照，请重新读取后再生成草稿");
                        }
                        baseHash = snapshot.stateHash();
                        baseVersion = snapshot.version();
                        baseContent = snapshot.content();
                    } else {
                        UserKnowledgePage targetPage = ownedPage(userId, targetPageId);
                        assertExpectedVersion(targetPage, requiredBasePageVersion(item));
                        baseHash = pageStateHash(targetPage);
                        baseVersion = targetPage.getVersion();
                        baseContent = cryptoService.decrypt(targetPage.getEncryptedContent());
                    }
                }
                String itemTitle = limit(value(item.get("title"), patchSet.getTitle()), 120);
                String actionType = limit(value(item.get("actionType"), "UPSERT").toUpperCase(), 20);
                UserKnowledgeRevision revision = "DELETE".equals(actionType)
                        ? WikiDrafts.deletion(userId, patchSet.getId(), itemTitle, markdownValue(item.get("content"), ""), cryptoService)
                        : WikiDrafts.pending(userId, patchSet.getId(), itemTitle,
                                WikiDrafts.require(markdownValue(item.get("content"), ""), baseContent, Integer.MAX_VALUE, itemTitle), cryptoService);
                if (!"DELETE".equals(actionType)) revision.setActionType(actionType);   // 认得的只有 UPSERT / DELETE，别的原样记下（和原来一样）
                revision.setPageId(targetPageId);
                revision.setBaseContentHash(baseHash);
                revision.setBasePageVersion(baseVersion);
                revisionMapper.insert(revision);
            }
        }
        writeLog(userId, "patch.create", null, patchSet.getId(), null, "生成 Wiki 变更包：" + patchSet.getTitle(), patchSet.getSummary());
        return patchSetRow(patchSetMapper.selectById(patchSet.getId()));
    }

    @Override
    public KnowledgePageSnapshot findPageSnapshotByTitle(Long userId, String title) {
        UserKnowledgePage page = findPageByTitle(userId, title);
        if (page == null) return null;
        // 给模型看的是原文（第七十四轮：原来是清洗过的，模型照着整页改写，用户留着的「已经…知识库」行、开头的代码块就没了）；
        // 冲突检测的页状态哈希照旧按 clean(原文) 算，和合入时 pageStateHash(page) 同一个口径
        String content = userMarkdown(cryptoService.decrypt(page.getEncryptedContent()));
        return new KnowledgePageSnapshot(page.getId(), page.getTitle(), page.getPageType(), content,
                page.getVersion(), pageStateHash(page.getTitle(), MarkdownCanonicalizer.clean(content)));
    }

    @Override
    public Map<String, Object> listSources(Long userId, String query, String type, int page, int size) {
        int safePage = Math.max(1, page);
        int safeSize = Math.max(1, Math.min(size, 100));
        String normalizedQuery = value(query, "").toLowerCase();
        String normalizedType = value(type, "").toUpperCase();
        List<Map<String, Object>> rows = sourceMapper.selectList(new LambdaQueryWrapper<KnowledgeSource>()
                        .eq(KnowledgeSource::getUserId, userId)
                        .orderByDesc(KnowledgeSource::getCreatedAt))
                .stream()
                .filter(source -> !hasText(normalizedType) || normalizedType.equals(value(source.getSourceType(), "").toUpperCase()))
                .filter(source -> {
                    if (!hasText(normalizedQuery)) return true;
                    String haystack = (value(source.getTitle(), "") + " "
                            + value(source.getContentSummary(), "") + " "
                            + value(source.getSourceRef(), "")).toLowerCase();
                    return haystack.contains(normalizedQuery);
                })
                .map(this::sourceRow)
                .toList();
        // 用 long 算偏移：page 传 Integer.MAX_VALUE 时 (safePage-1)*safeSize 先溢出成负数，
        // subList 负下标直接 500（第三百零一轮 F38）。
        long offset = ((long) safePage - 1) * safeSize;
        int from = (int) Math.min(rows.size(), Math.max(0L, offset));
        int to = (int) Math.min(rows.size(), (long) from + safeSize);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("records", rows.subList(from, to));
        result.put("total", rows.size());
        result.put("page", safePage);
        result.put("size", safeSize);
        return result;
    }

    @Override
    public Map<String, Object> sourceDetail(Long userId, Long id) {
        KnowledgeSource source = ownedSource(userId, id);
        Map<String, Object> result = sourceRow(source);
        result.put("content", cryptoService.decrypt(source.getEncryptedContent()));
        return result;
    }

    @Override
    @Transactional
    public Map<String, Object> createSource(Long userId, Map<String, Object> body) {
        if (body == null) body = Map.of();
        String title = required(body.get("title"), "来源标题不能为空");
        String content = required(body.get("content"), "来源内容不能为空");
        KnowledgeSource source = new KnowledgeSource();
        source.setUserId(userId);
        source.setSourceType(limit(value(body.get("sourceType"), "NOTE").toUpperCase(), 40));
        source.setTitle(limit(title, 180));
        source.setSourceRef(limit(value(body.get("sourceRef"), "manual"), 500));
        source.setEncryptedContent(cryptoService.encrypt(limit(content, MAX_SOURCE_CHARS)));
        source.setEncryptionVersion("v1");
        source.setContentSummary(limit(MarkdownCanonicalizer.clean(content).replaceAll("\\s+", " "), 780));
        source.setImmutableHash(cryptoService.sha256Hex(source.getSourceType() + "\n" + source.getTitle() + "\n" + source.getSourceRef() + "\n" + content));
        sourceMapper.insert(source);
        writeLog(userId, "source.ingest", null, null, source.getId(), "新增 Raw Source：" + source.getTitle(),
                truncationNote(content) + source.getContentSummary());
        return withTruncation(sourceRow(sourceMapper.selectById(source.getId())), content);
    }

    @Override
    @Transactional
    public Map<String, Object> createSourceFromUpload(Long userId, MultipartFile file, String title) {
        if (file == null || file.isEmpty()) {
            throw new BusinessException("请选择要导入的文件");
        }
        if (file.getSize() > MAX_SOURCE_UPLOAD_BYTES) {
            throw new BusinessException("文件不能超过 20MB");
        }
        String fileName = sanitizeFileName(value(file.getOriginalFilename(), "未命名文件"));
        String contentType = value(file.getContentType(), "application/octet-stream");
        String content = extractSourceUploadContent(file, fileName, contentType);
        if (!hasText(content)) {
            throw new BusinessException("没有从文件中读取到可导入的内容");
        }
        String displayTitle = hasText(title) ? sanitizeFileName(title) : stripExtension(fileName);

        KnowledgeSource source = new KnowledgeSource();
        source.setUserId(userId);
        source.setSourceType(sourceTypeFromUpload(contentType, fileName));
        source.setTitle(limit(displayTitle, 180));
        source.setSourceRef(limit("file:" + fileName + " | " + contentType + " | " + file.getSize() + " bytes", 500));
        source.setEncryptedContent(cryptoService.encrypt(limit(content, MAX_SOURCE_CHARS)));
        source.setEncryptionVersion("v1");
        source.setContentSummary(limit(MarkdownCanonicalizer.clean(content).replaceAll("\\s+", " "), 780));
        source.setImmutableHash(cryptoService.sha256Hex("UPLOAD\n" + source.getSourceType() + "\n" + fileName + "\n" + file.getSize() + "\n" + content));
        sourceMapper.insert(source);
        writeLog(userId, "source.upload", null, null, source.getId(), "上传 Raw Source：" + source.getTitle(),
                truncationNote(content) + "文件已作为 Raw Source 导入，内容摘要已生成，原文加密保存。");
        return withTruncation(sourceRow(sourceMapper.selectById(source.getId())), content);
    }

    @Override
    @Transactional
    public Map<String, Object> createPatchSetFromSource(Long userId, Long sourceId) {
        KnowledgeSource source = ownedSource(userId, sourceId);
        KnowledgePatchSet patchSet = new KnowledgePatchSet();
        patchSet.setUserId(userId);
        patchSet.setTitle(limit("整理来源：" + source.getTitle(), 180));
        patchSet.setSummary(limit(value(source.getContentSummary(), "基于 Raw Source 生成待确认 Wiki 页面"), 1200));
        patchSet.setTriggerType("INGEST");
        patchSet.setStatus("PENDING");
        patchSet.setSourceConversationId(source.getConversationId());
        patchSet.setSourceMessageId(source.getMessageId());
        patchSetMapper.insert(patchSet);

        String sourceTitle = limit(source.getTitle(), 120);
        UserKnowledgeRevision revision = WikiDrafts.pending(userId, patchSet.getId(), sourceTitle,
                WikiDrafts.require(cryptoService.decrypt(source.getEncryptedContent()), null, Integer.MAX_VALUE, sourceTitle), cryptoService);
        revision.setSourceConversationId(source.getConversationId());
        revision.setSourceMessageId(source.getMessageId());
        revisionMapper.insert(revision);

        writeLog(userId, "patch.from_source", null, patchSet.getId(), source.getId(), "从 Raw Source 生成 Patch Set：" + patchSet.getTitle(), patchSet.getSummary());
        return patchSetRow(patchSetMapper.selectById(patchSet.getId()));
    }

    @Override
    @Transactional
    public Map<String, Object> applyPatchSet(Long userId, Long id) {
        KnowledgePatchSet patchSet = lockedPatchSet(userId, id);
        List<UserKnowledgeRevision> revisions = revisionMapper.selectByPatchSetForUpdate(userId, id);
        if (revisions.isEmpty()) {
            throw new BusinessException("变更包没有可处理的内容");
        }
        if (!"PENDING".equals(patchSet.getStatus())) {
            if ("APPROVED".equals(patchSet.getStatus())) {
                assertAllRevisionStatuses(revisions, "APPROVED", "变更包状态与子建议不一致，无法按已合入处理");
                return patchSetRow(patchSet);
            }
            if ("PARTIAL".equals(patchSet.getStatus())) {
                throw new BusinessException("该变更包的历史建议曾被部分合入、部分驳回，不能再次整包合入");
            }
            if ("REJECTED".equals(patchSet.getStatus())) {
                throw new BusinessException("该变更包已驳回，不能合入");
            }
            throw new BusinessException("该变更包已处理，不能合入");
        }
        if (hasRevisionStatus(revisions, "REJECTED")) {
            throw new BusinessException("该变更包包含已驳回的建议，不能整包合入");
        }
        assertOnlyRevisionStatuses(revisions, Set.of("PENDING", "APPROVED"));
        List<UserKnowledgeRevision> pending = revisions.stream()
                .filter(revision -> "PENDING".equals(revision.getStatus()))
                .toList();
        if (pending.stream().anyMatch(revision -> "DELETE".equalsIgnoreCase(revision.getActionType()))) {
            lockKnowledgeTree(userId);
        }
        lockRevisionTargetPages(userId, pending);
        List<UserKnowledgeRevision> executionOrder = new ArrayList<>(pending);
        executionOrder.sort(Comparator
                .comparing((UserKnowledgeRevision revision) -> "DELETE".equalsIgnoreCase(revision.getActionType()))
                .thenComparing(UserKnowledgeRevision::getId));
        for (UserKnowledgeRevision revision : executionOrder) {
            applyRevisionInternal(userId, revision, Map.of(), true);
        }
        patchSet.setStatus("APPROVED");
        patchSet.setAppliedAt(LocalDateTime.now());
        patchSetMapper.updateById(patchSet);
        writeLog(userId, "patch.apply", null, patchSet.getId(), null, "合入 Wiki 变更包：" + patchSet.getTitle(), patchSet.getSummary());
        return patchSetRow(patchSetMapper.selectById(id));
    }

    @Override
    @Transactional
    public void rejectPatchSet(Long userId, Long id) {
        KnowledgePatchSet patchSet = lockedPatchSet(userId, id);
        List<UserKnowledgeRevision> revisions = revisionMapper.selectByPatchSetForUpdate(userId, id);
        if (revisions.isEmpty()) {
            throw new BusinessException("变更包没有可处理的内容");
        }
        if (!"PENDING".equals(patchSet.getStatus())) {
            if ("REJECTED".equals(patchSet.getStatus())) {
                assertAllRevisionStatuses(revisions, "REJECTED", "变更包状态与子建议不一致，无法按已驳回处理");
                return;
            }
            if ("PARTIAL".equals(patchSet.getStatus())) {
                throw new BusinessException("该变更包的历史建议曾被部分合入、部分驳回，不能再次整包驳回");
            }
            throw new BusinessException("该变更包已处理");
        }
        if (hasRevisionStatus(revisions, "APPROVED")) {
            throw new BusinessException("该变更包已有建议完成合入，不能整包驳回");
        }
        assertOnlyRevisionStatuses(revisions, Set.of("PENDING", "REJECTED"));
        for (UserKnowledgeRevision revision : revisions) {
            if ("PENDING".equals(revision.getStatus())) {
                revision.setStatus("REJECTED");
                revisionMapper.updateById(revision);
            }
        }
        patchSet.setStatus("REJECTED");
        patchSetMapper.updateById(patchSet);
        writeLog(userId, "patch.reject", null, patchSet.getId(), null, "忽略 Wiki 变更包：" + patchSet.getTitle(), patchSet.getSummary());
    }

    @Override
    public Map<String, Object> graph(Long userId) {
        List<UserKnowledgePage> pages = pageMapper.selectList(new LambdaQueryWrapper<UserKnowledgePage>()
                .eq(UserKnowledgePage::getUserId, userId)
                .orderByAsc(UserKnowledgePage::getSortOrder)
                .orderByDesc(UserKnowledgePage::getUpdatedAt));
        List<KnowledgePageLink> links = linkMapper.selectList(new LambdaQueryWrapper<KnowledgePageLink>()
                .eq(KnowledgePageLink::getUserId, userId));
        Map<String, Object> lint = buildLintReport(userId, pages, links);
        // 先写的页链向后建的页：写入时目标还不存在，targetPageId 是 null。健康检查按标题认得出来（buildLintReport），
        // 图谱原来不认 —— 连线画成悬空的红虚线、入度也少算，同一个弹窗里却写着「1 个悬空链接」（第六十九轮）。这里按同一套规范化认回来。
        Map<String, Long> idsByTitle = new HashMap<>();
        for (UserKnowledgePage page : pages) idsByTitle.putIfAbsent(normalizeTitle(page.getTitle()), page.getId());
        Map<Long, Long> targets = new HashMap<>();
        for (KnowledgePageLink link : links) {
            Long target = link.getTargetPageId() != null ? link.getTargetPageId() : idsByTitle.get(normalizeTitle(link.getTargetTitle()));
            if (target != null) targets.put(link.getId(), target);
        }
        // degree 语义 = 入度（被引用次数）；出链数单独给 outDegree，避免“引用了很多页的索引页”被误判为核心节点
        Map<Long, Integer> inDegree = new LinkedHashMap<>();
        Map<Long, Integer> outDegree = new LinkedHashMap<>();
        for (KnowledgePageLink link : links) {
            outDegree.put(link.getSourcePageId(), outDegree.getOrDefault(link.getSourcePageId(), 0) + 1);
            Long target = targets.get(link.getId());
            if (target != null) inDegree.put(target, inDegree.getOrDefault(target, 0) + 1);
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("nodes", pages.stream().map(page -> {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("id", page.getId());
            row.put("title", page.getTitle());
            row.put("type", page.getPageType());
            row.put("pinned", page.getPinned() != null && page.getPinned() == 1);
            row.put("degree", inDegree.getOrDefault(page.getId(), 0));
            row.put("outDegree", outDegree.getOrDefault(page.getId(), 0));
            return row;
        }).toList());
        result.put("links", links.stream().map(link -> {
            Map<String, Object> row = linkRow(link);
            row.put("targetPageId", targets.get(link.getId()));
            return row;
        }).toList());
        result.put("hubs", pages.stream()
                .filter(page -> inDegree.getOrDefault(page.getId(), 0) > 1)
                .sorted((a, b) -> Integer.compare(inDegree.getOrDefault(b.getId(), 0), inDegree.getOrDefault(a.getId(), 0)))
                .limit(8)
                .map(page -> {
                    Map<String, Object> row = treeNode(page);
                    row.put("degree", inDegree.getOrDefault(page.getId(), 0));
                    return row;
                }).toList());
        result.put("orphanPages", lint.get("orphanPages"));
        result.put("missingTargets", lint.get("missingTargets"));
        return result;
    }

    @Override
    public Map<String, Object> lint(Long userId) {
        ensureSystemPages(userId);
        List<UserKnowledgePage> pages = pageMapper.selectList(new LambdaQueryWrapper<UserKnowledgePage>()
                .eq(UserKnowledgePage::getUserId, userId));
        List<KnowledgePageLink> links = linkMapper.selectList(new LambdaQueryWrapper<KnowledgePageLink>()
                .eq(KnowledgePageLink::getUserId, userId));
        Map<String, Object> result = buildLintReport(userId, pages, links);
        writeLog(userId, "wiki.lint", null, null, null, "执行 Wiki 健康检查",
                "孤立页 " + ((List<?>) result.get("orphanPages")).size()
                        + " 个，缺失链接 " + ((List<?>) result.get("missingTargets")).size()
                        + " 个，重复标题 " + ((List<?>) result.get("duplicateTitles")).size()
                        + " 组");
        return result;
    }

    @Override
    public Map<String, Object> lintReport(Long userId) {
        ensureSystemPages(userId);
        List<UserKnowledgePage> pages = pageMapper.selectList(new LambdaQueryWrapper<UserKnowledgePage>()
                .eq(UserKnowledgePage::getUserId, userId));
        List<KnowledgePageLink> links = linkMapper.selectList(new LambdaQueryWrapper<KnowledgePageLink>()
                .eq(KnowledgePageLink::getUserId, userId));
        return buildLintReport(userId, pages, links);
    }

    private Map<String, Object> buildLintReport(Long userId, List<UserKnowledgePage> pages, List<KnowledgePageLink> links) {
        Set<Long> linkedIds = new HashSet<>();
        Set<String> existingTitles = new HashSet<>();
        Map<String, List<UserKnowledgePage>> titleGroups = new LinkedHashMap<>();
        for (UserKnowledgePage page : pages) {
            String normalized = normalizeTitle(page.getTitle());
            existingTitles.add(normalized);
            titleGroups.computeIfAbsent(normalized, key -> new ArrayList<>()).add(page);
        }
        List<Map<String, Object>> missingTargets = new ArrayList<>();
        for (KnowledgePageLink link : links) {
            linkedIds.add(link.getSourcePageId());
            if (link.getTargetPageId() != null) linkedIds.add(link.getTargetPageId());
            if (link.getTargetPageId() == null && !existingTitles.contains(normalizeTitle(link.getTargetTitle()))) {
                missingTargets.add(linkRow(link));
            }
        }
        List<Map<String, Object>> orphanPages = pages.stream()
                .filter(page -> !isSystemKnowledgePage(page))
                .filter(page -> !linkedIds.contains(page.getId()))
                .map(this::treeNode)
                .toList();
        List<Map<String, Object>> duplicateTitles = titleGroups.values().stream()
                .filter(group -> group.size() > 1)
                .map(group -> {
                    Map<String, Object> row = new LinkedHashMap<>();
                    row.put("title", group.get(0).getTitle());
                    row.put("pages", group.stream().map(this::treeNode).toList());
                    return row;
                })
                .toList();
        LocalDateTime staleCutoff = LocalDateTime.now().minusDays(90);
        List<Map<String, Object>> stalePlans = pages.stream()
                .filter(page -> "PROJECT".equals(page.getPageType()) || "SCHEDULE".equals(page.getPageType()))
                .filter(page -> page.getUpdatedAt() != null && page.getUpdatedAt().isBefore(staleCutoff))
                .map(this::treeNode)
                .toList();
        List<Map<String, Object>> unsourcedPages = pages.stream()
                .filter(page -> !isSystemKnowledgePage(page))
                .filter(page -> page.getSourceConversationId() == null && page.getSourceMessageId() == null)
                .map(this::treeNode)
                .toList();
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("orphanPages", orphanPages);
        result.put("missingTargets", missingTargets);
        result.put("duplicateTitles", duplicateTitles);
        result.put("stalePlans", stalePlans);
        result.put("unsourcedPages", unsourcedPages);
        result.put("pageCount", pages.size());
        result.put("linkCount", links.size());
        result.put("sourceCount", sourceMapper.selectCount(new LambdaQueryWrapper<KnowledgeSource>()
                .eq(KnowledgeSource::getUserId, userId)));
        return result;
    }

    @Override
    public byte[] exportMarkdownZip(Long userId) {
        ensureSystemPages(userId);
        List<UserKnowledgePage> pages = pageMapper.selectList(new LambdaQueryWrapper<UserKnowledgePage>()
                .eq(UserKnowledgePage::getUserId, userId)
                .orderByAsc(UserKnowledgePage::getSortOrder)
                .orderByDesc(UserKnowledgePage::getUpdatedAt));
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            try (ZipOutputStream zip = new ZipOutputStream(out, StandardCharsets.UTF_8)) {
                // 标题允许重复，且清洗/截断后也可能碰撞；zip 重名条目会直接抛异常导致整包失败。
                // 追加 ID 后仍可能撞上恰好叫「标题-ID」的页面，循环加序号直到唯一
                // 大小写不敏感去重：Plan.md 与 plan.md 在 zip 里是两条，但解到 Windows/Obsidian 目录会互相覆盖
                java.util.Set<String> usedNames = new java.util.HashSet<>();
                for (UserKnowledgePage page : pages) {
                    String base = safeMarkdownFileName(page.getTitle());
                    String fileName = base + ".md";
                    int seq = 2;
                    while (!usedNames.add(fileName.toLowerCase(java.util.Locale.ROOT))) {
                        fileName = base + "-" + page.getId() + (seq > 2 ? "-" + seq : "") + ".md";
                        seq++;
                    }
                    zip.putNextEntry(new ZipEntry("wiki/" + fileName));
                    String content = markdownExportContent(page);
                    zip.write(content.getBytes(StandardCharsets.UTF_8));
                    zip.closeEntry();
                }
            }
            writeLog(userId, "wiki.export", null, null, null, "导出 Obsidian Markdown", "导出 " + pages.size() + " 个页面");
            return out.toByteArray();
        } catch (Exception e) {
            throw new BusinessException("导出失败：" + e.getMessage());
        }
    }

    private Map<String, Object> applyRevisionInternal(Long userId, UserKnowledgeRevision revision,
                                                      Map<String, Object> body, boolean allowStructure) {
        if (!"PENDING".equals(revision.getStatus())) {
            throw new BusinessException("该建议已处理");
        }
        if (body == null) body = Map.of();
        if ("DELETE".equalsIgnoreCase(revision.getActionType())) {
            deleteRevisionTarget(userId, revision);
            revision.setStatus("APPROVED");
            revision.setAppliedAt(LocalDateTime.now());
            revisionMapper.updateById(revision);
            return revisionRow(revision);
        }

        UserKnowledgePage page = upsertRevisionPage(userId, revision, body, allowStructure);
        revision.setStatus("APPROVED");
        revision.setAppliedAt(LocalDateTime.now());
        revisionMapper.updateById(revision);
        writeLog(userId, "revision.apply", page.getId(), revision.getPatchSetId(), null,
                "合入知识草稿：" + page.getTitle(), page.getContentSummary());
        return pageRow(pageMapper.selectById(page.getId()));
    }

    private Map<String, Object> resolvedRevisionResult(UserKnowledgeRevision revision) {
        if ("REJECTED".equals(revision.getStatus())) {
            throw new BusinessException("该建议已驳回，不能合入");
        }
        if (!"APPROVED".equals(revision.getStatus())) {
            throw new BusinessException("该建议已处理，不能合入");
        }
        if (revision.getPageId() != null) {
            UserKnowledgePage page = pageMapper.selectById(revision.getPageId());
            if (page != null) {
                return pageRow(page);
            }
        }
        return revisionRow(revision);
    }

    private void assertStandaloneRevision(UserKnowledgeRevision revision) {
        if (revision.getPatchSetId() != null) {
            throw new BusinessException("该建议属于 Wiki 变更包，请通过变更包统一合入或驳回");
        }
    }

    private boolean hasRevisionStatus(List<UserKnowledgeRevision> revisions, String status) {
        return revisions.stream().anyMatch(revision -> status.equals(revision.getStatus()));
    }

    private void assertAllRevisionStatuses(List<UserKnowledgeRevision> revisions, String status, String message) {
        if (revisions.stream().anyMatch(revision -> !status.equals(revision.getStatus()))) {
            throw new BusinessException(message);
        }
    }

    private void assertOnlyRevisionStatuses(List<UserKnowledgeRevision> revisions, Set<String> allowed) {
        if (revisions.stream().anyMatch(revision -> !allowed.contains(revision.getStatus()))) {
            throw new BusinessException("变更包包含未知的子建议状态，无法继续处理");
        }
    }

    private void lockRevisionTargetPages(Long userId, List<UserKnowledgeRevision> revisions) {
        List<Long> pageIds = revisions.stream()
                .map(UserKnowledgeRevision::getPageId)
                .filter(java.util.Objects::nonNull)
                .distinct()
                .sorted()
                .toList();
        if (pageIds.isEmpty()) {
            return;
        }
        List<UserKnowledgePage> lockedPages = pageMapper.selectOwnedByIdsForUpdate(userId, pageIds);
        if (lockedPages.size() != pageIds.size()) {
            throw new BusinessException("变更包包含不存在或无权访问的知识页");
        }
    }

    private KnowledgePatchSet lockedPatchSet(Long userId, Long id) {
        KnowledgePatchSet patchSet = patchSetMapper.selectOwnedByIdForUpdate(userId, id);
        if (patchSet == null) {
            throw new BusinessException("Wiki 变更包不存在或无权访问");
        }
        return patchSet;
    }

    /** Lock order is always PatchSet -> Revision to avoid apply/reject deadlocks. */
    private UserKnowledgeRevision lockRevisionForUpdate(Long userId, Long id) {
        UserKnowledgeRevision current = ownedRevision(userId, id);
        if (current.getPatchSetId() != null) {
            lockedPatchSet(userId, current.getPatchSetId());
        }
        UserKnowledgeRevision locked = revisionMapper.selectOwnedByIdForUpdate(userId, id);
        if (locked == null) {
            throw new BusinessException("知识变更建议不存在或无权访问");
        }
        return locked;
    }

    private KnowledgePatchSet ownedPatchSet(Long userId, Long id) {
        KnowledgePatchSet patchSet = patchSetMapper.selectOne(new LambdaQueryWrapper<KnowledgePatchSet>()
                .eq(KnowledgePatchSet::getId, id)
                .eq(KnowledgePatchSet::getUserId, userId));
        if (patchSet == null) {
            throw new BusinessException("Wiki 变更包不存在或无权访问");
        }
        return patchSet;
    }

    private KnowledgeSource ownedSource(Long userId, Long id) {
        KnowledgeSource source = sourceMapper.selectOne(new LambdaQueryWrapper<KnowledgeSource>()
                .eq(KnowledgeSource::getId, id)
                .eq(KnowledgeSource::getUserId, userId));
        if (source == null) {
            throw new BusinessException("Raw Source 不存在或无权访问");
        }
        return source;
    }

    private Map<String, Object> patchSetRow(KnowledgePatchSet patchSet) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", patchSet.getId());
        row.put("title", patchSet.getTitle());
        row.put("summary", patchSet.getSummary());
        row.put("status", patchSet.getStatus());
        row.put("triggerType", patchSet.getTriggerType());
        row.put("sourceConversationId", patchSet.getSourceConversationId());
        row.put("sourceMessageId", patchSet.getSourceMessageId());
        row.put("createdAt", patchSet.getCreatedAt());
        row.put("appliedAt", patchSet.getAppliedAt());
        List<UserKnowledgeRevision> revisions = revisionMapper.selectList(new LambdaQueryWrapper<UserKnowledgeRevision>()
                .eq(UserKnowledgeRevision::getUserId, patchSet.getUserId())
                .eq(UserKnowledgeRevision::getPatchSetId, patchSet.getId())
                .orderByAsc(UserKnowledgeRevision::getId));
        row.put("items", revisions.stream().map(this::revisionRow).toList());
        row.put("itemCount", revisions.size());
        return row;
    }

    private List<Map<String, Object>> listLinks(Long userId) {
        return linkMapper.selectList(new LambdaQueryWrapper<KnowledgePageLink>()
                .eq(KnowledgePageLink::getUserId, userId)
                .orderByDesc(KnowledgePageLink::getCreatedAt))
                .stream().map(this::linkRow).toList();
    }

    private List<Map<String, Object>> listSources(Long userId, int limit) {
        return sourceMapper.selectList(new LambdaQueryWrapper<KnowledgeSource>()
                .eq(KnowledgeSource::getUserId, userId)
                .orderByDesc(KnowledgeSource::getCreatedAt)
                .last("LIMIT " + Math.max(1, limit)))
                .stream().map(this::sourceRow).toList();
    }

    private List<Map<String, Object>> listOperationLogs(Long userId, int limit) {
        return operationLogMapper.selectList(new LambdaQueryWrapper<KnowledgeOperationLog>()
                .eq(KnowledgeOperationLog::getUserId, userId)
                .orderByDesc(KnowledgeOperationLog::getCreatedAt)
                .last("LIMIT " + Math.max(1, limit)))
                .stream().map(this::operationLogRow).toList();
    }

    private Map<String, Object> linkRow(KnowledgePageLink link) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", link.getId());
        row.put("sourcePageId", link.getSourcePageId());
        row.put("targetPageId", link.getTargetPageId());
        row.put("targetTitle", link.getTargetTitle());
        row.put("linkType", link.getLinkType());
        row.put("anchorText", link.getAnchorText());
        row.put("createdAt", link.getCreatedAt());
        return row;
    }

    /** 截了就说：回包里带 {@code truncated: {kept, total}}，页面据此提示。 */
    private static Map<String, Object> withTruncation(Map<String, Object> row, String content) {
        if (content != null && content.length() > MAX_SOURCE_CHARS) {
            row.put("truncated", Map.of("kept", MAX_SOURCE_CHARS, "total", content.length()));
        }
        return row;
    }

    private static String truncationNote(String content) {
        return content != null && content.length() > MAX_SOURCE_CHARS
                ? "原文 " + content.length() + " 字，只保存了前 " + MAX_SOURCE_CHARS + " 字。" : "";
    }

    private Map<String, Object> sourceRow(KnowledgeSource source) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", source.getId());
        row.put("sourceType", source.getSourceType());
        row.put("title", source.getTitle());
        row.put("sourceRef", source.getSourceRef());
        row.put("summary", source.getContentSummary());
        row.put("conversationId", source.getConversationId());
        row.put("messageId", source.getMessageId());
        row.put("createdAt", source.getCreatedAt());
        return row;
    }

    private Map<String, Object> operationLogRow(KnowledgeOperationLog log) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", log.getId());
        row.put("operationType", log.getOperationType());
        row.put("pageId", log.getPageId());
        row.put("patchSetId", log.getPatchSetId());
        row.put("sourceId", log.getSourceId());
        row.put("title", log.getTitle());
        row.put("detail", log.getDetail());
        row.put("createdAt", log.getCreatedAt());
        return row;
    }

    private void syncPageLinks(Long userId, Long pageId, String content) {
        clearPageLinks(userId, pageId);
        Set<String> seen = new HashSet<>();
        // 规范化标题 → 页 id：第一次用到时一次取全（第十七轮）。原来每个 [[链接]] 都 findPageByTitle 一次 —— 把这个人的全部页面查一遍；
        // index 页链着每一页，八百多页的 Wiki 上加一页之后再打开，重建 index 的链接就是八百多次全表查询（实测 4 秒）
        Map<String, Long> idsByTitle = null;
        for (var parsed : com.zhiqu.service.knowledge.VaultMarkdownLinks.read(value(content, ""))) {
            if (!parsed.wiki()) continue;
            String targetTitle = parsed.target().trim();
            if (targetTitle.isBlank() || targetTitle.startsWith("/api/knowledge/images/") || targetTitle.startsWith("/api/knowledge/attachments/")) continue;
            if (idsByTitle == null) idsByTitle = pageIdsByTitle(userId);
            if (parsed.image() && !idsByTitle.containsKey(normalizeTitle(targetTitle))) continue;
            if (!seen.add(normalizeTitle(targetTitle))) continue;
            KnowledgePageLink link = new KnowledgePageLink();
            link.setUserId(userId);
            link.setSourcePageId(pageId);
            link.setTargetPageId(idsByTitle.get(normalizeTitle(targetTitle)));
            link.setTargetTitle(limit(targetTitle, 180));
            link.setAnchorText(limit(parsed.label() == null ? targetTitle : parsed.label(), 180));
            link.setLinkType("WIKI");
            linkMapper.insert(link);
        }
    }

    /** 同名的取列表里先出现的那一页 —— 和 findPageByTitle 一样 */
    private Map<String, Long> pageIdsByTitle(Long userId) {
        Map<String, Long> ids = new HashMap<>();
        for (UserKnowledgePage page : pageMapper.selectList(new LambdaQueryWrapper<UserKnowledgePage>()
                .select(UserKnowledgePage::getId, UserKnowledgePage::getTitle)
                .eq(UserKnowledgePage::getUserId, userId))) {
            ids.putIfAbsent(normalizeTitle(page.getTitle()), page.getId());
        }
        return ids;
    }

    private void clearPageLinks(Long userId, Long pageId) {
        // 一条语句（原来先查出来再逐条删：index 页的八百多条链接就是八百多次 DELETE）
        linkMapper.delete(new LambdaQueryWrapper<KnowledgePageLink>()
                .eq(KnowledgePageLink::getUserId, userId)
                .eq(KnowledgePageLink::getSourcePageId, pageId));
    }

    // 目标页被删除后，指向它的入链置为悬空（targetPageId=null），健康检查才能报出
    private void detachInboundLinks(Long userId, Long pageId) {
        // 一条显式 UPDATE：updateById 跳过 null，原来 targetPageId 根本置不成空，
        // 删除后健康检查/图谱看不到悬空链接（第三百零一轮 F35）。
        linkMapper.update(null, new com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper<KnowledgePageLink>()
                .eq(KnowledgePageLink::getUserId, userId)
                .eq(KnowledgePageLink::getTargetPageId, pageId)
                .set(KnowledgePageLink::getTargetPageId, null));
    }

    // Revision/Patch 合入知识页的统一入口：所有权校验 + 系统页字段锁定 + 保留标题校验（与 savePage 一致）。
    // 关键：pageId 可能来自客户端提交的 patch 项，必须按 userId 校验归属，杜绝猜 ID 覆盖他人知识页。
    // allowStructure=true 才接受 body 里的 parentId/pageType/sortOrder/pinned（approveRevision 只改正文和标题，传 false）。
    private UserKnowledgePage upsertRevisionPage(Long userId, UserKnowledgeRevision revision,
                                                 Map<String, Object> body, boolean allowStructure) {
        if (body == null) body = Map.of();
        if (allowStructure && body.containsKey("parentId")) {
            lockKnowledgeTree(userId);
        }
        String title = limit(value(body.get("title"), value(revision.getTitle(), "AI Wiki 草稿")), 120);
        // 目标页解析：已绑定目标的草稿，合入时 pageId 不可被 body 改指到其它页——否则可传另一本人页面 ID
        // 绕过基准冲突校验、把草稿整页写到一个本轮未读过的页上。无目标草稿才允许 body 指定合并目标。
        Long bodyPageId = parseLong(body.get("pageId"));
        Long pageId = revision.getPageId();
        if (pageId != null) {
            if (bodyPageId != null && !bodyPageId.equals(pageId)) {
                throw new BusinessException("该草稿已绑定目标页，合入时不能改指到其它页；如需写入其它页请重新生成草稿。");
            }
        } else {
            pageId = bodyPageId; // 无目标草稿：允许 UI 指定合并到某已有页（null 表示新建页）
        }
        UserKnowledgePage page = pageId == null ? null : ownedPageForUpdate(userId, pageId);
        if (page != null) assertRevisionTargetUnchanged(revision, page);
        // 草稿建的时候已经洗过一遍（WikiDrafts），合入时不再洗（第七十四轮第四遍 review：原来合入时又洗一遍，
        // 每洗一遍就多一次把真内容当成模型包的那层剥掉的机会 —— 前几遍 review 照出来的「第二遍又剥了」都是从这里来的）。
        // 确认框里改过的正文是用户自己写的，照第七十一轮的规矩原样存，只统一换行。
        if (body.containsKey("content") && !given(body.get("content"))) {
            throw new BusinessException("正文不能为空；不想合入就驳回这条草稿");   // 原来把清空当成「没给」，悄悄合入了 AI 的那一版（第五遍 review）
        }
        String content = given(body.get("content")) ? userMarkdown(body.get("content").toString()) : draftContentToApply(revision, page);
        if (content.isBlank()) {
            throw new BusinessException("这条草稿没有正文，没有合入");   // 不拿空正文盖掉一页
        }
        boolean systemPage = page != null && isSystemKnowledgePage(page);
        if (systemPage && !title.trim().equals(page.getTitle())) {
            throw new BusinessException("系统页（index / log / Wiki 维护规则）不允许改名");
        }
        if (!systemPage && isSystemPageTitle(title)) {
            throw new BusinessException("「index / log / Wiki 维护规则」是系统保留标题，请换一个");
        }
        if (page == null) {
            page = new UserKnowledgePage();
            page.setUserId(userId);
            page.setPageType(inferPageType(title, content));
            page.setSortOrder(0);
            page.setPinned(0);
        }
        page.setTitle(title);
        if (allowStructure && !systemPage) {
            // 结构字段仅在 body 显式携带对应键时才改动，否则保留原值：
            // Patch Set 合入（applyPatchSet 传空 body）不得把已挂载的子页悄悄移到根目录（丢失目录层级）。
            if (body.containsKey("parentId")) {
                Long parentId = parseLong(body.get("parentId"));
                validateParentAssignment(userId, page.getId(), parentId);
                page.setParentId(parentId);
            }
            if (body.containsKey("pageType")) {
                page.setPageType(limit(value(body.get("pageType"), value(page.getPageType(), inferPageType(title, content))).toUpperCase(), 40));
            } else if (page.getPageType() == null) {
                page.setPageType(inferPageType(title, content));
            }
            if (body.containsKey("sortOrder")) {
                page.setSortOrder(defaultInt(body.get("sortOrder"), page.getSortOrder() == null ? 0 : page.getSortOrder()));
            }
            if (body.containsKey("pinned")) {
                page.setPinned(booleanValue(body.get("pinned")) ? 1 : 0);
            }
        }
        page.setEncryptedContent(cryptoService.encrypt(content));
        page.setContentSummary(limit(content.replaceAll("\\s+", " "), 500));
        page.setSourceMessageId(revision.getSourceMessageId());
        page.setSourceConversationId(revision.getSourceConversationId());
        page.setEncryptionVersion("v1");
        if (page.getId() == null) {
            pageMapper.insert(page);
        } else {
            updatePageOrThrow(page);
        }
        syncPageLinks(userId, page.getId(), content);
        enqueueRagUnitSync(userId, page);
        revision.setPageId(page.getId());
        return page;
    }

    // Revision/Patch 的 DELETE 分支统一入口：归属校验 + 系统页拦截 + 双链清理（出链删除、入链置空）
    private void deleteRevisionTarget(Long userId, UserKnowledgeRevision revision) {
        if (revision.getPageId() == null) {
            throw new BusinessException("删除草稿缺少目标知识页");
        }
        lockKnowledgeTree(userId);
        UserKnowledgePage page = ownedPageForUpdate(userId, revision.getPageId());
        assertRevisionTargetUnchanged(revision, page);
        if (isSystemKnowledgePage(page)) {
            throw new BusinessException("系统页（index / log / Wiki 维护规则）不允许删除");
        }
        deletePageAndReparentChildren(userId, page);
    }

    private int deletePageAndReparentChildren(Long userId, UserKnowledgePage page) {
        List<UserKnowledgePage> children = pageMapper.selectDirectChildrenForUpdate(userId, page.getId());
        children.sort(Comparator
                .comparing((UserKnowledgePage child) -> child.getSortOrder() == null ? 0 : child.getSortOrder())
                .thenComparing(UserKnowledgePage::getId));
        int nextSortOrder = siblingPages(userId, page.getParentId()).stream()
                .filter(sibling -> !sibling.getId().equals(page.getId()))
                .map(UserKnowledgePage::getSortOrder)
                .filter(java.util.Objects::nonNull)
                .max(Integer::compareTo)
                .orElse(-10) + 10;
        for (UserKnowledgePage child : children) {
            int affected = pageMapper.reparentByVersion(userId, child.getId(), page.getParentId(),
                    nextSortOrder, child.getVersion());
            if (affected != 1) {
                throw knowledgePageConflict();
            }
            nextSortOrder += 10;
        }
        softDeletePageOrThrow(userId, page);
        clearPageLinks(userId, page.getId());
        detachInboundLinks(userId, page.getId());
        // 删除必须发退役作业：不发的话向量留在库里，用户以为删掉的内容仍能被检索到。
        ragIndexJobService.enqueueWikiPageRemoved(userId, page.getId());
        return children.size();
    }

    private void assertRevisionTargetUnchanged(UserKnowledgeRevision revision, UserKnowledgePage page) {
        if (revision.getBaseContentHash() == null || revision.getBasePageVersion() == null) {
            throw new BusinessException("该草稿缺少可靠基准版本，无法安全修改已有页；请重新生成草稿后再合入。");
        }
        if (!revision.getBasePageVersion().equals(page.getVersion())
                || !revision.getBaseContentHash().equals(pageStateHash(page))) {
            throw knowledgePageConflict();
        }
    }

    /**
     * 纯内存计算页状态哈希 = 标题 + 正文（含标题，故用户仅改名也能被冲突检测捕获）。
     * 供 AI 工具就地对“刚返回给模型的同一份 title + full”取基准，不再二次查库，消除 read→hash 之间的改动窗口。
     */
    @Override
    public String pageStateHash(String title, String content) {
        // 标题单独占一行与正文隔开，避免“标题尾+正文首”拼接歧义（内部变更检测哈希，非安全边界）
        return contentHash(value(title, "") + "\n\n" + value(content, ""));
    }

    /**
     * 从实体计算页状态哈希，用于合入前比对。正文用 MarkdownCanonicalizer.clean(解密) —— 与 documentTree/read_wiki_page
     * 返回给模型的正文同源，保证“读取时快照”与“合入时当前状态”可逐字比较。
     */
    private String pageStateHash(UserKnowledgePage page) {
        if (page == null) return null;
        return pageStateHash(page.getTitle(), MarkdownCanonicalizer.clean(cryptoService.decrypt(page.getEncryptedContent())));
    }

    /** 内容 SHA-256 十六进制哈希；异常时返回 null，后续按“无可靠基准”拒绝覆盖已有页。 */
    private String contentHash(String content) {
        try {
            java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(value(content, "").getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                sb.append(Character.forDigit((b >> 4) & 0xF, 16)).append(Character.forDigit(b & 0xF, 16));
            }
            return sb.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private UserKnowledgePage findPageByTitle(Long userId, String title) {
        String normalized = normalizeTitle(title);
        // 先只取 id 和标题来找（标题要按规范化之后比，SQL 里比不了），找到了再取那一行的全部（第十七轮）。
        // 原来把这个人全部页面连加密正文一起搬过来只为比标题 —— 每打开一次 Wiki，index / log / 维护规则各找一次，
        // 再加上建 index、建目录树，八百多页的账号一次打开要把整个 Wiki 的正文从库里搬五遍
        Long id = pageMapper.selectList(new LambdaQueryWrapper<UserKnowledgePage>()
                        .select(UserKnowledgePage::getId, UserKnowledgePage::getTitle)
                        .eq(UserKnowledgePage::getUserId, userId))
                .stream()
                .filter(page -> normalizeTitle(page.getTitle()).equals(normalized))
                .map(UserKnowledgePage::getId)
                .findFirst()
                .orElse(null);
        return id == null ? null : pageMapper.selectById(id);
    }

    /**
     * 「更新知识页」的操作日志：同一个人接着改同一页（上一条也是这一页的 page.update、10 分钟内）就改那一条，不再新加（第八十三轮）。
     * Wiki 改成打字就自动保存以后，一页改半小时能存几百次 —— 每次一条的话 log 页（列最近 80 条）全是同一页的「更新知识页」，别的操作被挤出去。
     */
    private void writeUpdateLog(Long userId, UserKnowledgePage page) {
        String title = limit("更新知识页：" + page.getTitle(), 180);
        KnowledgeOperationLog last = operationLogMapper.selectOne(new LambdaQueryWrapper<KnowledgeOperationLog>()
                .eq(KnowledgeOperationLog::getUserId, userId)
                .orderByDesc(KnowledgeOperationLog::getId)
                .last("LIMIT 1"));
        LocalDateTime now = LocalDateTime.now();
        if (last != null && "page.update".equals(last.getOperationType()) && page.getId().equals(last.getPageId())
                && last.getCreatedAt() != null && !last.getCreatedAt().isBefore(now.minusMinutes(UPDATE_LOG_MERGE_MINUTES))) {
            KnowledgeOperationLog merged = new KnowledgeOperationLog();
            merged.setId(last.getId());
            merged.setTitle(title);
            merged.setDetail(limit(page.getContentSummary(), 1200));
            merged.setCreatedAt(now);
            operationLogMapper.updateById(merged);
            return;
        }
        writeLog(userId, "page.update", page.getId(), null, null, title, page.getContentSummary());
    }

    private void writeLog(Long userId, String type, Long pageId, Long patchSetId, Long sourceId, String title, String detail) {
        KnowledgeOperationLog log = new KnowledgeOperationLog();
        log.setUserId(userId);
        log.setOperationType(limit(type, 40));
        log.setPageId(pageId);
        log.setPatchSetId(patchSetId);
        log.setSourceId(sourceId);
        log.setTitle(limit(value(title, type), 180));
        log.setDetail(limit(detail, 1200));
        operationLogMapper.insert(log);
    }

    private void ensureSystemPages(Long userId) {
        ensureSystemPage(userId, "index", "INDEX", buildIndexPageContent(userId), 1);
        ensureSystemPage(userId, "log", "LOG", buildLogPageContent(userId), 2);
        ensureSystemPage(userId, "Wiki 维护规则", "SCHEMA", defaultSchemaContent(), 3);
    }

    private void ensureSystemPage(Long userId, String title, String type, String content, int order) {
        UserKnowledgePage existing = findPageByTitle(userId, title);
        if (existing == null) {
            UserKnowledgePage page = new UserKnowledgePage();
            page.setUserId(userId);
            page.setParentId(null);
            page.setTitle(title);
            page.setPageType(type);
            page.setSortOrder(order);
            page.setPinned(1);
            page.setEncryptedContent(cryptoService.encrypt(content));
            page.setContentSummary(limit(content.replaceAll("\\s+", " "), 500));
            page.setEncryptionVersion("v1");
            pageMapper.insert(page);
            syncPageLinks(userId, page.getId(), content);
        } else if ("INDEX".equals(type) || "LOG".equals(type) || "SCHEMA".equals(type)) {
            // 没变就一个字都不写。这段在每次打开 Wiki（documentTree / workspace / graph / lint）时都会跑：
            // 原来无条件地重新加密、UPDATE、重建链接 —— 一次「读」变成三次写，系统页的乐观锁版本号也跟着
            // 每次读一起涨。内容、类型、挂载点、排序、置顶都已经是规范值时，直接跳过。
            if (systemPageUpToDate(existing, type, content, order)) {
                return;
            }
            existing.setEncryptedContent(cryptoService.encrypt(content));
            existing.setContentSummary(limit(content.replaceAll("\\s+", " "), 500));
            existing.setPinned(1);
            // 自愈：历史数据里系统页的类型/挂载点可能被改坏（曾导致 index 摘要递归自嵌套），强制恢复规范值
            existing.setPageType(type);
            existing.setParentId(null);
            existing.setSortOrder(order);
            // Derived system pages are refreshed during reads. If another request won the update,
            // keep that winner and let the next read rebuild instead of failing the whole page load.
            if (pageMapper.updateById(existing) != 1) return;
            syncPageLinks(userId, existing.getId(), content);
        }
    }

    private boolean systemPageUpToDate(UserKnowledgePage existing, String type, String content, int order) {
        if (!type.equals(existing.getPageType()) || existing.getParentId() != null
                || existing.getSortOrder() == null || existing.getSortOrder() != order
                || existing.getPinned() == null || existing.getPinned() != 1) {
            return false;
        }
        try {
            return content.equals(cryptoService.decrypt(existing.getEncryptedContent()));
        } catch (RuntimeException e) {
            return false;   // 解不开就当作要重建
        }
    }

    private String buildIndexPageContent(Long userId) {
        List<UserKnowledgePage> pages = pageMapper.selectList(treeColumns(new LambdaQueryWrapper<UserKnowledgePage>())
                .eq(UserKnowledgePage::getUserId, userId)
                .orderByAsc(UserKnowledgePage::getPageType)
                .orderByAsc(UserKnowledgePage::getTitle));
        StringBuilder builder = new StringBuilder("# index\n\n");
        String currentType = "";
        for (UserKnowledgePage page : pages) {
            // 按类型和标题双重排除自身：类型被改坏的 index 页若被列入，
            // 其摘要（上一版 index 压平文本）会随每次重建递归自嵌套
            if ("INDEX".equals(page.getPageType())) continue;
            if (page.getTitle() != null && "index".equalsIgnoreCase(page.getTitle().trim())) continue;
            if (!String.valueOf(page.getPageType()).equals(currentType)) {
                currentType = String.valueOf(page.getPageType());
                builder.append("\n## ").append("NOTE".equals(currentType) ? "笔记" : typeLabelForMarkdown(currentType)).append("\n");
            }
            builder.append("- [[").append(page.getTitle()).append("]]");
            // The index is navigation: copying body snippets exposes private IDs and implementation URLs.
            builder.append("\n");
        }
        return builder.toString().trim();
    }

    private String buildLogPageContent(Long userId) {
        StringBuilder builder = new StringBuilder("# log\n\n");
        for (Map<String, Object> row : listOperationLogs(userId, 80)) {
            builder.append("## [").append(row.get("createdAt")).append("] ")
                    .append(row.get("operationType")).append(" | ")
                    .append(row.get("title")).append("\n\n");
        }
        return builder.toString().trim();
    }

    private String extractSourceUploadContent(MultipartFile file, String fileName, String contentType) {
        try {
            String lowerName = fileName.toLowerCase();
            if (FileParseUtil.isPdf(contentType) || lowerName.endsWith(".pdf")) {
                String text = FileParseUtil.extractPdfText(file);
                if (hasText(text)) {
                    return text;
                }
                return """
                        # %s

                        - 来源类型：扫描版 PDF 或无可提取文本 PDF
                        - 文件名：%s
                        - MIME：%s
                        - 大小：%d bytes

                        当前导入流程没有从这个 PDF 中抽取到文本。请在 AI 助手中使用视觉识别，或上传带文字层的 PDF 后再导入 Wiki。
                        """.formatted(stripExtension(fileName), fileName, contentType, file.getSize());
            }
            if (FileParseUtil.isExcel(contentType, fileName)) {
                return FileParseUtil.extractExcelText(file);
            }
            if (FileParseUtil.isText(contentType, fileName)) {
                return new String(file.getBytes(), StandardCharsets.UTF_8);
            }
            if (FileParseUtil.isImage(contentType) || isImageFileName(fileName)) {
                return """
                        # %s

                        - 来源类型：图片
                        - 文件名：%s
                        - MIME：%s
                        - 大小：%d bytes

                        为了避免把私密图片公开到 /uploads，也避免把大体积图片正文写进知识库，当前 Raw Source 只保存这条文件记录。

                        如果需要识别图片内容，请在 AI 助手上传图片完成视觉分析，再把识别结果导入 Wiki。
                        """.formatted(stripExtension(fileName), fileName, contentType, file.getSize());
            }
            throw new BusinessException("不支持的文件格式。支持：txt、md、csv、json、xml、pdf、xlsx、xls、png、jpg、jpeg、webp");
        } catch (BusinessException e) {
            throw e;
        } catch (IOException e) {
            throw new BusinessException("文件解析失败：" + e.getMessage());
        }
    }

    private String sourceTypeFromUpload(String contentType, String fileName) {
        String lowerName = fileName.toLowerCase();
        if (FileParseUtil.isPdf(contentType) || lowerName.endsWith(".pdf")) return "PDF";
        if (FileParseUtil.isExcel(contentType, fileName)) return "SHEET";
        if (FileParseUtil.isText(contentType, fileName)) return "TEXT";
        if (FileParseUtil.isImage(contentType) || isImageFileName(fileName)) return "IMAGE";
        return "FILE";
    }

    private boolean isImageFileName(String fileName) {
        String lowerName = value(fileName, "").toLowerCase();
        return lowerName.endsWith(".png")
                || lowerName.endsWith(".jpg")
                || lowerName.endsWith(".jpeg")
                || lowerName.endsWith(".webp")
                || lowerName.endsWith(".gif")
                || lowerName.endsWith(".bmp");
    }

    private String sanitizeFileName(String fileName) {
        String cleaned = value(fileName, "未命名文件").replace('\\', '_').replace('/', '_').trim();
        return cleaned.isBlank() ? "未命名文件" : limit(cleaned, 180);
    }

    private String stripExtension(String fileName) {
        String cleaned = sanitizeFileName(fileName);
        int index = cleaned.lastIndexOf('.');
        if (index <= 0) return cleaned;
        String title = cleaned.substring(0, index).trim();
        return title.isBlank() ? cleaned : title;
    }

    private String defaultSchemaContent() {
        return """
                # Wiki 维护规则

                ## 核心原则
                - Raw Sources 只记录原始来源，不在来源上直接改写。
                - Wiki Pages 是可维护的综合层，页面之间优先使用 `[[双链]]` 连接。
                - AI 只能生成待确认 Patch Set；用户确认后才合入。

                ## 页面约定
                - 目标、计划、偏好、薄弱点、资料、对话摘要分开建页。
                - index 仅按类型列出页面 `[[双链]]`，不复制正文片段、测试账号、内部 URL 或图片地址。
                - 重要结论尽量写来源或链接到相关页面。
                - 发现矛盾时，新建“冲突/待确认”小节，而不是静默覆盖。

                ## 维护动作
                - 每次合入后更新 index 和 log。
                - ingest/query/patch/lint/export 都应写入 log，方便回溯。
                - 定期运行 Wiki 健康检查，处理孤立页、缺失双链和过期计划。
                """.trim();
    }

    private boolean isSystemKnowledgePage(UserKnowledgePage page) {
        if (page == null) return false;
        String type = String.valueOf(page.getPageType()).toUpperCase();
        if ("INDEX".equals(type) || "LOG".equals(type) || "SCHEMA".equals(type)) return true;
        // pageType 可能被历史请求改坏，而 ensureSystemPage 按标题查找并覆写内容，
        // 同名页面事实上就是系统页——标题才是稳定锚点
        return isSystemPageTitle(page.getTitle());
    }

    /**
     * 保留标题判定已提取到 {@link com.zhiqu.common.SystemPageTitles}，行为逐字不变。
     *
     * <p>提取的原因是 RAG 侧需要同一份定义：此前它的排除集只看 {@code page_type}，
     * 于是标题为 {@code index} 而 {@code page_type='NOTE'} 的页会被这里当系统页保护、
     * 却照常被索引进向量库。复制一份词表过去只会让两份定义再次分叉。
     */
    private boolean isSystemPageTitle(String title) {
        return com.zhiqu.common.SystemPageTitles.matches(title);
    }

    private String markdownExportContent(UserKnowledgePage page) {
        // 正文原样写、以换行结尾（第七十一轮：原来清洗再 trim，导出一次就改字节）
        String content = userMarkdown(cryptoService.decrypt(page.getEncryptedContent()));
        // 标题必须加引号转义，否则「阶段: 复习」这类含冒号的标题会生成无效 YAML
        String yamlTitle = String.valueOf(page.getTitle()).replace("\\", "\\\\").replace("\"", "\\\"");
        return """
                ---
                title: "%s"
                type: %s
                updated: %s
                ---

                """.formatted(yamlTitle, page.getPageType(), page.getUpdatedAt()) + content + (content.endsWith("\n") ? "" : "\n");
    }

    /**
     * 用户自己写的正文：原样，只把 CRLF / CR 统一成 LF（第七十一轮）。{@link MarkdownCanonicalizer#clean} 是给 AI 写的内容准备的 ——
     * 用在用户保存上会去掉结尾换行、剥掉开头的代码围栏、删掉「已经…知识库」这样的整行。页状态哈希和 RAG 的规范全文照旧是 clean(解密)。
     */
    private static String userMarkdown(String content) {
        return content == null ? "" : content.replace("\r\n", "\n").replace('\r', '\n');
    }

    private String safeMarkdownFileName(String title) {
        // 清洗 Windows/ZIP 非法字符（含斜杠），去掉结尾的点和空格（Windows 不允许），避开 CON/PRN 等保留设备名
        String value = value(title, "untitled").replaceAll("[\\\\/:*?\"<>|]", "-")
                .replaceAll("[ .]+$", "").trim();
        if (value.isBlank()) {
            value = "untitled";
        }
        if (value.matches("(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])$")) {
            value = "_" + value;
        }
        return limit(value, 80);
    }

    private String normalizeTitle(String title) {
        return value(title, "").replaceAll("\\s+", "").toLowerCase();
    }

    private String typeLabelForMarkdown(String type) {
        return com.zhiqu.common.WikiPageTypes.label(type);   // 中文名只在 WikiPageTypes 一处（search_wiki 也按它认类型）
    }

    private UserKnowledgePage ownedPage(Long userId, Long id) {
        UserKnowledgePage page = pageMapper.selectOne(new LambdaQueryWrapper<UserKnowledgePage>()
                .eq(UserKnowledgePage::getId, id)
                .eq(UserKnowledgePage::getUserId, userId));
        if (page == null) {
            throw new BusinessException("知识页不存在或无权访问");
        }
        return page;
    }

    private UserKnowledgePage ownedPageForUpdate(Long userId, Long id) {
        UserKnowledgePage page = pageMapper.selectOwnedByIdForUpdate(userId, id);
        if (page == null) {
            throw new BusinessException("知识页不存在或无权访问");
        }
        return page;
    }

    private UserKnowledgeRevision ownedRevision(Long userId, Long id) {
        UserKnowledgeRevision revision = revisionMapper.selectOne(new LambdaQueryWrapper<UserKnowledgeRevision>()
                .eq(UserKnowledgeRevision::getId, id)
                .eq(UserKnowledgeRevision::getUserId, userId));
        if (revision == null) {
            throw new BusinessException("知识变更建议不存在或无权访问");
        }
        return revision;
    }

    private Map<String, Object> pageRow(UserKnowledgePage page) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", page.getId());
        row.put("parentId", page.getParentId());
        row.put("pageType", page.getPageType());
        row.put("sortOrder", page.getSortOrder());
        row.put("pinned", page.getPinned() != null && page.getPinned() == 1);
        row.put("title", page.getTitle());
        row.put("content", userMarkdown(cryptoService.decrypt(page.getEncryptedContent())));
        row.put("summary", page.getContentSummary());
        row.put("sourceMessageId", page.getSourceMessageId());
        row.put("sourceConversationId", page.getSourceConversationId());
        row.put("lastUsedAt", page.getLastUsedAt());
        row.put("version", page.getVersion());
        row.put("updatedAt", page.getUpdatedAt());
        return row;
    }

    /**
     * 目录树、index 页用得到的那几列 —— 不取加密的正文（第十七轮）。第二轮已经不解密正文了，但查询还是 SELECT 全部列：
     * 八百多页的账号，打开一次 Wiki 就从库里把每一页的加密正文搬过来两遍（建 index 一遍、建目录树一遍），然后扔掉。
     */
    private static LambdaQueryWrapper<UserKnowledgePage> treeColumns(LambdaQueryWrapper<UserKnowledgePage> query) {
        return query.select(UserKnowledgePage::getId, UserKnowledgePage::getUserId, UserKnowledgePage::getParentId,
                UserKnowledgePage::getPageType, UserKnowledgePage::getSortOrder, UserKnowledgePage::getPinned,
                UserKnowledgePage::getTitle, UserKnowledgePage::getContentSummary, UserKnowledgePage::getVersion,
                UserKnowledgePage::getUpdatedAt, UserKnowledgePage::getSourceMessageId,
                UserKnowledgePage::getSourceConversationId, UserKnowledgePage::getLastUsedAt);
    }

    /** 目录树上的摘要只是正文还没取回来时的一行预览：给前 120 字（库里存的是 500 字，八百多页就是一兆多的传输） */
    static final int TREE_SUMMARY_CHARS = 120;

    private Map<String, Object> treeNode(UserKnowledgePage page) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", page.getId());
        row.put("parentId", page.getParentId());
        row.put("pageType", page.getPageType());
        row.put("sortOrder", page.getSortOrder());
        row.put("pinned", page.getPinned() != null && page.getPinned() == 1);
        row.put("title", page.getTitle());
        row.put("summary", limit(page.getContentSummary(), TREE_SUMMARY_CHARS));
        row.put("version", page.getVersion());
        row.put("updatedAt", page.getUpdatedAt());
        row.put("children", new ArrayList<Map<String, Object>>());
        return row;
    }

    /**
     * 目录树上的一个节点：<b>不带正文</b>，只有摘要。
     *
     * <p>原来这里把每一页的正文都解密了塞进来 —— 打开知识 Wiki 一次，就解密、传输全部页面的全文；
     * 而前端从来不用它（注释写的就是「document-tree 只给了 summary，正文要按需拉」），打开某一页时
     * 还会再 GET /knowledge/pages/{id} 取一遍。页数一多，打开 Wiki 的时间和流量随全部正文线性增长。
     * {@code KnowledgeDocumentTreeTest} 钉着「建目录树不解密任何一页的正文」。
     */
    private Map<String, Object> documentNode(UserKnowledgePage page) {
        Map<String, Object> row = treeNode(page);
        row.put("sourceMessageId", page.getSourceMessageId());
        row.put("sourceConversationId", page.getSourceConversationId());
        row.put("lastUsedAt", page.getLastUsedAt());
        return row;
    }

    private String inferPageType(String title, String content) {
        String source = (value(title, "") + "\n" + value(content, "")).toLowerCase();
        if (source.contains("目标") || source.contains("goal")) {
            return "GOAL";
        }
        if (source.contains("偏好") || source.contains("习惯") || source.contains("preference")) {
            return "PREFERENCE";
        }
        if (source.contains("项目") || source.contains("计划") || source.contains("project") || source.contains("plan")) {
            return "PROJECT";
        }
        if (source.contains("薄弱") || source.contains("短板") || source.contains("weakness")) {
            return "WEAKNESS";
        }
        if (source.contains("时间") || source.contains("作息") || source.contains("schedule")) {
            return "SCHEDULE";
        }
        if (source.contains("提醒") || source.contains("deadline") || source.contains("ddl")) {
            return "REMINDER";
        }
        return "MEMORY";
    }

    /**
     * 草稿要落到页上的正文：入库时洗过的原样；这一轮之前存的（没有「洗过」标记，有两条路径存的时候从没洗过）补洗一遍。
     * 预览（revisionRow）和合入用同一个 —— 确认框里看到的就是要写进去的（第七十四轮第七遍 review）。
     */
    private String draftContentToApply(UserKnowledgeRevision revision, UserKnowledgePage page) {
        String stored = cryptoService.decrypt(revision.getEncryptedContent());
        if (!legacyDraftToClean(revision)) {
            return stored;
        }
        // 没绑目标的旧草稿合不到已有页上（assertRevisionTargetUnchanged 先拒了「缺少可靠基准版本」），所以这里的 page 就是草稿自己绑定的那一页
        return MarkdownCanonicalizer.cleanKeeping(stored, page == null ? null : cryptoService.decrypt(page.getEncryptedContent()));
    }

    /** 要补洗的旧草稿：没有「洗过」标记、还待合入、不是删除（已处理的照存的样子给历史看） */
    private static boolean legacyDraftToClean(UserKnowledgeRevision revision) {
        return revision.getContentCleaned() == null && "PENDING".equals(revision.getStatus()) && !"DELETE".equalsIgnoreCase(revision.getActionType());
    }

    private Map<String, Object> revisionRow(UserKnowledgeRevision revision) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", revision.getId());
        row.put("pageId", revision.getPageId());
        row.put("actionType", revision.getActionType());
        row.put("title", revision.getTitle());
        UserKnowledgePage target = !legacyDraftToClean(revision) || revision.getPageId() == null ? null
                : pageMapper.selectOne(new LambdaQueryWrapper<UserKnowledgePage>()
                        .eq(UserKnowledgePage::getUserId, revision.getUserId()).eq(UserKnowledgePage::getId, revision.getPageId()));
        row.put("content", draftContentToApply(revision, target));
        row.put("status", revision.getStatus());
        row.put("sourceMessageId", revision.getSourceMessageId());
        row.put("sourceConversationId", revision.getSourceConversationId());
        row.put("baseContentHash", revision.getBaseContentHash());
        row.put("basePageVersion", revision.getBasePageVersion());
        row.put("createdAt", revision.getCreatedAt());
        row.put("appliedAt", revision.getAppliedAt());
        return row;
    }

    private String required(Object value, String message) {
        String text = value(value, null);
        if (text == null) {
            throw new BusinessException(message);
        }
        return text;
    }

    private int requiredVersion(Map<String, Object> body) {
        if (body == null || !body.containsKey("version") || body.get("version") == null) {
            throw new BusinessException("缺少知识页版本，请刷新后重试");
        }
        try {
            int version = Integer.parseInt(String.valueOf(body.get("version")));
            if (version < 0) throw new NumberFormatException();
            return version;
        } catch (NumberFormatException e) {
            throw new BusinessException("知识页版本无效，请刷新后重试");
        }
    }

    private int requiredBasePageVersion(Map<String, Object> item) {
        if (item == null || !item.containsKey("basePageVersion") || item.get("basePageVersion") == null) {
            throw new BusinessException("目标知识页缺少基准版本，请重新读取后再提交草稿");
        }
        try {
            int version = Integer.parseInt(String.valueOf(item.get("basePageVersion")));
            if (version < 0) throw new NumberFormatException();
            return version;
        } catch (NumberFormatException e) {
            throw new BusinessException("目标知识页基准版本无效，请重新读取后再提交草稿");
        }
    }

    private void assertExpectedVersion(UserKnowledgePage page, Integer expectedVersion) {
        if (expectedVersion == null) {
            throw new BusinessException("缺少知识页版本，请刷新后重试");
        }
        if (page.getVersion() == null || !expectedVersion.equals(page.getVersion())) {
            throw knowledgePageConflict();
        }
    }

    private void updatePageOrThrow(UserKnowledgePage page) {
        if (pageMapper.updateById(page) != 1) throw knowledgePageConflict();
    }

    private void softDeletePageOrThrow(Long userId, UserKnowledgePage page) {
        if (pageMapper.softDeleteByVersion(userId, page.getId(), page.getVersion()) != 1) {
            throw knowledgePageConflict();
        }
    }

    private BusinessException knowledgePageConflict() {
        return new VersionConflictException("知识页已被其他窗口修改，请刷新后重试");
    }

    /** 请求里给了这一项：null、只有空白都算没给（value() 和 markdownValue() 共用这一条） */
    private static boolean given(Object value) {
        return value != null && !value.toString().trim().isBlank();
    }

    /** 正文：和 value() 一样，但不 trim —— 改已有的页时第一行的缩进（缩进四格的代码块）要留给 cleanKeeping（第七十四轮第三遍 review） */
    private static String markdownValue(Object value, String fallback) {
        return given(value) ? value.toString() : fallback;
    }

    private String value(Object value, String fallback) {
        return given(value) ? value.toString().trim() : fallback;
    }

    private boolean hasText(String value) {
        return value != null && !value.trim().isBlank();
    }

    private String limit(String value, int max) {
        if (value == null) {
            return null;
        }
        return value.length() <= max ? value : value.substring(0, max);
    }

    @SuppressWarnings("unchecked")
    private void sortTree(List<Map<String, Object>> nodes) {
        nodes.sort(Comparator
                .comparing((Map<String, Object> row) -> defaultInt(row.get("sortOrder"), 0))
                .thenComparing(row -> String.valueOf(row.get("title"))));
        for (Map<String, Object> node : nodes) {
            Object children = node.get("children");
            if (children instanceof List<?>) {
                sortTree((List<Map<String, Object>>) children);
            }
        }
    }

    private List<UserKnowledgePage> siblingPages(Long userId, Long parentId) {
        LambdaQueryWrapper<UserKnowledgePage> query = new LambdaQueryWrapper<UserKnowledgePage>()
                .eq(UserKnowledgePage::getUserId, userId)
                .orderByAsc(UserKnowledgePage::getSortOrder)
                .orderByDesc(UserKnowledgePage::getUpdatedAt);
        if (parentId == null) {
            query.isNull(UserKnowledgePage::getParentId);
        } else {
            query.eq(UserKnowledgePage::getParentId, parentId);
        }
        return pageMapper.selectList(query);
    }

    private void lockKnowledgeTree(Long userId) {
        if (userMapper.lockKnowledgeTreeOwner(userId) == null) {
            throw new BusinessException("用户不存在或无权修改知识目录");
        }
    }

    private void validateParentAssignment(Long userId, Long pageId, Long parentId) {
        if (parentId == null) {
            return;
        }
        if (pageId != null && pageId.equals(parentId)) {
            throw new BusinessException("不能把知识页挂到自己下面");
        }
        ownedPage(userId, parentId);
        if (pageId != null && isDescendant(userId, parentId, pageId)) {
            throw new BusinessException("不能把知识页挂到自己的子节点下面");
        }
    }

    private boolean isDescendant(Long userId, Long possibleChildId, Long ancestorId) {
        UserKnowledgePage cursor = ownedPage(userId, possibleChildId);
        Set<Long> visited = new HashSet<>();
        while (cursor != null) {
            if (!visited.add(cursor.getId())) {
                throw new BusinessException("知识目录已存在循环关系，请先修复后重试");
            }
            Long parentId = cursor.getParentId();
            if (parentId == null) {
                return false;
            }
            if (parentId.equals(ancestorId)) {
                return true;
            }
            cursor = ownedPage(userId, parentId);
        }
        return false;
    }

    private Long parseLong(Object value) {
        if (value == null || value.toString().trim().isBlank()) {
            return null;
        }
        try {
            return Long.parseLong(value.toString().trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private int defaultInt(Object value, int fallback) {
        if (value == null || value.toString().trim().isBlank()) {
            return fallback;
        }
        try {
            return Integer.parseInt(value.toString().trim());
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private boolean booleanValue(Object value) {
        if (value instanceof Boolean bool) {
            return bool;
        }
        if (value == null) {
            return false;
        }
        return "true".equalsIgnoreCase(value.toString()) || "1".equals(value.toString());
    }
}
