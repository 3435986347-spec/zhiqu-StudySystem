import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LocalTools } from '../src/tools/local.js';
import { tmpdir, write } from './helpers.js';
import { snapshot } from '../src/tools/shell-writes.js';
import * as creation from '../src/creation.js';
const ctxFor = () => {
  const root = tmpdir();
  return { mode: 'auto', root, local: new LocalTools({ root }) };
};
test('超限说明原因，局部构建与预览互证，不认导航、模板、历史和过期依赖', async () => {
  const ctx = ctxFor();
  write(ctx.root, 'game/src.html', 'a');
  write(ctx.root, 'game/build.py', 'b');
  write(ctx.root, 'old/index.html', 'c');
  const reasons = [];
  assert.equal(snapshot(ctx.root, { maxFiles: 0, onLimit: r => reasons.push(r) }), null);
  assert.deepEqual(reasons, ['files']);
  const plan = creation.creationPlan(ctx, '制作三维山间寺庙');
  assert.ok(plan.artifacts);
  const log = plan.artifacts;
  const before = log.before({ cwdRel: '.', command: 'cd game && python3 build.py' });
  write(ctx.root, 'game/index.html', 'x'.repeat(300000));
  const diff = log.after(before, null, 0);
  assert.deepEqual(diff.created, ['game/index.html']);
  for (const f of ['game/index.html', 'old/index.html', 'game/src.html', 'index.html']) {
    if (f === 'index.html') { write(ctx.root, f, '导航'); log.write(f); }
    log.preview(f, 'check_page');
  }
  assert.equal(log.choose().file, 'game/index.html');
  assert.equal(log.choose('old/index.html').file, undefined);
  write(ctx.root, 'game/src.html', 'd');
  assert.match(log.choose().issue, /过期/);
});
test('同强度的入口不猜测，不从声明恢复授权', () => {
  const ctx = ctxFor();
  const log = creation.creationPlan(ctx, '制作三维山间寺庙').artifacts;
  assert.ok(log);
  for (const f of ['a/index.html','b/index.html']) {
    write(ctx.root,f,'<canvas>');
    log.write(f);
    log.preview(f,'check_page');
  }
  assert.ok(log.choose().issue);
  assert.equal(log.choose('交付 a/index.html').file,'a/index.html');
  fs.symlinkSync(tmpdir(), ctx.root+'/link');
  write(ctx.root,'link/other.html','bad');
  log.write('link/other.html');
  assert.ok(log.choose('link/other.html').issue);
});
const object = { name:'雪松', role:'primary', requirement:'雪松分枝', parts:'枝与积雪', visible:'近景可见分枝、积雪贴合上表面、深绿枝缘露出',
  distance:'near', action:'静态', failure:'圆锥整壳', near:'径向分枝', mid:'实例化', far:'轮廓代理' };
const decision = { routes:['分枝网格','圆锥叠层'].map(method=>({method,geometry:method,sources:'本地',cost:'可控',loss:'轮廓粗糙'})),choice:0,reason:'贴雪',objects:[object] };
const reply = d=>({finishReason:'stop',text:JSON.stringify(d)});
test('内置建模技能和严格结构目标，仅路由实际建模',()=>{
  const ctx = ctxFor();
  for(const task of ['制作三维寺庙','生成火星车模型','制作立体地形']) {
    const p=creation.creationPlan(ctx,task);
    assert.ok(p?.scene,task);
    assert.match(creation.builtinVisual(p),/【skill：3d-modeling】/);
  }
  for(const task of ['做 2D 配色','只讨论制作3D寺庙方案','修改3D标题','制作极简3D寺庙']) assert.ok(!creation.creationPlan(ctx,task)?.scene);
  const plan=creation.creationPlan(ctx,'制作三维雪松分枝');
  assert.equal(creation.parseResearch(reply({...decision,objects:[{...object,visible:'雪松很精致'}]}),plan),null);
  assert.equal(creation.parseResearch(reply({...decision,routes:decision.routes.map(r=>({...r,geometry:'CDN'}))}),plan),null);
  assert.deepEqual(creation.parseResearch(reply(decision),plan).objects,[object]);
});
test('视觉和功能分别判定，建议不拦截，窄屏缺失保留未知',()=>{
  assert.equal(typeof creation.acceptScene,'function');
  const rows=[{group:'delivery',grade:'observed'},{group:'functional',grade:'verified'},{group:'visual',grade:'conflict'}];
  const a=creation.acceptScene(rows);
  assert.equal(a.passed,false);
  assert.equal(a.functional.status,'passed');
  assert.equal(a.visual.status,'conflict');
  rows[2].optional=true;
  assert.equal(creation.acceptScene(rows).visual.status,'unknown');
  rows.push({group:'visual',grade:'verified'});
  assert.equal(creation.acceptScene(rows).passed,true);
  rows[1].grade='conflict';
  assert.equal(creation.acceptScene(rows).passed,false);
});
import { fakeApi, fakeUi } from './helpers.js';
import { runTurn, runGoal } from '../src/agent.js';
const context = replies => ({ ...ctxFor(),api:fakeApi(replies),ui:fakeUi(),system:{text:'test'},skills:[],remoteTools:[],messages:[],maxRounds:8,allow:{write:false,run:false,mcp:new Set()} });
test('普通与目标循环同走预研，残缺预研退回一次，没有交付物不能宣告完成',async()=>{
  for(const goal of [false,true]){
    const ctx=context([{text:'{}'},reply(decision),...(goal?[{calls:[{name:'goal_update',args:{status:'achieved',summary:'好了',evidence:'测过了'}}]}]:[]),{text:'已完成'}]);
    const text='制作3D雪松分枝';
    if(goal){
      ctx.goal={text,criteria:'无报错',turns:0,status:'active'};
      assert.equal(await runGoal(ctx,{maxTurns:1}),'blocked');
    } else assert.equal((await runTurn(ctx,text)).stalled,true);
    assert.equal(ctx.api.requests[1]?.tools.length,0);
    assert.match(JSON.stringify(ctx.api.requests[2].messages),/【skill：3d-modeling】/);
  }
});
test('索引与非索引、实例、隐藏和共享材质分开计，密集圆锥仍可疑',async()=>{
  const mod=await import('../src/tools/scene-metrics.js').catch(()=>({}));
  assert.equal(typeof mod.inventory,'function');
  const material={};
  const geometry={type:'ConeGeometry',index:{count:60}};
  const tree={name:'雪松',children:[{isMesh:true,geometry,material,isInstancedMesh:true,count:3},
    {isMesh:true,geometry,material},{isMesh:true,geometry:{attributes:{position:{count:9}}},material},
    {visible:false,children:[{isMesh:true,geometry,material}]}]};
  for (const count of [60,60000]){
    geometry.index.count=count;
    const result=mod.inventory(tree);
    assert.equal(result.triangles,4*count/3+3);
    assert.equal(result.instances,3);
    assert.equal(result.geometries,2);
    assert.equal(result.materials,1);
    assert.match(mod.suspicions(result,[object]).join(),/分枝/);
    assert.deepEqual(mod.suspicions(result,[{...object,role:'background'}]),[]);
  }
  assert.equal(mod.inventory(null),null);
});
import { findChrome, isWebKitHelper } from '../src/tools/preview.js';
import { visualAudit } from '../src/visual-audit.js';
const skip = !findChrome() || isWebKitHelper(findChrome());
const sample = `<!doctype html><meta charset=utf-8><style>body{margin:0;height:100vh;background:linear-gradient(red,blue)}</style>
<button onclick="document.body.style.background='linear-gradient(white,blue)'">雪景</button>
<button onclick="document.body.style.background='linear-gradient(pink,red)'">樱花</button>
<button onclick="document.body.style.background='linear-gradient(red,orange)'">红枫</button>
<button onclick="document.body.style.background='linear-gradient(green,yellow)'">雪松</button>
<button onclick="document.body.style.background='linear-gradient(cyan,gray)'">侧视</button>
<script>window.scene={isScene:true,name:'雪松',children:[{isMesh:true,geometry:{type:'ConeGeometry',index:{count:60}},material:{}}]};window.renderer={domElement:document.body,info:{render:{triangles:12,calls:2}}};</script>`;
test('真实单文件和 iframe 截图、时序、近景与独立渲染统计', {skip}, async()=>{
  const ctx=ctxFor();
  const plan=creation.creationPlan(ctx,'制作单文件三维雪松，切换雪景樱花红枫');
  plan.objects=[object];plan.budget=creation.budgetFor(plan,64000,20);
  write(ctx.root,'index.html',sample);
  const view=await visualAudit(ctx.local,'index.html',plan);
  assert.equal(view.images.length,3,JSON.stringify(plan.evidence));
  const views=plan.evidence.filter(e=>e.width);
  assert.deepEqual(views.map(v=>v.width),[1280,390,960]);
  assert.ok(views.every(v=>v.mode.includes('file') && v.scene.metrics.submitted.triangles===12 && v.scene.metrics.inventory.triangles===20));
  assert.deepEqual(views[0].scene.actions.slice(0,4).map(a=>a.name),['雪景','樱花','红枫','雪景']);
  assert.ok(views[0].scene.shots.some(s=>s.name==='雪松' && s.shot));
});
test('同一需求下冲突优先，重建后才允许比较，不凭美术结论抵消功能',()=>{
  assert.equal(typeof creation.assessReview,'function');
  const plan={strict:true,text:'三维雪松',objects:[object],evidence:[{group:'delivery',grade:'observed',label:'桌面'}]};
  const verdict={passed:true,reason:'都好',structure:'可见分叉',materials:'颜色分明',iframe:'横向完整',
    defects:[{object:'雪松',view:'桌面',impact:'外形错误',evidence:'仅有圆锥',expected:'分枝',retest:'重拍',severity:'required'}]};
  const r=creation.assessReview(plan,verdict,true);
  assert.equal(r.passed,false);
  assert.match(r.reason,/雪松.*重拍/);
  assert.equal(r.repairable,true);
});
import { WorkState } from '../src/state.js';
import { encodePng } from '../src/tools/preview.js';
test('同视图不同材质的独立修改可继续，数值回退仍锁，精修声明不能解锁',()=>{
  const w=new WorkState();
  const edit=(target,line,value)=>w.edited('a.js',{line,refinement:{object:'檐口',target,from:line,to:line,value,view:'1280-1',before:'a',after:'b'}});
  edit('wood',1,'v1');edit('tile',2,'v2');
  assert.equal(edit('snow',3,'v3'),null);
  edit('wood',1,'v4');edit('wood',1,'v1');
  assert.ok(w.churnHold('a.js',1));
  w.note({kind:'decision',text:'我现在还在精修这一个地方，继续精修就行了'});
  assert.ok(w.churnHold('a.js',1));
});
test('本地参考只按授权进入预研，离线不发图，缺少参考不能凭空引用',async()=>{
  const ctx=ctxFor();
  const img=encodePng({width:8,height:8,channels:3,data:Buffer.alloc(192,120)});
  write(ctx.root,'ref.png',img);
  const plan=creation.creationPlan(ctx,'制作三维雪松，离线参考 ref.png');
  assert.equal(typeof creation.sceneReferences,'function');
  plan.references=await creation.sceneReferences(ctx,plan);
  assert.equal(plan.references.length,1);
  assert.ok(!JSON.stringify(creation.researchRequest(plan,[],'')).includes('base64'));
  assert.equal(creation.parseResearch(reply({...decision,references:[{source:'fake',observation:'树枝',adopt:'贴雪',uncertainty:'季节'}]}),plan),null);
});
test('评审去掉构建目录清单、操作保留时序和证据编号',()=>{
  assert.equal(typeof creation.reviewRows,'function');
  const rows=creation.reviewRows([{label:'本轮成品',digest:'b',build:{inputs:[['private.js','123']]}},{label:'窄屏',scene:{shots:[{id:'390-1',name:'雪松'}],actions:[{name:'樱花',samples:[{ms:120,delta:.1}]}]}}]);
  assert.ok(!JSON.stringify(rows).includes('private.js'));
  assert.match(JSON.stringify(rows),/390-1/);
  assert.match(JSON.stringify(rows),/120/);
});
test('拒绝本地参考上传和否定联网时不访问外部服务',async()=>{
  const ctx=ctxFor();ctx.local.sandboxNetwork='on';
  let calls=0;
  ctx.sceneRequest=async()=>{calls++;throw Error('offline');};
  write(ctx.root,'ref.png',encodePng({width:8,height:8,channels:3,data:Buffer.alloc(192,120)}));
  for (const deny of ['不允许上传','禁止发送','不可上传','不允许联网',"don't send to model"]){
    const plan=creation.creationPlan(ctx,'制作三维雪松，参考 ref.png ，'+deny);
    const refs=await creation.sceneReferences(ctx,plan);
    assert.ok(refs.length && !refs[0].image,deny);
  }
  assert.equal(calls,0);
});
import { decodePng } from '../src/tools/preview.js';
test('隔离上下文收到三视图，首次树冠退修，实改后重新取证', {skip}, async()=>{
  const page=content=>({calls:[{name:'write_file',args:{path:'index.html',content}}]});
  const ctx=context([reply(decision),page(sample),{text:'交付 index.html'},page(sample.replaceAll('green','black')),{text:'交付 index.html'}]);
  const base=ctx.api, seen=[];
  ctx.api={async stream(url,request,emit){
    if (request.tools.length || !base.requests.length) return base.stream(url,request,emit);
    assert.equal(request.messages.length,2);
    const parts=request.messages[1].content;
    const report=JSON.parse(parts[0].text);
    assert.ok(!report.checks);
    assert.equal(report.evidence.filter(e=>e.width).length,3);
    assert.ok(report.detailIds.length);
    seen.push(report.evidence[0].digest);
    const img=decodePng(Buffer.from(parts.at(-1).image_url.url.split(',')[1],'base64'));
    const colors=[];
    for(let x=0;x<img.width;x+=img.height){
      const p=[...img.data.slice(img.channels*x,img.channels*x+3)];
      colors.push(['red','green','blue'][p.indexOf(255)]);
    }
    const passed=seen.length===2;
    const text=JSON.stringify({colors,passed,desktop:'分枝可见',narrow:'未裁切',iframe:'分枝完整',reason:'树冠结构',structure:'枝缘贴雪',materials:'明暗层次',
      defects:passed?[]:[{object:'雪松',view:'桌面',impact:'缺少细节',evidence:'重复圆锥',expected:'分枝',retest:'同角度重拍',severity:'required'}]});
    emit('delta',{text});emit('done',{finishReason:'stop',message:{content:text}});
  }};
  const r=await runTurn(ctx,'制作单文件三维雪松分枝');
  assert.equal(r.stalled,false,r.finalText);
  assert.equal(seen.length,2);
  assert.notEqual(seen[0],seen[1]);
});
test('大工作区嵌套 test 路径不能误排模板，未预览的构建要阻止导航冒充',()=>{
  const ctx=ctxFor(),dir='test/games/mountain-temple';
  write(ctx.root,dir+'/src.html','a');
  write(ctx.root,dir+'/tone.js','v1');
  const log=creation.creationPlan(ctx,'制作三维寺庙').artifacts;
  const scope=log.before({cwdRel:dir,command:'python3 build.py'});
  write(ctx.root,dir+'/index.html','寺庙');
  log.after(scope,null,0);
  write(ctx.root,'index.html','导航');
  log.write('index.html');log.preview('index.html','preview_page');
  assert.ok(log.choose().issue);
  log.preview(dir+'/index.html','check_page');
  assert.equal(log.choose().file,dir+'/index.html');
  write(ctx.root,dir+'/tone.js','v2');
  assert.match(log.choose().issue,/过期/);
});
test('负向上传指令不可被参考图片向模型外发功能覆盖',async()=>{
  const ctx=ctxFor();
  write(ctx.root,'ref.png',encodePng({width:8,height:8,channels:3,data:Buffer.alloc(192,120)}));
  const plan=creation.creationPlan(ctx,'制作三维雪松，参考 ref.png ，可上传参考图，禁止外传');
  const refs=await creation.sceneReferences(ctx,plan);
  assert.ok(!refs[0].image);
});
test('低预算与严格复查时缺少必要功能证据，结论保留未知和明确缺项',()=>{
  const ctx=ctxFor();
  const plan=creation.creationPlan(ctx,'制作三维火星车游戏，键盘操控');
  const b=creation.budgetFor(plan,12000,4);
  assert.ok(b.enough && b.reserve>=1);
  plan.evidence=[{label:'桌面',group:'delivery',grade:'observed'},{label:'独立核对',group:'visual',grade:'verified'}];
  const verdict=creation.assessReview(plan,{passed:true,structure:'连杆',materials:'高光',iframe:'完整',defects:[],reason:'正常'},true);
  assert.equal(verdict.acceptance.functional.status,'unknown');
  assert.match(verdict.reason,/操作|功能/);
});

test('驾驶按键完整传到独立页和内嵌画布，未响应方向键不能靠加速通过', {skip}, async()=>{
  const ctx=ctxFor();
  const plan=creation.creationPlan(ctx,'制作单文件三维赛车，W 加速、A 转向、空格漂移');
  plan.objects=[];plan.budget=creation.budgetFor(plan,64000,20);
  for (const turn of [true,false]) {
    plan.evidence=[];
    write(ctx.root,'index.html',`<style>body{margin:0;background:linear-gradient(red,blue)}</style>
    <script>onkeydown=e=>{if(!e.repeat && (e.code==='KeyW'|| (${turn} && e.code==='KeyA')))
    document.body.style.background=e.code==='KeyA'?'linear-gradient(white,blue)':'linear-gradient(pink,red)'}</script>`);
    await visualAudit(ctx.local,'index.html',plan);
    const rows=plan.evidence.filter(e=>e.group==='functional');
    assert.equal(rows.length,3);
    assert.ok(rows.every(r=>turn?r.grade==='observed':r.grade!=='observed'),JSON.stringify(rows));
  }
});

test('参考图上传授权与其他文件隔离，不能从上传日志推定允许发图',async()=>{
  const ctx=ctxFor();
  for(const name of ['ref.png','other.png']) write(ctx.root,name,encodePng({width:8,height:8,channels:3,data:Buffer.alloc(192,120)}));
  const read=text=>creation.sceneReferences(ctx,creation.creationPlan(ctx,'制作三维雪松，参考 ref.png ，'+text));
  assert.ok(!(await read('允许上传日志'))[0].image);
  const refs=await read('允许上传参考图。另有 other.png 不参与');
  assert.deepEqual(refs.filter(r=>r.image).map(r=>r.source),['ref.png']);
});

const lighthouse = '用 Three.js 和手写 GLSL 做一个单文件 HTML，让灯塔所在的海面从黄昏转为暴风雨夜并循环，注意检查闪烁。';
test('灯塔预研空正文或截断时仅补一次，实施恢复用户思考档位', async () => {
  for (const first of [{reasoning:'仅有思考',finishReason:'length'}, {text:'   '}, {text:'{"routes":[',finishReason:'length'}]) {
    const ctx=context([first,reply(decision),{text:'已完成'}]);
    ctx.effort='max';
    const result=await runTurn(ctx,lighthouse);
    assert.equal(ctx.api.requests[1]?.reasoning,'instant');
    assert.equal(ctx.api.requests[1].tools.length,0);
    assert.equal(ctx.api.requests[2]?.reasoning,'max');
    assert.ok(ctx.api.requests[2].tools.length);
    assert.equal(result.stalled,true);
  }
});
test('预研连续截断或轮数不够时不进入实施、不误报作品验收',async()=>{
  for (const maxRounds of [4,8]) {
    const ctx=context([{finishReason:'length',reasoning:'仅有思考'}]);
    ctx.maxRounds=maxRounds;
    const result=await runTurn(ctx,lighthouse);
    assert.equal(ctx.api.requests.length,maxRounds===4?1:2);
    assert.equal(result.stalled,true);
    assert.match(result.finalText,/预研.*截断/);
    assert.doesNotMatch(result.finalText,/独立验收/);
  }
});

test('预研可描述空间、光照、运动、状态关系，仍拒绝空泛目标、虚构参考和空对象',()=>{
  const plan=creation.creationPlan(ctxFor(),lighthouse);
  const effects=['波峰波谷运动、白沫沿波峰分布','雨丝倾斜方向、密度随夜晚增加','海面上随波面闪烁的夕阳亮带，随时间减弱','波峰处白色泡沫带、随波运动','重播后动画从黄昏重新开始，循环两次无闪烁'];
  const objects=effects.map((visible,i)=>({...object,name:['海面','雨','倒影','泡沫','重播'][i],visible}));
  const inspect=patch=>creation.inspectResearch(reply({...decision,objects,...patch}),plan);
  assert.equal(inspect({}).decision?.objects.length,5);
  assert.match(inspect({objects:[object,{...objects[1],visible:'画面很精致而且好看'}]}).issue,/objects\[1\]\.visible/);
  assert.match(inspect({objects:[null]}).issue,/objects\[0\]/);
  assert.match(inspect({references:[{source:'fake'}]}).issue,/references\[0\]/);
  assert.match(inspect({routes:decision.routes.map(r=>({...r,geometry:'网格'}))}).issue,/geometry/);
});

test('截断恢复后仍可按字段修复一次，草稿不进入实施上下文',async()=>{
  const bad=reply({...decision,objects:[{...object,visible:'未说明的草稿'}]});
  const ctx=context([{finishReason:'length'},bad,reply(decision),{text:'好了'}]);
  ctx.model={modelName:'deepseek-v4.1-flash'};
  ctx.effort='max';
  await runTurn(ctx,lighthouse);
  assert.deepEqual(ctx.api.requests.slice(0,4).map(r=>r.reasoning),['instant','instant','instant','max']);
  const repair=ctx.api.requests[2];
  assert.equal(repair.tools.length,0);
  assert.match(repair.messages[0].content,/objects\[0\]\.visible/);
  assert.match(repair.messages.at(-1).content,/未说明的草稿/);
  assert.doesNotMatch(JSON.stringify(ctx.api.requests[3].messages),/未说明的草稿/);
  const invalid=context([bad]);
  const result=await runTurn(invalid,lighthouse);
  assert.equal(invalid.api.requests.length,2);
  assert.match(result.finalText,/objects\[0\]\.visible/);
});

test('预研不依赖特定视觉词汇，短句、不同语言与程序化几何可通过，纯评价仍退修',()=>{
  const plan=creation.creationPlan(ctxFor(),lighthouse);
  const inspect=visible=>creation.inspectResearch(reply({...decision,objects:[{...object,visible}]}),plan);
  for(const s of ['浪尖泛白','细雨自左上划向右下','八秒扫过一圈','The dial ticks once per second','按 R 归零']) assert.ok(inspect(s).decision,s);
  for(const s of ['雪松很精致','画面很精致而且好看','未说明的草稿','效果非常逼真','TODO','looks very nice','......']) assert.ok(inspect(s).issue,s);
  const routes=decision.routes.map((r,i)=>({...r,geometry:i?'SDF ray marching':'贝塞尔剖面旋转成型'}));
  assert.ok(creation.parseResearch(reply({...decision,routes}),plan));
});

test('预研归一化无歧义的模型写法，拒绝多份方案、混合类型列表、无效下标和缺字段',()=>{
  const plan=creation.creationPlan(ctxFor(),lighthouse);
  const routes=decision.routes.map(r=>({...r,sources:['本地','程序生成'],cost:'中'}));
  const objects=[{...object,parts:['塔身','灯室'],role:' Primary ',distance:'近景',action:'无'}];
  const data={...decision,choice:'0',routes,objects};
  const wrapped='方案如下\n```json\n'+JSON.stringify(data)+'\n```\n';
  const parse=text=>creation.parseResearch({text,finishReason:'stop'},plan);
  const normalized=parse(wrapped);
  assert.equal(normalized?.choice,0);
  assert.equal(normalized.objects[0].parts,'塔身、灯室');
  assert.equal(normalized.objects[0].action,'静态');
  assert.equal(normalized.routes[0].sources,'本地、程序生成');
  assert.equal(parse(wrapped+wrapped),null);
  for(const patch of [{choice:'00'},{choice:'9'},{objects:[{...objects[0],parts:['塔身',{}]}]},{objects:[{...objects[0],failure:null}]}])
    assert.equal(parse(JSON.stringify({...data,...patch})),null);
});

test('预研先补字段再截断仍能恢复，两类补试均有上限',async()=>{
  const ctx=context([{text:'{}'},{finishReason:'length'},reply(decision),{text:'好'}]);
  await runTurn(ctx,lighthouse);
  assert.ok(ctx.api.requests[3]?.tools.length);
  const bad=context([{text:'{}'},{finishReason:'length'},{text:'{}'}]);
  assert.equal((await runTurn(bad,lighthouse)).stalled,true);
  assert.equal(bad.api.requests.length,3);
});

test('预研保留名称后的短动作，补正一次列出多个对象的缺项',()=>{
  const plan=creation.creationPlan(ctxFor(),lighthouse);
  const wave={...object,name:'浪尖',visible:'浪尖泛白'};
  const inspect=objects=>creation.inspectResearch(reply({...decision,objects}),plan);
  assert.ok(inspect([wave]).decision);
  const invalid=inspect([{...wave,far:null},{...object,mid:null}]);
  assert.match(invalid.issue,/objects\[0\]\.far.*objects\[1\]\.mid/);
});

test('保留点名远景和自然运动的景别，可操作主体仍优先取证',()=>{
  const plan=creation.creationPlan(ctxFor(),'制作三维灯塔动画，远景云层缓慢飘动，点击铜钟');
  const objects=[{...object,name:'灯塔',distance:'mid'},{...object,name:'云层',role:'background',distance:'far',action:'随风飘动'},{...object,name:'铜钟',role:'secondary',distance:'mid',action:'点击敲响'}];
  const result=creation.parseResearch(reply({...decision,objects}),plan);
  assert.deepEqual(result.objects.map(o=>[o.role,o.distance]),[['primary','mid'],['background','far'],['secondary','near']]);
  assert.equal(result.phases.find(p=>p.object==='云层').name,'动画');
});

test('单一交付声明只消解已预览的同分成品，不能选未预览、过期或冲突入口',()=>{
  const ctx=ctxFor(),log=creation.creationPlan(ctx,lighthouse).artifacts;
  for(const f of ['a/index.html','b/index.html']) {write(ctx.root,f,'<canvas>');log.write(f);}
  assert.ok(log.choose('','交付 a/index.html').issue);
  for(const f of ['a/index.html','b/index.html']) log.preview(f,'check_page');
  assert.equal(log.choose('','交付 a/index.html').file,'a/index.html');
  assert.ok(log.choose('','a/index.html 和 b/index.html').issue);
  assert.equal(log.choose('指定 b/index.html','交付 a/index.html').file,'b/index.html');
  write(ctx.root,'a/index.html','修改后');
  assert.ok(log.choose('','交付 a/index.html').issue);
});

test('播放验收区分自然播放、重播、明确禁止和交互取证',async()=>{
  const {playbackIntent}=await import('../src/scene-plan.js');
  assert.equal(typeof playbackIntent,'function');
  for (const [request,expected] of [['自动播放并循环','auto'],['自动播放，提供重播按钮','restart'],['不要重播按钮，动画循环','auto'],['播放任务回放','replay'],['自动导览','tour'],['点击切换季节','none'],['点击按钮播放动画','play']])
    assert.equal(playbackIntent(request),expected,request);
  assert.ok(creation.creationPlan(ctxFor(),'制作三维灯塔，30 秒循环，提供重播按钮').motion);
});

test('真实三视口可核验自动动画和重播，空按钮不能靠背景动画通过',{skip},async()=>{
  const ctx=ctxFor();
  for(const mode of ['auto','restart','noop']){
    const plan=creation.creationPlan(ctx,'制作单文件三维动画，自动播放'+(mode==='auto'?'':'，提供重播按钮'));
    plan.objects=[];plan.budget=creation.budgetFor(plan,64000,20);
    write(ctx.root,'index.html',`<!doctype html><meta charset=utf-8><style>body{margin:0;background:linear-gradient(red,blue);height:100vh}div{position:absolute;top:20%;height:60%;width:20%;background:white;animation:go 7s linear infinite}@keyframes go{to{transform:translateX(75vw)}}</style>
      <div></div>${mode==='auto'?'':'<button onclick="'+(mode==='restart'?'document.getAnimations()[0].currentTime=0':'')+'">↻ 重播</button>'}`);
    await visualAudit(ctx.local,'index.html',plan);
    const views=plan.evidence.filter(e=>e.width);
    assert.equal(views.length,3);
    assert.ok(views.every(e=>!e.issues.length),JSON.stringify(views.map(e=>e.issues)));
    const playback=plan.evidence.filter(e=>e.group==='functional');
    assert.equal(playback.length,3);
    assert.ok(playback.every(e=>e.grade===(mode==='noop'?'unknown':'observed')),JSON.stringify(playback));
  }
});

test('跨循环验收只使用明确的循环周期，不能将灯束转速或单次播放当作循环证据',async()=>{
  const {loopPeriod}=await import('../src/scene-plan.js');
  assert.equal(typeof loopPeriod,'function');
  assert.equal(loopPeriod('用 30 秒从黄昏转为暴风雨夜并循环。灯束每8秒转一圈，请连看两轮'),30000);
  assert.equal(loopPeriod('8秒旋转一次，30 秒循环，连看两遍'),30000);
  assert.equal(loopPeriod('30秒循环，检查首屏'),null);
  assert.equal(loopPeriod('每8秒闪烁，连看两轮'),null);
  assert.equal(loopPeriod('循环30秒，连看两轮'),30000);
  const verdict={passed:true,structure:'轮廓',materials:'材质',iframe:'完整',defects:[],reason:'正常'};
  const assess=extra=>creation.assessReview({text:'30秒循环，连看两轮',evidence:[
    {label:'自动动画',group:'functional',grade:'observed'},{label:'首屏',group:'delivery',grade:'observed'},
    {label:'独立核对',group:'visual',grade:'verified'}]}, {...verdict,...extra},true);
  assert.equal(assess({}).passed,false);
  assert.equal(assess({loop:{passed:true,reason:'正常'}}).passed,false);
});

test('双周期截图覆盖两次回绕，评审必须引用两处衔接',{skip},async()=>{
  const ctx=ctxFor();
  const plan=creation.creationPlan(ctx,'制作单文件三维动画，4秒循环，连看两轮');
  plan.objects=[];plan.budget=creation.budgetFor(plan,64000,20);
  write(ctx.root,'index.html',`<style>body{margin:0;background:linear-gradient(red,blue);height:100vh}div{position:absolute;top:20%;height:60%;width:20%;background:white;animation:go 4s linear infinite}@keyframes go{50%{transform:translateX(75vw)}}</style><div></div>`);
  const result=await visualAudit(ctx.local,'index.html',plan);
  const loop=plan.evidence.find(e=>e.width===1280)?.loop;
  assert.equal(loop?.samples.length,24);
  assert.equal(loop?.seams?.filter(s=>s.frames.length>=4 && s.frames.some(f=>f.ms<s.end) && s.frames.some(f=>f.ms>=s.end)).length,2);
  assert.equal(result.details.filter(d=>d.ids?.length===12).length,2);
  assert.ok(loop.samples.at(-1).ms>=8000);
  plan.detailIds=result.details.flatMap(d=>d.ids||[d.id]);
  assert.ok(loop.samples.every(s=>plan.detailIds.includes(s.id)));
  const verdict={passed:true,structure:'轮廓',materials:'材质',iframe:'完整',defects:[],reason:'正常'};
  const assess=ids=>creation.assessReview({...plan,evidence:[...plan.evidence,{label:'独立核对',group:'visual',grade:'verified'}]}, {...verdict,loop:{passed:true,reason:'两次接缝平滑',views:ids}},true);
  assert.equal(assess([loop.samples[0].id]).passed,false);
  const final=assess(plan.detailIds); assert.ok(final.passed,JSON.stringify({final,loop}));
});

test('实施空回复先恢复，不误入验收，补写后恢复 max，空消息不回放',async()=>{
  for(const finishReason of ['stop','length']){
    const ctx=context([reply(decision),{reasoning:'思考耗尽',finishReason},
      {calls:[{name:'write_file',args:{path:'part.js',content:'// ok'}}]},{text:'待完成'}]);
    ctx.effort='max'; ctx.model={modelName:'deepseek-v4.1-flash'};
    await runTurn(ctx,lighthouse);
    assert.equal(ctx.api.requests[2]?.reasoning,'instant');
    assert.ok(!ctx.api.requests[2].messages.some(m=>m.role==='assistant'&&!m.content&&!m.tool_calls));
    assert.equal(ctx.api.requests[3]?.reasoning,'max');
    assert.equal(fs.readFileSync(ctx.root+'/part.js','utf8'),'// ok');
  }
});

test('单文件独立验收识别 Three.js 控制台着色器编译错误，不把普通日志当失败',{skip},async()=>{
  const ctx=ctxFor();
  const plan=creation.creationPlan(ctx,'制作单文件三维灯塔');
  plan.objects=[];plan.budget=creation.budgetFor(plan,64000,20);
  write(ctx.root,'index.html',sample+`<script>
  console.log('THREE.WebGLProgram: shader error: Fragment shader is not compiled.');
  console.error('普通提示');
  if(innerWidth===1280)console.error('THREE.WebGLProgram: shader error: ',0,'Fragment shader is not compiled.', 'ERROR: 0:174: bad types');
  </script>`);
  await visualAudit(ctx.local,'index.html',plan);
  const views=plan.evidence.filter(e=>e.width);
  assert.equal(views.length,3);
  assert.match(views[0].issues.join(),/着色器.*174/);
  assert.ok(views.slice(1).every(e=>!e.issues.length));
});

test('播放进度条有 id 也不属于加载遮罩，真正的加载条仍阻断',{skip},async()=>{
  const ctx=ctxFor();
  const plan=creation.creationPlan(ctx,'制作单文件三维灯塔');
  plan.objects=[];plan.budget=creation.budgetFor(plan,64000,20);
  write(ctx.root,'index.html',sample+`<div id="progressBar" role="progressbar" aria-label="30 秒循环进度" aria-valuenow="10" style="height:5px"></div>
    <script>if(innerWidth===390)document.querySelector('#progressBar').setAttribute('aria-label','资源加载中')</script>`);
  await visualAudit(ctx.local,'index.html',plan);
  assert.deepEqual(plan.evidence.filter(e=>e.width).map(e=>e.width),[1280,960]);
  assert.match(plan.evidence.find(e=>e.label==='窄屏').issues.join(),/加载遮罩/);
});

test('固定镜头动画不强求相机交互和按钮特写，明确的操作对象仍需响应',async()=>{
  const {cameraTargets}=await import('../src/scene-plan.js');
  assert.equal(typeof cameraTargets,'function');
  const plan=creation.creationPlan(ctxFor(),lighthouse);
  plan.objects=[{...object,name:'海面',action:'波浪抬高'},{...object,name:'重播按钮',action:'点击重播'},{...object,name:'铜钟',action:'点击敲响'}];
  assert.deepEqual(cameraTargets(plan).map(o=>o.name),['铜钟']);
  plan.text+='，提供近景镜头';
  assert.deepEqual(cameraTargets(plan).map(o=>o.name).sort(),['海面','铜钟'].sort());
});

test('预研中多景别、数字距离、缺省景别不阻止实施，保留近景核验与三档策略',async()=>{
  const plan=creation.creationPlan(ctxFor(),'制作三维灯塔，近景特写');
  const objects=['近景到远景',['mid','far'],'100m',15,undefined,'foreground'].map((distance,i)=>({...object,name:'灯塔'+i,distance}));
  const routes=decision.routes.map((r,i)=>({...r,geometry:i?'自适应四叉树细分水体':'参数方程沿轴扫掠成型'}));
  const result=creation.inspectResearch(reply({...decision,objects,routes}),plan);
  assert.ok(result.decision,result.issue);
  assert.deepEqual(result.decision.objects.map(o=>o.distance),['near','mid','unknown','unknown','unknown','near']);
  const {cameraTargets}=await import('../src/scene-plan.js');
  assert.equal(cameraTargets({...plan,objects:result.decision.objects}).length,5);
  assert.ok(creation.inspectResearch(reply({...decision,objects:[{...object,near:null}]}),plan).issue);
  assert.ok(creation.inspectResearch(reply({...decision,routes:routes.map((r,i)=>({...r,geometry:i?'仅通过 CDN 下载资源':'本地打包为单文件'}))}),plan).issue);
});

test('循环中有独立旋转周期时额外取一圈连续帧',async()=>{
  const {rotationPeriod,sceneReview}=await import('../src/scene-plan.js');
  assert.equal(rotationPeriod?.('灯束每八秒转一圈'),8000);
  assert.equal(rotationPeriod('30秒里循环，每 6.5 秒旋转一周'),6500);
  assert.equal(rotationPeriod('八秒后旋转，30秒循环'),null);
  assert.match(sceneReview,/原始要求/);
});

test('独立评审不接收预研推测的位置关系',{skip},async()=>{
  const ctx=ctxFor(),plan=creation.creationPlan(ctx,'制作单文件三维雪松，右侧有山峰');
  plan.objects=[{...object,requirement:'未指定的山顶位置',visible:'长在右侧山峰顶部'}];
  plan.budget=creation.budgetFor(plan,64000,20);
  write(ctx.root,'index.html',sample);
  plan.files.add('index.html');plan.artifacts.write('index.html');
  let input;
  await creation.reviewCreation(ctx,plan,async req=>{
    input=req.messages[1].content[0].text;
    return {finishReason:'stop',text:'{}'};
  });
  assert.ok(input?.includes(plan.text)&&!input.includes('未指定的山顶位置')&&!input.includes('长在右侧山峰顶部'));
});

test('构建没变时也保留本次具体拒绝理由',()=>{
  const plan={text:'三维雪松',entry:{digest:'same'},previous:{digest:'same',shots:[],blockers:1},
    evidence:[{label:'独立核对',group:'visual',grade:'conflict',reason:'只看到圆锥'}]};
  const result=creation.assessReview(plan,{passed:false,reason:'只看到圆锥'},true);
  assert.match(result.reason,/新构建.*只看到圆锥/);
});
