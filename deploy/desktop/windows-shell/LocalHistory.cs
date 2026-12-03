using System;
using System.Collections.Generic;
using System.IO;
using System.Web.Script.Serialization;

namespace Zhiqu.Desktop
{
    /// <summary>
    /// 这台电脑上以前开过、里面还有聊天记录的文件夹。外壳自己的书签是空的时候，这些还在。
    /// </summary>
    internal static class LocalHistory
    {
        internal static List<string> Roots(string home)
        {
            var found = new List<string>();
            if (string.IsNullOrEmpty(home) || !Directory.Exists(home)) return found;
            string zhiqu = Path.Combine(home, ".zhiqu");
            AddAppSessions(Path.Combine(zhiqu, "app-sessions.json"), home, found);
            string stateDir = Path.Combine(zhiqu, "workspace-state");
            if (Directory.Exists(stateDir))
            {
                foreach (string file in Directory.GetFiles(stateDir, "*.json")) AddRootField(file, home, found);
            }
            AddRootField(Path.Combine(zhiqu, "workspace-state.json"), home, found);
            return found;
        }

        internal static bool Allows(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string real;
            try { real = LocalPath.Real(path); } catch { return false; }
            foreach (string folder in Roots(home))
            {
                try
                {
                    if (string.Equals(LocalPath.Real(folder), real, StringComparison.OrdinalIgnoreCase)) return true;
                }
                catch { }
            }
            return false;
        }

        private static void AddAppSessions(string file, string home, List<string> found)
        {
            Dictionary<string, object> tree = Read(file);
            Dictionary<string, object> sessions = tree == null ? null : Json.Object(tree.ContainsKey("sessions") ? tree["sessions"] : null);
            if (sessions == null) return;
            foreach (object value in sessions.Values)
            {
                if (found.Count >= 20) return;
                Dictionary<string, object> row = Json.Object(value);
                Accept(Json.Text(row, "root"), home, found);
            }
        }

        private static void AddRootField(string file, string home, List<string> found)
        {
            if (found.Count >= 20) return;
            Dictionary<string, object> tree = Read(file);
            Accept(Json.Text(tree, "root"), home, found);
        }

        private static void Accept(string raw, string home, List<string> found)
        {
            if (found.Count >= 20 || string.IsNullOrWhiteSpace(raw) || !Path.IsPathRooted(raw) || !Directory.Exists(raw)) return;
            string real;
            string realHome;
            try
            {
                real = LocalPath.Real(raw);
                realHome = LocalPath.Real(home);
            }
            catch { return; }
            if (string.Equals(real, realHome, StringComparison.OrdinalIgnoreCase)
                || realHome.StartsWith(real.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase)) return;
            string mark = Path.Combine(real, ".zhiqu");
            if (!Directory.Exists(mark)) return;
            try
            {
                if (!LocalPath.Under(mark, real)) return;
            }
            catch { return; }
            if (!found.Exists(item => string.Equals(item, real, StringComparison.OrdinalIgnoreCase))) found.Add(real);
        }

        private static Dictionary<string, object> Read(string file)
        {
            try
            {
                if (!File.Exists(file) || new FileInfo(file).Length > 1000000) return null;
                return new JavaScriptSerializer { MaxJsonLength = 2_000_000 }.DeserializeObject(File.ReadAllText(file)) as Dictionary<string, object>;
            }
            catch { return null; }
        }
    }
}
