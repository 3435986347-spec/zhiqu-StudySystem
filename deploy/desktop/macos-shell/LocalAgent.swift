// 本机代码助手（第一百二十九轮，docs/desktop-remote-plan.md 第 2 步）：外壳按需起包里的 node，跑命令行那一份宿主
// （Resources/zhiqu-cli/src/host/code-host.js），在用户自己的磁盘上读、在系统沙箱里跑命令；模型和远程工具走服务器的网关，
// 用页面签来的一张「本机代码」令牌（12 小时，只认那几个接口）。协议和后端起它的那一份同一个：stdin 一行 run，stdout 一行一个 JSON
// （question / step / trace / result / fatal），叫停是一行 {"type":"stop"}。干活中途补充（第一百五十三轮，docs/steer-plan.md 第 4 步）：
// 外壳写一行 {"type":"say", id, text}，宿主回 say_ack { id, accepted }；模型读到时宿主说 steered { texts }，没读到的随 result.leftover 交回。
// 结构化决策（第一百六十二轮）：只有新版页面在 run 里声明 userDecision 才开启；外壳把 question 交给页面，复核 answer 后回 question_result。
//
// 页面从服务器来，里面有 AI 写的和导入的内容，不全信：run 里要紧的字段外壳自己定 ——
//   - 根目录只认用户在这台电脑上选过 / 用过的文件夹（LocalFolders 与 ~/.zhiqu 里记录过的，不含家目录），页面说不出别的路径；
//   - 服务器地址是外壳自己的 Server.url（令牌只发给自己的网站）；家目录、联网档、时间和轮数也是外壳的。
// 页面能给的是：用哪个授权过的文件夹、这句话、前面的对话、模型、思考档位、档位（READ / WRITE / EXEC）、/init /review、令牌。
//
// 单独一个文件、没有顶层代码：DesktopLocalAgentTest 把它和检查程序一起编译、真起 node 跑。

import AppKit
import CryptoKit
import Foundation

/// 用户在系统选框里选过的项目文件夹（存在偏好设置里，最多 20 个，最近选的在前）。本机代码在这里跑；
/// 另外 `~/.zhiqu` 里记录过、还在的（命令行 / 本机后端用过的）也算授权，见 PageView.authorizedFolder（第二百五十七轮）。
final class LocalFolders {
    static let key = "localFolders"
    static let limit = 20
    let defaults: UserDefaults
    let home: String

    init(defaults: UserDefaults = .standard, home: String = NSHomeDirectory()) {
        self.defaults = defaults
        self.home = LocalFolders.real(home)
    }

    /// 真实路径（解软链、去掉 /./..）：同一个文件夹两种写法要认成一个。不用 URL.resolvingSymlinksInPath ——
    /// 它会把 /private/var、/private/tmp 反过来写成 /var、/tmp（实测），和宿主、沙箱算的真实路径对不上
    static func real(_ path: String) -> String {
        let std = URL(fileURLWithPath: path).standardizedFileURL.path
        guard let resolved = realpath(std, nil) else { return std }
        defer { free(resolved) }
        return String(cString: resolved)
    }

    static func isDirectory(_ path: String) -> Bool {
        var dir: ObjCBool = false
        return FileManager.default.fileExists(atPath: path, isDirectory: &dir) && dir.boolValue
    }

    /// 还在的那些（删掉、挪走了的不列）
    var all: [String] { (defaults.stringArray(forKey: Self.key) ?? []).filter(LocalFolders.isDirectory) }

    /// 记下一个刚选好的。不收根目录、家目录本身和装着家目录的（整个家目录当工作区，沙箱「读不到家目录」就没了意义）
    func add(_ url: URL) -> (path: String?, error: String?) {
        let p = LocalFolders.real(url.path)
        if p == "/" || p == home || home.hasPrefix(p.hasSuffix("/") ? p : p + "/") {
            return (nil, "不能把整个家目录（或者装着它的文件夹）当项目文件夹，选一个具体的项目")
        }
        guard LocalFolders.isDirectory(p) else { return (nil, "这个文件夹不在了") }
        var list = (defaults.stringArray(forKey: Self.key) ?? []).filter { $0 != p }
        list.insert(p, at: 0)
        defaults.set(Array(list.prefix(Self.limit)), forKey: Self.key)
        return (p, nil)
    }

    /// 页面说的那个是不是选过的（按真实路径比，比完还要在）
    func contains(_ path: String) -> Bool {
        !path.isEmpty && all.contains(LocalFolders.real(path))
    }
}

/// 页面要跑的一轮。只收认得的字段、认得的值；别的（服务器地址、根目录的任意路径……）一概不看
struct LocalRunRequest {
    let folder: String
    let message: String
    let history: [[String: String]]
    let modelId: Int?
    let effort: String?
    let level: String
    let command: String?
    let token: String
    let userDecision: Bool
    /// 这段对话的会话记录叫什么（第一百四十五轮）：宿主在项目的 .zhiqu/sessions/ 里开同名的记录，命令行的 /resume 看得见。
    /// 只认 [A-Za-z0-9_-]{1,64}（拼进文件名），认不出就当没给 —— 宿主照旧不记
    var sessionId: String? = nil

    static let levels = ["READ", "WRITE", "EXEC"]
    static let efforts = ["instant", "medium", "high", "extra", "max"]
    static let maxMessage = 200_000
    static let maxHistory = 200

    /// 认得就返回请求，认不得返回说给页面的原因
    static func parse(_ body: [String: Any]) -> (LocalRunRequest?, String?) {
        guard let folder = body["folder"] as? String, !folder.isEmpty else { return (nil, "没说用哪个项目文件夹") }
        guard let level = body["level"] as? String, levels.contains(level) else { return (nil, "档位是关的（close）或者认不出：本机代码要 plan / manual / auto") }
        guard let token = body["token"] as? String, token.range(of: "^zqp_[A-Za-z0-9_-]{16,200}$", options: .regularExpression) != nil else {
            return (nil, "没拿到本机代码的登录令牌")
        }
        // context（第二百六十九轮）：只算这段会话的上下文占用，可以不带话；宿主只读记录，不调模型
        let command = (body["command"] as? String).flatMap { ["init", "review", "context"].contains($0) ? $0 : nil }
        let message = (body["message"] as? String) ?? ""
        if message.isEmpty && command == nil { return (nil, "没有要做的事") }
        if message.count > maxMessage { return (nil, "这句话太长了") }
        var history: [[String: String]] = []
        for item in ((body["history"] as? [Any]) ?? []).suffix(maxHistory) {
            guard let m = item as? [String: Any], let role = m["role"] as? String, ["user", "assistant"].contains(role),
                  let content = m["content"] as? String else { continue }
            var entry = ["role": role, "content": String(content.prefix(maxMessage))]
            // 消息号（第一百四十五轮）：宿主拿它和会话记录对账，只认正整数
            if let n = (m["id"] as? NSNumber)?.int64Value ?? (m["id"] as? String).flatMap({ Int64($0) }), n > 0 { entry["id"] = String(n) }
            history.append(entry)
        }
        let modelId: Int? = (body["model"] as? Int) ?? (body["model"] as? String).flatMap { Int($0) }
        let effort = (body["effort"] as? String).flatMap { efforts.contains($0) ? $0 : nil }
        let sessionId = (body["sessionId"] as? String).flatMap {
            $0.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil ? $0 : nil
        }
        return (LocalRunRequest(folder: folder, message: message, history: history, modelId: modelId, effort: effort,
                                level: level, command: command, token: token, userDecision: (body["userDecision"] as? Bool) == true,
                                sessionId: sessionId), nil)
    }
}

/// 起宿主、读它的输出、叫停。一次一轮；所有回调都在主线程
final class LocalAgent {
    private struct DecisionBatch {
        let questions: [[String: Any]]
        var answers: [[String: Any]]?

        static func normalize(questions: [[String: Any]], raw: [Any]) -> (answers: [[String: Any]]?, error: String?) {
            guard raw.count == questions.count else { return (nil, "要回答全部 \(questions.count) 个问题，不能多答或漏答") }
            var byId: [String: [String: Any]] = [:]
            for item in raw {
                guard let answer = item as? [String: Any], let id = answer["questionId"] as? String else {
                    return (nil, "每个答案都要有 questionId")
                }
                guard byId[id] == nil else { return (nil, "问题 \(id) 重复回答了") }
                byId[id] = answer
            }
            var answers: [[String: Any]] = []
            for question in questions {
                guard let id = question["id"] as? String, let answer = byId[id], let optionId = answer["optionId"] as? String else {
                    return (nil, "还有问题没有回答")
                }
                if optionId == "__other__" {
                    guard (question["allowOther"] as? Bool) ?? true else { return (nil, "问题 \(id) 不允许其他输入") }
                    guard let other = answer["otherText"] as? String else { return (nil, "问题 \(id) 的其他输入必须是文字") }
                    let trimmed = other.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !trimmed.isEmpty else { return (nil, "问题 \(id) 的其他输入不能为空") }
                    guard other.utf16.count <= 2000 else { return (nil, "问题 \(id) 的其他输入最多 2000 字") }
                    answers.append(["questionId": id, "optionId": optionId, "otherText": trimmed])
                    continue
                }
                guard let options = question["options"] as? [[String: Any]],
                      options.contains(where: { ($0["id"] as? String) == optionId }) else {
                    return (nil, "问题 \(id) 没有方案 \(optionId)")
                }
                if let other = answer["otherText"], !(other is NSNull),
                   !String(describing: other).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    return (nil, "问题 \(id) 选择了已有方案，不能同时带其他输入")
                }
                answers.append(["questionId": id, "optionId": optionId])
            }
            guard byId.count == questions.count else { return (nil, "答案里有不认识的问题编号") }
            return (answers, nil)
        }
    }

    struct Config {
        var node: URL
        var host: URL
        var server: URL
        var home: String
        var network: String
        /// 这一轮的墙钟预算，毫秒。**0 = 不限**（用户 2026-11-12：每次做到一半就被掐断，下一次又从零开始，
        /// 比跑得久难受得多）。真正兜住「卡死」的是单次模型调用的读超时，不是整轮的墙钟。
        var timeoutMs = 0
        /// 工具循环最多几轮。**0 = 不限**（同上）。原来写死 20、后来 80，用户在桌面上做到一半就撞
        /// 「这一轮用完了 20 轮」，改完的文件、建好的临时脚本全废。`defaults write com.zhiqu.quadrant maxRounds N`
        /// 想自己设一个上限才生效（1–100000）。
        var maxRounds = LocalAgent.roundsSetting()
        /// 中途补的一句等宿主回音（say_ack）最多几秒。宿主读输入是单独的事件循环、马上就回；等不到只可能是卡死了 —— 当没收下，页面排队
        var sayTimeout: Double = 5
    }

    /// 轮数：默认 0 = 不限。`defaults write com.zhiqu.quadrant maxRounds N` 可以自己设一个上限。
    static func roundsSetting(_ defaults: UserDefaults = .standard) -> Int {
        let v = defaults.integer(forKey: "maxRounds")
        return v > 0 ? v : 0
    }

    /// 联网档（用户 2026-11-10 定的「所有人都可以联网」：默认开）。`defaults write com.zhiqu.quadrant sandboxNetwork off` 关
    static func networkSetting(_ defaults: UserDefaults = .standard) -> String {
        let v = defaults.string(forKey: "sandboxNetwork") ?? "on"
        return ["off", "local", "on"].contains(v) ? v : "off"
    }

    /// 包里的位置：Resources/node/bin/node、Resources/zhiqu-cli/src/host/code-host.js
    static func bundled(server: URL, bundle: Bundle = .main) -> Config? {
        guard let res = bundle.resourceURL else { return nil }
        return Config(node: res.appendingPathComponent("node/bin/node"),
                      host: res.appendingPathComponent("zhiqu-cli/src/host/code-host.js"),
                      server: server, home: NSHomeDirectory(), network: networkSetting())
    }

    /// 一行太长就不是宿主在说话了（结果里带着草稿的全文，几 MB 正常）
    static let maxLine = 64 << 20

    var config: Config
    private(set) var process: Process?
    private var input: FileHandle?
    private var buffer = Data()
    private var stderrTail = Data()
    private var token = ""
    private var gotResult = false
    private var stdoutDone = false
    private var exited: Int32?
    private var finishedRun = true
    private var work: URL?
    private var onMessage: (([String: Any]) -> Void)?
    private var generation = 0
    /// 等 say_ack 的：编号 → 交回收没收下。这一轮收尾时没等到的一律 false
    private var sayWaiters: [Int: (Bool) -> Void] = [:]
    private var saySeq = 0
    private var decisionBatches: [String: DecisionBatch] = [:]
    private var stopping = false
    private var deletingHistory = false

    init(config: Config) {
        self.config = config
    }

    var available: Bool {
        FileManager.default.isExecutableFile(atPath: config.node.path) && FileManager.default.fileExists(atPath: config.host.path)
    }

    var running: Bool { !finishedRun }

    /// 用包里的共享存储实现删除记录，不让页面拼文件名或自行改索引；期间不能启动另一轮。
    func deleteSession(root: String, id: String, completion: @escaping ([String: Any]?, String?) -> Void) {
        guard !running, !deletingHistory else { completion(nil, "本机任务还在运行或删除中，请稍后重试"); return }
        guard id.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil else {
            completion(nil, "本机会话编号不对"); return
        }
        let helper = config.host.deletingLastPathComponent().appendingPathComponent("session-history.js")
        guard FileManager.default.isExecutableFile(atPath: config.node.path), FileManager.default.fileExists(atPath: helper.path) else {
            completion(nil, "安装包里缺少删除对话组件，请更新桌面应用"); return
        }
        let node = config.node
        let userHome = config.home
        deletingHistory = true
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var result: [String: Any]?
            var problem: String?
            do {
                let process = Process(), input = Pipe(), output = Pipe()
                process.executableURL = node
                process.arguments = [helper.path]
                process.currentDirectoryURL = helper.deletingLastPathComponent()
                process.environment = ["PATH": node.deletingLastPathComponent().path + ":/usr/bin:/bin", "HOME": userHome,
                                       "TMPDIR": NSTemporaryDirectory(), "LANG": "en_US.UTF-8"]
                process.standardInput = input
                process.standardOutput = output
                process.standardError = FileHandle.nullDevice
                let ended = DispatchSemaphore(value: 0)
                process.terminationHandler = { _ in ended.signal() }
                try process.run()
                let payload = try JSONSerialization.data(withJSONObject: ["action": "deleteSession", "root": root, "id": id])
                input.fileHandleForWriting.write(payload + Data([10]))
                try? input.fileHandleForWriting.close()
                if ended.wait(timeout: .now() + 30) == .timedOut {
                    process.terminate()
                    if ended.wait(timeout: .now() + 2) == .timedOut { kill(process.processIdentifier, SIGKILL) }
                    problem = "删除对话超时，请刷新后重试"
                } else {
                    let data = output.fileHandleForReading.readDataToEndOfFile()
                    if data.count <= 16_384, let reply = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                        if process.terminationStatus == 0, reply["deleted"] as? String == id {
                            result = ["deleted": id]
                            if let warning = reply["warning"] as? String { result?["warning"] = String(warning.prefix(1000)) }
                        }
                        else { problem = reply["error"] as? String ?? "删除对话失败，请刷新后重试" }
                    } else { problem = "删除对话组件返回了无效结果，请更新桌面应用" }
                }
            } catch { problem = "删除对话组件未能运行，请更新桌面应用" }
            DispatchQueue.main.async { [weak self] in
                self?.deletingHistory = false
                completion(result, problem)
            }
        }
    }

    /// 交给宿主的那一行。要紧的字段只从外壳来：根目录、家目录、服务器、联网、时间和轮数
    static func payload(_ req: LocalRunRequest, root: String, config: Config) -> [String: Any] {
        let write = req.level != "READ" && req.command != "review" && req.command != "context"
        return [
            "type": "run", "root": root, "home": config.home, "message": req.message, "history": req.history,
            "command": req.command ?? NSNull(), "sessionId": req.sessionId ?? NSNull(),
            // 没有系统沙箱宿主自己不给命令（canShell 只是「可以给」）；从来不给白名单命令和删除
            "canWrite": write, "canExec": false, "canShell": true, "shellWrite": write && req.level == "EXEC", "level": req.level,
            "userDecision": req.userDecision,
            "sandboxNetwork": config.network, "maxRounds": config.maxRounds, "timeoutMs": config.timeoutMs,
            "model": ["id": req.modelId.map { $0 as Any } ?? NSNull()], "effort": req.effort ?? "instant",
            "local": ["server": config.server.absoluteString, "token": req.token],
        ]
    }

    /// 宿主看到的环境：不继承外壳的（令牌、代理、别的应用塞进来的变量都不给）。HOME、TMPDIR 是这一轮自己的空目录 ——
    /// 用户的家目录另外经 run.home 交给沙箱去挡。PATH：常见的安装位置在前，包里的 node 放最后（用户自己装的优先）
    static func environment(node: URL, home: URL, tmp: URL, userHome: String) -> [String: String] {
        var dirs: [String] = []
        for d in ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin",
                  userHome + "/.cargo/bin", userHome + "/.local/bin"] where LocalFolders.isDirectory(d) {
            dirs.append(d)
        }
        dirs.append(node.deletingLastPathComponent().path)
        var seen = Set<String>()
        return ["PATH": dirs.filter { seen.insert($0).inserted }.joined(separator: ":"), "HOME": home.path, "TMPDIR": tmp.path, "LANG": "en_US.UTF-8"]
    }

    /// 起一轮。返回 nil = 起来了；否则是说给页面的原因。onMessage 收宿主的每一行，最后一定有一条 {"type":"exit"}
    func start(_ req: LocalRunRequest, root: String, onMessage: @escaping ([String: Any]) -> Void) -> String? {
        guard !deletingHistory else { return "正在删除对话，请稍后再发送" }
        guard !running else { return "上一轮还没完，先停下它" }
        guard available else { return "安装包里缺本机代码助手（node 或命令行源码），重新安装一下" }
        let fm = FileManager.default
        let work = fm.temporaryDirectory.appendingPathComponent("zhiqu-local-\(UUID().uuidString)")
        let home = work.appendingPathComponent("home"), tmp = work.appendingPathComponent("tmp")
        do {
            for dir in [home, tmp] { try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]) }
        } catch {
            return "建不了临时目录：\(error.localizedDescription)"
        }
        let p = Process()
        p.executableURL = config.node
        p.arguments = [config.host.path]
        p.currentDirectoryURL = work
        p.environment = LocalAgent.environment(node: config.node, home: home, tmp: tmp, userHome: config.home)
        let stdinPipe = Pipe(), stdoutPipe = Pipe(), stderrPipe = Pipe()
        p.standardInput = stdinPipe
        p.standardOutput = stdoutPipe
        p.standardError = stderrPipe
        generation += 1
        let gen = generation
        p.terminationHandler = { proc in
            DispatchQueue.main.async { [weak self] in self?.exited(proc.terminationStatus, gen) }
        }
        do {
            try p.run()
        } catch {
            try? fm.removeItem(at: work)
            return "本机代码助手起不来：\(error.localizedDescription)"
        }
        self.process = p
        self.input = stdinPipe.fileHandleForWriting
        self.work = work
        self.onMessage = onMessage
        self.token = req.token
        buffer = Data(); stderrTail = Data(); gotResult = false; stdoutDone = false; exited = nil; finishedRun = false
        decisionBatches = [:]; stopping = false
        // 读放在后台线程：阻塞读到 EOF，读到的交回主线程按行拆
        let out = stdoutPipe.fileHandleForReading, err = stderrPipe.fileHandleForReading
        DispatchQueue.global(qos: .userInitiated).async {
            while true {
                let d = out.availableData
                if d.isEmpty { break }
                DispatchQueue.main.async { [weak self] in self?.take(d, gen) }
            }
            DispatchQueue.main.async { [weak self] in self?.stdoutEnded(gen) }
        }
        DispatchQueue.global(qos: .utility).async {
            while true {
                let d = err.availableData
                if d.isEmpty { break }
                DispatchQueue.main.async { [weak self] in
                    guard let self, gen == self.generation else { return }
                    self.stderrTail.append(d)
                    if self.stderrTail.count > 4096 { self.stderrTail = self.stderrTail.suffix(4096) }
                }
            }
        }
        send(LocalAgent.payload(req, root: root, config: config))
        // 宿主自己看着办；它要是卡住了（不该），外壳到点也叫停。不限时（timeoutMs 0）就不设这个看门狗 ——
        // 用户随时可以点停，应用退出时 terminate() 也会收掉。
        if config.timeoutMs > 0 {
            let budget = Double(config.timeoutMs) / 1000 + 15
            DispatchQueue.main.asyncAfter(deadline: .now() + budget) { [weak self] in
                guard let self, gen == self.generation, self.running else { return }
                self.stop()
            }
        }
        return nil
    }

    private func send(_ msg: [String: Any]) {
        guard let input, let data = try? JSONSerialization.data(withJSONObject: msg) else { return }
        // 宿主已经退了：写一个关掉的管子会收到 SIGPIPE —— 外壳忽略了 SIGPIPE（ignoreBrokenPipe），这里只是写不进去
        try? input.write(contentsOf: data + Data("\n".utf8))
    }

    /// 干活中途补的一句（第一百五十三轮）：交给正在跑的这一轮的宿主，宿主回音了才知道收没收下（它在收尾时不收）。
    /// done 一定恰好调一次、在主线程：收下 true；没在跑、宿主不回音、宿主退了都是 false（页面把这句排到下一轮）
    func say(_ text: String, done: @escaping (Bool) -> Void) {
        guard running, input != nil else { done(false); return }
        saySeq += 1
        let id = saySeq
        sayWaiters[id] = done
        send(["type": "say", "id": id, "text": text])
        DispatchQueue.main.asyncAfter(deadline: .now() + config.sayTimeout) { [weak self] in
            self?.sayWaiters.removeValue(forKey: id)?(false)
        }
    }

    /// 回答一批本机决策。外壳保留宿主登记的问题并复核答案；相同答案可重试，但不会再次写给宿主。
    func answer(_ decisionId: String, answers raw: [Any], done: @escaping ([String: Any]) -> Void) {
        guard running, !stopping, !gotResult, exited == nil else {
            done(["accepted": false, "error": "这一轮已经结束或正在停止"]); return
        }
        guard var batch = decisionBatches[decisionId] else {
            done(["accepted": false, "error": "这批问题不存在或已经失效"]); return
        }
        let normalized = DecisionBatch.normalize(questions: batch.questions, raw: raw)
        if let previous = batch.answers {
            if let answers = normalized.answers, NSArray(array: previous).isEqual(to: answers) {
                done(["accepted": true, "duplicate": true, "answers": previous])
            } else {
                done(["accepted": false, "error": "这批问题已经提交过不同的答案"])
            }
            return
        }
        guard let answers = normalized.answers else {
            done(["accepted": false, "error": normalized.error ?? "答案不完整"]); return
        }
        batch.answers = answers
        decisionBatches[decisionId] = batch
        send(["type": "question_result", "id": decisionId, "cancelled": false, "answers": answers])
        done(["accepted": true, "duplicate": false, "answers": answers])
    }

    /// 叫停：先说 stop（宿主中断、收掉后台命令、照实交 result），5 秒还没退就 SIGTERM，再 3 秒 SIGKILL
    func stop() {
        guard running, let p = process, !stopping else { return }
        stopping = true
        let gen = generation
        send(["type": "stop"])
        let pid = p.processIdentifier
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            guard let self, gen == self.generation, self.exited == nil else { return }
            kill(pid, SIGTERM)
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
                guard let self, gen == self.generation, self.exited == nil else { return }
                kill(pid, SIGKILL)
            }
        }
    }

    /// 应用要退出了：不等，直接 SIGTERM（宿主收到也是中断、收掉后台命令）
    func terminate() {
        guard running, let p = process, exited == nil else { return }
        stopping = true
        kill(p.processIdentifier, SIGTERM)
    }

    private func take(_ data: Data, _ gen: Int) {
        guard gen == generation else { return }
        buffer.append(data)
        while let nl = buffer.firstIndex(of: 0x0A) {
            let line = buffer[buffer.startIndex..<nl]
            buffer = Data(buffer[(nl + 1)...])
            handle(Data(line))
        }
        if buffer.count > LocalAgent.maxLine {
            buffer = Data()
            deliver(["type": "fatal", "message": "本机代码助手的输出一行超过 \(LocalAgent.maxLine >> 20) MB，停下了"])
            gotResult = true
            stop()
        }
    }

    private func handle(_ line: Data) {
        guard !line.isEmpty, let msg = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any], let type = msg["type"] as? String else { return }
        switch type {
        case "question":
            guard running, !stopping, !gotResult, let id = msg["id"] as? String,
                  id.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil,
                  let questions = msg["questions"] as? [[String: Any]], (1...4).contains(questions.count),
                  decisionBatches[id] == nil else {
                deliver(["type": "fatal", "message": "本机代码助手发来的问题格式不对，停下了"])
                gotResult = true
                stop()
                return
            }
            decisionBatches[id] = DecisionBatch(questions: questions)
            deliver(msg)
        case "step", "trace", "steered":
            // steered：模型读到了哪几句补充（原话）。页面据此把「待送达」那几行拿掉
            deliver(msg)
        case "say_ack":
            // 外壳自己等的回音，不转给页面
            if let id = (msg["id"] as? NSNumber)?.intValue, let waiter = sayWaiters.removeValue(forKey: id) {
                waiter((msg["accepted"] as? Bool) == true)
            }
        case "result", "fatal":
            gotResult = true
            deliver(msg)
        default:
            // model / exec / tool：本机模式下宿主不该要（它自己连网关、自己跑命令）。没人回它就一直等 —— 直接停下
            deliver(["type": "fatal", "message": "本机代码助手要了外壳不做的事（\(type.prefix(20))），停下了"])
            gotResult = true
            stop()
        }
    }

    /// 交给页面之前再挡一次令牌（宿主已经换过；stderr 拼出来的那句是外壳自己的）
    private func deliver(_ msg: [String: Any]) {
        guard let onMessage else { return }
        if token.count >= 8, let data = try? JSONSerialization.data(withJSONObject: msg), let text = String(data: data, encoding: .utf8), text.contains(token),
           let clean = text.replacingOccurrences(of: token, with: "zqp_…").data(using: .utf8),
           let obj = (try? JSONSerialization.jsonObject(with: clean)) as? [String: Any] {
            onMessage(obj)
        } else {
            onMessage(msg)
        }
    }

    private func stdoutEnded(_ gen: Int) {
        guard gen == generation else { return }
        if !buffer.isEmpty { handle(buffer); buffer = Data() }
        stdoutDone = true
        finishIfDone()
    }

    private func exited(_ status: Int32, _ gen: Int) {
        guard gen == generation else { return }
        exited = status
        // 输出一般先读完；有孙子进程攥着管子时 EOF 可能一直不来 —— 等 2 秒就不等了
        if !stdoutDone {
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
                guard let self, gen == self.generation, !self.finishedRun else { return }
                self.stdoutDone = true
                self.finishIfDone()
            }
        }
        finishIfDone()
    }

    private func finishIfDone() {
        guard !finishedRun, stdoutDone, let status = exited else { return }
        let waiting = sayWaiters
        sayWaiters = [:]
        for (_, waiter) in waiting { waiter(false) }
        if !gotResult {
            let tail = String(decoding: stderrTail, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            deliver(["type": "fatal", "message": "本机代码助手意外退出了（退出码 \(status)）" + (tail.isEmpty ? "" : "：\(String(tail.suffix(600)))")])
        }
        deliver(["type": "exit", "code": Int(status)])
        finishedRun = true
        try? input?.close()
        input = nil
        process = nil
        onMessage = nil
        token = ""
        decisionBatches = [:]
        if let work { try? FileManager.default.removeItem(at: work) }
        work = nil
    }
}

/// 确认草稿时写进这台电脑授权过的项目文件夹。页面不可信：路径必须留在这个文件夹里，基线不符一个字节都不写。
/// 基线是第一次改它时磁盘上的 SHA-256（小写十六进制），文件本来没有是 `ABSENT`（和命令行草稿同一份）。
enum LocalDrafts {
    static let absent = "ABSENT"
    static let maxFiles = 40
    static let maxBytes = 1_000_000

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// 留在项目文件夹里的路径。`..`、绝对路径、软链指到外面、目标是文件夹，都不要
    static func resolve(_ root: String, _ rel: String) -> String? {
        if rel.isEmpty || rel.count > 512 || rel.contains("\0") || rel.contains("\\") || rel.hasPrefix("/") { return nil }
        let parts = rel.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        if parts.isEmpty || parts.contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) { return nil }
        let base = LocalFolders.real(root)
        guard LocalFolders.isDirectory(base) else { return nil }
        var current = base
        for (i, part) in parts.enumerated() {
            let next = (current as NSString).appendingPathComponent(part)
            if FileManager.default.fileExists(atPath: next) {
                let resolved = LocalFolders.real(next)
                if resolved != base && !resolved.hasPrefix(base + "/") { return nil }
                if i == parts.count - 1 {
                    return LocalFolders.isDirectory(resolved) ? nil : resolved
                }
                if !LocalFolders.isDirectory(resolved) { return nil }
                current = resolved
            } else {
                let dest = (current as NSString).appendingPathComponent(parts[i...].joined(separator: "/"))
                if dest != base && !dest.hasPrefix(base + "/") { return nil }
                return dest
            }
        }
        return nil
    }

    /// 先全部对一遍基线，再写。已经是要写的内容（确认重试）算成功。返回 nil 表示可以了
    static func apply(folder: String, files: [[String: Any]]) -> String? {
        let base = LocalFolders.real(folder)
        guard LocalFolders.isDirectory(base) else { return "这个项目文件夹不在了" }
        if files.isEmpty { return "没有要写入的文件" }
        if files.count > maxFiles { return "一次最多写 \(maxFiles) 个文件" }
        struct Job { let dest: String; let data: Data; let backup: Data? }
        var jobs: [Job] = []
        var seen = Set<String>()
        var total = 0
        for raw in files {
            guard let rel = raw["path"] as? String, !rel.isEmpty else { return "有一个文件没写路径" }
            if !seen.insert(rel).inserted { return "同一个文件写了两次：" + rel }
            guard let dest = resolve(base, rel) else { return "这个路径不能写：" + rel }
            guard let baseline = raw["baseline"] as? String,
                  baseline == absent || baseline.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else {
                return "基线不对：" + rel
            }
            let content = (raw["content"] as? String) ?? ""
            let data = Data(content.utf8)
            if data.count > maxBytes { return rel + " 太大了" }
            total += data.count
            if total > maxBytes * 8 { return "这一批太大了" }
            let current = FileManager.default.contents(atPath: dest)
            let now = current.map { sha256($0) } ?? absent
            if now == sha256(data) { continue }
            if now != baseline { return rel + " 和你看到的不一样了，没有写入" }
            jobs.append(Job(dest: dest, data: data, backup: current))
        }
        // 先把每个文件都写成同目录的临时文件，全写成功后再逐个改名（第三百零一轮 F74）。
        // 原来逐个直接写：写到第 N 个失败时，前面 N-1 个已经改了，却按整批失败返回。
        var temps: [String] = []
        for job in jobs {
            let parent = (job.dest as NSString).deletingLastPathComponent
            if !FileManager.default.fileExists(atPath: parent) {
                do { try FileManager.default.createDirectory(atPath: parent, withIntermediateDirectories: true) }
                catch {
                    for t in temps { try? FileManager.default.removeItem(atPath: t) }
                    return "建不了目录：" + parent
                }
            }
            let parentReal = LocalFolders.real(parent)
            if parentReal != base && !parentReal.hasPrefix(base + "/") {
                for t in temps { try? FileManager.default.removeItem(atPath: t) }
                return "这个路径不能写"
            }
            let tmp = job.dest + ".zhiqu-tmp-" + UUID().uuidString
            do { try job.data.write(to: URL(fileURLWithPath: tmp), options: .atomic) }
            catch {
                for t in temps { try? FileManager.default.removeItem(atPath: t) }
                try? FileManager.default.removeItem(atPath: tmp)
                return "写不进去：" + job.dest
            }
            temps.append(tmp)
        }
        var renamed: [Job] = []
        for (i, job) in jobs.enumerated() {
            let tmp = temps[i]
            do {
                if FileManager.default.fileExists(atPath: job.dest) {
                    _ = try FileManager.default.replaceItemAt(URL(fileURLWithPath: job.dest),
                                                              withItemAt: URL(fileURLWithPath: tmp))
                } else {
                    try FileManager.default.moveItem(atPath: tmp, toPath: job.dest)
                }
                renamed.append(job)
            } catch {
                // 改名中途失败：把已经换掉的文件按备份写回去，整批算没成。
                for done in renamed.reversed() {
                    if let old = done.backup {
                        try? old.write(to: URL(fileURLWithPath: done.dest), options: .atomic)
                    } else {
                        try? FileManager.default.removeItem(atPath: done.dest)
                    }
                }
                for t in temps where FileManager.default.fileExists(atPath: t) {
                    try? FileManager.default.removeItem(atPath: t)
                }
                return "写不进去：" + job.dest
            }
        }
        return nil
    }

    /// 确认框里要比的「现在的内容」。太大、不是文本，就说原因
    static func read(folder: String, path: String) -> (body: [String: Any]?, error: String?) {
        guard let dest = resolve(folder, path) else { return (nil, "这个路径不能读") }
        if !FileManager.default.fileExists(atPath: dest) { return (["content": "", "absent": true], nil) }
        guard let data = FileManager.default.contents(atPath: dest) else { return (nil, "读不到这个文件") }
        if data.count > maxBytes { return (nil, "这个文件太大，确认框里对不了") }
        guard let text = String(data: data, encoding: .utf8) else { return (nil, "这个文件不是文本") }
        return (["content": text, "absent": false], nil)
    }
}

/// 这台电脑上以前开过、里面还有聊天记录的文件夹。外壳自己的书签是空的时候，这些还在。
enum LocalHistory {
    static func roots(home: String = NSHomeDirectory()) -> [String] {
        var found: [String] = []
        let zhiqu = (home as NSString).appendingPathComponent(".zhiqu")
        addAppSessions((zhiqu as NSString).appendingPathComponent("app-sessions.json"), home, &found)
        let stateDir = (zhiqu as NSString).appendingPathComponent("workspace-state")
        if let names = try? FileManager.default.contentsOfDirectory(atPath: stateDir) {
            for name in names where name.hasSuffix(".json") {
                addRootField((stateDir as NSString).appendingPathComponent(name), home, &found)
            }
        }
        addRootField((zhiqu as NSString).appendingPathComponent("workspace-state.json"), home, &found)
        return found
    }

    static func allows(_ path: String) -> Bool {
        let real = LocalFolders.real(path)
        return roots().contains(real)
    }

    private static func addAppSessions(_ file: String, _ home: String, _ found: inout [String]) {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: file)), data.count <= 1_000_000,
              let tree = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let sessions = tree["sessions"] as? [String: Any] else { return }
        for value in sessions.values {
            if found.count >= 20 { return }
            guard let row = value as? [String: Any], let root = row["root"] as? String else { continue }
            accept(root, home, &found)
        }
    }

    private static func addRootField(_ file: String, _ home: String, _ found: inout [String]) {
        if found.count >= 20 { return }
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: file)), data.count <= 1_000_000,
              let tree = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let root = tree["root"] as? String else { return }
        accept(root, home, &found)
    }

    private static func accept(_ raw: String, _ home: String, _ found: inout [String]) {
        if found.count >= 20 || raw.isEmpty { return }
        var dir: ObjCBool = false
        if !FileManager.default.fileExists(atPath: raw, isDirectory: &dir) || !dir.boolValue { return }
        let real = LocalFolders.real(raw)
        let realHome = LocalFolders.real(home)
        if real == realHome || realHome.hasPrefix(real.hasSuffix("/") ? real : real + "/") { return }
        let mark = (real as NSString).appendingPathComponent(".zhiqu")
        var markDir: ObjCBool = false
        if !FileManager.default.fileExists(atPath: mark, isDirectory: &markDir) || !markDir.boolValue { return }
        let realMark = LocalFolders.real(mark)
        if realMark != real && !realMark.hasPrefix(real + "/") { return }
        if !found.contains(real) { found.append(real) }
    }
}

/// 选过的文件夹里，命令行和应用写下的会话。只认 .zhiqu，链接指到外面的不读。
/// 和后端 LocalSessionIndex、Windows 外壳同一条界。
enum LocalSessions {
    static let maxBytes = 2_000_000

    static func index(_ root: String) -> [String: Any] {
        let real = LocalFolders.real(root)
        let name = (real as NSString).lastPathComponent
        var sessions: [[String: Any]] = []
        let index = (real as NSString).appendingPathComponent(".zhiqu/setup.json")
        if under(index, real), let data = try? Data(contentsOf: URL(fileURLWithPath: index)), data.count <= maxBytes,
           let tree = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let rows = tree["sessions"] as? [Any] {
            for item in rows {
                if sessions.count >= 80 { break }
                guard let node = item as? [String: Any], let id = node["id"] as? String,
                      id.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil else { continue }
                let raw = ((node["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let title = raw.isEmpty ? "未命名对话" : String(raw.prefix(80))
                let updated = (node["updatedAt"] as? String) ?? ""
                let count = (node["messages"] as? NSNumber)?.intValue ?? 0
                if !listed(title, count) { continue }
                sessions.append(["id": id, "title": title, "updatedAt": updated, "messages": count])
            }
        }
        addOrphans(real, &sessions)
        sessions.sort { String(describing: $0["updatedAt"] ?? "") > String(describing: $1["updatedAt"] ?? "") }
        return ["path": real, "folder": name, "sessions": sessions]
    }

    /// 第二百三十九轮：原来超过 2MB 的记录读成空、超过 120 条只留最前面的 —— 最新的看不到。
    /// 现在从文件尾部读（最多最后 32MB），留最新的 400 条，前面还有就带 earlier。和后端 LocalSessionIndex 同一条界。
    static let tailBytes: UInt64 = 32 * 1024 * 1024
    static let tailMessages = 400

    static func transcript(_ root: String, id: String) -> [String: Any] {
        let real = LocalFolders.real(root)
        var messages: [[String: Any]] = []
        var earlier = false
        if id.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil {
            let file = ((real as NSString).appendingPathComponent(".zhiqu/sessions") as NSString).appendingPathComponent(id + ".jsonl")
            if under(file, real), let handle = FileHandle(forReadingAtPath: file) {
                defer { try? handle.close() }
                let size = handle.seekToEndOfFile()
                let start = size > tailBytes ? size - tailBytes : 0
                handle.seek(toFileOffset: start)
                var data = handle.readDataToEndOfFile()
                if start > 0 {
                    earlier = true
                    // 从中间切进来的第一行是半行（可能切在一个汉字中间），丢掉
                    if let nl = data.firstIndex(of: 0x0A) { data = data.subdata(in: data.index(after: nl)..<data.endIndex) } else { data = Data() }
                }
                let text = String(decoding: data, as: UTF8.self)
                var turnMessages = 0
                for line in text.split(separator: "\n", omittingEmptySubsequences: true) {
                    guard let row = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                          row["type"] as? String == "message", row["origin"] as? String != "system",
                          let message = row["message"] as? [String: Any],
                          let role = message["role"] as? String, role == "user" || role == "assistant" || role == "tool" else { continue }
                    // 图片或空文字同样结束上一轮；它自己不占可显示消息的名额。
                    if role == "user" { turnMessages = 0 }
                    if role == "tool" { attachToolResult(message, to: &messages, matching: turnMessages); continue }
                    let content = messageText(message["content"])
                    var shown: [String: Any] = ["role": role, "content": clipped(content, 4000)]
                    if role == "assistant" {
                        let first = messageText(message["reasoning_content"])
                        let reasoning = first.isEmpty ? messageText(message["reasoning"]) : first
                        if !reasoning.isEmpty { shown["reasoning"] = clipped(reasoning, 16000) }
                        var calls: [[String: Any]] = []
                        for item in message["tool_calls"] as? [Any] ?? [] {
                            if calls.count >= 200 { break }
                            guard let call = item as? [String: Any] else { continue }
                            let id = (call["id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                            guard !id.isEmpty, id.utf16.count <= 120, let fn = call["function"] as? [String: Any] else { continue }
                            let name = (fn["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                            if name.isEmpty { continue }
                            calls.append(["id": id, "name": clipped(name, 120), "arguments": clipped(fn["arguments"] as? String ?? "", 16000)])
                        }
                        if !calls.isEmpty { shown["toolCalls"] = calls }
                        if let steps = message["steps"] as? [String: Any] { shown["steps"] = steps }
                        else if let steps = message["steps"] as? [Any] { shown["steps"] = steps }
                    }
                    if content.isEmpty && shown.count == 2 { continue }
                    if messages.count >= tailMessages { messages.removeFirst(); earlier = true }
                    messages.append(shown)
                    if role == "assistant" { turnMessages = min(tailMessages, turnMessages + 1) }
                }
            }
        }
        return ["id": id, "messages": messages, "earlier": earlier]
    }

    private static func attachToolResult(_ message: [String: Any], to rows: inout [[String: Any]], matching: Int) {
        let id = (message["tool_call_id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, id.utf16.count <= 120 else { return }
        for i in rows.indices.reversed().prefix(matching) {
            if rows[i]["role"] as? String == "user" { return }
            let calls = rows[i]["toolCalls"] as? [[String: Any]] ?? []
            if !calls.contains(where: { $0["id"] as? String == id }) { continue }
            var results = rows[i]["toolResults"] as? [[String: Any]] ?? []
            if results.count < 200 { results.append(["id": id, "content": clipped(messageText(message["content"]), 8000)]) }
            rows[i]["toolResults"] = results
            return
        }
    }

    private static func clipped(_ text: String, _ max: Int) -> String {
        text.count <= max ? text : String(text.prefix(max)) + "…（记录过长，已截断）"
    }

    private static func addOrphans(_ real: String, _ sessions: inout [[String: Any]]) {
        var known = Set(sessions.compactMap { $0["id"] as? String })
        let dir = (real as NSString).appendingPathComponent(".zhiqu/sessions")
        guard under(dir, real), let names = try? FileManager.default.contentsOfDirectory(atPath: dir) else { return }
        for name in names where name.hasSuffix(".jsonl") {
            if sessions.count >= 80 { break }
            let id = String(name.dropLast(".jsonl".count))
            if known.contains(id) || id.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) == nil { continue }
            let file = (dir as NSString).appendingPathComponent(name)
            if !under(file, real) { continue }
            let title = firstUserTitle(file)
            if !listed(title, 0) { continue }
            let updated = ((try? FileManager.default.attributesOfItem(atPath: file)[.modificationDate]) as? Date).map { ISO8601DateFormatter().string(from: $0) } ?? ""
            sessions.append(["id": id, "title": title, "updatedAt": updated, "messages": 0])
            known.insert(id)
        }
    }

    private static func firstUserTitle(_ file: String) -> String {
        guard let text = try? String(contentsOf: URL(fileURLWithPath: file), encoding: .utf8) else { return "未命名对话" }
        var budget = 65_536
        for line in text.components(separatedBy: .newlines) {
            budget -= line.count
            if budget < 0 { break }
            guard let row = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                  row["type"] as? String == "message", row["origin"] as? String != "system",
                  let message = row["message"] as? [String: Any], message["role"] as? String == "user" else { continue }
            let content = messageText(message["content"])
            if !content.isEmpty { return String(content.prefix(40)) }
        }
        return "未命名对话"
    }

    private static func listed(_ title: String, _ messages: Int) -> Bool {
        if messages > 0 { return true }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed != "未命名对话" && trimmed != "未命名聊天"
    }

    private static func under(_ path: String, _ root: String) -> Bool {
        let file = LocalFolders.real(path)
        let base = LocalFolders.real(root)
        return file == base || file.hasPrefix(base.hasSuffix("/") ? base : base + "/")
    }

    private static func messageText(_ content: Any?) -> String {
        if let text = content as? String { return text.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard let parts = content as? [Any] else { return "" }
        var built = ""
        for part in parts {
            if let text = part as? String { built += text }
            else if let node = part as? [String: Any], let text = node["text"] as? String { built += text }
        }
        return built.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// 写一个对面已经关掉的管子默认会收到 SIGPIPE、整个应用退出；外壳和检查程序启动时都调一次
func ignoreBrokenPipe() {
    signal(SIGPIPE, SIG_IGN)
}
