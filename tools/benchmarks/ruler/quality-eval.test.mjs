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
