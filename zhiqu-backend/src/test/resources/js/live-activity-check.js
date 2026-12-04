// Exercise the shipped module's action labels and real SSE applier, without network or clocks driving progress.
const assert = require('assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

let passed = 0, failed = 0, errors = 0;
const check = (name, run) => {
  try { run(); passed++; console.log('PASS ' + name); }
  catch (error) {
    if (!(error instanceof assert.AssertionError)) errors++;
    failed++; console.error('FAIL ' + name + '\n' + error.stack);
  }
};
const esc = value => String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

(async () => {
  const target = path.resolve(process.argv[2]);
  const source = /\.[mc]?js$/.test(target) ? target : path.join(target, 'pages', 'ai-assistant.js');
  const mod = await import(pathToFileURL(source).href);
  assert.equal(typeof mod.liveActivityText, 'function');
  assert.equal(typeof mod.mergeTraceStep, 'function');
  assert.equal(typeof mod.makeStreamApplier, 'function');
  const stored = new Map();
  global.sessionStorage = {getItem:key=>stored.get(key)||null,setItem:(key,value)=>stored.set(key,String(value)),removeItem:key=>stored.delete(key)};
  let latestHtml = '', domReads = 0;
  const node = { get innerHTML() { return latestHtml; }, set innerHTML(value) { latestHtml = value; } };
  const host = {dataset:{zqScrollBound:'1'},classList:{toggle(){}},scrollTop:0,scrollHeight:100,
    addEventListener(){},querySelector(selector){return selector.startsWith('[data-msg-body=')?node:null;},
    get innerHTML(){return latestHtml;},set innerHTML(value){latestHtml=value;}};
  const state = {notebookId:1,user:{id:7},messages:[],reasoningExpanded:{},agentArtifacts:[],artifacts:[],chatFollow:false};
  mod.bind({state,esc,icon:name=>'<svg data-icon="'+esc(name)+'"></svg>',
    $:selector=>{domReads++;return selector==='#zq-chat'?host:null;},$all:()=>[],
    renderMarkdown:value=>'<p>'+esc(value)+'</p>',renderMathIn(){},nowMs:()=>1000,serverTime:()=>500,
    toast(){},requestError:(message,extra)=>Object.assign(new Error(message),extra)});
  const fresh = extra => ({role:'assistant',status:'STREAMING',content:'',reasoningMode:'AUTO',...extra});
  function stream(message, options={}) {
    state.messages=[message]; latestHtml='';
    const st={assistant:message,nb:1,sameNb:()=>state.notebookId===1,...options};
    return {st,apply:mod.makeStreamApplier(st)};
  }
  const step=(id,kind,target,status='running')=>({id,kind,title:kind==='run'?'运行':'读取',target,status});
  const activity=message=>mod.liveActivityText(message);

  check('initial status is neutral and elapsed time never manufactures progress',()=>{
    const message=fresh({_startedAt:1}); const text=activity(message);
    assert.ok(text.length>0); assert.doesNotMatch(text,/已等|秒|百分|\d+%|读取|运行|修改|撰写/);
    message._startedAt=-1000000000; assert.equal(activity(message),text);
  });
  check('actual tool kinds identify their target',()=>{
    const verbs={read:'读取',list:'查看',search:'搜索',create:'新建',edit:'修改',patch:'修改',delete:'删除',run:'运行'};
    for(const [kind,verb] of Object.entries(verbs)) {
      const message=fresh();mod.mergeTraceStep(message,step('one',kind,'src/report.js'));
      assert.match(activity(message),new RegExp(verb));assert.ok(activity(message).includes('src/report.js'));
    }
  });
  check('native shared merge replaces the current action without duplicating a step',()=>{
    const message=fresh({_activityPhase:'writing',_processing:'old plan'});
    mod.mergeTraceStep(message,step('one','read','a.js'));assert.match(activity(message),/读取 a\.js/);
    mod.mergeTraceStep(message,step('one','read','a.js','ok'));
    mod.mergeTraceStep(message,step('two','run','npm test'));
    assert.equal(message.steps.steps.length,2);assert.match(activity(message),/运行 npm test/);
    assert.equal(message._processing,'');
  });
  check('parallel completion cannot hide another running tool',()=>{
    const message=fresh();
    mod.mergeTraceStep(message,step('a','run','lint'));
    mod.mergeTraceStep(message,step('b','run','unit tests'));
    assert.match(activity(message),/unit tests/);
    mod.mergeTraceStep(message,step('b','run','unit tests','ok'));
    assert.match(activity(message),/lint/);
    mod.mergeTraceStep(message,step('a','run','lint','ok'));
    assert.doesNotMatch(activity(message),/lint|unit tests/);
  });
  check('tool targets stay on one bounded line',()=>{
    const message=fresh();mod.mergeTraceStep(message,step('one','run','x'.repeat(150)+'\nPRIVATE SECOND LINE'));
    assert.ok(activity(message).length<=88);assert.doesNotMatch(activity(message),/\n|PRIVATE/);
  });
  check('SSE trace, content and reasoning immediately update the real message markup',()=>{
    const message=fresh();const {apply}=stream(message);
    apply('trace.step',{step:step('read','read','quarterly.md')});assert.match(latestHtml,/data-live-activity/);assert.match(latestHtml,/正在读取 quarterly\.md/);
    apply('trace.step',{step:step('read','read','quarterly.md','ok')});
    apply('message.delta',{text:'季度报告'});assert.match(latestHtml,/正在撰写回复/);
    apply('reasoning.delta',{text:'核对销售数据'});assert.match(latestHtml,/正在思考/);
  });
  check('action target and processing text cannot introduce executable HTML',()=>{
    const message=fresh();const {apply}=stream(message);
    apply('trace.step',{step:step('evil','run','<img src=x onerror=boom>')});
    assert.ok(latestHtml.includes('&lt;img'));assert.doesNotMatch(latestHtml,/<img\b/);
    apply('message.processing',{stage:'PLAN_DRAFT',message:'<script>boom</script>'});
    assert.ok(latestHtml.includes('&lt;script&gt;'));assert.doesNotMatch(latestHtml,/<script\b/);
  });
  check('actual processing events override older action and next trace clears them',()=>{
    const message=fresh();const {apply}=stream(message);
    apply('message.processing',{stage:'PLAN_DRAFT',message:'正在整理季度计划…'});assert.equal(activity(message),'正在整理季度计划…');
    apply('trace.step',{step:step('edit','edit','plan.md')});assert.match(activity(message),/修改 plan\.md/);
  });
  check('background conversation events update only their own message',()=>{
    const message=fresh(), foreground=fresh({content:'foreground'}); const {apply}=stream(message);
    state.notebookId=2;state.messages=[foreground];latestHtml='foreground html';const reads=domReads;
    apply('trace.step',{step:step('bg','run','background command')});apply('message.delta',{text:'background answer'});
    assert.equal(foreground.content,'foreground');assert.equal(latestHtml,'foreground html');assert.equal(domReads,reads);
    assert.equal(message.content,'background answer');assert.match(activity(message),/撰写/);
    state.notebookId=1;
  });
  check('replay never turns an already ok step back into running',()=>{
    const message=fresh({steps:{steps:[step('old','run','already completed','ok')]}});
    const {apply}=stream(message,{replay:true});apply('trace.step',{step:step('old','run','already completed')});
    assert.equal(message.steps.steps[0].status,'ok');assert.doesNotMatch(activity(message),/already completed/);
  });
  check('replayed terminal detail cannot replace the newer writing phase',()=>{
    const message=fresh({_activityPhase:'writing',content:'new answer',steps:{steps:[step('old','run','completed','ok')]}});
    const {apply}=stream(message,{replay:true});apply('trace.step',{step:{...step('old','run','completed','ok'),detail:{output:'old detail'}}});
    assert.match(activity(message),/撰写/);assert.equal(message.steps.steps[0].detail.output,'old detail');
  });
  check('replayed old content cannot replace a current running action',()=>{
    const message=fresh({_activityPhase:'trace',content:'earlier words',steps:{steps:[step('now','run','current command')]}});
    const {apply}=stream(message,{replay:true});apply('message.delta',{text:'earlier'});
    assert.match(activity(message),/current command/);assert.equal(message.content,'earlier words');
    apply('message.delta',{text:' words'});assert.match(activity(message),/current command/);
    apply('message.delta',{text:' plus newly generated text'});assert.match(activity(message),/撰写/);
  });
  check('replayed old reasoning cannot replace a current running action',()=>{
    const message=fresh({_activityPhase:'trace',reasoningSummary:'earlier reasoning',steps:{steps:[step('now','run','current command')]}});
    const {apply}=stream(message,{replay:true});apply('reasoning.delta',{text:'earlier'});assert.match(activity(message),/current command/);
    apply('reasoning.delta',{text:' reasoning'});assert.match(activity(message),/current command/);
    apply('reasoning.delta',{text:' and new reasoning'});assert.match(activity(message),/思考/);
  });
  check('disabled reasoning cannot produce a false thinking phase',()=>{
    const message=fresh({reasoningMode:'OFF'});const {apply}=stream(message);
    apply('trace.step',{step:step('now','run','current command')});apply('reasoning.delta',{text:'must stay hidden'});
    assert.match(activity(message),/current command/);assert.equal(message.reasoningSummary,undefined);
  });
  check('done and error remove the live row, and late processing cannot resurrect it',()=>{
    for(const event of ['done','error']) {
      const message=fresh();const {apply}=stream(message);
      apply('message.delta',{text:'partial answer'});assert.match(latestHtml,/data-live-activity/);
      apply(event,event==='error'?{message:'failed'}:{});assert.doesNotMatch(latestHtml,/data-live-activity/);
      apply('message.processing',{stage:'PLAN_DRAFT',message:'must not return'});assert.doesNotMatch(latestHtml,/data-live-activity|must not return/);
      assert.equal(event==='done'?message.content:message.errorMessage,event==='done'?'partial answer':'failed');
    }
    for(const status of ['DONE','ERROR','FAILED','CANCELED']) assert.equal(activity(fresh({status,_activityPhase:'writing'})),'');
  });
  check('invalid trace events do not erase a valid current phase',()=>{
    const message=fresh({_activityPhase:'writing'});mod.mergeTraceStep(message,null);mod.mergeTraceStep(message,{kind:'run'});
    assert.match(activity(message),/撰写/);assert.equal(message.steps,undefined);
  });
  console.log(JSON.stringify({passed,failed,errors}));
  if(passed+failed<16) throw new Error('activity coverage unexpectedly empty');
  if(failed) process.exitCode=1;else console.log('ALL-GREEN');
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
