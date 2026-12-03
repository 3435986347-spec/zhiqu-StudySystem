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
    /// 和后端 LocalSessionIndex 同一条界：索引不读正文，正文只要 user / assistant 的文字。
    /// </summary>
    internal static class LocalSessions
    {
        private static readonly Regex IdShape = new Regex(@"^[A-Za-z0-9_-]{1,80}$", RegexOptions.Compiled);
        private const int MaxBytes = 2000000;
        private const int MaxSessions = 80;
        private const int MaxMessages = 120;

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

        internal static Dictionary<string, object> Transcript(string root, string id)
        {
            string real = LocalPath.Real(root);
            var messages = new List<Dictionary<string, object>>();
            if (id != null && IdShape.IsMatch(id))
            {
                string file = Path.Combine(real, ".zhiqu", "sessions", id + ".jsonl");
                try
                {
                    if (File.Exists(file) && LocalPath.Under(file, real))
                    {
                        var info = new FileInfo(file);
                        if (info.Length <= MaxBytes)
                        {
                            foreach (string line in File.ReadAllLines(file, Encoding.UTF8))
                            {
                                if (messages.Count >= MaxMessages) break;
                                if (string.IsNullOrWhiteSpace(line)) continue;
                                Dictionary<string, object> tree;
                                try { tree = Json.Object(line); } catch { continue; }
                                if (Json.Text(tree, "type") != "message") continue;
                                if (Json.Text(tree, "origin") == "system") continue;
                                Dictionary<string, object> message = Json.Object(tree != null && tree.ContainsKey("message") ? tree["message"] : null);
                                string role = Json.Text(message, "role");
                                if (role != "user" && role != "assistant") continue;
                                string content = MessageText(message != null && message.ContainsKey("content") ? message["content"] : null);
                                if (content.Length == 0) continue;
                                if (content.Length > 4000) content = content.Substring(0, 4000);
                                messages.Add(new Dictionary<string, object> { { "role", role }, { "content", content } });
                            }
                        }
                    }
                }
                catch { }
            }
            return new Dictionary<string, object> { { "id", id ?? string.Empty }, { "messages", messages } };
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
