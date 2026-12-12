# Graph Report - zhiqu-cli  (2026-11-28)

## Corpus Check
- 164 files · ~175,304 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 1735 nodes · 5607 edges · 95 communities (72 shown, 23 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 140 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- .search()
- work-state.test.js
- agent.js
- subagents.test.js
- review.js
- ref node assert
- steps.test.js
- sandbox.js
- runTurnBody()
- cli.js
- config.js
- LocalTools
- tmpdir()
- code-host.js
- project-memory.test.js
- local.js
- Vt
- .drawLive()
- Ui
- session.js
- ref node fs
- goal.js
- shell-writes.test.js
- preview.js
- page-report.test.js
- compact.js
- api.js
- SessionStore
- DraftTools
- mcp.js
- direct.js
- code-host.test.js
- McpManager
- long-session.test.js
- package.json
- reliability.test.js
- term.js
- Shot
- toolset()
- SseParser
- clear-and-summary.test.js
- selfupdate.js
- replay.js
- cache-usage.test.js
- Api
- Markdown
- misc.test.js
- systemText()
- exec-command.test.js
- evidence-level.test.js
- execrules.js
- desktop-host.test.js
- 内置八个 Skills
- memory-accounting.test.js
- direct.test.js
- patch.test.js
- windows-direct.test.js
- monotonic()
- repetition-loop.test.js
- decisions.test.js
- syntax.js
- ShellJobs
- PreviewSession
- instructions.js
- steer.test.js
- preview.test.js
- screenshotPage()
- mock-model.cjs
- cdp.js
- readme-risks.js
- exitlog.test.js
- estimateTokens()
- window.js
- repeat-call.test.js
- cache-prefix.test.js
- effort.test.js
- Inbox
- mock-mcp.cjs
- app-import.test.js
- complex-tasks.test.js
- ArtifactTools
- 先红后绿 TDD
- 直连模型模式 direct
- goal 模式
- load skill 工具
- 子 agent explorer / worker
- ask user 多问题决策面板
- preview page 页面预览截图
- 怎么跑、请求怎么走、改哪里
- SSRF 内网地址拦截

## God Nodes (most connected - your core abstractions)
1. `LocalTools` - 124 edges
2. `Ui` - 104 edges
3. `SessionStore` - 101 edges
4. `tmpdir()` - 95 edges
5. `fakeUi()` - 74 edges
6. `fakeApi()` - 69 edges
7. `runTool()` - 62 edges
8. `runTurnBody()` - 61 edges
9. `runTurn()` - 54 edges
10. `write()` - 47 edges

## Surprising Connections (you probably didn't know these)
- `names()` --calls--> `toolset()`  [EXTRACTED]
  test/decisions.test.js → src/agent.js
- `names()` --calls--> `toolset()`  [EXTRACTED]
  test/discard-draft.test.js → src/agent.js
- `makeCtx()` --indirect_call--> `runTurn()`  [INFERRED]
  test/subagents.test.js → src/agent.js
- `stream()` --calls--> `ApiError`  [EXTRACTED]
  test/page-report.test.js → src/api.js
- `post()` --calls--> `ApiError`  [EXTRACTED]
  test/reliability.test.js → src/api.js

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **README 列出的八个内置 Skill** — skills_debug_skill_debug, skills_test_first_skill_test_first, skills_refactor_skill_refactor, skills_commit_skill_commit, skills_code_audit_skill_code_audit, skills_security_review_skill_security_review, skills_perf_skill_perf, skills_codebase_tour_skill_codebase_tour [EXTRACTED 1.00]
- **/review 与模块体检类 Skill 分工** — readme_review_command, skills_code_audit_skill_code_audit, skills_security_review_skill_security_review [EXTRACTED 1.00]

## Communities (95 total, 23 thin omitted)

### Community 0 - ".search()"
Cohesion: 0.06
Nodes (40): formatBytes(), applyEdit(), describeEditError(), hintFor(), lineAt(), occurrences(), squash(), compileGlob() (+32 more)

### Community 1 - "work-state.test.js"
Cohesion: 0.06
Nodes (40): inheritedCard(), workOf(), clip(), digestLines(), findSession(), otherSessions(), readSession(), RECENT_SESSIONS (+32 more)

### Community 2 - "agent.js"
Cohesion: 0.05
Nodes (62): aliasFor(), approvePlan(), ARCHIVE_STEPS, BOUNDARY_THRESHOLD, callKey(), capToolOutput(), catchUp(), churnBlock() (+54 more)

### Community 3 - "subagents.test.js"
Cohesion: 0.08
Nodes (18): AGENT_TOOLS, agentSchemas(), agentUi(), BOUNDS, childLocal(), DEFAULT_AGENT_LIMITS, DEFAULT_WAIT_SECONDS, describeAgentCall() (+10 more)

### Community 4 - "review.js"
Cohesion: 0.08
Nodes (38): archiveTurn(), flushArchive(), sendPending(), oneShot(), execShot(), rewriteUntilValid(), SCHEMA_RETRIES, schemaInstruction() (+30 more)

### Community 5 - "ref node assert"
Cohesion: 0.10
Nodes (25): runTurn(), matchCommands(), SLASH_COMMANDS, slashHelp(), OTHER_OPTION, pixelFrame(), PIXELS, plain() (+17 more)

### Community 6 - "steps.test.js"
Cohesion: 0.09
Nodes (31): confirmPatch(), confirmWrite(), BUDGET, diff(), hunks(), split(), stat(), clip() (+23 more)

### Community 7 - "sandbox.js"
Cohesion: 0.10
Nodes (37): gitRunner(), bwrapArgs(), detectHostedSandbox(), detectSandbox(), GIT_RULE_FILES, gitReadRoots(), HOME_SECRETS, HOME_TOOLCHAINS (+29 more)

### Community 8 - "runTurnBody()"
Cohesion: 0.07
Nodes (40): callModel(), callModelOnce(), clearNow(), compactNow(), comparableResult(), deliverSteer(), loopTrimmed(), mapPool() (+32 more)

### Community 9 - "cli.js"
Cohesion: 0.09
Nodes (38): archiveStep(), cacheNote(), hostName(), recordGoal(), setMode(), statsNote(), TurnBusyError, usageNote() (+30 more)

### Community 10 - "config.js"
Cohesion: 0.14
Nodes (32): loadContext(), login(), main(), noteUpdate(), retryNoter(), runAgent(), startMcp(), brokenFiles (+24 more)

### Community 11 - "LocalTools"
Cohesion: 0.18
Nodes (32): newGoal(), LocalTools, makeCtx(), makeCtx(), makeCtx(), makeCtx(), makeCtx(), ctxWith() (+24 more)

### Community 12 - "tmpdir()"
Cohesion: 0.10
Nodes (15): REMOTE, gitRepo(), ACHIEVED, VERIFIED, tmpdir(), write(), tools(), tools() (+7 more)

### Community 13 - "code-host.js"
Cohesion: 0.11
Nodes (30): recordExchange(), REMOTE_READ_TOOLS, APP_FOLDERS_MAX, appGap(), historyBlock(), maxMessageId(), recordAppFolder(), sameText() (+22 more)

### Community 14 - "project-memory.test.js"
Cohesion: 0.11
Nodes (17): clip(), day(), INDEX_LINES, MAX_PROJECT_NOTES, MEMORY_TYPES, oneLine(), parse(), PROJECT_NOTE_CHARS (+9 more)

### Community 15 - "local.js"
Cohesion: 0.10
Nodes (19): DEFAULT_EXTENSIONS, DEFAULT_MAX_FILE_BYTES, Reason, KEEP_BYTES, MAX_JOBS, MAX_WAIT_SECONDS, READ_BYTES, START_WAIT_MS (+11 more)

### Community 16 - "Vt"
Cohesion: 0.11
Nodes (19): write(), tty(), tty(), tty(), TABLE, tick(), tty(), type() (+11 more)

### Community 18 - "Ui"
Cohesion: 0.18
Nodes (3): termSafe(), fit(), Ui

### Community 19 - "session.js"
Cohesion: 0.10
Nodes (18): recordRewrite(), CLEAR_KEEP_RECENT, applyEdits(), briefToolOutput(), dropDanglingToolCalls(), EXT, GONE, LOCK_BEAT_MS (+10 more)

### Community 20 - "ref node fs"
Cohesion: 0.15
Nodes (13): file, pkg, url, BUILTIN_SKILLS_DIR, discoverSkills(), loadSkill(), parseFrontmatter(), scan() (+5 more)

### Community 21 - "goal.js"
Cohesion: 0.16
Nodes (22): resetArchive(), runGoal(), verifyGoal(), acceptanceText(), applyGoalUpdate(), applyObservableAnswer(), canClaimAchieved(), CRITERIA_MAX (+14 more)

### Community 22 - "shell-writes.test.js"
Cohesion: 0.15
Nodes (19): shellWriteNotes(), changeLine(), diffSnapshots(), dropUnchanged(), editNudge(), firstDiffLine(), hashFiles(), inlineEdit() (+11 more)

### Community 23 - "preview.js"
Cohesion: 0.13
Nodes (17): CHROME_PATHS, commandPorts(), compileWebKitHelper(), forContext(), isWebKitHelper(), MIME, NAMED_KEYS, normalizeActions() (+9 more)

### Community 24 - "page-report.test.js"
Cohesion: 0.09
Nodes (9): FLAT_SHARE, PROBE_PATH, PROBE_SCRIPT, BLACK, BUSY, chunk(), crc32(), makePng() (+1 more)

### Community 25 - "compact.js"
Cohesion: 0.15
Nodes (22): ARG_TOOLS, argsCleared(), callIndex(), cleanPath(), CLEAR_SHARE, clearedArgs(), clearStale(), contentText() (+14 more)

### Community 26 - "api.js"
Cohesion: 0.15
Nodes (16): GET_BACKOFF, abortError(), agents, http, HttpError, libFor(), open(), openStream() (+8 more)

### Community 27 - "SessionStore"
Cohesion: 0.24
Nodes (3): openAppSession(), SessionStore, cliCtx()

### Community 28 - "DraftTools"
Cohesion: 0.16
Nodes (6): DraftTools, describeJob(), shellOutcome(), browserInSandbox(), describeBoundary(), looksBlocked()

### Community 29 - "mcp.js"
Cohesion: 0.16
Nodes (12): PROTOCOL_VERSION, createMcpServer(), handle(), listTools(), openSession(), DIRECT_WRITE, EXPOSED_TOOLS, READ_ONLY (+4 more)

### Community 30 - "direct.js"
Cohesion: 0.19
Nodes (18): anthropicBody(), anthropicReasoning(), dataImage(), deepSeekEffort(), doneEvent(), effortLevel(), EPHEMERAL, EPHEMERAL_1H (+10 more)

### Community 31 - "code-host.test.js"
Cohesion: 0.12
Nodes (12): createBridge(), ABSENT, fakeBackend(), HOST, MODEL, REVIEW_JSON, fakeBackend(), MODEL (+4 more)

### Community 32 - "McpManager"
Cohesion: 0.13
Nodes (6): expandEnv(), loadMcpConfig(), McpManager, StdioClient, toolName(), wrapResult()

### Community 33 - "long-session.test.js"
Cohesion: 0.14
Nodes (12): VERIFY_MAX_TOKENS, ARGS_CLEAR_MIN, LEGACY_GOAL, LEGACY_SYSTEM, SUMMARY_PREFIX, ACHIEVED, big(), NOT_NEW (+4 more)

### Community 34 - "package.json"
Cohesion: 0.12
Nodes (16): bin, zhiqu, description, engines, node, files, license, name (+8 more)

### Community 35 - "reliability.test.js"
Cohesion: 0.14
Nodes (8): findMcpTools(), mcpOverBudget(), REPLAY_TURNS, startFakeHarness(), here, post(), SESSION, captureUi()

### Community 36 - "term.js"
Cohesion: 0.17
Nodes (9): couldStillBeBlock(), charWidth(), colorEnabled(), displayWidth(), dumbTerminal(), painter(), rowsIn(), StatusLine (+1 more)

### Community 37 - "Shot"
Cohesion: 0.20
Nodes (3): AppKit, Shot, WebKit

### Community 38 - "toolset()"
Cohesion: 0.14
Nodes (16): exitPlanSchema(), findMcpSchema(), hasPastSessions(), offeredBackground(), toolset(), goalSchema(), sessionSchemas(), loadSkillSchema() (+8 more)

### Community 39 - "SseParser"
Cohesion: 0.22
Nodes (4): mergeUsage(), readAnthropic(), HttpClient, SseParser

### Community 40 - "clear-and-summary.test.js"
Cohesion: 0.17
Nodes (13): compactMessages(), elideOldToolOutputs(), estimateMessages(), foldSegments(), IMAGE_BATCH, KEEP_IMAGES, needsCompaction(), pickKept() (+5 more)

### Community 41 - "selfupdate.js"
Cohesion: 0.23
Nodes (12): isGlobalInstall(), npmEnv(), PACKAGE, PACKAGE_ROOT, runNpm(), selfUpdate(), tail(), planLaunch() (+4 more)

### Community 42 - "replay.js"
Cohesion: 0.22
Nodes (13): describeCall(), QUIET_TOOLS, wikiSearchLabel(), clip(), splitQuotes(), userQuotes(), generatedOrigin(), firstLine() (+5 more)

### Community 43 - "cache-usage.test.js"
Cohesion: 0.15
Nodes (9): LOW_HIT_STREAK, PREFIX_SUMMARY_ASK, cacheBoundary(), firstText(), markAnthropic(), markLastBlock(), markOpenAi(), markText() (+1 more)

### Community 44 - "Api"
Cohesion: 0.26
Nodes (4): Api, ApiError, fail(), retryAfterMs()

### Community 46 - "misc.test.js"
Cohesion: 0.29
Nodes (10): pkg, problems, isLoopbackUrl(), LOCAL_DESKTOP_SERVER, packageDefaultServer(), releaseProblems(), ensureLocalServer(), isDesktopServer() (+2 more)

### Community 47 - "systemText()"
Cohesion: 0.22
Nodes (13): announceEnvChange(), frozenEnv(), liveMode(), requestBlock(), shellPolicy(), systemText(), artifactEnvironment(), buildSystemMessage() (+5 more)

### Community 48 - "exec-command.test.js"
Cohesion: 0.22
Nodes (10): readStdin(), matchesType(), resolveRef(), same(), typeOf(), validate(), box, zhiqu() (+2 more)

### Community 49 - "evidence-level.test.js"
Cohesion: 0.22
Nodes (11): MAX_TODOS, parseTodos(), STATUSES, syntaxOnlyEvidence(), TODO_TOOL, todoBlock(), todoLines(), todoNudge() (+3 more)

### Community 50 - "execrules.js"
Cohesion: 0.16
Nodes (13): checkCommand(), checkLocalCommand(), DEFAULT_COMMANDS, describeRefusal(), escapesUp(), ExecRefusal, GIT_READ_ONLY, GIT_REFUSED_FLAGS (+5 more)

### Community 51 - "desktop-host.test.js"
Cohesion: 0.15
Nodes (6): box, desktopRun(), HOST, runDesktop(), shellSide(), spawnHost()

### Community 52 - "内置八个 Skills"
Cohesion: 0.21
Nodes (5): 内置八个 Skills, /review 与 zhiqu review, 系统沙箱 Seatbelt / bubblewrap, 三档权限 plan / ask / auto, P0–P3 问题优先级

### Community 53 - "memory-accounting.test.js"
Cohesion: 0.18
Nodes (8): earlierRequests(), estimateMessage(), generatedUser(), IMAGE_TOKENS, shedLargest(), splitRounds(), summaryProblem(), CONTEXT_IMAGE_BYTES

### Community 54 - "direct.test.js"
Cohesion: 0.19
Nodes (6): DirectModel, hostOf(), httpMessage(), payloadHasReasoning(), reasoningRejected(), collect()

### Community 55 - "patch.test.js"
Cohesion: 0.22
Nodes (8): parsePatch(), applied(), callPatch(), hunks(), patch(), seeded(), tools(), twoFiles

### Community 57 - "monotonic()"
Cohesion: 0.29
Nodes (7): monotonic(), childEnv(), childHome(), DEFAULT_OUTPUT_LIMIT, resolveOnPath(), runProcess(), node

### Community 58 - "repetition-loop.test.js"
Cohesion: 0.17
Nodes (7): LOOP_MIN_CHARS, repeating(), fixture, here, LOOPS, makeCtx(), NORMAL

### Community 59 - "decisions.test.js"
Cohesion: 0.30
Nodes (9): askUserSchema(), formatDecisionResult(), normalizeDecisionAnswers(), normalizeDecisionQuestions(), object(), text(), questions(), names() (+1 more)

### Community 60 - "syntax.js"
Cohesion: 0.24
Nodes (8): lineCount(), sha(), htmlProblem(), JS, JS_TYPES, jsonProblem(), jsProblem(), syntaxProblem()

### Community 62 - "PreviewSession"
Cohesion: 0.23
Nodes (6): chromeArgs(), fetchJson(), glCandidates(), PreviewSession, readDebugPort(), rendererLabel()

### Community 64 - "instructions.js"
Cohesion: 0.25
Nodes (10): banner(), displayPath(), findRepoRoot(), INSTRUCTION_FILES, instructionCandidates(), instructionsBlock(), isFile(), loadInstructions() (+2 more)

### Community 65 - "steer.test.js"
Cohesion: 0.24
Nodes (5): STEER_BATCH_CHARS, STEER_CHARS, STEER_LEAD, backend(), MODEL

### Community 66 - "preview.test.js"
Cohesion: 0.22
Nodes (6): DEFAULT_TIMEOUT_MS, findChrome(), findWebKitHelper(), MAX_PREVIEW_BYTES, webKitHelperPath(), PNG

### Community 67 - "screenshotPage()"
Cohesion: 0.29
Nodes (7): analyzePng(), describePage(), injectProbe(), inside(), meanGridDelta(), screenshotPage(), serveDir()

### Community 68 - "mock-model.cjs"
Cohesion: 0.25
Nodes (6): chunk(), fs, http, port, script, server

### Community 69 - "cdp.js"
Cohesion: 0.39
Nodes (7): acceptKey(), connectCdp(), decodeFrames(), encodeClientText(), encodeFrame(), encodeServerText(), maskBytes()

### Community 70 - "readme-risks.js"
Cohesion: 0.33
Nodes (8): canReadWorkspace(), openReadmeRisks(), boundaryAsk(), boundaryItems(), collectReadmeRisks(), heading(), readmePaths(), unansweredRisks()

### Community 71 - "exitlog.test.js"
Cohesion: 0.44
Nodes (7): noteUnfinished(), exitReason(), installExitRecorder(), lastExit(), recordExit(), rssMb(), SIGNAL_CODES

### Community 72 - "estimateTokens()"
Cohesion: 0.36
Nodes (8): estimateTokens(), LONG_INPUT_SHARE, PART_BYTES, sliceBytes(), sliceTokens(), spillLongInput(), splitParts(), tokenOf()

### Community 73 - "window.js"
Cohesion: 0.42
Nodes (6): fmt(), MAX_WINDOW, MIN_WINDOW, parseWindow(), setWindow(), windowLine()

### Community 74 - "repeat-call.test.js"
Cohesion: 0.25
Nodes (4): REPEAT_REFUSE, REPEAT_STOP, REPEAT_WARN, makeCtx()

### Community 76 - "effort.test.js"
Cohesion: 0.29
Nodes (3): parseArgs(), EFFORTS, read

### Community 80 - "app-import.test.js"
Cohesion: 0.40
Nodes (4): CONVERSATIONS, HANDOFF, makeCtx(), userHome()

## Knowledge Gaps
- **17 isolated node(s):** `AppKit`, `WebKit`, `zhiqu 命令行 Coding Agent`, `三档权限 plan / ask / auto`, `ask_user 多问题决策面板` (+12 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 427 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **23 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `Ui` connect `Ui` to `subagents.test.js`, `term.js`, `ref node assert`, `reliability.test.js`, `cli.js`, `config.js`, `LocalTools`, `tmpdir()`, `code-host.js`, `.installKeys()`, `Vt`, `.drawLive()`, `.finishDecision()`?**
  _High betweenness centrality (0.079) - this node is a cross-community bridge._
- **What connects `AppKit`, `WebKit`, `zhiqu 命令行 Coding Agent` to the rest of the system?**
  _17 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `.search()` be split into smaller, more focused modules?**
  _Cohesion score 0.06442058496853018 - nodes in this community are weakly interconnected._
- **Why does `LocalTools` connect `LocalTools` to `.search()`, `work-state.test.js`, `subagents.test.js`, `review.js`, `ref node assert`, `steps.test.js`, `sandbox.js`, `cli.js`, `config.js`, `tmpdir()`, `project-memory.test.js`, `local.js`, `session.js`, `ref node fs`, `goal.js`, `shell-writes.test.js`, `preview.js`, `page-report.test.js`, `SessionStore`, `DraftTools`, `code-host.test.js`, `long-session.test.js`, `reliability.test.js`, `clear-and-summary.test.js`, `cache-usage.test.js`, `evidence-level.test.js`, `desktop-host.test.js`, `memory-accounting.test.js`, `patch.test.js`, `monotonic()`, `repetition-loop.test.js`, `decisions.test.js`, `syntax.js`, `ShellJobs`, `steer.test.js`, `preview.test.js`, `exitlog.test.js`, `repeat-call.test.js`, `cache-prefix.test.js`, `effort.test.js`, `app-import.test.js`, `complex-tasks.test.js`?**
  _High betweenness centrality (0.040) - this node is a cross-community bridge._
- **Should `work-state.test.js` be split into smaller, more focused modules?**
  _Cohesion score 0.06277436347673397 - nodes in this community are weakly interconnected._
- **Why does `WorkState` connect `work-state.test.js` to `agent.js`, `desktop-host.test.js`, `code-host.js`, `code-host.test.js`?**
  _High betweenness centrality (0.029) - this node is a cross-community bridge._
- **Should `agent.js` be split into smaller, more focused modules?**
  _Cohesion score 0.047086247086247084 - nodes in this community are weakly interconnected._