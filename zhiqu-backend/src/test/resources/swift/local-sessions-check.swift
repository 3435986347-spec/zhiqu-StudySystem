// 第二百三十九轮：外壳读文件夹里的长记录要读到最后一句（原来超过 2MB 读成空、超过 120 条只留开头）。
// 用法：local-sessions-check <临时目录>；打印 key=value，由 DesktopLocalSessionsTest 判。
import Foundation

let root = CommandLine.arguments[1]
let dir = (root as NSString).appendingPathComponent(".zhiqu/sessions")
try! FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
let filler = String(repeating: "工", count: 1500)
var text = ""
for i in 1...600 {
    let role = i % 2 == 1 ? "user" : "assistant"
    text += "{\"type\":\"message\",\"message\":{\"role\":\"\(role)\",\"content\":\"第\(i)句 \(filler)\"}}\n"
    text += "{\"type\":\"tool\",\"output\":\"\(filler)\"}\n"
}
try! text.write(toFile: (dir as NSString).appendingPathComponent("long1.jsonl"), atomically: true, encoding: .utf8)
try! "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"一句\"}}\n"
    .write(toFile: (dir as NSString).appendingPathComponent("short1.jsonl"), atomically: true, encoding: .utf8)

let long = LocalSessions.transcript(root, id: "long1")
let rows = long["messages"] as? [[String: Any]] ?? []
print("long.count=\(rows.count)")
print("long.first=\(String(((rows.first?["content"] as? String) ?? "").prefix(6)))")
print("long.last=\(String(((rows.last?["content"] as? String) ?? "").prefix(6)))")
print("long.earlier=\(long["earlier"] as? Bool ?? false)")
let short = LocalSessions.transcript(root, id: "short1")
print("short.count=\((short["messages"] as? [[String: Any]] ?? []).count)")
print("short.earlier=\(short["earlier"] as? Bool ?? false)")
print("done=true")
