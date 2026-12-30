import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { cropPng, decodePng, analyzePng, pixelDiff, pixelShimmer } from './tools/preview.js';
import {assembly} from './scene-plan.js';
import {inspectAssembly,pageState,canvasPoint} from './scene-assembly.js';
import { frameTimes, sceneReader, visibility, suspicions } from './tools/scene-metrics.js';

// Runs in an isolated world. Only ordinary, visible controls can generate input.
function control({ name, kind }) {
  const aliases = {开始复原:['开始复原','开始修复','开始拼合'],点选:['点选','放置一片'],退回:['退回','撤销放置'],
    群飞:['全部放置','全部归位','一键复原','群飞','自动拼合'],恢复:['恢复','继续复原','继续播放'],散落:['散落','全部散落'],重播:['重播','重演','重新播放'],
    雪景:['雪景','冬季','冬雪','snow'], 樱花:['樱花','春季','春樱','blossom'], 红枫:['红枫','秋枫','枫叶','秋季','maple'],
    敲钟:['敲响铜钟','敲响钟声','敲钟','鸣钟','撞钟','ringbell'], 侧视:['侧视','侧面','侧景','side']};
  const options = aliases[name] || [name,name+'近景',name+'特写',name+'林'];
  for (const el of document.querySelectorAll('button,[role=button]')) {
    if (el.disabled || !el.checkVisibility?.({opacityProperty:true,visibilityProperty:true}) && (Number(getComputedStyle(el).opacity)===0 || getComputedStyle(el).visibility==='hidden') || el.closest('form,a,[role=tablist],[role=tab]')) continue;
    if (/删除|上传|授权|购买|发布|提交|支付|下载|delete|submit|upload/i.test([el.innerText,el.title,el.getAttribute('aria-label')].join(' '))) continue;
    const labels = [el.innerText,kind==='assembly'&&el.firstElementChild?.innerText,el.getAttribute('aria-label'),el.title].filter(Boolean)
      .map(s=>s.replace(/[^\p{L}\p{N}]/gu,'').toLowerCase());
    if (!options.some(v=>labels.includes(v.toLowerCase()))) continue;
    const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
    if (el.contains(document.elementFromPoint(x,y))) return {x,y};
  }
  return null;
}

// Gain scheduling is separate from the context lifecycle. No audio is recorded.
export function installAudioTrace() {
  const trace = [];
  Object.defineProperty(window,'__zqEnvelope',{value:trace});
  for (const method of ['setValueAtTime','linearRampToValueAtTime','exponentialRampToValueAtTime','setTargetAtTime']) {
    const proto = window.AudioParam?.prototype, original = proto?.[method];
    if (!original) continue;
    proto[method]=function(...args) {
      const result=original.apply(this,args);
      if (trace.length<256) trace.push([method,...args.slice(0,3).map(Number)]);
      return result;
    };
  }
}

function birdState() {
  const data=window.__temple?.birdsState?.() ?? window.sceneBirds;
  if (!Array.isArray(data?.list)) return null;
  const list=data.list.slice(0,256).map(b=>[Number(b.dist),Number(b.takeoffAt),String(b.state).slice(0,16),String(b.wave).slice(0,16)]);
  return {list,perched:data.counts?.perched,total:data.total};
}

export async function inspectScene({browser,contextId,read,plan,local,width,height,signal,initial,audio}) {
  const cdp=browser.cdp;
  const actions=[],shots=[],images=[],issues=[],unknown=[];
  const visualIssues=[],visualUnknown=[];
  const names=plan.objects.filter(o=>o.role!=='background').sort((a,b)=>Number(b.role==='primary')-Number(a.role==='primary')).map(o=>o.name);
  const sample=await sceneReader(cdp,contextId);
  const main=async fn=>{
    try {
      const {result}=await cdp.call('Runtime.evaluate',{contextId,expression:'('+fn.toString()+')()',returnByValue:true,timeout:1200},2000);
      return result.value ?? null;
    } catch { return null; }
  };
  const metricsAt=async(fast=false)=>{
    const metrics=await sample(names,fast).catch(()=>null);
    const timing=fast?null:await read(frameTimes).catch(()=>null);
    if (!metrics) return {inventory:null,submitted:null,timing};
    const projection=await read(visibility,metrics.boxes);
    return { ...metrics, boxes:undefined, projection,timing };
  };
  const metrics=await metricsAt();
  const warnings=suspicions(metrics.inventory,plan.objects);
  const framing=m=>{
    for (const p of m.projection || []) {
      if (!p.visible && plan.objects.some(o=>o.role==='primary' && o.name===p.name)) visualIssues.push(p.name+' 投影在画幅外或被遮挡，需截图复核');
    }
  };
  framing(metrics);
  let previous=initial;
  const snap=async()=>{
    signal?.throwIfAborted();
    const {data}=await cdp.call('Page.captureScreenshot',{format:'png'},6000);
    return Buffer.from(data,'base64');
  };
  const save=(name,png,action,extra={})=>{
    const shot=local.saveShot(png);
    if (!shot) { unknown.push(name+' 截图未保存'); return; }
    const id=width+'-'+(shots.length+1);
    const hash=createHash('sha256').update(png).digest('hex');
    shots.push({ id,name,shot,hash,action,...extra });
    images.push({id,png,name,action,...extra});
    return id;
  };
  const perform=async(name,kind)=>{
    const missing=kind==='camera'?visualUnknown:unknown, failures=kind==='camera'?visualIssues:issues;
    const point=kind==='drive'?null:await read(control,{name,kind});
    if (kind==='camera'&&!point&&name!=='侧视') {
      if (shots.some(s=>s.sourceId && s.name==='成器局部') && plan.objects.some(o=>o.role==='primary'&&o.name===name)) return;
      const before=await metricsAt(true);
      const hit=await read(canvasPoint,[]);
      if (hit) {
        const prev=decodePng(await snap());
        const input={type:'wheel',...hit,deltaY:-220};
        await cdp.call('Input.dispatchMouseEvent',{...input,type:'mouseWheel',deltaX:0},2500);
        await delay(500,undefined,{signal});
        const png=await snap(),after=await metricsAt(true);
        const changed=pixelDiff(prev,decodePng(png),10).share>.001;
        const projection=m=>m.projection?.find(p=>p.name===name);
        const target=projection(after);
        const zoom=target && target.heightRatio>projection(before)?.heightRatio*1.05;
        const moved=before.camera&&after.camera&&JSON.stringify(before.camera)!==JSON.stringify(after.camera);
        const observed=changed&&(zoom||moved)&&analyzePng(png).share<.997;
        actions.push({name,kind,input,changed,status:observed?'observed':'unknown',metrics:after});
        if (!observed) {missing.push(name+' 缺少相机变化与清晰特写');return;}
        const sourceId=save(name,png,actions.length);
        const [x,y,r,b]=target?.box||[width*.25,height*.1,width*.75,height*.9];
        const crop=cropPng(png,{x,y,w:r-x,h:b-y});
        if (sourceId&&crop&&crop.source.w>=48&&crop.source.h>=48&&analyzePng(crop.png).share<.997) save(name+'局部',crop.png,actions.length,{sourceId,crop:crop.source});
        else missing.push(name+' 局部空白或无法取证');
        return;
      }
    }
    const input=kind==='drive'?{type:'hold',keys:['w','a','Space'],ms:640}:point ? {type:'click',...point} : null;
    if (!input) { missing.push(name+' 缺少可见操作入口'); return; }
    const reference=decodePng(await snap());
    await delay(130,undefined,{signal});
    previous=decodePng(await snap());
    const noise=pixelDiff(reference,previous,10).share;
    const stages=[];
    if (kind==='drive') await browser.act([{type:'hold',keys:['w'],ms:1050},input],{
      signal, afterHold:async step=>{
        const png=await snap();
        const current=decodePng(png);
        const delta=pixelDiff(previous,current,10).share;
        const label=step.keys.length===1?'加速':'转向与漂移';
        stages.push({keys:step.keys,ms:step.ms,delta});
        if (delta<=noise*1.5+.001) missing.push(label+' 未观察到独立的画面变化');
        if (width===1280) save(label,png,actions.length+1);
        previous=current;
      }
    });
    else await browser.actOnce(input);
    const frames=[],samples=[];
    const start=performance.now();
    let png;
    for (let i=0;i<5;i++) {
      await delay(i===4 ? 340 : 100,undefined,{signal});
      png=await snap();
      const image=decodePng(png);
      const {luma,share}=analyzePng(png);
      if (luma<3 || share>.997) failures.push(name+' 出现黑帧或近单色');
      frames.push(image);
      samples.push({ms:Math.round(performance.now()-start),luma,delta:pixelDiff(previous,image).share});
    }
    const shimmer=pixelShimmer(frames,20).share;
    if (shimmer>.12) warnings.push(name+' 连续明暗跳变');
    const changed=stages.some(s=>s.delta>.001) || samples.some(s=>s.delta>.001);
    const action={name,kind,input,samples,shimmer,changed,noise,stages};
    if (kind!=='drive' && !(kind==='season' && !actions.length) && noise>.001 && changed && !samples.some(s=>s.delta>noise*1.5+.001)) missing.push(name+' 变化与自动动画难以区分');
    actions.push(action);
    if (!changed && !(kind==='season' && actions.length===1)) failures.push(name+' 操作后画面未变');
    if (kind==='season' || kind==='camera') {
      const m=await metricsAt();
      const {inventory,...cost}=m;
      action.metrics={...cost,triangles:inventory?.triangles ?? null};
      if (kind==='season') framing(m);
    }
    previous=frames.at(-1);
    if (changed && analyzePng(png).share<.997 && (width===1280 || kind==='bell' || kind==='season' && name==='红枫')) save(name,png,actions.length);
    return action;
  };
  const claims=new Set((await read(pageState)).claims);
  if (assembly(plan.text)) await inspectAssembly({plan,width,height,read,control,snap,save,metricsAt,browser,actions,issues,unknown,warnings,claims,signal});
  if (/雪景|冬季/.test(plan.text) && /樱花|春樱/.test(plan.text) && /枫/.test(plan.text)) {
    for (const name of ['雪景','樱花','红枫','雪景']) await perform(name,'season');
  }
  if (/敲钟|撞钟|鸣钟|钟声|ring bell/i.test(plan.text)) {
    const flight=/飞鸟|鸟群|惊鸟|起飞|回巢/.test(plan.text);
    const baseline=await main(()=>window.__zqEnvelope?.length);
    const ring=await perform('敲钟','bell');
    if (ring) {
      const trace=await main(()=>window.__zqEnvelope);
      ring.audio={state:audio.state,envelope:Array.isArray(trace)?trace.slice(baseline,baseline+24):null};
      if (/声音|音频|音效|钟声/.test(plan.text) && (audio.state!=='running'||!ring.audio.envelope?.length)) unknown.push('钟声音频上下文或包络未核实');
      if (flight) {
        const timeline=[];
        let state,departures=[],departed=false;
        const start=performance.now();
        do {
          state=await main(birdState);
          if (!state?.list) break;
          timeline.push([Math.round(performance.now()-start),state.perched,state.total]);
          if (state.perched<state.total) departed=true;
          const events=state.list.filter(b=>b[1]>0).sort((a,b)=>a[0]-b[0]);
          if (events.length>departures.length) departures=events;
          if (departed && state.perched===state.total) break;
          await delay(380,undefined,{signal});
        } while (performance.now()-start<12000);
        ring.flight={timeline,departures:departures.slice(0,64),source:'page',returned:departed && state?.perched===state?.total};
        if (!ring.flight.returned || !departures.length) unknown.push('按距离起飞与回巢未核实');
      }
      await perform('敲钟','bell');
    }
  }
  if (/漂移|驾驶|赛车|WASD|drift/i.test(plan.text)) await perform('加速转向','drive');
  if (width===1280) {
    const close=plan.objects.filter(o=>o.role!=='background' && o.distance==='near').sort((a,b)=>Number(b.action!=='静态')-Number(a.action!=='静态'));
    for (const o of close.slice(0,plan.budget.closeups)) await perform(o.name,'camera');
    for (const o of close.slice(plan.budget.closeups)) visualUnknown.push(o.name+' 近景预算不足');
    if (/檐|侧视|侧面|连杆/.test(plan.text)) await perform('侧视','camera');
  }
  return {record:{metrics,claims:[...claims].slice(0,10),warnings,actions,shots,visualIssues,visualUnknown,issues:[...new Set(issues)],unknown},images};
}
