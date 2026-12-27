// DesktopLocalAgentTest 的检查程序（第一百二十九轮）：和 deploy/desktop/macos-shell 的 LocalAgent.swift、PageView.swift、Server.swift、MiniPanel.swift
// 一起编译（本文件改名成 main.swift）。真起 node 跑命令行的宿主、真沙箱、Java 那边起的假网关；选文件夹的系统框换成不开面板的桩。
// 每一步打印一行「键=值」，由 Java 那边断言。用法：check <临时目录> <node> <code-host.js> <网关地址> <令牌>
import AppKit
import WebKit

let args = CommandLine.arguments
let tmp = URL(fileURLWithPath: args[1])
let nodeURL = URL(fileURLWithPath: args[2])
let hostURL = URL(fileURLWithPath: args[3])
let gateway = URL(string: args[4])!
let token = args[5]
let fm = FileManager.default
let proj = tmp.appendingPathComponent("proj")
let home = tmp.appendingPathComponent("home")
try! fm.createDirectory(at: proj, withIntermediateDirectories: true)
try! fm.createDirectory(at: home, withIntermediateDirectories: true)
// 必须在构造 PageView / UserDefaults / LocalHistory 之前检查，禁止夹具回退到用户真实目录。
guard LocalFolders.real(NSHomeDirectory()) == LocalFolders.real(home.path) else {
    fputs("Desktop test requires an isolated Foundation home\n", stderr)
    exit(2)
}
try! "hello-project\n".write(to: proj.appendingPathComponent("a.txt"), atomically: true, encoding: .utf8)
try! "HOME-SECRET\n".write(to: home.appendingPathComponent("secret.txt"), atomically: true, encoding: .utf8)

func out(_ key: String, _ value: Any) { print("\(key)=\(value)"); fflush(stdout) }
func json(_ v: Any) -> String {
    guard let d = try? JSONSerialization.data(withJSONObject: v, options: [.fragmentsAllowed]), let s = String(data: d, encoding: .utf8) else { return "\(v)" }
    return s
}
out("fixture.homeIsolated", true)
out("fixture.initialHistoryEmpty", LocalHistory.roots().isEmpty)

ignoreBrokenPipe()
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let suite = "zhiqu-local-agent-check-\(ProcessInfo.processInfo.processIdentifier)"
let defaults = UserDefaults(suiteName: suite)!
let config = LocalAgent.Config(node: nodeURL, host: hostURL, server: gateway, home: LocalFolders.real(home.path), network: "off", maxRounds: 0)
out("budget.defaultRounds", LocalAgent.roundsSetting(defaults))
out("budget.timeoutMs", config.timeoutMs)
defaults.set(120, forKey: "maxRounds")
out("budget.configuredRounds", LocalAgent.roundsSetting(defaults))
defaults.set(999, forKey: "maxRounds")
out("budget.clampedRounds", LocalAgent.roundsSetting(defaults))
defaults.removeObject(forKey: "maxRounds")
func request(_ message: String, level: String = "WRITE", folder: String = proj.path) -> LocalRunRequest {
    LocalRunRequest.parse(["folder": folder, "message": message, "level": level, "token": token, "model": 7]).0!
}

// 一步一步来：每一步做一件事，等到条件成立（或超时）再下一步
var steps: [(String, Double, () -> Void, () -> Bool)] = []
func step(_ name: String, timeout: Double = 8, _ action: @escaping () -> Void, until: @escaping () -> Bool) { steps.append((name, timeout, action, until)) }

// —— 一、直接用 LocalAgent：一轮从起到交 result ——
let agent = LocalAgent(config: config)
var runA: [[String: Any]] = []
step("a", timeout: 40, {
    out("a.available", agent.available)
    // 宿主看到的环境只有这四个（不继承外壳的：令牌、代理、别的应用塞进来的变量都不给）
    out("a.envKeys", LocalAgent.environment(node: nodeURL, home: tmp, tmp: tmp, userHome: home.path).keys.sorted().joined(separator: ","))
    out("a.payloadServer", ((LocalAgent.payload(request("x"), root: proj.path, config: config)["local"] as? [String: Any])?["server"] as? String) ?? "")
    func decisionCapability(_ value: Any?) -> Bool {
        var body: [String: Any] = ["folder": proj.path, "message": "x", "level": "READ", "token": token]
        if let value { body["userDecision"] = value }
        let req = LocalRunRequest.parse(body).0!
        return LocalAgent.payload(req, root: proj.path, config: config)["userDecision"] as? Bool ?? false
    }
    out("a.decisionCapabilities", [decisionCapability(nil), decisionCapability(true), decisionCapability("true")].map { "\($0)" }.joined(separator: ","))
    // 会话记录的 id 和消息号（第一百四十五轮）：合规的照传，认不出的当没给
    func sessionPayload(_ id: Any, _ msgId: Any) -> [String: Any] {
        let req = LocalRunRequest.parse(["folder": proj.path, "message": "x", "level": "READ", "token": token, "sessionId": id,
                                         "history": [["role": "user", "content": "h", "id": msgId]]]).0!
        return LocalAgent.payload(req, root: proj.path, config: config)
    }
    let good = sessionPayload("app-12", 31)
    out("a.sessionId", (good["sessionId"] as? String) ?? "none")
    out("a.historyId", ((good["history"] as? [[String: String]])?.first?["id"]) ?? "none")
    out("a.historyIdText", ((sessionPayload("app-12", "77")["history"] as? [[String: String]])?.first?["id"]) ?? "none")
    out("a.badSessionIds", ["../x", "a/b", "", String(repeating: "a", count: 65), "app 1"].map { sessionPayload($0, 1)["sessionId"] is NSNull ? "null" : "kept" }.joined(separator: ","))
    out("a.badHistoryIds", [-1, 0, "x"].map { (sessionPayload("app-1", $0)["history"] as? [[String: String]])?.first?["id"] ?? "none" }.joined(separator: ","))
    let failed = agent.start(request("A-RUN"), root: LocalFolders.real(proj.path)) { runA.append($0) }
    out("a.started", failed ?? "ok")
}, until: { runA.contains { $0["type"] as? String == "exit" } })
step("a.report", {
    out("a.types", runA.compactMap { $0["type"] as? String }.reduce(into: [String]()) { if $0.last != $1 { $0.append($1) } }.joined(separator: ","))
    let result = runA.first { $0["type"] as? String == "result" } ?? [:]
    out("a.conclusion", (result["conclusion"] as? String) ?? "none")
    out("a.error", (result["error"] as? String) ?? "none")
    out("a.drafts", ((result["drafts"] as? [[String: Any]]) ?? []).compactMap { $0["path"] as? String }.joined(separator: ","))
    out("a.diskNew", fm.fileExists(atPath: proj.appendingPathComponent("new.txt").path))
    out("a.tokenLeak", runA.contains { json($0).contains(token) })
    out("a.exit", (runA.last?["code"] as? Int) ?? -1)
    out("a.runningAfter", agent.running)
}, until: { true })

// —— 二、叫停：模型一直不回 → 停 → 照实说、进程没了；跑着的时候再起一轮被拒 ——
var runB: [[String: Any]] = []
var pidB: Int32 = 0
var stoppedAt = Date()
step("b.start", {
    out("b.started", agent.start(request("HANG", level: "READ"), root: LocalFolders.real(proj.path)) { runB.append($0) } ?? "ok")
    pidB = agent.process?.processIdentifier ?? 0
}, until: { agent.running })
step("b.busy", { out("b.busy", agent.start(request("HANG"), root: proj.path) { _ in } ?? "ok") }, until: { true })
// 等网关确实进入挂起状态。不要把冷启动时间混入停止耗时。
step("b.waitForGateway", timeout: 15, {}, until: { fm.fileExists(atPath: tmp.appendingPathComponent("hang-ready").path) })
step("b.stop", timeout: 15, { stoppedAt = Date(); agent.stop() },
     until: { runB.contains { $0["type"] as? String == "exit" } })
step("b.report", {
    let result = runB.first { $0["type"] as? String == "result" } ?? [:]
    out("b.stopped", (result["stopped"] as? Bool) ?? false)
    out("b.conclusion", (result["conclusion"] as? String) ?? "none")
    out("b.seconds", String(format: "%.1f", Date().timeIntervalSince(stoppedAt)))
    out("b.processGone", pidB > 0 && kill(pidB, 0) != 0)
}, until: { true })

// —— 三、宿主没交 result 就退了：照实说退出码和它说了什么（令牌照样不出现）——
let crash = tmp.appendingPathComponent("crash.mjs")
try! """
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => { const run = JSON.parse(line); process.stderr.write('boom ' + run.local.token + '\\n'); process.exit(3); });
""".write(to: crash, atomically: true, encoding: .utf8)
var crashConfig = config
crashConfig.host = crash
let crashAgent = LocalAgent(config: crashConfig)
var runC: [[String: Any]] = []
step("c", { out("c.started", crashAgent.start(request("x"), root: proj.path) { runC.append($0) } ?? "ok") },
     until: { runC.contains { $0["type"] as? String == "exit" } })
step("c.report", {
    let fatal = runC.first { $0["type"] as? String == "fatal" } ?? [:]
    out("c.fatal", ((fatal["message"] as? String) ?? "none").replacingOccurrences(of: "\n", with: " "))
    out("c.tokenLeak", runC.contains { json($0).contains(token) })
}, until: { true })

// —— 四、包里缺东西：不起，照实说 ——
var missing = config
missing.node = tmp.appendingPathComponent("no-such-node")
step("d", {
    let m = LocalAgent(config: missing)
    out("d.available", m.available)
    out("d.start", m.start(request("x"), root: proj.path) { _ in } ?? "ok")
}, until: { true })

// —— 五、桥：页面经 zqLocal 问 ——
final class Inbox: NSObject, WKScriptMessageHandler {
    var messages: [String] = []
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { messages.append("\(m.body)") }
}
let inbox = Inbox()
let web = PageView(frame: NSRect(x: 0, y: 0, width: 600, height: 400), persistent: false)
web.expectedPortOverride = 47615   // 页面装在本机 47615；桥只认 Server.url 的端口（F67）
web.configuration.userContentController.add(inbox, name: "t")
web.localAgent = LocalAgent(config: config)
web.localFolders = LocalFolders(defaults: defaults, home: home.path)
var nextFolder: URL? = nil
var picks = 0
web.chooseFolder = { panel, _, done in
    picks += 1
    out("pick.panel", panel.canChooseDirectories && !panel.canChooseFiles)
    done(nextFolder)
}
let html = """
<!doctype html><html><body>
<iframe id="f" srcdoc="<script>webkit.messageHandlers.zqLocal.postMessage({action:'pick'}).then(r => parent.postMessage('frame:ok:' + JSON.stringify(r), '*'), e => parent.postMessage('frame:err:' + (e && e.message || e), '*'));</script>"></iframe>
<script>
const say = (s) => webkit.messageHandlers.t.postMessage(s);
window.addEventListener('message', (e) => { if (typeof e.data === 'string' && e.data.startsWith('frame:')) say(e.data); });
window.addEventListener('zq-local', (e) => say('ev:' + JSON.stringify(e.detail)));
async function call(tag, body) {
  try { say(tag + ':ok:' + JSON.stringify(await webkit.messageHandlers.zqLocal.postMessage(body))); }
  catch (e) { say(tag + ':err:' + (e && e.message || e)); }
}
say('ready');
</script></body></html>
"""
web.loadHTMLString(html, baseURL: URL(string: "http://127.0.0.1:47615/"))
func has(_ prefix: String) -> Bool { inbox.messages.contains { $0.hasPrefix(prefix) } }
func message(_ prefix: String) -> String { inbox.messages.first { $0.hasPrefix(prefix) } ?? "none" }
func js(_ s: String) { web.evaluateJavaScript(s + "; 0") { _, e in if let e { out("jsError", e.localizedDescription) } } }
let projPath = LocalFolders.real(proj.path)

step("load", {}, until: { has("ready") && has("frame:") })
step("frame.report", { out("bridge.frame", message("frame:")); out("bridge.framePicks", picks) }, until: { true })
step("status", { js("call('status', {action: 'status'})") }, until: { has("status:") })
step("status.report", { out("bridge.status", message("status:")) }, until: { true })
step("notPicked", { js("call('notPicked', {action: 'run', folder: '\(projPath)', message: 'BRIDGE', level: 'READ', token: '\(token)'})") }, until: { has("notPicked:") })
step("notPicked.report", { out("bridge.notPicked", message("notPicked:")) }, until: { true })
step("pickHome", { nextFolder = home; js("call('pickHome', {action: 'pick'})") }, until: { has("pickHome:") })
step("pickHome.report", { out("bridge.pickHome", message("pickHome:")) }, until: { true })
step("pickCancel", { nextFolder = nil; js("call('pickCancel', {action: 'pick'})") }, until: { has("pickCancel:") })
step("pickCancel.report", { out("bridge.pickCancel", message("pickCancel:")) }, until: { true })
step("pick", { nextFolder = proj; js("call('pick', {action: 'pick'})") }, until: { has("pick:") })
step("pick.report", { out("bridge.pick", message("pick:")); out("bridge.folders", web.localFolders.all.joined(separator: ",")) }, until: { true })
// 受控历史来自临时 HOME；用默认 roots() 验证桥真正走了隔离后的 Foundation 家目录。
let remembered = tmp.appendingPathComponent("remembered-project")
step("history.fixture", {
    try! fm.createDirectory(at: remembered.appendingPathComponent(".zhiqu"), withIntermediateDirectories: true)
    let metadata = home.appendingPathComponent(".zhiqu")
    try! fm.createDirectory(at: metadata, withIntermediateDirectories: true)
    let data = try! JSONSerialization.data(withJSONObject: ["sessions": ["fixture": ["root": LocalFolders.real(remembered.path)]]])
    try! data.write(to: metadata.appendingPathComponent("app-sessions.json"))
    out("fixture.controlledHistory", LocalHistory.roots() == [LocalFolders.real(remembered.path)])
    js("call('rememberedStatus', {action: 'status'})")
}, until: { has("rememberedStatus:") })
step("history.report", { out("bridge.rememberedStatus", message("rememberedStatus:")) }, until: { true })
// 确认写盘：只写选过的文件夹里的相对路径；基线不符、软链指到外面、没选过的，一个字节都不写
let outside = tmp.appendingPathComponent("outside")
try! fm.createDirectory(at: outside, withIntermediateDirectories: true)
try! fm.createSymbolicLink(at: proj.appendingPathComponent("out"), withDestinationURL: outside)
let baseline = LocalDrafts.sha256(try! Data(contentsOf: proj.appendingPathComponent("a.txt")))
func applyBody(_ files: [[String: Any]], folder: String = projPath) -> String {
    json(["action": "apply", "folder": folder, "files": files] as [String: Any])
}
step("applyEscape", { js("call('applyEscape', \(applyBody([["path": "../x", "content": "no", "baseline": "ABSENT"]])))") }, until: { has("applyEscape:") })
step("applyEscape.report", { out("bridge.applyEscape", message("applyEscape:")) }, until: { true })
step("applyLink", { js("call('applyLink', \(applyBody([["path": "out/p.txt", "content": "no", "baseline": "ABSENT"]])))") }, until: { has("applyLink:") })
step("applyLink.report", { out("bridge.applyLink", message("applyLink:")); out("bridge.applyLinkDisk", fm.fileExists(atPath: outside.appendingPathComponent("p.txt").path)) }, until: { true })
step("applyStale", { js("call('applyStale', \(applyBody([["path": "a.txt", "content": "no\n", "baseline": "ABSENT"]])))") }, until: { has("applyStale:") })
step("applyStale.report", {
    out("bridge.applyStale", message("applyStale:"))
    out("bridge.applyStaleDisk", ((try? String(contentsOf: proj.appendingPathComponent("a.txt"), encoding: .utf8)) ?? "").replacingOccurrences(of: "\n", with: "\\n"))
}, until: { true })
step("applyOk", { js("call('applyOk', \(applyBody([["path": "a.txt", "content": "next\n", "baseline": baseline]])))") }, until: { has("applyOk:") })
step("applyOk.report", {
    out("bridge.applyOk", message("applyOk:"))
    out("bridge.applyOkDisk", ((try? String(contentsOf: proj.appendingPathComponent("a.txt"), encoding: .utf8)) ?? "").replacingOccurrences(of: "\n", with: "\\n"))
}, until: { true })
step("applyAgain", { js("call('applyAgain', \(applyBody([["path": "a.txt", "content": "next\n", "baseline": baseline]])))") }, until: { has("applyAgain:") })
step("applyAgain.report", { out("bridge.applyAgain", message("applyAgain:")) }, until: { true })
step("read", { js("call('read', \(json(["action": "read", "folder": projPath, "path": "a.txt"])))") }, until: { has("read:") })
step("read.report", { out("bridge.read", message("read:")) }, until: { true })
step("readOut", { js("call('readOut', \(json(["action": "read", "folder": projPath, "path": "out/p.txt"])))") }, until: { has("readOut:") })
step("readOut.report", { out("bridge.readOut", message("readOut:")) }, until: { true })
step("applyOther", { js("call('applyOther', \(applyBody([["path": "a.txt", "content": "x", "baseline": "ABSENT"]], folder: outside.path)))") }, until: { has("applyOther:") })
step("applyOther.report", { out("bridge.applyOther", message("applyOther:")) }, until: { true })
step("off", { js("call('off', {action: 'run', folder: '\(projPath)', message: 'BRIDGE', level: 'OFF', token: '\(token)'})") }, until: { has("off:") })
step("off.report", { out("bridge.off", message("off:")) }, until: { true })
step("badToken", { js("call('badToken', {action: 'run', folder: '\(projPath)', message: 'BRIDGE', level: 'READ', token: 'eyJhbGciOiJIUzI1NiJ9.x.y'})") }, until: { has("badToken:") })
step("badToken.report", { out("bridge.badToken", message("badToken:")) }, until: { true })
// 页面多塞一个服务器地址、一个根目录：外壳不看（假网关记得住请求，Java 那边看请求到了它那里）
step("run", timeout: 30, {
    js("call('run', {action: 'run', folder: '\(projPath)', message: 'BRIDGE', level: 'READ', model: 7, token: '\(token)', server: 'http://127.0.0.1:1', root: '/', home: '/tmp'})")
}, until: { inbox.messages.contains { $0.hasPrefix("ev:") && $0.contains("\"type\":\"exit\"") } })
step("run.report", {
    out("bridge.run", message("run:"))
    let events = inbox.messages.filter { $0.hasPrefix("ev:") }
    out("bridge.events", events.count)
    out("bridge.result", events.first { $0.contains("\"type\":\"result\"") }.map { $0.replacingOccurrences(of: "\n", with: " ") } ?? "none")
    out("bridge.eventLeak", events.contains { $0.contains(token) })
    out("bridge.runIds", Set(events.compactMap { e -> String? in
        guard let d = e.dropFirst(3).data(using: .utf8), let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return nil }
        return o["runId"] as? String
    }).sorted().joined(separator: ","))
}, until: { true })

// —— 六、真实导航销毁文档后恢复：假宿主只在测试临时目录运行，不调用模型或用户命令 ——
let snapshotHost = tmp.appendingPathComponent("snapshot.mjs")
let snapshotStarts = tmp.appendingPathComponent("snapshot-starts.txt")
try! """
import readline from 'node:readline';
import fs from 'node:fs';
const rl = readline.createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let run;
const finish = () => {
  send(run.message === 'FATAL'
    ? {type:'fatal', message:'snapshot fatal ' + run.local.token}
    : {type:'result', conclusion:'导航后完成 ' + run.local.token, drafts:[]});
  rl.close();
  process.stdin.destroy();
};
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'stop') { finish(); return; }
  if (m.type !== 'run') return;
  run = m;
  fs.appendFileSync(\(json(snapshotStarts.path)), run.message + '\\n');
  const count = run.message === 'NAV' ? 405 : 1;
  for (let i = 0; i < count; i++) send({type:'trace', step:{id:'s-' + i, status:'running', text:run.local.token}});
  if (count > 100) send({type:'trace', step:{id:'s-100', status:'done', text:'中间更新'}});
  send({type:'trace', step:{id:'s-' + (count - 1), status:'done', text:'最新版本'}});
  if (run.message !== 'NAV') finish();
});
""".write(to: snapshotHost, atomically: true, encoding: .utf8)
var snapshotConfig = config
snapshotConfig.host = snapshotHost
func bridgeCall(_ tag: String, _ body: [String: Any]) { js("call(\(json(tag)), \(json(body)))") }
func snapshotRun(_ id: String?, _ text: String = "FAST") -> [String: Any] {
    var body: [String: Any] = ["action": "run", "folder": projPath, "message": text, "level": "READ", "token": token,
                               "history": [["role": "user", "content": "REQUEST-HISTORY-SECRET"]]]
    if let id { body["clientRunId"] = id }
    return body
}
func replyBody(_ tag: String) -> [String: Any] {
    let value = message(tag + ":ok:").dropFirst((tag + ":ok:").count)
    guard let data = value.data(using: .utf8) else { return [:] }
    return ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any]) ?? [:]
}
func reportSnapshot(_ tag: String) { out("snapshot." + tag, message(tag + ":")) }
func navigate(_ page: String) {
    // 假网关是另一个本机端口：导航到它之前把应认的端口换成网关的（页面里的 zqLocal / 主框架桥也要过）。
    web.expectedPortOverride = Int(gateway.port ?? 80)
    web.load(URLRequest(url: gateway.appendingPathComponent("desktop-local-check/" + page)))
}
step("snapshot.original", {
    web.localAgent = LocalAgent(config: snapshotConfig)
    navigate("original")
}, until: { has("doc:original") })
for (i, bad) in ["local_bad", "local-x\n", String(repeating: "a", count: 101), "本机-1", ""].enumerated() {
    let tag = "invalid\(i)"
    step(tag, { bridgeCall(tag, snapshotRun(bad)) }, until: { has(tag + ":") && web.localAgent?.running == false })
    step(tag + ".report", { reportSnapshot(tag) }, until: { true })
}
step("snapshot.start", { bridgeCall("navRun", snapshotRun("local-navigation", "NAV")) }, until: {
    has("navRun:") && inbox.messages.contains { $0.hasPrefix("ev:") && $0.contains("s-404") }
})
step("snapshot.duplicate", {
    web.localAgent?.config.timeoutMs = 555
    web.localAgent?.config.maxRounds = 55
    bridgeCall("duplicate", snapshotRun("local-navigation", "NAV"))
}, until: { has("duplicate:") })
step("snapshot.busy", {
    web.localAgent?.config = snapshotConfig
    bridgeCall("busyRun", snapshotRun("local-other"))
}, until: { has("busyRun:") })
step("snapshot.busyResume", { bridgeCall("busyResume", ["action": "resume", "runId": "local-other"]) }, until: { has("busyResume:") })
step("snapshot.away", { navigate("away") }, until: { has("doc:away") })
step("snapshot.destroyed", { js("say('destroyed:' + (typeof window.oldDocument === 'undefined'))") }, until: { has("destroyed:") })
step("snapshot.running", { bridgeCall("runningResume", ["action": "resume", "runId": "local-navigation"]) }, until: { has("runningResume:") })
step("snapshot.ackRunning", { bridgeCall("ackRunning", ["action": "ack", "runId": "local-navigation"]) }, until: { has("ackRunning:") })
step("snapshot.afterAckRunning", { bridgeCall("afterAckRunning", ["action": "resume", "runId": "local-navigation"]) }, until: { has("afterAckRunning:") })
step("snapshot.blank", { web.loadHTMLString("<script>webkit.messageHandlers.t.postMessage('doc:blank')</script>", baseURL: nil) }, until: { has("doc:blank") })
step("snapshot.blankSecurity", {
    js("webkit.messageHandlers.zqLocal.postMessage({action:'resume',runId:'local-navigation'}).then(r=>webkit.messageHandlers.t.postMessage('blank:ok'),e=>webkit.messageHandlers.t.postMessage('blank:err:' + e.message))")
}, until: { has("blank:") })
step("snapshot.finishOffSite", { web.localAgent?.stop() }, until: { web.localAgent?.running == false })
step("snapshot.restore", { navigate("restored") }, until: { has("doc:restored") })
step("snapshot.resume", { bridgeCall("resume", ["action": "resume", "runId": "local-navigation"]) }, until: { has("resume:") })
step("snapshot.other", { bridgeCall("other", ["action": "resume", "runId": "local-unrelated"]) }, until: { has("other:") })
step("snapshot.duplicateDone", { bridgeCall("duplicateDone", snapshotRun("local-navigation", "NAV")) }, until: { has("duplicateDone:") })
step("snapshot.duplicateSecurity", {
    var body = snapshotRun("local-navigation")
    body["token"] = "invalid"
    bridgeCall("duplicateBadToken", body)
}, until: { has("duplicateBadToken:") })
step("snapshot.duplicateFolder", {
    var body = snapshotRun("local-navigation")
    body["folder"] = outside.path
    bridgeCall("duplicateBadFolder", body)
}, until: { has("duplicateBadFolder:") })
step("snapshot.report", {
    for tag in ["navRun", "duplicate", "busyRun", "busyResume", "other", "duplicateDone", "duplicateBadToken", "duplicateBadFolder"] { reportSnapshot(tag) }
    let resumed = replyBody("resume"), running = replyBody("runningResume")
    out("snapshot.destroyed", message("destroyed:"))
    out("snapshot.blankSecurity", message("blank:"))
    out("snapshot.frameSecurity", message("snapshotFrame:"))
    out("snapshot.ackFrameSecurity", message("snapshotAckFrame:"))
    out("snapshot.resumeFound", resumed["found"] as? Bool ?? false)
    out("snapshot.running", running["running"] as? Bool ?? false)
    out("snapshot.runningResultNull", running["result"] is NSNull)
    out("snapshot.ackRunningKept", replyBody("afterAckRunning")["found"] as? Bool ?? false)
    out("snapshot.finished", resumed["running"] as? Bool ?? true)
    let events = (resumed["events"] as? [[String: Any]]) ?? []
    out("snapshot.traceCount", events.count)
    out("snapshot.traceFirst", (events.first?["step"] as? [String: Any])?["id"] ?? "none")
    out("snapshot.traceLast", (events.last?["step"] as? [String: Any])?["id"] ?? "none")
    out("snapshot.traceLatest", (events.last?["step"] as? [String: Any])?["status"] ?? "none")
    let middle = events.count > 95 ? events[95]["step"] as? [String: Any] : nil
    out("snapshot.traceMiddle", "\(middle?["id"] ?? "none"):\(middle?["status"] ?? "none")")
    out("snapshot.traceRunIds", Set(events.compactMap { $0["runId"] as? String }).sorted().joined(separator: ","))
    out("snapshot.terminal", json(resumed["result"] ?? [:]))
    out("snapshot.leak", json(resumed).contains(token) || json(resumed).contains("REQUEST-HISTORY-SECRET") || resumed["folder"] != nil || resumed["token"] != nil)
    out("snapshot.starts", ((try? String(contentsOf: snapshotStarts, encoding: .utf8)) ?? "").split(separator: "\n").count)
    let actualRunId = replyBody("navRun")["runId"] as? String ?? "none"
    out("snapshot.noTerminalEvent", !inbox.messages.contains { $0.hasPrefix("ev:") && $0.contains("\"runId\":\"\(actualRunId)\"") && $0.contains("\"type\":\"result\"") })
}, until: { true })
step("snapshot.ack", { bridgeCall("ack", ["action": "ack", "runId": "local-navigation"]) }, until: { has("ack:") })
step("snapshot.ackedResume", { bridgeCall("ackedResume", ["action": "resume", "runId": "local-navigation"]) }, until: { has("ackedResume:") })
step("snapshot.acked.report", { reportSnapshot("ackedResume") }, until: { true })
// 启动失败不能留下缓存；即刻输出的 result/fatal 不能被 exit 覆盖。
step("snapshot.missing", {
    web.localAgent = LocalAgent(config: missing)
    bridgeCall("missingRun", snapshotRun("local-missing"))
}, until: { has("missingRun:") })
step("snapshot.missingResume", { bridgeCall("missingResume", ["action": "resume", "runId": "local-missing"]) }, until: { has("missingResume:") })
step("snapshot.fatal", {
    web.localAgent = LocalAgent(config: snapshotConfig)
    bridgeCall("fatalRun", snapshotRun("local-fatal", "FATAL"))
}, until: { has("fatalRun:") && web.localAgent?.running == false })
step("snapshot.fatalResume", { bridgeCall("fatalResume", ["action": "resume", "runId": "local-fatal"]) }, until: { has("fatalResume:") })
step("snapshot.failure.report", { reportSnapshot("missingRun"); reportSnapshot("missingResume"); reportSnapshot("fatalResume") }, until: { true })
// clientRunId 与 legacy 编号相撞时，legacy 仍给 local-<seq>，但不能覆盖旧快照。
step("snapshot.collision", { bridgeCall("collision", snapshotRun("local-2")) }, until: { has("collision:") && web.localAgent?.running == false })
step("snapshot.legacy", { bridgeCall("legacy", snapshotRun(nil)) }, until: { has("legacy:") && web.localAgent?.running == false })
step("snapshot.legacy.report", { reportSnapshot("legacy") }, until: { true })
for i in 0..<9 {
    let tag = "cache\(i)"
    step(tag, { bridgeCall(tag, snapshotRun("local-cache-\(i)")) }, until: { has(tag + ":") && web.localAgent?.running == false })
}
for i in 0..<9 {
    let tag = "cached\(i)"
    step(tag, { bridgeCall(tag, ["action": "resume", "runId": "local-cache-\(i)"]) }, until: { has(tag + ":") })
    step(tag + ".report", { reportSnapshot(tag) }, until: { true })
}

step("snapshot.fullLive", { bridgeCall("fullLive", snapshotRun("local-cache-live", "NAV")) }, until: { has("fullLive:") && web.localAgent?.running == true })
step("snapshot.fullBusy", { bridgeCall("fullBusy", snapshotRun("local-cache-rejected")) }, until: { has("fullBusy:") })
for (tag, id) in [("fullLiveResume", "local-cache-live"), ("fullEvicted", "local-cache-1"),
                  ("fullKept", "local-cache-2"), ("fullRejected", "local-cache-rejected")] {
    step(tag, { bridgeCall(tag, ["action": "resume", "runId": id]) }, until: { has(tag + ":") })
    step(tag + ".report", { reportSnapshot(tag) }, until: { true })
}
step("snapshot.fullStop", { bridgeCall("fullStop", ["action": "stop"]) }, until: { has("fullStop:") && web.localAgent?.running == false })
step("snapshot.fullMissing", {
    web.localAgent?.config.node = missing.node
    bridgeCall("fullMissing", snapshotRun("local-cache-missing"))
}, until: { has("fullMissing:") })
step("snapshot.fullMissingResume", { bridgeCall("fullMissingResume", ["action": "resume", "runId": "local-cache-missing"]) }, until: { has("fullMissingResume:") })
step("snapshot.fullKeptAfterFailure", { bridgeCall("fullKeptAfterFailure", ["action": "resume", "runId": "local-cache-2"]) }, until: { has("fullKeptAfterFailure:") })
step("snapshot.full.report", {
    for tag in ["fullBusy", "fullMissing", "fullMissingResume", "fullKeptAfterFailure"] { reportSnapshot(tag) }
    web.localAgent?.config = snapshotConfig
}, until: { true })
// 100 个 ASCII 字符仍是合法的任务编号。
let boundaryId = String(repeating: "a", count: 100)
step("snapshot.boundary", { bridgeCall("boundary", snapshotRun(boundaryId)) }, until: { has("boundary:") && web.localAgent?.running == false })
step("snapshot.boundary.report", { reportSnapshot("boundary") }, until: { true })

// —— 七、干活中途补充（第一百五十三轮）：真宿主、假网关。STEER-RUN 的第一次模型调用停 2.5 秒，这时补一句；
// 看到补充（STEER-ADD）的那次调用把它说出来。外壳要把 say 交给宿主、把 say_ack 交回页面、把 steered 转给页面并记进快照 ——
web.localAgent?.config = config
func sayBody(_ runId: String, _ text: String) -> [String: Any] { ["action": "say", "runId": runId, "text": text] }
step("steer.start", {
    web.localAgent = LocalAgent(config: config)
    var body = snapshotRun("local-steer", "STEER-RUN")
    body["model"] = 7
    bridgeCall("steerRun", body)
}, until: { has("steerRun:") && web.localAgent?.running == true })
step("steer.wrong", { bridgeCall("steerWrong", sayBody("local-other", "别的那一轮")) }, until: { has("steerWrong:") })
step("steer.empty", { bridgeCall("steerEmpty", sayBody("local-steer", "   ")) }, until: { has("steerEmpty:") })
step("steer.long", { bridgeCall("steerLong", sayBody("local-steer", String(repeating: "长", count: 4001))) }, until: { has("steerLong:") })
var steerAsked = Date()
var steerAnswered = 0.0
step("steer.say", { steerAsked = Date(); bridgeCall("steerSay", sayBody("local-steer", "STEER-ADD 用 pytest")) }, until: { has("steerSay:") })
step("steer.sayTime", { steerAnswered = Date().timeIntervalSince(steerAsked) }, until: { true })
step("steer.finish", timeout: 30, {}, until: {
    inbox.messages.contains { $0.hasPrefix("ev:") && $0.contains("\"runId\":\"local-steer\"") && $0.contains("\"type\":\"exit\"") }
})
step("steer.after", { bridgeCall("steerAfter", sayBody("local-steer", "收尾之后")) }, until: { has("steerAfter:") })
step("steer.resume", { bridgeCall("steerResume", ["action": "resume", "runId": "local-steer"]) }, until: { has("steerResume:") })
step("steer.report", {
    for tag in ["steerRun", "steerWrong", "steerEmpty", "steerLong", "steerSay", "steerAfter"] { out("steer." + tag, message(tag + ":")) }
    // 模型调用停着的时候就该知道收没收下（宿主读输入不等模型），远不到 2.5 秒
    out("steer.sayFast", steerAnswered < 2)
    let events = inbox.messages.filter { $0.hasPrefix("ev:") && $0.contains("\"runId\":\"local-steer\"") }
    out("steer.steeredEvent", events.first { $0.contains("\"type\":\"steered\"") } ?? "none")
    out("steer.steerStep", events.contains { $0.contains("\"kind\":\"steer\"") })
    out("steer.ackLeak", events.contains { $0.contains("say_ack") })
    out("steer.result", (events.first { $0.contains("\"type\":\"result\"") } ?? "none").replacingOccurrences(of: "\n", with: " "))
    let resumed = replyBody("steerResume")
    out("steer.snapshotSteered", ((resumed["events"] as? [[String: Any]]) ?? []).contains { $0["type"] as? String == "steered" })
}, until: { true })
// 宿主不回音（假宿主只认 run / stop）：到点当没收下；没在跑的时候直接 false
var silentConfig = snapshotConfig
silentConfig.sayTimeout = 1
let silent = LocalAgent(config: silentConfig)
var silentAccepted: [Bool] = []
var silentAt = Date()
var silentSeconds = 0.0
step("steer.idle", { silent.say("没在跑") { silentAccepted.append($0) } }, until: { silentAccepted.count == 1 })
step("steer.silentStart", { out("steer.silentStarted", silent.start(request("NAV", level: "READ"), root: projPath) { _ in } ?? "ok") }, until: { silent.running })
step("steer.silent", timeout: 6, { silentAt = Date(); silent.say("没人回") { silentAccepted.append($0); silentSeconds = Date().timeIntervalSince(silentAt) } },
     until: { silentAccepted.count == 2 })
step("steer.silentStop", timeout: 10, { silent.stop() }, until: { !silent.running })
step("steer.silent.report", {
    out("steer.silentAccepted", silentAccepted.map { "\($0)" }.joined(separator: ","))
    out("steer.silentSeconds", String(format: "%.1f", silentSeconds))
}, until: { true })
// 等着回音的时候宿主退了（叫停）：收尾时一律当没收下，不能等到 30 秒的超时
var patientConfig = snapshotConfig
patientConfig.sayTimeout = 30
let patient = LocalAgent(config: patientConfig)
var patientAccepted: [Bool] = []
step("steer.patientStart", { _ = patient.start(request("NAV", level: "READ"), root: projPath) { _ in } }, until: { patient.running })
step("steer.patient", timeout: 12, {
    patient.say("退了还在等") { patientAccepted.append($0) }
    patient.stop()
}, until: { !patientAccepted.isEmpty && !patient.running })
step("steer.patient.report", { out("steer.patientAccepted", patientAccepted.map { "\($0)" }.joined(separator: ",")) }, until: { true })

// —— 八、本机结构化决策（第一百六十二轮）：真宿主 + 假网关 + 真 zqLocal 桥。问题进页面和快照；
// 外壳校验完整答案，第一次有效、相同答案幂等、冲突不覆盖；停止后的迟到答案拒收 ——
func decisionAnswer(_ runId: String, _ answers: [[String: Any]], id: String = "d1") -> [String: Any] {
    ["action": "answer", "runId": runId, "decisionId": id, "answers": answers]
}
let decisionAnswers: [[String: Any]] = [
    ["questionId": "q1", "optionId": "o1"],
    ["questionId": "q2", "optionId": "__other__", "otherText": "用真 WebKit 验证"]
]
step("decision.start", {
    web.localAgent = LocalAgent(config: config)
    var body = snapshotRun("local-decision", "DECIDE-RUN")
    body["model"] = 7
    body["userDecision"] = true
    bridgeCall("decisionRun", body)
}, until: {
    has("decisionRun:") && inbox.messages.contains { $0.hasPrefix("ev:") && $0.contains("\"runId\":\"local-decision\"") && $0.contains("\"type\":\"question\"") }
})
step("decision.invalid", { bridgeCall("decisionInvalid", decisionAnswer("local-decision", [decisionAnswers[0]])) }, until: { has("decisionInvalid:") })
step("decision.emptyOther", {
    bridgeCall("decisionEmptyOther", decisionAnswer("local-decision", [decisionAnswers[0], ["questionId": "q2", "optionId": "__other__", "otherText": "  "]]))
}, until: { has("decisionEmptyOther:") })
step("decision.wrongRun", { bridgeCall("decisionWrongRun", decisionAnswer("local-other", decisionAnswers)) }, until: { has("decisionWrongRun:") })
step("decision.unknown", { bridgeCall("decisionUnknown", decisionAnswer("local-decision", decisionAnswers, id: "missing")) }, until: { has("decisionUnknown:") })
step("decision.resumePending", { bridgeCall("decisionResumePending", ["action": "resume", "runId": "local-decision"]) }, until: { has("decisionResumePending:") })
step("decision.answers", {
    // 同一批连发，不能等第一轮收尾后才发 duplicate（那测到的是迟到答案，不是幂等）
    bridgeCall("decisionAnswer", decisionAnswer("local-decision", decisionAnswers))
    bridgeCall("decisionDuplicate", decisionAnswer("local-decision", [decisionAnswers[0],
        ["questionId": "q2", "optionId": "__other__", "otherText": "  用真 WebKit 验证\n"]]))
    bridgeCall("decisionConflict", decisionAnswer("local-decision", [["questionId": "q1", "optionId": "o2"], decisionAnswers[1]]))
}, until: { has("decisionAnswer:") && has("decisionDuplicate:") && has("decisionConflict:") })
step("decision.finish", timeout: 30, {}, until: {
    inbox.messages.contains { $0.hasPrefix("ev:") && $0.contains("\"runId\":\"local-decision\"") && $0.contains("\"type\":\"exit\"") }
})
step("decision.after", { bridgeCall("decisionAfter", decisionAnswer("local-decision", decisionAnswers)) }, until: { has("decisionAfter:") })
step("decision.resumeResolved", { bridgeCall("decisionResumeResolved", ["action": "resume", "runId": "local-decision"]) }, until: { has("decisionResumeResolved:") })
step("decision.report", {
    for tag in ["decisionRun", "decisionInvalid", "decisionEmptyOther", "decisionWrongRun", "decisionUnknown", "decisionAnswer", "decisionDuplicate", "decisionConflict", "decisionAfter"] {
        out("decision." + tag, message(tag + ":"))
    }
    let events = inbox.messages.filter { $0.hasPrefix("ev:") && $0.contains("\"runId\":\"local-decision\"") }
    out("decision.question", events.first { $0.contains("\"type\":\"question\"") } ?? "none")
    out("decision.result", events.first { $0.contains("\"type\":\"result\"") } ?? "none")
    let pending = replyBody("decisionResumePending"), resolved = replyBody("decisionResumeResolved")
    out("decision.pendingSnapshot", ((pending["events"] as? [[String: Any]]) ?? []).contains { $0["type"] as? String == "question" })
    out("decision.resolvedSnapshot", ((resolved["events"] as? [[String: Any]]) ?? []).contains { $0["type"] as? String == "question_resolved" })
}, until: { true })
step("decision.stopStart", {
    web.localAgent = LocalAgent(config: config)
    var body = snapshotRun("local-decision-stop", "DECIDE-WAIT")
    body["model"] = 7
    body["userDecision"] = true
    bridgeCall("decisionStopRun", body)
}, until: {
    has("decisionStopRun:") && inbox.messages.contains { $0.hasPrefix("ev:") && $0.contains("\"runId\":\"local-decision-stop\"") && $0.contains("\"type\":\"question\"") }
})
step("decision.stop", timeout: 15, { bridgeCall("decisionStop", ["action": "stop"]) }, until: { web.localAgent?.running == false })
step("decision.stopLate", { bridgeCall("decisionStopLate", decisionAnswer("local-decision-stop", decisionAnswers)) }, until: { has("decisionStopLate:") })
step("decision.stopReport", {
    out("decision.stopReply", message("decisionStopLate:"))
    out("decision.stopResult", inbox.messages.first { $0.hasPrefix("ev:") && $0.contains("\"runId\":\"local-decision-stop\"") && $0.contains("\"type\":\"result\"") } ?? "none")
}, until: { true })

// 真 WKWebView 载入发布的 ai-assistant.js，用真实面板点选本机问题，不把它简化成只发 JSON。
step("decision.nativeUiLoad", {
    web.localAgent = LocalAgent(config: config)
    navigate("native-ui")
}, until: { has("nativeReady") })
step("decision.nativeUiStart", {
    js("startNativeDecision(\(json(projPath)), \(json(token)))")
}, until: {
    inbox.messages.contains { $0.hasPrefix("nativeEvent:") && $0.contains("\"runId\":\"local-native-ui\"") && $0.contains("\"type\":\"question\"") }
})
step("decision.nativeUiAnswer", {
    js("""
    (() => {
      const p = document.querySelector('#zq-decision');
      say('nativePanel:' + p.innerText.replace(/\\n/g, ' | '));
      say('nativeInitialDisabled:' + p.querySelector('[data-decision-submit]').disabled);
      p.querySelector('[data-decision-option="o1"]').click();
      p.querySelector('[data-decision-move="1"]').click();
      p.querySelector('[data-decision-option="__other__"]').click();
      const input = p.querySelector('[data-decision-other]');
      input.value = '用真 WebKit 验证';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      say('nativeComplete:' + !p.querySelector('[data-decision-submit]').disabled + ':' + p.querySelector('.zq-decision-progress').textContent);
    })()
    """)
}, until: { has("nativeComplete:") })
step("decision.nativeUiSubmit", timeout: 30, {
    js("(() => { const b = document.querySelector('[data-decision-submit]'); b.click(); document.querySelector('[data-decision-submit]').click(); })()")
}, until: { has("nativeResult:") && has("nativePanelHidden:") })
step("decision.nativeUiReport", {
    for tag in ["nativePanel", "nativeInitialDisabled", "nativeComplete", "nativeResult", "nativePanelHidden"] {
        out("decision." + tag, message(tag + ":").replacingOccurrences(of: "\n", with: " "))
    }
    out("decision.nativeDiagnostics", inbox.messages.filter {
        $0.hasPrefix("nativeError:") || $0 == "nativeModuleLoaded" || $0 == "nativeReady"
    }.joined(separator: " | "))
}, until: { true })

// 迷你窗那样没设 localAgent 的页面：一律说没有
let mini = PageView(frame: NSRect(x: 0, y: 0, width: 300, height: 68), persistent: false)
mini.expectedPortOverride = 47615   // 迷你窗的页面也是 47615
let miniInbox = Inbox()
mini.configuration.userContentController.add(miniInbox, name: "t")
step("mini", {
    mini.loadHTMLString("<script>webkit.messageHandlers.zqLocal.postMessage({action:'status'}).then(r => webkit.messageHandlers.t.postMessage('mini:ok:' + JSON.stringify(r)), e => webkit.messageHandlers.t.postMessage('mini:err:' + e.message));</script>",
                        baseURL: URL(string: "http://127.0.0.1:47615/"))
}, until: { !miniInbox.messages.isEmpty })
step("mini.report", { out("bridge.mini", miniInbox.messages.first ?? "none") }, until: { true })
for action in ["resume", "ack"] {
    step("mini." + action, {
        mini.evaluateJavaScript("webkit.messageHandlers.zqLocal.postMessage({action:'\(action)',runId:'local-cache-live'}).then(r=>webkit.messageHandlers.t.postMessage('\(action):ok'),e=>webkit.messageHandlers.t.postMessage('\(action):err:' + e.message)); 0") { _, _ in }
    }, until: { miniInbox.messages.contains { $0.hasPrefix(action + ":") } })
    step("mini." + action + ".report", { out("snapshot.mini." + action, miniInbox.messages.first { $0.hasPrefix(action + ":") } ?? "none") }, until: { true })
}

// —— 最后：本机记录里的文件夹 + auto 档直接写盘（第二百五十七 / 二百五十八轮）——
// 放在快照那一段之后跑：快照判据里 legacy 编号按 local-<官方序号> 数着，别让这两轮插进去改了号。
// 上一段把主窗口导航到了决策测试页（那页没有 call），先回普通页再经 zqLocal 桥问。
step("tail.load", {
    web.localAgent = LocalAgent(config: config)
    navigate("tail-run")
}, until: { has("doc:tail-run") })
// 本机记录里有的文件夹（命令行 / 本机后端跑过）不用再选一次：读、跑命令都认（第二百五十七轮）
let rememberedReal = LocalFolders.real(remembered.path)
step("historyRead", { js("call('historyRead', \(json(["action": "read", "folder": rememberedReal, "path": "history-new.txt"])))") }, until: { has("historyRead:") })
step("historyRead.report", { out("bridge.historyRead", message("historyRead:")) }, until: { true })
step("historyRun", timeout: 30, { js("call('historyRun', \(json(["action": "run", "folder": rememberedReal, "message": "HISTORY-RUN", "level": "READ", "model": 7, "token": token])))") }, until: {
    has("historyRun:") && web.localAgent?.running == false
})
step("historyRun.report", { out("bridge.historyRun", message("historyRun:")) }, until: { true })
step("historyStatus", { js("call('historyStatus', {action: 'status'})") }, until: { has("historyStatus:") })
step("historyStatus.report", { out("bridge.historyStatus", message("historyStatus:")) }, until: { true })
// auto 档直接写盘、不生成要确认的草稿（第二百五十八轮）：外壳把 level 交给宿主，宿主按 EXEC 认出 auto
step("autoRun", timeout: 30, { js("call('autoRun', \(json(["action": "run", "folder": projPath, "message": "AUTORUN", "level": "EXEC", "model": 7, "token": token])))") }, until: { has("autoRun:") })
step("autoRun.done", {}, until: { has("autoRun:") && web.localAgent?.running == false })
step("autoRun.report", {
    out("bridge.autoRun", message("autoRun:"))
    out("bridge.autoRunDisk", ((try? String(contentsOf: proj.appendingPathComponent("auto.txt"), encoding: .utf8)) ?? "none").replacingOccurrences(of: "\n", with: "\\n"))
    out("bridge.autoRunDrafts", inbox.messages.contains { $0.hasPrefix("ev:") && $0.contains("\"type\":\"result\"") && $0.contains("\"drafts\":[{") } ? "some" : "none")
}, until: { true })


var index = 0
var started = Date()
var actionDone = false
Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
    guard index < steps.count else { defaults.removePersistentDomain(forName: suite); out("done", true); exit(0) }
    let (name, timeout, action, until) = steps[index]
    if !actionDone { action(); actionDone = true; started = Date(); return }
    if until() { index += 1; actionDone = false; return }
    if Date().timeIntervalSince(started) > timeout { out("timeout.\(name)", true); index += 1; actionDone = false }
}
app.run()
