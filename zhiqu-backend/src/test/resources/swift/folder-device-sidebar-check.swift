// 第二百五十四轮：在真的 WKWebView 里打开 folder-device-sidebar-fixture.js 生成的页面，把左侧文件夹栏画出来，
// 读回 DOM 交给 Java 断言。页面实现和渲染都是发布的那份（整份内联进去），只有外壳和账号数据是桩。
// 用法：folder-device-sidebar-check <fixture.html>
import AppKit
import WebKit

let file = URL(fileURLWithPath: CommandLine.arguments[1])
let dir = file.deletingLastPathComponent()
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 900, height: 700), configuration: config)
web.loadFileURL(file, allowingReadAccessTo: dir)

let started = Date()
Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { timer in
    if Date().timeIntervalSince(started) > 20 {
        print("timeout=true")
        fflush(stdout)
        exit(1)
    }
    web.evaluateJavaScript("window.__done ? JSON.stringify(window.__result) : null") { value, error in
        if let error {
            print("jsError=\(error)")
            fflush(stdout)
            exit(1)
        }
        guard let text = value as? String else { return }
        print(text)
        fflush(stdout)
        timer.invalidate()
        exit(0)
    }
}
app.run()
