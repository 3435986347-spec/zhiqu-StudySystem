// 第二百三十九轮：用户「这个产物为什么会出现在别的对话里，不应该只出现在生成它的对话里吗」。
// 上一段对话取回来的文件留在内存里；切到另一段（文件夹里的对话、命令行的记录）没重新取时，
// 最后一条回答的兜底（没被认领的文件）把它们挂了上去。用发布的 ai-assistant.js 真跑 filesForTurn。
const assert = require('assert/strict');
const path = require('path');

globalThis.document = { createElement: () => ({ setAttribute() {} }), addEventListener() {} };
globalThis.URL.createObjectURL = () => 'blob:x';

(async () => {
  const mod = await import('file://' + path.resolve(process.argv[2]));
  const state = {};
  mod.bind({ state });
  const exam = [{ id: 1, path: '24工业软件卓越班-考试安排.ics', sourceMessageId: 501 }, { id: 2, path: 'Wiki草稿.md' }];
  const guandan = [{ id: 1, role: 'user', content: '掼蛋小游戏' }, { id: 2, role: 'assistant', content: '好' }];

  // 文件是第 41 段取回来的，现在看的是第 42 段
  Object.assign(state, { notebookId: 42, filesOf: 41, transcriptOnly: false, generatedFiles: exam, agentArtifacts: [], messages: guandan });
  assert.deepEqual(mod.filesForTurn(guandan[1], 1), [], '上一段对话的文件挂到了这一段的最后一条回答上');

  // 还没建对话（两边都是空）时，手里残留的文件不能因为 String(null)===String(null) 算成这一段的
  Object.assign(state, { notebookId: null, filesOf: null, transcriptOnly: false, generatedFiles: exam, agentArtifacts: [], messages: guandan });
  assert.deepEqual(mod.filesForTurn(guandan[1], 1), [], '空白对话挂上了别的会话留下的文件');

  // 命令行的记录：不是这个应用的对话，没有产物
  Object.assign(state, { notebookId: 41, filesOf: 41, transcriptOnly: true });
  assert.deepEqual(mod.filesForTurn(guandan[1], 1), [], '命令行的记录上挂了产物');

  // 对照：就是这一段的文件，照样挂在生成它的那一轮
  const own = [{ id: 7, role: 'user', content: '排考试' }, { id: 8, role: 'assistant', content: '排好了' }];
  Object.assign(state, { notebookId: 41, filesOf: 41, transcriptOnly: false, generatedFiles: [{ id: 1, path: 'a.ics', sourceMessageId: 7 }], messages: own });
  assert.equal(mod.filesForTurn(own[1], 1).length, 1, '这一段自己的文件不见了');
  console.log('ALL-GREEN');
})().catch((e) => { console.error(e); process.exit(1); });
