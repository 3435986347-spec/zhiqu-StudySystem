# Zhiqu Quadrant · AI Office Assistant

**A personal AI office assistant built around the Eisenhower four-quadrant method.** Tell it what needs to happen and it turns scattered notes, files and deadlines into tasks, a plan and wiki pages. Decide priority with important / urgent, then get things done with a pomodoro timer, routines and reminders.

[Web app](https://zhiqustudy.com) · [Desktop](#desktop-apps) · [Command line](#command-line-zhiqu) · [简体中文](README.md)

<p align="center">
  <img src="zhiqu-backend/src/main/resources/static/assets/shots/ai-assistant-light.webp" alt="The AI assistant sorting today's work into four quadrants" width="880">
</p>

## What it is

Zhiqu Quadrant keeps AI conversation and task management on the same data:

- Ask the **AI assistant** to "plan my week" and it breaks the work into tasks, orders them and proposes a plan.
- The plan is **never written to your calendar directly**. It arrives as a draft; you review it, optionally edit each title and time, then confirm.
- Once applied, it is ordinary tasks and routines — visible on the **dashboard**, in the **task list**, in **reminders** and in the **pomodoro timer**.
- Notes, decisions and preferences collected along the way go into the **Knowledge Wiki**, where the next conversation can find them.

One Spring Boot monolith with three entry points: web, desktop and command line. The frontend is plain HTML / CSS / ES modules with **no build step**. The desktop apps are native shells. The `zhiqu` CLI runs its loop and tools on your own machine.

> Before October 2026 this was a study planner for university students. The repository name and a few internal names (`StudyTask`, `study_record`, `create_study_plan`) are historical; the product is an office assistant now.

## Three entry points

| Entry point | Form | How it relates to the others |
|---|---|---|
| **Web** | [zhiqustudy.com](https://zhiqustudy.com), or your own deployment | Day-to-day use happens in the browser; installable as a PWA |
| **Desktop** | macOS: Swift + WKWebView. Windows: C# + WebView2, a single `.exe` | Opens the same website with the same account and data; adds system notifications, a floating mini pomodoro, a local code assistant and self-update |
| **Command line** | `npm install -g zhiqu` | A coding agent whose loop and tools run locally; models, login and data live on the server. It can also talk to your own model directly |

## Features

### Planning and execution

| Module | What it does |
|---|---|
| Four-quadrant tasks | Important / urgent, due dates, priority and status; optimistic locking prevents concurrent overwrites |
| Dashboard | Today's to-dos, the week's calendar, upcoming deadlines, a quadrant summary and the pomodoro timer |
| Routines | Recurring items such as daily vocabulary or a weekly review, without exploding them into dozens of tasks |
| Reminders | A morning digest plus due-time reminders; in-page alerts, system notifications, and PushPlus / WeCom bot / QQ bot channels |
| Pomodoro | One timer shared across the whole app, shown as "focusing" in the sidebar; on desktop it can shrink into a floating capsule |
| Focus stats | Focus time and completion by day, week and month |

### AI assistant

| Capability | What it does |
|---|---|
| Chat | SSE streaming; Markdown, tables and formulas (local KaTeX); images and files; adjustable reasoning effort |
| Models | A system model plus personal models; OpenAI-compatible, Anthropic, Gemini, Ollama and vLLM, with connectivity and capability checks |
| Notebook workspace | One notebook per conversation; PDF, Excel and text chunking, image storage; optional semantic retrieval |
| Plans and drafts | Breaking down tasks, planning, writing the wiki and recording long-term memory — always as drafts that need confirmation |
| Execution trace | Sequential agents / TaskGraph, claims and evidence, a verifier; you can see what it looked up and why |
| Web access | Web search and page fetching with SSRF protection; can be switched off |
| Long-term memory | Proposed item by item, written after confirmation; can be added, edited or retired |
| Code mode | Read, search and edit a workspace, and run commands, from the desktop app (or the web on a self-hosted instance); file writes remain drafts until confirmed |

### Knowledge Wiki

An Obsidian-style personal knowledge space: raw sources, pending patches, wiki pages, and an index / log layer; bidirectional links, a graph view and health checks; WYSIWYG-style body editing with tables, formulas, attachments, URL and JSON previews; ZIP import / export and whole-site Markdown export; optimistic locking and a read-only mode.

### More

Shared plans (submit → review → apply by start date), achievements (tucked into the avatar menu), an admin console (traffic, accounts, feedback, runtime issues, plan review), runtime issue reporting, and account / security settings.

## Architecture

```text
Browser / PWA ─┐
Desktop app ───┼── HTTPS / SSE ──▶ Spring Boot monolith ──┬──▶ MySQL 8 (source of truth)
zhiqu CLI ─────┘                                          ├──▶ Redis (rate limits, locks, idempotency)
                                                          ├──▶ optional RAG sidecar (Python / Chroma, 127.0.0.1:8001)
                                                          └──▶ model providers (OpenAI-compatible / Anthropic / local)
```

- **Monolith first.** API, static frontend, scheduled jobs and admin pages all ship in one JAR. There is no frontend build and no separate frontend service.
- **Draft first.** Plans, tasks, wiki edits, memories and code changes produced by AI become drafts; only user confirmation writes them.
- **Graceful degradation.** Without the RAG sidecar, retrieval falls back to keywords. Without Redis, rate limiting and locks fall back to in-process implementations.
- **Local capabilities.** The code workspace is off by default. When enabled it only works on a loopback address, and commands run inside an OS sandbox.

## Stack

| Layer | What it uses |
|---|---|
| Backend | Java 17, Spring Boot 3.3.5, Spring Security, MyBatis-Plus, MySQL 8, Redis, Flyway, Maven |
| Frontend | Plain HTML / CSS / ES modules, no build step; design-token light / dark themes; local KaTeX; PWA |
| CLI | Node.js ≥ 18.17, zero runtime dependencies; `node --test` |
| Semantic retrieval (optional) | Python 3.11, FastAPI, Uvicorn, `BAAI/bge-small-zh-v1.5`, Chroma |
| Desktop | macOS: Swift + WKWebView. Windows: C# + WinForms + WebView2 (.NET Framework 4.8) |
| Deployment | Ubuntu + systemd + Caddy; the Windows Server scripts are kept for legacy deployments |

## Run locally

You need JDK 17, Maven 3.8+ and MySQL 8. Redis is recommended; without it the app still runs, with rate limiting and locks falling back to in-process implementations.

1. Create the database:

```sql
CREATE DATABASE zhiqu_db DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_general_ci;
```

2. Edit `zhiqu-backend/src/main/resources/application.yml` and check at least `spring.datasource.*` and `spring.data.redis.*`.

3. Start it:

```bash
cd zhiqu-backend
mvn clean package -DskipTests
java -jar target/zhiqu-backend-0.0.1-SNAPSHOT.jar
```

Open `http://localhost:8080`.

A few things that regularly cost time:

- Schema migrations are handled by **Flyway** on startup. Do not run the old `schema.sql` / `data.sql` by hand.
- `mvn` and `java` may use different JDKs. Check `mvn -version` first. Lombok is skipped on JDK 23+, which shows up as a wall of "cannot find symbol" errors. Pin the build to 17: `export JAVA_HOME=$(/usr/libexec/java_home -v 17)`.
- Stop a local instance by port, not by process name (`pkill -f java` also kills your IDE): `kill $(lsof -nP -iTCP:8080 -sTCP:LISTEN -t)`.
- Without HTTPS, local login may not stick; temporarily set `app.cookie.secure` to `false`.

## Command line: `zhiqu`

```bash
npm install -g zhiqu      # Node.js 18.17+
cd your-project
zhiqu                     # start a session; -p "one question" runs once and exits
```

First time: register on the website and configure a model, then run `zhiqu login` (confirm in the browser; the CLI never sees your password).

**Same account, same data as the web app.** Each CLI session appears as a Notebook in the web AI assistant. Generated tasks, plans and wiki edits are drafts until you confirm them on the web.

- **Three permission modes**: `plan` reads and proposes only; `ask` shows a diff before every write and asks before every command; `auto` stops asking but still shows every step.
- **OS sandbox**: macOS Seatbelt / Linux bubblewrap. Commands can only write inside the workspace and cannot read your home directory. Network access is on by default and can be turned off.
- **Sub-agents**: parallel exploration with read-only `explorer` and `worker` at the main agent's permission level.
- **Built-in skills**: debug, test-first, refactor, commit, code-audit, security-review, perf, codebase-tour.
- **`zhiqu review` / `/review`**: a read-only review of a change, reported as P0–P3. **`zhiqu exec`** is for CI; stdout contains only the conclusion.
- **Bring your own model**: `zhiqu model set --url … --name … --key …` supports OpenAI-compatible and Anthropic endpoints, including internal `http://` addresses. Once configured, the CLI does not contact the server and does not require login.
- **MCP**: `zhiqu mcp` exposes your tasks and Knowledge Wiki to Claude Code, Cursor and other clients.

See [`zhiqu-cli/README.md`](zhiqu-cli/README.md) for the full command list, options and file locations.

## Desktop apps

| Platform | Form | Build |
|---|---|---|
| macOS | Native Swift + WKWebView window; bundles Node for the local code assistant | `bash deploy/desktop/package-macos-native.sh` |
| Windows | C# + WinForms + WebView2, a single `.exe` (about 37 MB) | `.\deploy\desktop\package-windows-native.ps1` (requires .NET SDK 8) |

Both open the hosted website. **Shell changes only reach users after a rebuild**; web changes do not. Installers are served by the "Download desktop app" entry on the website and are not committed to git or packed into the JAR. See [`deploy/desktop/README.md`](deploy/desktop/README.md).

## Optional: semantic retrieval (RAG)

`rag-service/` is a Python sidecar that listens only on `127.0.0.1:8001`. It chunks notebook material, computes embeddings, maintains a Chroma index and returns candidates. MySQL and the private upload directory remain the source of truth; Chroma never stores authoritative text.

It is enabled by default (`app.rag.enabled=true`). If the sidecar is down, the backend degrades to keyword retrieval and everything else keeps working. Startup steps are in [`rag-service/README.md`](rag-service/README.md).

## Deployment

Production runs on **Ubuntu + systemd + Caddy**:

```text
users ── HTTPS ──▶ Caddy ──▶ 127.0.0.1:8080 (Spring Boot JAR) ──▶ MySQL / Redis
```

```bash
ZHIQU_SSH="-i $HOME/.ssh/zhiqu_server" bash deploy/ubuntu/deploy-from-dev.sh
```

Directory layout, backups and certificates are documented in [`deploy/ubuntu/README.md`](deploy/ubuntu/README.md). The older Windows Server setup (WinSW + Caddy) lives in [`deploy/windows/`](deploy/windows/README.md).

At minimum, change the database password, `jwt.secret`, `app.crypto.master-key`, `app.upload-dir` and `app.cookie.secure` in production. Secrets come from environment variables; never commit real keys.

**Ports**: expose only 80 / 443 publicly (and remote desktop only to your own IP). MySQL 3306, Redis 6379, backend 8080 and RAG 8001 should never be reachable from the internet.

## Project layout

```text
zhiqu-StudySystem/
├─ zhiqu-backend/                  # Spring Boot monolith: API, static frontend, scheduled jobs
│  ├─ src/main/java/com/zhiqu/     # controller → service → mapper; security / config / rag / scheduler
│  ├─ src/main/resources/
│  │  ├─ application.yml
│  │  ├─ db/migration/             # Flyway, ordered from V1, additive only
│  │  └─ static/                   # frontend (no build step)
│  │     ├─ *.html
│  │     ├─ assets/
│  │     │  ├─ zhiqu-api.js        # shared layer: requests, auth, modals, Markdown, pomodoro…
│  │     │  ├─ zhiqu-ui.js/.css    # navigation, design tokens, themes
│  │     │  └─ pages/              # one ES module per page
│  │     └─ service-worker.js      # PWA cache
│  └─ src/test/                    # JUnit + node behaviour checks
├─ zhiqu-cli/                      # npm package `zhiqu`: command-line coding agent
│  ├─ bin/  src/  skills/  test/
│  └─ README.md
├─ rag-service/                    # optional Python semantic-retrieval sidecar
├─ deploy/                         # ubuntu / windows / desktop
├─ docs/                           # notes / rounds / adr / plans
├─ conformance/                    # shared rule fixtures for Java and JS
├─ tools/                          # benchmarks and evaluation harnesses
├─ AGENTS.md  CLAUDE.md  ZHIQU.md
└─ README.md  README.en.md
```

> The top-level `zhiqu-ui/` directory is a stale 2026-09 copy and is not part of any build. `zhiqu-backend/target/classes/zhiqu-cli/` is a copy of the CLI source packed into the JAR; changes under `zhiqu-cli/` only reach it after a rebuild.

## Tests

```bash
cd zhiqu-backend
mvn -o test                          # full suite
mvn -o test -Dtest=WikiToolGuardTest # one class; separate multiple classes with commas, not +
mvn -o clean test                    # required after any public signature change

cd ../zhiqu-cli
npm test                             # node --test
```

- Integration tests need Docker (Testcontainers). **Without Docker they are skipped silently**; `Tests run: N, Skipped: N` is not a pass. Skip explicitly with `-Dzhiqu.skipDockerTests=true`.
- Frontend behaviour checks run on node and load the shipped implementation directly rather than reimplementing it in Java.
- A new assertion only counts once it has **been seen red**: perturb the source and confirm the assertion actually fires. Green alone cannot distinguish "passed" from "scanned nothing".
- Rate limiting is on by default (login 12/min, AI endpoints 40/min, everything else 180/min), so scripted end-to-end runs that register many users will hit 429.

## Security model

- **Everything AI writes is a draft first**: plans, tasks, routines, long-term memory, wiki edits and code changes are applied only after user confirmation. The one exception is `shell` in the `auto` code-workspace tier, which writes directly; `edit_file` / `write_file` still produce drafts.
- **The code workspace is off by default**, and that default is itself a security boundary. Tiers are `OFF / READ / WRITE / EXEC`; enabling one also requires an existing root directory and a loopback `server.address`. Workspace endpoints accept only local requests, blocking DNS rebinding and reverse proxies. The production profile refuses the workspace entirely.
- **Data isolation**: every resource is checked against the logged-in user to prevent unauthorized reads and writes. Every admin endpoint starts with `requireAdmin()`.
- **Encrypted secrets**: model API keys are encrypted at the field level. Changing `app.crypto.master-key` makes existing ciphertext undecryptable; multiple backends sharing one database must use the same key.
- **Transport and writes**: JWT / cookie authentication; write endpoints honour `Idempotency-Key`; tables with `@Version` update only their own columns and check the affected row count; SSRF validation for page fetching lives at the layer that actually makes the request.
- **Rate limits and concurrency**: Redis rate limiting, idempotency, optimistic locking, transactions, reminder claiming and deadlock retry; all fall back to in-process implementations without Redis.
- **No committed secrets**: keys come from environment variables, and production refuses to start while any `CHANGE_ME_` placeholder remains.

## Documentation map

Most of the in-repo documentation is written in Chinese; these are the entry points.

| File | Contents |
|---|---|
| [`CLAUDE.md`](CLAUDE.md) | The full, authoritative engineering rules: how to run, how to test, what not to touch |
| [`ZHIQU.md`](ZHIQU.md) | Entry point for the `zhiqu` command-line agent |
| [`AGENTS.md`](AGENTS.md) | Common commands and the pitfalls that waste the most time |
| [`docs/notes/`](docs/notes/) | Backend, frontend, AI assistant, wiki, code workspace, CLI, desktop, testing, configuration |
| [`docs/rounds/`](docs/rounds/) | The plan and result of every development round |
| [`docs/adr/`](docs/adr/) | Architecture decision records |
| [`docs/`](docs/) | Product plan, harness plans, UI plan and more |

## Status

A personal project, developed round by round. The interface is currently in Chinese. No open-source license is included yet; please contact the author before reusing the code.
