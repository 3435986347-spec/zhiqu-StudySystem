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
let traceText = #"""
{"type":"message","message":{"role":"user","content":"检查构建"}}
{"type":"message","message":{"role":"assistant","content":"","reasoning_content":"先检查已有测试","tool_calls":[{"id":"call-1","type":"function","function":{"name":"shell","arguments":"{\"command\":\"npm test\"}"}}]}}
{"type":"message","message":{"role":"tool","tool_call_id":"wrong","content":"不能误配的结果"}}
{"type":"message","message":{"role":"tool","tool_call_id":"call-1","content":"真实测试输出"}}
{"type":"message","message":{"role":"assistant","content":"检查完毕","steps":{"steps":[{"id":"saved-1","kind":"read","title":"读取","status":"ok","detail":{"path":"README.md","from":1,"to":3}}]}}}
{"type":"message","origin":"system","message":{"role":"assistant","content":"不能进入页面","reasoning_content":"系统注入"}}
{"type":"message","message":{"role":"user","content":"下一件事"}}
{"type":"message","message":{"role":"tool","tool_call_id":"call-1","content":"不能串到上一轮"}}
"""#
try! traceText.write(toFile: (dir as NSString).appendingPathComponent("trace1.jsonl"), atomically: true, encoding: .utf8)
let traced = LocalSessions.transcript(root, id: "trace1")["messages"] as? [[String: Any]] ?? []
print("trace.count=\(traced.count)")
let action = traced.count > 1 ? traced[1] : [:]
print("trace.reasoning=\(action["reasoning"] as? String ?? "")")
let calls = action["toolCalls"] as? [[String: Any]] ?? []
print("trace.calls=\(calls.count)")
print("trace.tool=\(calls.first?["name"] as? String ?? "")")
let results = action["toolResults"] as? [[String: Any]] ?? []
print("trace.results=\(results.count)")
print("trace.output=\(results.first?["content"] as? String ?? "")")
let saved = traced.count > 2 ? traced[2]["steps"] as? [String: Any] : nil
print("trace.saved=\(((saved?["steps"] as? [[String: Any]])?.first?["id"] as? String) ?? "")")
let boundary = #"""
{"type":"message","message":{"role":"assistant","content":"","tool_calls":[{"id":"same","function":{"name":"shell","arguments":"{}"}}]}}
{"type":"message","message":{"role":"user","content":[{"type":"image_ref","blob":null}]}}
{"type":"message","message":{"role":"tool","tool_call_id":"same","content":"不能串轮"}}
{"type":"message","message":{"role":"assistant","content":"","tool_calls":[{"id":"same","function":{"name":"shell","arguments":"{}"}}]}}
{"type":"message","message":{"role":"tool","tool_call_id":"same","content":"本轮结果"}}
"""#
try! boundary.write(toFile: (dir as NSString).appendingPathComponent("boundary.jsonl"), atomically: true, encoding: .utf8)
let isolated = LocalSessions.transcript(root, id: "boundary")["messages"] as? [[String: Any]] ?? []
print("boundary.count=\(isolated.count)")
print("boundary.oldResults=\((isolated.first?["toolResults"] as? [[String: Any]] ?? []).count)")
print("boundary.newResult=\((isolated.last?["toolResults"] as? [[String: Any]])?.first?["content"] as? String ?? "")")
print("done=true")
