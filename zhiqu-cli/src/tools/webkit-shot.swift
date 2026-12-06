// 没有 Chrome.app 时，用系统自带的 WebKit 在沙箱外截一张图（zhiqu preview_page）。
// 用法：zhiqu-webkit-shot <url> <输出.png> <宽> <高> <超时秒> [动作JSON] [连拍张数]
//   动作（JSON 数组）：wait{ms} / click{x,y} / drag{x,y,x2,y2} / key{text}。WebKit 没有系统级的输入注入，
//   动作是在页面里合成的指针 / 鼠标 / 键盘事件：处理函数照常收到，只是 isTrusted 为 false。
//   连拍：N 张、间隔 200ms。最后一张写到 <输出.png>，前面的写到 <输出.png>.1 … .N-1。
import AppKit
import WebKit

let args = CommandLine.arguments
guard args.count >= 6, args.count <= 8,
      let url = URL(string: args[1]),
      let width = Int(args[3]), let height = Int(args[4]),
      let timeout = Double(args[5]), width > 0, height > 0, timeout > 0 else {
    fputs("用法: zhiqu-webkit-shot URL 输出.png 宽 高 超时秒 [动作JSON] [连拍张数]\n", stderr)
    exit(2)
}
let out = URL(fileURLWithPath: args[2])
let actions: [[String: Any]] = {
    guard args.count >= 7, let data = args[6].data(using: .utf8),
          let list = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else { return [] }
    return list
}()
let frames = max(1, min(4, args.count >= 8 ? (Int(args[7]) ?? 1) : 1))
/// 等探针回包最多多久：15 秒，且不超过总超时。
let probeWait = min(15.0, max(0.6, timeout - 1.0))

func num(_ v: Any?) -> Double { (v as? NSNumber)?.doubleValue ?? 0 }

func jsString(_ s: String) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: [s]),
          let text = String(data: data, encoding: .utf8), text.count >= 2 else { return "\"\"" }
    return String(text.dropFirst().dropLast())
}

/// 动作用的一小段页面脚本：合成事件；指针捕获换成空函数（合成事件没有「活动指针」，three.js 这类库一上来就抛异常）。
let shim = #"""
(function () {
  if (window.__zhiquAct) return true;
  var fire = function (el, type, x, y, buttons) {
    var init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y,
      button: 0, buttons: buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true, width: 1, height: 1, pressure: buttons ? 0.5 : 0 };
    var ev;
    try { ev = (type.indexOf('pointer') === 0 && window.PointerEvent) ? new PointerEvent(type, init) : new MouseEvent(type, init); }
    catch (e) { ev = new MouseEvent(type, init); }
    el.dispatchEvent(ev);
  };
  var at = function (x, y) { return document.elementFromPoint(x, y) || document.body || document.documentElement; };
  try { Element.prototype.setPointerCapture = function () {}; Element.prototype.releasePointerCapture = function () {}; } catch (e) {}
  var named = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, ' ': 32 };
  window.__zhiquAct = {
    dragStart: function (x, y) { var el = at(x, y); fire(el, 'pointerdown', x, y, 1); fire(el, 'mousedown', x, y, 1); return true; },
    dragMove: function (x, y) { var el = at(x, y); fire(el, 'pointermove', x, y, 1); fire(el, 'mousemove', x, y, 1); return true; },
    dragEnd: function (x, y) { var el = at(x, y); fire(el, 'pointerup', x, y, 0); fire(el, 'mouseup', x, y, 0); return true; },
    click: function (x, y) {
      var el = at(x, y);
      fire(el, 'pointerdown', x, y, 1); fire(el, 'mousedown', x, y, 1);
      fire(el, 'pointerup', x, y, 0); fire(el, 'mouseup', x, y, 0);
      fire(el, 'click', x, y, 0);
      return true;
    },
    key: function (text) {
      var el = document.activeElement || document.body || document.documentElement;
      var keys = named[text] ? [text === 'Space' ? ' ' : text] : Array.from(String(text));
      keys.forEach(function (k) {
        var code = named[k] || k.charCodeAt(0);
        var init = { bubbles: true, cancelable: true, composed: true, view: window, key: k, code: k, keyCode: code, which: code, charCode: 0 };
        el.dispatchEvent(new KeyboardEvent('keydown', init));
        var tag = el.tagName;
        if (!named[k] && (tag === 'INPUT' || tag === 'TEXTAREA') && !el.readOnly && !el.disabled) {
          el.value += k;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
        el.dispatchEvent(new KeyboardEvent('keyup', init));
      });
      return true;
    }
  };
  return true;
})()
"""#

final class Shot: NSObject, WKNavigationDelegate {
    let web: WKWebView
    var finished = false
    var started = false

    init(web: WKWebView) { self.web = web }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { settle() }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail(error) }

    /// 加载完：等探针回包 → 做动作 → 连拍。
    func settle() {
        if finished || started { return }
        started = true
        waitForProbe(Date().addingTimeInterval(probeWait)) { [weak self] in
            guard let self = self, !self.finished else { return }
            self.eval(shim) { _ in self.runActions(0) { self.capture(frames) } }
        }
    }

    /// 探针（preview.js 注入的那一小段）回传完会在页面里置 window.__zhiquProbeDone。
    /// 页面里没有探针（拿这个助手截别的东西）就只等 0.6 秒；探针迟迟不回，最多等到 probeWait。
    func waitForProbe(_ deadline: Date, _ done: @escaping () -> Void) {
        if finished { return }
        eval("JSON.stringify([typeof window.__zhiquProbe === 'object', window.__zhiquProbeDone === true])") { [weak self] value in
            guard let self = self, !self.finished else { return }
            let flags = (value as? String).flatMap { $0.data(using: .utf8) }
                .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [Bool] } ?? []
            if flags.count == 2 && flags[1] { done(); return }
            if flags.count != 2 || !flags[0] {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { done() }
                return
            }
            if Date() >= deadline { done(); return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.waitForProbe(deadline, done) }
        }
    }

    func eval(_ js: String, _ done: @escaping (Any?) -> Void) {
        web.evaluateJavaScript(js) { value, error in done(error == nil ? value : nil) }
    }

    func runActions(_ index: Int, _ done: @escaping () -> Void) {
        if finished { return }
        guard index < actions.count else { done(); return }
        let a = actions[index]
        let next = { self.runActions(index + 1, done) }
        switch a["type"] as? String ?? "" {
        case "wait":
            let ms = num(a["ms"])
            DispatchQueue.main.asyncAfter(deadline: .now() + min(max(ms, 0), 5000) / 1000) { next() }
        case "click":
            eval("window.__zhiquAct && window.__zhiquAct.click(\(num(a["x"])), \(num(a["y"])))") { _ in next() }
        case "drag":
            let x = num(a["x"]), y = num(a["y"]), x2 = num(a["x2"]), y2 = num(a["y2"])
            eval("window.__zhiquAct && window.__zhiquAct.dragStart(\(x), \(y))") { _ in
                self.dragSteps(0, x, y, x2, y2) { next() }
            }
        case "key":
            eval("window.__zhiquAct && window.__zhiquAct.key(\(jsString(a["text"] as? String ?? "")))") { _ in next() }
        default:
            next()
        }
    }

    /// 拖动分 8 步走，每步隔一帧（16ms）：一帧里挤完所有移动事件，页面按时间算惯性 / 速度的逻辑会失真。
    func dragSteps(_ step: Int, _ x: Double, _ y: Double, _ x2: Double, _ y2: Double, _ done: @escaping () -> Void) {
        let total = 8
        if step >= total {
            eval("window.__zhiquAct && window.__zhiquAct.dragEnd(\(x2), \(y2))") { _ in done() }
            return
        }
        let t = Double(step + 1) / Double(total)
        eval("window.__zhiquAct && window.__zhiquAct.dragMove(\(x + (x2 - x) * t), \(y + (y2 - y) * t))") { _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.016) {
                self.dragSteps(step + 1, x, y, x2, y2, done)
            }
        }
    }

    /// 连拍：最后一张写 out，前面的写 out.1 … out.N-1（Node 那头按这个名字读）。
    func capture(_ remaining: Int) {
        if finished { return }
        let config = WKSnapshotConfiguration()
        config.rect = web.bounds
        web.takeSnapshot(with: config) { [weak self] image, error in
            guard let self = self, !self.finished else { return }
            if let error { self.fail(error); return }
            guard let tiff = image?.tiffRepresentation,
                  let rep = NSBitmapImageRep(data: tiff),
                  let png = rep.representation(using: .png, properties: [:]), !png.isEmpty else {
                fputs("截图是空的\n", stderr)
                self.finish(3)
                return
            }
            let target = remaining == 1 ? out : URL(fileURLWithPath: "\(out.path).\(frames - remaining + 1)")
            do { try png.write(to: target) } catch { self.fail(error); return }
            if remaining > 1 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { self.capture(remaining - 1) }
            } else {
                self.finish(0)
            }
        }
    }

    func fail(_ error: Error) {
        if finished { return }
        fputs(error.localizedDescription + "\n", stderr)
        finish(4)
    }

    func finish(_ code: Int32) {
        if finished { return }
        finished = true
        exit(code)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let frame = NSRect(x: 0, y: 0, width: width, height: height)
let web = WKWebView(frame: frame)
let window = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
window.contentView = web
// 窗口必须在屏幕里面：WebKit 把屏幕外的视图当成不可见，requestAnimationFrame 一次都不触发
// （第二百六十六轮实测：放在屏幕外 raf=0，挪到屏幕内 raf=36）。设成完全透明、忽略鼠标：用户看不到也点不到它。
window.setFrameOrigin(NSPoint(x: 0, y: 0))
window.alphaValue = 0
window.ignoresMouseEvents = true
window.orderFrontRegardless()
let shot = Shot(web: web)
web.navigationDelegate = shot
web.load(URLRequest(url: url))
DispatchQueue.main.asyncAfter(deadline: .now() + timeout) {
    if !shot.finished {
        fputs("渲染超时\n", stderr)
        shot.finish(5)
    }
}
app.run()
