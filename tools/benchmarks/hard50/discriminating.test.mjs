import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSuite } from './suite/index.mjs';
import { subsetNames } from './subset.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const file = path.join(here, 'discriminating.json');

test('判别子集：13 道调参题 + 2 道留出题；新增 6 道，全部真实存在且不重名', () => {
  const suite = loadSuite();
  const names = new Set(suite.map((t) => t.name));
  const tuning = subsetNames(file);
  const all = subsetNames(file, { includeHoldout: true });
  assert.equal(tuning.length, 13);
  assert.equal(all.length, 15);
  assert.equal(new Set(all).size, 15);
  for (const name of all) assert.ok(names.has(name), `${name} 不在套件里`);
  const added = suite.filter((t) => ['mvcc-transactions', 'event-window-join', 'content-build-cache', 'atomic-json-patch', 'checkpoint-frame-reader', 'persistent-task-queue'].includes(t.name));
  assert.equal(added.length, 6);
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(added.filter((t) => t.holdout).map((t) => t.name).sort(), [...spec.holdout].sort());
  assert.ok(added.filter((t) => !t.holdout).every((t) => tuning.includes(t.name)), '非留出新题进入调参集');
});
