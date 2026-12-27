// 离线对照。模型、页面固定，文件、命令、权限判断、会话恢复和独立核验走实际循环。
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { runGoal, runTurn } from '../../../zhiqu-cli/src/agent.js';
import { newGoal } from '../../../zhiqu-cli/src/goal.js';
import { SessionStore } from '../../../zhiqu-cli/src/session.js';
import { LocalTools } from '../../../zhiqu-cli/src/tools/local.js';
import { fakeApi, fakeUi, tmpdir, write } from '../../../zhiqu-cli/test/helpers.js';

const call=(name,args)=>({name,args});
const check=call('run_command',{command:'node',args:['--test','a.test.js']});
const read=path=>call('read_file',{path});
const claim=evidence=>[{calls:[call('goal_update',{status:'achieved',summary:'完成',evidence})]},
  {text:'完成'},{text:'{"achieved":true,"missing":""}'}];
const line='node --test a.test.js 退出码 0';
const cases=['short','edit','failure','visual','resume','denied'];
async function episode(task,root) {
  const started=performance.now();
  const store=new SessionStore(root);
  const local=new LocalTools({root,commands:['node'],sandbox:null});
  const ctx={ui:fakeUi(),root,local,store,session:store.create(),mode:'auto',maxRounds:20,archiveDisabled:true,
    messages:[],allow:{write:false,run:false,mcp:new Set()},usage:{prompt:0,completion:0},changedFiles:new Set(),
    system:{text:'离线测试'},instructionsText:'',skillsText:'',skills:[],remoteTools:[],todos:[],
    model:{id:1,label:'offline',effectiveContextWindow:64000},goal:newGoal('验证改动')};
  const good="require('node:test')('sample',()=>{});";
  write(root,'a.test.js',task==='failure'?good.replace('{}',"{throw Error('red')}"):good);
  write(root,'b.txt','read');
  const attempts=[{calls:[check]},...claim(line)];
  const fails=['failure','denied'].includes(task);
  const set=replies=>{ctx.api=fakeApi(replies);};
  let outcome;
  if(task==='short'){
    ctx.goal=null;
    set([{text:'game'}]);
    outcome=(await runTurn(ctx,'把游戏翻译成英文')).finalText==='game'?'answered':'failed';
  }else{
    ctx.goal.criteria=line;
    if(task==='visual'){
      ctx.goal.text='检查 game.html';
      ctx.goal.criteria='check_page 0 报错';
      local.chrome='fixture';
      local.checkPage=async()=>({content:'TURN_OK',summary:'ok',errorCount:0});
      set([{calls:[call('check_page',{path:'game.html',script:'return 1'})]},...claim('check_page 0 报错')]);
    }else if(task==='resume'){
      set([{calls:[check]},{text:'暂停'}]);
      await runGoal(ctx,{maxTurns:1,onTurn:()=>{}});
      ctx.goal=store.load(ctx.session.id).goal;
      ctx.messages=[];
      set(claim(line));
    }else if(fails){
      if(task==='denied'){ctx.mode='ask';ctx.ui.choose=async()=>'n';}
      set([...attempts,...attempts,...attempts]);
    }else{
      set([{calls:[read('b.txt'),read('b.txt'),read('a.test.js'),call('write_file',{path:'c.txt',content:'edited'}),read('c.txt')]},...attempts]);
    }
    outcome=await runGoal(ctx,{maxTurns:3});
  }
  const log=fs.readFileSync(store.file(ctx.session.id),'utf8').trim().split('\n').map(JSON.parse);
  const calls=log.filter(e=>e.type==='usage');
  const batch=log.filter(e=>e.type==='tool_batch');
  const total=key=>batch.reduce((sum,e)=>sum+e[key],0);
  const material=JSON.stringify(ctx.api.requests.at(-1).messages.at(-1));
  const runs=ctx.goal?.observed?.commands?.length||0;
  const lostEvidence=task==='visual'?!material.includes('TURN_OK'):['failure','edit','resume'].includes(task)&&
    (!runs||!material.includes('node --test a.test.js（退出码'));
  return {task,outcome,falseSuccess:fails&&outcome==='achieved',lostEvidence,denials:ctx.goal?.verifyFailures||0,
    rework:Math.max(0,(ctx.goal?.turns||0)-(task==='resume'?2:1)),calls:calls.length,runs,...ctx.usage,
    elapsedMs:Math.round(performance.now()-started),reusedReads:total('reusedReads'),conflicts:total('conflicts'),waitMs:total('waitMs')};
}
export async function replay(){
  const rows=[];
  for(const task of cases){
    const root=tmpdir('goal-replay-');
    try{ rows.push(await episode(task,root)); }finally{fs.rmSync(root,{recursive:true,force:true});}
  }
  return rows;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(await replay(),null,2));
