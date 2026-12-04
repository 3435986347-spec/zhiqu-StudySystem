// DesktopWebKitLayoutTest 的检查程序（第五十三轮）：在真的 WebKit（WKWebView，桌面应用就是它）里，用发布的 zhiqu-ui.css 量几样东西 ——
// 内置浏览器是 Chromium，有的样子（appearance: base-select）只有它认，在桌面应用里是另一副样子，只在 Chromium 里看过的话照不出来。
// 不开窗口：WKWebView 不放进窗口也会排版、跑脚本。用法：check <目录>（里面有 zhiqu-ui.css、week.html、pomo.html），每一项打印一行「键=值」。
import AppKit
import WebKit

let dir = URL(fileURLWithPath: CommandLine.arguments[1])
func out(_ key: String, _ value: Any) { print("\(key)=\(value)"); fflush(stdout) }
let week = try! String(contentsOf: dir.appendingPathComponent("week.html"), encoding: .utf8)
let pomo = try! String(contentsOf: dir.appendingPathComponent("pomo.html"), encoding: .utf8)
let wikiHeader = try! String(contentsOf: dir.appendingPathComponent("wiki-header.html"), encoding: .utf8)
// 回答里的每一步（第一百二十七轮）：发布的 traceStepsHtml 画的极端样本，放进三种宽度的回答里量
let trace = try! String(contentsOf: dir.appendingPathComponent("trace.html"), encoding: .utf8)
// 三种宽度的日历：322 是 960 宽的窗口里日历那张卡片的宽度（内置浏览器里量的），802 是 1440 宽时的，200 是 320 宽的手机上
let page = """
<!DOCTYPE html><html lang="zh-CN" data-zq-mode="light" data-zq-accent="mono"><head><meta charset="utf-8"><link rel="stylesheet" href="zhiqu-ui.css"></head>
<body style="margin:0;padding:20px;">
<div id="narrow" style="width:322px"><div class="zq-week">\(week)</div></div>
<div id="wide" style="width:802px;margin-top:20px"><div class="zq-week">\(week)</div></div>
<div id="tiny" style="width:200px;margin-top:20px"><div class="zq-week">\(week)</div></div>
<div id="pomo-host" style="width:260px;margin-top:20px">\(pomo)</div>
<select class="zq-composer-model" id="model"><option>DeepSeek（我的）</option></select>
<template id="wiki-header">\(wikiHeader)</template>
<div id="trace-wide" style="width:760px;margin-top:20px"><div class="zq-msg is-ai"><div class="zq-msg-body">\(trace)<p>回答正文</p></div></div></div>
<div id="trace-narrow" style="width:420px;margin-top:20px"><div class="zq-msg is-ai"><div class="zq-msg-body">\(trace)</div></div></div>
<div id="trace-tiny" style="width:300px;margin-top:20px"><div class="zq-msg is-ai"><div class="zq-msg-body">\(trace)</div></div></div>
</body></html>
"""
let pageURL = dir.appendingPathComponent("page.html")
try! page.write(to: pageURL, atomically: true, encoding: .utf8)

final class Waiter: NSObject, WKNavigationDelegate {
    var loaded = false
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { loaded = true }
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1200, height: 1400), configuration: config)
let waiter = Waiter()
web.navigationDelegate = waiter
web.loadFileURL(pageURL, allowingReadAccessTo: dir)

let measure = """
(function(){
  // 日期、星期、那一排点，哪个出了格子（左右、下边）都算
  function over(root){ var m = 0; root.querySelectorAll('.zq-day').forEach(function(d){ var a = d.getBoundingClientRect();
    d.querySelectorAll('.zq-day-num,.zq-day-week,.zq-day-dots').forEach(function(e){ var n = e.getBoundingClientRect();
      m = Math.max(m, n.right - a.right, a.left - n.left, n.bottom - a.bottom); }); }); return Math.round(m * 10) / 10; }
  function head(root){ return getComputedStyle(root.querySelector('.zq-day-head')).flexDirection; }
  var task = document.getElementById('zq-pomo-task');
  var long = document.createElement('option'); long.textContent = '整理第三季度风控规则的回归用例并且和两边的同事一起确认每一条的预期结果'; long.value = '9';
  task.appendChild(long); task.value = '9';
  var card = document.querySelector('.zq-pomo').getBoundingClientRect(), sel = task.getBoundingClientRect();
  var app = function(el){ var s = getComputedStyle(el); return s.appearance || s.webkitAppearance; };
  var result = {
    days: document.querySelectorAll('#narrow .zq-day').length,
    narrowOverflow: over(document.getElementById('narrow')), narrowHead: head(document.getElementById('narrow')),
    wideOverflow: over(document.getElementById('wide')), wideHead: head(document.getElementById('wide')),
    tinyOverflow: over(document.getElementById('tiny')),
    selectOver: Math.round((sel.right - card.right) * 10) / 10,
    selectAppearance: app(task), modelAppearance: app(document.getElementById('model')),
    baseSelect: CSS.supports('appearance', 'base-select')
  };
  // 第六十五轮：合成长文，不读取真实 Wiki；读取和 contenteditable 共用发布的 .zq-prose / .zq-md。
  // 1120px 会揭示旧的 42em（630px）上限，三种宽度都得让宽表格和代码在自己的容器里滚。
  var wikiCases = 0;
  [['wide',1120],['narrow',660],['tiny',240]].forEach(function(size){
    ['read','edit'].forEach(function(mode){
      var doc = document.createElement('div'); doc.className = 'zq-prose'; doc.contentEditable = mode === 'edit';
      doc.style.cssText = 'width:' + size[1] + 'px;padding:22px 26px 30px;overflow-y:auto';
      doc.innerHTML = '<div class="zq-md"><p>' + '知识库正文应使用当前卡片的可用宽度。'.repeat(30)
        + ' synthetic_' + 'a'.repeat(400) + '</p><p><span class="zq-md-image"><img alt="合成图片" width="1800" height="20" '
        + 'src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%221800%22 height=%2220%22%3E%3C/svg%3E"></span></p>'
        + '<pre><code>' + 'long_unbroken_code_'.repeat(150) + '</code></pre>'
        + '<div class="zq-md-table"><table><tr><td>' + 'wide_table_cell_'.repeat(150) + '</td></tr></table></div></div>';
      document.body.appendChild(doc);
      var md = doc.firstElementChild, style = getComputedStyle(doc), pre = md.querySelector('pre'), table = md.querySelector('.zq-md-table');
      var key = 'wiki.' + size[0] + '.' + mode;
      result[key + '.unusedWidth'] = doc.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - md.getBoundingClientRect().width;
      result[key + '.overflow'] = Math.max(0, doc.scrollWidth - doc.clientWidth);
      result[key + '.codeScroll'] = pre.scrollWidth - pre.clientWidth;
      result[key + '.tableScroll'] = table.scrollWidth - table.clientWidth;
      wikiCases++;
    });
  });
  result.wikiCases = wikiCases;
  var wikiToolbarCases = 0;
  // 第八十四轮：页名搬到正文顶上（照 Obsidian），工具栏那一行只剩工具：宽、窄都贴右、不撑出去；很长的页名在窄窗口里折行、不撑出正文
  [['wide',1120],['narrow',320]].forEach(function(sample){
    var host = document.createElement('section'); host.style.width = sample[1] + 'px';
    host.innerHTML = document.getElementById('wiki-header').innerHTML;
    document.body.appendChild(host);
    var header = host.querySelector('.zq-wiki-head'), tools = host.querySelector('.zq-wiki-tools');
    var h = header.getBoundingClientRect(), t = tools.getBoundingClientRect(), s = getComputedStyle(header);
    var key = 'wikiToolbar.' + sample[0];
    result[key + '.rightGap'] = h.right - parseFloat(s.paddingRight) - t.right;
    result[key + '.overflow'] = Math.max(0, host.scrollWidth - host.clientWidth);
    wikiToolbarCases++;
  });
  var titleHost = document.createElement('div'); titleHost.id = 'zq-doc'; titleHost.className = 'zq-prose'; titleHost.style.width = '320px';
  titleHost.innerHTML = '<h1 class="zq-wiki-inline-title">' + '知识库合成的长页面标题'.repeat(8) + 'averyveryverylongwordwithoutanybreaksatallinsidethepagename</h1>';
  document.body.appendChild(titleHost);
  result['inlineTitle.overflow'] = Math.max(0, titleHost.scrollWidth - titleHost.clientWidth);
  result['inlineTitle.lines'] = Math.round(titleHost.firstChild.getBoundingClientRect().height / parseFloat(getComputedStyle(titleHost.firstChild).lineHeight));
  result.wikiToolbarCases = wikiToolbarCases;
  // 第一百一十八轮：命令上色靠输入框后面垫的那层字，要和输入框逐行对齐。输入框里的字量不到位置，比折出来的总高度：折行不一样，高度就不一样
  // 样本要折三十行以上：字号差 1px 只差 7%，折十行时总行数常常碰巧一样（扰动撞出来的）
  var composerHost = document.createElement('div'); composerHost.style.width = '420px';
  composerHost.innerHTML = '<div class="zq-composer has-command"><div class="zq-draft-wrap"><div class="zq-draft-mirror"></div><textarea></textarea></div></div>';
  document.body.appendChild(composerHost);
  var area = composerHost.querySelector('textarea'), behind = composerHost.querySelector('.zq-draft-mirror'), newline = String.fromCharCode(10);
  var heightGap = 0, tallest = 0;
  ['/review ' + '看看这一段很长的说明 and some long english words, '.repeat(40), '/review ' + 'x'.repeat(1600), '/review 第一行' + newline + newline + '第三行', '/review ' + '中文折行，标点、引号「」要落在同一处。'.repeat(50)].forEach(function (text) {
    area.value = text;
    behind.textContent = text + String.fromCharCode(0x200b);
    heightGap = Math.max(heightGap, Math.abs(area.scrollHeight - behind.scrollHeight));
    tallest = Math.max(tallest, behind.scrollHeight);
  });
  result['draftMirror.heightGap'] = heightGap;
  result['draftMirror.widthGap'] = Math.abs(area.clientWidth - behind.clientWidth);
  result['draftMirror.tallest'] = tallest;
  result['draftMirror.display'] = getComputedStyle(behind).display;
  // 回答里的每一步：展开之后，长命令 / 长输出 / 长路径 / 长 diff 行都不能把回答那一栏撑宽（自己会滚的框里的不算）；一行的标题不折成几行
  var traceCases = 0;
  ['wide', 'narrow', 'tiny'].forEach(function (size) {
    var host = document.getElementById('trace-' + size);
    var box = host.getBoundingClientRect(), worst = 0;
    host.querySelectorAll('.zq-trace *').forEach(function (el) {
      for (var p = el.parentElement; p && p !== host; p = p.parentElement) {
        var ov = getComputedStyle(p).overflowX;
        if (ov === 'auto' || ov === 'scroll' || ov === 'hidden') return;
      }
      var r = el.getBoundingClientRect();
      if (r.width) worst = Math.max(worst, r.right - box.right, box.left - r.left);
    });
    var lines = [].slice.call(host.querySelectorAll('.zq-trace-line')).map(function (l) { return l.getBoundingClientRect().height; });
    result['trace.' + size + '.overflow'] = Math.round(worst * 10) / 10;
    result['trace.' + size + '.scrollWidth'] = host.scrollWidth - host.clientWidth;
    result['trace.' + size + '.tallestLine'] = Math.round(Math.max.apply(null, lines));
    // todo 也是逻辑上的一步；第二百三十八轮起直接显示，不再套在 details.zq-trace-step 里。
    var trace = host.querySelector('.zq-trace'), todos = trace.querySelectorAll(':scope > .zq-status[data-kind="todo"]');
    var todoVisible = [].slice.call(todos).filter(function (el) {
      var style = getComputedStyle(el), r = el.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    }).length;
    var open = host.querySelectorAll('details.zq-trace-step[open]').length;
    result['trace.' + size + '.steps'] = trace.querySelectorAll(':scope > .zq-trace-step, :scope > .zq-status[data-kind="todo"]').length;
    result['trace.' + size + '.todoBlocks'] = todos.length;
    result['trace.' + size + '.todoRows'] = trace.querySelectorAll('.zq-status[data-kind="todo"] > .zq-status-row[data-todo]').length;
    result['trace.' + size + '.todoText'] = !!(todos[0] && todos[0].querySelector('.zq-status-name').textContent === 'x'.repeat(600));
    result['trace.' + size + '.todoVisible'] = todoVisible;
    result['trace.' + size + '.open'] = open;
    result['trace.' + size + '.nonExpandable'] = trace.querySelectorAll(':scope > div.zq-trace-step[data-kind="thinking"], :scope > div.zq-trace-step[data-state="running"]').length;
    result['trace.' + size + '.visibleDetails'] = open + todoVisible;
    traceCases++;
  });
  var spin = document.querySelector('#trace-wide .zq-trace-step[data-state="running"] .zq-trace-icon');
  result['trace.spinner'] = spin ? getComputedStyle(spin, '::before').animationName : 'none';
  result.traceCases = traceCases;
  return JSON.stringify(result);
})()
"""
var started = Date()
Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { timer in
    if Date().timeIntervalSince(started) > 20 { out("timeout", true); exit(1) }
    guard waiter.loaded else { return }
    timer.invalidate()
    // 等字体、样式表排好
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
        web.evaluateJavaScript(measure) { result, error in
            if let error { out("jsError", error.localizedDescription); exit(1) }
            guard let text = result as? String, let data = text.data(using: .utf8),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { out("badResult", "\(String(describing: result))"); exit(1) }
            for key in obj.keys.sorted() { out(key, obj[key]!) }
            out("done", true)
            exit(0)
        }
    }
}
app.run()
