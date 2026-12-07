using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Zhiqu.Desktop
{
    /// <summary>
    /// 第二百七十二轮：站外链接按 macOS 那条规则来。
    /// 真 WebView2 里真点链接：站外 https / mailto 交给系统、file:// 不交、站内链接留在窗口里；
    /// 点站外链接、导航被新导航顶掉时，窗口上不许盖着「连不上」。
    /// 交给系统的那一步换成桩（ShellForm.OpenExternal）—— 免得判据真的把用户的浏览器弹出来。
    /// </summary>
    internal static partial class WindowsChecks
    {
        private const string LinksHtml = @"<!doctype html><meta charset='utf-8'><title>链接</title>
<a id='ext' href='https://example.com/x'>站外</a>
<a id='mail' href='mailto:a@zhiqu.test'>邮件</a>
<a id='file' href='file:///C:/Windows/win.ini'>文件</a>
<a id='inside' href='/inside.html'>站内</a>
<script>window.hits=[];window.addEventListener('click',function(e){var h=e.target.closest?e.target.closest('a'):null;if(h)window.hits.push(h.id);},true);</script>";

        private static void Links(string package, string work)
        {
            string oldServer = Environment.GetEnvironmentVariable("ZHIQU_DESKTOP_SERVER");
            string oldProfile = Environment.GetEnvironmentVariable("ZHIQU_DESKTOP_PROFILE");
            string oldInstance = Environment.GetEnvironmentVariable("ZHIQU_DESKTOP_INSTANCE");
            var server = new FakeGateway();
            server.Start();
            server.PageHandler = context =>
            {
                string path = context.Request.Url.AbsolutePath;
                if (path == "/api/desktop/downloads") { Reply(context, 200, "{\"code\":200,\"data\":{}}"); return true; }
                if (path == "/inside.html") { Reply(context, 200, "<!doctype html><meta charset='utf-8'><title>站内</title><p id='inside'>到了</p>"); return true; }
                if (path == "/slow") { Thread.Sleep(4000); Reply(context, 200, "<!doctype html><p>慢</p>"); return true; }
                if (path == "/dashboard.html") { Page(context, LinksHtml); return true; }
                return false;
            };
            Environment.SetEnvironmentVariable("ZHIQU_DESKTOP_SERVER", server.Uri.AbsoluteUri);
            Environment.SetEnvironmentVariable("ZHIQU_DESKTOP_PROFILE", Path.Combine(work, "links-profile"));
            Environment.SetEnvironmentVariable("ZHIQU_DESKTOP_INSTANCE", Guid.NewGuid().ToString("N"));
            var opened = new List<string>();
            try
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                var form = new ShellForm { ShowInTaskbar = false };
                form.OpenExternal = target => { lock (opened) opened.Add(target.AbsoluteUri); };
                form.Shown += async delegate
                {
                    try
                    {
                        await RunLinks(form, server, opened);
                        Log("links.ok", "true");
                    }
                    catch (Exception error) { Log("FAIL", error.ToString()); Environment.ExitCode = 1; }
                    finally { try { form.Close(); } catch { } }
                };
                Application.Run(form);
            }
            finally
            {
                server.Stop();
                Environment.SetEnvironmentVariable("ZHIQU_DESKTOP_SERVER", oldServer);
                Environment.SetEnvironmentVariable("ZHIQU_DESKTOP_PROFILE", oldProfile);
                Environment.SetEnvironmentVariable("ZHIQU_DESKTOP_INSTANCE", oldInstance);
            }
        }

        private static async Task RunLinks(ShellForm form, FakeGateway server, List<string> opened)
        {
            await WaitUntil(async () => Field<WebView2>(form, "_web") != null && Field<WebView2>(form, "_web").CoreWebView2 != null);
            WebView2 view = Field<WebView2>(form, "_web");
            CoreWebView2 core = view.CoreWebView2;
            Panel overlay = Field<Panel>(form, "_overlay");
            await WaitUntil(async () => core.Source.EndsWith("dashboard.html"));
            await Task.Delay(600);
            Check(!overlay.Visible, "页面刚载入时窗口上就盖着说明：" + Field<Label>(form, "_overlayText").Text);

            // 1) 站外 https：交给系统，窗口不导航过去，也不许盖「连不上」
            await Eval(core, "document.getElementById('ext').click();0");
            await Task.Delay(1200);
            Check(opened.Contains("https://example.com/x"), "站外链接没交给系统：" + string.Join(",", opened));
            Check(!overlay.Visible, "点了站外链接后窗口上盖着「连不上」：" + Field<Label>(form, "_overlayText").Text);
            Check(core.Source.EndsWith("dashboard.html"), "点了站外链接，窗口却导航过去了：" + core.Source);

            // 2) mailto：也交给系统（macOS 那条规则：交给系统的只有 http / https / mailto）
            await Eval(core, "document.getElementById('mail').click();0");
            await Task.Delay(900);
            Check(opened.Contains("mailto:a@zhiqu.test"), "mailto 没交给系统：" + string.Join(",", opened));

            // 3) file:// 不交给系统（会在资源管理器里打开，.app 就是运行它）
            await Eval(core, "document.getElementById('file').click();0");
            await Task.Delay(900);
            Check(!opened.Any(u => u.StartsWith("file:")), "file:// 交给了系统：" + string.Join(",", opened));

            // 4) 站内链接：留在窗口里
            await Eval(core, "document.getElementById('inside').click();0");
            await WaitUntil(async () => core.Source.EndsWith("inside.html"));
            Check(!opened.Any(u => u.Contains("inside.html")), "站内链接被交给了系统：" + string.Join(",", opened));

            // 5) 导航被新导航顶掉：不算「连不上」（macOS 把这一种滤掉了）
            core.Navigate(server.Uri.AbsoluteUri + "/slow");
            await Task.Delay(800);
            core.Navigate(server.Uri.AbsoluteUri + "/inside.html");
            await WaitUntil(async () => core.Source.EndsWith("inside.html"));
            await Task.Delay(1500);
            Check(!overlay.Visible, "导航被顶掉后窗口上盖着「连不上」：" + Field<Label>(form, "_overlayText").Text);
            Log("links.opened", string.Join(",", opened));
        }
    }
}
