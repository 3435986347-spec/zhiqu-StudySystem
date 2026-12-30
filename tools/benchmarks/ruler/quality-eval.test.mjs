import test from 'node:test';
import assert from 'node:assert/strict';
import { assessDrive, summary, probeEngineering } from './quality-eval.mjs';

test('三段驾驶分别判定，缺帧或静止不能计成功',()=>{
  const good=assessDrive([{speed:0,slip:0},{speed:52,slip:-18},{speed:36,slip:1}]);
  assert.deepEqual(good,[true,true,true]);
  assert.deepEqual(assessDrive([{},null,{speed:2,slip:0}]),[false,false,false]);
  assert.deepEqual(assessDrive([{speed:0,slip:0},{speed:0,slip:0},{}]),[true,false,false]);
});
test('工程检查同时覆盖容错、顺序、相邻区间和不改原数据，坏的实现应当失败',()=>{
  // 固定测试替身。真实模型的输出只进入隔离浏览器。
  const checks=Function('mergeSlots','return '+probeEngineering())(()=>[]);
  assert.ok(Array.isArray(checks)&&checks.includes(false)&&checks.includes(true));
});
test('保留同组波动和分组方向，未评分或重复盲样不能揭晓',()=>{
  const rows=[{pair:0,task:'game',id:'a',arm:'A'},{pair:0,task:'game',id:'b',arm:'A'},
    {pair:1,task:'game',id:'c',arm:'B'},{pair:1,task:'game',id:'d',arm:'A'}];
  const scores={a:3,b:1,c:2,d:4};
  assert.deepEqual(summary(rows,scores),{game:{aa:[2],ab:[-2]}});
  assert.throws(()=>summary(rows,{...scores,c:null}));
  assert.throws(()=>summary([...rows,rows[0]],scores));
});

test('截断未交付的样本得零，展示夹具不会冒充模型实测的操控成绩',async()=>{
  const evalModule=await import('./quality-eval.mjs');
  assert.equal(typeof evalModule.scenePage,'function');
  assert.match(evalModule.scenePage('function draw(){}'),/draw\(c,t,a\)/);
  assert.equal(evalModule.scenePage(''), '');
});

test('未交付的零分不算视觉平局，单独报告可比较的配对数',()=>{
  const rows=[{pair:0,task:'game',id:'a',arm:'A'},{pair:0,task:'game',id:'b',arm:'A'},
    {pair:1,task:'game',id:'c',arm:'B'},{pair:1,task:'game',id:'d',arm:'A'}];
  assert.deepEqual(summary(rows,{a:0,b:0,c:0,d:5},{a:{invalid:true},b:{invalid:true},c:{invalid:true},d:{invalid:false}}),
    {game:{aa:[],ab:[],unscoredPairs:2}});
});
test('六类离线正反例可回放，低面数不单独影响结论，弃权保留缺测',async()=>{
  const mod=await import('./quality-eval.mjs');
  assert.equal(typeof mod.replayScenes,'function');
  const rows=mod.replayScenes();
  assert.deepEqual(rows.map(r=>r.task),['temple','rover','map','drift','minimal','vase']);
  for (const row of rows) {
    assert.equal(row.good,'passed');
    assert.equal(row.bad,'conflict');
    assert.equal(row.missing,'unknown');
  }
  assert.deepEqual(summary([{task:'temple',pair:1,id:'a',arm:'A'},{task:'temple',pair:1,id:'b',arm:'B'}],{a:'abstain',b:2}),
    {temple:{aa:[],ab:[],unscoredPairs:1}});
});
test('回放必须有独立测量，故意篡改地形、冻结转向和自证都能检出',async()=>{
  const mod=await import('./quality-eval.mjs');
  assert.equal(typeof mod.observeScene,'function');
  assert.equal(mod.observeScene('rover',{residual:0}).groundMesh,undefined);
  assert.equal(mod.observeScene('rover',{ground:[.2,.1],wheels:[.2,.5],residual:0}).groundMesh,false);
  assert.equal(mod.observeScene('drift',{times:[0,100,200],pixels:[1,1,1]}).live,false);
  assert.equal(mod.observeScene('map',{source:'one',reference:'one'}).independentSource,false);
});
test('瓷瓶按初始计数复位，三端和散落帧不可缺，旋转镜头不证明群飞',async()=>{
  const m=await import('./quality-eval.mjs');
  const observations={initial:3,total:30,counts:[3,4,3,10,30,3],motion:[2,4,5],scatter:[1,4,8],views:[.6,.6,.6],replay:[3,15,30],surface:true,pattern:true,material:true,paused:true};
  const grade=over=>{try{return m.rateScene('vase',m.observeScene('vase',{...observations,...over}))}catch{return 'missing'}};
  assert.deepEqual([grade({}),grade({initial:0}),grade({motion:[2,2,2]}),grade({views:[.6,.6]}),grade({scatter:[]})],['passed','conflict','conflict','unknown','unknown']);
});
test('只余一片可完成，散落可全回桌，重播从复位数量开始',async()=>{
  const {observeScene}=await import('./quality-eval.mjs');
  const o=observeScene('vase',{initial:29,total:30,counts:[29,30,29,29,30,0],replay:[0,10,30]});
  assert.deepEqual([o.placement,o.replay],[true,true]);
});
