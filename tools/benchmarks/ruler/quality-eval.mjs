// 评分与揭盲分开。盲评只接触随机编号、产物和实测值，不给模型任何工具。
import { LocalTools } from '../../../zhiqu-cli/src/tools/local.js';
import { visualAudit } from '../../../zhiqu-cli/src/visual-audit.js';
import { spatial } from '../../../zhiqu-cli/src/scene-plan.js';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PreviewSession, findChrome } from '../../../zhiqu-cli/src/tools/preview.js';

export function summary(rows,scores,measured) {
  const seen=new Set(), groups=new Map(), out={};
  for(const r of rows){
    if(seen.has(r.id)||(!Number.isFinite(scores[r.id])&&scores[r.id]!=='abstain')) throw Error('盲样重复或缺失评分');
    seen.add(r.id);
    const key=r.task+'-'+r.pair;
    if(!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(r);
  }
  for(const group of groups.values()){
    const [a,b]=group.sort((x,y)=>x.arm.localeCompare(y.arm));
    if(group.length!==2||a.arm!=='A'||b.arm!==(a.pair?'B':'A')) throw Error('实验配对不完整');
    const task=out[a.task]??={aa:[],ab:[]};
    if(group.some(r=>scores[r.id]==='abstain') || measured && group.some(r=>measured[r.id]?.invalid||measured[r.id]?.rendered===false)){
      task.unscoredPairs=(task.unscoredPairs||0)+1;
      continue;
    }
    const delta=scores[b.id]-scores[a.id];
    if(a.pair) task.ab.push(delta);
    else task.aa.push(Math.abs(delta));
  }
  return out;
}

export function assessDrive([start,turn,end]){
  const valid=s=>Number.isFinite(s?.speed)&&Number.isFinite(s?.slip);
  const rest=valid(start)&&start.speed===0&&start.slip===0;
  const slide=valid(turn)&&turn.speed>0&&Math.abs(turn.slip)>1;
  return [rest,slide,slide&&valid(end)&&Math.abs(end.slip)<Math.abs(turn.slip)];
}

export function probeEngineering(){
  return `(() => {
    const r=(room,start,end)=>({room,start,end});
    function same(value,expected){
      return Array.isArray(value)&&value.length===expected.length&&expected.every(({room,start,end},i)=>{
        const a=value[i]; return a.room===room&&a.start===start&&a.end===end&&Object.keys(a).length===3;
      });
    }
    const sample=[r('z',7,9),r('a',2,3),r('z',0,2),r('z',1,3),r('z',3,6)];
    const original=JSON.stringify(sample);
    const checks=[
      ()=>same(mergeSlots(null),[])&&same(mergeSlots('x'),[])&&same(mergeSlots([]),[]),
      ()=>same(mergeSlots([null,{},r('',0,1),r('x',Infinity,2),r('a',2,2),r('z',0,NaN),r(7,1,2),r('x','1',2),r('a',4,1),r('ok',0,1)]),[r('ok',0,1)]),
      ()=>same(mergeSlots([r('a',3,4),r('a',1,3),r('a',2,8)]),[r('a',1,8)]),
      ()=>same(mergeSlots(sample),[r('z',0,6),r('z',7,9),r('a',2,3)]),
      ()=>JSON.stringify(sample)===original&&mergeSlots(sample).every(v=>!sample.includes(v)),
      ()=>same(mergeSlots([r('10',0,1),r('2',0,1),r('__proto__',0,1)]),[r('10',0,1),r('2',0,1),r('__proto__',0,1)]),
      ()=>same(mergeSlots([{...r('a',-1.5,0),extra:42}]),[r('a',-1.5,0)])
    ];
    return checks.map(f=>{try{return Boolean(f());}catch{return false;}});
  })()`;
}

export function scenePage(src){
  if(!src.trim()) return '';
  return `<style>body{margin:0}</style><canvas width=960 height=540></canvas><script>
  ${src}
  </script><script>
  const c=document.querySelector('canvas').getContext('2d');
  function frame(t,a){c.save();draw(c,t,a);c.restore();return true}
  </script>`;
}

async function evaluate(root,task,id,variant) {
  if(!/^[a-f0-9]{12}$/.test(id)||!['game','engineering'].includes(task)) throw Error('非法样本');
  const raw=fs.readFileSync(path.join(root,'blind',id+'.txt'),'utf8');
  const src=(raw.match(/^```[^\n]*\n([\s\S]*?)\n```\s*$/)?.[1]??raw).trim();
  const scene=task==='game'&&variant==='scene';
  const html=task==='game'?(scene?scenePage(src):src):'<script>'+src+'</script>';
  const policy='<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'">';
  const session=new PreviewSession({chrome:findChrome(),root});
  try {
    await session.ensure(960,540);
    const call=(method,params)=>session.cdp.call(method,params,8000);
    // 新配置目录、无本地站点、无文件访问。禁止下载和外部请求。
    await call('Network.enable',{});
    await call('Network.setBlockedURLs',{urls:['http:*','https:*','file:*','ws:*','wss:*','ftp:*']});
    await call('Page.setDownloadBehavior',{behavior:'deny'});
    const loaded=session.cdp.once('Page.loadEventFired',8000);
    await call('Page.navigate',{url:'data:text/html;base64,'+Buffer.from('<!doctype html>'+policy+html).toString('base64')});
    await loaded;
    const read=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true,timeout:4000})).result?.value??null;
    if(task==='engineering'){
      const checks=await read(probeEngineering());
      return {checks:Array.isArray(checks)&&checks.length===7?checks.map(c=>c===true):Array(7).fill(false)};
    }
    await read('window.__frameTimes=[];requestAnimationFrame(function tick(t){window.__frameTimes.push(t);requestAnimationFrame(tick)})');
    const state=()=>read('(()=>{const s=window.state();return {speed:Number(s.speed),slip:Number(s.slip)}})()');
    const shot=async phase=>{
      const pic=await call('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(root,'screens',id+'-'+phase+'.png'),Buffer.from(pic.data,'base64'),{mode:0o600});
    };
    await session.sleep(300);
    if(scene) {
      const start=await read('frame(0,0)');
      await shot('start');
      const turn=await read('frame(14,-0.32)');
      await shot('turn');
      return {checks:[],rendered:start===true&&turn===true};
    }
    const initial=await state();
    await shot('start');
    await session.act([{type:'hold',keys:['w'],ms:1650},{type:'hold',keys:['w','a','Space'],ms:430}]);
    const slide=await state();
    await shot('turn');
    await session.sleep(1400);
    const end=await state();
    const fps=await read('(()=>{const a=window.__frameTimes;return a.length>1?Math.round((a.length-1)*1000/(a.at(-1)-a[0])):null})()');
    return {checks:assessDrive([initial,slide,end]),initial,slide,end,fps:Number.isFinite(fps)?fps:null};
  }finally{await session.close();}
}


const cases = JSON.parse(fs.readFileSync(new URL('./scene-cases.json',import.meta.url)));
export function rateScene(task, observations) {
  const item=cases.find(c=>c.task===task);
  if (!item) throw Error('未知场景');
  const required=Object.keys(item.good).filter(k=>k!=='triangles');
  if (required.some(k=>observations[k]===false)) return 'conflict';
  return required.every(k=>observations[k]===true) ? 'passed':'unknown';
}

const fixtures=JSON.parse(fs.readFileSync(new URL('./scene-observations.json',import.meta.url)));
export function observeScene(task, data) {
  const d=data;
  const aligned=(a,b,tolerance)=>Array.isArray(a) && Array.isArray(b) && a.length && a.length===b.length ?
    a.every((v,i)=>Number.isFinite(v) && Number.isFinite(b[i]) && Math.abs(v-b[i])<=tolerance) : undefined;
  const movement=a=>a?.length>1 ? new Set(a).size>1 : undefined;
  switch (task) {
    case 'temple': return {
      branchVisible:d.branchTips && d.branchTips.length>1, snowEdge:d.snowBorder==null?undefined:d.snowBorder>0,
      narrowVisible:d.box && d.box[0]>=0 && d.box[1]<=390,
      reversible:d.states && d.states.join(',')==='snow,spring,maple,snow',
      returnHome:d.perched && movement(d.perched) && d.perched[0]===d.perched.at(-1)};
    case 'rover': return {
      groundMesh:aligned(d.ground,d.wheels,.01),tipVisible:d.tip && d.tip[0]>=0 && d.tip[0]<1280 && d.tip[1]>=0 && d.tip[1]<800,
      linkage:d.links==null?undefined:d.links>0,realReplay:d.role && d.role==='button' && movement(d.positions)};
    case 'map': return {
      dem:aligned(d.heights,d.referenceHeights,3),independentSource:d.source && d.reference && d.source!==d.reference,
      photos:d.photos && d.pins && d.photos.length===d.pins.length && d.photos.every(Boolean),
      pinChanges:movement(d.pins)};
    case 'drift': return {
      live:d.times && d.times.length>=3 && d.times.every((t,i)=>!i || t>d.times[i-1]) && movement(d.pixels),
      turn:movement(d.heading),wheelMotion:movement(d.angles) && aligned(d.angles,d.heading,5)};
    case 'vase': {
      const series=(values,n)=>Array.isArray(values)&&values.length>=n&&values.every(Number.isFinite);
      const ready=Number.isInteger(d.initial)&&Number.isInteger(d.total)&&d.initial>=0&&d.total>d.initial;
      const [start,selected,returned,mid,complete,reset]=d.counts||[];
      return {
        placement:ready&&series(d.counts,6)?start===d.initial&&selected===start+1&&returned===start&&(complete-start===1?mid===start||mid===complete:mid>start&&mid<complete)&&complete===d.total&&(reset===0||reset===start):undefined,
        motion:series(d.motion,3)?movement(d.motion):undefined,
        scatter:series(d.scatter,3)?d.scatter[1]>d.scatter[0]&&d.scatter[2]>d.scatter[0]:undefined,
        framing:series(d.views,3)?d.views.every(v=>v>=.5&&v<=.7):undefined,
        replay:ready&&Number.isInteger(reset)&&series(d.replay,3)?d.replay[0]===reset&&d.replay.at(-1)===d.total&&(d.total-reset===1||d.replay.some(v=>v>reset&&v<d.total)):undefined,
        surface:d.surface,pattern:d.pattern,material:d.material,paused:d.paused
      };
    }
    case 'minimal': return {
      visible:d.contrast==null?undefined:d.contrast>.01,simplified:d.layers==null?undefined:d.layers<=3};
    default: throw Error('未知场景');
  }
}

export function replayScenes() {
  return cases.map(({task,prompt})=>{
    const {good,bad}=fixtures[task];
    if (spatial(prompt)!==(task!=='minimal')) throw Error('路由异常 '+task);
    return {task,good:rateScene(task,observeScene(task,good)),bad:rateScene(task,observeScene(task,bad)),missing:rateScene(task,{})};
  });
}

// Only explicitly selected blind HTML files are rendered. History is data only.
export async function measureScene(root,task,id) {
  const item=cases.find(c=>c.task===task);
  if (!item || !/^[a-f0-9]{12}$/.test(id)) throw Error('非法场景样本');
  const local=new LocalTools({root});
  const file='blind/'+id+'.html';
  const source=local.guard.resolveReadable(file);
  if (!source.path || fs.statSync(source.path).size>64*1024**2) throw Error('没有可读样本');
  const digest=createHash('sha256').update(fs.readFileSync(source.path)).digest('hex');
  const plan={scene:true,probes:true,single:true,text:item.prompt,photo:task==='map',motion:task==='rover'||task==='map',
    budget:{frames:['map','rover'].includes(task)?7:1,closeups:3},evidence:[],
    objects:item.objects.map(name=>({name,role:'primary',distance:'near',action:'静态'}))};
  const start=Date.now();
  await visualAudit(local,file,plan);
  const views=plan.evidence.filter(e=>e.width).map(e=>({width:e.width,height:e.height,mode:e.mode,shot:e.shot,
    shots:e.scene?.shots,warnings:e.scene?.warnings,actions:e.scene?.actions.map(a=>({
      name:a.name,changed:a.changed,status:a.status,relativeMotion:a.relativeMotion,shimmer:a.shimmer,
      frames:a.samples?.map(({id,ms,progress,projection,delta,pieces})=>({id,ms,progress,projection,delta,
        positions:pieces?.slice(0,8).map(p=>[p.id,...p.xyz])}))
    })),
    frameTime:e.scene?.metrics?.timing,submitted:e.scene?.metrics?.submitted}));
  if(createHash('sha256').update(fs.readFileSync(source.path)).digest('hex')!==digest) throw Error('测量期间样本变更');
  return {task,id,digest,browser:'Chromium',views,elapsed_ms:Date.now()-start,
    missing:plan.evidence.filter(e=>e.grade==='unknown').map(e=>e.label),
    failures:plan.evidence.filter(e=>e.grade==='conflict').map(e=>e.label),
    ratings:Object.fromEntries(Object.keys(item.good).filter(k=>k!=='triangles').map(k=>[k,null]))};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [mode,root]=process.argv.slice(2);
  if(mode==='--replay-scenes') {
    console.log(JSON.stringify(replayScenes(),null,2));
  } else if(mode==='--measure-scene') {
    console.log(JSON.stringify(await measureScene(root,process.argv[4],process.argv[5]),null,2));
  } else {
  const ledger=fs.readFileSync(path.join(root,'ledger.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  const rows=ledger.filter(r=>r.status==='started');
  if(rows.length!==ledger[0].trials||ledger.filter(r=>r.status==='done').length!==rows.length) throw Error('有样本未完成');
  const result=path.join(root,'measurements.json');
  const ratings=path.join(root,'ratings.json');
  if(mode==='--measure'){
    const blind=rows.map(({id,task})=>({id,task})).sort((a,b)=>a.id.localeCompare(b.id));
    fs.mkdirSync(path.join(root,'screens'),{recursive:true,mode:0o700});
    const measured={}, template={};
    for(const {task,id} of blind){
      const done=ledger.find(r=>r.id===id&&r.status==='done');
      const invalid=!done.chars||done.finish==='length';
      measured[id]={task,invalid,...(invalid?{checks:[]}:await evaluate(root,task,id,ledger[0].variant))};
      if(task==='game'&&!invalid) template[id]={subject:null,material:null,camera:null};
    }
    fs.writeFileSync(result,JSON.stringify(measured,null,2),{flag:'wx',mode:0o600});
    fs.writeFileSync(ratings,JSON.stringify(template,null,2),{flag:'wx',mode:0o600});
  }else if(mode==='--reveal'){
    const measured=JSON.parse(fs.readFileSync(result));
    const visual=JSON.parse(fs.readFileSync(ratings));
    const scores={};
    for(const {id,task} of rows) {
      if(measured[id].invalid){scores[id]=0;continue;}
      const rating=task==='game'?['subject','material','camera'].map(k=>visual[id]?.[k]):[];
      if(!rating.every(v=>[0,1,2].includes(v))) throw Error('请先按 0–2 盲评主体、材质和镜头');
      const m=measured[id];
      scores[id]=m.checks.filter(Boolean).length+rating.reduce((a,b)=>a+b,0)+(task==='game'&&ledger[0].variant!=='scene'&&m.fps>=30?1:0);
    }
    console.log(JSON.stringify({summary:summary(rows,scores,measured),scores},null,2));
  }else throw Error('使用 --measure 或 --reveal 并指定结果目录');
}
}
