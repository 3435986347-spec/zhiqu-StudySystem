// 在独立临时浏览器中测量。页面不能通过改写 JS 内置函数伪造截图或几何结果。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { assembly, loopPeriod, rotationPeriod, playbackIntent, passiveMotion } from './scene-plan.js';
import { inspectScene, installAudioTrace } from './scene-audit.js';
import { randomInt, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PreviewSession, isWebKitHelper, serveDir, decodePng, encodePng, analyzePng, pixelDiff, pixelShimmer, forContext } from './tools/preview.js';

function measure(withPhotos) {
  const items = [...document.querySelectorAll('h1,h2,button,input,nav a,canvas,img,[role=button]')];
  const photos = [];
  let covered = 0, canvasCovered = 0;
  for (const element of items.slice(0, 200)) {
    const { x, y, width: w, height: h } = element.getBoundingClientRect();
    if (!w || !h || getComputedStyle(element).visibility === 'hidden' || x >= innerWidth || y >= innerHeight || x+w <= 0 || y+h <= 0) continue;
    // 窄屏的侧栏可能遮住接近半幅 3D 场景，却刚好避开中心点。
    if (element.tagName === 'CANVAS' && innerWidth < 600 && w >= innerWidth * .8 && h >= innerHeight * .65) {
      let blocked = 0, sampled = 0;
      for (let row = 0; row < 8; row++) for (let col = 0; col < 10; col++) {
        const stack = document.elementsFromPoint(x + w*(col+.5)/10, y + h*(row+.5)/8);
        const depth = stack.indexOf(element);
        if (depth < 0) continue;
        sampled++;
        if (depth > 0) blocked++;
      }
      if (sampled >= 40) canvasCovered = Math.max(canvasCovered, blocked / sampled);
    }
    // 指针穿透的标题、图层不参与命中测试，由截图评审判断是否可见。
    const hit = getComputedStyle(element).pointerEvents === 'none' ? null :
      document.elementFromPoint(x + w/2, y + h/2);
    if (hit && !element.contains(hit) && !hit.contains(element)) { covered++; continue; }
    if (!withPhotos || photos.length >= 32 || element.tagName !== 'IMG' || w < 64 || h < 48) continue;
    const url = new URL(element.currentSrc || element.src, location.href);
    const citation = element.dataset.source || element.closest('figure')?.querySelector('a[href]')?.href ||
      element.closest('article,section,[role=tabpanel],.detail-view,#detail-view')?.querySelector('.d-source a[href],.source a[href],a[rel=license]')?.href;
    let source = url.origin === location.origin ? url.pathname :
      url.protocol === 'https:' ? url.origin + url.pathname : url.protocol;
    if (citation) {
      try {
        const ref = new URL(citation);
        if (ref.protocol === 'https:') source = ref.origin + ref.pathname;
      } catch { /* 无效出处 */ }
    }
    const target = element.closest('figure')?.querySelector('figcaption')?.innerText || element.alt;
    if (!element.complete || !element.naturalWidth || !target) continue;
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 200;
    const ctx = canvas.getContext('2d');
    const scale = Math.min(320 / element.naturalWidth, 200 / element.naturalHeight);
    const width = Math.round(scale * element.naturalWidth), height = Math.round(scale * element.naturalHeight);
    try {
      ctx.drawImage(element, (320 - width)/2, (200 - height)/2, width, height);
      photos.push({ source: source.slice(0, 240), target: target.slice(0, 100), pixels: canvas.toDataURL().split(',')[1] });
    } catch { /* 跨域图等不可读取的图片不作为证据 */ }
  }
  return { covered, canvasCovered, overflow: document.documentElement.scrollWidth - innerWidth, photos,
    width: innerWidth, height: innerHeight, path: location.href };
}

export function imagePart(png) {
  const shot = forContext({ mediaType: 'image/png', bytes: png.length, base64: png.toString('base64') });
  if (shot.error) throw new Error(shot.error);
  return { type: 'image_url', image_url: { url: 'data:' + shot.mediaType + ';base64,' + shot.base64 } };
}

// 文本端点可能静默丢弃图片。附一张无文字的随机色条，不把答案写进请求。
export function visionProbe() {
  const colors = ['red', 'green', 'blue'];
  const sequence = Array.from({ length: 8 }, () => randomInt(3));
  const height = 64, width = height * sequence.length;
  const data = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) if (i % height < height - 4) data[i * 3 + sequence[Math.floor(i % width / height)]] = 255;
  return { image: imagePart(encodePng({ data, channels: 3, width, height })), colors: sequence.map(i => colors[i]) };
}

export function motionRisk(images, times) {
  if (images.length < 5 || times.length !== images.length || times.some((ms, i) => i && ms - times[i-1] < 80)) return { issue: '未取得真实连续帧' };
  const deltas = images.slice(1).map((image, i) => pixelDiff(image, images[i]).share);
  const shimmer = pixelShimmer(images, 18).share;
  const issue = Math.max(...deltas) < 0.0002 ? '静帧' : shimmer > 0.08 ? '闪烁风险' : null;
  return { times, deltas, shimmer, issue };
}

// 只允许本地预览中的明确导览按钮，不接受模型给出的脚本、选择器、URL 或点击位置。
function tourControl(kind) {
  const pattern = kind === 'restart' ? /^(?:重播|重新播放|再播一次|从头播放|重演|replay|restart(?:animation)?)$/i :
    kind === 'replay' ? /^(?:重播|重新播放|(?:开始|播放|启动|重新)?(?:任务|场景|动画)?回放|(?:play)?(?:mission)?replay)$/i :
    kind === 'next' ? /^(?:下一站|下一个景点|下一景点|下一处)$/ :
    /^(?:开始|播放|启动|开启)?(?:自动)?(?:导览|游览|播放|漫游)$/;
  for (const button of document.querySelectorAll('button,[role="button"]')) {
    if (button.disabled || button.closest('form,a,[role="tab"],[role="tablist"]')) continue;
    const labels = [button.innerText, button.title, button.getAttribute('aria-label')];
    if (!labels.some(s => s && pattern.test(s.replace(/[▶▷⏵→›>↻↺⟳⟲🔄️\s]/g, '')))) continue;
    const r = button.getBoundingClientRect();
    const x = r.left + r.width/2, y = r.top + r.height/2;
    if (button.contains(document.elementFromPoint(x, y))) return { x, y };
  }
  return null;
}

async function collectPhotos(browser, read, dom, plan, signal, issues) {
  const photos = [];
  const used = new Set();
  let current = dom;
  let previous;
  const many = /每|逐站|各站|全部/.test(plan.text);
  for (let step = 0; step < (many ? 32 : 1); step++) {
    signal?.throwIfAborted();
    const group = current.photos.map(p => p.target + p.source).join('\n');
    if (group && used.has(group)) break;
    if (group) used.add(group);
    for (const { target, source, pixels } of current.photos) {
      if (!pixels || !target || !source || source.endsWith(':')) continue;
      if (photos.some(p => p.target === target && p.source === source)) continue;
      if (photos.length >= 32) { issues.push('照片超过本次核验上限'); break; }
      const frame = decodePng(Buffer.from(pixels, 'base64'));
      if (frame?.width === 320 && frame.height === 200) photos.push({ target, source, frame });
    }
    if (!many) break;
    const next = await read(tourControl, 'next');
    if (!next || (previous === '' && !group)) break;
    previous = group;
    await browser.actOnce({ type: 'click', ...next });
    await delay(210, undefined, { signal });
    current = await read(measure, true);
  }
  if (!photos.length) issues.push('照片目标、出处或实际图片不足');
  return photos;
}

// 每张表至多十二张图片，索引、目标和来源保留在文字材料中。
export function photoSheets(photos) {
  const sheets = [];
  for (let i = 0; i < photos.length; i += 12) {
    const batch = photos.slice(i, i + 12);
    const cols = Math.min(3, batch.length);
    const width = 324 * cols, height = 204 * Math.ceil(batch.length / cols);
    const data = Buffer.alloc(3 * width * height, 32);
    batch.forEach(({ frame }, index) => {
      for (let y = 0; y < 200; y++) for (let x = 0; x < 320; x++) {
        const offset = ((Math.floor(index / cols) * 204 + y) * width + (index % cols) * 324 + x) * 3;
        const pos = (y * 320 + x) * frame.channels;
        for (let k = 0; k < 3; k++) data[offset + k] = frame.data[pos + k];
      }
    });
    sheets.push(imagePart(encodePng({ width, height, data, channels: 3 })));
  }
  return sheets;
}

// One chronological contact sheet per viewport (up to twelve frames per
// sheet). Keep finished objects and close-ups at their original resolution.
export function assemblyDetails(frames) {
  const details=[];
  const timeline=[];
  for (const {name,png,id,sourceId} of frames) {
    if (name==='成器'||name==='成器局部'||sourceId) {
      details.push({id,image:imagePart(png)});
      continue;
    }
    const source=decodePng(png);
    const scale=Math.min(320/source.width,200/source.height);
    const w=Math.max(1,Math.floor(source.width*scale)),h=Math.max(1,Math.floor(source.height*scale));
    const data=Buffer.alloc(320*200*3,32);
    for (let y=0;y<h;y++) for (let x=0;x<w;x++) {
      const offset=(Math.floor(y/scale)*source.width+Math.floor(x/scale))*source.channels;
      const target=((Math.floor((200-h)/2)+y)*320+Math.floor((320-w)/2)+x)*3;
      for (let i=0;i<3;i++) data[target+i]=source.data[offset+i];
    }
    timeline.push({id,frame:{width:320,height:200,channels:3,data}});
  }
  for (const [index,image] of photoSheets(timeline).entries()) {
    const ids=timeline.slice(index*12,index*12+12).map(f=>f.id);
    details.push({id:ids[0]+'-sheet',ids,image});
  }
  return details;
}

// 以实际启动/输入时间为基准，不修改页面时钟。过晚的截图保留真实时间，不能冒充回绕帧。
async function sampleLoops(period, start, cdp, signal, rotation) {
  const frames=[], samples=[], seams=[];
  if (period<3000 || period>120000) return {samples,sheets:[]};
  const offset = Math.min(500,period*.1);
  // 复用第一轮截图，取动画中段一个旋转周期内最接近等距时间点的帧。
  const targets=rotation && rotation<period ? Array.from({length:12},(_,i)=>({
    target:(period-rotation)/2+i*rotation/11,delta:Infinity
  })) : [];
  const capture = async target => {
    const wait = start+target-performance.now();
    if (wait>0) await delay(wait,undefined,{signal});
    signal?.throwIfAborted();
    const {data}=await cdp.call('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:1280,height:800,scale:.25}},4000);
    const ms=Math.round(performance.now()-start);
    const png=Buffer.from(data,'base64');
    const image=decodePng(png);
    let sum=0,n=0;
    for (let i=0;i<image.data.length;i+=image.channels*97) {
      sum+=image.data[i]*.299+image.data[i+1]*.587+image.data[i+2]*.114;
      n++;
    }
    const shot={ms,png,luma:Math.round(sum/n*10)/10};
    for (const t of targets) {
      const delta=Math.abs(ms-t.target);
      if (ms<period && delta<t.delta && delta<=rotation/10) {t.shot=shot;t.delta=delta;}
    }
    return shot;
  };
  const append = ({ms,png,luma}) => {
    const id='loop-'+(samples.length+1);
    frames.push({id,png});
    samples.push({id,ms,luma});
  };
  // 每轮一张 3×4 联系表。前九格各取一段中增亮最明显的实拍，最后三格专看接缝。
  for (const end of [period,period*2]) {
    const span=(period-2*offset)/9;
    const steps=Math.max(1,Math.min(10,Math.floor(span/300)));
    let previous;
    for (let i=0;i<9;i++) {
      let best,score=-Infinity;
      for (let j=1;j<=steps;j++) {
        const target=end-period+(i+j/steps)*span;
        if (j<steps && start+target<performance.now()) continue;
        const shot=await capture(target);
        const change=shot.luma-(previous??shot.luma);
        if (change>=score) { best=shot; score=change; }
        previous=shot.luma;
      }
      append(best);
    }
    // 连续采集接缝两侧，记录每帧实际时间和相邻亮度差，联系表保留前、中、后三格。
    const burst=[];
    for (let i=0;i<24;i++) {
      const shot=await capture(end-offset+2*offset*i/23);
      burst.push(shot);
      if (i>=3 && shot.ms>=end+offset) break;
    }
    const imgs=burst.map(s=>decodePng(s.png));
    const metrics=burst.map(({ms,luma},i)=>({ms,luma,delta:i ? +pixelDiff(imgs[i-1],imgs[i]).mean.toFixed(3) : null}));
    seams.push({end,frames:metrics,shimmer:pixelShimmer(imgs)});
    const middle=Math.max(1,Math.min(burst.length-2,burst.findIndex(s=>s.ms>=end)));
    for (const index of [0,middle,burst.length-1]) append(burst[index]);
  }
  for (const [i,shot] of [...new Set(targets.map(t=>t.shot).filter(Boolean))].entries()) {
    const id='rotation-'+(i+1);
    frames.push({id,png:shot.png});
    samples.push({id,ms:shot.ms,luma:shot.luma});
  }
  return {samples,seams,sheets:assemblyDetails(frames)};
}

async function capture(local, file, width, height, plan, signal) {
  const scene = plan.scene && plan.probes !== false;
  const embedded = width===960;
  let temp;
  const browser = new PreviewSession({ chrome: local.chrome, root: local.root });
  const stop = () => browser.killBrowser().catch(() => {});
  signal?.addEventListener('abort', stop, { once: true });
  try {
    signal?.throwIfAborted();
    await browser.ensure(width, height);
    const standalone = scene && plan.single;
    let url;
    if (standalone) {
      const source = local.guard.resolveReadable(file).path;
      if (!source) throw new Error('交付文件不可用');
      temp=fs.mkdtempSync(path.join(os.tmpdir(),'zhiqu-single-'));
      const copy=path.join(temp,'index.html');
      fs.copyFileSync(source,copy);
      url=pathToFileURL(copy).href;
    } else {
      browser.site = await serveDir(local.root);
      url=(await browser.pageUrl(file)).url;
    }
    const cdp = browser.cdp;
    const contexts=new Map(), audio={state:null};
    if (scene) {
      cdp.on('Runtime.executionContextCreated',({context})=>{
        if (context.auxData?.isDefault) contexts.set(context.auxData.frameId,context.id);
      });
      for (const event of ['contextCreated','contextChanged']) cdp.on('WebAudio.'+event,({context})=>{audio.state=context.contextState;});
      await cdp.call('WebAudio.enable').catch(()=>{});
      await cdp.call('Page.addScriptToEvaluateOnNewDocument',{source:'('+installAudioTrace.toString()+')()'});
      await cdp.call('Page.setDownloadBehavior',{behavior:'deny'});
      await cdp.call('Network.enable');
      await cdp.call('Network.setBlockedURLs',{urls:['ws:*','wss:*','ftp:*']});
    }
    let blocked=0;
    let target=embedded ? 'data:text/html;charset=utf-8,'+encodeURIComponent('<style>*{margin:0;border:0}iframe{display:block;width:100vw;height:100vh}</style><iframe src="'+url.replaceAll('"','%22')+'"></iframe>') : url;
    if (embedded && standalone) {
      const wrapper=path.join(temp,'frame.html');
      fs.writeFileSync(wrapper,decodeURIComponent(target.split(',').slice(1).join(',')));
      target=pathToFileURL(wrapper).href;
    }
    const wrapper=embedded&&!standalone?new URL('/__frame_'+randomInt(1e9),url).href:null;
    const wrapperBody=wrapper?Buffer.from(decodeURIComponent(target.split(',').slice(1).join(','))).toString('base64'):null;
    if (wrapper) target=wrapper;
    const current=async()=>{
      const tree=(await cdp.call('Page.getFrameTree')).frameTree;
      return embedded ? tree.childFrames?.[0]?.frame : tree.frame;
    };
    const origin = new URL(url).origin;
    const resources = new Set();
    let errors = 0;
    cdp.on('Runtime.exceptionThrown', () => errors++);
    // Three.js 的 GLSL 编译错误走 console.error，不会触发 exceptionThrown。
    const shaderErrors = new Set();
    cdp.on('Runtime.consoleAPICalled', ({type,args})=>{
      if (type!=='error' || !Array.isArray(args) || shaderErrors.size>=4) return;
      const log = args.slice(0,16).map(a=>typeof a.value==='string'?a.value.slice(0,2048):'').join(' ');
      if (!/THREE\.WebGLProgram:.*shader error|(?:fragment|vertex) shader is not compiled/i.test(log)) return;
      const line = log.match(/ERROR:\s*\d+:(\d+)/i)?.[1];
      shaderErrors.add('WebGL 着色器编译或链接失败'+(line?'，编译器报告第 '+line+' 行':''));
    });
    cdp.on('Fetch.requestPaused', event => {
      const { requestId, request } = event;
      let dest;
      try { dest = new URL(request.url); decodeURIComponent(dest.pathname); }
      catch { cdp.call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {}); return; }
      if (wrapper && dest.href===wrapper && request.method==='GET') {
        cdp.call('Fetch.fulfillRequest',{requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/html; charset=utf-8'}],body:wrapperBody}).catch(()=>{});
        return;
      }
      const allow = request.method === 'GET' && (standalone ? dest.href===url || dest.href===target : dest.origin===origin);
      if (!allow && !dest.pathname.endsWith('/favicon.ico')) blocked++;
      if (allow) resources.add(standalone ? file : decodeURIComponent(dest.pathname.slice(1)));
      cdp.call(allow ? 'Fetch.continueRequest' : 'Fetch.failRequest', allow ? { requestId } : { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    });
    await cdp.call('Fetch.enable');
    signal?.throwIfAborted();
    const loaded = cdp.once('Page.loadEventFired', 8000);
    await cdp.call('Page.navigate', { url:target });
    if (!await loaded) throw new Error('页面加载超时');
    await delay(450, undefined, { signal });
    if (embedded) {
      // Only focus the harness-owned wrapper's frame. No synthetic click inside the page.
      await cdp.call('Runtime.evaluate', {expression:'document.querySelector("iframe")?.focus()'});
    }
    const frame = await current();
    if (frame.url !== url) throw new Error('页面已跳转');
    const { executionContextId } = await cdp.call('Page.createIsolatedWorld', { frameId: frame.id });
    const read = async (fn, arg) => {
      const { result, exceptionDetails } = await cdp.call('Runtime.evaluate', { contextId: executionContextId,
        returnByValue: true, awaitPromise:true, expression: '(' + fn.toString() + ')(' + JSON.stringify(arg) + ')' }, 4000);
      if (exceptionDetails) throw new Error('浏览器采样失败');
      return result.value;
    };
    // 页面 load 后 WebGL 仍可能在初始化，避免核验加载遮罩或点击禁用按钮。
    const loading = () => [...document.querySelectorAll('#loading,#loader,.loading-overlay,[role=progressbar],[aria-busy=true]')]
      .some(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' &&
        Number(getComputedStyle(el).opacity) > .05 && (el.matches('#loading,#loader,.loading-overlay,[aria-busy=true]') ||
          /加载|loading/i.test([el.innerText,el.getAttribute('aria-label'),el.getAttribute('aria-valuetext')].join(' '))));
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline && await read(loading)) await delay(200, undefined, { signal });
    if (scene && await read(loading)) throw new Error('加载遮罩超时');
    const dom = await read(measure, plan.photo && width > 600);
    if (dom.path !== url || dom.width !== width || dom.height !== height) throw new Error('视口或页面不符');
    const playback = scene && assembly(plan.text) ? 'none' : playbackIntent(plan.text);
    const requiresButton = !['none','auto'].includes(playback);
    const trigger = requiresButton ? await read(tourControl, playback) : null;
    const period = scene && width===1280 ? loopPeriod(plan.text) : null;
    let started = period===null ? 0 : performance.now()-await read(()=>performance.now());
    let reset;
    const times = [], frames = [];
    let png, lastFrame;
    for (let i = 0; i < plan.budget.frames + Number(Boolean(trigger)); i++) {
      if (i === 1 && trigger) {
        if (playback === 'restart') {
          // 先让时间轴离开开场，避免把一直在播放的背景当成按钮响应。
          await delay(1100, undefined, { signal });
          const before = await cdp.call('Page.captureScreenshot', { format:'png' }, 4000);
          const image = decodePng(Buffer.from(before.data,'base64'));
          const point = await read(tourControl, playback);
          if (!point) throw new Error('重播控件已不可用');
          Object.assign(trigger, point);
          reset = { before: pixelDiff(frames[0],image).mean };
        }
        started=performance.now();
        await browser.actOnce({ type: 'click', ...trigger });
      }
      if (i) await delay(120 + i * 9, undefined, { signal });
      const shot = await cdp.call('Page.captureScreenshot', { format: 'png' }, 4000);
      times.push(Math.round(performance.now()));
      const buf = Buffer.from(shot.data, 'base64');
      const image = decodePng(buf);
      if (image?.width !== width || image?.height !== height) throw new Error('截图尺寸不符');
      frames.push(image);
      png ||= buf;
      if (i && (trigger || scene && passiveMotion(plan))) lastFrame = buf;
    }
    if (reset) {
      reset.after = Math.min(...frames.slice(1,4).map(image=>pixelDiff(frames[0],image).mean));
      reset.observed = reset.before > .1 && reset.after < .7 * reset.before;
    }
    const cycles = period===null ? null : await sampleLoops(period,started,cdp,signal,rotationPeriod(plan.text));
    const details = scene ? await inspectScene({browser,contextId:contexts.get(frame.id),read,plan,local,width,height,signal,initial:frames[0],audio}) : null;
    const last = await current();
    if (last.url !== url || last.loaderId !== frame.loaderId) throw new Error('采样期间页面已更换');
    const issues = [];
    if (scene && blocked) issues.push('拦截外部依赖 '+blocked);
    if (requiresButton && !trigger) issues.push('未能确认'+({restart:'重播',replay:'回放',tour:'导览播放',play:'播放'})[playback]+'控件');
    if (dom.canvasCovered >= .4) issues.push('窄屏画布遮挡约 ' + Math.round(dom.canvasCovered * 100) + '%');
    if (analyzePng(png).share > 0.997) issues.push('空白或近单色');
    if (dom.overflow > 2) issues.push('横向溢出');
    if (dom.covered) issues.push('首屏遮挡风险');
    if (errors) issues.push('页面运行错误');
    issues.push(...shaderErrors);
    const motion = plan.motion && !(scene&&assembly(plan.text)) ? motionRisk(trigger ? frames.slice(1) : frames, trigger ? times.slice(1) : times) : null;
    if (motion?.issue) issues.push(motion.issue);
    const photos = plan.photo && width > 600
      ? await collectPhotos(browser, read, trigger ? await read(measure, true) : dom, plan, signal, issues) : [];
    return { details, sheets:cycles?.sheets, image: imagePart(png), action: lastFrame && imagePart(lastFrame), photos, resources, observation: { hash:createHash('sha256').update(png).digest('hex'), mode:(embedded?'iframe-':'')+(standalone?'file':'http'), scene:details?.record, width, height, file, issues, motion, trigger, playback, reset, loop:cycles && {period,samples:cycles.samples,seams:cycles.seams}, canvasCovered: dom.canvasCovered, shot: local.saveShot(png) } };
  } finally {
    signal?.removeEventListener('abort', stop);
    try { await browser.close(); } finally { if (temp) fs.rmSync(temp,{recursive:true,force:true}); }
  }
}

export async function visualAudit(local, file, plan, signal) {
  const images = [], actions = [], photos = [], resources = new Set(), details=[];
  for (const [label, width, height] of [['桌面', 1280, 800], ['窄屏', 390, 844], ...(plan.scene && plan.probes!==false ? [['内嵌',960,640]] : [])]) {
    signal?.throwIfAborted();
    try {
      if (!local.chrome || isWebKitHelper(local.chrome)) throw new Error('缺少 Chromium');
      const view = await capture(local, file, width, height, plan, signal);
      images.push(view.image);
      if (view.sheets) details.push(...view.sheets);
      if (view.details) {
        if (assembly(plan.text)) details.push(...assemblyDetails(view.details.images));
        else for (const {id,png} of view.details.images) {
          details.push({id,image:imagePart(png)});
        }
        const {issues,unknown,visualIssues,visualUnknown}=view.details.record;
        if (visualIssues.length || visualUnknown.length) plan.evidence.push({
          label:label+'构图与近景',group:'visual',grade:visualIssues.length?'conflict':'unknown',optional:!plan.strict,
          issues:[...visualIssues,...visualUnknown]});
        if (issues.length || unknown.length || view.details.record.actions.some(a=>a.kind!=='camera')) plan.evidence.push({
          label:label+'操作', group:'functional',grade:issues.length?'conflict':unknown.length?'unknown':'observed',issues:[...issues,...unknown]});
      }
      if (view.action) actions.push(view.action);
      const {motion,trigger,reset} = view.observation;
      if (plan.scene && (trigger || passiveMotion(plan))) {
        const observed = motion && !motion.issue && (!reset || reset.observed);
        plan.evidence.push({label:label+(reset?'重播':trigger?'播放':'自动动画'),group:'functional',
          grade:observed?'observed':'unknown',issues:observed?[]:[motion?.issue || (reset?'点击后未确认画面回到开场':'缺少连续帧')]});
      }
      photos.push(...view.photos);
      for (const resource of view.resources) resources.add(resource);
      plan.evidence.push({ label, group:'delivery', grade: view.observation.issues.length ? 'conflict' : 'observed', ...view.observation });
    } catch (e) {
      if (signal?.aborted) throw e;
      plan.evidence.push({ label, group:'delivery', grade: 'unknown', file, issues: [e.message==='加载遮罩超时'?e.message:'无法检查首屏或动态画面'] });
    }
  }
  return { images, actions, photos, resources, details:details.slice(0,16) };
}
