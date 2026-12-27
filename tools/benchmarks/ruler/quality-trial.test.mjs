import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { schedule, requestFor, validateStart, runTrials } from './quality-trial.mjs';

const model = {id:9, modelName:'deepseek-v4.1-flash',providerType:'OPENCODE',effectiveContextWindow:1_000_000};
const start = {model,maxTokens:8192,contextWindow:1_000_000,droppedMessages:0,elidedToolOutputs:0};
test('A/A 在前，每对只改一个提示变量，不变更用户任务、模型和工具', () => {
  const plan = schedule(2);
  assert.equal(plan.length,12);
  assert.deepEqual(plan.slice(0,4).map(r=>r.arm), ['A','A','A','A']);
  for(let i=0;i<plan.length;i+=2){
    const pair=plan.slice(i,i+2).map(r=>requestFor(r,9,'max'));
    const [a,b]=pair;
    assert.equal(a.messages.at(-1).content,b.messages.at(-1).content);
    assert.equal(a.messages[0].content===b.messages[0].content,i<4);
    assert.ok(pair.every(r=>r.reasoning==='max' && r.maxTokens===4096 && r.modelId===9 && !r.tools.length));
  }
});
test('预算超限、供应商或上下文变更、消息裁剪均拒绝',()=>{
  assert.throws(()=>schedule(6));
  for(const patch of [{maxTokens:16384},{model:{...model,id:7}},{model:{...model,providerType:'OTHER'}},{contextWindow:4096},{droppedMessages:1}])
    assert.throws(()=>validateStart({...start,...patch},model));
});
test('失败前预记请求，拒绝覆写和自动重发，盲样无分组、密钥和思考原文',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zq-trial-test-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const out=path.join(root,'trial');
  let calls=0;
  const api={token:'SECRET', async stream(url,body,emit){
    calls++;
    if(calls>1) throw Error('SECRET');
    emit('start',start);emit('reasoning',{text:'PRIVATE'});emit('delta',{text:'answer'});emit('done',{finishReason:'stop'});
  }};
  const opts={api,model,out,pairs:1,effort:'max',parallel:1};
  await assert.rejects(runTrials(opts));
  await assert.rejects(runTrials(opts));
  assert.equal(calls,2);
  const log=fs.readFileSync(path.join(out,'ledger.jsonl'),'utf8');
  assert.equal(log.split('"status":"started"').length-1,2);
  assert.doesNotMatch(log,/SECRET|PRIVATE/);
  const [id]=fs.readdirSync(path.join(out,'blind'));
  assert.match(id,/^[a-f0-9]{12}\.txt$/);
  assert.equal(fs.readFileSync(path.join(out,'blind',id),'utf8'),'answer');
});

test('缩小画面实验只生成绘制函数，工程题与原组保持相同',()=>{
 const game={task:'game',arm:'A'};
 assert.match(requestFor(game,9,'max','scene').messages[1].content,/function draw/);
});

test('单题补测只安排四次，不会补发被中断的请求',()=>{
 assert.equal(schedule(1,'game').length,4);
 assert.throws(()=>schedule(1,'missing'));
});
