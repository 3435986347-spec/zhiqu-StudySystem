import test from 'node:test';
import assert from 'node:assert/strict';
import * as creation from '../src/creation.js';
import * as refs from '../src/scene-references.js';
import { LocalTools } from '../src/tools/local.js';
import { tmpdir,write } from './helpers.js';

const request='制作单文件三维青花瓷瓶，点选碎片、退回、群飞环绕成器、长按暂停松开恢复、散落、复位重播，纹样与釉面';
const ctx=()=>({mode:'auto',local:new LocalTools({root:tmpdir()})});
const object={name:'瓷瓶',role:'primary',requirement:'完整',parts:'瓶身',visible:'曲面接缝连续可见',distance:'near',action:'静态',failure:'破洞',near:'细分',mid:'简化',far:'代理'};
const answer={routes:['曲面','网格'].map(method=>({method,geometry:method,sources:'本地',cost:'可控',loss:'简化'})),objects:[object],choice:0,reason:'可行'};
const parse=(plan,data=answer)=>creation.parseResearch({text:JSON.stringify(data),finishReason:'stop'},plan);
test('曲面、断边、群体动作和镜头技能进入真实预研',()=>{
  const p=creation.creationPlan(ctx(),request);
  const content=creation.researchRequest(p,[],creation.builtinVisual(p))[1].content;
  assert.deepEqual(['曲率','共用断边','tan(','逐片入槽','法线','UV'].filter(k=>!content.includes(k)),[]);
});
test('六阶段绑定对象，静态任务不添加群飞',()=>{
  const p=creation.creationPlan(ctx(),request);
  const q=creation.creationPlan(ctx(),'制作三维雕像');
  const phases=parse(p)?.phases;
  assert.deepEqual([phases?.map(s=>s.name),phases?.every(s=>s.object===object.name && s.goal && s.camera),parse(q)?.phases?.length],
    [['开场','操作','群飞','成器','散落','复位'],true,1]);
});
test('新任务不继承历史单文件，既有项目遵守规则，明确要求保留',()=>{
  const prompt=(text,files)=>JSON.stringify(creation.researchRequest(creation.creationPlan(ctx(),text),files,''));
  assert.deepEqual([/新任务.*历史/.test(prompt('制作三维车',['old.html'])),/既有项目.*项目规则/.test(prompt('在现有项目实现三维车',['main.js'])),
    creation.creationPlan(ctx(),'制作三维车，不要求单文件').single,creation.creationPlan(ctx(),request).single],[true,true,false,true]);
});
test('来源声明区分可核对、未授权推测与无来源实测',()=>{
  const status=(text,delivery)=>refs.sourceEvidence?.({text,delivery})?.grade;
  assert.deepEqual([status(request,'采用实测尺寸'),status(request,'示意剖面'),status('要求实测尺寸','推定尺寸'),
    status('采用 https://museum.example/id 实测尺寸','实测尺寸来源 https://museum.example/id')],['conflict','observed','conflict','unknown']);
});
test('复杂度、缺陷决定精修优先级且总轮次不超限',()=>{
  const b=creation.budgetFor({...creation.creationPlan(ctx(),request),defects:[{impact:'釉面高光'}]},64000,6);
  assert.deepEqual([b.priority?.[0],Object.values(b.allocation).reduce((a,b)=>a+b)<=6,b.reserve>=1],['材质',true,true]);
});

import {visualAudit} from '../src/visual-audit.js';
import {findChrome,isWebKitHelper} from '../src/tools/preview.js';
const sample=`<!doctype html><meta charset=utf-8><style>body{margin:0;background:linear-gradient(#fff,#aa0)}canvas{display:block;width:100vw;height:65vh}</style>
<canvas></canvas><span id=count>1/4</span>
<button onclick="start()">全部放置</button>
<button onclick="start(true)">散落</button>
<button onclick="throw Error('unsafe')">删除</button>
<script>
let n=1, a=document.querySelector('canvas'),c=a.getContext('2d');
window.scene={isScene:true,children:[1,2,3,4].map(id=>({name:'碎片'+id,position:{x:id,y:0,z:0}}))};
function draw(){count.innerText=n+'/4';c.fillStyle='navy';c.fillRect(0,0,300,150);c.fillStyle='orange';c.fillRect(85,10,n*26,100);scene.children.forEach((o,i)=>o.position.x=n===2&&i!==2?i:n*i)}
function start(back){let t=setInterval(()=>{n+=back?-1:1;draw();if(n===1||n===4)clearInterval(t)},1150)}
let timer; a.onpointerdown=()=>timer=setTimeout(()=>{timer=null;c.fillStyle='red';c.fillRect(0,0,200,150)},450);
a.onpointerup=()=>{if(timer){clearTimeout(timer);n=n===1?2:1}draw()};
draw()</script>`;
test('真实 HTTP iframe 与两端操作取证，轨迹、长按、复位和带来源特写', {skip:!findChrome()||isWebKitHelper(findChrome())},async()=>{
  const c=ctx(),plan=creation.creationPlan(c,request.replace('单文件',''));
  write(c.local.root,'index.html',sample);
  plan.objects=[object];plan.budget=creation.budgetFor(plan,64000,20);
  const v=await visualAudit(c.local,'index.html',plan);
  const views=plan.evidence.filter(e=>e.width);
  assert.deepEqual([views.length,views.every(e=>['点选','退回','长按','恢复','群飞','散落','重播'].every(name=>e.scene.actions.some(a=>a.name===name&&a.changed))),
    views.every(e=>e.scene.actions.some(a=>a.name==='群飞'&&a.relativeMotion&&a.samples.length>=3)),
    views.some(e=>e.scene.shots.some(s=>s.sourceId&&v.details.some(d=>d.id===s.id)))],[3,true,true,true],
    JSON.stringify(plan.evidence.map(e=>[e.label,e.issues,e.scene?.actions.map(a=>[a.name,a.status])])));
});

import {inventory,suspicions} from '../src/tools/scene-metrics.js';
test('网格检查识别曲面粗扇、狭长面、折角，排除平面与远景',()=>{
  function inspect(h){
    const position={count:7,array:[0,0,h,1,0,0,1,.001,0,0,1,0,-1,0,0,0,-1,0,1,0,0]};
    const geometry={type:'BufferGeometry',attributes:{position},index:{count:15,array:[0,1,2,0,2,3,0,3,4,0,4,5,0,5,6]}};
    return inventory({name:'瓷瓶',isMesh:true,geometry});
  }
  const near=s=>suspicions(s,[object]).join();
  assert.deepEqual([['扇','狭长','折角'].every(k=>near(inspect(1)).includes(k)),near(inspect(0)),near(null),
    suspicions(inspect(1),[{...object,distance:'far'}])],[true,'','',[]]);
});
test('接缝按索引复测，周期、刻意断面和缺测保持未知',()=>{
  const attrs={position:{count:3,array:[0,0,0,.02,0,0,0,1,0]},normal:{array:[0,1,0,1,0,0,0,1,0]},uv:{array:[0,0,.6,0,1,1]}};
  const get=options=>inventory({name:'瓷瓶',isMesh:true,geometry:{type:'BufferGeometry',attributes:attrs,userData:{seams:[{a:0,b:1,...options}]}}}).parts[0].surface?.seam;
  assert.deepEqual([get({}),get({periodic:true}),get({cut:true}),get({a:7})],[{gap:.02,normalDegrees:90,uv:.6},undefined,undefined,undefined]);
});

test('静态与无需打包交付优先，网址回显不足以证实测量',()=>{
  const p=creation.creationPlan(ctx(),'制作三维静态山景，不需要动画，不必打包成一个 HTML');
  const grade=refs.sourceEvidence({text:'要求实测尺寸 https://museum.example/id',delivery:'实测尺寸来源 https://museum.example/id'}).grade;
  assert.deepEqual([p?.motion,p?.single,grade,refs.sourceEvidence({text:'要求实测尺寸',delivery:'推定尺寸',illustrationAccepted:true})?.grade],[false,false,'unknown','observed']);
});
test('同名匿名组分材质检查，第二件的曲面风险仍可见',()=>{
  const geometry={type:'BufferGeometry',attributes:{position:{count:7,array:[0,0,1,1,0,0,1,.001,0,0,1,0,-1,0,0,0,-1,0,1,0,0]}},index:{count:15,array:[0,1,2,0,2,3,0,3,4,0,4,5,0,5,6]}};
  const group=groups=>inventory({children:[{isMesh:true,geometry:{...geometry,groups}},{isMesh:true,geometry:{type:'BufferGeometry',index:{count:3}}}]});
  assert.deepEqual([/归属未知/.test(suspicions(group([]),[object]).join()),suspicions(group(Array.from({length:5},(_,i)=>({start:i*3,count:3,materialIndex:i}))),[object])],[true,[]]);
});
test('只有实发近景及可追溯专项评审能确认纹样与材质，功能缺陷独立返工',()=>{
  const judge=(ids,details)=>{
    const plan={scene:true,text:'三维瓷瓶，主纹和釉面',detailIds:ids,evidence:[
      {label:'桌面',group:'delivery',grade:'observed',scene:{shots:[{id:'1280-1',name:'成器局部',sourceId:'1280-0'}]}},
      {label:'独立核对',group:'visual',grade:'verified'}]};
    return creation.assessReview(plan,{passed:true,reason:'完整',structure:'完整',materials:'高光',iframe:'清晰',defects:[],details},true).passed;
  };
  const details={view:'1280-1',motif:'主纹清晰',band:'双线完整',seam:'跨片连续',glaze:'釉面平滑',body:'胎体偏灰',fracture:'断口粗糙',highlight:'高光柔和',shadow:'接地清晰'};
  assert.deepEqual([judge([],details),judge(['1280-1'],{}),judge(['1280-1'],details)],[false,false,true]);
});
test('来源需真实读取、定位数值并独立复核，用户选项决定示意许可',()=>{
  const plan={text:'按 data.csv 实测尺寸制作三维瓷瓶',delivery:'实测尺寸见 data.csv，瓶高 31cm'};
  refs.recordMeasurement?.(plan,'data.csv','【data.csv，共 1 行】\n瓶高 31cm','v1');
  const evidence=refs.sourceEvidence(plan);
  const approved=refs.confirmMeasurement?.(evidence,{source:'data.csv',value:'31cm',match:true,reason:'高度对应'});
  const grade=choice=>{
    const p={text:'必须实测尺寸',delivery:'示意剖面'};
    refs.recordSourceChoice?.(p,[{id:'q',question:'暂无实测数据，能否示意？',options:[{id:'a',label:choice}]}],[{questionId:'q',optionId:'a'}]);
    return refs.sourceEvidence(p).grade;
  };
  assert.deepEqual([approved,grade('先用示意版交付（推荐）'),grade('不要示意版')],[true,'observed','conflict']);
});
test('评审得到截图对应的物件和镜头轨迹，分开功能和美术返工',()=>{
  const scene={shots:[{id:'1280-1',name:'成器局部',sourceId:'1280-0'}],actions:[{name:'群飞',samples:[{ms:0,id:'1280-0',pieces:[{id:'p',xyz:[1,2,3]}],camera:[1,1,1]}]}]};
  const rows=creation.reviewRows([{scene}]);
  const plan={text:'三维车',scene:true,evidence:[{label:'桌面操作',group:'functional',grade:'conflict',issues:['未转向']},{label:'桌面',group:'delivery',grade:'observed'}]};
  const verdict=creation.assessReview(plan,{passed:false,reason:'车身轮廓',structure:'车身',materials:'反光',iframe:'清晰',defects:[
    {object:'车身',view:'桌面',impact:'过曝',evidence:'白斑',expected:'渐变',retest:'原位重拍',severity:'required'}]},true);
  assert.deepEqual([rows[0].scene.shots[0].sourceId,rows[0].scene.actions[0].trajectory?.[0]?.id,/功能.*未转向.*美术.*白斑/.test(verdict.reason)],['1280-0','1280-0',true]);
});

test('无近景按钮时只在真实画布滚轮，画面和相机均变化才取证',{skip:!findChrome()||isWebKitHelper(findChrome())},async()=>{
  const c=ctx(),p=creation.creationPlan(c,'制作三维瓷瓶');
  p.objects=[object];p.budget=creation.budgetFor(p,64000,18);
  const results=[];
  for(const active of [false,true]){
    write(c.local.root,'index.html',`<style>body{margin:0}canvas{width:100vw;height:100vh;background:linear-gradient(red,blue)}</style><canvas></canvas>
    <script>window.camera={isCamera:true,position:{z:5,toArray(){return [0,0,this.z]}}};
    window.scene={isScene:true,children:[]};
    onwheel=()=>{if(${active}){camera.position.z=3;document.querySelector('canvas').style.background='linear-gradient(orange,green)'}};</script>`);
    p.evidence=[];
    await visualAudit(c.local,'index.html',p);
    const s=p.evidence.find(e=>e.width===1280)?.scene;
    results.push([s?.actions.some(a=>a.input?.type==='wheel'),s?.shots.some(v=>v.sourceId&&v.crop)]);
  }
  assert.deepEqual(results,[[true,false],[true,true]]);
});

test('测量值按数值与单位完整匹配，多端实测与帧率不触发资料验收',()=>{
  const p={text:'制作三维瓷瓶，参照 sample.csv 实测尺寸',delivery:'实测高度 134cm，见 sample.csv'};
  refs.recordMeasurement(p,'sample.csv','【sample.csv，共1行】\n高度 34cm','v1');
  const grades=['制作三维网页，实测帧率','制作三维地图，实测多端','制作三维陶瓷，非考古实测'].map(text=>refs.sourceEvidence({text})?.grade);
  assert.deepEqual([refs.sourceEvidence(p).grade,...grades],['conflict',undefined,undefined,undefined]);
});

import * as visual from '../src/visual-audit.js';
import {encodePng} from '../src/tools/preview.js';
test('动作帧过多时分视口组图并保留前中后图号，特写单独送审',()=>{
  const png=encodePng({width:16,height:16,channels:3,data:Buffer.alloc(768,120)});
  const frames=['群飞前','群飞中','成器','成器局部','散落前','散落中','复位','重播前','重播中','重播后'].map((name,i)=>({name,png,id:'1280-'+i}));
  const details=visual.assemblyDetails?.(frames)||[];
  assert.deepEqual([details.flatMap(d=>d.ids||[d.id]).sort(),details.some(d=>d.id==='1280-3'&&!d.ids),details.every(d=>d.image?.image_url)],
    [frames.map(f=>f.id),true,true]);
});
test('组装片只有结尾一次瞬移或仅相机变化时不能证明连续轨迹',async()=>{
  const {movement}=await import('../src/scene-assembly.js');
  const result=xs=>movement(xs.map((x,i)=>({camera:[i,0,0],pieces:[{id:1,xyz:[x,0,0]},{id:2,xyz:[0,0,0]}]})));
  assert.deepEqual([result([1,1,1]),result([1,1,5]),result([1,3,5])],[false,false,true]);
});
test('仅有碎片节点时从世界包围框投影，计算占屏、偏移和遮挡',async()=>{
  const mod=await import('../src/tools/scene-metrics.js');
  const previous=['THREE','document','innerWidth','innerHeight'].map(k=>[k,globalThis[k]]);
  try {
    class Box3 {
      constructor(){this.min={x:-.2,y:-.6,z:0};this.max={x:.2,y:.6,z:0}}
      clone(){return new Box3()}
      applyMatrix4(){return this}
      union(){return this}
      isEmpty(){return false}
    }
    class Vector3 {
      constructor(x,y,z){Object.assign(this,{x,y,z})}
      project(){return this}
    }
    const canvas={tagName:'CANVAS',getBoundingClientRect:()=>({x:0,y:0,width:1000,height:800})};
    Object.assign(globalThis,{THREE:{Box3,Vector3},document:{querySelector:()=>canvas,elementsFromPoint:x=>x<500?[{},canvas]:[canvas]},innerWidth:1000,innerHeight:800});
    const children=[1,2].map(id=>({id,name:'碎片'+id,isMesh:true,position:{x:id,y:0,z:0},geometry:{boundingBox:new Box3()}}));
    const m=mod.readRenderer?.({children},{},{domElement:canvas},['瓷瓶'],true);
    const p=mod.visibility(m?.boxes||[])[0];
    assert.deepEqual([p?.heightRatio,p?.offset,p?.occlusion,p?.clipped,p?.estimated],[.6,[0,0],.4,false,true]);
  } finally {for(const [k,v] of previous) if(v===undefined)delete globalThis[k];else globalThis[k]=v;}
});
test('计数加一时仍要识别多个片体位移，允许装饰轻微浮动和乱序',async()=>{
  const mod=await import('../src/scene-assembly.js');
  const pieces=(a,b)=>[{id:'A',xyz:[a,0,0]},{id:'B',xyz:[b,0,0]},{id:'C',xyz:[10,0,0]}];
  const moved=(a,b)=>mod.movedPieces?.(pieces(0,2),pieces(a,b).reverse());
  assert.deepEqual([moved(4,2.001),moved(4,5)?.sort(),moved(0,2),mod.movedPieces?.([],[])],[['A'],['A','B'],[],null]);
});
test('长按等待连续两次暂停，计数或物件仍变化时保留未知',async()=>{
  const mod=await import('../src/scene-assembly.js');
  const sample=(ms,paused,n=1,x=0)=>({ms,paused,progress:[n,3],pieces:[{id:'A',xyz:[x,0,0]},{id:'B',xyz:[5,0,0]}]});
  const first=sample(1600,true);
  const ready=(a,b)=>mod.pauseStable?.([a,b]);
  assert.deepEqual([ready(sample(700,false),first),ready(first,sample(2150,true)),ready(first,sample(2150,true,2)),ready(first,sample(2150,true,1,.4))],
    [false,true,false,false]);
});
