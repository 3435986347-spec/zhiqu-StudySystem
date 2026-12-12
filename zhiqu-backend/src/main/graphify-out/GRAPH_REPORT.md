# Graph Report - main  (2026-11-28)

## Corpus Check
- 467 files · ~242,813 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 26 file(s) not represented in the graph (top: .woff2 20, .css 4, (none) 1)

## Summary
- 6555 nodes · 18993 edges · 267 communities (162 shown, 105 thin omitted)
- Extraction: 93% EXTRACTED · 7% INFERRED · 0% AMBIGUOUS · INFERRED: 1319 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- codemirror.js
- AiServiceImpl
- list
- Override
- constructor()
- knowledge-wiki.js
- com.baomidou.mybatisplus.core.mapper.BaseMapper
- AiWorkspaceServiceImpl
- org.springframework.stereotype.Component
- WikiToolAgent
- lombok.Data
- org.springframework.transaction.annotation.Transactional
- routines.js
- AgentRunContext
- AiModelConfig
- Result
- AiWorkspaceServiceImpl.java
- .streamChatInternal()
- .success()
- t()
- AiService
- AuthServiceImpl.java
- KnowledgeService
- zhiqu-ui.js
- AiServiceImpl.java
- WorkspaceProperties
- ai-assistant.js
- WorkspaceService
- wiki-cm.js
- LongTermMemoryStore
- 知识 Wiki
- org.springframework.web.bind.annotation.PostMapping
- KnowledgeServiceImpl
- AchievementServiceImpl.java
- RagIndexableUnit
- dt()
- GlobalExceptionHandler
- IdempotencyService
- zhiqu-api.js
- .run()
- ContextCandidateHydrator
- WorkspaceMode
- sendAiMessage()
- renderArtifacts()
- AiAgentTask
- .run()
- org.springframework.web.servlet.mvc.method.annotation.SseEmitter
- ie()
- 
- WorkspaceExecutor
- CodeWorkspaceAgent
- AiStreamAdapterSupport
- ReminderServiceImpl
- RuntimeFlagService
- RoutineServiceImpl
- BusinessException
- 左侧导航栏
- route()
- settings.js
- UnitContent
- jakarta.servlet.http.HttpServletRequest
- esc()
- SharedPlanServiceImpl
- SysUserMapper
- org.springframework.web.multipart.MultipartFile
- .createPatchSetInternal()
- TraceSteps
- .stream()
- KnowledgeImageService
- ke()
- RagIndexJobService.java
- org.springframework.context.annotation.Configuration
- RedisDistributedLockService
- HarnessController.java
- SensitiveCryptoService
- SharedPlanService
- admin.js
- AesGcmCipher
- AccessTokenService
- ArtifactFiles
- inDesktop()
- 全局侧栏导航
- Fn
- .submitFromExisting()
- AgentPlanDecision
- HarnessModelGateway
- KnowledgeVaultCodec
- 需要你决定 Panel
- move()
- IdempotentWriteAspect.java
- 任务页
- He()
- advance()
- Page Directory
- Page Directory
- te()
- JwtAuthenticationFilter
- StudyTask
- bootAiAssistant()
- facet()
- NormalizedStreamEvent
- endLine()
- flush()
- En
- RagIndexJob
- KnowledgeVaultService
- h()
- UserKnowledgeRevision
- DecisionPort
- forward()
- RuntimeIssue
- UserController
- PrivacyDataMigrationRunner
- app
- schema.sql
- 看板深色截图
- 看板浅色截图
- UploadPathResolver
- ProcessTimeZone.java
- DesktopLauncher
- rag
- INFORMATION SCHEMA.COLUMNS
- replace()
- scrollIntoView()
- pomoTick()
- hydrateNote()
- .analyzeFile()
- ClientIpResolver
- O
- DesktopDownloads
- LocalExpiringStore
- lineAt()
- recordPomodoro()
- DeadlockRetry
- renderMarkdown()
- KnowledgeVaultCodec.java
- RoutineService
- StudyRecordService
- .createSourceFromUpload()
- AnthropicFormat
- ProviderFailure
- WebResearchService
- StreamEnd
- mountWikiEditor()
- zu()
- DevicePushService
- ai
- V10 product privacy models.sql
- $e()
- CryptoKeyRotationRunner.java
- inlineDecorations()
- openTaskForm()
- RateLimitFilter
- StreamingContentFlusher
- PromptCacheMarks
- ai agent run
- V24 rag semantic index.sql
- Tn
- dt
- readingSegmentFor()
- DashboardController
- WorkspaceFolderDialog
- RagOperation
- AssistantTaskContext
- WebPageFetchProvider
- InMemoryTrafficMonitorService
- application.yml
- hikari
- ai message
- task reminder
- slashKeydown()
- wireTable()
- TavilySearchProvider
- KnowledgeImageValidator
- MemoryDraftRows
- Refusal
- V1 initial schema.sql
- White Line Spiral Mark
- manifest.json
- StartupSecretGuard
- ContextBudgeter
- SteerPort
- ConversationLockRegistry
- KnowledgeAttachmentPreview
- p
- layoutFor()
- KnowledgeImageController
- HarnessContext
- DevicePushServiceImpl
- QqBotNotificationChannel
- spring
- db-config
- sys user
- Charcoal Square with Centered Line
- renderDecision()
- statistics.js
- Texts
- VaultMarkdownLinks
- app
- mini.js
- configure()
- A
- Ir
- KnowledgeVaultController
- SharedPlanCategory
- ToolLoopContext
- redis
- flyway
- m
- j
- eachLine()
- Vditor()
- WikiPageTypes
- SharedPlanTaskTemplate
- web-fetch
- web-search
- V36 harness gateway.sql
- V5 study routines.sql
- K
- walk()
- CliRelease
- user feedback
- runtime issue
- 192×192 Squircle Icon
- ee
- Q
- StaleMutationException
- 知 App Icon
- V27 memory epoch and runtime
- V39 idempotency record.sql
- V44 private wiki attachments.sql
- V47 ai artifact file.sql
- V49 user ai memory item.sql
- service-worker.js

## God Nodes (most connected - your core abstractions)
1. `BusinessException` - 286 edges
2. `Result` - 225 edges
3. `AiServiceImpl` - 218 edges
4. `KnowledgeServiceImpl` - 128 edges
5. `AiWorkspaceServiceImpl` - 122 edges
6. `AiModelConfig` - 84 edges
7. `AgentRunContext` - 76 edges
8. `RagIndexJobService` - 72 edges
9. `SharedPlanServiceImpl` - 72 edges
10. `constructor()` - 71 edges

## Surprising Connections (you probably didn't know these)
- `paint()` --indirect_call--> `root()`  [INFERRED]
  resources/static/assets/settings.js → resources/static/assets/vendor/codemirror/codemirror.js
- `idx_ai_agent_run_status` --indexes--> `ai_agent_run`  [EXTRACTED]
  resources/db/migration/V43__shared_database.sql → resources/db/migration/V18__ai_notebook_agent_pipeline.sql
- `popMenu()` --indirect_call--> `once()`  [INFERRED]
  resources/static/assets/zhiqu-api.js → resources/static/assets/pages/admin.js
- `enterWikiCmEdit()` --indirect_call--> `renderMarkdown()`  [INFERRED]
  resources/static/assets/pages/knowledge-wiki.js → resources/static/assets/zhiqu-api.js
- `constructor()` --indirect_call--> `Ht()`  [INFERRED]
  resources/static/assets/vendor/codemirror/codemirror.js → resources/static/assets/vendor/katex/katex.min.js

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **落地页产品界面轮播** — resources_static_index_tour, resources_static_ai_assistant_page, resources_static_dashboard_page, resources_static_tasks_page, resources_static_knowledge_wiki_page [EXTRACTED 1.00]
- **番茄钟与专注记录** — resources_static_dashboard_pomodoro, resources_static_mini_page, resources_static_statistics_page, resources_static_statistics_trend [INFERRED 0.85]
- **共享计划审核与套用** — resources_static_shared_plan_admin_page, resources_static_shared_plans_page, resources_static_shared_plans_submissions, resources_static_tasks_page, resources_static_routines_page [EXTRACTED 1.00]
- **Squircle Icon Composition** — resources_static_assets_icons_icon_192_app_icon, resources_static_assets_icons_icon_192_squircle_field, resources_static_assets_icons_icon_192_unfurling_spiral, resources_static_assets_icons_icon_192_stippled_ray_fan [EXTRACTED 1.00]
- **Line Spiral Construction** — resources_static_assets_icons_icon_512_maskable_line_spiral, resources_static_assets_icons_icon_512_maskable_inner_hook, resources_static_assets_icons_icon_512_maskable_crosshatch_field, resources_static_assets_icons_icon_512_maskable_ray_fan [EXTRACTED 1.00]
- **Continuous Spiral Construction** — resources_static_assets_icons_icon_512_inner_spiral_hook, resources_static_assets_icons_icon_512_crosshatch_mesh, resources_static_assets_icons_icon_512_ray_fan [EXTRACTED 1.00]
- **Structured User Decision** — resources_static_assets_shots_ai_assistant_dark_decision_card, resources_static_assets_shots_ai_assistant_dark_question_which_implementation, resources_static_assets_shots_ai_assistant_dark_option_plan_a_recommended, resources_static_assets_shots_ai_assistant_dark_option_plan_b, resources_static_assets_shots_ai_assistant_dark_option_other_input, resources_static_assets_shots_ai_assistant_dark_decision_answered_progress, resources_static_assets_shots_ai_assistant_dark_btn_submit_answers [EXTRACTED 1.00]
- **Agent Run Step Sequence** — resources_static_assets_shots_ai_assistant_dark_step_search_materials, resources_static_assets_shots_ai_assistant_dark_step_ack_ok, resources_static_assets_shots_ai_assistant_dark_step_waiting_decision, resources_static_assets_shots_ai_assistant_dark_status_generating [EXTRACTED 1.00]
- **Composer Mode Toolbar** — resources_static_assets_shots_ai_assistant_dark_composer_attach, resources_static_assets_shots_ai_assistant_dark_workspace_mode_auto, resources_static_assets_shots_ai_assistant_dark_web_search_toggle, resources_static_assets_shots_ai_assistant_dark_thinking_effort_instant, resources_static_assets_shots_ai_assistant_dark_default_model_dropdown [EXTRACTED 1.00]
- **侧栏产品模块入口** — resources_static_assets_shots_ai_assistant_light_ai_assistant_nav_active, resources_static_assets_shots_ai_assistant_light_kanban_nav, resources_static_assets_shots_ai_assistant_light_tasks_nav, resources_static_assets_shots_ai_assistant_light_knowledge_wiki_nav [EXTRACTED 1.00]
- **实现方案三选一** — resources_static_assets_shots_ai_assistant_light_implementation_choice, resources_static_assets_shots_ai_assistant_light_scheme_a_recommended, resources_static_assets_shots_ai_assistant_light_scheme_b_alternate, resources_static_assets_shots_ai_assistant_light_other_freeform_answer [EXTRACTED 1.00]
- **输入区模型与工作区控制条** — resources_static_assets_shots_ai_assistant_light_composer_bar, resources_static_assets_shots_ai_assistant_light_workspace_auto_mode, resources_static_assets_shots_ai_assistant_light_thinking_instant, resources_static_assets_shots_ai_assistant_light_default_model_chip [EXTRACTED 1.00]
- **应用主导航** — resources_static_assets_shots_dashboard_dark_ai_assistant, resources_static_assets_shots_dashboard_dark_kanban, resources_static_assets_shots_dashboard_dark_tasks_page, resources_static_assets_shots_dashboard_dark_routines, resources_static_assets_shots_dashboard_dark_shared_plans, resources_static_assets_shots_dashboard_dark_wiki [EXTRACTED 1.00]
- **先看今天再看本周的主栏** — resources_static_assets_shots_dashboard_dark_today_first, resources_static_assets_shots_dashboard_dark_stat_cards, resources_static_assets_shots_dashboard_dark_week_strip, resources_static_assets_shots_dashboard_dark_today_agenda, resources_static_assets_shots_dashboard_dark_four_quadrants [EXTRACTED 1.00]
- **四象限优先级** — resources_static_assets_shots_dashboard_dark_priority_marks, resources_static_assets_shots_dashboard_dark_today_agenda, resources_static_assets_shots_dashboard_dark_four_quadrants [INFERRED 0.85]
- **应用主导航** — resources_static_assets_shots_dashboard_light_ai_assistant, resources_static_assets_shots_dashboard_light_kanban, resources_static_assets_shots_dashboard_light_tasks_page, resources_static_assets_shots_dashboard_light_routines, resources_static_assets_shots_dashboard_light_shared_plans, resources_static_assets_shots_dashboard_light_wiki [EXTRACTED 1.00]
- **先看今天再看本周的主栏** — resources_static_assets_shots_dashboard_light_today_first, resources_static_assets_shots_dashboard_light_stat_cards, resources_static_assets_shots_dashboard_light_week_strip, resources_static_assets_shots_dashboard_light_today_agenda, resources_static_assets_shots_dashboard_light_four_quadrants [EXTRACTED 1.00]
- **四象限优先级** — resources_static_assets_shots_dashboard_light_priority_marks, resources_static_assets_shots_dashboard_light_today_agenda, resources_static_assets_shots_dashboard_light_four_quadrants [INFERRED 0.85]
- **Dark Wiki Three-Column Layout** — resources_static_assets_shots_knowledge_wiki_dark_app_sidebar, resources_static_assets_shots_knowledge_wiki_dark_page_directory, resources_static_assets_shots_knowledge_wiki_dark_editor [EXTRACTED 1.00]
- **官网改版 Project Note** — resources_static_assets_shots_knowledge_wiki_dark_page_guanwang, resources_static_assets_shots_knowledge_wiki_dark_body_wikilinks, resources_static_assets_shots_knowledge_wiki_dark_milestone_table, resources_static_assets_shots_knowledge_wiki_dark_user_linzhou, resources_static_assets_shots_knowledge_wiki_dark_design_dept [EXTRACTED 1.00]
- **Six-Page Directory** — resources_static_assets_shots_knowledge_wiki_dark_page_directory, resources_static_assets_shots_knowledge_wiki_dark_page_guanwang, resources_static_assets_shots_knowledge_wiki_dark_page_q3_report, resources_static_assets_shots_knowledge_wiki_dark_page_user_interview, resources_static_assets_shots_knowledge_wiki_dark_page_index, resources_static_assets_shots_knowledge_wiki_dark_page_log, resources_static_assets_shots_knowledge_wiki_dark_page_wiki_rules [EXTRACTED 1.00]
- **Light Wiki Three-Column Layout** — resources_static_assets_shots_knowledge_wiki_light_app_sidebar, resources_static_assets_shots_knowledge_wiki_light_page_directory, resources_static_assets_shots_knowledge_wiki_light_editor [EXTRACTED 1.00]
- **官网改版 Project Note** — resources_static_assets_shots_knowledge_wiki_light_page_guanwang, resources_static_assets_shots_knowledge_wiki_light_body_wikilinks, resources_static_assets_shots_knowledge_wiki_light_milestone_table, resources_static_assets_shots_knowledge_wiki_light_user_linzhou, resources_static_assets_shots_knowledge_wiki_light_design_dept [EXTRACTED 1.00]
- **Six-Page Directory** — resources_static_assets_shots_knowledge_wiki_light_page_directory, resources_static_assets_shots_knowledge_wiki_light_page_guanwang, resources_static_assets_shots_knowledge_wiki_light_page_q3_report, resources_static_assets_shots_knowledge_wiki_light_page_user_interview, resources_static_assets_shots_knowledge_wiki_light_page_index, resources_static_assets_shots_knowledge_wiki_light_page_log, resources_static_assets_shots_knowledge_wiki_light_page_wiki_rules [EXTRACTED 1.00]
- **侧栏主导航** — resources_static_assets_shots_tasks_dark_nav_ai_assistant, resources_static_assets_shots_tasks_dark_nav_board, resources_static_assets_shots_tasks_dark_nav_tasks, resources_static_assets_shots_tasks_dark_nav_routines, resources_static_assets_shots_tasks_dark_nav_shared_plans, resources_static_assets_shots_tasks_dark_nav_wiki [EXTRACTED 1.00]
- **象限的四种取值** — resources_static_assets_shots_tasks_dark_quadrant_neither, resources_static_assets_shots_tasks_dark_quadrant_important, resources_static_assets_shots_tasks_dark_quadrant_urgent, resources_static_assets_shots_tasks_dark_quadrant_both [EXTRACTED 1.00]
- **任务页的查找与列表** — resources_static_assets_shots_tasks_dark_tasks_page, resources_static_assets_shots_tasks_dark_new_task, resources_static_assets_shots_tasks_dark_task_search, resources_static_assets_shots_tasks_dark_status_filters, resources_static_assets_shots_tasks_dark_more_filters, resources_static_assets_shots_tasks_dark_task_table [EXTRACTED 1.00]
- **四种象限组合** — resources_static_assets_shots_tasks_light_不重要不紧急, resources_static_assets_shots_tasks_light_重要不紧急, resources_static_assets_shots_tasks_light_紧急不重要, resources_static_assets_shots_tasks_light_重要且紧急 [EXTRACTED 1.00]
- **主导航** — resources_static_assets_shots_tasks_light_ai_助手, resources_static_assets_shots_tasks_light_看板, resources_static_assets_shots_tasks_light_任务导航, resources_static_assets_shots_tasks_light_例行计划, resources_static_assets_shots_tasks_light_参考计划, resources_static_assets_shots_tasks_light_知识_wiki [EXTRACTED 1.00]
- **任务行字段** — resources_static_assets_shots_tasks_light_标题, resources_static_assets_shots_tasks_light_象限, resources_static_assets_shots_tasks_light_优先级, resources_static_assets_shots_tasks_light_状态, resources_static_assets_shots_tasks_light_截止_提醒 [EXTRACTED 1.00]

## Communities (267 total, 105 thin omitted)

### Community 0 - "codemirror.js"
Cohesion: 0.01
Nodes (66): addChanges(), addComposition(), addMapping(), addSelection(), ah(), annotation(), apply(), baseTheme() (+58 more)

### Community 1 - "AiServiceImpl"
Cohesion: 0.05
Nodes (5): AiConversation, AiMessage, AiServiceImpl, ChatWriteContext, NonStreamChatSave

### Community 2 - "list"
Cohesion: 0.06
Nodes (8): BusinessClock, DateRange, TaskUpdateRequest, AssistantTaskReader, ReasoningEffort, ContextOptionKeys, MultiAgentOrchestrator, TaskPrivacyService

### Community 3 - "Override"
Cohesion: 0.04
Nodes (18): AgentPosition, AgentStageRunner, AnswerVerifierRunner, CodeAgentRunner, ContextResearcherRunner, FinalWriterRunner, MemoryCuratorRunner, OrchestratorRunner (+10 more)

### Community 4 - "constructor()"
Cohesion: 0.03
Nodes (107): accept(), addInfoPane(), addWindowListeners(), Ae(), ao(), applyEdits(), ba(), bu() (+99 more)

### Community 5 - "knowledge-wiki.js"
Cohesion: 0.07
Nodes (97): activateWikiTab(), activeWikiTab(), beginWikiSourceView(), bootKnowledge(), boots, captureWikiView(), caretAt(), chooseWikiImage() (+89 more)

### Community 6 - "com.baomidou.mybatisplus.core.mapper.BaseMapper"
Cohesion: 0.05
Nodes (34): AiArtifactFile, AppRuntimeFlag, HarnessDeviceGrant, HarnessSession, HarnessUsage, KnowledgeOperationLog, SharedPlanLike, SharedPlanReview (+26 more)

### Community 7 - "AiWorkspaceServiceImpl"
Cohesion: 0.06
Nodes (5): AiAgentArtifact, AiNotebook, PrivateUploadPathGuard, AiWorkspaceServiceImpl, TypeReference<LinkedHashMap<String, Object>>

### Community 8 - "org.springframework.stereotype.Component"
Cohesion: 0.06
Nodes (11): DeploymentProfiles, OutputLimits, GeminiGenerateContentAdapter, ModelStreamAdapter, ModelStreamAdapterFactory, OpenAiChatCompatibleAdapter, OpenAiResponsesAdapter, SenseNovaAdapter (+3 more)

### Community 9 - "WikiToolAgent"
Cohesion: 0.05
Nodes (14): Read, StudyPlanTool, ToolSchemas, WikiToolAgent, TypeReference<Map<String, Object>>, TypeReference<Map<String, Object>>, TypeReference<Map<String, Object>>, Steer (+6 more)

### Community 10 - "lombok.Data"
Cohesion: 0.08
Nodes (3): DevicePushToken, SysUser, UserAiConfig

### Community 11 - "org.springframework.transaction.annotation.Transactional"
Cohesion: 0.08
Nodes (8): RagIndexGeneration, RagSourceIndexState, RagIndexGenerationMapper, RagIndexJobMapper, RagSourceIndexStateMapper, RagAdminService, RagIndexJobService, FailureTransition

### Community 12 - "routines.js"
Cohesion: 0.05
Nodes (65): bootDashboard(), boots, dayReload, daysUntil(), drawPomo(), dueLabel(), populatePomoTasks(), renderDeadlines() (+57 more)

### Community 13 - "AgentRunContext"
Cohesion: 0.07
Nodes (5): AiAgentStep, AgentRunContext, AgentSseEvent, AgentTraceRecorder, RetrieverRunner

### Community 14 - "AiModelConfig"
Cohesion: 0.10
Nodes (5): AiModelConfig, ModelProviderClient, ToolTurnLimits, ToolTurnTruncatedException, AiCallResult

### Community 15 - "Result"
Cohesion: 0.08
Nodes (4): Result, AccessTokenController, AdminController, ReminderController

### Community 16 - "AiWorkspaceServiceImpl.java"
Cohesion: 0.07
Nodes (3): PasswordRules, RagBootstrapScheduler, SourceScopeResolver

### Community 17 - ".streamChatInternal()"
Cohesion: 0.04
Nodes (16): AiAgentRun, AgentPhase, COMMIT, POST_STREAM, PRE_STREAM, STREAM, AgentStageExecutor, Action (+8 more)

### Community 19 - "t()"
Cohesion: 0.04
Nodes (61): add(), addInner(), addRange(), adjust(), balance(), boundChange(), build(), compare() (+53 more)

### Community 20 - "AiService"
Cohesion: 0.05
Nodes (4): HarnessController, AdminGuard, AiService, HarnessSessionService

### Community 21 - "AuthServiceImpl.java"
Cohesion: 0.06
Nodes (9): AuthController, LoginRequest, RegisterRequest, LoginLog, LoginLogMapper, AuthCookies, JwtUtils, AuthService (+1 more)

### Community 23 - "zhiqu-ui.js"
Cohesion: 0.08
Nodes (55): apply(), applySideCollapsed(), armTip(), boot(), buildSidebar(), cachedUser(), closeMenu(), closePop() (+47 more)

### Community 24 - "AiServiceImpl.java"
Cohesion: 0.08
Nodes (11): AiAgentClaim, AiAgentEvidence, AiVerifierFinding, AiAgentClaimMapper, AiAgentEvidenceMapper, AgentBlackboardService, ClaimService, EvidenceService (+3 more)

### Community 25 - "WorkspaceProperties"
Cohesion: 0.05
Nodes (5): ArtifactSpaces, WorkspaceProperties, WorkspaceRegistry, Account, CodeTarget

### Community 26 - "ai-assistant.js"
Cohesion: 0.06
Nodes (48): aiEmptyState(), applyChatScroll(), bindChatScroll(), bindTraceToggles(), boots, chatAtBottom(), compactKey(), composerPrefKey() (+40 more)

### Community 27 - "WorkspaceService"
Cohesion: 0.09
Nodes (19): WorkspaceGuard, Reason, EMPTY, EXTENSION_NOT_ALLOWED, NOT_REGULAR_FILE, OK, OUTSIDE_ROOT, PARENT_NOT_FOUND (+11 more)

### Community 28 - "wiki-cm.js"
Cohesion: 0.04
Nodes (17): BLOCK_MARGINS, CURSOR_BLINK_MS, docTexts, FORMAT_KEYS, hide, highlight, LAYOUT_SIZES, layoutCache (+9 more)

### Community 29 - "LongTermMemoryStore"
Cohesion: 0.10
Nodes (8): UserAiMemory, UserAiMemoryItem, UserAiMemoryItemMapper, UserAiMemoryMapper, LongTermMemoryStore, Budgeted, Change, Item

### Community 30 - "知识 Wiki"
Cohesion: 0.06
Nodes (52): 账号管理, 成就旧地址, 运行状态, 监管后台, RAG 语义检索, 近15分钟请求量, 产物, 回到最新内容 (+44 more)

### Community 31 - "org.springframework.web.bind.annotation.PostMapping"
Cohesion: 0.10
Nodes (7): AchievementController, AiRunController, DesktopDownloadController, RuntimeIssueController, SecurityUtils, SseHeartbeats, Beat

### Community 33 - "AchievementServiceImpl.java"
Cohesion: 0.08
Nodes (14): StudyStatisticsVO, AchievementDef, StudyRecord, StudyRoutineCheckin, UserAchievement, AchievementDefMapper, StudyRecordMapper, StudyRoutineCheckinMapper (+6 more)

### Community 34 - "RagIndexableUnit"
Cohesion: 0.10
Nodes (7): RagIndexableUnit, RagContentHashService, RagUnitRegistry, IndexableUnitSnapshot, ReconcileReport, UnitContentProvider, UnitContentResolver

### Community 35 - "dt()"
Cohesion: 0.05
Nodes (50): $a(), addDelimiter(), addElement(), after(), append(), before(), bidiSpans(), $c() (+42 more)

### Community 36 - "GlobalExceptionHandler"
Cohesion: 0.08
Nodes (3): GlobalExceptionHandler, RequestInProgressException, RuntimeIssueService

### Community 37 - "IdempotencyService"
Cohesion: 0.07
Nodes (5): StudyTaskController, TaskCreateRequest, IdempotencyService, ReminderPlanService, StudyTaskService

### Community 38 - "zhiqu-api.js"
Cohesion: 0.07
Nodes (33): applyServerClock(), askNotifyPermission(), businessNowText(), checkDueReminders(), checkDueRemindersNow(), chime(), currentReminderChannel(), desktopBridge() (+25 more)

### Community 39 - ".run()"
Cohesion: 0.09
Nodes (7): JsCodeAgent, TypeReference<Map<String, Object>>, Channel, HostGone, TypeReference<List<Map<String, Object>>>, Background, Snapshot

### Community 40 - "ContextCandidateHydrator"
Cohesion: 0.09
Nodes (7): CandidateKeys, ContextCandidateHydrator, Snippet, RagMetricsService, RagRetriever, RetrievalResult, ScopeSelection

### Community 41 - "WorkspaceMode"
Cohesion: 0.10
Nodes (9): WorkspaceController, WorkspaceAccess, WorkspaceMode, EXEC, OFF, READ, WRITE, WorkspaceSettingsStore (+1 more)

### Community 42 - "sendAiMessage()"
Cohesion: 0.14
Nodes (45): beginTurn(), canSteer(), clearDecision(), clearPendingSend(), clearRunningTurn(), clearSentDesktopDraft(), currentTurn(), endTurn() (+37 more)

### Community 43 - "renderArtifacts()"
Cohesion: 0.09
Nodes (43): advancePlanModalQueue(), artifactActionsHtml(), artifactContent(), artifactDetailsHtml(), artifactItemTitles(), artifactStatusLabel(), artifactTextPreview(), artifactTypeLabel() (+35 more)

### Community 44 - "AiAgentTask"
Cohesion: 0.11
Nodes (6): AiAgentTask, AgentTaskExecutor, AgentTaskGraphService, AgentTaskGraphServiceImpl, MultiAgentOrchestratorImpl, NodeSpec

### Community 45 - ".run()"
Cohesion: 0.07
Nodes (8): ChatImageAttachments, Built, LoadedImage, CodeContextPrompt, RetrievalPresentation, SearchResult, WikiExecutionPrompt, ReplyCapReached

### Community 46 - "org.springframework.web.servlet.mvc.method.annotation.SseEmitter"
Cohesion: 0.10
Nodes (10): RunChannel, SharedPlanEventService, ChatRunHub, Attach, FINISHED, GONE, LIVE, Frame (+2 more)

### Community 47 - "ie()"
Cohesion: 0.06
Nodes (42): Ai(), au(), baseDirAt(), bidiIn(), bidiSpansAt(), charCategorizer(), coordsAt(), coordsForChar() (+34 more)

### Community 48 - ""
Cohesion: 0.06
Nodes (25): themeClasses(), x(), P(), _, Br(), $e(), Er(), w() (+17 more)

### Community 49 - "WorkspaceExecutor"
Cohesion: 0.12
Nodes (8): HostedShellGate, WorkspaceExecutor, CappedOutput, Capture, ExecResult, Launch, SandboxRequest, ShellStart

### Community 50 - "CodeWorkspaceAgent"
Cohesion: 0.10
Nodes (7): CodeLoopBudget, CodeWorkspaceAgent, LoopState, JsCodeAgent.RemoteTools, Result, ContextBudget, RemoteTools

### Community 51 - "AiStreamAdapterSupport"
Cohesion: 0.09
Nodes (5): AiStreamAdapterSupport, SseHandler, AnthropicMessagesAdapter, ModelStreamRequest, ModelStreamResult

### Community 52 - "ReminderServiceImpl"
Cohesion: 0.12
Nodes (6): TaskReminder, UserReminderSetting, TaskReminderMapper, ReminderServiceImpl, ReminderLine, NotificationChannel

### Community 53 - "RuntimeFlagService"
Cohesion: 0.10
Nodes (8): RagClient, RagProperties, RuntimeFlagService, Snapshot, WorkerMode, NORMAL, OFF, REBUILD_ONLY

### Community 55 - "BusinessException"
Cohesion: 0.14
Nodes (3): BusinessException, VersionConflictException, UserKnowledgePage

### Community 56 - "左侧导航栏"
Cohesion: 0.06
Nodes (33): AI 助手, 不重要不紧急, 任务列表页, 任务, 任务表, 优先级, 低、中、高, 例行计划 (+25 more)

### Community 57 - "route()"
Cohesion: 0.09
Nodes (37): adoptNewToken(), $all(), announceLogout(), announceNewToken(), bootIndex(), borrowToken(), finish(), onReply() (+29 more)

### Community 58 - "settings.js"
Cohesion: 0.09
Nodes (29): achievementCard(), bindCli(), check(), paintTokens(), bindModels(), editModel(), loadModels(), stopEditing() (+21 more)

### Community 59 - "UnitContent"
Cohesion: 0.09
Nodes (9): CanonicalText, RagNamespace, RagUnitChunker, Chunk, UnitContent, Outcome, GONE, OK (+1 more)

### Community 60 - "jakarta.servlet.http.HttpServletRequest"
Cohesion: 0.12
Nodes (4): LocalRequest, TrafficMonitorFilter, WorkspaceDefaultLocalFilter, TrafficMonitorService

### Community 61 - "esc()"
Cohesion: 0.08
Nodes (29): askConfirm(), askText(), attachmentPreviewHtml(), canvasPreviewHtml(), desktopArchOf(), desktopDownloadHtml(), desktopOsOf(), desktopSize() (+21 more)

### Community 62 - "SharedPlanServiceImpl"
Cohesion: 0.14
Nodes (3): SharedPlanTemplate, SharedPlanTemplateMapper, SharedPlanServiceImpl

### Community 63 - "SysUserMapper"
Cohesion: 0.12
Nodes (7): SysUserMapper, AdminGuardImpl, UserServiceImpl, AvatarImageType, JPEG, PNG, WEBP

### Community 65 - ".createPatchSetInternal()"
Cohesion: 0.11
Nodes (4): MarkdownCanonicalizer, KnowledgePatchSet, WikiDrafts, Body

### Community 66 - "TraceSteps"
Cohesion: 0.15
Nodes (3): DesktopTurnFiles, Parsed, TraceSteps

### Community 67 - ".stream()"
Cohesion: 0.11
Nodes (4): ToolStreamAccumulator, Call, Listener, ReasoningHistory

### Community 68 - "KnowledgeImageService"
Cohesion: 0.15
Nodes (7): KnowledgeAttachmentController, KnowledgeAttachment, KnowledgeImageService, AttachmentData, AttachmentRecord, ImageData, ImageRecord

### Community 69 - "ke()"
Cohesion: 0.08
Nodes (31): bf(), Cf(), Cn(), combine(), Dm(), Em(), Fe(), flushIOSKey() (+23 more)

### Community 70 - "RagIndexJobService.java"
Cohesion: 0.11
Nodes (7): AiNotebookSource, AiSourceChunk, RagUnitChunk, AiNotebookSourceMapper, AiSourceChunkMapper, RagUnitChunkMapper, NotebookSourceContentProvider

### Community 71 - "org.springframework.context.annotation.Configuration"
Cohesion: 0.11
Nodes (5): CorsConfig, MyBatisPlusConfig, MetaObjectHandler, SchedulingConfig, DesktopConfig

### Community 72 - "RedisDistributedLockService"
Cohesion: 0.11
Nodes (5): ReminderScheduler, RedisDistributedLockService, LockHandle, ScheduledJobClaims, ReminderService

### Community 74 - "SensitiveCryptoService"
Cohesion: 0.14
Nodes (4): DecryptFailedException, WikiPageContentProvider, CryptoKeyCanary, SensitiveCryptoService

### Community 76 - "admin.js"
Cohesion: 0.12
Nodes (25): accountQuery, accountRow(), adminMetrics(), bootAccountAdmin(), bootAdmin(), bootAdminIssues(), bootAdminRag(), bootFeedbackAdmin() (+17 more)

### Community 77 - "AesGcmCipher"
Cohesion: 0.12
Nodes (11): AesGcmCipher, AesDecryptException, CryptoKeyRotation, CellResult, Outcome, ALREADY_NEW, EMPTY, PLAINTEXT (+3 more)

### Community 78 - "AccessTokenService"
Cohesion: 0.14
Nodes (4): UserAccessToken, AccessTokenService, Issued, DeviceLoginService

### Community 79 - "ArtifactFiles"
Cohesion: 0.14
Nodes (6): ArtifactFiles, Generated, SimpleFileVisitor<>, Stamp, SimpleFileVisitor<>, SimpleFileVisitor<>

### Community 80 - "inDesktop()"
Cohesion: 0.14
Nodes (28): applyWorkspace(), chooseEffort(), chooseTier(), closeWorkspaceMenu(), codeModeOn(), inDesktop(), loadDesktopWorkspace(), loadWorkspace() (+20 more)

### Community 81 - "全局侧栏导航"
Cohesion: 0.08
Nodes (26): AI 助手浅色主题产品截图, AI 助手导航项（当前选中）, 对话消息流与步骤轨迹, 底部消息输入区（Composer）, 默认模型选择, 正在生成… 流式状态, 全局侧栏导航, 采用哪种实现？ (+18 more)

### Community 85 - "HarnessModelGateway"
Cohesion: 0.13
Nodes (4): HarnessModelGateway, ClientGone, Forwarder, Sink

### Community 86 - "KnowledgeVaultCodec"
Cohesion: 0.17
Nodes (5): KnowledgeVaultCodec, Archive, ExportNote, Note, PathIndex

### Community 87 - "需要你决定 Panel"
Cohesion: 0.09
Nodes (25): 知趣·象限 Sidebar, 开始做, 提交答案, 普通聊天 (未选择 Notebook), Composer Attachment, 已答 0 / 2 题, 需要你决定 Panel, 默认模型 (+17 more)

### Community 88 - "move()"
Cohesion: 0.13
Nodes (27): atLastNode(), child(), childAfter(), childBefore(), cursor(), enter(), enterChild(), enterUnfinishedNodesBefore() (+19 more)

### Community 90 - "任务页"
Cohesion: 0.10
Nodes (24): 知趣·象限, 截止 / 提醒, 筛选, AI 助手, 看板, 例行计划, 参考计划, 任务 (+16 more)

### Community 91 - "He()"
Cohesion: 0.09
Nodes (26): [A.Blockquote](), applyTransaction(), ATXHeading(), Cc(), Ec(), El(), He(), HorizontalRule() (+18 more)

### Community 92 - "advance()"
Cohesion: 0.10
Nodes (26): addChunk(), addGaps(), addLeafElement(), addNode(), advance(), complete(), en(), endLeaf() (+18 more)

### Community 93 - "Page Directory"
Cohesion: 0.11
Nodes (23): 知趣·象限 Sidebar, Body Wikilinks, 设计部, Note Editor, Formatting Toolbar, Wiki Header Actions, 里程碑 Table, 知识 Wiki Nav Item (+15 more)

### Community 94 - "Page Directory"
Cohesion: 0.11
Nodes (23): 知趣·象限 Sidebar, Body Wikilinks, 设计部, Note Editor, Formatting Toolbar, Wiki Header Actions, 里程碑 Table, 知识 Wiki Nav Item (+15 more)

### Community 95 - "te()"
Cohesion: 0.10
Nodes (25): bo(), cl(), Fd(), findRegions(), fl(), fp(), gc(), gh() (+17 more)

### Community 96 - "JwtAuthenticationFilter"
Cohesion: 0.11
Nodes (3): SecurityConfig, JwtAuthenticationFilter, HarnessPaths

### Community 98 - "bootAiAssistant()"
Cohesion: 0.14
Nodes (24): addPendingSource(), bindAiDropZone(), bindTurnLifecycle(), bootAiAssistant(), chatDraftKey(), chooseAiFiles(), clearPendingSources(), clearUsedPendingSources() (+16 more)

### Community 99 - "facet()"
Cohesion: 0.10
Nodes (24): bh(), Bs(), changeByRange(), changes(), dynamicSlot(), facet(), field(), flatten() (+16 more)

### Community 101 - "endLine()"
Cohesion: 0.11
Nodes (23): addBlock(), addBlockWidget(), addBreak(), addInlineWidget(), addLine(), addLineDeco(), addLineStart(), addLineStartIfNotCovered() (+15 more)

### Community 102 - "flush()"
Cohesion: 0.10
Nodes (23): Ci(), clear(), clearDelayedAndroidKey(), delayAndroidKey(), er(), flush(), flushSoon(), forceFlush() (+15 more)

### Community 105 - "KnowledgeVaultService"
Cohesion: 0.23
Nodes (3): KnowledgeVaultService, ImportPlan, Prepared

### Community 106 - "h()"
Cohesion: 0.12
Nodes (22): chunkEnd(), compose(), composeDesc(), filter(), ft(), join(), length(), Ls() (+14 more)

### Community 108 - "DecisionPort"
Cohesion: 0.18
Nodes (3): DecisionPort, Batch, Result

### Community 109 - "forward()"
Cohesion: 0.12
Nodes (21): addActive(), an(), bl(), ch(), countIndent(), Cs(), forward(), forward2() (+13 more)

### Community 110 - "RuntimeIssue"
Cohesion: 0.17
Nodes (8): FeedbackRequest, RuntimeIssueRequest, RuntimeIssue, UserFeedback, RuntimeIssueMapper, UserFeedbackMapper, FeedbackService, FeedbackServiceImpl

### Community 112 - "PrivacyDataMigrationRunner"
Cohesion: 0.14
Nodes (4): AiModelConfigMapper, UserAiConfigMapper, PrivacyDataMigrationRunner, InterruptedWorkRecovery

### Community 113 - "app"
Cohesion: 0.10
Nodes (19): app, desktop-downloads-dir, private-upload-dir, upload-dir, workspace, import, name, rollingpolicy (+11 more)

### Community 114 - "schema.sql"
Cohesion: 0.21
Nodes (19): achievement_def, idx_record_user_date, idx_runtime_issue_source_created, idx_runtime_issue_status_created, idx_task_deadline, idx_task_reminder_due, idx_task_reminder_task, idx_task_user_quadrant (+11 more)

### Community 115 - "看板深色截图"
Cohesion: 0.18
Nodes (19): 新增任务, AI 助手, 让 AI 排一下今天, 知趣, 临近截止, 四象限, 看板, 林舟 (+11 more)

### Community 116 - "看板浅色截图"
Cohesion: 0.18
Nodes (19): 新增任务, AI 助手, 让 AI 排一下今天, 知趣·象限, 临近截止, 四象限, 看板, 林舟 (+11 more)

### Community 119 - "DesktopLauncher"
Cohesion: 0.15
Nodes (4): BrowserOpener, Platform, DesktopLauncher, DockPresence

### Community 120 - "rag"
Cohesion: 0.11
Nodes (19): rag, base-url, candidate-k, connect-timeout-ms, dual-delete-window, enabled, fallback-enabled, final-k (+11 more)

### Community 121 - "INFORMATION SCHEMA.COLUMNS"
Cohesion: 0.11
Nodes (14): zhiqu_add_column_if_missing(), zhiqu_add_index_if_missing(), zhiqu_add_column_if_missing(), zhiqu_add_index_if_missing(), zhiqu_add_column_if_missing(), zhiqu_add_index_if_missing(), zhiqu_add_column_if_missing(), zhiqu_add_index_if_missing() (+6 more)

### Community 122 - "replace()"
Cohesion: 0.15
Nodes (19): attempt(), applyChanges(), balanced(), ca(), childString(), decompose(), decomposeLeft(), decomposeRight() (+11 more)

### Community 123 - "scrollIntoView()"
Cohesion: 0.11
Nodes (19): emit(), eu(), Fr(), ga(), getCompositionContext(), Ic(), jr(), ma() (+11 more)

### Community 124 - "pomoTick()"
Cohesion: 0.15
Nodes (18): addDays(), businessDate(), changePomo(), finishPomo(), markPomoRecorded(), markPomoTitle(), pomoClock(), pomoEndText() (+10 more)

### Community 125 - "hydrateNote()"
Cohesion: 0.15
Nodes (17): cachedPrivateImage(), hydrateAttachment(), hydrateEmbedChildren(), hydrateNote(), hydratePrivateMedia(), katexReady(), keepPrivateImage(), loadKatex() (+9 more)

### Community 127 - "ClientIpResolver"
Cohesion: 0.22
Nodes (4): FeedbackController, ClientIpResolver, RuntimeIssueServiceImpl, PrivacySanitizer

### Community 129 - "DesktopDownloads"
Cohesion: 0.17
Nodes (5): DesktopDownloads, Installer, Platform, MACOS, WINDOWS

### Community 130 - "LocalExpiringStore"
Cohesion: 0.18
Nodes (3): LocalRateWindows, LocalExpiringStore, Entry

### Community 131 - "lineAt()"
Cohesion: 0.15
Nodes (17): baseIndent(), baseIndentFor(), blockAt(), column(), countColumn(), Dd(), forEachLine(), heightMetrics() (+9 more)

### Community 132 - "recordPomodoro()"
Cohesion: 0.20
Nodes (17): catchUpPomodoros(), d10(), dropPomodoro(), flushDeniedNotice(), flushPomodoros(), pendingPomodoros(), pomoOwner(), postPomodoro() (+9 more)

### Community 134 - "renderMarkdown()"
Cohesion: 0.19
Nodes (13): codeTokens(), highlightCode(), mathBlockHtml(), renderMarkdown(), closeBlocks(), closeList(), closeLists(), flushQuote() (+5 more)

### Community 137 - "StudyRecordService"
Cohesion: 0.20
Nodes (3): StudyRecordController, StudyRecordCreateRequest, StudyRecordService

### Community 141 - "WebResearchService"
Cohesion: 0.24
Nodes (4): SearchPlanner, WebResearchService, Research, WebSearchProvider

### Community 142 - "StreamEnd"
Cohesion: 0.17
Nodes (3): StreamCutOff, StreamEnd, ModelCallException

### Community 143 - "mountWikiEditor()"
Cohesion: 0.13
Nodes (15): ad(), id(), td(), blockMath(), blockPreviews(), livePreview(), mathLoader(), mountWikiEditor() (+7 more)

### Community 144 - "zu()"
Cohesion: 0.15
Nodes (14): cu(), _d(), ensureLineGaps(), forRange(), gapSize(), ih(), moveToLineBoundary(), oa() (+6 more)

### Community 146 - "ai"
Cohesion: 0.14
Nodes (14): anthropic-version, code-agent, harness-reasoning, harness-temperature, system-api-key, system-api-url, system-default-enabled, system-display-name (+6 more)

### Community 147 - "V10 product privacy models.sql"
Cohesion: 0.22
Nodes (12): ai_model_config, device_push_token, shared_plan_review, shared_plan_routine_template, shared_plan_task_template, shared_plan_template, idx_shared_plan_category_name, idx_shared_plan_like_user (+4 more)

### Community 148 - "$e()"
Cohesion: 0.20
Nodes (14): $e(), ef(), fh(), findChild(), _h(), je(), jh(), kp() (+6 more)

### Community 150 - "inlineDecorations()"
Cohesion: 0.17
Nodes (13): blockMathDecorations(), codeSpans(), displayMathRanges(), inlineDecorations(), inlineMathRanges(), line(), mark(), mathReady() (+5 more)

### Community 151 - "openTaskForm()"
Cohesion: 0.17
Nodes (7): currentRemind(), keepDraft(), openTaskForm(), taskFormHtml(), dt(), taskFormPayload(), toLocalInput()

### Community 152 - "RateLimitFilter"
Cohesion: 0.26
Nodes (3): RateLimitFilter, Limit, RedisRateLimiter

### Community 153 - "StreamingContentFlusher"
Cohesion: 0.21
Nodes (3): StreamingContentFlusher, Clock, Writer

### Community 155 - "ai agent run"
Cohesion: 0.39
Nodes (10): ai_agent_artifact, ai_agent_run, ai_agent_step, ai_notebook, ai_notebook_source, ai_source_chunk, ai_agent_claim, ai_agent_evidence (+2 more)

### Community 156 - "V24 rag semantic index.sql"
Cohesion: 0.20
Nodes (8): rag_index_generation, rag_index_job, rag_source_index_state, idx_rag_job_lease, idx_rag_job_protocol_claim, rag_indexable_unit, rag_unit_chunk, uk_rag_source_state_unit

### Community 159 - "readingSegmentFor()"
Cohesion: 0.24
Nodes (12): anchorFromCaret(), attr(), breaksSegment(), caretAtPoint(), isBlock(), isOpaque(), isTaskRow(), readingAnchor() (+4 more)

### Community 162 - "RagOperation"
Cohesion: 0.18
Nodes (9): RagOperation, DELETE_GENERATION, DELETE_NOTEBOOK, DELETE_SCOPE, DELETE_SOURCE, DELETE_UNIT, REBUILD_GENERATION, RECONCILE_UNITS (+1 more)

### Community 166 - "application.yml"
Cohesion: 0.18
Nodes (10): enabled, mime-types, min-response-size, jwt, expiration, remember-expiration, secret, server (+2 more)

### Community 167 - "hikari"
Cohesion: 0.18
Nodes (11): driver-class-name, hikari, password, url, username, connection-timeout, idle-timeout, max-lifetime (+3 more)

### Community 168 - "ai message"
Cohesion: 0.20
Nodes (8): idx_ai_message_status_request, crypto_canary, idx_ai_agent_run_status, idx_ai_message_status, scheduled_job_claim, ai_conversation, ai_message, user_ai_memory

### Community 169 - "task reminder"
Cohesion: 0.22
Nodes (8): task_reminder, user_reminder_setting, zhiqu_add_column_if_missing(), zhiqu_add_index_if_missing(), idx_task_reminder_due, idx_task_reminder_task, task_reminder, user_reminder_setting

### Community 170 - "slashKeydown()"
Cohesion: 0.27
Nodes (11): acceptSlash(), bindSlash(), closeSlashMenu(), completeSlash(), moveSlash(), paintSlashMenu(), setDraftText(), slashDef() (+3 more)

### Community 171 - "wireTable()"
Cohesion: 0.20
Nodes (11): caretTo(), cellsOf(), paint(), placeKeepingPointer(), scrollerOf(), tableCellOffset(), tableCellRange(), tableCellSource() (+3 more)

### Community 173 - "KnowledgeImageValidator"
Cohesion: 0.51
Nodes (3): KnowledgeImageValidator, Chunk, Dimensions

### Community 175 - "Refusal"
Cohesion: 0.20
Nodes (10): Check, Refusal, ABSOLUTE_PATH, COMMAND_NOT_ALLOWED, EMPTY, INLINE_CODE, NULL_ARG, OK (+2 more)

### Community 176 - "V1 initial schema.sql"
Cohesion: 0.40
Nodes (9): achievement_def, idx_record_user_date, idx_task_deadline, idx_task_user_quadrant, study_record, study_task, sys_user, user_achievement (+1 more)

### Community 177 - "White Line Spiral Mark"
Cohesion: 0.27
Nodes (8): Crosshatched Spiral Mesh, Near-Black Flat Ground, Expanding Spiral, Solid Inner Spiral Hook, Upper-Right Ray Fan, Monochrome Spiral Icon, Rounded-Square Canvas, White Line Spiral Mark

### Community 178 - "manifest.json"
Cohesion: 0.20
Nodes (9): background_color, description, display, icons, name, scope, short_name, start_url (+1 more)

### Community 179 - "StartupSecretGuard"
Cohesion: 0.31
Nodes (6): StartupSecretGuard, Verdict, BLANK, OK, PLACEHOLDER, SHIPPED_DEFAULT

### Community 185 - "layoutFor()"
Cohesion: 0.22
Nodes (9): docText(), duplicateTitleLine(), gapBetween(), indentOf(), layoutFor(), layoutLines(), lineKind(), startCursor() (+1 more)

### Community 193 - "spring"
Cohesion: 0.25
Nodes (8): name, max-file-size, max-request-size, multipart, spring, application, data, servlet

### Community 194 - "db-config"
Cohesion: 0.25
Nodes (8): map-underscore-to-camel-case, logic-delete-field, logic-delete-value, logic-not-delete-value, db-config, mybatis-plus, configuration, global-config

### Community 195 - "sys user"
Cohesion: 0.54
Nodes (6): user_knowledge_page, user_knowledge_revision, knowledge_operation_log, knowledge_page_link, knowledge_patch_set, knowledge_source

### Community 196 - "Charcoal Square with Centered Line"
Cohesion: 0.32
Nodes (6): Opaque Charcoal Ground, Charcoal Square with Centered Line Spiral, Crosshatched Density Field, Inner Spiral Hook, White Line Spiral, Upper-Right Ray Fan

### Community 197 - "renderDecision()"
Cohesion: 0.39
Nodes (8): bindDecisionPanel(), createDecisionView(), currentDecision(), decisionComplete(), decisionPayload(), receiveDecision(), renderDecision(), submitDecision()

### Community 198 - "statistics.js"
Cohesion: 0.39
Nodes (6): boots, bootStatistics(), highlightStatTab(), legendHtml(), paintTrend(), renderQuadrantDonut()

### Community 201 - "app"
Cohesion: 0.29
Nodes (7): app, cookie, crypto, desktop-downloads-dir, upload-dir, secure, master-key

### Community 202 - "mini.js"
Cohesion: 0.38
Nodes (5): bootMini(), boots, dayReload, drawMini(), wireMini()

### Community 203 - "configure()"
Cohesion: 0.29
Nodes (7): configure(), ho(), Ki(), ps(), qd(), Xo(), Zi()

### Community 209 - "redis"
Cohesion: 0.33
Nodes (6): redis, database, host, password, port, timeout

### Community 210 - "flyway"
Cohesion: 0.33
Nodes (6): baseline-description, baseline-on-migrate, baseline-version, enabled, locations, flyway

### Community 213 - "eachLine()"
Cohesion: 0.40
Nodes (6): eachLine(), sourceAnchorAt(), sourcePosition(), tableRanges(), taskMarkerPositions(), visibleText()

### Community 217 - "web-fetch"
Cohesion: 0.40
Nodes (5): web-fetch, block-private-network, max-content-chars, max-pages, timeout-ms

### Community 218 - "web-search"
Cohesion: 0.40
Nodes (5): web-search, api-key, endpoint, max-results, provider

### Community 219 - "V36 harness gateway.sql"
Cohesion: 0.40
Nodes (4): harness_device_grant, harness_session, harness_usage, user_access_token

### Community 220 - "V5 study routines.sql"
Cohesion: 0.70
Nodes (4): idx_routine_checkin_user_date, idx_study_routine_active, study_routine, study_routine_checkin

### Community 222 - "walk()"
Cohesion: 0.70
Nodes (5): htmlToMarkdown(), indentBlock(), isTaskBlock(), prevBlock(), walk()

### Community 224 - "user feedback"
Cohesion: 0.83
Nodes (3): idx_user_feedback_status_created, idx_user_feedback_user_created, user_feedback

### Community 225 - "runtime issue"
Cohesion: 0.83
Nodes (3): idx_runtime_issue_source_created, idx_runtime_issue_status_created, runtime_issue

### Community 226 - "192×192 Squircle Icon"
Cohesion: 0.67
Nodes (3): 192×192 Squircle Icon, Fading Stippled Ray Fan, Unfurling Spiral Coil

## Ambiguous Edges - Review These
- `代码工作区档位` → `系统沙箱`  [AMBIGUOUS]
  resources/static/index.html · relation: conceptually_related_to
- `状态` → `截止 / 提醒`  [AMBIGUOUS]
  resources/static/assets/shots/tasks-dark.webp · relation: conceptually_related_to
- `进行中` → `红色截止时间`  [AMBIGUOUS]
  resources/static/assets/shots/tasks-light.webp · relation: conceptually_related_to

## Knowledge Gaps
- **154 isolated node(s):** `OK`, `BLANK`, `PLACEHOLDER`, `SHIPPED_DEFAULT`, `DELETE_SOURCE` (+149 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1134 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **105 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `BusinessException` connect `BusinessException` to `AiServiceImpl`, `list`, `DeadlockRetry`, `AiWorkspaceServiceImpl`, `org.springframework.stereotype.Component`, `WikiToolAgent`, `lombok.Data`, `org.springframework.transaction.annotation.Transactional`, `ProviderFailure`, `WebResearchService`, `AiModelConfig`, `Result`, `AiWorkspaceServiceImpl.java`, `StreamEnd`, `.success()`, `.streamChatInternal()`, `AiService`, `AgentRunContext`, `AuthServiceImpl.java`, `AiServiceImpl.java`, `WorkspaceService`, `LongTermMemoryStore`, `org.springframework.web.bind.annotation.PostMapping`, `KnowledgeServiceImpl`, `GlobalExceptionHandler`, `WebPageFetchProvider`, `IdempotencyService`, `.run()`, `ContextCandidateHydrator`, `WorkspaceMode`, `KnowledgeVaultCodec.java`, `TavilySearchProvider`, `.run()`, `org.springframework.web.servlet.mvc.method.annotation.SseEmitter`, `KnowledgeImageValidator`, `WorkspaceExecutor`, `AiStreamAdapterSupport`, `ReminderServiceImpl`, `RuntimeFlagService`, `RoutineServiceImpl`, `.createSourceFromUpload()`, `IdempotencyService.java`, `DevicePushServiceImpl`, `SharedPlanServiceImpl`, `org.springframework.web.multipart.MultipartFile`, `.createPatchSetInternal()`, `TraceSteps`, `.stream()`, `SysUserMapper`, `KnowledgeImageService`, `RagIndexJobService.java`, `QqBotNotificationChannel`, `HarnessController.java`, `SensitiveCryptoService`, `AccessTokenService`, `.submitFromExisting()`, `HarnessModelGateway`, `KnowledgeVaultCodec`, `StudyTask`, `NormalizedStreamEvent`, `KnowledgeVaultService`, `UserKnowledgeRevision`, `DecisionPort`, `RuntimeIssue`, `.analyzeFile()`, `ClientIpResolver`?**
  _High betweenness centrality (0.089) - this node is a cross-community bridge._
- **What connects `OK`, `BLANK`, `PLACEHOLDER` to the rest of the system?**
  _154 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `codemirror.js` be split into smaller, more focused modules?**
  _Cohesion score 0.007239912872108702 - nodes in this community are weakly interconnected._
- **Why does `os()` connect `codemirror.js` to `esc()`?**
  _High betweenness centrality (0.026) - this node is a cross-community bridge._
- **Should `AiServiceImpl` be split into smaller, more focused modules?**
  _Cohesion score 0.047910295616717634 - nodes in this community are weakly interconnected._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `代码工作区档位` and `系统沙箱`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._
- **What is the exact relationship between `状态` and `截止 / 提醒`?**
  _Edge tagged AMBIGUOUS (relation: conceptually_related_to) - confidence is low._