// Generate both folder states with the published renderer, inside the published page skeleton.
// Only expose the private renderer; do not keep a second copy of the sidebar markup in this test.
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const root = path.resolve(process.argv[2]), output = process.argv[3];

(async () => {
  const source = fs.readFileSync(path.join(root, 'assets/pages/ai-assistant.js'), 'utf8');
  const mod = await import('data:text/javascript;base64,' + Buffer.from(source + '\nexport { renderChatSidebar as fixtureRender };').toString('base64'));
  const ui = fs.readFileSync(path.join(root, 'assets/zhiqu-ui.js'), 'utf8');
  const start = ui.indexOf('var ICONS');
  assert.ok(start >= 0, 'published icon set missing');
  const icons = new Function(ui.slice(start, ui.indexOf('};', start) + 2) + ';return ICONS;')();
  const icon = name => '<svg class="zq-icon" viewBox="0 0 24 24">' + (icons[name] || '') + '</svg>';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const host = { innerHTML: '' };
  const state = {
    notebooks: [{id: 11, title: '只聊天记录'}], notebooksLoaded: true, freshChat: true,
    localSessions: [], folderBlocks: [{path: '/fixture/alpha', name: '项目', open: false,
      sessions: Array.from({length: 65}, (_, i) => ({id: 'cli-' + i, title: '工作记录 ' + i, messages: 2}))}]
  };
  global.window = {webkit: {messageHandlers: {zqLocal: {postMessage() {}}}}};
  Object.defineProperty(global, 'localStorage', {value: {getItem: () => null}});
  mod.bind({state, esc, icon, $: q => q === '#zq-local-chats' ? host : null, $all: () => []});
  mod.fixtureRender();
  const closed = host.innerHTML;
  state.folderBlocks[0].open = true;
  mod.fixtureRender();
  const open = host.innerHTML;
  assert.equal((open.match(/data-chat-only-new=/g) || []).length, 1, 'dynamic header missing');
  assert.equal((open.match(/data-local-row=/g) || []).length, 65, 'long folder fixture missing');
  let html = fs.readFileSync(path.join(root, 'ai-assistant.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<link\b[^>]*>/gi, tag => /rel="stylesheet"/.test(tag) ? '<link rel="stylesheet" href="zhiqu-ui.css">' : '');
  const emptyHost = '<div id="zq-local-chats" class="zq-ai-notebooks"></div>';
  assert.ok(html.includes(emptyHost), 'published sidebar host missing');
  html = html.replace(emptyHost, emptyHost.replace('</div>', closed + '</div>'));
  const data = JSON.stringify({closed, open}).replace(/</g, '\\u003c');
  html = html.replace('</body>', '<script>window.sidebarFixture=' + data + '</script><script src="zhiqu-ui.js"></script></body>');
  fs.writeFileSync(output, html);
  console.log('ALL-GREEN');
})().catch(error => { console.error(error); process.exitCode = 1; });
