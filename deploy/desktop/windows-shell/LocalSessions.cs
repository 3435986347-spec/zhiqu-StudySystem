using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace Zhiqu.Desktop
{
    /// <summary>
    /// 读选过的文件夹里命令行和应用写下的会话。只认 .zhiqu 里面，链接指到文件夹外面的不读。
    /// 和后端 LocalSessionIndex 同一条界：索引不读正文；正文保留 user / assistant，工具结果附在原调用下。
    /// </summary>
    internal static class LocalSessions
    {
        private static readonly Regex IdShape = new Regex(@"^[A-Za-z0-9_-]{1,80}$", RegexOptions.Compiled);
        private const int MaxBytes = 2000000;
        private const int MaxSessions = 80;

        internal static Dictionary<string, object> Index(string root)
        {
            string real = LocalPath.Real(root);
            string name = Path.GetFileName(real.TrimEnd('\\', '/'));
            var sessions = new List<Dictionary<string, object>>();
            string index = Path.Combine(real, ".zhiqu", "setup.json");
            try
            {
                if (File.Exists(index) && LocalPath.Under(index, real))
                {
                    var info = new FileInfo(index);
                    if (info.Length <= MaxBytes)
                    {
                        Dictionary<string, object> tree = Json.Object(File.ReadAllText(index, Encoding.UTF8));
                        object raw = tree != null && tree.ContainsKey("sessions") ? tree["sessions"] : null;
                        var list = raw as IEnumerable;
                        if (list != null && !(raw is string))
                        {
                            foreach (object item in list)
                            {
                                if (sessions.Count >= MaxSessions) break;
                                Dictionary<string, object> node = Json.Object(item);
                                string id = Json.Text(node, "id");
                                if (id == null || !IdShape.IsMatch(id)) continue;
                                string title = (Json.Text(node, "title") ?? string.Empty).Trim();
                                if (title.Length == 0) title = "未命名对话";
                                if (title.Length > 80) title = title.Substring(0, 80);
                                int count = Json.Integer(node, "messages") ?? 0;
                                if (!Listed(title, count)) continue;
                                sessions.Add(new Dictionary<string, object>
                                {
                                    { "id", id },
                                    { "title", title },
                                    { "updatedAt", Json.Text(node, "updatedAt") ?? string.Empty },
                                    { "messages", count }
                                });
                            }
                        }
                    }
                }
            }
            catch { }
            AddOrphans(real, sessions);
            sessions.Sort((a, b) => string.Compare(Json.Text(b, "updatedAt"), Json.Text(a, "updatedAt"), StringComparison.Ordinal));
            return new Dictionary<string, object>
            {
                { "path", real },
                { "folder", name ?? string.Empty },
                { "sessions", sessions }
            };
        }

        // 第二百三十九轮：原来超过 2MB 的记录读成空、超过 120 条只留最前面的 —— 最新的看不到。
        // 现在从文件尾部读（最多最后 32MB），留最新的 400 条，前面还有就带 earlier。和后端 LocalSessionIndex、macOS 外壳同一条界。
        private const long TailBytes = 32L * 1024 * 1024;
        private const int TailMessages = 400;

        internal static Dictionary<string, object> Transcript(string root, string id)
        {
            string real = LocalPath.Real(root);
            var messages = new List<Dictionary<string, object>>();
            bool earlier = false;
            if (id != null && IdShape.IsMatch(id))
            {
                string file = Path.Combine(real, ".zhiqu", "sessions", id + ".jsonl");
                try
                {
                    if (File.Exists(file) && LocalPath.Under(file, real))
                    {
                        byte[] bytes;
                        long start;
                        using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                        {
                            long size = stream.Length;
                            start = size > TailBytes ? size - TailBytes : 0;
                            stream.Seek(start, SeekOrigin.Begin);
                            bytes = new byte[size - start];
                            int read = 0;
                            while (read < bytes.Length)
                            {
                                int n = stream.Read(bytes, read, bytes.Length - read);
                                if (n <= 0) break;
                                read += n;
                            }
                            if (read < bytes.Length) Array.Resize(ref bytes, read);
                        }
                        int from = 0;
                        if (start > 0)
                        {
                            earlier = true;
                            // 从中间切进来的第一行是半行（可能切在一个汉字中间），丢掉
                            int nl = Array.IndexOf(bytes, (byte)'\n');
                            from = nl < 0 ? bytes.Length : nl + 1;
                        }
                        string text = Encoding.UTF8.GetString(bytes, from, bytes.Length - from);
                        var ring = new Queue<Dictionary<string, object>>();
                        int turnMessages = 0;
                        foreach (string line in text.Split('\n'))
                        {
                            if (string.IsNullOrWhiteSpace(line)) continue;
                            Dictionary<string, object> tree;
                            try { tree = Json.Object(line); } catch { continue; }
                            if (Json.Text(tree, "type") != "message") continue;
                            if (Json.Text(tree, "origin") == "system") continue;
                            Dictionary<string, object> message = Json.Object(tree != null && tree.ContainsKey("message") ? tree["message"] : null);
                            // 纯图片消息没有文字，仍然是新一轮；不能因不显示这条而越过它匹配旧调用。
                            if (Json.Text(message, "role") == "user") turnMessages = 0;
                            var row = TranscriptRow(message);
                            if (row == null) continue;
                            if (Json.Text(row, "role") == "tool")
                            {
                                AttachToolResult(ring, row, turnMessages);
                                continue;
                            }
                            if (ring.Count >= TailMessages) { ring.Dequeue(); earlier = true; }
                            ring.Enqueue(row);
                            if (Json.Text(row, "role") == "assistant") turnMessages = Math.Min(TailMessages, turnMessages + 1);
                        }
                        messages.AddRange(ring);
                    }
                }
                catch { }
            }
            return new Dictionary<string, object> { { "id", id ?? string.Empty }, { "messages", messages }, { "earlier", earlier } };
        }

        // CLI 把思考、工具调用和结果写在 message 行里；工具结果不独立占用一条聊天记录。
        private static Dictionary<string, object> TranscriptRow(Dictionary<string, object> message)
        {
            string role = Json.Text(message, "role");
            if (role != "user" && role != "assistant" && role != "tool") return null;
            string content = MessageText(Value(message, "content"));
            if (role == "tool")
            {
                string callId = (Json.Text(message, "tool_call_id") ?? string.Empty).Trim();
                if (callId.Length == 0 || callId.Length > 120) return null;
                return new Dictionary<string, object> { { "role", "tool" }, { "id", callId }, { "content", LimitTranscript(content, 8000) } };
            }
            var row = new Dictionary<string, object> { { "role", role }, { "content", LimitTranscript(content, 4000) } };
            if (role == "assistant")
            {
                string reasoning = MessageText(Value(message, "reasoning_content"));
                if (reasoning.Length == 0) reasoning = MessageText(Value(message, "reasoning"));
                if (reasoning.Length > 0) row["reasoning"] = LimitTranscript(reasoning, 16000);
                var calls = new List<Dictionary<string, object>>();
                object rawCalls = Value(message, "tool_calls");
                var toolCalls = rawCalls as IEnumerable;
                if (toolCalls != null && !(rawCalls is string))
                {
                    foreach (object item in toolCalls)
                    {
                        if (calls.Count >= 200) break;
                        var call = Json.Object(item);
                        string callId = (Json.Text(call, "id") ?? string.Empty).Trim();
                        if (callId.Length == 0 || callId.Length > 120) continue;
                        var function = Json.Object(Value(call, "function"));
                        string name = (Json.Text(function, "name") ?? string.Empty).Trim();
                        if (name.Length == 0) continue;
                        calls.Add(new Dictionary<string, object>
                        {
                            { "id", callId }, { "name", LimitTranscript(name, 120) },
                            { "arguments", LimitTranscript(Json.Text(function, "arguments") ?? string.Empty, 16000) }
                        });
                    }
                }
                if (calls.Count > 0) row["toolCalls"] = calls;
                object steps = Value(message, "steps");
                if (Json.Object(steps) != null || (steps is IEnumerable && !(steps is string))) row["steps"] = steps;
            }
            return content.Length == 0 && row.Count == 2 ? null : row;
        }

        private static void AttachToolResult(Queue<Dictionary<string, object>> ring, Dictionary<string, object> result, int matchingMessages)
        {
            var rows = ring.ToArray();
            for (int i = rows.Length - 1; i >= 0; i--)
            {
                if (rows.Length - 1 - i >= matchingMessages) return;
                var row = rows[i];
                if (Json.Text(row, "role") == "user") return;
                var calls = Value(row, "toolCalls") as List<Dictionary<string, object>>;
                if (calls == null) continue;
                bool found = false;
                foreach (var call in calls) if (Json.Text(call, "id") == Json.Text(result, "id")) { found = true; break; }
                if (!found) continue;
                var results = Value(row, "toolResults") as List<Dictionary<string, object>>;
                if (results == null) { results = new List<Dictionary<string, object>>(); row["toolResults"] = results; }
                if (results.Count < 200) results.Add(new Dictionary<string, object>
                {
                    { "id", Json.Text(result, "id") }, { "content", Json.Text(result, "content") ?? string.Empty }
                });
                return;
            }
        }

        private static object Value(Dictionary<string, object> tree, string key)
        {
            object value;
            return tree != null && tree.TryGetValue(key, out value) ? value : null;
        }

        private static string LimitTranscript(string value, int max)
        {
            return value.Length <= max ? value : value.Substring(0, max) + "…（记录过长，已截断）";
        }

        private static void AddOrphans(string real, List<Dictionary<string, object>> sessions)
        {
            var known = new HashSet<string>();
            foreach (Dictionary<string, object> row in sessions) known.Add(Json.Text(row, "id") ?? string.Empty);
            string dir = Path.Combine(real, ".zhiqu", "sessions");
            if (!Directory.Exists(dir)) return;
            try
            {
                if (!LocalPath.Under(dir, real)) return;
                foreach (string file in Directory.GetFiles(dir, "*.jsonl"))
                {
                    if (sessions.Count >= MaxSessions) break;
                    string id = Path.GetFileNameWithoutExtension(file);
                    if (known.Contains(id) || !IdShape.IsMatch(id) || !LocalPath.Under(file, real)) continue;
                    string title = FirstUserTitle(file);
                    if (!Listed(title, 0)) continue;
                    sessions.Add(new Dictionary<string, object>
                    {
                        { "id", id },
                        { "title", title },
                        { "updatedAt", File.GetLastWriteTimeUtc(file).ToString("o") },
                        { "messages", 0 }
                    });
                    known.Add(id);
                }
            }
            catch { }
        }

        private static string FirstUserTitle(string file)
        {
            try
            {
                using (var reader = new StreamReader(file, Encoding.UTF8))
                {
                    int budget = 65536;
                    string line;
                    while ((line = reader.ReadLine()) != null && budget > 0)
                    {
                        budget -= line.Length;
                        Dictionary<string, object> tree;
                        try { tree = Json.Object(line); } catch { continue; }
                        if (Json.Text(tree, "type") != "message" || Json.Text(tree, "origin") == "system") continue;
                        Dictionary<string, object> message = Json.Object(tree != null && tree.ContainsKey("message") ? tree["message"] : null);
                        if (Json.Text(message, "role") != "user") continue;
                        string content = MessageText(message != null && message.ContainsKey("content") ? message["content"] : null);
                        if (content.Length > 0) return content.Length <= 40 ? content : content.Substring(0, 40);
                    }
                }
            }
            catch { }
            return "未命名对话";
        }

        private static bool Listed(string title, int messages)
        {
            if (messages > 0) return true;
            string trimmed = (title ?? string.Empty).Trim();
            return trimmed.Length > 0 && trimmed != "未命名对话" && trimmed != "未命名聊天";
        }

        private static string MessageText(object content)
        {
            if (content is string text) return text.Trim();
            var list = content as IEnumerable;
            if (list == null) return string.Empty;
            var built = new StringBuilder();
            foreach (object part in list)
            {
                if (part is string piece) built.Append(piece);
                else
                {
                    Dictionary<string, object> node = Json.Object(part);
                    string bit = Json.Text(node, "text");
                    if (bit != null) built.Append(bit);
                }
            }
            return built.ToString().Trim();
        }
    }
}
