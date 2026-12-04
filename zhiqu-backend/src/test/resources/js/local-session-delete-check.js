const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const src = fs.readFileSync(path.resolve(process.argv[2]), 'utf8')
  .replace(/^export function /gm, 'function ').replace(/^export const /gm, 'const ').replace(/^export \{[^\n]*\};/gm, '');
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture({confirm = true, failure = false, desktop = true, delayed = false} = {}) {
  const row = {id:'cli-one',folder:'/project',title:'本机聊天',messages:2};
  const other = {id:'cli-keep',folder:'/project',title:'保留聊天',messages:2};
  const state = {localSessions:[row,other],folderBlocks:[{path:'/project',name:'project',open:true,sessions:[row,other]}],
    localChatId:row.id,localChatFolder:row.folder,localChatTitle:row.title,transcriptOnly:true,freshChat:false,
    notebookId:7,notebooks:[],messages:[{role:'user',content:'本机内容'}],pendingSources:[]};
  const calls=[],notices=[],confirms=[],menus=[],renders=[],storage=new Map();
  let release;
  const call = async body => { calls.push(body); if (delayed) await new Promise(resolve=>{release=resolve;}); if(failure) throw new Error(typeof failure==='string'?failure:'磁盘删除失败'); return {deleted:body.id}; };
  const more={getAttribute:key=>key==='data-local-more'?row.id:key==='data-local-folder'?row.folder:null,getBoundingClientRect:()=>({left:0,bottom:0})};
  const input={value:'',focus(){}};
  const ctx=vm.createContext({console,Promise,Date,setTimeout:()=>0,clearTimeout(){},setInterval:()=>0,clearInterval(){},
    document:{createElement:()=>({setAttribute(){}})},
    window:desktop?{webkit:{messageHandlers:{zqLocal:{postMessage:call}}}}:{},
    localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k)},
    sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}}});
  vm.runInContext(src,ctx);
  ctx.bind({state,$:q=>q==='#zq-draft'?input:null,$all:q=>q==='[data-local-more]'?[more]:[],esc:String,icon:()=>'',
    toast:(msg)=>notices.push(msg),askConfirm:async options=>{confirms.push(options);return confirm;},
    safe:async(_label,fn)=>{try{return await fn();}catch(e){notices.push(e.message);}},
    popMenu:(_x,_y,menu)=>menus.push(menu),api:{del:async url=>{const u=new URL('http://local'+url);return call({id:u.searchParams.get('id'),folder:u.searchParams.get('root'),url});}}});
  ctx.wsStatus={selectedRoot:'/project',selectedMode:'READ',folders:['/project']};
  for(const name of ['renderChatSidebar','renderNotebooks','renderAiMessages','renderArtifacts','renderCurrentNotebookLabel','paintChatOnly'])ctx[name]=()=>renders.push(name);
  ctx.renderAgentPanels=async()=>{};ctx.loadLocalChats=async()=>{};ctx.loadAiNotebooks=async()=>{};
  ctx.clearPendingSources=()=>{state.pendingSources=[];};ctx.setAiNotebookId=id=>{state.notebookId=id;};ctx.rememberNotebook=()=>{};
  ctx.runningTurn=()=>null;
  return {ctx,state,row,other,calls,notices,confirms,menus,storage,more,renders,input,release:()=>release()};
}
const checks=[];const check=(name,fn)=>checks.push([name,fn]);
check('本地CLI记录的真实三个点菜单同时有重命名和删除',async()=>{
  const t=fixture();t.ctx.wireChatSidebar({});t.more.onclick({stopPropagation(){}});
  assert.deepEqual(Array.from(t.menus[0],m=>m.label),['重命名','删除']);
});
check('取消不可恢复确认不调用删除，不改变侧栏与当前内容',async()=>{
  const t=fixture({confirm:false});assert.equal(typeof t.ctx.deleteLocalChat,'function');
  await t.ctx.deleteLocalChat(t.row);
  assert.match(t.confirms[0].message,/删除后不可恢复/);assert.match(t.confirms[0].message,/工作区文件/);
  assert.equal(t.calls.length,0);assert.equal(t.state.localSessions.length,2);assert.equal(t.state.messages[0].content,'本机内容');
});
for(const desktop of [true,false])check((desktop?'桌面桥':'本机网页接口')+'成功删除当前聊天后只移除目标并回到同文件夹空白态',async()=>{
  const t=fixture({desktop});assert.equal(typeof t.ctx.deleteLocalChat,'function');await t.ctx.deleteLocalChat(t.row);
  assert.equal(t.calls.length,1);assert.equal(t.calls[0].id,'cli-one');assert.equal(t.calls[0].folder,'/project');
  if(desktop)assert.equal(t.calls[0].action,'deleteSession');else assert.match(t.calls[0].url,/^\/workspace\/local-session\?/);
  assert.deepEqual(Array.from(t.state.localSessions,s=>s.id),['cli-keep']);
  assert.deepEqual(Array.from(t.state.folderBlocks[0].sessions,s=>s.id),['cli-keep']);
  assert.equal(t.state.localChatId,'');assert.equal(t.state.notebookId,null);assert.equal(t.state.messages.length,0);
  assert.equal(t.state.freshChat,true);assert.equal(t.ctx.wsStatus.selectedRoot,'/project');
});
check('删除失败保留记录、当前内容与名称，没有成功提示',async()=>{
  const t=fixture({failure:true});assert.equal(typeof t.ctx.deleteLocalChat,'function');await t.ctx.deleteLocalChat(t.row);
  assert.equal(t.state.localSessions.length,2);assert.equal(t.state.localChatId,'cli-one');assert.equal(t.state.messages[0].content,'本机内容');
  assert.ok(t.notices.some(s=>s.includes('失败')));assert.ok(!t.notices.includes('已删除'));
});
check('确认期间连点只删除一次，删除中的发送被拒绝，切到别的会话不被回包清空',async()=>{
  const t=fixture({delayed:true});assert.equal(typeof t.ctx.deleteLocalChat,'function');
  const first=t.ctx.deleteLocalChat(t.row);await tick();const second=t.ctx.deleteLocalChat(t.row);await tick();
  assert.equal(t.calls.length,1);assert.equal(t.confirms.length,1);
  t.input.value='删除中不能发送';await t.ctx.sendAiMessage();assert.ok(t.notices.some(s=>s.includes('正在删除')));assert.equal(t.calls.length,1);
  t.state.localChatId='cli-keep';t.state.localChatTitle='保留聊天';t.state.messages=[{role:'user',content:'保留内容'}];
  t.release();await Promise.all([first,second]);assert.equal(t.state.localChatId,'cli-keep');assert.equal(t.state.messages[0].content,'保留内容');
});
check('当前会话发送初始化期间不打开删除确认',async()=>{
  const t=fixture();assert.equal(typeof t.ctx.deleteLocalChat,'function');t.state.sendEntering=true;await t.ctx.deleteLocalChat(t.row);
  assert.equal(t.confirms.length,0);assert.equal(t.calls.length,0);assert.equal(t.state.localSessions.length,2);
});
check('旧桌面桥不支持删除时明确要求更新，记录仍保留',async()=>{
  const t=fixture({failure:'认不出的请求'});await t.ctx.deleteLocalChat(t.row);
  assert.ok(t.notices.some(s=>s.includes('更新桌面应用')));assert.equal(t.state.localSessions.length,2);assert.equal(t.state.localChatId,'cli-one');
});
check('本机app编号碰到其他目录的云对话时，只删除本机记录，不删云端Notebook',async()=>{
  const t=fixture();t.row.id='app-42';t.state.localChatId='app-42';t.state.notebooksLoaded=true;
  t.state.notebooks=[{id:42,title:'另一个目录的云对话',folderPath:'/other-project'}];
  assert.equal(t.ctx.sessionNotebook(t.row),null,'不能只按app编号认云端归属');
  assert.equal(t.ctx.listedFolderSession(t.row),true,'同号不同目录的本机记录仍须可见');
  assert.match(t.ctx.folderSectionHtml(),/data-local-more="app-42"/);
  await t.ctx.deleteLocalChat(t.row);assert.equal(t.calls.length,1);assert.equal(t.calls[0].action,'deleteSession');
  assert.equal(t.calls[0].folder,'/project');assert.equal(t.state.notebooks.length,1);assert.equal(t.state.notebooks[0].id,42);
});
check('删除异目录同号云聊天不清空当前本机聊天',async()=>{
  const t=fixture();const nb={id:42,title:'其他目录',folderPath:'/other-project'};
  t.state.localChatId='app-42';t.state.notebookId=42;t.state.notebooks=[nb];
  await t.ctx.deleteChatNotebook(nb);await tick();
  assert.equal(t.calls.length,1);assert.equal(t.calls[0].url,'/ai/notebooks/42');
  assert.equal(t.state.notebooks.length,0);assert.equal(t.state.localChatId,'app-42');
  assert.equal(t.state.messages[0].content,'本机内容');
});
check('云聊天删除回包迟到时不清空新切换的聊天',async()=>{
  const t=fixture({delayed:true});const nb={id:42,title:'待删除',folderPath:'/project'};
  t.state.localChatId='';t.state.transcriptOnly=false;t.state.notebookId=42;t.state.notebooks=[nb,{id:43,title:'保留'}];
  const deletion=t.ctx.deleteChatNotebook(nb);await tick();assert.equal(t.calls.length,1);
  t.state.notebookId=43;t.state.messages=[{role:'user',content:'新切换的内容'}];
  t.release();await deletion;await tick();
  assert.equal(t.state.notebookId,43);assert.equal(t.state.messages[0].content,'新切换的内容');
});
check('等待云聊天删除期间切回目标，回包后回到目标目录空白态',async()=>{
  const t=fixture({delayed:true});const nb={id:42,title:'待删除',folderPath:'/project'};
  t.state.localChatId='';t.state.transcriptOnly=false;t.state.notebookId=43;t.state.notebooks=[nb];
  const deletion=t.ctx.deleteChatNotebook(nb);await tick();assert.equal(t.calls.length,1);
  t.state.notebookId=42;t.state.messages=[{role:'user',content:'待删除的内容'}];
  t.release();await deletion;await tick();
  assert.equal(t.state.notebookId,null);assert.equal(t.state.messages.length,0);assert.equal(t.state.freshChat,true);
});
(async()=>{let failed=0;for(const[name,fn]of checks){try{await fn();console.log('ok',name);}catch(e){failed++;console.error('FAIL',name,'\n',e.stack);}}if(failed)process.exitCode=1;else console.log('ALL-GREEN');})();
