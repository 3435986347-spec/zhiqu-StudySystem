import test from 'node:test';
import assert from 'node:assert/strict';
import { runTurn } from '../src/agent.js';
import { LocalTools } from '../src/tools/local.js';
import { fakeApi, fakeUi, tmpdir } from './helpers.js';

export const prompt = '请制作一个山西 3D 导览网页，含真实地形、雁门关景点坐标、照片、交互和动画';
export const compare = { text: JSON.stringify({ routes: [
  { method: '真实地形 DEM', geometry: '高程网格', sources: '公开高程栅格', cost: '需下载与降采样', loss: '低分辨率丢失细节' },
  { method: '装饰地形', geometry: '噪声曲面', sources: '程序噪声', cost: '本机生成', loss: '无法体现真实高程' },
], objects: [{name:'地形', role:'primary', requirement:'真实地形', parts:'地表', visible:'高程网格有山脊起伏', distance:'mid',
  action:'导览', failure:'山脊平坦', near:'高程网格', mid:'简化网格', far:'轮廓'}], choice: 0, reason: '真实地形是用户要求' }) };
export function setup(replies) {
  const root = tmpdir();
  return { root, api: fakeApi(replies), mode: 'auto', ui: fakeUi(), maxRounds: 6,
    local: new LocalTools({ root }), system: { text: '系统' }, remoteTools: [], skills: [],
    messages: [], allow: { write: false, run: false, mcp: new Set() }, changedFiles: new Set() };
}
test('普通复杂创作先比较，再执行；缺实物不能播报完成', async () => {
  const ctx = setup([compare, { text: '全部完成了' }]);
  ctx.verbose = true;
  const r = await runTurn(ctx, prompt);
  assert.equal(r.stalled, true);
  assert.match(r.finalText, /未通过/);
  assert.doesNotMatch(ctx.ui.text(), /全部完成了/);
  assert.equal(ctx.api.requests[0].tools.length, 0);
  assert.match(JSON.stringify(ctx.api.requests[1].messages), /真实地形 DEM/);
  assert.equal(JSON.stringify(ctx.api.requests[1].messages).split('【skill：visual-design】').length, 2);
});
test('只读、计划和小改动保持单次请求', async () => {
  for (const text of ['怎么制作这个 3D 游戏？', '只改游戏标题文案', '只讨论做交互网页的思路', '给个制作山西导览网页的方案', '写游戏介绍文案']) {
    const ctx = setup([{ text: '答' }]);
    await runTurn(ctx, text);
    assert.equal(ctx.api.requests.length, 1, text);
  }
});
test('预研不能只复述一条路线，轮数不足不启动额外工作', async () => {
  for (const maxRounds of [2, 6]) {
    const ctx = setup([{ text: '都做好了' }]);
    ctx.maxRounds = maxRounds;
    const result = await runTurn(ctx, prompt);
    assert.equal(result.stalled, true);
    assert.ok(ctx.api.requests.length <= 1);
    assert.equal(result.exhausted, maxRounds === 2);
  }
});
import { findChrome, decodePng, isWebKitHelper } from '../src/tools/preview.js';
const chrome = findChrome();
function visual(body) {
  const ctx = setup([compare, { calls: [{ name: 'write_file', args: { path: 'index.html', content: '<!doctype html><meta charset="utf-8">' + body } }] }, { text: '交付完成' }]);
  const api = ctx.api;
  ctx.api = { stream(route, request, emit) {
    if (request.tools.length || !api.requests.length) return api.stream(route, request, emit);
    ctx.review = request;
    const parts = request.messages[1].content;
    const probe = decodePng(Buffer.from(parts.at(-1).image_url.url.split(',')[1], 'base64'));
    const colors = [];
    for (let x = 0; x < probe.width; x += probe.height) {
      const pixel = Array.from(probe.data.slice(x * probe.channels, x * probe.channels + 3));
      colors.push(['red', 'green', 'blue'][pixel.indexOf(Math.max(...pixel))]);
    }
    const text = JSON.stringify({ passed: true, colors, desktop: '主体清晰且无遮挡', narrow: '按钮完整可用', reason: '已见实例' });
    emit('delta', { text });
    emit('done', { finishReason: 'stop', message: { content: text } });
  } };
  return ctx;
}
const skip = !chrome || isWebKitHelper(chrome);
const art = '<style>body{background:linear-gradient(30deg,red,blue);min-height:100vh;margin:0}</style><h1>作品</h1>';
test('真实双视口画面独立发给核验员，只有两份同页实物可以通过', { skip }, async () => {
  const ctx = visual(art);
  const r = await runTurn(ctx, '请制作交互网页');
  assert.ok(ctx.review);
  assert.equal(r.stalled, false, r.finalText);
  assert.equal(ctx.review.tools.length, 0);
  assert.equal(ctx.review.messages[1].content.filter(p => p.type === 'image_url').length, 3);
});
test('真实浏览器静帧、空白、窄屏溢出、首屏遮挡不能通过', { skip }, async () => {
  for (const [html, issue] of [[art, '静帧'], ['<body></body>', '空白'], [art + '<div style="width:800px;height:12px"></div>', '溢出'], [art + '<aside style="position:fixed;inset:0;background:gray"></aside>', '遮挡']]) {
    const ctx = visual(html);
    const r = await runTurn(ctx, '请制作动画网页');
    assert.match(r.finalText, new RegExp(issue));
  }
});
test('解释请求跳过预研；同一会话继续无法绕过上轮未通过', async () => {
  const ctx = setup([compare, { text: '已完成' }]);
  await runTurn(ctx, '请解释制作 3D 山西旅行景点地图的流程，只要讲思路，不生成代码和文件。');
  assert.equal(ctx.api.requests.length, 1);
  await runTurn(ctx, prompt);
  assert.equal((await runTurn(ctx, '继续')).stalled, true);
});

import { motionRisk, visionProbe } from '../src/visual-audit.js';
import { observedCommand } from '../src/goal.js';
import { reviewCreation, creationPlan } from '../src/creation.js';
import { write } from './helpers.js';

test('采样拒绝闪烁和虚构时间，不把稳定移动当成闪烁', () => {
  const frame = n => ({ width: 2, height: 1, channels: 3, data: Buffer.alloc(6, n) });
  const times = [0, 120, 260, 390, 520];
  assert.match(motionRisk([0, 255, 0, 255, 0].map(frame), times).issue, /闪烁/);
  assert.match(motionRisk([0, 50, 90, 130, 180].map(frame), times.map(() => 1)).issue, /连续/);
  assert.equal(motionRisk([0, 50, 90, 130, 180].map(frame), times).issue, null);
});

test('非视觉验收不认 echo 或零测试', async () => {
  const ctx = setup([]);
  const plan = creationPlan(ctx, '开发一套完整后端服务');
  write(ctx.root, 'service.js', 'export const x = 1;');
  plan.files.add('service.js');
  plan.budget = { review: 2048 };
  for (const [line, output] of [['echo true', 'true'], ['node --test', '# tests 0']]) {
    plan.checks = [{ line, exitCode: 0, output }];
    plan.evidence = [];
    const verdict = await reviewCreation(ctx, plan, async () => ({ finishReason: 'stop', text: '{"passed":true,"reason":"服务已运行"}' }));
    assert.equal(verdict.passed, false);
  }
});
test('data 照片与来源同时送核验，未逐图回答不能过', { skip }, async () => {
  const source = visionProbe().image.image_url.url;
  const ctx = visual(art + '<figure><img src="' + source + '" alt="地点甲"><figcaption><a href="https://example.org/img">地点甲</a></figcaption></figure>');
  const r = await runTurn(ctx, '请制作含照片的交互网页');
  assert.equal(r.stalled, true);
  assert.equal(ctx.review.messages[1].content.length, 5);
  assert.match(ctx.review.messages[1].content[0].text, /example.org/);
});
import { visualAudit } from '../src/visual-audit.js';
test('真实播放并逐站采集超过四张照片', { skip }, async () => {
  const ctx = setup([]);
  const source = visionProbe().image.image_url.url;
  write(ctx.root, 'index.html', art + `
    <button onclick="document.body.style.animation='go 2s linear infinite'">自动导览</button>
    <button onclick="step()">下一站</button>
    <figure><img src="${source}" alt="地点0" data-source="https://example.org/0"></figure>
    <style>@keyframes go {to {transform: translateY(5px)}}</style>
    <script>let i=0;function step(){i=(i+1)%6;let img=document.querySelector('img');img.alt="地点"+i;img.dataset.source="https://example.org/"+i}</script>`);
  const plan = { photo: true, motion: true, budget: { frames: 5 }, text: '自动导览每站照片', evidence: [] };
  const view = await visualAudit(ctx.local, 'index.html', plan);
  assert.equal(view.photos.length, 6);
  assert.equal(view.photos.at(-1).target, '地点5');
});
import { SessionStore } from '../src/session.js';
test('重启后继续未通过的创作，重新采证，不恢复联网许可', async () => {
  const ctx = setup([compare, { text: '已完成' }]);
  ctx.store = new SessionStore(ctx.root);
  ctx.session = ctx.store.create();
  await runTurn(ctx, prompt);
  const state = ctx.store.load(ctx.session.id);
  assert.equal(state.pendingCreation?.text, prompt);
  assert.deepEqual(state.pendingCreation?.files, []);
});
test('真实页面的独立地理冲突能推翻视觉核验的通过', { skip }, async () => {
  const ctx = visual(art + '<script>window.sites=[{name:"雁门关",lat:39.59,lng:112.9}]</script>');
  ctx.local.sandboxNetwork = 'on';
  let queries = 0;
  ctx.geoRequest = async url => {
    queries++;
    assert.equal(new URL(url).searchParams.get('titles'), '雁门关');
    return { status: 200, headers: { date: new Date().toUTCString() }, text: JSON.stringify({
      query: { pages: [{ title: '雁门关', pageid: 33, coordinates: [{ lat: 39, lon: 112.9 }] }] },
    }) };
  };
  const r = await runTurn(ctx, '制作景点交互网页，联网搜索雁门关的坐标');
  assert.equal(queries, 1);
  assert.equal(r.stalled, true);
  assert.match(r.finalText, /65\.6 公里/);
});

test('以交付物表达的 3D 模拟任务要评审回放，参考照片和起伏地形不触发图库、地标要求', () => {
  const ctx = setup([]);
  const task = '一个可操控的三维地表探测场景。沿起伏地形行驶并播放任务回放。参照任务照片细化悬挂，交付一个可直接打开的 HTML 文件。';
  const plan = creationPlan(ctx, task);
  assert.deepEqual([plan?.visual, plan?.motion, plan?.photo, plan?.geo], [true, true, false, false]);
  assert.equal(creationPlan(ctx, '只讨论如何交付一个 3D 网页，不要写代码'), null);
  assert.equal(creationPlan(ctx, '制作三维地形游戏，参考实拍照片建模，同时在图鉴中嵌入照片').photo, true);
});

test('任务回放按钮实际触发后才采样，首屏等待加载层消失', { skip }, async () => {
  const ctx = visual(art + `<div role="progressbar" id="loading">加载中</div>
    <button role="tab">任务回放</button><button disabled onclick="document.body.style.animation='move 4s linear infinite'">▶ 播放任务回放</button>
    <style>@keyframes move {to{transform:translateY(180px)}}</style>
    <script>setTimeout(()=>{document.querySelector('#loading').remove();document.querySelector('button:disabled').disabled=false},1000)</script>`);
  const r = await runTurn(ctx, '制作交互网页，点击播放任务回放，检查闪烁');
  assert.equal(r.stalled, false, r.finalText);
  const report = JSON.parse(ctx.review.messages[1].content[0].text);
  const views = report.evidence.filter(e => e.width);
  assert.equal(views.length, 2);
  assert.ok(views.every(e => e.trigger && e.motion.deltas.some(x => x > 0)));
  assert.equal(ctx.review.messages[1].content.filter(p => p.type === 'image_url').length, 5);
});

test('窄屏面板即使没遮住画布中心，大面积遮挡仍应报告', {skip}, async () => {
  const ctx = visual('<style>body{margin:0}canvas{width:100vw;height:100vh;background:linear-gradient(red,blue)}aside{position:fixed;right:0;top:0;height:100vh;width:46vw;background:#444}@media(min-width:600px){aside{display:none}}</style><canvas></canvas><aside>控制</aside>');
  const result = await runTurn(ctx,'制作响应式交互网页');
  assert.match(result.finalText,/遮挡/);
});

test('允许指针穿透的浮层文字收到下方画布命中，不能当作被盖住', { skip }, async () => {
  const ctx = visual('<canvas style="display:block;background:linear-gradient(red,blue)"></canvas><h1 style="position:absolute;left:12px;top:10px;pointer-events:none">标题</h1>');
  const r = await runTurn(ctx, '制作响应式交互网页');
  assert.equal(r.stalled, false, r.finalText);
});

test('同一成品反复执行相同检查，浮点差异不阻止转入独立验收，也不自动通过',async()=>{
  const path='index.html';
  const check={calls:[{name:'check_page',args:{path:'./'+path+'?t=21&pause=1#s',script:'return 1',screenshot:false}}]};
  const ctx=setup([compare,{calls:[{name:'write_file',args:{path,content:'<html>3D</html>'}}]},check,check,check,{text:'完成'}]);
  ctx.maxRounds=16;
  let n=0;
  ctx.local.checkPage=async()=>{
    if (++n===3) ctx.checkDeclined=true;
    return {content:'相邻亮度差 '+(1.78+n/10000),summary:'完成',errorCount:0};
  };
  const r=await runTurn(ctx,'用 Three.js 制作一个 30 秒循环的单文件 HTML 动画，连看两轮');
  assert.deepEqual([n,ctx.api.requests[5]?.tools.length,r.stalled],[3,0,true]);
  assert.match(r.finalText,/未授权页面检查/);
});

test('已有交付页时，同一截图连续回看也进入验收，不能把截图当通过',async()=>{
  const view={calls:[{name:'view_shot',args:{file:'.zhiqu/shots/shot-1.png'}}]};
  const ctx=setup([compare,{calls:[{name:'write_file',args:{path:'index.html',content:'<html>scene</html>'}}]},view,view,view,{text:'交付'}]);
  ctx.maxRounds=16;
  let n=0;
  ctx.local.viewShot=()=>{if (++n===3) ctx.checkDeclined=true; return {content:'截图',summary:'完成'}};
  await runTurn(ctx,'用 Three.js 制作一个 30 秒循环的单文件 HTML 动画，连看两轮');
  assert.deepEqual([n,ctx.api.requests[5]?.tools.length],[3,0]);
});
