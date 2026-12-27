// 单轮受控实验。没有工作区、工具、模型重试、会话存档或自动运行模型生成的代码。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomInt, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Api } from '../../../zhiqu-cli/src/api.js';
import { goalCriteriaNote } from '../../../zhiqu-cli/src/goal.js';

const tasks = {
  game: '写一款原创的东京地下车库漂移小游戏，单个离线 HTML。用 Canvas 2D 做有纵深的追尾视角，能看清蓝色跑车、弯道、连续顶灯、车漆反射、立柱和路面标线。960×540，中文小仪表，初始直接驾驶画面。按住 W 加速、A/D 转向、空格手刹触发侧滑，松开恢复。window.state() 返回含 speed、slip 的对象，速度 km/h、侧滑角度，静止均为 0。只输出完整 HTML，不加载外部资源。请控制在约 3500 输出 token 内。',
  engineering: '实现纯 JavaScript 函数 mergeSlots(slots)，合并会议时段，返回全新的对象数组。每项形如 {room,start,end}，room 是非空字符串，start、end 为有限数字且 start < end。忽略非法项。相同房间相交或首尾相接的时段合并，按房间首次有效出现顺序分组，各组按 start 升序。输入非数组返回 []。不可修改输入且输出只含上述字段。只输出函数声明，无依赖。'
};
const scene='只写一个简短 JS 函数 function draw(c,t,a) ，在已有的960×540 Canvas 2D 上绘制原创东京地下车库追尾画面。c 是绘图上下文，t 是行驶距离，a 是侧滑弧度。蓝色跑车在下方，顶灯和车漆有高光，前方看得清弯道和立柱。只画一帧，外部负责动画和键盘。请保持简洁，控制在 900 token 内，直接给代码。';
const primary = '你是编程助手。按用户要求交付可运行的代码，直接给出源文件内容。没有外部工具，不要宣称已运行。';
const skill = fs.readFileSync(new URL('../../../zhiqu-cli/skills/visual-design/SKILL.md',import.meta.url),'utf8');
const guidance = {
  game: skill.slice(skill.indexOf('## 首版前'),skill.indexOf('## 看实际交付物')).trim(),
  engineering: goalCriteriaNote({}).split('\n').find(line=>line.includes('高风险'))?.split('视觉创作')[0],
};
const digest=s=>createHash('sha256').update(s).digest('hex').slice(0,16);
const validRoute = m=>m?.modelName==='deepseek-v4.1-flash' && m.providerType==='OPENCODE' && Number.isInteger(m.id);
export function schedule(pairs=2,only) {
  if(only && !Object.hasOwn(tasks,only)) throw Error('未知题型');
  if(!Number.isInteger(pairs)||pairs<1||pairs>5) throw Error('每题 1 至 5 对，含 A/A 最多 24 次请求');
  const plan=[];
  for(let i=0;i<=pairs;i++) for(const task of only?[only]:Object.keys(tasks)){
    const arms=i===0?['A','A']:randomInt(2)?['A','B']:['B','A'];
    for(const arm of arms) plan.push({task,pair:i,arm,id:randomBytes(6).toString('hex')});
  }
  return plan;
}
export function requestFor({task,arm,id},modelId,reasoning,variant='full'){
  if(!guidance[task]) throw Error('未找到要测试的内置指引');
  return {modelId,sessionId:'trial-'+id,tools:[],maxTokens:4096,reasoning,messages:[
    {role:'system',content:primary+(arm==='B'?'\n'+guidance[task]:'')},{role:'user',content:variant==='scene'&&task==='game'?scene:tasks[task]}]};
}
export function validateStart(s,m) {
  if(!validRoute(m)||!validRoute(s?.model)||s.model.id!==m.id||s.contextWindow!==m.effectiveContextWindow||
    s.maxTokens!==8192||s.droppedMessages!==0||s.elidedToolOutputs!==0) throw Error('实验通道、预算或上下文不符');
}

export async function runTrials({api,model,out,pairs=2,effort,parallel=2,only,variant="full"}){
  const plan=schedule(pairs,only);
  if(!validRoute(model)||!['medium','high','extra','max'].includes(effort)||![1,2].includes(parallel)) throw Error('请检查模型和思考配置');
  fs.mkdirSync(out,{mode:0o700});
  const blind=path.join(out,'blind');
  fs.mkdirSync(blind,{mode:0o700});
  const record=o=>fs.appendFileSync(path.join(out,'ledger.jsonl'),JSON.stringify(o)+'\n',{mode:0o600});
  record({status:'plan',variant,model:model.modelName,provider:model.providerType,effort,window:model.effectiveContextWindow,
    trials:plan.length,maxOutput:8192,tools:[],temperature:null,workspace:'empty',promptHash:digest(JSON.stringify({primary,tasks,guidance,scene,variant}))});
  async function trial(row) {
    const started=Date.now();
    const body=requestFor(row,model.id,effort,variant);
    record({...row,status:'started',promptHash:digest(JSON.stringify(body.messages))});
    let start,done,text='';
    const ctrl=new AbortController();
    const timer=setTimeout(()=>ctrl.abort(),300000);
    try {
      await api.stream('/api/harness/model/stream',body,(name,data)=>{
        if(name==='start'){
          try{validateStart(data,model);}catch(e){ctrl.abort();throw e;}
          start=true;
        }
        if(name==='delta') text+=data.text||'';
        if(name==='done') done=data;
      },{signal:ctrl.signal,idleTimeoutMs:180000});
      if(!start||!done||done.maxTokens!=null&&done.maxTokens!==8192) throw Error('流不完整或预算变化');
      fs.writeFileSync(path.join(blind,row.id+'.txt'),text,{mode:0o600,flag:'wx'});
      const u=done.usage;
      record({id:row.id,status:'done',elapsedMs:Date.now()-started,chars:text.length,
        finish:done.finishReason??null,prompt:u?.promptTokens??null,completion:u?.completionTokens??null,estimated:u?.estimated??null});
    }catch(e){
      record({id:row.id,status:'error',httpStatus:e.status||null,elapsedMs:Date.now()-started});
      throw Error('实验中止，请核对模型、输出上限或网关状态。请求已计入，不自动重试。');
    }finally{clearTimeout(timer);}
  }
  // 先完成全部 A/A，随后逐对处理 A/B。某一请求失败时只等同组在途请求。
  for(let i=0;i<plan.length;i+=parallel){
    const results=await Promise.allSettled(plan.slice(i,i+parallel).map(trial));
    const error=results.find(r=>r.status==='rejected');
    if(error) throw error.reason;
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [mode,out,pairs,variant='full',only,effort]=process.argv.slice(2);
  if(!['full','scene'].includes(variant)||mode!=='--live'||!out||!pairs) throw Error('实际消耗模型额度。显式传 --live 新建结果目录 每题对数');
  const config=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.zhiqu/config.json'),'utf8'));
  const api=new Api({server:config.server,token:config.token});
  const list=await api.get('/api/harness/models');
  const matches=(list.models||list).filter(validRoute);
  if(matches.length!==1) throw Error('未唯一匹配 OpenCode DeepSeek v4.1 Flash');
  await runTrials({api,model:matches[0],effort:effort||config.effort,only,pairs:Number(pairs),out,variant});
}
