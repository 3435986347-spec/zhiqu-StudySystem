import {setTimeout as delay} from 'node:timers/promises';
import {analyzePng,cropPng,decodePng,pixelDiff} from './tools/preview.js';

// Only the isolated world can nominate a hit point. Reject overlays, forms and
// links even when a scene object projects onto them. No page-provided selector.
export function canvasPoint(points) {
  const canvas=document.querySelector('canvas');
  if (!canvas || canvas.closest('form,a,button,[role=button]') || !canvas.checkVisibility({opacityProperty:true,visibilityProperty:true})) return null;
  const r=canvas.getBoundingClientRect();
  for (const [x,y] of [...points,[r.x+r.width*.5,r.y+r.height*.5],[r.x+r.width*.35,r.y+r.height*.45]]) {
    if (Number.isFinite(x)&&Number.isFinite(y)&&document.elementFromPoint(x,y)===canvas) return {x,y};
  }
  return null;
}

function labelPoints(returning) {
  const labels=[...document.querySelectorAll('[data-id]')].slice(0,128).filter(el=>
    /^\d{1,3}$/.test(el.innerText?.trim())&&el.checkVisibility({opacityProperty:true,visibilityProperty:true})&&getComputedStyle(el).opacity>.5);
  if (!labels.length) return [];
  const points=[];
  if (returning) {
    for (const y of [.45,.52,.38,.57]) for (const x of [.5,.42,.46,.54,.38]) points.push([x*innerWidth,y*innerHeight]);
  } else {
    for (const el of labels.slice(0,6)) {
      const r=el.getBoundingClientRect();
      for (const d of [-1,1,-.5,.5]) points.push([r.x+r.width/2+d*r.width*.6,r.y+r.height/2+d*r.height*.75]);
    }
  }
  return points;
}

export function pageState() {
  const text=document.body.innerText.slice(0,16000);
  const match=text.match(/\b(\d{1,3})\s*\/\s*(\d{1,3})\b/);
  const progress=match&&Number(match[2])>0&&+match[1]<=+match[2]?[+match[1],+match[2]]:null;
  return {progress,claims:text.split('\n').filter(s=>/实测|示意|推定|measured dimensions/i.test(s)).slice(0,6).map(s=>s.slice(0,240))};
}

// Compare stable identities, never array order. Ignore sub-pixel decoration
// jitter relative to the collection's span. Null means no comparable set.
export function movedPieces(before,after) {
  if (!before?.length || before.length!==after?.length) return null;
  const previous=new Map(before.map(p=>[p.id,p.xyz]));
  if (previous.size!==before.length || new Set(after.map(p=>p.id)).size!==after.length) return null;
  const distance=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]));
  const span=Math.max(...before.map(p=>distance(p.xyz,before[0].xyz)));
  const moved=[];
  for (const {id,xyz} of after) {
    const origin=previous.get(id);
    if (!origin || !id) return null;
    if (distance(origin,xyz)>Math.max(1e-5,span*.002)) moved.push(id);
  }
  return moved;
}

export function pauseStable(samples) {
  const [a,b]=samples.slice(-2);
  if (!a?.paused || !b?.paused || b.ms<=820 || !a.progress ||
      a.progress[0]!==b.progress?.[0] || a.progress[1]!==b.progress?.[1]) return false;
  if (!a.pieces?.length && !b.pieces?.length) return true;
  return movedPieces(a.pieces,b.pieces)?.length===0;
}

// Pairwise distances are invariant under camera movement and rigid rotation.
export function movement(samples) {
  const first=samples[0]?.pieces;
  if (!first || first.length<2) return null;
  const distance=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]));
  let previous=new Map(first.map(p=>[p.id,p.xyz]));
  let comparable=0,changes=0;
  for (const {pieces} of samples.slice(1)) {
    if (!pieces?.length) continue;
    const common=pieces.filter(p=>previous.has(p.id));
    if (common.length<2) continue;
    comparable++;
    const q=common[0];
    if (common.some(p=>{
      const d=distance(previous.get(p.id),previous.get(q.id));
      return Math.abs(distance(p.xyz,q.xyz)-d)>Math.max(1,d)*.0001;
    })) changes++;
    previous=new Map(pieces.map(p=>[p.id,p.xyz]));
  }
  return comparable<2?null:changes>=2;
}

export async function inspectAssembly({plan,width,height,read,control,snap,save,metricsAt,browser,actions,issues,unknown,warnings,claims,signal}) {
  const sleep=ms=>delay(ms,undefined,{signal});
  const button=name=>read(control,{name,kind:'assembly'});
  const mouse=(type,p)=>browser.cdp.call('Input.dispatchMouseEvent',{type,...p,button:'left',clickCount:1},3000);
  const frame=async start=>{
    const png=await snap();
    const ms=Math.round(performance.now()-start);
    const {progress,claims:labels}=await read(pageState);
    for (const label of labels) claims.add(label);
    const {projection,camera,pieces}=await metricsAt(true);
    const paused=!!await button('恢复');
    const {share,luma}=analyzePng(png);
    return {png,data:{ms,progress,luma,pieces,camera,projection,paused},blank:share>.997||luma<3};
  };
  const point=async (preferred,returning=false)=>{
    const {pieces=[]}=await metricsAt(true);
    const ordered=pieces.filter(p=>p.screen).sort((a,b)=>Number(b.id===preferred)-Number(a.id===preferred));
    const targets=ordered.map(p=>p.screen);
    const labels=await read(labelPoints,returning);
    if (labels.length) {
      for (const pos of [...targets,...labels].slice(0,48)) {
        signal?.throwIfAborted();
        const candidate=await read(canvasPoint,[pos]);
        if (!candidate || candidate.x!==pos[0] || candidate.y!==pos[1]) continue;
        await browser.cdp.call('Input.dispatchMouseEvent',{type:'mouseMoved',...candidate},2000);
        if (await read(returning=>{
          if (getComputedStyle(document.querySelector('canvas')).cursor!=='pointer') return false;
          const hint=document.querySelector('[role=tooltip],#hover-tip');
          return !returning||!hint||/退回|撤销/.test(hint.innerText);
        },returning)) {
          return {hit:candidate,id:ordered.find(p=>p.screen[0]===candidate.x)?.id};
        }
      }
      return {hit:null};
    }
    const hit=await read(canvasPoint,targets);
    return {hit,id:ordered.find(p=>p.screen[0]===hit?.x&&p.screen[1]===hit?.y)?.id};
  };
  const run=async(name,input,dispatch,done,limit=1700)=>{
    const action={name,kind:'assembly',input,samples:[],status:'unknown',changed:false};
    actions.push(action);
    if (!input) { unknown.push(name+' 缺少可见操作入口'); return action; }
    const before=await frame(performance.now());
    before.data.ms=0;
    const base=decodePng(before.png);
    const samples=action.samples;
    samples.push({...before.data,ms:0,delta:0});
    await dispatch();
    const start=performance.now();
    let current,mid,complete=false,last,extended=false;
    for (let i=0;i<28;i++) {
      await sleep(i<2?150:limit>5000?550:220);
      last=current;
      current=await frame(start);
      const data=current.data;
      data.delta=pixelDiff(base,decodePng(current.png),10).share;
      samples.push(data);
      if (current.blank) {issues.push(name+' 出现空白帧');action.status='conflict';break;}
      if (data.delta>.001) action.changed=true;
      if (last&&(!mid||last.data.ms<limit*.25)) mid=last;
      if (samples.length>=3 && await done(data,before.data,samples)) {complete=true;break;}
      if (data.ms>limit) {
        // A slow capture may have consumed the entire hold timeout.
        if (name!=='长按'||extended||!data.paused||last?.data.paused) break;
        extended=true;
      }
    }
    if (complete && (name==='点选'||name==='退回')) {
      const changes=samples.slice(1).map(s=>movedPieces(before.data.pieces,s.pieces));
      if (changes.every(Boolean)) {
        action.movedIds=[...new Set(changes.flat())];
        if (action.movedIds.length!==1 || !changes.at(-1).length) {
          complete=false;
          unknown.push(name+' 计数变化与单片位移不符');
        }
      }
    }
    action.relativeMotion=movement(samples);
    const group=['群飞','散落','重播'].includes(name);
    if (!action.changed && ['点选','退回','长按'].includes(name)) unknown.push(name+' 未确认命中');
    else if (!action.changed) {action.status='conflict'; issues.push(name+' 操作后画面未变');}
    else if (action.status!=='conflict') {
      if (!complete) unknown.push(name+' 未核实预期状态');
      else if (group && (!action.relativeMotion || !mid || current===mid || !samples.slice(1,-1).some(s=>s.delta>.001&&s.delta!==current.data.delta))) unknown.push(name+' 缺少物件相对运动证据，不能排除仅镜头变化');
      else action.status='observed';
    }
    const store=(capture,label)=>{
      const id=save(label,capture.png,actions.length,{ms:capture.data.ms});
      const sample=samples[capture===before?0:samples.indexOf(capture.data)];
      if (sample) sample.id=id;
      return id;
    };
    if (group) {
      store(before,name+'前');
      if (mid&&mid!==current) store(mid,name+'中');
    }
    const id=store(current,name==='群飞'&&complete?'成器':name==='散落'&&complete?'复位':name+'后');
    if (name==='群飞'&&complete) {
      const target=current.data.projection?.find(p=>plan.objects.some(o=>o.role==='primary'&&o.name===p.name));
      if (!target) warnings.push('成器缺主体投影，请根据截图核对占屏、偏移、遮挡与裁切');
      else if (/瓷瓶|花瓶|vase/i.test(plan.text)&&(target.heightRatio<.5||target.heightRatio>.7)) warnings.push('成器占屏建议50%–70%，需按截图复核');
      if (width===1280 && id && action.changed && !current.blank) {
        const [x,y,r,b]=target?.box||[width*.25,height*.1,width*.75,height*.9];
        const crop=cropPng(current.png,{x,y,w:r-x,h:b-y});
        if (crop && crop.source.w>=48 && crop.source.h>=48 && analyzePng(crop.png).share<.997) {
          save('成器局部',crop.png,actions.length,{sourceId:id,crop:crop.source,ms:current.data.ms});
        }
      }
    }
    return action;
  };
  const click=(name,p,done,limit)=>run(name,p,()=>browser.actOnce({type:'click',...p}),done,limit);
  const start=await button('开始复原');
  if (start) await click('开场',start,d=>d.ms>1500,2400);
  const initial=(await read(pageState)).progress;
  const home=(await metricsAt(true)).pieces||[];
  const changes=sign=>(d,b)=>d.progress&&b.progress&&d.progress[1]===b.progress[1]&&d.progress[0]-b.progress[0]===sign;
  if (/点选|点击|退回|单片/.test(plan.text)) {
    const {hit,id}=await point();
    const selected=await click('点选',await button('点选')||hit,changes(1),2400);
    if (/退回|撤销|再点/.test(plan.text)) await click('退回',selected.status==='observed'?(await button('退回')||(await point(selected.movedIds?.[0]??id,true)).hit):null,changes(-1),2400);
  }
  if (/长按|按住/.test(plan.text)) {
    await sleep(1050);
    const {hit}=await point();
    let held;
    try {
      held=await run('长按',hit,()=>mouse('mousePressed',hit),(_data,_before,samples)=>pauseStable(samples),2600);
    } finally {
      if (hit) await mouse('mouseReleased',hit);
    }
    const resume=await button('恢复');
    if (resume) await click('恢复',resume,d=>d.ms>500&&!d.paused);
    else {
      const after=await frame(performance.now());
      const last=held.samples.at(-1);
      const changed=!!last&&last.luma!==after.data.luma;
      actions.push({name:'恢复',kind:'assembly',changed,status:'unknown',samples:last?[last,after.data]:[]});
      unknown.push('松开后恢复进度需复核');
    }
  }
  const assembled=d=>d.progress&&d.progress[0]===d.progress[1];
  if (/群飞|归位|全部|散落|螺旋|拼合|入槽|重播|assemble|scatter/i.test(plan.text)) await click('群飞',await button('群飞'),assembled,19000);
  if (/散落|散开|scatter/i.test(plan.text)) {
    await click('散落',await button('散落'),async(d,_,samples)=>{
      if (!initial || !d.progress || ![0,initial[0]].includes(d.progress[0]) || d.progress[1]!==initial[1]) return false;
      const last=samples.slice(-3);
      if (last.length<3 || last.some(s=>s.progress?.[0]!==d.progress[0])) return false;
      const ready=await button('群飞')||await button('重播')||await button('开始复原');
      if (!ready) return false;
      if (!home.length || !d.pieces?.length) return d.ms>5200 && last.every(s=>Math.abs(s.delta-d.delta)<.02);
      const near=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]))<.06;
      const matches=(a,b)=>a?.length===b.length && a.every(p=>b.some(q=>q.id===p.id&&near(p.xyz,q.xyz)));
      return matches(d.pieces,home) || d.ms>3600 && last.every(s=>matches(s.pieces,d.pieces));
    },10500);
  }
  if (/重播|重演|再次|replay/i.test(plan.text)) {
    const restart=await button('开始复原');
    if (restart) await click('再次开场',restart,d=>d.ms>1500,2400);
    await click('重播',await button('重播')||await button('群飞'),assembled,19000);
  }
}
