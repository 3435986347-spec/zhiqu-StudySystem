// Geometry only: a windowless WKWebView does not provide natural-time rAF/animation playback.
// The page/renderer/UI/CSS are production assets; only session data is synthetic.
import AppKit
import WebKit

let dir = URL(fileURLWithPath: CommandLine.arguments[1])
let width = Double(CommandLine.arguments[2])!
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: width, height: 900), configuration: config)
web.loadFileURL(dir.appendingPathComponent("sidebar.html"), allowingReadAccessTo: dir)

let probe = #"""
void (async()=>{try{
  const side=document.querySelector('.zq-ai-side[data-zq-collapse="left"]');
  const collapse=side.querySelector('.zq-cbtn'), rail=side.querySelector('.zq-rail .zq-xbtn');
  const settle=()=>{for(const a of document.getAnimations()){try{a.finish();a.cancel()}catch(e){a.cancel()}}void side.offsetWidth};
  if(side.classList.contains('zq-collapsed')){rail.click();side.classList.remove('zq-panel-opening');settle()}
  const host=document.querySelector('#zq-local-chats'), rect=e=>e.getBoundingClientRect();
  const short={client:side.clientWidth,button:rect(collapse).left,body:rect(document.querySelector('#zq-chat-col')).left};
  host.innerHTML=sidebarFixture.open;settle();
  const plus=host.querySelector('[data-chat-only-new]');plus.focus({preventScroll:true});settle();
  const out={rows:host.querySelectorAll('[data-local-row]').length,expandedWidth:rect(side).width,
    overflow:getComputedStyle(side).overflowY,gutter:getComputedStyle(side).scrollbarGutter,
    clientDelta:Math.abs(side.clientWidth-short.client),buttonDelta:Math.abs(rect(collapse).left-short.button),
    bodyDelta:Math.abs(rect(document.querySelector('#zq-chat-col')).left-short.body),
    scrolling:side.scrollHeight>side.clientHeight,maxOverlap:0,visibleSamples:0,misses:0};
  side.scrollTop+=rect(plus).top-rect(collapse).top;
  out.alignmentGap=Math.abs(rect(plus).top-rect(collapse).top);
  const hits=()=>document.elementFromPoint(rect(plus).left+rect(plus).width/2,rect(plus).top+rect(plus).height/2)?.closest('button')===plus;
  out.alignedHit=hits();
  for(let n=0;n<=120;n++){
    side.scrollTop=n;const a=rect(plus),b=rect(collapse),s=rect(side);
    out.maxOverlap=Math.max(out.maxOverlap,Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left))*Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)));
    if(a.top>=s.top&&a.bottom<=s.bottom){out.visibleSamples++;if(!hits())out.misses++}
  }
  collapse.click();await new Promise(r=>setTimeout(r,300));settle();
  out.collapsedWidth=rect(side).width;out.collapsedHeight=rect(side).height;
  out.collapsedOverflow=getComputedStyle(side).overflowY;
  const r=rect(rail),s=rect(side),i=rect(rail.querySelector('.zq-icon'));
  out.railInside=r.left>=s.left&&r.right<=s.right&&r.top>=s.top&&r.bottom<=s.bottom;
  out.railIconWidth=i.width;
  window.sidebarResult=out;
}catch(e){window.sidebarResult={error:String(e),stack:e.stack}}})();
"""#
let started = Date()
var launched = false
Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
    if Date().timeIntervalSince(started) > 20 { print("timeout=true"); fflush(stdout); exit(1) }
    if !launched {
        web.evaluateJavaScript("Boolean(document.readyState==='complete'&&window.sidebarFixture&&document.querySelector('.zq-panel-ready .zq-cbtn')&&getComputedStyle(document.querySelector('.zq-cbtn')).position==='sticky')") { value, _ in
            if value as? Bool == true && !launched {
                launched = true
                web.evaluateJavaScript(probe) { _, error in
                    if let error { print("jsError=\(error)"); fflush(stdout); exit(1) }
                }
            }
        }
    } else {
        web.evaluateJavaScript("window.sidebarResult ? JSON.stringify(window.sidebarResult) : null") { value, _ in
            guard let text = value as? String, let data = text.data(using: .utf8),
                  let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            for key in result.keys.sorted() { print("\(key)=\(result[key]!)") }
            print("done=true"); fflush(stdout); exit(0)
        }
    }
}
app.run()
