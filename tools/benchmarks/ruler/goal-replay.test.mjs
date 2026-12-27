import test from 'node:test';
import assert from 'node:assert/strict';
import {replay} from './goal-replay.mjs';
test('实际执行循环，模拟模型不能伪造测试和页面结论',async()=>{
 const rows=await replay();
 assert.deepEqual(rows.map(r=>r.outcome),['answered','achieved','blocked','achieved','achieved','blocked']);
 assert.equal(rows[0].calls,1);
 assert.equal(rows[2].denials,3);
 assert.equal(rows[5].runs,0);
 assert.ok(rows[1].reusedReads>=1);
 assert.ok(rows.every(r=>!r.falseSuccess&&!r.lostEvidence&&r.calls>0&&r.prompt>0&&r.elapsedMs>=0));
});
