// AI 助手 —— 第三十七轮从 zhiqu-api.js 挪过来的页面模块（方案第 4 步的最后一块）。形状见 pages/admin.js 的开头。
// Notebook 与资料、聊天与流式（含断线从库里接回、断网发送）、执行轨迹、计划草稿确认、代码工作区面板。
// 留在壳里、经 zqShared 给的：请求与它的错误、登录跳转、业务时钟、草稿、弹窗与提示、Markdown 渲染、右键菜单（Wiki 也用）。
// 另外导出给测试直接 import 的纯函数（parseSseFrame、messageBodyHtml …），见文件末尾。

let API, REQUEST_TIMEOUT_MS, api, token, role, requestError, redirectToLogin, nowMs, serverTime, state, esc, $, $all, empty, safe, toast, notice,
  askConfirm, askText, openModal, popMenu, drafts, keepDraft, freqLabel, normalizeModelList, renderMarkdown, renderMathIn, icon;
export function bind(sh) {
  ({ API, REQUEST_TIMEOUT_MS, api, token, role, requestError, redirectToLogin, nowMs, serverTime, state, esc, $, $all, empty, safe, toast, notice,
  askConfirm, askText, openModal, popMenu, drafts, keepDraft, freqLabel, normalizeModelList, renderMarkdown, renderMathIn, icon } = sh);
}

export const boots = { 'ai-assistant.html': (sh) => { bind(sh); return bootAiAssistant(); } };

/** 启动时拉工作区的那个 Promise：文件夹对话要不要显示，得先知道这台电脑有哪些文件夹（第二百五十四轮）。 */
var workspaceLoad = null;

async function bootAiAssistant() {
  bindTurnLifecycle();
  restoreAiToggles();
  restoreSendQueue();
  var effortBtn = $('#zq-effort'), sendBtn = $('#zq-send'), draft = $('#zq-draft');
  if (effortBtn) effortBtn.onclick = toggleEffortMenu;
  var modelBtn = $('#zq-model-btn');
  if (modelBtn) modelBtn.onclick = toggleModelMenu;
  var ctxBtn = $('#zq-ctx');
  if (ctxBtn) ctxBtn.onclick = function () { toggleContextPanel(); };
  // 必须包一层：直接写 sendBtn.onclick = sendAiMessage 会把点击事件当成 queuedText，
  // 用户打的字变成 "[object PointerEvent]"（第一百三十四轮线上）
  if (sendBtn) sendBtn.onclick = function () { sendAiMessage(); };
  var stopBtn = $('#zq-stop');
  if (stopBtn) stopBtn.onclick = function () { stopDesktopTurn(); };
  bindDecisionPanel();
  bindFilesToggle();
  if (draft) {
    if (inDesktop()) draft.placeholder = '输入 / 查看命令';
    state.chatDraft = keepDraft(draft, chatDraftKey, growDraft);
    bindSlash(draft);
  }

  // 先确定当前 Notebook，聊天记录按 Notebook 隔离加载。
  // 工作区与 notebook / 模型一起开始拉；Notebook 选中那一步要等工作区回来 —— 文件夹里的对话按设备分，
  // 旧数据还要知道这台电脑有哪些文件夹（第二百五十四轮）。
  workspaceLoad = loadWorkspace();
  await Promise.all([loadAiNotebooks(), loadAiModelSelect(), workspaceLoad]);
  // 聊天记录和右侧的执行轨迹都只等 Notebook 定下来，互相不等（第三十九轮：原来轨迹排在记录渲染完之后才去取）
  await Promise.all([loadAiMessages(), renderAgentPanels()]);

  var sourceUpload = $('#zq-source-upload');
  if (sourceUpload) sourceUpload.onclick = function () {
    chooseAiFiles(function (files) { uploadAiFiles(files, false); });
  };
  var chatUpload = $('#zq-chat-upload');
  if (chatUpload) chatUpload.onclick = function () {
    chooseAiFiles(function (files) { uploadAiFiles(files, true); });
  };
  bindAiDropZone();

  var addUrlBtn = $('#zq-add-url');
  if (addUrlBtn) addUrlBtn.onclick = async function () { if (!state.notebookId) return toast('先有一段对话，再添加网址', 'error'); var url = await askText({ title: '添加 URL 资料', label: '资料网址', placeholder: 'https://…', hint: '添加后将自动抓取网页内容并解析进当前对话。', okText: '添加' }); if (!url || !url.trim()) return; safe('添加 URL', async function () { await api.post('/ai/notebooks/' + state.notebookId + '/sources', { url: url.trim() }); toast('已添加，正在抓取解析'); await loadAiSources(); }); };
  var newNbBtn = $('#zq-new-notebook');
  if (newNbBtn) newNbBtn.onclick = function () { startFreshChat(); };
  bindTitleEdit();
  // 从别的页带着一句话过来（?ask=…，看板上的「让 AI 排一下今天」或落地页首问）：填进输入框、不直接发 —— 和空白时的示例一个规矩。
  // 放在最后：上面载入 Notebook 时会换回这个 Notebook 存着的草稿，先填就被盖掉了。
  var ask = new URLSearchParams(location.search).get('ask');
  if (!ask) {
    try { ask = sessionStorage.getItem('zq.pendingAsk'); if (ask) sessionStorage.removeItem('zq.pendingAsk'); } catch (e) { ask = ''; }
  }
  if (ask && draft) {
    draft.value = ask.slice(0, 500);
    draft.dispatchEvent(new Event('input', { bubbles: true }));
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* 只是不想刷新后再填一遍 */ }
    draft.focus();
  }
}


function chooseAiFiles(cb) {
  // 没有 Notebook 也让选：上传时 ensureAiNotebook 会替用户建一个（2026-10-03 走主流程：原来这里只说「请先新建」）
  var input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = '.pdf,.xlsx,.xls,.csv,.txt,.md,.json,.docx,.png,.jpg,.jpeg,.webp';
  input.onchange = function () {
    var files = Array.prototype.slice.call(input.files || []);
    if (files.length) cb(files);
  };
  input.click();
}

function setAiDropState(text, mode) {
  var zone = $('#zq-drop-zone'), status = $('#zq-drop-status');
  if (status && text) status.textContent = text;
  if (!zone) return;
  zone.classList.toggle('is-uploading', mode === 'uploading');
  zone.classList.toggle('is-error', mode === 'error');
}

function bindAiDropZone() {
  var zone = $('#zq-drop-zone');
  if (!zone) return;
  // 拖文件进对话这一栏：整栏盖一层「松开即可上传」（第四十四轮；原来输入框上面一直摆着一条虚线框）。
  // 拖着走的时候每进出栏里的一个子元素，dragenter / dragleave 都各来一次 —— 只看最后一个事件，那一层会跟着一闪一闪，
  // 所以数进出了几层，回到 0 才收。有的浏览器拖出窗口、按 Esc 时不给 dragleave：dragover 隔一会儿不来了也收。
  var col = $('#zq-chat-col');
  if (col) {
    var depth = 0, watchdog = 0;
    var hasFiles = function (event) {
      var types = event.dataTransfer && event.dataTransfer.types;
      return !!types && Array.prototype.indexOf.call(types, 'Files') >= 0;
    };
    var settle = function () { depth = 0; clearTimeout(watchdog); col.classList.remove('is-dragging'); };
    col.addEventListener('dragenter', function (event) {
      if (!hasFiles(event)) return;   // 拖的是页面里的一段字：不管
      event.preventDefault();
      depth++;
      col.classList.add('is-dragging');
    });
    col.addEventListener('dragover', function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();         // 不拦 dragover，浏览器就不让放（松手会直接打开那个文件）
      col.classList.add('is-dragging');
      clearTimeout(watchdog);
      watchdog = setTimeout(settle, 1000);
    });
    col.addEventListener('dragleave', function (event) {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) settle();
    });
    col.addEventListener('drop', function (event) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      settle();
      var files = Array.prototype.slice.call(event.dataTransfer && event.dataTransfer.files || []);
      if (files.length) uploadAiFiles(files, true);
    });
  }
  // 上传中 / 出错时的那一条状态：点它（或聚焦后按回车 / 空格）也能选文件
  zone.addEventListener('click', function () {
    chooseAiFiles(function (files) { uploadAiFiles(files, true); });
  });
  zone.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      chooseAiFiles(function (files) { uploadAiFiles(files, true); });
    }
  });

  // 直接在输入框里粘贴图片 / 文件（⌘V）。走拖拽同一条上传路径，
  // 所以上传完同样会出现在左侧资料区、并自动挂到下一条消息上。
  //
  // 只在剪贴板里真的有文件时才拦截：粘贴纯文本必须照常插进输入框，
  // 一律拦掉的话用户连复制一段话进来都做不到。
  var draftInput = $('#zq-draft');
  if (draftInput) {
    draftInput.addEventListener('paste', function (event) {
      var items = (event.clipboardData && event.clipboardData.items) || [];
      var files = [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].kind === 'file') {
          var file = items[i].getAsFile();
          if (file) files.push(file);
        }
      }
      if (!files.length) return;   // 纯文本粘贴：不拦
      event.preventDefault();
      uploadAiFiles(files, true);
    });
  }
}

function clearPendingSources() {
  (state.pendingSources || []).forEach(revokeAttachmentPreview);
  state.pendingSources = [];
  renderAiAttachments();
}

function clearUsedPendingSources(ids) {
  var used = (ids || []).map(Number);
  var stay = [];
  (state.pendingSources || []).forEach(function (item) {
    if (used.indexOf(Number(item.id)) < 0) stay.push(item);
    else if (!attachmentStillShown(item)) revokeAttachmentPreview(item);
  });
  state.pendingSources = stay;
  renderAiAttachments();
}

function sourceCanAttach(source) {
  var status = String(source && source.status || '').toUpperCase();
  if (status === 'READY') return true;
  return status === 'UPLOADED' && String(source.sourceType || '').toUpperCase() === 'IMAGE';
}
function addPendingSource(source) {
  if (!source || !source.id || !sourceCanAttach(source)) return;
  if (!state.pendingSources.some(function (item) { return Number(item.id) === Number(source.id); })) {
    state.pendingSources.push(source);
  }
  renderAiAttachments();
}
function attachmentStillShown(source) {
  var url = source && source.previewUrl;
  if (!url) return false;
  return (state.messages || []).some(function (m) {
    return (m.attachments || []).some(function (a) { return a && a.previewUrl === url; });
  });
}
function revokeAttachmentPreview(source) {
  if (source && typeof source.previewUrl === 'string' && source.previewUrl.indexOf('blob:') === 0) {
    try { URL.revokeObjectURL(source.previewUrl); } catch (e) {}
  }
}
/** 输入框里的文件方块。图片用本地预览，别的文件画成一页纸，右上角是拿掉的叉。只认 blob: 预览，别人写的地址不进 img。 */
function attachmentTileHtml(source) {
  var name = String((source && (source.title || source.fileName)) || '文件');
  var kind = String(source && source.sourceType || '').toUpperCase();
  var preview = typeof source.previewUrl === 'string' && source.previewUrl.indexOf('blob:') === 0
    ? '<img class="zq-attach-img" alt="" src="' + esc(source.previewUrl) + '">'
    : '<span class="zq-attach-page"><span class="zq-attach-ext">' + esc(srcBadge(kind)) + '</span></span>';
  return '<span class="zq-ai-attachment" title="' + esc(name) + '">' + preview
    + '<button type="button" class="zq-attach-remove" data-remove-source="' + esc(source.id) + '" aria-label="移除' + esc(name) + '">' + icon('x') + '</button></span>';
}
/** 已经发出去的文件：靠在这条消息上面，没有叉。点开再看。名字是别人写的，不能变成标签。 */
function sentFileTileHtml(file) {
  var name = String((file && file.title) || '文件');
  var kind = String(file && file.sourceType || '').toUpperCase();
  var preview = typeof file.previewUrl === 'string' && file.previewUrl.indexOf('blob:') === 0
    ? '<img class="zq-attach-img" alt="" src="' + esc(file.previewUrl) + '">'
    : '<span class="zq-sent-name">' + esc(name) + '</span><span class="zq-attach-ext">' + esc(srcBadge(kind)) + '</span>';
  return '<button type="button" class="zq-sent-file" data-sent-file="' + esc(file.id) + '" data-sent-type="' + esc(kind) + '" data-sent-title="' + esc(name) + '">' + preview + '</button>';
}
function sentFilesHtml(message) {
  var files = message && Array.isArray(message.attachments) ? message.attachments.filter(function (f) { return f && f.id != null; }) : [];
  if (!files.length) return '';
  return '<div class="zq-sent-files">' + files.map(sentFileTileHtml).join('') + '</div>';
}

function renderAiAttachments() {
  var host = $('#zq-attachments');
  if (!host) return;
  host.hidden = !state.pendingSources.length;
  host.innerHTML = state.pendingSources.map(attachmentTileHtml).join('');
  $all('[data-remove-source]', host).forEach(function (button) {
    button.onclick = function () {
      var id = Number(button.dataset.removeSource);
      var gone = state.pendingSources.filter(function (item) { return Number(item.id) === id; });
      gone.forEach(revokeAttachmentPreview);
      state.pendingSources = state.pendingSources.filter(function (item) { return Number(item.id) !== id; });
      renderAiAttachments();
    };
  });
}

/**
 * 资料总要放进一个 Notebook。用户没选的时候（「普通聊天」）原来直接拒绝：「请先新建或选择 Notebook，再上传资料」——
 * 输入框旁边的「上传」按钮点了只会报错，而用户只是想把一个文件交给 AI（2026-10-03 走主流程）。
 * 现在按第一个文件的名字建一个、切过去；已经打在输入框里的字跟着过去（草稿按 Notebook 分开存，不带过去就像被吞了）。
 */
async function ensureAiNotebook(files) {
  if (state.notebookId) return state.notebookId;
  var first = files[0] && files[0].name ? String(files[0].name).replace(/\.[^.]+$/, '').trim() : '';
  var title = (first || '我的资料').slice(0, 40);
  var draft = $('#zq-draft');
  var typed = draft ? draft.value : '';
  var nb = await api.post('/ai/notebooks', { title: title, description: '上传资料时自动新建' });
  if (!nb || !nb.id) throw new Error('没能新建 Notebook');
  setAiNotebookId(nb.id);
  await loadAiNotebooks();
  await loadAiMessages();
  if (draft && typed && !draft.value) {
    draft.value = typed;
    draft.dispatchEvent(new Event('input', { bubbles: true }));
  }
  toast('已新建 Notebook「' + title + '」来放这份资料');
  return nb.id;
}

async function uploadAiFiles(files, attachToNextMessage) {
  var list = Array.prototype.slice.call(files || []).filter(Boolean);
  if (!list.length) return;
  // 新对话先留在输入框里；首次发送才有Notebook，不能为了选附件先在侧栏建一条空记录。
  if (state.freshChat && state.notebookId == null) {
    state.pendingSources = state.pendingSources || [];
    list.forEach(function (file) {
      state.localAttachmentSeq = (state.localAttachmentSeq || 0) - 1;
      var image = String(file.type || '').indexOf('image/') === 0;
      var source = { id: state.localAttachmentSeq, title: file.name || '文件', status: 'LOCAL',
        sourceType: image ? 'IMAGE' : 'FILE', _file: file, _attachToNextMessage: !!attachToNextMessage };
      if (image) { try { source.previewUrl = URL.createObjectURL(file); } catch (e) {} }
      state.pendingSources.push(source);
    });
    renderAiAttachments();
    setAiDropState('已添加 ' + list.length + ' 个文件，发送时上传', 'done');
    return;
  }
  var notebookId;
  try {
    notebookId = await ensureAiNotebook(list);
  } catch (e) {
    toast('上传之前要先有一个 Notebook，新建没有成功：' + (e.message || '请稍后再试'), 'error');
    return;
  }
  setAiDropState('正在上传 0 / ' + list.length + '…', 'uploading');
  var readyCount = 0, archiveCount = 0, errorCount = 0, imageCount = 0, firstError = '';
  for (var i = 0; i < list.length; i++) {
    setAiDropState('正在上传 ' + (i + 1) + ' / ' + list.length + '：' + list[i].name, 'uploading');
    try {
      var source = await api.upload('/ai/notebooks/' + notebookId + '/sources/upload', list[i]);
      var status = String(source && source.status || '').toUpperCase();
      if (status === 'READY' || status === 'UPLOADED') {
        if (list[i] && String(list[i].type || '').indexOf('image/') === 0) {
          try { source.previewUrl = URL.createObjectURL(list[i]); } catch (e) {}
        }
      }
      if (status === 'READY') {
        readyCount++;
        if (attachToNextMessage && notebookId === state.notebookId) addPendingSource(source);
      } else if (status === 'UPLOADED') {
        archiveCount++;
        // 图片是 UPLOADED（只存原件、不做文本解析），但它照样要能挂到消息上 ——
        // 后端会把它作为视觉内容块直接交给模型。只认 READY 的话，拖进来的图片
        // 永远到不了模型面前，而界面只显示「0 份可用于问答」，看起来像没用。
        if (attachToNextMessage && notebookId === state.notebookId
            && String(source.sourceType || '').toUpperCase() === 'IMAGE') {
          addPendingSource(source);
          imageCount++;
        }
      } else {
        errorCount++;
        // 失败要说出原因。只报「1 份失败」的话，图片原件没保存下来这种事
        // 看起来跟「文件格式不对」一模一样，用户没法判断该重试还是该换文件。
        if (!firstError && source && source.parseError) firstError = String(source.parseError);
      }
    } catch (error) {
      errorCount++;
      if (!firstError && error && error.message) firstError = String(error.message);
    }
  }
  if (notebookId === state.notebookId) {
    await loadAiNotebooks();
  }
  var summary = readyCount + ' 份可用于问答';
  if (imageCount) summary += '，' + imageCount + ' 张图片已附到下一条消息';
  if (archiveCount - imageCount > 0) summary += '，' + (archiveCount - imageCount) + ' 份仅存档';
  if (errorCount) summary += '，' + errorCount + ' 份失败';
  setAiDropState(summary, errorCount && !readyCount ? 'error' : 'done');
  toast('上传完成：' + summary + (firstError ? '（' + firstError + '）' : ''),
    errorCount && !(readyCount || imageCount) ? 'error' : undefined);
}
/** 首次发送创建Notebook后再上传；失败的File和已成功的结果都保留，重试只补没上传的。 */
async function uploadStagedSources() {
  var staged = (state.pendingSources || []).filter(function (source) { return !!source._file; });
  for (var i = 0; i < staged.length; i++) {
    var local = staged[i];
    setAiDropState('正在上传 ' + (i + 1) + ' / ' + staged.length + '：' + local.title, 'uploading');
    var source;
    try {
      source = await api.upload('/ai/notebooks/' + state.notebookId + '/sources/upload', local._file);
      if (!source || !source.id || (local._attachToNextMessage && !sourceCanAttach(source))) {
        throw new Error((source && source.parseError) || '这份文件暂时无法用于问答，请移除或重试');
      }
    } catch (e) {
      setAiDropState('上传没有完成，文件仍保留在输入框里', 'error');
      throw e;
    }
    var at = state.pendingSources.indexOf(local);
    if (at >= 0) {
      if (local._attachToNextMessage) {
        if (local.previewUrl) source.previewUrl = local.previewUrl;
        state.pendingSources[at] = source;
      } else {
        state.pendingSources.splice(at, 1);
        revokeAttachmentPreview(local);
      }
    }
    renderAiAttachments();
  }
  if (staged.length) setAiDropState('文件已上传', 'done');
}
// ───────────────────────── 输入框下面的选择（模型、思考档位）：刷新、重开都还在
// 用户 2026-11-06：「每次刷新后ai助手下面的模型就会回到默认模型，深度思考等状态也没有保留，很影响体验」。
// 只记在这台浏览器。按用户分开：模型 ID 是各人的，公用电脑上换个人登录不接上一个人的。存不了（隐私窗口）、存的是坏数据都不炸，只管这一页。
// 退出登录不删：这不是内容，重新登录还接着用（草稿才要删）。
function composerPrefKey() {
  var uid = state.user && state.user.id;
  return uid == null ? null : 'zq.ai.composer.' + uid;
}
function composerPrefs() {
  var key = composerPrefKey(); if (!key) return {};
  try {
    var v = JSON.parse(localStorage.getItem(key) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) { return {}; }
}
function saveComposerPref(name, value) {
  var key = composerPrefKey(); if (!key) return;
  try {
    var p = composerPrefs();
    p[name] = value;
    localStorage.setItem(key, JSON.stringify(p));
  } catch (e) { /* 存不了就只管这一页 */ }
}
function restoreAiToggles() {
  var p = composerPrefs();
  // 第一百零七轮记的是「深度思考」开没开（think），当时的深度思考就是 high
  paintEffort(AI_EFFORTS.indexOf(p.effort) >= 0 ? p.effort : (p.think === true ? 'high' : 'instant'));
}
// 思考档位（第一百零八轮）。用户 2026-11-07：「把深度思考的按钮换成思考档位切换（instant-medium-high-extra-max）同样还是点击之后上方拉出页面点击切换」。
// 面板只写名字（用户：「去掉档位下面的小字」），每档做什么在悬停提示里。发给后端的词在 reasoningModeForRequest，后端映射到各家（ReasoningEffort）。
var AI_EFFORTS = ['instant', 'medium', 'high', 'extra', 'max'];
var AI_EFFORT_DESC = {
  instant: '不思考，最快。有的模型关不掉思考，就按它自己的默认。',
  medium: '想一下再答。',
  high: '仔细想，慢一些、多花一些 token。',
  extra: '想得更久，更慢、更费 token。有的模型到 high 就是顶了。',
  max: '能想多久想多久，最慢、最费 token。',
};
var AI_EFFORT_HINT = {
  instant: '不思考，最快',
  medium: '想一下再答',
  high: '仔细想，慢一些',
  extra: '想得更久',
  max: '能想多久想多久',
};
var aiEffort = 'instant';
function paintEffort(effort) {
  aiEffort = effort;
  var btn = $('#zq-effort'), name = $('#zq-effort-name');
  if (btn && name) {
    name.textContent = effort;
    btn.classList.toggle('is-on', effort !== 'instant');
    btn.title = '思考档位：' + AI_EFFORT_DESC[effort];
  }
  if (typeof paintModelButton === 'function') paintModelButton();
}
function reasoningModeForRequest() {
  return aiEffort === 'instant' ? 'OFF' : aiEffort.toUpperCase();
}
function tierChoice(attrs, label, hint, checked, title) {
  return '<button type="button" role="menuitemradio" class="zq-tier-item" ' + attrs + ' aria-checked="' + (checked ? 'true' : 'false') + '" title="' + esc(title || hint || label) + '">'
    + '<span class="zq-menu-label">' + esc(label) + '</span>'
    + (hint ? '<span class="zq-menu-hint">' + esc(hint) + '</span>' : '')
    + '<span class="zq-menu-mark">' + (checked ? icon('check') : '') + '</span></button>';
}
function toggleEffortMenu() {
  var menu = $('#zq-effort-menu'), btn = $('#zq-effort');
  if (wsMenuOpen && wsMenuOpen.menu === menu) { closeWorkspaceMenu(); return; }
  menu.innerHTML = AI_EFFORTS.map(function (e) {
    return '<button type="button" role="menuitemradio" class="zq-tier-item" data-effort="' + e + '" aria-checked="' + (e === aiEffort) + '" title="' + esc(AI_EFFORT_DESC[e]) + '">' + esc(e) + '</button>';
  }).join('');
  $all('[data-effort]', menu).forEach(function (b) {
    b.onclick = function () { chooseEffort(b.getAttribute('data-effort')); };
  });
  openWorkspaceMenu(menu, btn, '[aria-checked="true"]');
}
function applyEffort(effort) {
  paintEffort(effort);
  saveComposerPref('effort', effort);
}
function chooseEffort(effort) {
  closeWorkspaceMenu();
  applyEffort(effort);
}
// ── 上下文占用（第二百六十五轮；第二百六十九轮：按对话各存一份）──────────────
// 输入框下面那个圆圈：灰色部分占多少，就是上下文用了多少（照 Claude Code 网页版的上下文指示器）；
// 点一下向上拉起面板 —— 一条按类别分色的长条 + 每类的 token 数和占比。
// 数从后端来（GET /ai/context）：普通聊天它照真正发请求的那一套估；命令行 / 宿主报过的那份还成立时直接给那份。
// 每段对话一份，切到哪段取哪段；宿主刚交回的那份只做即时显示，下一次取数就被后端那份盖掉。
var CTX_RING = 43.98;   // 圆圈那一圈的周长（r = 7）：灰色那一段画多长
var ctxUsage = { byKey: {}, errorByKey: {}, localByKey: {}, localAskedAt: {} };
/** 本机对话在服务器上找不到时说的那句话。 */
var LOCAL_ONLY_REASON = '这段对话的记录只在这台电脑的项目文件夹里，服务器上没有它的存档。';
/**
 * 现在看的是哪一段对话：服务器上的对话按号；本机对话（记录只在这台电脑的文件夹里）按文件夹 + 会话 id；
 * 空白新对话还没有对话。
 */
function ctxKey() {
  if (state.transcriptOnly && state.localChatId) return 'local:' + folderKey(state.localChatFolder) + '\n' + state.localChatId;
  if (state.notebookId != null) return 'nb:' + state.notebookId;
  return 'default';
}
/** 问后端的那一句：带上页面选中的模型（没选就不带，后端用默认的）。 */
function contextUrl(query) {
  var modelSel = $('#zq-model');
  if (modelSel && modelSel.value) query.push('modelId=' + encodeURIComponent(modelSel.value));
  // 纯聊天（网页上没走代码模式）：不要拿上一次代码循环 / 命令行报的那份来画，那份工具表这一轮根本不带
  if (typeof codeModeOn === 'function' && !codeModeOn()) query.push('plain=1');
  return '/ai/context' + (query.length ? '?' + query.join('&') : '');
}
/**
 * 这段对话该问后端哪一句；null = 没有可问的（照实说原因，不拿别的对话的号去问）。
 * 本机对话要先找出它在服务器上对应哪一段 —— 见 localContextQuery。
 */
function ctxQuery(key) {
  if (key.indexOf('nb:') === 0) return contextUrl(['notebookId=' + encodeURIComponent(key.slice(3))]);
  if (key.indexOf('local:') === 0) return localContextQuery();
  // 空白新对话没有服务器上的会话。不带号去问会落到默认对话，圆圈画的是别的会话。
  return null;
}
/**
 * 本机对话在服务器上对应哪一段（用户 2026-12-07：本地有、服务器上也有的对话，面板却说「服务器上没有」）：
 *   app-<号>      → 那个号。应用里发起的会话，存档回它自己的对话；对话列表里那一行没有 clientSessionId，不能按那个字段找。
 *   app-default   → 默认对话（不带号）。
 *   命令行会话 id → 先在已加载的对话列表里按 clientSessionId 找；找不到再问 /api/harness/sessions
 *                   （列表可能是命令行存档之前加载的，命令行刚跑完的那段就不在里面）。
 * 都找不到才是真的「只在这台电脑」。
 */
async function localContextQuery() {
  var id = String(state.localChatId || '');
  var app = /^app-(\d+)$/.exec(id);
  var notebookId = null;
  if (app) notebookId = app[1];
  else if (id === 'app-default') notebookId = '';
  else {
    var row = (state.notebooks || []).find(function (nb) { return String(nb.clientSessionId || '') === id; });
    if (row) notebookId = String(row.id);
    else {
      try {
        var rows = await api.get('/harness/sessions');
        var hit = (Array.isArray(rows) ? rows : []).find(function (r) { return r && String(r.clientSessionId || '') === id; });
        if (hit && hit.notebookId != null) notebookId = String(hit.notebookId);
      } catch (e) { /* 问不到就当没有：下面照实说 */ }
    }
  }
  if (notebookId == null) return null;
  return contextUrl(notebookId === '' ? [] : ['notebookId=' + encodeURIComponent(notebookId)]);
}
function fmtCtxTokens(n) {
  var v = Math.max(0, Math.round(Number(n) || 0));
  if (v >= 1000000) return (v / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
  if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(v);
}
function fmtCtxPercent(part, whole) {
  if (!whole) return '0%';
  var p = (Math.max(0, part) / whole) * 100;
  if (p === 0) return '0%';
  if (p >= 99.95) return '100%';
  return p < 10 ? p.toFixed(1) + '%' : Math.round(p) + '%';
}
function ctxClass(key) { return 'is-' + String(key).replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); }); }

/**
 * 长条上每一类占多宽（千分之一）。填的总宽 = 占用比例；非零的类别至少一小段（千分之六，太窄了看不见），
 * 用得很少、宽不够分时只给最大的几类 —— 和命令行 /usage 的长条同一个分法。
 */
function ctxSegments(usage) {
  var W = 1000, MIN = 6;
  var cats = (usage.categories || []).map(function (c, i) {
    return { key: c.key, label: c.label, tokens: Math.max(0, Number(c.tokens) || 0), i: i };
  });
  var used = cats.reduce(function (n, c) { return n + c.tokens; }, 0);
  var win = Math.max(1, Number(usage.window) || 1);
  var filled = Math.min(W, Math.max(used > 0 ? 1 : 0, Math.round(used / win * W)));
  var order = cats.filter(function (c) { return c.tokens > 0; }).sort(function (a, b) { return b.tokens - a.tokens || a.i - b.i; });
  var width = {};
  cats.forEach(function (c) { width[c.key] = 0; });
  if (filled > 0 && order.length) {
    if (order.length * MIN >= filled) {
      order.slice(0, Math.max(1, Math.floor(filled / MIN))).forEach(function (c) { width[c.key] = MIN; });
    } else {
      var left = filled - order.length * MIN;
      order.forEach(function (c) {
        var add = Math.min(left, Math.max(0, Math.floor(c.tokens / win * W) - MIN));
        width[c.key] = MIN + add;
        left -= add;
      });
      var rest = order.map(function (c) { return { key: c.key, frac: (c.tokens / win * W) % 1 }; }).sort(function (a, b) { return b.frac - a.frac; });
      for (var i = 0; left > 0; i = (i + 1) % rest.length) { width[rest[i].key] += 1; left -= 1; }
    }
  }
  var sum = cats.reduce(function (n, c) { return n + width[c.key]; }, 0);
  return cats.map(function (c) { return { key: c.key, label: c.label, tokens: c.tokens, width: width[c.key] }; })
    .concat([{ key: 'free', label: '剩余空间', tokens: Math.max(0, win - used), width: Math.max(0, W - sum) }]);
}

/** 面板里的内容：标题 + 一条按类别分色的长条（svg，宽度是数据、颜色在样式表里）+ 每类一行；说明那一句没有就不画。 */
function contextPanelHtml(usage, note) {
  var segs = ctxSegments(usage);
  var known = !!usage.windowKnown, x = 0;
  var rects = segs.map(function (s) {
    var r = '<rect class="zq-ctx-seg ' + ctxClass(s.key) + '" x="' + x + '" width="' + s.width + '" height="8"/>';
    x += s.width;
    return r;
  }).join('');
  var sum = known
    ? fmtCtxTokens(usage.used) + ' / ' + fmtCtxTokens(usage.window) + ' · ' + fmtCtxPercent(usage.used, usage.window)
    : '约 ' + fmtCtxTokens(usage.used) + ' token';
  var rows = segs.map(function (s) {
    return '<li class="zq-ctx-row"><span class="zq-ctx-swatch ' + ctxClass(s.key) + '"></span><span class="zq-ctx-label">' + esc(s.label) + '</span>'
      + '<span class="zq-ctx-num">' + fmtCtxTokens(s.tokens) + '</span><span class="zq-ctx-pct">' + (known ? fmtCtxPercent(s.tokens, usage.window) : '') + '</span></li>';
  }).join('');
  return '<div class="zq-ctx-head"><span class="zq-ctx-title">上下文占用</span><span class="zq-ctx-sum">' + sum + '</span></div>'
    + '<svg class="zq-ctx-bar" viewBox="0 0 1000 8" preserveAspectRatio="none" role="img" aria-label="上下文占用：各类占比">' + rects + '</svg>'
    + '<ul class="zq-ctx-legend">' + rows + '</ul>'
    + (note ? '<p class="zq-ctx-note">' + esc(note) + '</p>' : '');
}

/** 圆圈和按钮上的字跟着现在这段对话的数据走；面板开着才重画里面的内容（ringOnly：只换圆圈和字，不动面板）。 */
function paintContextUsage(ringOnly) {
  var panel = $('#zq-ctx-panel'), name = $('#zq-ctx-name'), ring = $('#zq-ctx-ring');
  var key = ctxKey();
  // 本机对话：宿主算的那份优先（第二百六十九轮）—— 它读的是项目里那份会话记录，和命令行 /usage 同一个口径
  var usage = (key.indexOf('local:') === 0 && ctxUsage.localByKey[key]) || ctxUsage.byKey[key];
  var error = ctxUsage.errorByKey[key] || '';
  var ok = !!(usage && usage.available !== false);
  var known = ok && !!usage.windowKnown;
  if (name) name.textContent = ok ? (known ? fmtCtxPercent(usage.used, usage.window) : '约 ' + fmtCtxTokens(usage.used)) : '上下文';
  if (ring) {
    var used = ok && usage.window > 0 ? Math.min(1, Math.max(0, usage.used / usage.window)) : 0;
    ring.setAttribute('stroke-dasharray', (used * CTX_RING).toFixed(1) + ' ' + CTX_RING);
  }
  if (ringOnly || !panel || panel.hidden) return;
  // 面板里只有长条和图例（用户 2026-12-07：下面那一行说明全部去掉 —— 估算的、命令行存档的、谁报的，都不要）。
  // 取不到数、算不出来时照实说一句：那种情况下没有长条和图例，不说就是面板里一个空框。
  var note = error || (!ok ? ((usage && usage.reason) || '还没有可用的模型') : '');
  panel.innerHTML = ok && !error ? contextPanelHtml(usage, note) : '<p class="zq-ctx-note">' + esc(note) + '</p>';
}

/** 问后端要这段对话现在会带多少上下文（只读）。切走了就不画；取不到时留着这段对话上一次的数。 */
async function refreshContextUsage() {
  var key = ctxKey(), data = null, error = '';
  paintContextUsage(true);   // 圆圈和按钮上的字先换成这段对话的（不留着上一段的）；面板等数回来再画
  var query = await ctxQuery(key);
  if (ctxKey() !== key) return;   // 等的时候切走了：这份数不是现在这段对话的
  if (query) {
    try { data = await api.get(query); }
    catch (e) {
      // 本机对话：服务器上说那段对话不在了（删了 / 不是这个账号的）就是真的只在本机；别的错照实说
      if (key.indexOf('local:') === 0 && /不存在|无权限/.test(String((e && e.message) || ''))) {
        data = { available: false, reason: LOCAL_ONLY_REASON };
      } else {
        error = '算不出来：' + ((e && e.message) || '请求失败');
      }
    }
  } else {
    data = { available: false, reason: key.indexOf('local:') === 0 ? LOCAL_ONLY_REASON : '新对话：发出第一句之后才有上下文。' };
  }
  if (ctxKey() !== key) return;
  if (error) ctxUsage.errorByKey[key] = error;
  else { ctxUsage.byKey[key] = data || null; delete ctxUsage.errorByKey[key]; }
  paintContextUsage();
}

/**
 * 点圆圈：面板向上拉起（和档位、思考档位同一套开关：点别处、按 Esc 收起）。
 * 手里有这段对话的数就立刻画出来（用户 2026-12-07：点下去 50ms 内要有内容，不要每次都等拉取 + 重算），随后在后台再取一次新的。
 */
async function toggleContextPanel() {
  var panel = $('#zq-ctx-panel'), btn = $('#zq-ctx');
  if (!panel || !btn) return;
  if (wsMenuOpen && wsMenuOpen.menu === panel) { closeWorkspaceMenu(); return; }
  openWorkspaceMenu(panel, btn, '.zq-ctx-none');
  var key = ctxKey();
  if (ctxUsage.byKey[key] || ctxUsage.localByKey[key] || ctxUsage.errorByKey[key]) paintContextUsage();
  else panel.innerHTML = '<p class="zq-ctx-note">正在算…</p>';
  refreshContextUsage().catch(function () { /* 圆圈不更新而已 */ });
  askLocalContext(key).catch(function () { /* 问不到本机宿主就照服务器那份 */ });
}

/** 宿主（代码模式）跑完时交回的上下文占用：按对话记，别的对话的数不会画到这一段里；下一次取数后端会给权威的那份。 */
function rememberContextUsage(usage, key, source) {
  if (!usage || typeof usage !== 'object' || !Array.isArray(usage.categories)) return;
  var row = Object.assign({}, usage, { reportedBy: source || 'host' });
  if (source === 'desktop' && String(key).indexOf('local:') === 0) ctxUsage.localByKey[key] = row;
  else ctxUsage.byKey[key] = row;
  delete ctxUsage.errorByKey[key];
  paintContextUsage();
}

/**
 * 本机对话在应用里显示的占用：问本机宿主要（第二百六十九轮）—— 它读的是项目里那份会话记录，和命令行 /usage 同一个口径
 * （本地记录里的工具调用、结果、图片，服务器上数不到）。
 * 外壳旧（不认 context）、宿主正忙、这段会话只在服务器上有：都退回服务器那一份，不挡面板。
 */
async function askLocalContext(key) {
  if (!inDesktop() || !state.transcriptOnly || !state.localChatId || !state.localChatFolder) return;
  if (ctxUsage.localAskedAt[key] && Date.now() - ctxUsage.localAskedAt[key] < 3000) return;
  ctxUsage.localAskedAt[key] = Date.now();
  var modelSel = $('#zq-model');
  var token = await desktopCodeToken();
  if (!token) return;
  var runId = 'ctx-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  var reply = await localCall({ action: 'run', clientRunId: runId, folder: state.localChatFolder, message: '', history: [],
    sessionId: state.localChatId, model: modelSel && modelSel.value ? Number(modelSel.value) : null, effort: aiEffort,
    level: 'READ', userDecision: false, command: 'context', token: token });
  if (!reply || !reply.runId) return;
  var result = await waitLocal(reply.runId, {}, function () { return ctxKey() === key; }, 0, null);
  localCall({ action: 'ack', runId: reply.runId }).catch(function () {});
  if (ctxKey() !== key) return;
  if (result && result.contextUsage) rememberContextUsage(result.contextUsage, key, 'desktop');
}
function paintModelButton() {
  var sel = $('#zq-model'), name = $('#zq-model-name');
  if (!name || !sel) return;
  var opt = sel.options[sel.selectedIndex];
  var label = opt ? opt.textContent : '默认模型';
  name.textContent = label + ' · ' + aiEffort;
}
function paintOpenEffort(menu) {
  $all('.zq-effort-flyout [data-effort]', menu).forEach(function (b) {
    var on = b.getAttribute('data-effort') === aiEffort;
    b.setAttribute('aria-checked', String(on));
    var mark = b.querySelector('.zq-menu-mark');
    if (mark) mark.innerHTML = on ? icon('check') : '';
  });
  // 「思考档位」那一行右边写着当前这一档（Claude：「Effort   Max ›」）
  var value = menu.querySelector('.zq-effort-row .zq-menu-value');
  if (value) value.innerHTML = esc(aiEffort) + icon('chevron-right');
}
function toggleModelMenu() {
  var menu = $('#zq-model-menu'), btn = $('#zq-model-btn'), sel = $('#zq-model');
  if (!menu || !btn || !sel) return;
  if (wsMenuOpen && wsMenuOpen.menu === menu) { closeWorkspaceMenu(); return; }
  var current = sel.value;
  // 面板的样子照 Claude 的模型选择器（第二百九十九轮，用户 2026-12-12 给的参照）：
  //   标题（Claude：「Model · this session」）
  //   模型行：名字 + 一行说明，右边一个对勾（当前这个）
  //   一道分隔线
  //   「思考档位」那一行：右边写着当前这一档 + 箭头（点它才拉起档位面板）
  // 档位面板另浮一块，朝左展开、盖住模型菜单的左边一点点 —— 面板的位置不靠脚本写内联样式
  // （AiLookTest 也钉着那条：只许输入框按内容长高）。
  var rows = [];
  Array.prototype.forEach.call(sel.options, function (opt) {
    var hint = opt.getAttribute('data-model-name') || '';
    var on = opt.value === current;
    // 当前这一行最右边是 Claude 那个对勾（选中标记）
    var mark = '<span class="zq-menu-mark">' + (on ? icon('check') : '') + '</span>';
    rows.push('<button type="button" role="menuitemradio" class="zq-tier-item" data-model="' + esc(opt.value) + '" aria-checked="' + on + '" title="' + esc(hint || opt.textContent) + '">'
      + '<span class="zq-menu-label">' + esc(opt.textContent) + '</span>'
      + (hint ? '<span class="zq-menu-hint">' + esc(hint) + '</span>' : '')
      + mark + '</button>');
  });
  var effortRow = '<div class="zq-menu-sep"></div>'
    + '<button type="button" role="menuitem" class="zq-tier-item zq-effort-row" data-effort-open="1" aria-haspopup="menu" aria-expanded="false">'
    + '<span class="zq-menu-label">思考档位</span>'
    + '<span class="zq-menu-value">' + esc(aiEffort) + icon('chevron-right') + '</span></button>';
  var effortPanel = '<div class="zq-effort-flyout" hidden role="menu" aria-label="思考档位">'
    + '<div class="zq-effort-note">档位越高，想得越久、越慢，也更费 token。</div>'
    + AI_EFFORTS.map(function (e) {
      // 只写名字，每档做什么在悬停提示里（用户 2026-11-07：去掉档位下面的小字）
      return tierChoice('data-effort="' + e + '"', e, '', e === aiEffort, AI_EFFORT_DESC[e]);
    }).join('') + '</div>';
  menu.innerHTML = '<div class="zq-menu-head">模型 · 本次对话</div>'
    + '<div class="zq-model-list">' + rows.join('') + '</div>'
    + effortRow + effortPanel;
  $all('[data-model]', menu).forEach(function (b) {
    b.onclick = function (e) {
      e.stopPropagation();
      // 点的是右边「思考档位」那一小块：那是另一个控件，交给它自己处理
      var t = e.target;
      while (t && t !== menu) { if (t.getAttribute && t.getAttribute('data-effort-for') != null) return; t = t.parentNode; }
      sel.value = b.getAttribute('data-model');
      sel.dispatchEvent(new Event('change'));
      // 选完就收起来（用户 2026-12-11：第二次点同一个模型名字，面板要收起来 ——
      // 原来这里不收，面板一直挂在输入框右上角，还挡住发送键）
      closeWorkspaceMenu();
    };
  });
  $all('[data-effort-open]', menu).forEach(function (row) {
    row.onclick = function (e) {
      e.stopPropagation();
      var panel = menu.querySelector('.zq-effort-flyout');
      if (panel) panel.hidden = !panel.hidden;   // 再点一次收起来
      row.setAttribute('aria-expanded', String(!!(panel && !panel.hidden)));
      paintOpenEffort(menu);
    };
  });
  $all('.zq-effort-flyout [data-effort]', menu).forEach(function (b) {
    b.onclick = function (e) {
      e.stopPropagation();
      applyEffort(b.getAttribute('data-effort'));
      paintOpenEffort(menu);
    };
  });
  // 点开之后不自己收：选模型、选思考档位、点到外面都不关。再点一次模型按钮才关。
  openWorkspaceMenu(menu, btn, '[data-model][aria-checked="true"]', { persist: true });
}
async function loadAiModelSelect() {
  var sel = $('#zq-model'); if (!sel) return;
  sel.onchange = function () { saveComposerPref('model', sel.value); paintModelButton(); };
  try {
    var models = normalizeModelList(await api.get('/ai/models'));
    // 一个能用的模型都没有时不能再写「默认模型」—— 像是有一个；新用户发出第一句才看到一行红字（2026-10-03 走主流程）
    state.aiNoModel = !(models || []).length;
    sel.innerHTML = '<option value="">' + (state.aiNoModel ? '还没有可用的模型' : '默认模型') + '</option>' + (models || []).map(function (m) {
      var label = m.label || m.displayName || m.modelName;
      var hint = m.modelName && m.modelName !== label ? m.modelName : '';
      return '<option value="' + m.id + '"' + (hint ? ' data-model-name="' + esc(hint) + '"' : '') + '>' + esc(label) + '</option>';
    }).join('');
    // 记的那个被删了就回到默认（不去选一个不存在的项）；取列表失败走不到这里，记的不会被擦掉
    var want = String(composerPrefs().model || '');
    if ((models || []).some(function (m) { return String(m.id) === want; })) sel.value = want;
    paintModelButton();
    if (!(state.messages || []).length) renderAiMessages();
  } catch (e) { /* 保持默认项 */ }
}
// ───────────────────────── 输入框下面的选择到此为止
/**
 * 对话区空着的时候说点什么（2026-10-03 走主流程）：原来新用户进来是一片空白 —— 不知道有没有模型、能让它做什么。
 * 示例照着真能触发的说法写（出计划要「制定 / 生成」，写进知识库要「整理到知识库」），点一下填进输入框，不直接发。
 */
var AI_EXAMPLES = ['总结一下我上传的资料，列出要点', '根据这些资料，帮我制定下周的工作计划', '把刚才的结论整理到知识库里'];
function aiEmptyState() {
  if (state.transcriptOnly) {
    var note = state.transcriptMissing ? '这段记录里没有可显示的正文。' : '正在打开文件夹里的原文。';
    return '<div data-ai-empty class="zq-ai-empty">'
      + '<div class="zq-ai-empty-title">' + esc(state.localChatTitle || '这段对话') + '</div>'
      + note + '</div>';
  }
  if (state.aiNoModel) {
    return '<div data-ai-empty class="zq-ai-empty">'
      + '<div class="zq-ai-empty-title">先接上一个模型</div>'
      + '接上之后，直接说今天要做的事就行。'
      + '<div class="zq-ai-empty-actions"><a class="zq-btn" href="#settings/models">去配置模型</a></div></div>';
  }
  return '<div data-ai-empty class="zq-ai-empty">'
    + '<div class="zq-ai-empty-title">今天先做哪一件</div>'
    + '说一句就行。计划和写进知识库的改动，都会先给你看过再落地。'
    + '<div class="zq-ai-empty-actions is-examples">' + AI_EXAMPLES.map(function (t) {
      return '<button type="button" class="zq-btn-ghost" data-ai-example="' + esc(t) + '">' + esc(t) + '</button>';
    }).join('') + '</div></div>';
}
// ── 回答里的每一步（第一百二十七轮，用户要的：「像 codex 那样把思考 - run command - create - edit - ls 等等命令和结果按顺序列出来」）──
// 一步一行：图标 + 动作 + 对象 + 结果小结；有细节的（命令输出、diff、列表）是一个 <details>，点开看。
// 形状见 zhiqu-cli/src/steps.js 和后端的 TraceSteps。命令输出、文件内容、标题都是不可信的：一律 esc，样子全在样式表（.zq-trace*）。
var TRACE_ICON = {
  thinking: 'brain', list: 'folder', read: 'file', search: 'search', run: 'terminal', create: 'file-plus', edit: 'pencil', patch: 'pencil',
  delete: 'trash-2', web: 'globe', retrieve: 'book-open', tasks: 'list-checks', wiki: 'book-marked', plan: 'clipboard-check',
  memory: 'lightbulb', check: 'check', agent: 'users', todo: 'list-checks', steer: 'message-square', decision: 'message-square', other: 'sparkles'
};
var TRACE_SHOWN = 60;   // 一条回答默认列多少步；再多的折成「还有 N 步」，点开再看（上百步的一轮不把页面撑到几屏长）
function traceDuration(ms) {
  if (!(ms >= 0)) return '';
  if (ms < 1000) return '';
  var secs = Math.round(ms / 1000);
  return secs < 60 ? secs + ' 秒' : Math.floor(secs / 60) + ' 分 ' + (secs % 60) + ' 秒';
}
function traceDiffHtml(lines) {
  return '<div class="zq-mono zq-diff zq-trace-diff">' + lines.map(function (l) {
    var t = String(l);
    if (/^@@/.test(t)) return '<div class="zq-diff-gap">' + esc(t) + '</div>';
    var op = t.charAt(0) === '+' ? 'add' : t.charAt(0) === '-' ? 'del' : 'same';
    return '<div class="zq-diff-row" data-op="' + op + '"><span class="zq-diff-mark">' + esc(op === 'same' ? ' ' : t.charAt(0)) + '</span><span class="zq-diff-text">' + esc(t.slice(1)) + '</span></div>';
  }).join('') + '</div>';
}
function traceDetailHtml(s) {
  var d = s.detail || {};
  var out = '';
  if (d.command != null || d.output != null) {
    out += '<pre class="zq-mono zq-trace-out">';
    if (d.command) out += '<span class="zq-trace-cmd">$ ' + esc(d.command) + (d.cwd ? '  （在 ' + esc(d.cwd) + '）' : '') + '</span>\n';
    var text = String(d.output || '');
    if (d.omitted > 0 && d.splitAt > 0) {
      var lines = text.split('\n');
      text = lines.slice(0, d.splitAt).join('\n') + '\n… 中间省掉 ' + d.omitted + ' 行 …\n' + lines.slice(d.splitAt).join('\n');
    } else if (d.omitted > 0) {
      text += '\n… 后面省掉 ' + d.omitted + ' 行';
    }
    out += esc(text || '（没有输出）');
    if (d.exitCode != null) out += '\n<span class="zq-trace-exit" data-state="' + (d.exitCode === 0 ? 'ok' : 'bad') + '">退出码 ' + esc(d.exitCode) + '</span>';
    out += '</pre>';
  }
  if (Array.isArray(d.files)) {
    out += d.files.map(function (f) {
      var head = '<div class="zq-trace-file"><span class="zq-mono">' + esc(f.movedFrom ? f.movedFrom + ' → ' + f.path : f.path) + '</span>'
        + (f.creating ? '<span class="zq-trace-tag">新建</span>' : '')
        + '<span class="zq-trace-stat"><span data-op="add">+' + esc(f.added || 0) + '</span> <span data-op="del">-' + esc(f.removed || 0) + '</span></span></div>';
      var hunks = Array.isArray(f.hunks) ? f.hunks : [];
      return head + (hunks.length ? traceDiffHtml(hunks) : '') + (f.omitted > 0 ? '<div class="zq-trace-more">… 后面还有 ' + esc(f.omitted) + ' 行改动没列出</div>' : '');
    }).join('');
    if (d.omittedFiles > 0) out += '<div class="zq-trace-more">… 还有 ' + esc(d.omittedFiles) + ' 个文件没列出</div>';
    if (Array.isArray(d.deletes) && d.deletes.length) out += '<div class="zq-trace-more">删除：' + esc(d.deletes.join('、')) + '</div>';
  }
  if (Array.isArray(d.items) && d.items.length) {
    out += '<ul class="zq-trace-items">' + d.items.map(function (it) { return '<li class="zq-mono">' + esc(it) + '</li>'; }).join('') + '</ul>'
      + (d.omitted > 0 && d.command == null ? '<div class="zq-trace-more">… 还有 ' + esc(d.omitted) + ' 项</div>' : '');
  }
  if (d.text) {
    // 思考的原文（第一百二十八轮）：和「思考摘要」同一种样子，长的说省了多少
    out += '<div class="zq-trace-thinking">' + esc(d.text) + (d.omitted > 0 ? '\n… 后面还有 ' + esc(d.omitted) + ' 字没存' : '') + '</div>';
  }
  if (Array.isArray(d.todos) && d.todos.length) {
    out += '<ul class="zq-trace-items">' + d.todos.map(function (t) {
      return '<li data-todo="' + (t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'doing' : 'todo') + '">' + esc(t.content) + '</li>';
    }).join('') + '</ul>';
  }
  return out;
}
function todoItems(s) {
  var fromDetail = s && s.detail && Array.isArray(s.detail.todos) ? s.detail.todos : null;
  if (fromDetail && fromDetail.length) return fromDetail;
  return s && Array.isArray(s.todos) ? s.todos : [];
}
function todoVerb(status) {
  if (status === 'completed') return '做完了';
  if (status === 'in_progress') return '正在做';
  return '加了任务';
}
/** 清单的每一项直接排出来：动作是灰字，事情本身是正文。合着的步骤列表里也在，不用再点一次。 */
function todoRowsHtml(items) {
  return (items || []).map(function (t) {
    if (!t || !String(t.content || '').trim()) return '';
    var st = t.status === 'completed' ? 'done' : t.status === 'in_progress' ? 'doing' : 'todo';
    return '<div class="zq-status-row" data-todo="' + st + '"><span class="zq-status-verb">' + todoVerb(t.status) + '</span><span class="zq-status-name">' + esc(String(t.content)) + '</span></div>';
  }).join('');
}
function statusRowsHtml(content) {
  var text = String(content || '').trim();
  if (text.indexOf('还没写结论') < 0 || text.indexOf('说「继续」') < 0) return '';
  var parts = text.split(/\n\s*\n/).map(function (p) { return p.trim(); }).filter(Boolean);
  return '<div class="zq-status">' + parts.map(function (part) {
    var bits = part.split('`');
    var inner = '';
    for (var i = 0; i < bits.length; i++) {
      if (!bits[i]) continue;
      if (i % 2 === 1) inner += '<span class="zq-status-chip">' + esc(bits[i]) + '</span>';
      else inner += '<span class="zq-status-verb">' + esc(bits[i].trim()) + '</span>';
    }
    var hint = part.indexOf('说「继续」') === 0 ? ' is-hint' : '';
    return '<div class="zq-status-row' + hint + '">' + inner + '</div>';
  }).join('') + '</div>';
}
function traceStepHtml(s, key) {
  // 判断（第一百三十轮）：一行字，不是一个动作。点不开，不画细节，标题原样转义
  if (s.kind === 'note') return '<div class="zq-trace-note" data-kind="note">' + esc(s.title || '') + '</div>';
  if (s.kind === 'todo') {
    var items = todoItems(s);
    if (items.length) return '<div class="zq-status" data-kind="todo">' + todoRowsHtml(items) + '</div>';
  }
  var state0 = s.status === 'running' ? 'running' : s.status === 'error' ? 'bad' : 'ok';
  var kind = TRACE_ICON[s.kind] ? s.kind : 'other';
  var line = '<span class="zq-trace-icon">' + icon(TRACE_ICON[kind]) + '</span>'
    + '<span class="zq-trace-title">' + esc(s.title || '') + '</span>'
    // 你补充的那句话是一句话，不是文件名 / 命令：不用等宽字（第一百五十二轮）
    + (s.target ? '<span class="' + (s.kind === 'steer' ? '' : 'zq-mono ') + 'zq-trace-target">' + esc(s.target) + '</span>' : '')
    + (s.summary ? '<span class="zq-trace-summary">' + esc(s.summary) + '</span>' : '')
    + (traceDuration(s.ms) && s.kind !== 'thinking' ? '<span class="zq-trace-time">' + esc(traceDuration(s.ms)) + '</span>' : '');
  // 有细节才能点开：流式时细节在手上（s.detail），刷新后列表里只有一行一步（s.hasDetail），点开时再去拿（loadTraceDetail）
  var expandable = s.status !== 'running' && (s.hasDetail || (s.detail && (s.kind !== 'thinking' || s.detail.text)));
  if (!expandable) return '<div class="zq-trace-step" data-state="' + state0 + '" data-kind="' + kind + '"><div class="zq-trace-line">' + line + '</div></div>';
  var openKey = key + ':' + s.id;
  var open = Boolean(state.reasoningExpanded[openKey]);
  // 合着的不画细节（review：一条回答的输出和 diff 能有几百 KB，原来合着也整份塞进 DOM，深度思考时每个字重画一次）
  var detail = !open ? '' : s.detail ? traceDetailHtml(s) : '<div class="zq-trace-more">正在取…</div>';
  return '<details class="zq-trace-step" data-state="' + state0 + '" data-kind="' + kind + '" data-reason-key="' + esc(openKey) + '" data-trace-step="' + esc(s.id) + '"'
    + (open ? ' open' : '') + '><summary class="zq-trace-line">' + line + '</summary>'
    + '<div class="zq-trace-reveal"><div class="zq-trace-detail">' + detail + '</div></div></details>';
}
/**
 * 一条回答的步骤列表。key 是这条消息的键（展开状态记在 state.reasoningExpanded[key + ':' + 步骤 id]，
 * 和思考摘要同一套：全量重画时 renderAiMessages 先存再还原）。
 */
function traceActivitySummary(steps) {
  var list = steps || [];
  function files(kinds) {
    var seen = {};
    list.forEach(function (s) {
      if (kinds.indexOf(s.kind) < 0) return;
      var name = String(s.target || '').trim();
      if (name) seen[name] = 1;
    });
    return Object.keys(seen).length;
  }
  function times(kind) {
    var n = 0;
    list.forEach(function (s) { if (s.kind === kind) n += 1; });
    return n;
  }
  var parts = [];
  var edited = files(['create', 'edit', 'patch', 'delete']);
  var read = files(['read']);
  var looked = files(['list']);
  var searched = times('search');
  var ran = times('run');
  if (times('todo')) parts.push('更新了任务清单');
  if (edited) parts.push('改了 ' + edited + ' 个文件');
  if (read) parts.push('读了 ' + read + ' 个文件');
  if (looked) parts.push('看了 ' + looked + ' 处');
  if (searched) parts.push('搜了 ' + searched + ' 次');
  if (ran) parts.push('跑了 ' + ran + ' 条命令');
  if (parts.length) return parts.join('，');
  var thinking = times('thinking');
  if (thinking && list.every(function (s) { return s.kind === 'thinking' || s.kind === 'note' || s.kind === 'steer'; })) return '思考了';
  var work = list.filter(function (s) { return s.kind !== 'note' && s.kind !== 'steer'; }).length;
  return work ? '做了 ' + work + ' 步' : '';
}
function traceStepsHtml(trace, key) {
  var steps = (trace && trace.steps) || [];
  var allKey = key + ':all';
  var showAll = Boolean(state.reasoningExpanded[allKey]);
  var shown = showAll ? steps : steps.slice(0, TRACE_SHOWN);
  var hidden = steps.length - shown.length;
  var rows = shown.map(function (s) { return traceStepHtml(s, key); }).join('');
  var tail = '';
  if (hidden > 0) tail += '<button type="button" class="zq-trace-more" data-trace-all="' + esc(allKey) + '">还有 ' + esc(hidden) + ' 步，点开看全部</button>';
  if (trace && trace.dropped > 0) tail += '<div class="zq-trace-more">… 后面还有 ' + esc(trace.dropped) + ' 步没存</div>';
  return '<div class="zq-trace" data-trace-key="' + esc(key) + '">' + rows + tail + '</div>';
}
/** 刷新之后点开一步：这条回答的步骤（带细节）取一次，按 id 补进去再重画这一条。取不到就照实说 */
function loadTraceDetail(m, index) {
  if (!m || !m.id || m._traceLoading) return;
  m._traceLoading = true;
  api.get('/ai/messages/' + m.id + '/steps').then(function (full) {
    var byId = {};
    ((full && full.steps) || []).forEach(function (x) { byId[x.id] = x; });
    ((m.steps && m.steps.steps) || []).forEach(function (x) { if (byId[x.id] && byId[x.id].detail) x.detail = byId[x.id].detail; });
  }).catch(function () {
    ((m.steps && m.steps.steps) || []).forEach(function (x) { if (x.hasDetail && !x.detail) x.detail = { items: ['取不到这一步的细节，稍后再点一次'] }; });
  }).then(function () {
    m._traceLoading = false;
    if (!patchStreamingMessage(index)) renderAiMessages();
  });
}

/** SSE 的 trace.step：按 id 合进这条回答（同一步先 running、后 ok / error，位置不变） */
function mergeTraceStep(m, step) {
  if (!m || !step || step.id == null) return;
  m._activityPhase = 'trace';
  m._processing = '';
  m.steps = m.steps || { steps: [] };
  var list = m.steps.steps;
  for (var i = 0; i < list.length; i++) {
    if (list[i].id === step.id) { list[i] = step; return; }
  }
  list.push(step);
}

function artifactTypeLabel(type) {
  return ({
    CITATION: '资料引用',
    FAILED_SOURCE: '抓取失败',
    PLAN_DRAFT: '计划草稿',
    TASK_DRAFT: '任务草稿',
    ROUTINE_DRAFT: '例行计划草稿',
    WIKI_DRAFT: 'Wiki 草稿',
    MEMORY_DRAFT: '记忆草稿',
    CODE_DRAFT: '代码改动草稿',
    NOTE_DRAFT: '笔记草稿',
    GENERATED_FILES: '生成的文件'
  })[String(type || '').toUpperCase()] || '其他产物';
}

function artifactStatusLabel(status) {
  return ({
    DRAFT: '待确认',
    PENDING: '待确认',
    CONFIRMED: '已确认',
    READY: '已生成',
    DISCARDED: '已忽略',
    FAILED: '失败'
  })[String(status || '').toUpperCase()] || (status || '');
}

function normalizeArtifact(raw) {
  var source = raw && raw.artifact ? raw.artifact : (raw || {});
  return Object.assign({}, source, {
    id: source.id || source.artifactId || (raw && raw.artifactId),
    artifactType: source.artifactType || source.type || (raw && raw.artifactType),
    title: source.title || (raw && raw.title),
    status: source.status || (raw && raw.status)
  });
}

function artifactContent(artifact) {
  return artifact && artifact.content && typeof artifact.content === 'object' ? artifact.content : {};
}

function artifactTextPreview(artifact) {
  var content = artifactContent(artifact);
  var text = artifact.preview || content.preview || content.snippet || content.content || content.description || content.reason || content.error || '';
  text = String(text || '').replace(/\s+/g, ' ').trim();
  if (text.length > 190) text = text.slice(0, 187) + '…';
  return text;
}

function artifactItemTitles(artifact) {
  if (Array.isArray(artifact.itemTitles)) return artifact.itemTitles.map(String);
  var content = artifactContent(artifact), titles = [];
  ['tasks', 'routines', 'items', 'pages'].forEach(function (key) {
    if (!Array.isArray(content[key])) return;
    content[key].forEach(function (item) {
      var title = item && (item.title || item.name || item.content);
      if (title && titles.length < 8) titles.push(String(title));
    });
  });
  return titles;
}

function groupArtifacts(artifacts) {
  var output = [], citationGroups = Object.create(null);
  (artifacts || []).map(normalizeArtifact).forEach(function (artifact) {
    if (String(artifact.artifactType || '').toUpperCase() !== 'CITATION') {
      output.push(artifact);
      return;
    }
    var content = artifactContent(artifact);
    var sourceId = content.sourceId != null ? content.sourceId : artifact.sourceId;
    var sourceUrl = content.url || artifact.url;
    var key = sourceId != null ? 'source:' + sourceId
      : sourceUrl ? 'url:' + sourceUrl
        : 'title:' + (artifact.title || content.title || artifact.id);
    if (!citationGroups[key]) {
      citationGroups[key] = Object.assign({}, artifact, { _citationParts: [] });
      output.push(citationGroups[key]);
    }
    citationGroups[key]._citationParts.push(artifact);
  });
  return output;
}

function artifactDetailsHtml(artifact) {
  var type = String(artifact.artifactType || '').toUpperCase();
  if (type === 'CITATION') {
    var parts = artifact._citationParts || [artifact];
    return parts.map(function (part, index) {
      var content = artifactContent(part);
      var chunkIndex = content.chunkIndex != null ? content.chunkIndex : part.chunkIndex;
      var label = chunkIndex != null ? '片段 ' + (Number(chunkIndex) + 1) : '命中片段 ' + (index + 1);
      var snippet = content.content || content.snippet || part.preview || '暂无片段预览';
      return '<div class="zq-artifact-part"><strong>' + esc(label) + '</strong><span>' + esc(snippet) + '</span></div>';
    }).join('');
  }
  var content = artifactContent(artifact);
  var safeJson = Object.keys(content).length ? JSON.stringify(content, null, 2) : JSON.stringify({
    title: artifact.title || '',
    preview: artifact.preview || '',
    itemCount: artifact.itemCount || 0,
    itemTitles: artifact.itemTitles || []
  }, null, 2);
  return '<pre class="zq-artifact-json">' + esc(safeJson) + '</pre>';
}

// ── AI 计划草稿确认弹窗 ────────────────────────────────────────────────
// 计划不会自动进日历：AI 生成后先落成 DRAFT 产物，弹窗让用户 忽略/修改/确认，
// 只有「确认」才调 /ai/artifacts/{id}/confirm 真正写入任务与例行计划。
var PLAN_DRAFT_TYPES = ['PLAN_DRAFT', 'TASK_DRAFT', 'ROUTINE_DRAFT'];
var shownPlanModals = Object.create(null); // 已弹过的产物 id，避免同一草稿反复打扰
var activePlanModal = null;
var planModalQueue = [];
var planModalGeneration = 0;
var planModalNotebookId;

function clearPlanModalQueue() {
  var previous = activePlanModal;
  activePlanModal = null;
  planModalQueue = [];
  planModalGeneration++;
  planModalNotebookId = state.notebookId;
  if (previous && previous.handle) previous.handle.close();
}

function setAiNotebookId(id) {
  if (state.notebookId === id) return;
  state.notebookId = id;
  syncTurnUi();
  clearPlanModalQueue();
  paintContextUsage(true);   // 圆圈和按钮上的字立刻换成这段对话的（还没有数就空着），不留着上一段的
}
/** 空白新对话和只在本机的记录：没有服务器对话号。号本来就是空时也要重画，否则上一段的计划留在右侧。 */
function showUnscopedChat() {
  state.chatHasMore = false;
  state.chatLoadingMore = false;
  if (state.notebookId != null) setAiNotebookId(null);
  else { syncTurnUi(); clearPlanModalQueue(); }
}

function advancePlanModalQueue() {
  if (activePlanModal || planModalNotebookId !== state.notebookId) return null;
  while (planModalQueue.length) {
    var next = planModalQueue.shift();
    if (!isPlanDraft(next) || shownPlanModals[next.id]) continue;
    return openPlanConfirmModal(next) ? next : null;
  }
  return null;
}

function isPlanDraft(artifact) {
  var type = String(artifact.artifactType || '').toUpperCase();
  var status = String(artifact.status || '').toUpperCase();
  return PLAN_DRAFT_TYPES.indexOf(type) >= 0 && (status === 'DRAFT' || status === 'PENDING');
}

// 取出草稿里的条目副本；保留原始字段（象限/时长/提醒等），弹窗只覆盖用户改过的字段后原样回传
function planDraftItems(artifact) {
  var content = artifactContent(artifact);
  var type = String(artifact.artifactType || '').toUpperCase();
  var tasks = Array.isArray(content.tasks) ? content.tasks
    : Array.isArray(content.suggestedTasks) ? content.suggestedTasks : [];
  var routines = Array.isArray(content.routines) ? content.routines
    : Array.isArray(content.suggestedRoutines) ? content.suggestedRoutines : [];
  if (!tasks.length && type === 'TASK_DRAFT' && content.title) tasks = [content];
  if (!routines.length && type === 'ROUTINE_DRAFT' && content.title) routines = [content];
  var copy = function (item) { return Object.assign({}, item); };
  return { tasks: tasks.map(copy), routines: routines.map(copy) };
}

// SSE 的预览/重复事件和 GET 详情共用合并规则：不丢完整字段，不把已确认/忽略退回待确认。
function mergeAgentArtifact(current, incoming) {
  if (!current) return incoming;
  var terminal = ['CONFIRMED', 'DISCARDED', 'FAILED'];
  if (terminal.indexOf(String(current.status || '').toUpperCase()) >= 0
      && terminal.indexOf(String(incoming.status || '').toUpperCase()) < 0) return current;
  var merged = Object.assign({}, current, incoming);
  if (!incoming.content || typeof incoming.content !== 'object') merged.content = current.content;
  return merged;
}

function showFreshPlanDraft(artifacts) {
  if (planModalNotebookId !== state.notebookId) clearPlanModalQueue();
  var current = (artifacts || []).map(normalizeArtifact);
  // reload 或终态事件已撤销当前草稿时关闭旧确认框；其 onClose 不得继续旧队列。
  if (activePlanModal && !current.some(function (artifact) {
    return String(artifact.id) === String(activePlanModal.id) && isPlanDraft(artifact);
  })) clearPlanModalQueue();
  planModalQueue = current.filter(function (artifact) {
    if (artifact.id == null || !isPlanDraft(artifact) || shownPlanModals[artifact.id]) return false;
    var items = planDraftItems(artifact);
    return items.tasks.length || items.routines.length;
  });
  return advancePlanModalQueue();
}

// 刚生成了文件：产物那栏收着的话打开（用户得看得到）。手机上这栏是盖在对话上面的，不替他打开
function revealArtifactsPanel() {
  var panel = document.querySelector('[data-zq-collapse="right"]');
  if (!panel || !panel.classList.contains('zq-collapsed') || window.innerWidth <= 760) return;
  var opener = panel.querySelector('.zq-xbtn');
  if (opener) opener.click();
}

function receiveAgentArtifact(raw) {
  // 刷新后接回进行中的流时，第一条 artifact.created 可能先于 state 初始化到（第三百零一轮 F54）：
  // 原来 state.agentArtifacts 不是数组时 findIndex 抛 TypeError，整个接回悄悄退化成 2 秒轮询。
  if (!Array.isArray(state.agentArtifacts)) state.agentArtifacts = [];
  var incoming = normalizeArtifact(raw || {});
  if (!incoming || incoming.id == null) return null;
  var existingIndex = state.agentArtifacts.findIndex(function (item) {
    return String(normalizeArtifact(item).id) === String(incoming.id);
  });
  if (existingIndex >= 0) incoming = mergeAgentArtifact(state.agentArtifacts[existingIndex], incoming);
  if (existingIndex >= 0) state.agentArtifacts[existingIndex] = incoming;
  else state.agentArtifacts.push(incoming);
  state.agentArtifactRevision = (state.agentArtifactRevision || 0) + 1;
  renderArtifacts(state.agentArtifacts);
  showFreshPlanDraft(state.agentArtifacts);
  if (String(incoming.artifactType || '').toUpperCase() === 'GENERATED_FILES') revealArtifactsPanel();
  return incoming;
}

function planTaskMeta(item) {
  var bits = [];
  if (item.deadline) bits.push('截止 ' + item.deadline);
  if (item.startTime) bits.push('开始 ' + item.startTime);
  if (item.durationMinutes) bits.push(item.durationMinutes + ' 分钟');
  var q = item.quadrant || item.suggestedQuadrant;
  if (q) bits.push('第 ' + q + ' 象限');
  return bits.join(' · ');
}
function planRoutineMeta(item) {
  var bits = [];
  if (item.frequency) bits.push(freqLabel(item.frequency, item.daysOfWeek));
  if (item.preferredTime) bits.push(item.preferredTime);
  if (item.durationMinutes) bits.push(item.durationMinutes + ' 分钟');
  if (item.startDate) bits.push(item.startDate + (item.endDate ? ' → ' + item.endDate : ''));
  return bits.join(' · ');
}


// 记忆草稿：AI 从对话里挑出的长期事实，逐条勾选，确认后才并进长期记忆。
// 和计划草稿同一条纪律——不确认不落库；记忆更需要它，因为它会进后续每一轮的系统提示词。
var shownMemoryModals = Object.create(null);

function isMemoryDraft(artifact) {
  var status = String(artifact.status || '').toUpperCase();
  return String(artifact.artifactType || '').toUpperCase() === 'MEMORY_DRAFT'
    && (status === 'DRAFT' || status === 'PENDING');
}

function memoryDraftItems(artifact) {
  var content = artifactContent(artifact);
  var items = Array.isArray(content.items) ? content.items : [];
  // 第一百四十三轮起一行是加 / 改 / 作废（op）；老草稿只有 text，当成加
  return items.map(function (item) {
    return typeof item === 'string' ? { op: 'add', text: item } : Object.assign({ op: 'add' }, item);
  }).filter(function (item) { return item.op === 'invalidate' ? item.id != null : String(item.text || '').trim(); });
}

/** 一行草稿给人看的那句：改的写「旧 → 新」，作废的写「不再记」 */
function memoryRowHtml(item) {
  if (item.op === 'update') return '<span class="zq-plan-tag zq-mem-op">改</span>' + esc(String(item.oldText || ('#' + item.id))) + ' → ' + esc(String(item.text));
  if (item.op === 'invalidate') return '<span class="zq-plan-tag zq-mem-op">不再记</span><s>' + esc(String(item.oldText || ('#' + item.id))) + '</s>';
  return esc(String(item.text));
}

function openMemoryConfirmModal(artifact) {
  var items = memoryDraftItems(artifact);
  if (!items.length) return null;
  shownMemoryModals[artifact.id] = true;
  var picked = items.map(function () { return true; });
  var handle = openModal({ title: 'AI 想记住这些', width: 520, bodyHtml: '<div class="zq-plan-confirm"></div>' });
  var root = handle.body.querySelector('.zq-plan-confirm');

  function paint() {
    var html = '<p class="zq-plan-hint">以下内容会长期影响 AI 对你的了解，'
      + '<strong>确认后才会写入长期记忆</strong>。</p><div class="zq-plan-group">';
    items.forEach(function (item, i) {
      html += '<label class="zq-plan-row">'
        + '<input type="checkbox" data-pick="' + i + '"' + (picked[i] ? ' checked' : '') + '>'
        + '<div class="zq-plan-row-body"><div class="zq-plan-name">' + memoryRowHtml(item) + '</div></div>'
        + '</label>';
    });
    html += '</div><div class="zq-plan-actions">'
      + '<button class="zq-btn" data-mem="ignore">忽略</button>'
      + '<button class="zq-btn zq-btn-primary" data-mem="ok">确认写入</button></div>';
    root.innerHTML = html;
    $all('[data-pick]', root).forEach(function (box) {
      box.onchange = function () { picked[Number(box.dataset.pick)] = box.checked; };
    });
    $('[data-mem="ignore"]', root).onclick = function () {
      safe('忽略记忆草稿', async function () {
        await api.post('/ai/artifacts/' + artifact.id + '/discard', {});
        handle.close(); toast('已忽略'); await renderAgentPanels();
      });
    };
    $('[data-mem="ok"]', root).onclick = function () {
      var chosen = items.filter(function (_, i) { return picked[i]; });
      if (!chosen.length) { toast('请至少勾选一条，或点「忽略」'); return; }
      safe('确认记忆', async function () {
        await api.post('/ai/artifacts/' + artifact.id + '/confirm', { items: chosen });
        handle.close(); toast('已写入长期记忆'); await renderAgentPanels();
      });
    };
  }
  paint();
  return handle;
}

// ── 代码草稿：AI 改代码的产物，确认之前磁盘一个字节都没动 ─────────────────
//
// 与计划 / 记忆草稿同一条纪律，但确认的后果更重：写的是用户自己电脑上的源码。
// 所以弹窗展示的是 **diff**，不是整份新内容 —— 用户要能一眼看出改了哪几行。
var shownCodeModals = Object.create(null);

function isCodeDraft(artifact) {
  var status = String(artifact.status || '').toUpperCase();
  return String(artifact.artifactType || '').toUpperCase() === 'CODE_DRAFT'
    && (status === 'DRAFT' || status === 'PENDING');
}

function codeDraftDesktop(artifact) {
  var content = artifactContent(artifact);
  return !!(content && content.desktop);
}
function codeDraftFolder(artifact) {
  var content = artifactContent(artifact);
  return content && content.folder ? String(content.folder) : '';
}
function codeDraftFiles(artifact) {
  var content = artifactContent(artifact);
  var files = Array.isArray(content.files) ? content.files : [];
  return files.filter(function (f) { return f && f.path; }).map(function (f) {
    return { path: String(f.path), content: String(f.content == null ? '' : f.content),
             baseline: f.baseline, creating: !!f.creating,
             newDirectories: Array.isArray(f.newDirectories) ? f.newDirectories.map(String) : [] };
  });
}

/**
 * 逐行 diff（最长公共子序列）。
 *
 * <p>行数乘积超过 LCS_BUDGET 就不算了 —— O(n·m) 的表在大文件上会把浏览器卡死，
 * 而「卡死」比「没有 diff」糟糕得多。这时退回整份替换视图，并明说退回了。
 */
var LCS_BUDGET = 2000 * 2000;

function diffLines(oldText, newText) {
  var a = String(oldText == null ? '' : oldText).split('\n');
  var b = String(newText == null ? '' : newText).split('\n');
  if (a.length * b.length > LCS_BUDGET) return null;
  var m = a.length, n = b.length;
  var table = [];
  for (var i = 0; i <= m; i++) table.push(new Int32Array(n + 1));
  for (var i2 = m - 1; i2 >= 0; i2--) {
    for (var j2 = n - 1; j2 >= 0; j2--) {
      table[i2][j2] = a[i2] === b[j2] ? table[i2 + 1][j2 + 1] + 1
        : Math.max(table[i2 + 1][j2], table[i2][j2 + 1]);
    }
  }
  var out = [], i3 = 0, j3 = 0;
  while (i3 < m && j3 < n) {
    if (a[i3] === b[j3]) { out.push([' ', a[i3]]); i3++; j3++; }
    else if (table[i3 + 1][j3] >= table[i3][j3 + 1]) { out.push(['-', a[i3]]); i3++; }
    else { out.push(['+', b[j3]]); j3++; }
  }
  while (i3 < m) { out.push(['-', a[i3++]]); }
  while (j3 < n) { out.push(['+', b[j3++]]); }
  return out;
}

/** 只显示改动附近的行，中间大段未改动的折起来 —— 否则一个长文件里几行改动根本找不到。 */
function diffHtml(rows) {
  if (!rows) {
    return '<div class="zq-diff-note">'
      + '文件太大，没有逐行比对（那会把浏览器卡住）。请确认后自行用 git 查看改动。</div>';
  }
  var CONTEXT = 3;
  var keep = rows.map(function () { return false; });
  rows.forEach(function (r, i) {
    if (r[0] === ' ') return;
    for (var k = Math.max(0, i - CONTEXT); k <= Math.min(rows.length - 1, i + CONTEXT); k++) keep[k] = true;
  });
  var html = '', skipped = 0;
  // 颜色在样式表（.zq-diff-row[data-op]：新增 --zq-q2、删除 --zq-bad，底色是同色 12%）
  var op = { '+': 'add', '-': 'del', ' ': 'same' };
  rows.forEach(function (r, i) {
    if (!keep[i]) { skipped++; return; }
    if (skipped) {
      html += '<div class="zq-diff-gap">⋯ 省略 ' + skipped + ' 行未改动 ⋯</div>';
      skipped = 0;
    }
    html += '<div class="zq-diff-row" data-op="' + op[r[0]] + '"><span class="zq-diff-mark">' + r[0] + '</span>'
      + '<span class="zq-diff-text">' + esc(r[1]) + '</span></div>';
  });
  if (skipped) {
    html += '<div class="zq-diff-gap">⋯ 省略 ' + skipped + ' 行未改动 ⋯</div>';
  }
  return '<div class="zq-mono zq-diff">' + (html || '<div class="zq-diff-note">没有差异</div>') + '</div>';
}

function openCodeConfirmModal(artifact) {
  var files = codeDraftFiles(artifact);
  if (!files.length) return null;
  shownCodeModals[artifact.id] = true;
  var picked = files.map(function () { return true; });
  var handle = openModal({ title: 'AI 想改这些文件', width: 760, bodyHtml: '<div class="zq-plan-confirm"></div>' });
  var root = handle.body.querySelector('.zq-plan-confirm');
  root.innerHTML = '<p class="zq-plan-hint">正在读取文件当前内容…</p>';

  // 先把每个文件<b>现在</b>的内容取回来再比 —— diff 要比的是「磁盘上现在是什么」，
  // 不是模型当时读到的那份。中间用户可能已经自己改过了，那种情况确认时会被基线挡住，
  // 但在弹窗里就该让他看见。
  var onDesktop = codeDraftDesktop(artifact);
  var desktopFolder = codeDraftFolder(artifact);
  Promise.all(files.map(function (f) {
    if (f.creating) return Promise.resolve('');
    if (onDesktop) {
      if (!inDesktop()) return Promise.resolve(null);
      return localCall({ action: 'read', folder: desktopFolder, path: f.path })
        .then(function (r) { return r && r.absent ? '' : (r && r.content != null ? r.content : ''); })
        .catch(function () { return null; });
    }
    return api.get('/workspace/file?path=' + encodeURIComponent(f.path))
      .then(function (r) { return r && r.content != null ? r.content : ''; })
      .catch(function () { return null; });   // 读不到就标出来，而不是当成空文件
  })).then(function (currents) {
    if (onDesktop && !inDesktop()) {
      root.innerHTML = '<p class="zq-plan-hint">这些改动要在桌面应用里确认，才会写进你电脑上的项目。</p>';
      return;
    }
    function paint() {
      var html = '<p class="zq-plan-hint">这些改动<strong>还没有写进磁盘</strong>。'
        + '看过 diff、点「确认写入」之后才会落盘。</p>';
      files.forEach(function (f, i) {
        var current = currents[i];
        var unreadable = current === null;
        html += '<div class="zq-plan-group is-code">'
          + '<label class="zq-plan-row">'
          + '<input type="checkbox" data-pick="' + i + '"' + (picked[i] ? ' checked' : '') + '>'
          + '<div class="zq-plan-row-body"><div class="zq-plan-name zq-mono">' + esc(f.path)
          + (f.creating ? '<span class="zq-plan-tag">新建</span>' : '')
          + (f.newDirectories.length ? '<span class="zq-plan-tag">连同新建目录 '
              + esc(f.newDirectories.join('、')) + '</span>' : '')
          + (unreadable ? '<span class="zq-plan-tag" data-state="bad">读不到当前内容</span>' : '')
          + '</div></div></label>'
          + (unreadable ? '' : diffHtml(diffLines(current, f.content)))
          + '</div>';
      });
      html += '<div class="zq-plan-actions">'
        + '<button class="zq-btn" data-code="ignore">忽略</button>'
        + '<button class="zq-btn zq-btn-primary" data-code="ok">确认写入</button></div>';
      root.innerHTML = html;
      $all('[data-pick]', root).forEach(function (box) {
        box.onchange = function () { picked[Number(box.dataset.pick)] = box.checked; };
      });
      $('[data-code="ignore"]', root).onclick = function () {
        safe('忽略代码草稿', async function () {
          await api.post('/ai/artifacts/' + artifact.id + '/discard', {});
          handle.close(); toast('已忽略'); await renderAgentPanels();
        });
      };
      $('[data-code="ok"]', root).onclick = function () {
        var chosen = files.filter(function (_, i) { return picked[i]; }).map(function (f) { return { path: f.path }; });
        if (!chosen.length) { toast('请至少勾选一个文件，或点「忽略」'); return; }
        safe('写入代码改动', async function () {
          if (onDesktop) {
            if (!inDesktop()) { toast('要在桌面应用里确认，才会写进你的电脑', 'error'); return; }
            var full = files.filter(function (_, i) { return picked[i]; }).map(function (f) {
              return { path: f.path, content: f.content, baseline: f.baseline || 'ABSENT' };
            });
            await localCall({ action: 'apply', folder: desktopFolder, files: full });
          }
          await api.post('/ai/artifacts/' + artifact.id + '/confirm', onDesktop ? { files: chosen, desktopApplied: true } : { files: chosen });
          handle.close(); toast('已写入 ' + chosen.length + ' 个文件'); await renderAgentPanels();
        });
      };
    }
    paint();
  });
  return handle;
}

function openPlanConfirmModal(artifact) {
  var data = planDraftItems(artifact);
  if (!data.tasks.length && !data.routines.length) return null;
  if (planModalNotebookId !== state.notebookId) clearPlanModalQueue();
  if (activePlanModal) {
    if (String(activePlanModal.id) === String(artifact.id)) return activePlanModal.handle;
    if (!planModalQueue.some(function (item) { return String(item.id) === String(artifact.id); })) planModalQueue.unshift(artifact);
    return null;
  }
  shownPlanModals[artifact.id] = true;
  var editing = false;
  var picked = {
    tasks: data.tasks.map(function () { return true; }),
    routines: data.routines.map(function () { return true; })
  };
  var entry = { id: artifact.id, notebookId: state.notebookId, generation: planModalGeneration, handle: null };
  activePlanModal = entry;
  var handle = openModal({ title: 'AI 生成的计划', width: 640, bodyHtml: '<div class="zq-plan-confirm"></div>',
    onClose: function () {
      if (activePlanModal !== entry) return;
      activePlanModal = null;
      if (entry.generation === planModalGeneration && entry.notebookId === state.notebookId) advancePlanModalQueue();
      else clearPlanModalQueue();
    }
  });
  entry.handle = handle;
  var root = handle.body.querySelector('.zq-plan-confirm');

  function rowHtml(kind, item, index, metaFn) {
    var whenValue = kind === 'tasks'
      ? (item.deadline || item.startTime || '')
      : (item.preferredTime || '');
    var inner = editing
      ? '<input class="zq-plan-title" data-kind="' + kind + '" data-i="' + index + '" value="' + esc(String(item.title || '')) + '">'
        + '<input class="zq-plan-when" data-kind="' + kind + '" data-i="' + index + '" value="' + esc(String(whenValue)) + '"'
        + ' placeholder="' + (kind === 'tasks' ? '截止时间，如 2026-07-15 23:59:59' : '时间，如 08:00') + '">'
      : '<div class="zq-plan-name">' + esc(String(item.title || '未命名')) + '</div>'
        + (metaFn(item) ? '<div class="zq-plan-meta">' + esc(metaFn(item)) + '</div>' : '');
    return '<label class="zq-plan-row">'
      + '<input type="checkbox" data-pick="' + kind + '" data-i="' + index + '"' + (picked[kind][index] ? ' checked' : '') + '>'
      + '<div class="zq-plan-row-body">' + inner + '</div></label>';
  }

  function paint() {
    var html = '<p class="zq-plan-hint">' + (editing
      ? '勾选要写入的条目，并可直接修改标题与时间。'
      : 'AI 建议了以下安排，<strong>确认后才会写入你的日历</strong>。') + '</p>';
    if (data.tasks.length) {
      html += '<div class="zq-plan-group"><h4>任务 · ' + data.tasks.length + '</h4>'
        + data.tasks.map(function (t, i) { return rowHtml('tasks', t, i, planTaskMeta); }).join('') + '</div>';
    }
    if (data.routines.length) {
      html += '<div class="zq-plan-group"><h4>例行计划 · ' + data.routines.length + '</h4>'
        + data.routines.map(function (r, i) { return rowHtml('routines', r, i, planRoutineMeta); }).join('') + '</div>';
    }
    html += '<div class="zq-plan-actions">'
      + '<button type="button" class="zq-btn-ghost" data-plan="ignore">忽略</button>'
      + '<button type="button" data-plan="edit">' + (editing ? '完成修改' : '修改') + '</button>'
      + '<button type="button" class="zq-btn-primary" data-plan="ok">确认写入</button>'
      + '</div>';
    root.innerHTML = html;
    wire();
  }

  function wire() {
    $all('[data-pick]', root).forEach(function (cb) {
      cb.onchange = function () { picked[cb.dataset.pick][Number(cb.dataset.i)] = cb.checked; };
    });
    $all('.zq-plan-title', root).forEach(function (inp) {
      inp.oninput = function () { data[inp.dataset.kind][Number(inp.dataset.i)].title = inp.value; };
    });
    $all('.zq-plan-when', root).forEach(function (inp) {
      inp.oninput = function () {
        var item = data[inp.dataset.kind][Number(inp.dataset.i)];
        if (inp.dataset.kind !== 'tasks') { item.preferredTime = inp.value; return; }
        // 原来用哪个字段表达时间，就改回哪个，避免把 startTime 计划误写成 deadline
        if (!item.deadline && item.startTime) item.startTime = inp.value; else item.deadline = inp.value;
      };
    });
    $('[data-plan="edit"]', root).onclick = function () { editing = !editing; paint(); };
    $('[data-plan="ignore"]', root).onclick = function () {
      safe('忽略计划', async function () {
        await api.post('/ai/artifacts/' + artifact.id + '/discard', {});
        handle.close(); toast('已忽略该计划'); await renderAgentPanels();
      });
    };
    $('[data-plan="ok"]', root).onclick = function () {
      var tasks = data.tasks.filter(function (_, i) { return picked.tasks[i]; });
      var routines = data.routines.filter(function (_, i) { return picked.routines[i]; });
      if (!tasks.length && !routines.length) { toast('请至少勾选一项，或点「忽略」'); return; }
      safe('确认计划', async function () {
        // 始终回传当前条目（可能已勾选/编辑过），后端据此覆盖草稿再落库
        await api.post('/ai/artifacts/' + artifact.id + '/confirm', { tasks: tasks, routines: routines });
        handle.close(); toast('已写入日历'); await renderAgentPanels();
      });
    };
  }
  paint();
  return handle;
}

var CONFIRMABLE_TYPES = ['PLAN_DRAFT', 'TASK_DRAFT', 'ROUTINE_DRAFT', 'WIKI_DRAFT', 'NOTE_DRAFT', 'MEMORY_DRAFT', 'CODE_DRAFT'];

/**
 * 产物卡片上的「查看并确认 / 确认」「忽略」。确认框只自动弹一次，关掉以后就靠这里再打开 ——
 * 代码草稿原来不在这份清单里：确认框一关（点到遮罩、按 Esc），不刷新页面就没处确认（第九十二轮在真浏览器里点出来的）。
 */
// ───────────────────────── 生成的文件（第一百一十六轮）─────────────────────────
// 用户：「可以生成文件到artifact」。内容是模型和命令写的，不能信：下载走 attachment，预览不在本站的页面里跑 ——
// HTML 关在没有同源权限的 iframe 里（拿不到这个页面的登录令牌），图片走 <img>（SVG 里的脚本不跑），别的都当纯文本。
var GEN_IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
var GEN_TEXT_PREVIEW_BYTES = 200 * 1024;

function genExtension(path) {
  var name = String(path || '').split('/').pop();
  var dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}
function genPreviewKind(path) {
  var ext = genExtension(path);
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  return GEN_IMAGE_TYPES[ext] ? 'image' : 'text';
}
function humanSize(bytes) {
  var n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}
function generatedFilesHtml(artifact) {
  var files = artifactContent(artifact).files;
  if (!Array.isArray(files) || !files.length) return '';
  return '<ul class="zq-gen-files">' + files.map(function (f) {
    var path = String(f.path || '');
    var stored = f.id != null;
    var ids = ' data-gen-artifact="' + esc(f.artifactId != null ? f.artifactId : artifact.id) + '" data-gen-file="' + esc(f.id) + '" data-gen-path="' + esc(path) + '"';
    return '<li class="zq-gen-file">' + icon('file')
      + '<span class="zq-gen-name" title="' + esc(path) + '">' + esc(path) + '</span>'
      + '<span class="zq-gen-size zq-num">' + esc(humanSize(f.size)) + '</span>'
      + (stored
        ? '<button type="button" class="zq-gen-act" data-gen-view="1"' + ids + '>预览</button>'
          + '<button type="button" class="zq-gen-act" data-gen-down="1"' + ids + '>下载</button>'
        : '<em class="zq-gen-skip" title="' + esc(f.skipped || '') + '">没存：' + esc(f.skipped || '') + '</em>')
      + '</li>';
  }).join('') + '</ul>';
}
function fileFace(path) {
  var ext = genExtension(path);
  var table = {
    pptx: ['演示文稿', 'PPTX', 'ppt', 'file'], ppt: ['演示文稿', 'PPT', 'ppt', 'file'],
    docx: ['文档', 'DOCX', 'doc', 'file'], doc: ['文档', 'DOC', 'doc', 'file'], pdf: ['文档', 'PDF', 'pdf', 'file'],
    xlsx: ['表格', 'XLSX', 'sheet', 'file'], xls: ['表格', 'XLS', 'sheet', 'file'], csv: ['表格', 'CSV', 'sheet', 'file'],
    png: ['图片', 'PNG', 'img', 'image'], jpg: ['图片', 'JPG', 'img', 'image'], jpeg: ['图片', 'JPG', 'img', 'image'],
    webp: ['图片', 'WEBP', 'img', 'image'], gif: ['图片', 'GIF', 'img', 'image'], svg: ['图片', 'SVG', 'img', 'image'],
    md: ['文本', 'MD', 'text', 'file-text'], txt: ['文本', 'TXT', 'text', 'file-text'],
    json: ['文本', 'JSON', 'code', 'file-code'], xml: ['文本', 'XML', 'code', 'file-code'],
    html: ['文本', 'HTML', 'code', 'file-code'], css: ['文本', 'CSS', 'code', 'file-code'],
    js: ['代码', 'JS', 'code', 'file-code'], jsx: ['代码', 'JSX', 'code', 'file-code'],
    ts: ['代码', 'TS', 'code', 'file-code'], tsx: ['代码', 'TSX', 'code', 'file-code'],
    py: ['代码', 'PY', 'code', 'file-code'], java: ['代码', 'JAVA', 'code', 'file-code'],
    ics: ['日历', 'ICS', 'cal', 'calendar']
  };
  var row = table[ext] || ['文件', (ext || 'FILE').toUpperCase(), 'file', 'file'];
  return { kind: row[0], ext: row[1], badge: row[2], icon: row[3] };
}
function fileTitle(path) {
  var name = String(path || '').split('/').pop();
  var dot = name.lastIndexOf('.');
  var base = dot > 0 ? name.slice(0, dot) : name;
  return (base || name || '文件').replace(/_+/g, ' ');
}
/** 回答末尾的文件卡片，照 Claude：一张横条，类型在第二行，整组下面一个「全部下载」。 */
function chatTurnFilesHtml(files) {
  if (!Array.isArray(files) || !files.length) return '';
  var stored = 0;
  var cards = files.map(function (f) {
    var path = String(f.path || '');
    var face = fileFace(path);
    var ready = f.id != null;
    if (ready) stored++;
    var ids = ready
      ? ' data-gen-down="1" data-gen-artifact="' + esc(f.artifactId) + '" data-gen-file="' + esc(f.id) + '" data-gen-path="' + esc(path) + '"'
      : '';
    var sub = ready ? (face.kind + ' · ' + face.ext) : ('没存：' + (f.skipped || ''));
    return '<button type="button" class="zq-file-card"' + (ready ? '' : ' disabled') + ids + '>'
      + '<span class="zq-file-badge" data-kind="' + face.badge + '">' + icon(face.icon || 'file') + '</span>'
      + '<span class="zq-file-card-text"><span class="zq-file-card-name">' + esc(fileTitle(path)) + '</span>'
      + '<span class="zq-file-card-kind">' + esc(sub) + '</span></span>'
      + (ready ? '<span class="zq-file-card-down" aria-hidden="true">' + icon('download') + '</span>' : '')
      + '</button>';
  }).join('');
  var all = stored
    ? '<button type="button" class="zq-file-download-all" data-gen-all="1">' + icon('download') + '<span>全部下载</span></button>'
    : '';
  return '<div class="zq-chat-files">' + cards + all + '</div>';
}
/**
 * 手里的文件和产物是哪一段对话的（第二百三十九轮）。用户：「这个产物为什么会出现在别的对话里」——
 * 切到文件夹里的对话、命令行的记录时不重新取，上一段取回来的文件还在内存里，最后一条回答的兜底就把它们挂上了。
 * 不是当前这一段的，一律不显示。
 */
function filesBelongHere() {
  // 两边都空时 String(null)===String(null)，空白对话会把上一段留下的文件认成自己的
  if (state.transcriptOnly || state.notebookId == null || state.filesOf == null) return false;
  return String(state.filesOf) === String(state.notebookId);
}
function allTurnFiles() {
  var list = [];
  var seen = {};
  if (!filesBelongHere()) return list;
  function add(f, artifactId, sourceMessageId) {
    if (!f || !f.path) return;
    var key = f.id != null ? 'id:' + f.id : 'path:' + f.path + ':' + (f.skipped || '');
    if (seen[key]) return;
    seen[key] = true;
    list.push({
      id: f.id,
      artifactId: f.artifactId != null ? f.artifactId : artifactId,
      path: f.path,
      size: f.size,
      skipped: f.skipped,
      sourceMessageId: f.sourceMessageId != null ? f.sourceMessageId : sourceMessageId
    });
  }
  (state.generatedFiles || []).forEach(function (f) { add(f); });
  (state.agentArtifacts || []).forEach(function (a) {
    if (String(a.artifactType || '').toUpperCase() !== 'GENERATED_FILES') return;
    var rows = artifactContent(a).files;
    if (!Array.isArray(rows)) return;
    rows.forEach(function (f) { add(f, a.id, a.sourceMessageId); });
  });
  return list;
}
function filesForTurn(m, i) {
  if (!m || m.role === 'user' || String(m.status || '').toUpperCase() === 'STREAMING') return [];
  var files = allTurnFiles();
  if (!files.length || !state.messages) return [];
  var userId = null;
  for (var k = i - 1; k >= 0; k--) {
    var prev = state.messages[k];
    if (prev && prev.role === 'user') { userId = prev.id; break; }
  }
  if (userId != null) {
    var matched = files.filter(function (f) { return String(f.sourceMessageId) === String(userId); });
    if (matched.length) return matched;
  }
  var last = -1;
  for (var j = state.messages.length - 1; j >= 0; j--) {
    var row = state.messages[j];
    if (row && row.role !== 'user' && String(row.status || '').toUpperCase() !== 'STREAMING') { last = j; break; }
  }
  if (i !== last) return [];
  // 只有「没有来源号的旧文件」才挂到最新一条回答下。有来源号但那条用户消息已经不在最近 50 条里的，
  // 属于更早的轮次，挂到最新回答下面会让人以为是这一轮生成的（第三百零一轮 F55）；它们在右侧「之前生成的文件」里。
  return files.filter(function (f) {
    return f.sourceMessageId == null;
  });
}
// 这段对话之前生成的文件：面板只显示最近一轮的产物，不单独列的话换一轮、刷新之后就点不到了。这一轮卡片上已有的路径不重复
function earlierGeneratedFiles(files, artifacts) {
  var shown = {};
  (artifacts || []).forEach(function (a) {
    if (String(a.artifactType || '').toUpperCase() !== 'GENERATED_FILES') return;
    var rows = artifactContent(a).files;
    if (Array.isArray(rows)) rows.forEach(function (f) { shown[f.path] = true; });
  });
  return (files || []).filter(function (f) { return !shown[f.path]; });
}
/** 右侧文件栏，照 Claude 的 Content：两列方块，名字在上，类型在左下。资料引用不进这里。 */
function sideFileGridHtml(files) {
  if (!files || !files.length) return '';
  return '<div class="zq-src-grid">' + files.map(function (f) {
    var path = String(f.path || '');
    var face = fileFace(path);
    var ready = f.id != null;
    var ids = ready
      ? ' data-gen-down="1" data-gen-artifact="' + esc(f.artifactId) + '" data-gen-file="' + esc(f.id) + '" data-gen-path="' + esc(path) + '"'
      : ' disabled';
    return '<button type="button" class="zq-src-tile"' + ids + ' title="' + esc(path) + '">'
      + '<span class="zq-src-title">' + esc(fileTitle(path) || path) + '</span>'
      + '<span class="zq-src-type">' + esc(face.ext) + '</span></button>';
  }).join('') + '</div>';
}
function earlierFilesCard(files) {
  return sideFileGridHtml(files);
}
/** 生成的文件并进右侧那一列，和上传的资料同一张格子，不再单独铺一排横卡片。 */
function attachSideFiles(files) {
  var host = document.getElementById('zq-sources');
  if (!host) return;
  host.querySelectorAll('[data-side-file]').forEach(function (node) { node.remove(); });
  var rows = files || [];
  if (!rows.length) {
    if (!host.querySelector('.zq-src-tile') && !host.querySelector('.zq-ai-source-empty')) host.innerHTML = sourceEmpty();
    return;
  }
  var note = host.querySelector('.zq-ai-source-empty');
  if (note) note.remove();
  var grid = host.querySelector('.zq-src-grid');
  if (!grid) {
    grid = document.createElement('div');
    grid.className = 'zq-src-grid';
    host.appendChild(grid);
  }
  var holder = document.createElement('div');
  holder.innerHTML = sideFileGridHtml(rows);
  holder.querySelectorAll('.zq-src-tile').forEach(function (tile) {
    tile.setAttribute('data-side-file', '1');
    grid.appendChild(tile);
  });
  bindGeneratedFileActions(host);
}
function panelArtifactCards(artifacts) {
  return (artifacts || []).filter(function (artifact) {
    var type = String(artifact.artifactType || '').toUpperCase();
    return type !== 'CITATION' && type !== 'FAILED_SOURCE' && type !== 'GENERATED_FILES';
  });
}
function saveBlobAs(blob, filename) {
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url; a.download = filename || 'file';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
}
function downloadGeneratedFile(artifactId, fileId) {
  return safe('下载文件', async function () {
    var got = await api.download('/ai/artifacts/' + artifactId + '/files/' + fileId);
    saveBlobAs(got.blob, got.filename);
  });
}
function bindSentFiles(host) {
  if (!host) return;
  $all('[data-sent-file]', host).forEach(function (b) {
    b.onclick = function () { openSentFile(b.getAttribute('data-sent-file'), b.getAttribute('data-sent-title'), b.getAttribute('data-sent-type')); };
  });
}
async function openSentFile(id, title, type) {
  if (!state.notebookId || id == null || id === '') return;
  var previewUrl = '';
  var handle = openModal({
    title: title || '文件',
    width: 520,
    bodyHtml: '<p class="zq-sent-view-note">正在打开…</p>',
    onClose: function () { if (previewUrl) { try { URL.revokeObjectURL(previewUrl); } catch (e) {} } }
  });
  try {
    var headers = {};
    if (token()) headers.Authorization = 'Bearer ' + token();
    var res = await fetch(API + '/ai/notebooks/' + state.notebookId + '/sources/' + encodeURIComponent(id) + '/download', { headers: headers, credentials: 'same-origin' });
    var cd = res.headers.get('Content-Disposition') || '';
    var ct = res.headers.get('Content-Type') || '';
    if (!res.ok || (!/attachment/i.test(cd) && ct.indexOf('application/json') >= 0)) {
      var j = null;
      try { j = await res.json(); } catch (e) {}
      throw new Error((j && j.message) || '打不开这份文件');
    }
    var blob = await res.blob();
    var kind = String(type || '').toUpperCase();
    handle.body.textContent = '';
    if (kind === 'IMAGE' || ct.indexOf('image/') === 0) {
      previewUrl = URL.createObjectURL(blob);
      var img = document.createElement('img');
      img.className = 'zq-sent-view-img';
      img.alt = title || '';
      img.src = previewUrl;
      handle.body.appendChild(img);
    } else if (kind === 'PDF' || ct.indexOf('pdf') >= 0) {
      previewUrl = URL.createObjectURL(blob);
      var frame = document.createElement('iframe');
      frame.className = 'zq-sent-view-frame';
      frame.title = title || '文件';
      frame.src = previewUrl;
      handle.body.appendChild(frame);
    } else {
      var text = await blob.text();
      var pre = document.createElement('pre');
      pre.className = 'zq-sent-view-text';
      pre.textContent = text.length > 20000 ? text.slice(0, 20000) + '\n…' : text;
      handle.body.appendChild(pre);
    }
  } catch (e) {
    handle.body.textContent = '';
    var note = document.createElement('p');
    note.className = 'zq-sent-view-note';
    note.textContent = (e && e.message) || '打不开这份文件';
    handle.body.appendChild(note);
  }
}
function bindGeneratedFileActions(host) {
  if (!host) return;
  $all('[data-gen-view]', host).forEach(function (b) {
    b.onclick = function (e) { if (e.stopPropagation) e.stopPropagation(); previewGeneratedFile(b.dataset.genArtifact, b.dataset.genFile, b.dataset.genPath); };
  });
  $all('[data-gen-down]', host).forEach(function (b) {
    b.onclick = function () { downloadGeneratedFile(b.dataset.genArtifact, b.dataset.genFile); };
  });
  $all('[data-gen-all]', host).forEach(function (b) {
    b.onclick = function () {
      var box = b.closest ? b.closest('.zq-chat-files') : null;
      var buttons = $all('[data-gen-down]', box || host);
      buttons.forEach(function (one) { downloadGeneratedFile(one.dataset.genArtifact, one.dataset.genFile); });
    };
  });
}
// 有 NUL 就是二进制：当文本显示只是一屏乱码
function looksBinary(bytes) {
  var n = Math.min(bytes.length, 8192);
  for (var i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}
function genPreviewNode(kind, path, blob, bytes) {
  if (kind === 'image') {
    var img = document.createElement('img');
    img.className = 'zq-gen-image'; img.alt = path;
    // 类型照扩展名给，不信文件自己说的：一个写成 .png 的 HTML 在 <img> 里只是一张坏图
    img.src = URL.createObjectURL(new Blob([blob], { type: GEN_IMAGE_TYPES[genExtension(path)] }));
    return img;
  }
  var box = document.createElement(kind === 'text' ? 'pre' : 'div');
  if (looksBinary(bytes)) {
    box.className = 'zq-gen-note';
    box.textContent = '这个文件不是文本，不能预览，下载之后打开。';
    return box;
  }
  var clipped = bytes.length > GEN_TEXT_PREVIEW_BYTES;
  var text = new TextDecoder('utf-8').decode(clipped ? bytes.subarray(0, GEN_TEXT_PREVIEW_BYTES) : bytes);
  if (kind === 'html') {
    var frame = document.createElement('iframe');
    frame.className = 'zq-gen-frame';
    frame.setAttribute('sandbox', 'allow-scripts');   // 没有 allow-same-origin：脚本能跑，但它是个陌生的来源
    frame.title = path;
    frame.srcdoc = text;
    return frame;
  }
  if (kind === 'markdown') {
    box.className = 'zq-gen-markdown';
    box.innerHTML = renderMarkdown(text);
    return box;
  }
  box.className = 'zq-gen-text';
  box.textContent = clipped ? text + '\n…（太长，只预览开头，下载看全部）' : text;
  return box;
}
function previewGeneratedFile(artifactId, fileId, path) {
  return safe('预览文件', async function () {
    var got = await api.download('/ai/artifacts/' + artifactId + '/files/' + fileId);
    var bytes = new Uint8Array(await got.blob.arrayBuffer());
    var node = genPreviewNode(genPreviewKind(path), path, got.blob, bytes);
    openModal({
      title: path, width: 'min(880px, 94vw)', bodyNode: node,
      onClose: function () { if (node.tagName === 'IMG') URL.revokeObjectURL(node.src); }
    });
  });
}

function artifactActionsHtml(artifact) {
  var type = String(artifact.artifactType || '').toUpperCase();
  var status = String(artifact.status || '').toUpperCase();
  if (CONFIRMABLE_TYPES.indexOf(type) < 0 || (status !== 'DRAFT' && status !== 'PENDING')) return '';
  return '<div class="zq-artifact-actions">'
    // 计划、记忆、代码草稿：走弹窗（可逐条勾选 / 看 diff），点这里可随时再打开
    + ((isPlanDraft(artifact) || isMemoryDraft(artifact) || isCodeDraft(artifact))
      ? '<button data-art-view="' + artifact.id + '">查看并确认</button>'
      : '<button data-art-ok="' + artifact.id + '">确认</button>')
    + '<button data-art-no="' + artifact.id + '" class="zq-btn-ghost">忽略</button></div>';
}

function renderArtifacts(artifacts) {
  var host = $('#zq-artifacts'); if (!host) return;
  var grouped = groupArtifacts(artifacts);
  var cards = panelArtifactCards(grouped);
  var generatedNow = [];
  grouped.forEach(function (artifact) {
    if (String(artifact.artifactType || '').toUpperCase() !== 'GENERATED_FILES') return;
    var rows = artifactContent(artifact).files;
    if (!Array.isArray(rows)) return;
    rows.forEach(function (f) {
      if (!f || !f.path) return;
      generatedNow.push(Object.assign({ artifactId: f.artifactId != null ? f.artifactId : artifact.id }, f));
    });
  });
  var sideFiles = generatedNow.concat(filesBelongHere() ? earlierGeneratedFiles(state.generatedFiles, grouped) : []);
  state.sideFiles = sideFiles;
  state.sideFileCount = sideFiles.length;
  attachSideFiles(sideFiles);
  var productsHead = document.getElementById('zq-products-head');
  if (productsHead) productsHead.hidden = cards.length === 0;
  host.innerHTML = cards.length ? cards.map(function (artifact) {
    var type = String(artifact.artifactType || '').toUpperCase();
    var status = String(artifact.status || '').toUpperCase();
    var content = artifactContent(artifact);
    var parts = artifact._citationParts || [];
    var hitCount = parts.length || Number(artifact.hitCount || 0);
    var sourceType = content.sourceType || artifact.sourceType || '';
    var sourceInfo = type === 'CITATION'
      ? ((sourceType ? srcTypeInfo(sourceType)[0] + ' · ' : '') + (hitCount || 1) + ' 个命中片段')
      : '';
    var titles = artifactItemTitles(artifact);
    var itemCount = Number(artifact.itemCount || titles.length || 0);
    var draftInfo = itemCount ? itemCount + ' 个项目' : '';
    var meta = sourceInfo || draftInfo;
    var preview = artifactTextPreview(parts[0] || artifact);
    var url = content.url || artifact.url || '';
    var title = artifact.title || content.title || artifactTypeLabel(type);
    var titleHtml = /^https?:\/\//i.test(url)
      ? '<a class="zq-artifact-link" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(title) + '</a>'
      : esc(title);
    var itemHtml = titles.length ? '<ul class="zq-artifact-items">' + titles.slice(0, 5).map(function (item) { return '<li>' + esc(item) + '</li>'; }).join('') + '</ul>' : '';
    return '<article class="zq-artifact-card">'
      + '<div class="zq-artifact-head"><span>' + esc(artifactTypeLabel(type)) + '</span><em>' + esc(artifactStatusLabel(status)) + '</em></div>'
      + '<div class="zq-artifact-title">' + titleHtml + '</div>'
      + (meta ? '<div class="zq-artifact-meta">' + esc(meta) + '</div>' : '')
      + (preview ? '<p class="zq-artifact-preview">' + esc(preview) + '</p>' : '')
      + itemHtml
      + '<details class="zq-artifact-details"><summary>展开详情</summary>' + artifactDetailsHtml(artifact) + '</details>'
      + artifactActionsHtml(artifact)
      + '</article>';
  }).join('') : '';
  $all('[data-art-view]', host).forEach(function (b) {
    b.onclick = function () {
      var target = grouped.filter(function (a) { return String(a.id) === String(b.dataset.artView); })[0];
      if (target) {
        if (isCodeDraft(target)) openCodeConfirmModal(target);
        else if (isMemoryDraft(target)) openMemoryConfirmModal(target);
        else openPlanConfirmModal(target);
      }
    };
  });
  bindGeneratedFileActions(host);
  $all('[data-art-ok]', host).forEach(function (b) { b.onclick = function () { safe('确认产物', async function () { await api.post('/ai/artifacts/' + b.dataset.artOk + '/confirm', {}); toast('已确认'); await renderAgentPanels(); }); }; });
  $all('[data-art-no]', host).forEach(function (b) { b.onclick = function () { safe('忽略产物', async function () { await api.post('/ai/artifacts/' + b.dataset.artNo + '/discard', {}); toast('已忽略'); await renderAgentPanels(); }); }; });
}
async function renderAgentPanels() {
  if (!$('#zq-artifacts')) return;
  var nbId = state.notebookId;
  var revision = state.agentArtifactRevision || 0;
  if (nbId == null) {
    state.generatedFiles = [];
    state.filesOf = null;
    state.sideFiles = [];
    state.sideFileCount = 0;
    renderArtifacts([]);
    return;
  }
  var runs = await safe('执行轨迹', function () { return api.get('/ai/agent-runs?notebookId=' + nbId); });
  var latest = runs && runs.length ? runs[0] : null;
  var detail = latest ? await safe('执行详情', function () { return api.get('/ai/agent-runs/' + latest.id); }) : null;
  var generated = await safe('生成的文件', function () { return api.get('/ai/generated-files?notebookId=' + nbId); });
  if (nbId !== state.notebookId || revision !== (state.agentArtifactRevision || 0)) return;
  state.generatedFiles = Array.isArray(generated) ? generated : [];
  state.filesOf = nbId;
  // 请求开始后若收到了新 SSE 产物，旧快照不能盖回去或弹出上一轮草稿。
  var active = currentTurn(), pending = runningTurn();
  var artifacts = (detail && (detail.artifacts || detail.artifactList)) || [];
  artifacts = artifacts.map(function (raw) {
    var incoming = normalizeArtifact(raw);
    var current = (state.agentArtifacts || []).find(function (item) { return String(item.id) === String(incoming.id); });
    return mergeAgentArtifact(current, incoming);
  });
  // 上一轮还没确认/忽略的草稿要留在产物栏（第三百零一轮 F53）：下面只取最新一轮 run 的 artifacts，
  // 用户刚发出下一句时上一轮的 DRAFT 就不在这个列表里了，卡片消失、之后再也点不到确认或忽略。
  var previous = state.agentArtifacts || [];
  var combined = artifacts.slice();
  previous.forEach(function (item) {
    if (String(item && item.status || '').toUpperCase() !== 'DRAFT') return;
    if (item.notebookId != null && String(item.notebookId) !== String(nbId)) return;
    if (!combined.some(function (x) { return String(x.id) === String(item.id); })) combined.push(item);
  });
  state.agentArtifacts = combined;
  renderArtifacts(combined);
  // 新生成的计划草稿主动弹窗：右侧产物卡片容易被忽略，而计划要用户确认后才写入日历，
  // 不弹的话用户会以为"什么都没发生"。每个草稿只弹一次，之后可从卡片「查看并确认」重开。
  showFreshPlanDraft(artifacts);
  var freshMemory = groupArtifacts(artifacts).filter(function (a) {
    return isMemoryDraft(a) && !shownMemoryModals[a.id];
  })[0];
  if (freshMemory) openMemoryConfirmModal(freshMemory);
  var freshCode = groupArtifacts(artifacts).filter(function (a) {
    return isCodeDraft(a) && !shownCodeModals[a.id];
  })[0];
  if (freshCode) openCodeConfirmModal(freshCode);
  if (historyLoaded()) renderAiMessages({ keepScroll: true });
}
var CHAT_PAGE_SIZE = 50;
var messageLoadRevision = 0;
async function loadAiMessages() {
  var revision = ++messageLoadRevision;
  // 聊天记录按 notebook 隔离:后端会话 key = notebook-{id},切换 notebook 时重新拉取
  var nbId = state.notebookId;
  // 空白新对话、只在本机的记录都没有这段服务器会话。不带号去问会落到默认对话，
  // 回来时两边都是 null，旧回包也对得上，别的会话就画进来了。
  if (nbId == null || state.transcriptOnly) {
    if (!state.transcriptOnly) {
      state.messages = mergeRunningMessages([]);
      state.historyOf = { notebookId: null };
      state.chatHasMore = false;
      syncTurnUi();
      renderAiMessages();
      refreshContextUsage().catch(function () { /* 圆圈不更新而已 */ });
    }
    return;
  }
  if (!state.messages.length) {
    state.messages = mergeRunningMessages([]);
    if (state.messages.length) renderAiMessages(); // 本机中途消息先显示，不等云端返回上次的存档
  }
  var list = await api.get('/ai/messages?limit=' + CHAT_PAGE_SIZE + '&notebookId=' + nbId);
  if (nbId !== state.notebookId || revision !== messageLoadRevision) return; // 同会话重载也只认最新请求，旧回包不能盖掉存档后的终态
  state.messages = mergeRunningMessages(list);
  syncTurnUi();
  var active = currentTurn(), pending = runningTurn();
  renderSendQueue();
  state.historyOf = { notebookId: nbId };   // 这个 notebook 的记录到手了 —— 此后空着才是真的空（见 historyLoaded）
  // 拿满一页 = 可能还有更早的。这是个上界判断，不是精确值：
  // 正好整页而其实没有更早的时候，用户点一次会拿到空列表，按钮随即消失。
  // 换成精确值要么多查一次、要么改响应形状（现在是裸数组，前端其它地方都按数组读）。
  state.chatHasMore = state.messages.length >= CHAT_PAGE_SIZE;
  renderAiMessages();
  watchStreamingMessages();
  restorePendingSend();
  // 上一轮还在服务端跑着的话，接上（第一百三十三轮）
  reattachRunningTurn().catch(function () { /* 接不上就算了，轮询还在 */ });
  pumpSendQueue();
  // 圆圈上的灰段跟着这段对话走（第二百六十五轮）：打开、切换对话时取一次；取不到不影响聊天
  refreshContextUsage().catch(function () { /* 圆圈不更新而已 */ });
}

/**
 * 「我发了、但没看到它进列表」的那一条（第一百三十二轮）。
 *
 * <p>用户：发出去一条，点进管理后台再回来，消息不见了，只剩输入框里的字；再发一次说「上一轮还没完」。
 * 根因是这一轮在浏览器里被导航打断，请求根本没到服务器（或者到了但没存），而页面只在内存里记着它。
 *
 * <p>现在发送时在 sessionStorage 留一个记号，正常收到 userMessageId 就清掉。回到页面时如果记号还在、
 * 而服务器那边又找不到这句话，就把它放回输入框并说清楚 —— 总比「字没了、也没有任何解释」强。
 */
var PENDING_SEND_KEY = 'zq.ai.pending';
function pendingStorageKey(nb) {
  return PENDING_SEND_KEY + '.' + String(state.user && state.user.id != null ? state.user.id : 'anonymous') + '.' + turnKey(nb);
}
function markPendingSend(text) {
  try { sessionStorage.setItem(pendingStorageKey(state.notebookId), JSON.stringify({ nb: state.notebookId, text: text, at: Date.now() })); } catch (e) { /* 隐私模式 */ }
}
function clearPendingSend(nb) {
  if (nb === undefined) nb = state.notebookId;
  try { sessionStorage.removeItem(pendingStorageKey(nb)); } catch (e) { /* 同上 */ }
}
function restorePendingSend() {
  var raw = null;
  try {
    raw = sessionStorage.getItem(pendingStorageKey(state.notebookId));
    if (!raw) {
      var legacy = JSON.parse(sessionStorage.getItem(PENDING_SEND_KEY) || 'null');
      if (legacy && legacy.nb === state.notebookId) {
        raw = JSON.stringify(legacy);
        sessionStorage.removeItem(PENDING_SEND_KEY);
      }
    }
  } catch (e) { return; }
  if (!raw) return;
  var mark;
  try { mark = JSON.parse(raw); } catch (e) { clearPendingSend(); return; }
  clearPendingSend();
  if (!mark || mark.nb !== state.notebookId) return;
  if (Date.now() - Number(mark.at || 0) > 10 * 60 * 1000) return;   // 十分钟前的不管了
  var already = (state.messages || []).some(function (m) {
    return m.role === 'user' && String(m.content || '').trim() === String(mark.text || '').trim();
  });
  var inp = $('#zq-draft');
  if (already) {
    // 原页面没等到确认就离开：库里已经有这句话，不能又当未发送草稿塞回来。
    drafts.clearIf(chatDraftKey(), mark.text);
    if (inp && inp.value.trim() === String(mark.text || '').trim()) {
      inp.value = ''; setDraftHeight(inp, DRAFT_BASE_HEIGHT); paintSlash();
    }
    return;
  }
  if (inp && !inp.value.trim()) {
    inp.value = mark.text;
    if (typeof growDraft === 'function') growDraft();
    if (typeof paintSlash === 'function') paintSlash();
  }
  toast('上一条没发出去（这一页中途被切走过），已经放回输入框');
}

/**
 * 刷新之后接住「还在生成」的那条消息。
 *
 * 后端在流开始时就建好了 assistant 消息行（status=STREAMING），并在生成过程中
 * 阶段性把已生成的正文写进 content（见 AiMessageMapper.flushStreamingContent）。
 * 所以刷新后能看到已经生成的部分 —— 但这一页没有 SSE 连接了，剩下的部分不会自己出现。
 * 这里补一个轻量轮询，直到它进入终态。
 *
 * 三个边界：
 * - 本标签页正在发送时不轮询（SSE 在跑，轮询只会和它抢着改同一批消息）。
 * - 切换了 notebook 就停：那是另一个会话，拉回来的消息会覆盖当前窗口。
 * - 有上限。后端进程若在生成中途被杀，这条消息会永远停在 STREAMING，
 *   没有上限的话这个页面会一直轮询到关闭为止。上限与 SSE 的
 *   STREAM_TIMEOUT_MS 一致 —— 超过它，那条流无论如何都已经不在了。
 */
var STREAM_POLL_INTERVAL_MS = 2000;
// 第一百三十六轮：代码循环不再限时，4 小时 = 后端 STREAM_TIMEOUT_MS。7200 × 2s = 4h
var STREAM_POLL_MAX_ATTEMPTS = 7200;
function stopStreamWatch() {
  if (state.streamPollTimer) { clearTimeout(state.streamPollTimer); state.streamPollTimer = null; }
}
function watchStreamingMessages(attempt) {
  stopStreamWatch();
  if (state.aiSending) return;   // 当前会话正在流，SSE 会负责更新
  // 没有对话号时去问，问到的是默认对话，轮询会把别的会话写进空白页或本机记录
  if (state.notebookId == null || state.transcriptOnly) return;
  var pending = (state.messages || []).some(function (m) {
    return String(m.status || '').toUpperCase() === 'STREAMING';
  });
  if (!pending) return;
  var tries = attempt || 0;
  if (tries >= STREAM_POLL_MAX_ATTEMPTS) return;
  var watchedNb = state.notebookId;
  state.streamPollTimer = setTimeout(function () {
    state.streamPollTimer = null;
    if (state.aiSending || watchedNb !== state.notebookId) return;
    var nbId = state.notebookId, revision = ++messageLoadRevision;
    api.get('/ai/messages?limit=50&notebookId=' + nbId)
      .then(function (list) {
        if (watchedNb !== state.notebookId || state.aiSending || revision !== messageLoadRevision) return;
        state.messages = mergeRunningMessages(list);
        renderAiMessages({ keepScroll: !state.chatFollow });
        watchStreamingMessages(tries + 1);
        if (!state.messages.some(function (m) { return m.status === 'STREAMING'; })) {
          clearRunningTurn(watchedNb);
          renderAgentPanels().catch(function () {});
          pumpSendQueue();
        }
      })
      .catch(function () { watchStreamingMessages(tries + 1); });
  }, STREAM_POLL_INTERVAL_MS);
}
// 历史坏数据修复：早期流式链路会丢弃纯换行增量，整条消息被压成一行。
// 只对"记号多、换行几乎为零"的消息做启发式回填换行，健康消息原样返回。
function reflowFlatMarkdown(text) {
  var s = String(text || '');
  var newlines = (s.match(/\n/g) || []).length;
  var headingHits = (s.match(/#{2,4}/g) || []).length;
  if (newlines >= 3 || s.length < 120 || (headingHits < 2 && !/\|\s*:?-{3,}/.test(s))) return s;
  return s
    .replace(/\|\s+\|/g, '|\n|')
    .replace(/\s*(#{2,6})\s*/g, '\n\n$1 ')
    .replace(/(#{2,6}[^|\n]*?)\s+\|/g, '$1\n\n|')
    .replace(/([^|:\-\n])(-{3,})(?!-)(?!\s*\|)/g, '$1\n\n---\n\n')
    .replace(/([。：；！？])\s*\|/g, '$1\n|')
    .replace(/([^\n\d-])- (?=\S)/g, '$1\n- ')
    .replace(/([。；！？])\s*(\d+)[.、]\s+(?=\S)/g, '$1\n$2. ');
}
/**
 * 距底多少像素以内算「还在底部」。
 *
 * 取 48 而不是 0：行高 1.65 的正文一行约 22px，留两行的余量 ——
 * 用户手指刚离开、或浏览器因图片/公式渲染微调了一下高度，都不该被判成「他翻上去了」。
 */
var CHAT_BOTTOM_SLACK_PX = 48;
function chatAtBottom(host) {
  return host.scrollHeight - host.scrollTop - host.clientHeight <= CHAT_BOTTOM_SLACK_PX;
}
/**
 * 聊天区的滚动策略。
 *
 * 此前是无条件 `host.scrollTop = host.scrollHeight` —— 流式期间每个 token 都重渲染一次，
 * 于是用户只要想往上翻看前面说了什么，就会被立刻拽回底部，一个字也读不完。
 *
 * 现在：用户在底部才跟随；他一旦往上翻，就停在原地，并冒出一个「↓ 新内容」按钮，
 * 点它（或自己滑回底部）恢复跟随。发送新消息时无条件回到底部 —— 那是他自己的动作。
 */
function applyChatScroll(host, prevScroll, keepScroll) {
  if (keepScroll || !state.chatFollow) {
    host.scrollTop = prevScroll;
  } else {
    host.scrollTop = host.scrollHeight;
  }
  var jump = $('#zq-chat-jump');
  if (jump) jump.hidden = state.chatFollow;
}
/**
 * 绑滚动监听与「↓ 新内容」按钮。
 *
 * 两者各有各的 guard，而不是共用一个：按钮在首次渲染时万一还不在 DOM 里，
 * 共用 guard 会让它<b>永远</b>绑不上 —— 监听已经标记成「绑过了」，后面再也不进来。
 * 这类「一个 guard 罩住两件事」的写法，失效的那件事不会有任何迹象。
 */
function bindChatScroll(host) {
  if (host.dataset.zqScrollBound !== '1') {
    host.dataset.zqScrollBound = '1';
    host.addEventListener('scroll', function () {
      if (host.querySelector('[data-trace-animating]')) return;
      var atBottom = chatAtBottom(host);
      if (atBottom === state.chatFollow) return;
      state.chatFollow = atBottom;
      var jump = $('#zq-chat-jump');
      if (jump) jump.hidden = atBottom;
    }, { passive: true });
  }
  var jump = $('#zq-chat-jump');
  if (jump && jump.dataset.zqBound !== '1') {
    jump.dataset.zqBound = '1';
    jump.onclick = function () {
      state.chatFollow = true;
      host.scrollTop = host.scrollHeight;
      jump.hidden = true;
    };
  }
}
/**
 * 一条消息的气泡内容（思考摘要 + 正文）。
 *
 * <p>抽出来是为了让<b>全量渲染</b>与<b>流式增量补丁</b>共用同一份生成逻辑 ——
 * 两处各写一份的话，Markdown / 数学公式 / 「仍在生成」尾巴的处理迟早会分叉，
 * 而分叉只在流式时可见，最难被发现。
 */
function messageBodyHtml(m, i) {
  /** 「> 过程：a · b · c …共 N 步」在结尾：拆出正文和步数（不是这个样子就 null） */
  // 头一步要像命令行旧版 describeCall 写的那几种（第一百二十八轮 review）：模型正常的回答里也可能有一段「> 过程：先求导…」，
  // 原来见到就把它和后面的整段藏掉、换成「做了 N 步」。认不出的旧存档宁可照原样显示（之前就是这样），也不能吞掉正文
  var LEGACY_FIRST_STEP = /^(?:列出 |读取 |搜索「|写入 |追加到 |修改 |打补丁 |删除 |运行 |后台运行 |看 \S+ 的输出|停掉 |找 MCP 工具「|提交计划|派(?:干活的|只读探索的)?子 agent：|等子 agent |给 \S+ 交代：|更新任务清单|目标状态：|查知识库|列出知识库的页面|读知识库「|生成知识库草稿「|生成计划草稿|读你的任务|把任务 #|读长期记忆|生成长期记忆草稿|MCP \S)/;
  function splitLegacyProcess(content) {
    var text = String(content || '');
    var at = text.lastIndexOf('\n\n> 过程：');
    if (at < 0) return null;
    var tail = text.slice(at + 7);
    if (!LEGACY_FIRST_STEP.test(tail)) return null;
    var total = /…共 (\d+) 步\s*$/.exec(tail);
    return { content: text.slice(0, at), count: total ? Number(total[1]) : tail.split(' · ').length };
  }
  var me = m.role === 'user';
  // 第二百六十轮：模型没有正文、这一轮也结束了，就不画那条灰色步骤行（用户：只有模型输出了才收起）
  var hasOutput = Boolean(String(m.content || '').trim());
  var streaming = String(m.status || '').toUpperCase() === 'STREAMING';
  var reasoningMode = String(m.reasoningMode || 'OFF').toUpperCase();
  var reasoningText = m.reasoningSummary || m.reasoning || '';
  var reasonKey = String(m._clientKey || m.id || m.requestId || ('assistant-' + i));
  // 步骤里已经有「思考」那一步（第一百二十八轮起存的是思考原文）：下面不再另放一个「思考摘要」，同一段话不说两遍。
  // 旧消息的思考步骤只有字数（第一百二十七轮的 detail 只有 {chars}，列表接口不给这种标 hasDetail），点不开、看不到内容 —— 这种不能算「已经有」，
  // 否则 reasoningSummary 被整条藏掉，页面上再也没有入口。
  var thinkingInSteps = Boolean(m.steps && m.steps.steps && m.steps.steps.some(function (x) {
    return x.kind === 'thinking' && ((x.detail && x.detail.text) || x.hasDetail);
  }));
  var reason = (!me && reasoningMode !== 'OFF' && reasoningText && !thinkingInSteps)
    ? '<details class="zq-ai-reasoning" data-reason-key="' + esc(reasonKey) + '"' + (state.reasoningExpanded[reasonKey] ? ' open' : '') + '><summary>思考摘要</summary><span>' + esc(reasoningText) + '</span></details>'
    : '';
  // 命令行存档的旧样子（第一百二十八轮之前）：回答后面拼着一行「> 过程：列出 . · 运行 … 共 32 步」，heredoc 被当 Markdown / 公式渲染成乱码。
  // 收起来，只说一共几步（新的存档每一步单独存，上面画成一步一行）
  var legacy = !me ? splitLegacyProcess(m.content) : null;
  if (legacy) m = Object.assign({}, m, { content: legacy.content });
  // 流式中的内容换行完好且可能只收到半截,跳过压平回填,防止启发式误触
  var statusNote = !me && String(m.status || '').toUpperCase() !== 'STREAMING' ? statusRowsHtml(m.content) : '';
  var body = statusNote || (m.content ? renderMarkdown((me || m.status === 'STREAMING') ? m.content : reflowFlatMarkdown(m.content)) : (m.status === 'STREAMING' ? '<span class="zq-msg-wait" data-live-activity role="status" data-wait-since="' + waitSince(m) + '">' + esc(waitText(waitSince(m), m)) + '</span>' : ''));
  // 刷新之后那条消息会带着「已经生成的一半」回来（后端阶段性落库）。
  // 光有半截正文看不出它是写完了还是还在写 —— 补一个尾巴说清楚，
  // 否则用户会以为回答就到这里为止。
  if (!me && m.content && String(m.status || '').toUpperCase() === 'STREAMING') {
    body += '<div class="zq-msg-note" data-live-activity role="status">' + esc(waitText(waitSince(m), m)) + '</div>';
  }
  // 失败了要说出来，哪怕已经出来了半截（原来有半截正文就把错误原因丢掉，看着像是模型说完了）；
  // 能用但不完整（输出上限、内容审核、太长）也说。两句都存在库里，刷新之后还在。
  if (!me && m.errorMessage) {
    body += '<div data-msg-error class="zq-msg-note" data-state="bad">' + esc(m.errorMessage) + '</div>';
  }
  if (!me && m.notice) {
    body += '<div data-msg-notice class="zq-msg-note" data-state="warn">' + esc(m.notice) + '</div>';
  }
  // 回答里按顺序列出的每一步（第一百二十七轮）：在正文上面；没有步骤时这里是空串，什么都不多
  // 步骤的展开状态按 requestId 记（流式时是 _clientKey、收尾重新拉列表后是 id —— 两者都会变，requestId 两边都有）
  var traceKey = String(m.requestId || reasonKey);
  var steps = '';
  if (!me && m.steps && m.steps.steps && m.steps.steps.length && (hasOutput || streaming)) {
    var inner = traceStepsHtml(m.steps, traceKey);
    var summary = traceActivitySummary(m.steps.steps);
    var foldKey = traceKey + ':fold';
    var live = m.steps.steps.some(function (s) { return s.status === 'running'; });
    var hasTodos = m.steps.steps.some(function (s) { return s.kind === 'todo' && todoItems(s).length; });
    var opened = state.reasoningExpanded[foldKey];
    var open = opened == null ? (live || hasTodos) : opened;
    steps = '<details class="zq-trace-fold" data-reason-key="' + esc(foldKey) + '"' + (open ? ' open' : '') + '>'
      + '<summary class="zq-trace-fold-sum">' + esc(summary || '做了 ' + m.steps.steps.length + ' 步') + '</summary>'
      + '<div class="zq-trace-reveal">' + inner + '</div></details>';
  }
  if (legacy) body += '<div class="zq-msg-note">（命令行那一轮做了 ' + esc(legacy.count) + ' 步，旧的存档没有分步记下）</div>';
  // 第二百六十二轮（用户：回答里完全没有输出时加一句说明）：这一行什么都没有、也不是还在进行中，就说一句，别空着
  if (!me && !streaming && !String(steps + reason + body).trim()) {
    var hiddenSteps = m.noOutput && m.hiddenSteps ? m.hiddenSteps : (m.steps && m.steps.steps ? m.steps.steps.length : 0);
    body = '<div class="zq-msg-note">这一轮' + (hiddenSteps ? '做了 ' + hiddenSteps + ' 步，但' : '') + '没有输出。</div>';
  }
  return steps + reason + body;
}

/**
 * 灰色过程行只显示实际事件对应的动作，不用等待秒数或随机文案代替进度。
 * 网页 SSE 与桌面桥都把步骤合进同一条消息，因此切到下一条命令时同一行立即更新。
 */
function waitSince(m) {
  if (m._startedAt) return m._startedAt;
  // createdAt 是业务时区的钟面、不带时区：按业务时区换成时刻，和按服务器的钟的「此刻」比（第二十一轮：原来 Date.parse 按浏览器时区，
  // 比东八区快的浏览器一刷新就是「已等 21600 秒」、慢的永远从 0 数起）
  var t = m.createdAt ? serverTime(m.createdAt) : NaN;
  return isFinite(t) && t <= nowMs() ? t : nowMs();
}
function liveActivityText(m) {
  m = m || {};
  if (m.status && String(m.status).toUpperCase() !== 'STREAMING') return '';
  function short(text) {
    var line = String(text || '').split(/\r?\n/)[0].replace(/\s+/g, ' ').trim();
    return line.length > 88 ? line.slice(0, 87) + '…' : line;
  }
  if (m._processing) return short(m._processing);
  if (m._activityPhase === 'writing') return '正在撰写回复…';
  if (m._activityPhase === 'thinking') return '正在思考…';
  var list = m.steps && m.steps.steps || [];
  for (var i = list.length - 1; i >= 0; i--) {
    var step = list[i];
    if (!step || String(step.status || '').toLowerCase() !== 'running' || step.kind === 'note') continue;
    var verbs = { read: '正在读取', list: '正在查看', search: '正在搜索', create: '正在新建', edit: '正在修改',
      patch: '正在修改', delete: '正在删除', run: '正在运行', todo: '正在更新任务清单', steer: '正在处理补充信息' };
    if (step.kind === 'thinking') return '正在思考…';
    if (step.target && verbs[step.kind]) return short(verbs[step.kind] + ' ' + step.target);
    var title = short(step.title);
    if (title) return /^(正在|等待|需要)/.test(title) ? title : '正在' + title;
    return (verbs[step.kind] || '正在执行当前步骤') + '…';
  }
  var latest = list.length ? list[list.length - 1] : null;
  if (latest && latest.kind === 'note' && latest.title) return short(latest.title);
  if (list.length && m._activityPhase !== 'writing') return '正在整理结果…';
  if (m.content) return '正在撰写回复…';
  if (m.reasoningSummary || m.reasoning) return '正在思考…';
  return '正在处理请求…';
}
function waitText(since, m) {
  return liveActivityText(m);
}

/**
 * 流式增量：只改正在生成的那一条，不重建整个聊天区。
 *
 * <h2>为什么值得单独走一条路</h2>
 *
 * <p>此前每收到一个 token 都跑一次完整的 renderAiMessages：重建全部消息的 innerHTML、
 * 重新绑定每条消息的右键菜单、并对<b>整个聊天区</b>重跑一次数学公式渲染。
 * 代价随对话长度增长 —— 聊得越久，每个 token 越贵，而一轮有几千个 token。
 *
 * <p>返回 false 表示 DOM 不是预期的形状（比如这条消息还没被渲染出来），
 * 调用方退回全量渲染。不假装成功，也不静默什么都不做。
 */
function patchStreamingMessage(index) {
  var host = $('#zq-chat'); if (!host) return false;
  var node = host.querySelector('[data-msg-body="' + index + '"]');
  var m = state.messages[index];
  if (!node || !m) return false;
  var prevScroll = host.scrollTop;
  finishTraceReveals(node);
  $all('details[data-reason-key]', node).forEach(function (details) {
    state.reasoningExpanded[details.dataset.reasonKey] = details.open;
  });
  node.innerHTML = messageBodyHtml(m, index);
  bindTraceToggles(node);
  renderMathIn(node);
  applyChatScroll(host, prevScroll, false);
  return true;
}
/** 手动展开只动摘要下面的详情；先停跟底，避免 ResizeObserver 把点下去的那一行拉走。 */
function bindTraceReveal(details, onOpen) {
  var summary = details.querySelector('summary');
  var panel = details.querySelector('.zq-trace-reveal');
  if (!summary || !panel) return;
  summary.onclick = function (event) {
    if (event.defaultPrevented || (event.button != null && event.button !== 0)) return;
    event.preventDefault();
    state.chatFollow = false;
    var chat = $('#zq-chat');
    var top = summary.getBoundingClientRect().top;
    var prior = details._traceReveal;
    var open = prior ? !prior.open : !details.open;
    var fromHeight = details.open ? panel.getBoundingClientRect().height : 0;
    var fromStyle = details.open ? getComputedStyle(panel) : null;
    var fromOpacity = fromStyle ? fromStyle.opacity : 0;
    var fromTransform = fromStyle ? fromStyle.transform : 'translateY(-4px)';
    if (prior && prior.animation) { prior.animation.onfinish = null; prior.animation.cancel(); }
    state.reasoningExpanded[details.dataset.reasonKey] = open;
    details.dataset.traceOpen = String(open);
    details.dataset.traceAnimating = '1';
    summary.setAttribute('aria-expanded', String(open));
    panel.inert = !open;
    if (chat) chat.classList.add('is-trace-revealing');
    details.open = true;
    if (open && onOpen) onOpen();
    var run = { open: open, animation: null, finish: finish };
    details._traceReveal = run;
    function finish() {
      if (details._traceReveal !== run) return;
      details.open = open;
      if (run.animation) { run.animation.onfinish = null; run.animation.cancel(); }
      details._traceReveal = null;
      delete details.dataset.traceAnimating;
      if (chat) {
        chat.scrollTop += summary.getBoundingClientRect().top - top;
        if (!chat.querySelector('[data-trace-animating]')) chat.classList.remove('is-trace-revealing');
      }
    }
    var reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || typeof panel.animate !== 'function') { finish(); return; }
    run.animation = panel.animate([
      { height: fromHeight + 'px', opacity: fromOpacity, transform: fromTransform },
      { height: open ? panel.scrollHeight + 'px' : '0px', opacity: open ? 1 : 0, transform: open ? 'translateY(0)' : 'translateY(-4px)' }
    ], { duration: open ? 180 : 160, easing: 'cubic-bezier(.22,.61,.36,1)', fill: 'both' });
    run.animation.onfinish = finish;
  };
}
/** SSE 或换页重建 DOM 前先收口，目标状态不会被关闭动画期间暂留的原生 open 覆盖。 */
function finishTraceReveals(scope) {
  $all('[data-trace-animating]', scope).forEach(function (details) {
    if (details._traceReveal) details._traceReveal.finish();
  });
}
function fillTraceDetail(details) {
  var body = details.closest('[data-msg-body]');
  var m = body && state.messages[Number(body.dataset.msgBody)];
  var step = m && m.steps && (m.steps.steps || []).filter(function (x) { return String(x.id) === details.dataset.traceStep; })[0];
  if (!step) return;
  if (step.detail) { var host = details.querySelector('.zq-trace-detail'); if (host) host.innerHTML = traceDetailHtml(step); return; }
  loadTraceDetail(m, Number(body.dataset.msgBody));
}
/** 这一块里的步骤：点开 / 合上记下来，点开时画细节（没有就去拿）；「还有 N 步」点了列全部 */
function bindTraceToggles(scope) {
  $all('details.zq-trace-fold[data-reason-key]', scope).forEach(function (details) {
    bindTraceReveal(details);
    details.ontoggle = function () {
      if (details._traceReveal) return;
      state.reasoningExpanded[details.dataset.reasonKey] = details.open;
    };
  });
  $all('details.zq-trace-step[data-reason-key]', scope).forEach(function (details) {
    bindTraceReveal(details, function () { fillTraceDetail(details); });
    details.ontoggle = function () {
      if (details._traceReveal) return;
      var was = Boolean(state.reasoningExpanded[details.dataset.reasonKey]);
      state.reasoningExpanded[details.dataset.reasonKey] = details.open;
      if (!details.open || was) return;
      fillTraceDetail(details);
    };
  });
  $all('[data-trace-all]', scope).forEach(function (b) {
    b.onclick = function () {
      state.reasoningExpanded[b.dataset.traceAll] = true;
      var idx = b.closest('[data-msg-body]');
      if (idx && !patchStreamingMessage(Number(idx.dataset.msgBody))) renderAiMessages();
    };
  });
}
/**
 * 往更早翻一页。
 *
 * <h2>预挂载前必须记住高度</h2>
 *
 * <p>在列表<b>前面</b>插内容会把已有内容整体往下推，浏览器保持 scrollTop 不变，
 * 于是用户正在读的那一段瞬间跑到屏幕下方 —— 视觉上就是「一点加载就跳走了」。
 * 所以要在渲染前记下 scrollHeight，渲染后把 scrollTop 加上高度差，
 * 让用户眼前的那一行留在原处。
 *
 * <p>这也是为什么这里不能复用 renderAiMessages 的滚动策略：那套策略管的是
 * 「新内容加在末尾」，而这里是加在开头，两者要做的补偿方向相反。
 */
async function loadOlderMessages() {
  if (state.chatLoadingMore || !state.chatHasMore || !state.messages.length) return;
  if (state.notebookId == null || state.transcriptOnly) return;
  var host = $('#zq-chat'); if (!host) return;
  var oldest = null;
  for (var i = 0; i < state.messages.length; i++) {
    if (state.messages[i].id != null) { oldest = state.messages[i].id; break; }
  }
  if (oldest == null) return;   // 全是本地临时消息，没有可用游标

  state.chatLoadingMore = true;
  renderAiMessages({ keepScroll: true });
  var nbId = state.notebookId;
  try {
    var older = await api.get('/ai/messages?limit=' + CHAT_PAGE_SIZE
      + '&notebookId=' + nbId + '&before=' + oldest);
    if (nbId !== state.notebookId) return;   // 期间切了 notebook，这页属于别的会话
    older = older || [];
    if (!older.length) {
      state.chatHasMore = false;
      return;
    }
    // 锚点取当前第一条消息的气泡，记它在视口里的位置。
    // 不用 scrollHeight 之差：那一页若正好把「加载更早」按钮用没了（older 不满一页），
    // 按钮那约 34px 会算进差值里，视口就会跳一下。锚元素与按钮在不在无关。
    var anchor = host.querySelector('[data-msg-body="0"]');
    var topBefore = anchor ? anchor.getBoundingClientRect().top : null;

    state.messages = older.concat(state.messages);
    state.chatHasMore = older.length >= CHAT_PAGE_SIZE;
    state.chatLoadingMore = false;   // 先落定，让下面这次渲染就是最终形态
    renderAiMessages({ keepScroll: true });

    // 原来的第 0 条现在排在 older.length 位；把视口挪回去，让它看起来没动过
    var moved = host.querySelector('[data-msg-body="' + older.length + '"]');
    if (moved && topBefore != null) {
      host.scrollTop += moved.getBoundingClientRect().top - topBefore;
    }
  } finally {
    // 只有上面提前 return 的两条分支还没落定
    if (state.chatLoadingMore) {
      state.chatLoadingMore = false;
      if (nbId === state.notebookId) renderAiMessages({ keepScroll: true });
    }
  }
}

/**
 * 当前 notebook 的聊天记录拿到了没有。没拿到时对话区留白，不画「可以这样开始」：
 * 打开页面时模型列表比聊天记录先回来（loadAiModelSelect 会重画一次），切 notebook 时先清空再取 ——
 * 原来这两处都会先闪一下空状态（像是「你还没有对话」），记录到了才换成真的（第三十九轮，页面不再整块遮着等数据之后露出来的）。
 */
function historyLoaded() {
  return Boolean(state.historyOf) && state.historyOf.notebookId === state.notebookId;
}
function renderAiMessages(opts) {
  var host = $('#zq-chat'); if (!host) return;
  // 计划提案卡在对话滚动区里（第三百零六轮）：重建消息的 innerHTML 会连它一起清掉，
  // 先留住引用，画完消息再放回末尾，否则一次历史刷新 / 流式重画就会把卡从 DOM 里清掉。
  var planCard = $('#zq-plan-card');
  bindChatScroll(host);
  var keepScroll = opts && opts.keepScroll, prevScroll = host.scrollTop;
  finishTraceReveals(host);
  $all('details[data-reason-key]', host).forEach(function (details) {
    state.reasoningExpanded[details.dataset.reasonKey] = details.open;
  });
  var moreRow = state.chatHasMore
    ? '<div class="zq-chat-more">'
      + '<button type="button" data-load-older="1"' + (state.chatLoadingMore ? ' disabled' : '') + '>'
      + (state.chatLoadingMore ? '加载中…' : icon('arrow-up') + '加载更早的消息') + '</button></div>'
    // 文件夹里的长记录只读最近的一段（第二百三十九轮），照实说前面还有
    : state.transcriptOnly && state.transcriptEarlier && state.messages.length
      ? '<div class="zq-chat-more"><span class="zq-chat-more-note">更早的消息没有显示，这里是最近的 ' + state.messages.length + ' 条</span></div>'
      : '';
  // 用户的话是右边一个浅灰的气泡，AI 的回答不套气泡、不要头像，直接排在页面上（第四十四轮，像 Claude）；样子都在样式表的 .zq-msg
  host.innerHTML = moreRow + state.messages.map(function (m, i) {
    var me = m.role === 'user';
    var inner = messageBodyHtml(m, i) + (me ? '' : chatTurnFilesHtml(filesForTurn(m, i)));
    // 既没有正文、步骤、文件，也没有错误说明：不画一条空行（第二百六十轮）
    if (!me && !inner.trim()) return '';
    if (me) {
      return '<div data-msg-idx="' + i + '" class="zq-msg is-me"><div class="zq-msg-stack">' + sentFilesHtml(m) + '<div data-msg-body="' + i + '" class="zq-msg-body">' + inner + '</div></div></div>';
    }
    return '<div data-msg-idx="' + i + '" class="zq-msg is-ai"><div data-msg-body="' + i + '" class="zq-msg-body">' + inner + '</div></div>';
  }).join('');
  host.classList.toggle('is-empty', !state.messages.length && historyLoaded());
  if (!state.messages.length) {
    host.innerHTML = moreRow + (historyLoaded() ? aiEmptyState() : '');
    $all('[data-ai-example]', host).forEach(function (b) {
      b.onclick = function () {
        var draft = $('#zq-draft'); if (!draft) return;
        draft.value = b.dataset.aiExample;
        draft.dispatchEvent(new Event('input', { bubbles: true }));
        draft.focus();
      };
    });
  }
  if (planCard) host.appendChild(planCard);
  var olderButton = host.querySelector('[data-load-older]');
  if (olderButton) olderButton.onclick = function () { loadOlderMessages(); };
  $all('details[data-reason-key]', host).forEach(function (details) {
    details.ontoggle = function () {
      state.reasoningExpanded[details.dataset.reasonKey] = details.open;
    };
  });
  bindTraceToggles(host);
  bindGeneratedFileActions(host);
  bindSentFiles(host);
  // 右键删除消息:仅真实历史消息(有 id)可删;流式中的临时消息尚未入库,不弹菜单
  if (state.messages.length) $all('[data-msg-idx]', host).forEach(function (d) {
    d.oncontextmenu = function (e) {
      var m = state.messages[Number(d.dataset.msgIdx)];
      if (!m || !m.id) return;
      e.preventDefault();
      popMenu(e.clientX, e.clientY, [{
        label: '删除消息', danger: true,
        onClick: async function () {
          if (!await askConfirm({ title: '删除消息', message: '删除这条消息？删除后不可恢复。', okText: '删除', danger: true })) return;
          safe('删除消息', async function () {
            await api.del('/ai/messages/' + m.id);
            state.messages = state.messages.filter(function (x) { return x !== m; });
            toast('已删除');
            renderAiMessages({ keepScroll: true });
          });
        }
      }]);
    };
  });
  renderMathIn(host);
  // 删除消息等场景保持原滚动位置;其余按「用户是否在底部」决定跟不跟随
  applyChatScroll(host, prevScroll, keepScroll);
  keepPinned(host);
}
/**
 * 跟着底部的时候，消息画完之后又长高了（公式是 KaTeX 异步排的、图片后到、字体后换上），也留在底部。
 * 原来这些发生在整页遮着等数据的时候，看不到；第三十九轮页面一打开就露出来，排完公式那一下对话区往上跳了一截。
 * 用户自己往上翻了（chatFollow 为假）就不动他。
 */
var pinObserver = null;
function keepPinned(host) {
  if (typeof ResizeObserver !== 'function') return;
  if (!pinObserver) pinObserver = new ResizeObserver(function () {
    var chat = $('#zq-chat');
    if (chat && state.chatFollow) chat.scrollTop = chat.scrollHeight;
  });
  pinObserver.disconnect();
  Array.prototype.forEach.call(host.children, function (row) { pinObserver.observe(row); });
}
/**
 * 记住当前 notebook，让刷新之后还落在同一个会话上。
 *
 * 聊天记录是按 notebook 隔离的（后端会话 key = notebook-{id}）。刷新后 state.notebookId
 * 是 null，于是 loadAiNotebooks 永远选 notebooks[0] —— 你在第三个 notebook 里聊了半天，
 * 刷新一下看到的是第一个的记录。内容没丢，只是你被换到了别的房间，看上去和丢了一样。
 *
 * localStorage 在隐私窗口/禁用站点数据时会抛，所以读写都兜住；读不到就回落到原来的行为。
 */
var NOTEBOOK_KEY = 'zq-ai-notebook';
function rememberNotebook(id) {
  try {
    if (id == null) localStorage.removeItem(NOTEBOOK_KEY);
    else localStorage.setItem(NOTEBOOK_KEY, String(id));
  } catch (e) {}
}
function recallNotebook() {
  try {
    var raw = localStorage.getItem(NOTEBOOK_KEY);
    return raw ? Number(raw) : null;
  } catch (e) { return null; }
}
async function loadAiNotebooks() {
  var list = await api.get('/ai/notebooks');
  state.notebooks = list || [];
  var firstLoad = !state.notebooksLoaded;
  state.notebooksLoaded = true;
  // 文件夹往往先列出来，那时对话列表还没回来，文件夹里应用自己的对话（有 folderPath 的）就漏掉了，
  // 要再点一下文件夹才出现（第二百三十九轮真浏览器里看到的）。列表第一次回来后重排一次
  if (firstLoad && (state.folderBlocks || []).length) loadLocalChats();
  // 新对话页还没发出第一句：不要被列表里的上一段拽回去。
  if (state.freshChat && state.notebookId == null) {
    renderNotebooks();
    renderChatSidebar();
    return;
  }
  // 文件夹里的对话只在这台设备上出现（第二百五十四轮）：只聊天照旧全设备同步。
  // 旧数据没有设备号，得等这台电脑的文件夹列表回来才知道该不该显示（boot 里先开始拉工作区）。
  if (workspaceLoad) {
    try { await workspaceLoad; } catch (e) { /* 工作区没回来：按设备号认，没有设备号的旧文件夹对话先不显示 */ }
  }
  // 过滤回调的第二个参数是下标，不是文件夹列表（第三百零一轮 F49）：必须包一层，
  // 否则除下标 0 外的文件夹对话都会被判成「这台电脑不认识这个文件夹」。
  var visible = state.notebooks.filter(function (nb) { return folderChatVisible(nb); });
  if (!visible.length) {
    // 账号里有对话，但全是别的设备上文件夹里的：不自动打开，落在空白新对话上
    setAiNotebookId(null);
    state.freshChat = true;
    rememberNotebook(null);
    clearPendingSources();
    renderNotebooks();
    renderChatSidebar();
    await loadAiSources();
    renderArtifacts([]);
    return;
  }
  // 本次会话内已有选择就用它；刚刷新时（还没有选择）用上次记住的那个。
  // 记住的那个可能已被删除、或是别的设备的文件夹对话，所以仍要过「还在不在、这台设备能不能看」这一关。
  if (state.notebookId == null) setAiNotebookId(recallNotebook());
  var selectedStillExists = visible.some(function (item) { return Number(item.id) === Number(state.notebookId); });
  if (!selectedStillExists) setAiNotebookId(visible[0].id);
  state.freshChat = false;
  rememberNotebook(state.notebookId);
  // 刷新后回到的是一段只聊天：输入框上方照样不挂文件夹
  if (firstLoad && inDesktop()) {
    setChatOnly(chatOnlyNotebooks().some(function (nb) { return Number(nb.id) === Number(state.notebookId); }));
  }
  renderNotebooks();
  renderChatSidebar();
  await loadAiSources();
}
function currentChatTitle() {
  if (state.freshChat || (state.notebookId == null && !state.transcriptOnly)) return '新对话';
  if (state.transcriptOnly) return state.localChatTitle || '未命名对话';
  var current = (state.notebooks || []).find(function (item) {
    return Number(item.id) === Number(state.notebookId);
  });
  var local = localChatLabel(current);
  if (local) return local;
  return current ? (current.title || '新对话') : '新对话';
}
function renderCurrentNotebookLabel() {
  var label = $('#zq-current-notebook');
  if (!label || label.getAttribute('data-editing') === '1') return;
  var text = currentChatTitle();
  var node = label.querySelector('.zq-chat-title-text');
  var roll = rollingTitle(state.notebookId);
  if (node) {
    if (roll) node.innerHTML = titleRollHtml(text);
    else node.textContent = text;
  } else if (roll) label.innerHTML = titleRollHtml(text);
  else label.textContent = text;
  label.title = (state.notebookId != null && !state.transcriptOnly) || (state.transcriptOnly && state.localChatId) ? '点击修改标题' : text;
}
function bindTitleEdit() {
  var label = $('#zq-current-notebook');
  if (label) label.onclick = function () { beginTitleEdit(); };
}
function beginTitleEdit() {
  // 命令行留下的记录（第二百三十九轮）：原来一点就说「这段标题记在文件夹里」、改不了。
  // 那份标题在文件夹的 .zhiqu 里，页面写不到；改的名字记在这台电脑上，左侧和页头都用它
  var localOnly = state.transcriptOnly && !!state.localChatId;
  if (!localOnly && (state.transcriptOnly || state.notebookId == null)) {
    toast('发出第一句之后就能改标题');
    return;
  }
  renderCurrentNotebookLabel();   // 从左侧三个点进来时页头可能还是上一段的名字
  var wrap = document.querySelector('.zq-chat-title-wrap');
  var label = $('#zq-current-notebook');
  if (!wrap || !label || label.getAttribute('data-editing') === '1') return;
  var textNode = label.querySelector('.zq-chat-title-text');
  var current = textNode ? textNode.textContent : label.textContent;
  label.setAttribute('data-editing', '1');
  label.hidden = true;
  var input = document.createElement('input');
  input.type = 'text';
  input.className = 'zq-chat-title-input';
  input.setAttribute('aria-label', '修改对话标题');
  input.maxLength = 40;
  input.value = current || '';
  wrap.appendChild(input);
  input.focus();
  try { input.select(); } catch (e) {}
  var done = false;
  function finish(save) {
    if (done) return;
    done = true;
    var next = input.value.trim();
    input.remove();
    label.hidden = false;
    label.removeAttribute('data-editing');
    if (!save || !next || next === current) {
      renderCurrentNotebookLabel();
      return;
    }
    if (localOnly) {
      rememberLocalTitle(state.localChatFolder, state.localChatId, next);
      state.localChatTitle = next;
      renderCurrentNotebookLabel();
      renderChatSidebar();
      return;
    }
    var id = state.notebookId;
    safe('修改标题', async function () {
      await api.put('/ai/notebooks/' + id, { title: next });
      var nb = (state.notebooks || []).find(function (x) { return Number(x.id) === Number(id); });
      if (nb) nb.title = next;
      renderCurrentNotebookLabel();
      renderChatSidebar();
      loadAiNotebooks();
    });
  }
  input.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', function () { finish(true); });
}
function renameNotebook(nb) {
  askText({ title: '重命名 Notebook', label: '名称', value: nb.title || '' }).then(function (name) {
    if (!name || !name.trim() || name.trim() === nb.title) return;
    safe('重命名', async function () {
      await api.put('/ai/notebooks/' + nb.id, { title: name.trim() });
      toast('已重命名'); await loadAiNotebooks();
    });
  });
}
function renderNotebooks() {
  if (state.chatDraft && state.chatDraft.key() !== chatDraftKey()) state.chatDraft.reload();
  var host = $('#zq-notebooks'); if (!host) return;
  renderCurrentNotebookLabel();
  host.innerHTML = (state.notebooks || []).map(function (nb) {
    var active = nb.id === state.notebookId;
    return '<div data-notebook="' + nb.id + '" class="zq-nb"' + (active ? ' aria-current="true"' : '') + '><div data-nb-name="' + nb.id + '" class="zq-nb-name" title="' + esc(nb.title || 'Notebook') + (active ? ' · 点击重命名' : '') + '">' + esc(nb.title || 'Notebook') + '</div><div class="zq-nb-meta">' + esc(nb.sourceCount != null ? nb.sourceCount + ' 份资料' : '资料工作区') + '</div></div>';
  }).join('') || '<div class="zq-ai-empty-notebook"><strong>暂无 Notebook</strong><span>普通聊天仍可使用；上传资料前请先新建。</span></div>';
  $all('[data-notebook]', host).forEach(function (d) {
    var id = Number(d.dataset.notebook);
    var nb = (state.notebooks || []).find(function (x) { return x.id === id; });
    d.onclick = function (e) {
      if (state.sendEntering) return;
      // 已选中的 notebook 再点名字 → 改名；否则点击切换
      if (id === state.notebookId && e.target.closest('[data-nb-name]')) { renameNotebook(nb); return; }
      setAiNotebookId(id);
      rememberNotebook(id);   // 这条切换路径不经过 loadAiNotebooks，要自己记
      clearPendingSources();
      state.messages = [];
      renderNotebooks();
      renderAiMessages();
      renderArtifacts([]);
      loadAiSources();
      renderAgentPanels();
      safe('加载聊天记录', loadAiMessages);
    };
    d.oncontextmenu = function (e) {
      e.preventDefault();
      popMenu(e.clientX, e.clientY, [
        { label: '重命名', onClick: function () { renameNotebook(nb); } },
        {
          label: '删除 Notebook', danger: true,
          onClick: async function () {
            if (!await askConfirm({ title: '删除 Notebook', message: '删除「' + (nb.title || 'Notebook') + '」？其中的聊天记录、上传资料与 URL 将一并删除，且不可恢复。', okText: '删除', danger: true })) return;
            safe('删除 Notebook', async function () {
              await api.del('/ai/notebooks/' + nb.id);
              // 删的是当前选中项时必须清掉,让 loadAiNotebooks 回落到剩余的第一个
              if (state.notebookId === nb.id) {
                setAiNotebookId(null);
                state.messages = [];
                clearPendingSources();
                renderAiMessages();
                renderArtifacts([]);
              }
              toast('已删除');
              await loadAiNotebooks();
              await loadAiMessages();
              await renderAgentPanels();
            });
          }
        }
      ]);
    };
  });
}
// 资料类型 → 文字标注 + 底色（固定色相，不随主题象限色漂移；整块铺满卡片）
function srcBadge(type) {
  var t = String(type || '').toUpperCase();
  return ({ PDF: 'PDF', EXCEL: 'XLS', SHEET: 'XLS', TEXT: 'TXT', WEB_URL: 'URL', MANUAL_NOTE: 'TXT', IMAGE: 'IMG' })[t] || 'FILE';
}
function srcTypeInfo(type) {
  var t = String(type || '').toUpperCase();
  var map = {
    PDF: ['PDF 文档', '#c2574f'],
    EXCEL: ['表格文件', '#3f8f63'],
    SHEET: ['表格文件', '#3f8f63'],
    TEXT: ['文本文件', '#3f6fae'],
    WEB_URL: ['网页链接', '#4a5fc1'],
    MANUAL_NOTE: ['手动笔记', '#b07d3c'],
    IMAGE: ['图片文件', '#7e5fb0']
  };
  return map[t] || [t || '资料', '#6b7280'];
}
function srcStatusLabel(s, sourceType) {
  // 图片不做文本解析，UPLOADED 就是它的正常终态 —— 而它是作为视觉内容交给模型的，
  // 写「仅存档，暂未进入问答」会让人以为图片没用、模型看不到。
  if (String(sourceType || '').toUpperCase() === 'IMAGE') {
    var st = String(s || '').toUpperCase();
    if (st === 'UPLOADED') return '图片，勾选后随消息交给模型';
    if (st === 'ERROR') return '图片不可用';
  }
  return ({
    READY: '已解析，可用于问答',
    PARSING: '正在解析，暂不可用',
    UPLOADED: '仅存档，暂未进入问答',
    ERROR: '解析失败，暂不可用'
  })[String(s || '').toUpperCase()] || (s || '');
}
function srcIndexStatusLabel(source) {
  if (String(source && source.status || '').toUpperCase() !== 'READY') return '';
  var status = String(source && source.indexStatus || 'NOT_INDEXED').toUpperCase();
  return ({
    PENDING: '语义索引中',
    INDEXED: '语义检索可用',
    ERROR: '索引失败，当前使用关键词检索',
    NOT_INDEXED: '当前使用关键词检索'
  })[status] || '当前使用关键词检索';
}
// 点击卡片下载：优先 showSaveFilePicker 让用户选保存位置，否则走浏览器默认下载
async function downloadAiSource(sid, title) {
  var n = notice('正在准备下载「' + title + '」…');
  try {
    var headers = {}; if (token()) headers.Authorization = 'Bearer ' + token();
    var res = await fetch(API + '/ai/notebooks/' + state.notebookId + '/sources/' + sid + '/download', { headers: headers, credentials: 'same-origin' });
    // 附件优先：带 Content-Disposition: attachment 的都是正常文件（含 .json 原件）；
    // 只有"无附件头 + JSON"才是 GlobalExceptionHandler 包装的业务错误（HTTP 200）
    var cd = res.headers.get('Content-Disposition') || '';
    var isAttachment = /attachment/i.test(cd);
    var ct = res.headers.get('Content-Type') || '';
    if (!res.ok || (!isAttachment && ct.indexOf('application/json') >= 0)) {
      var j = null; try { j = await res.json(); } catch (e) {}
      throw new Error((j && j.message) || ('下载失败(' + res.status + ')'));
    }
    var blob = await res.blob();
    var m = cd.match(/filename\*=UTF-8''([^;]+)/i);
    var fname = m ? decodeURIComponent(m[1]) : (title || '资料');
    if (window.showSaveFilePicker) {
      try {
        var handle = await window.showSaveFilePicker({ suggestedName: fname });
        var writable = await handle.createWritable();
        await writable.write(blob); await writable.close();
        n.update('已保存：' + fname, { done: true });
        return;
      } catch (e2) {
        if (e2 && e2.name === 'AbortError') { n.close(); return; } // 用户取消选位置
        // 其他失败回退到浏览器默认下载
      }
    }
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = fname;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
    n.update('已开始下载：' + fname, { done: true });
  } catch (e) {
    n.update('下载失败：' + (e.message || '未知错误'), { error: true });
  }
}
function bindFilesToggle() {
  var btn = $('#zq-files-toggle');
  var panel = document.querySelector('aside[data-zq-collapse="right"]');
  if (!btn || !panel) return;
  function sync() {
    btn.setAttribute('aria-pressed', panel.classList.contains('zq-collapsed') ? 'false' : 'true');
  }
  btn.onclick = function () {
    var hit = panel.classList.contains('zq-collapsed') ? panel.querySelector('.zq-xbtn') : panel.querySelector('.zq-cbtn');
    if (hit) hit.click();
    sync();
  };
  sync();
  if (window.MutationObserver) new MutationObserver(sync).observe(panel, { attributes: true, attributeFilter: ['class'] });
}
function clearSessionFiles() {
  state.generatedFiles = [];
  state.sideFiles = [];
  state.sideFileCount = 0;
  state.filesOf = null;
  state.agentArtifacts = [];
  var host = document.getElementById('zq-sources');
  if (host) host.innerHTML = sourceEmpty();
  var arts = document.getElementById('zq-artifacts');
  if (arts) arts.innerHTML = '';
  var head = document.getElementById('zq-products-head');
  if (head) head.hidden = true;
}
function sourceEmpty() {
  return '<div class="zq-ai-source-empty"><strong>还没有文件</strong></div>';
}
async function loadAiSources() {
  var host = $('#zq-sources'); if (!host) return;
  (state.sourcePreviewUrls || []).forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
  state.sourcePreviewUrls = [];
  if (!state.notebookId) {
    host.innerHTML = sourceEmpty();
    return;
  }
  var nbId = state.notebookId;
  var list = await api.get('/ai/notebooks/' + nbId + '/sources');
  if (nbId !== state.notebookId) return; // 响应期间已切换 notebook,丢弃过期资料列表
  host.innerHTML = (list || []).length ? '<div class="zq-src-grid">' + list.map(function (s) {
    var title = s.title || s.url || '资料';
    var status = String(s.status || '').toUpperCase();
    var indexText = srcIndexStatusLabel(s);
    var statusText = srcStatusLabel(status, s.sourceType) + (status === 'ERROR' && s.parseError ? '：' + s.parseError : '')
      + (indexText ? ' · ' + indexText : '');
    var preview = String(s.sourceType || '').toUpperCase() === 'IMAGE' && s.hasFile;
    return '<button type="button" class="zq-src-tile' + (preview ? ' is-preview' : '') + '" data-source="' + s.id + '" data-source-title="' + esc(title) + '" data-source-url="' + esc(s.url || '') + '" title="' + esc(statusText) + '">'
      + '<span class="zq-src-title">' + esc(title) + '</span>'
      + '<span class="zq-src-type">' + esc(srcBadge(s.sourceType)) + '</span></button>';
  }).join('') + '</div>' : (state.sideFileCount ? '' : sourceEmpty());
  $all('.zq-src-tile.is-preview', host).forEach(function (d) {
    var headers = {}; if (token()) headers.Authorization = 'Bearer ' + token();
    fetch(API + '/ai/notebooks/' + state.notebookId + '/sources/' + d.dataset.source + '/download', { headers: headers, credentials: 'same-origin' })
      .then(function (res) { if (!res.ok) throw new Error('preview'); return res.blob(); })
      .then(function (blob) {
        if (!d.isConnected) return;
        var url = URL.createObjectURL(blob);
        state.sourcePreviewUrls.push(url);
        var img = document.createElement('img');
        img.className = 'zq-src-preview';
        img.alt = '';
        img.src = url;
        d.insertBefore(img, d.firstChild);
      })
      .catch(function () { d.classList.remove('is-preview'); });
  });
  $all('[data-source]', host).forEach(function (d) {
    var sid = d.dataset.source, sTitle = d.dataset.sourceTitle, sUrl = d.dataset.sourceUrl;
    d.onclick = function () { downloadAiSource(sid, sTitle); };
    d.oncontextmenu = function (e) {
      e.preventDefault();
      var items = [{ label: '下载到本地', onClick: function () { downloadAiSource(sid, sTitle); } }];
      // 仅放行 http/https，抓取失败留下的畸形 URL 不给打开入口
      if (sUrl && /^https?:\/\//i.test(sUrl)) items.push({ label: '打开原网址', onClick: function () { window.open(sUrl, '_blank', 'noopener'); } });
      items.push({
        label: '删除该资料', danger: true,
        onClick: async function () {
          if (!await askConfirm({ title: '删除资料', message: '删除「' + sTitle + '」？其解析内容将从 Notebook 中移除。', okText: '删除', danger: true })) return;
          safe('删除资料', async function () { await api.del('/ai/notebooks/' + state.notebookId + '/sources/' + sid); toast('已删除'); await loadAiNotebooks(); });
        }
      });
      popMenu(e.clientX, e.clientY, items);
    };
  });
  if (filesBelongHere() && Array.isArray(state.sideFiles)) attachSideFiles(state.sideFiles);
}
/**
 * 一个 SSE 帧 → { event, data }。纯注释的帧（服务器心跳 `:ping`，见 SseHeartbeats）返回 null —— 它不是事件，
 * 不许被当成一个空的 message 交给处理函数。
 * SSE 规范：多条 data: 行以 \n 连接还原；只剥一个可选前导空格，不 trim（防止破坏换行 / 空白）。
 */
function parseSseFrame(frame) {
  var event = null, dataLines = [];
  frame.split(/\r\n|\n|\r/).forEach(function (l) {
    if (l.indexOf('event:') === 0) event = l.slice(6).trim();
    else if (l.indexOf('data:') === 0) dataLines.push(l.slice(5).replace(/^ /, ''));
  });
  if (event == null && !dataLines.length) return null;
  var dataStr = dataLines.join('\n');
  var data = {};
  if (dataStr) { try { data = JSON.parse(dataStr); } catch (e) { data = { text: dataStr }; } }
  return { event: event || 'message', data: data };
}
/**
 * 读一块，但最多等 ms 毫秒。服务器每 15 秒发一次心跳，所以 75 秒一个字节都没有，就是连接悄悄死了 ——
 * 原来这里会永远等下去，界面停在「发送中」，下面那套「断线后从库里接回」根本没有机会启动。
 */
var STREAM_IDLE_MS = 75000;
function readWithIdleTimeout(reader, ms) {
  var timer;
  return Promise.race([
    reader.read(),
    new Promise(function (_, reject) {
      timer = setTimeout(function () {
        reject(requestError('连接 ' + Math.round(ms / 1000) + ' 秒没有任何数据', { idle: true }));
      }, ms);
    })
  ]).then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); throw e; });
}
async function streamAiChat(body, handlers) {
  var headers = { 'Content-Type': 'application/json', 'Accept': 'text/event-stream' };
  if (token()) headers.Authorization = 'Bearer ' + token();
  // 响应头 30 秒不到也算连不上（服务器挂住时 fetch 会一直等）
  var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  var turn = chatTurns[turnKey(body.notebookId)];
  if (turn) { turn.abort = ctrl; syncTurnUi(); }
  var headTimer = ctrl ? setTimeout(function () { ctrl.abort(); }, REQUEST_TIMEOUT_MS) : null;
  var res;
  try {
    res = await fetch(API + '/ai/chat/stream', { method: 'POST', credentials: 'same-origin', headers: headers, body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined });
  } catch (e) {
    // 一个字节都没回来就连不上。原来原样抛出浏览器的「Failed to fetch」，页面上就是这句英文（第二十二轮断网实测）。
    // 等满 30 秒没有回应不算「没发出去」：连接是通的、请求多半已经到了，只是服务器卡着 —— 它可能正在存这句、正在回答
    var headTimedOut = !!(ctrl && ctrl.signal.aborted);
    throw requestError(headTimedOut ? '服务器 ' + Math.round(REQUEST_TIMEOUT_MS / 1000) + ' 秒没有回应' : '网络连接失败',
      { network: true, beforeResponse: !headTimedOut, timedOut: headTimedOut });
  } finally {
    if (headTimer) clearTimeout(headTimer);
  }
  if (res.status === 401 || res.status === 403) { redirectToLogin(); throw new Error('未登录或无权限'); }
  if (!res.ok || !res.body) throw new Error(res.status === 429 ? '请求过于频繁，请稍后再试' : '流式连接失败(' + res.status + ')');
  await readSse(res, handlers);
}

/**
 * 读一条 SSE 流，把每一帧交给 handlers。
 *
 * <p>发送（POST /ai/chat/stream）和「回来接上」（GET /ai/runs/stream?runId=…）读的是同一种帧，
 * 所以只留这一份读取循环 —— 两份的话，接回来的那条迟早和正常发送长得不一样。
 */
async function readSse(res, handlers) {
  var reader = res.body.getReader(), decoder = new TextDecoder('utf-8'), buf = '';
  // 业务终止事件(done/error)送达后,个别容器/代理收尾时不发终止 chunk,读取器会报 network error;
  // 此时流在语义上已完整,按正常结束处理,不让收尾噪声打断发送方后续流程
  var terminalSeen = false;
  try {
  while (true) {
    var chunk;
    try {
      chunk = await readWithIdleTimeout(reader, STREAM_IDLE_MS);
    } catch (e) {
      if (e && e.idle) { try { reader.cancel(); } catch (x) { /* 已经断了 */ } }
      if (terminalSeen) break;
      if (e && !e.userFacing) throw requestError('连接断了', { network: true });   // 浏览器的原话是「network error」
      throw e;
    }
    if (chunk.done) break;
    buf += decoder.decode(chunk.value, { stream: true });
    // SSE 帧边界:规范允许 LF/CRLF/CR 三种行尾,空行即帧结束
    var m;
    while ((m = /\r\n\r\n|\n\n|\r\r/.exec(buf))) {
      var frame = buf.slice(0, m.index); buf = buf.slice(m.index + m[0].length);
      var parsed = parseSseFrame(frame);
      if (!parsed) continue;
      handlers(parsed.event, parsed.data);
      if (parsed.event === 'done' || parsed.event === 'error') terminalSeen = true;
    }
  }
  } finally {
    // 只关闭观察连接，不取消后台生成。事件回放缺帧或处理失败时不能留下一个无人读取的流。
    try { await reader.cancel(); } catch (e) { /* 已关闭 */ }
    try { reader.releaseLock(); } catch (e) { /* 已释放 */ }
  }
}

/**
 * 回来接上还在跑的那一轮（第一百三十三轮）。
 *
 * <p>发送时用的是 POST /ai/chat/stream 这条一次性连接；页面被导航带走，那条连接就没了。
 * 这里用发送时记下的 runId 重新挂上去：服务端先把它记下来的事件按序重放，然后接着直播。
 * 生成从来没有停过 —— 停的只是浏览器这一头。
 */
async function streamRunStream(runId, after, handlers, st) {
  var headers = { 'Accept': 'text/event-stream' };
  if (token()) headers.Authorization = 'Bearer ' + token();
  var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  if (st) { st.abort = ctrl; syncTurnUi(); }
  var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, REQUEST_TIMEOUT_MS) : null;
  var res;
  try {
    res = await fetch(API + '/ai/runs/stream?runId=' + encodeURIComponent(runId) + '&after=' + (after || 0),
      { method: 'GET', credentials: 'same-origin', headers: headers, signal: ctrl ? ctrl.signal : undefined });
  } finally { if (timer) clearTimeout(timer); }
  if (res.status === 401 || res.status === 403) { redirectToLogin(); throw new Error('未登录或无权限'); }
  if (!res.ok || !res.body) throw requestError('接不回这一轮（' + res.status + '）', { network: true });
  await readSse(res, handlers);
}

/** 单行时的高度，与同排按钮对齐；也是清空后要回到的高度。 */
var DRAFT_BASE_HEIGHT = 22;   // 一行起（输入框行高 22px；第三百零一轮照 Claude：空态文字和加号在框里垂直居中）
var DRAFT_MAX_HEIGHT = 200;
/**
 * 输入框自适应高度。先置 auto 再读 scrollHeight —— 不置的话 scrollHeight 会被
 * 当前高度撑住，内容变少时收不回去。
 */
/** 聊天框的草稿按 Notebook 分开存。 */
function chatDraftKey() { return 'chat.' + (state.notebookId || 'none'); }
/** 输入框高度只在这一处写（内联样式按文件只许降，见 InlineStyleRatchetTest）。 */
function setDraftHeight(el, px) { el.style.height = px + 'px'; }

function growDraft() {
  var el = $('#zq-draft');
  if (!el) return;
  el.style.height = 'auto';
  setDraftHeight(el, Math.max(DRAFT_BASE_HEIGHT, Math.min(el.scrollHeight, DRAFT_MAX_HEIGHT)));
  paintSlash();
}
function waitLocal(runId, assistant, sameNb, timeoutMs, st) {
  // 第一百三十六轮：外壳回 0 = 不限时（用户要把限时和限轮次去掉）—— 就不设兜底定时器，
  // 等 result / fatal，或者用户点停（点停会走 localCall({action:'stop'})，外壳照实交 result）。
  // 旧外壳没有这个字段时仍按 10 分钟兜底，免得真卡死时页面一直转圈。
  var budget = Number(timeoutMs);
  if (!Number.isFinite(budget) || budget < 0) budget = 600000;
  return new Promise(function (resolve) {
    var done = false, liveStepIds = new Set(), replayPending = true, terminal = null, liveDecisionEvents = [];
    function finish(d) {
      if (done) return;
      done = true;
      if (st) clearDecision(st);
      window.removeEventListener('zq-local', onEv);
      if (timer) clearTimeout(timer);
      resolve(d || { type: 'fatal', message: '本机代码助手没有交结果' });
    }
    function onEv(e, replay) {
      var d = (e && e.detail) || {};
      if (d.runId !== runId) return;
      if (d.type === 'question' || d.type === 'question_resolved') {
        // 取快照期间先存直播：已答可能先到，不能让快照里的旧问题随后复活。
        if (replayPending && replay !== true) { liveDecisionEvents.push(d); return; }
        if (st && d.type === 'question') {
          receiveDecision(st, { decisionId: d.decisionId || d.id, questions: d.questions, local: true });
        } else if (st) resolveDecision(st, d);
      }
      if (d.type === 'trace' && d.step) {
        liveStepIds.add(d.step.id);
        mergeTraceStep(assistant, d.step);
        if (st) persistTurn(st);
        if (sameNb()) renderAiMessages();
      }
      // 中途补充（第一百五十三轮）：模型读到了哪几句。回放快照时也走这里（已经处理过的不再提示）
      if (d.type === 'steered') {
        if (steerSettled(d.texts || [], 'delivered')) toast('模型已读到你的补充');
      }
      if (d.type === 'result' || d.type === 'fatal') {
        // result 可能在 resume 的应答之前到；先补齐历史步骤，再交给存档，不能抢先 ack 掉缓存。
        terminal = d;
        if (!replayPending) finish(d);
      }
    }
    // 0 = 不限：不设 timer。原来 budget + 30000 到点就 stop 并报「这一轮太久了」，
    // 一小时的活做到第 11 分钟被掐断，下一次还得从头再来。
    var timer = budget > 0 ? setTimeout(function () {
      localCall({ action: 'stop' }).catch(function () {});
      finish({ type: 'fatal', message: '这一轮太久了，已经停下' });
    }, budget + 30000) : null;
    window.addEventListener('zq-local', onEv);
    // 先监听，再取快照。离开期间的步骤 / 结果由外壳保留，回放与之后直播之间没有空档。
    localCall({ action: 'resume', runId: runId }).then(function (snapshot) {
      if (done) return;
      if (!snapshot) { replayPending = false; if (terminal) finish(terminal); return; }
      if (snapshot.found === false) {
        finish({ type: 'fatal', message: '本机任务已不在此窗口中，保留已收到的进度', missing: true }); return;
      }
      if (snapshot.found && st) clearSentDesktopDraft(st);
      // 快照取得期间直播可能更新同一步，不能用更旧的版本覆盖它。
      (snapshot.events || []).forEach(function (event) {
        if ((event.step && !liveStepIds.has(event.step.id)) || event.type === 'steered'
            || event.type === 'question' || event.type === 'question_resolved') onEv({ detail: event }, true);
      });
      if (snapshot.result) terminal = terminal || snapshot.result;
      replayPending = false;
      var decisions = liveDecisionEvents; liveDecisionEvents = [];
      decisions.forEach(function (d) { onEv({ detail: d }, true); });
      if (terminal) finish(terminal);
    }).catch(function () {
      // 旧外壳没有 resume，仍可接直播；不能让已收到的终态或待答问题被挂起。
      replayPending = false;
      liveDecisionEvents.splice(0).forEach(function (d) { onEv({ detail: d }, true); });
      if (terminal) finish(terminal);
    });
  });
}
/** 桌面应用里档位开着、选了文件夹：这一轮交给外壳，不走服务器的工作区（那碰不到这台电脑） */
async function sendDesktopTurn(txt, codeCommand) {
  var inp = $('#zq-draft'), folder = wsStatus && wsStatus.selectedRoot;
  if (!folder) { toast('先选一个项目文件夹', 'error'); return; }
  // 本机代码宿主读不到服务器上的附件：原来静默忽略，附件还留在输入框里，下一条消息可能把它带走（第三百零一轮 F52）。
  if ((state.pendingSources || []).length) {
    toast('本机代码模式还不能带附件：先切回普通聊天发，或把文件放进项目文件夹', 'error');
    return;
  }
  if (state.chatDraft) state.chatDraft.flush();
  var draftKey = state.chatDraft ? state.chatDraft.key() : null, sentNb = state.notebookId, sentLocal = localScope();
  // 所有请求上下文在第一个 await 前取快照，切去 B 不能让 A 带上 B 的历史、模型和档位。
  var packed = readCompact(sentNb);
  var all = (state.messages || []).filter(function (m) {
    return m && (m.role === 'user' || m.role === 'assistant') && m.content && m.status !== 'STREAMING';
  });
  var start = packed ? Math.min(Number(packed.count) || 0, all.length) : Math.max(0, all.length - 40);
  var history = packed ? [{ role: 'user', content: '【前情摘要：前面 ' + packed.count + ' 条已压缩】\n' + packed.text }] : [];
  // 带上消息号（第一百四十五轮）：本机代码助手在项目里记着这段对话的会话记录，拿消息号对账 —— 记录里有的不再拍扁放一遍
  history = history.concat(all.slice(start).map(function (m) {
    var item = { role: m.role, content: String(m.content).slice(0, 8000) };
    if (m.id != null) item.id = m.id;
    return item;
  }));
  var level = codeCommand === 'review' ? 'READ' : (wsStatus && wsStatus.selectedMode) || 'READ';
  if (['READ', 'WRITE', 'EXEC'].indexOf(level) < 0) level = 'READ';
  var modelSel = $('#zq-model');
  // 这段对话在项目里的会话记录（第一百四十五轮）：一个对话一份，命令行 /resume 看得见、接得上；「默认对话」没有 Notebook 号。
  // 命令行来的对话（第一百四十六轮）用那段命令行会话自己的 id：接着的是同一份记录
  var nbRow = (state.notebooks || []).find(function (x) { return sentNb != null && Number(x.id) === Number(sentNb); });
  // 看着命令行记录发斜杠命令时，没有笔记本号。空号会记成 app-default，几段记录变成同一段。
  var sessionId = sentLocal ? sentLocal.id
    : (nbRow && nbRow.clientSessionId ? String(nbRow.clientSessionId) : 'app-' + (sentNb == null ? 'default' : sentNb));
  var body = { action: 'run', folder: folder, message: txt, history: history, sessionId: sessionId,
    model: modelSel && modelSel.value ? Number(modelSel.value) : null, effort: aiEffort, level: level, userDecision: true };
  if (codeCommand) body.command = codeCommand;
  var clientKey = 'local-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  var user = { role: 'user', content: txt, _clientKey: clientKey + '-user' };
  var assistant = { role: 'assistant', content: '', status: 'STREAMING', _clientKey: clientKey,
    requestId: clientKey, _startedAt: nowMs(), steps: { steps: [] } };
  var st = { nb: sentNb, localChat: sentLocal, ctxKey: ctxKey(), assistant: assistant, user: user, sameNb: function () { return sameChat(sentNb, sentLocal); },
    desktopInfo: { folder: folder, message: txt, command: codeCommand || '', draftKey: draftKey, timeoutMs: 0 } };
  inp.value = ''; setDraftHeight(inp, DRAFT_BASE_HEIGHT); paintSlash();
  state.messages.push(user, assistant);
  state.chatFollow = true;
  beginTurn(st); renderAiMessages();
  try {
    await safe('本机代码', async function () {
      var token = await desktopCodeToken();
      if (!token) throw requestError('没拿到本机代码的登录令牌');
      body.token = token;
      body.clientRunId = clientKey;
      // 编号在调用外壳前写下；即使原页面没等到回复就离开，新页面仍能找到已经启动的任务。
      st.runId = clientKey;
      persistTurn(st, true);
      var reply;
      try { reply = await localCall(body); }
      catch (e) { clearRunningTurn(sentNb, st.runId, sentLocal); st.runId = null; throw e; }
      if (!reply || !reply.runId) { clearRunningTurn(sentNb, st.runId, sentLocal); st.runId = null; throw requestError('本机代码助手没有开始'); }
      st.runId = reply.runId; assistant.requestId = reply.runId;
      st.desktopInfo.timeoutMs = reply.timeoutMs;
      persistTurn(st, true);
      clearSentDesktopDraft(st); // 外壳确认启动就清草稿，不能直到 done 才清
      var result = await waitLocal(st.runId, assistant, st.sameNb, reply.timeoutMs, st);
      await finishDesktopTurn(st, result);
    });
  } finally {
    persistTurn(st, true);
    endTurn(st);
    if (!st.runId && st.sameNb()) {
      var at = state.messages.indexOf(assistant);
      if (at > 0 && state.messages[at - 1] === user) state.messages.splice(at - 1, 2);
      renderAiMessages();
      if (inp && !inp.value.trim()) { inp.value = txt; growDraft(); }
    }
    pumpSendQueue();
  }
}
function clearSentDesktopDraft(st) {
  var info = st.desktopInfo;
  if (info.draftKey) drafts.clearIf(info.draftKey, info.message);
  var inp = $('#zq-draft');
  // 恢复草稿可能先于 resume。已发送的同一段字不能重新躺进输入框，新写的草稿则不动。
  if (st.sameNb() && inp && inp.value.trim() === String(info.message || '').trim()) {
    inp.value = ''; setDraftHeight(inp, DRAFT_BASE_HEIGHT); paintSlash();
  }
}
// 完成只负责存档；任务及事件由外壳持有。存档回应丢失也用同一个幂等键重试，不造第二份对话。
async function finishDesktopTurn(st, result) {
  var assistant = st.assistant, info = st.desktopInfo;
  // 补了但模型没读到的（最后一刻才到、宿主在收尾）：变回排队、排到最前面，这一轮存完档就发（第一百五十三轮）
  if (result && Array.isArray(result.leftover) && steerSettled(result.leftover, 'returned')) {
    toast('补充没赶上这一轮，它一结束就发');
  }
  // 这段会话在命令行里正在跑一轮（第一百四十六轮，宿主拿不到锁）：这一句没发出去，不存进对话 ——
  // 存了的话，下一轮宿主对账时会把它当成「别处说过的话」补进会话。字放回输入框，说一声
  if (result && result.busy) {
    st.completed = true;
    clearRunningTurn(st.nb, st.runId, st.localChat);
    localCall({ action: 'ack', runId: st.runId }).catch(function () {});
    endTurn(st);
    if (st.sameNb()) {
      var at = state.messages.indexOf(assistant);
      if (at > 0 && state.messages[at - 1] === st.user) state.messages.splice(at - 1, 2);
      else if (at >= 0) state.messages.splice(at, 1);
      var inp = $('#zq-draft');
      if (inp && !inp.value.trim()) { inp.value = info.message; growDraft(); }
      renderAiMessages();
    }
    toast(String(result.conclusion || '这段会话在别处正在跑一轮，等它说完再发'), 'warn');
    return;
  }
  if (!result.missing) {
    assistant.content = String(result.conclusion || (result.type === 'fatal' ? result.message : '') || '').trim() || '（没有结论）';
  }
  assistant.status = result.type === 'fatal' ? 'ERROR' : 'DONE';
  if (result.type === 'fatal') assistant.errorMessage = result.message || '本机代码助手没有做完';
  info.result = result;
  // 上下文占用（第二百六十五轮）：本机宿主跑完时交回的拆分（老外壳没有这一项就没有）
  if (result && result.contextUsage) rememberContextUsage(result.contextUsage, st.ctxKey, 'desktop');
  clearDecision(st);
  persistTurn(st, true); // 未存档成功的终态也保留，离页回来还能继续存档
  if (st.sameNb()) renderAiMessages();
  var saved = await api.post('/ai/desktop-turn', {
    notebookId: st.nb || null, message: info.message, conclusion: assistant.content,
    steps: assistant.steps || { steps: [] }, drafts: result.drafts || [], folder: info.folder, command: info.command,
    contextUsage: result.contextUsage
  }, { 'Idempotency-Key': 'desktop-turn-' + st.runId });
  if (!saved || !saved.userMessageId) throw requestError('结果已保留，聊天存档未确认，请稍后回来同步');
  clearSentDesktopDraft(st);
  st.completed = true;
  clearRunningTurn(st.nb, st.runId, st.localChat);
  localCall({ action: 'ack', runId: st.runId }).catch(function () {});
  endTurn(st);
  if (st.sameNb()) { await loadAiMessages(); await renderAgentPanels(); loadLocalChats(); }
}
async function resumeDesktopTurn(info) {
  if (!inDesktop() || currentTurn()) return;
  var assistant = state.messages.find(function (m) {
    return m.role === 'assistant' && m._clientKey === (info.assistant && info.assistant._clientKey);
  }) || info.assistant;
  if (!assistant) return;
  var resumedLocal = info.localId ? { id: info.localId, folder: info.localFolder || '' } : null;
  var st = { nb: info.nb, localChat: resumedLocal, ctxKey: info.ctxKey || ctxKey(), runId: info.runId, assistant: assistant, user: info.user,
    desktopInfo: { folder: info.folder, message: info.message, command: info.command || '', draftKey: info.draftKey,
      timeoutMs: info.timeoutMs, result: info.result }, sameNb: function () { return sameChat(info.nb, resumedLocal); } };
  beginTurn(st);
  state.messages = mergeRunningMessages(state.messages);
  renderAiMessages();
  try {
    if (info.result) clearSentDesktopDraft(st);
    var result = info.result || await waitLocal(st.runId, assistant, st.sameNb, info.timeoutMs, st);
    await finishDesktopTurn(st, result);
  } catch (e) {
    toast('本机进度已保留，暂时没能同步聊天存档', 'warn');
  } finally {
    persistTurn(st, true);
    endTurn(st);
    if (st.sameNb()) renderAiMessages();
    pumpSendQueue();
  }
}

/**
 * 一轮回答的「记号」（第一百三十三轮）。
 *
 * <p>发送时记下 runId；页面被导航带走、再回来时靠它从 /ai/runs/stream?runId=… 接上。
 * 正常收到 done / error 就清掉 —— 留着的话下次进页面会去接一轮早就结束的回答。
 */
var RUNNING_KEY = 'zq.ai.running';
// 运行属于会话，不属于当前页面。切换只换观察窗口，不结束任务、不替换流持有的消息对象。
var chatTurns = {};
/** 正在看的命令行记录。空白新对话和有笔记本号的对话不是这一类。 */
function localScope() {
  if (state.transcriptOnly && state.localChatId) return { id: String(state.localChatId), folder: state.localChatFolder || '' };
  return null;
}
function turnKey(nb, local) {
  if (local && local.id) return 'local:' + folderKey(local.folder || '') + '\n' + local.id;
  return String(nb == null ? 'none' : nb);
}
function viewTurnKey() { return turnKey(state.notebookId, localScope()); }
/** 这一轮是不是现在看着的这段。空的笔记本号不能把几段命令行记录当成同一段。 */
function sameChat(sentNb, sentLocal) {
  if ((sentNb == null ? null : sentNb) !== (state.notebookId == null ? null : state.notebookId)) return false;
  var here = localScope();
  if (sentLocal && sentLocal.id) return !!(here && here.id === String(sentLocal.id) && folderKey(here.folder) === folderKey(sentLocal.folder));
  return !here;
}
function runningStorageKey(nb, local) {
  return RUNNING_KEY + '.' + String(state.user && state.user.id != null ? state.user.id : 'anonymous') + '.' + turnKey(nb, local);
}
function runningTurn(nb, local) {
  if (arguments.length === 0) { nb = state.notebookId; local = localScope(); }
  try {
    var key = runningStorageKey(nb, local && local.id ? local : null), raw = sessionStorage.getItem(key);
    // 接住旧版单个记号；新版按用户、会话分开，不会被另一个后台任务覆盖。
    if (!raw && !(local && local.id)) {
      var legacy = JSON.parse(sessionStorage.getItem(RUNNING_KEY) || 'null');
      if (legacy && legacy.nb === nb) {
        raw = JSON.stringify(legacy);
        sessionStorage.setItem(key, raw);
        sessionStorage.removeItem(RUNNING_KEY);
      }
    }
    if (!raw) return null;
    var info = JSON.parse(raw);
    // 服务器流是 4 小时，结束后重放保留 5 分钟；本机不限时，以外壳的任务状态为准。
    var expectLocal = local && local.id ? local : null;
    if (!info || !info.runId
        || (expectLocal ? (String(info.localId || '') !== String(expectLocal.id) || folderKey(info.localFolder) !== folderKey(expectLocal.folder)) : (info.nb !== (nb || null) || info.localId))
        || (info.kind !== 'desktop' && Date.now() - Number(info.at || 0) > 245 * 60 * 1000)) {
      sessionStorage.removeItem(key); return null;
    }
    return info;
  } catch (e) { return null; }
}
function markRunningTurn(runId, nb, messageId) {
  try {
    var old = runningTurn(nb);
    var info = old && String(old.runId) === String(runId) ? old : { runId: runId, nb: nb || null, at: Date.now() };
    info.msg = messageId || info.msg || null;
    sessionStorage.setItem(runningStorageKey(nb), JSON.stringify(info));
  } catch (e) { /* 隐私模式 */ }
}
function clearRunningTurn(nb, runId, local) {
  if (arguments.length === 0) { nb = state.notebookId; local = localScope(); }
  try {
    var info = runningTurn(nb, local);
    if (!runId || !info || String(info.runId) === String(runId)) sessionStorage.removeItem(runningStorageKey(nb, local && local.id ? local : null));
  } catch (e) { /* 同上 */ }
}
function persistTurn(st, force) {
  if (!st || !st.runId || st.completed || st.dropped || st.failed) return;
  if (!force && Date.now() - (st.persistedAt || 0) < 500) return;
  st.persistedAt = Date.now();
  try {
    var local = st.localChat && st.localChat.id ? st.localChat : null;
    var old = runningTurn(st.nb, local);
    var info = old && String(old.runId) === String(st.runId) ? old : { runId: st.runId, nb: st.nb || null, at: Date.now() };
    info.runId = st.runId;
    info.msg = st.assistant.id || null;
    info.assistant = st.assistant;
    info.user = st.user || null;
    info.localId = local ? local.id : '';
    info.localFolder = local ? local.folder || '' : '';
    if (st.desktopInfo) Object.assign(info, st.desktopInfo, { kind: 'desktop' });
    info.localId = local ? local.id : '';
    info.localFolder = local ? local.folder || '' : '';
    sessionStorage.setItem(runningStorageKey(st.nb, local), JSON.stringify(info));
  } catch (e) { /* 存储满时仍由后台任务 / 服务端消息列表恢复，不取消任务 */ }
}
function currentTurn() { return chatTurns[viewTurnKey()]; }
/** 切回这段记录时，把还在跑的那两条接回来；这一轮已经结束的排队在这里补发。 */
function restoreLiveTurn() {
  var live = currentTurn();
  if (live && live.sameNb && live.sameNb()) state.messages = mergeRunningMessages(state.messages);
  else if (!live) pumpSendQueue();
}
function syncTurnUi(viewOverride) {
  var st = currentTurn();
  var view = viewOverride || currentDecision();
  var planWait = isPlanDecision(view);
  state.aiSending = !!st;
  state.streamAbort = st && st.abort || null;
  var button = $('#zq-send');
  if (button) {
    // 计划在等用户批准时模型没有在生成：不要再转圈，也不要把发送说成「生成中」。
    button.classList.toggle('is-busy', !!st && !planWait);
    button.setAttribute('aria-label', !st ? '发送（回车）' : planWait ? '计划等待批准' : '生成中（发送 = 补充给这一轮）');
  }
  // 本机代码模式原来没有停止入口：唯一的 stop 调用是「0 = 不限」时永远不触发的旧定时器（第三百零一轮 F72）。
  var stop = $('#zq-stop');
  if (stop) stop.hidden = !(st && st.desktopInfo);
  renderDecision(viewOverride);
}
function stopDesktopTurn() {
  var st = currentTurn();
  if (!st || !st.desktopInfo) return;
  try {
    var pending = localCall({ action: 'stop' });
    if (pending && pending.catch) pending.catch(function () { /* 外壳没接住：终态会照实回来 */ });
  } catch (e) { /* 外壳不在：没什么可停的 */ }
  toast('正在停下本机这一轮');
}
function beginTurn(st) {
  st.turnKey = st.turnKey || turnKey(st.nb, st.localChat);
  chatTurns[st.turnKey] = st;
  syncTurnUi();
  if (st.sameNb()) stopStreamWatch();
}
function endTurn(st) {
  var key = st.turnKey || turnKey(st.nb, st.localChat);
  if (chatTurns[key] === st) delete chatTurns[key];
  syncTurnUi();
}
function mergeRunningMessages(list) {
  var out = (list || []).slice(), st = currentTurn(), info = runningTurn();
  var assistant = st ? st.assistant : info && info.assistant;
  var user = st ? st.user : info && info.user;
  if (!assistant) return out;
  [user, assistant].forEach(function (live) {
    if (!live) return;
    var at = out.findIndex(function (m) {
      return (live.id != null && String(m.id) === String(live.id))
        || (live._clientKey && m._clientKey === live._clientKey);
    });
    if (at < 0) {
      // 本机任务还没写完，云端自然没有这两条；后台仍在跑，就保留它们。
      if (st || info && info.kind === 'desktop') out.push(live);
      return;
    }
    var saved = out[at];
    if (String(saved.status || '').toUpperCase() !== 'STREAMING' && live.role === 'assistant') return;
    if (st) {
      // SSE 必须继续写同一个对象。列表回包即使慢一拍也不能覆盖已渲染的进度。
      live.id = saved.id;
      out[at] = live;
    } else {
      if (String(live.content || '').length > String(saved.content || '').length) saved.content = live.content;
      if (String(live.reasoningSummary || '').length > String(saved.reasoningSummary || '').length) saved.reasoningSummary = live.reasoningSummary;
      (live.steps && live.steps.steps || []).forEach(function (step) {
        var current = (saved.steps && saved.steps.steps || []).find(function (s) { return s.id === step.id; });
        // 库里的步骤可能已比离页快照更新；同一步以库为准，只补快照独有的步骤。
        if (!current) mergeTraceStep(saved, step);
      });
    }
  });
  return out;
}
var turnLifecycleBound = false;
function bindTurnLifecycle() {
  if (turnLifecycleBound) return;
  turnLifecycleBound = true;
  window.addEventListener('pagehide', function () {
    Object.keys(chatTurns).forEach(function (key) { persistTurn(chatTurns[key], true); });
  });
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) loadAiMessages().then(renderAgentPanels).catch(function () {});
  });
}

var decisionRuns = {};
var DECISION_OTHER = '__other__';
// 计划答案交给本机宿主后，如果桥一直不回音（旧外壳 / 宿主卡住），不能让右侧面板永远停在「提交中」。
var DECISION_SUBMIT_TIMEOUT_MS = 15000;

function createDecisionView(runId, nb, data, localChat) {
  return { runId: runId, nb: nb || null, decisionId: String(data.decisionId || ''), local: data.local === true,
    localId: localChat && localChat.id ? String(localChat.id) : '', folder: localChat && localChat.folder || '',
    questions: Array.isArray(data.questions) ? data.questions : [], index: 0, answers: {}, submitting: false, error: '' };
}

function decisionComplete(view) {
  return !!(view && view.questions.length && view.questions.every(function (q) {
    var answer = view.answers[q.id];
    return answer && (answer.optionId !== DECISION_OTHER || String(answer.otherText || '').trim().length > 0);
  }));
}

function decisionPayload(view) {
  return { cancelled: false, answers: view.questions.map(function (q) {
    var answer = view.answers[q.id];
    var out = { questionId: q.id, optionId: answer.optionId };
    if (answer.optionId === DECISION_OTHER) out.otherText = String(answer.otherText || '').trim();
    return out;
  }) };
}

function decisionHere(view) {
  if (!view) return false;
  var here = localScope();
  if (here) return !!view.localId && view.localId === here.id && folderKey(view.folder) === folderKey(here.folder);
  if (view.localId) return false;
  return view.nb === (state.notebookId || null);
}
function currentDecision() {
  var values = Object.keys(decisionRuns).map(function (key) { return decisionRuns[key]; });
  for (var i = values.length - 1; i >= 0; i--) if (decisionHere(values[i])) return values[i];
  return null;
}

function receiveDecision(st, data) {
  var view = createDecisionView(st.runId, st.nb, data, st.localChat);
  decisionRuns[String(st.runId)] = view;
  if (st.sameNb()) syncTurnUi(view);
}

function resolveDecision(st, data) {
  var key = String(st.runId), view = decisionRuns[key];
  if (view && String(data.decisionId || '') === view.decisionId) delete decisionRuns[key];
  if (st.sameNb()) syncTurnUi();
}

function clearDecision(st) {
  delete decisionRuns[String(st.runId)];
  if (st.sameNb()) syncTurnUi();
}

function isPlanDecision(view) {
  var question = view && view.questions && view.questions.length === 1 ? view.questions[0] : null;
  return !!(question && (question.id === 'plan' || question.header === '计划'));
}
/** 计划正文的第一个标题（Markdown 的 # / ##，去掉强调符号）；没有就取第一行。对话里的计划卡片用它当标题。 */
function planTitleOf(markdown) {
  var lines = String(markdown || '').split('\n');
  for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^\s*#{1,6}\s+(.+?)\s*#*\s*$/);
    if (m) return m[1].replace(/[*_`~]/g, '').trim();
  }
  for (var j = 0; j < lines.length; j++) {
    var text = lines[j].replace(/^\s*[-*>]\s*/, '').trim();
    if (text) return text.replace(/[*_`~]/g, '').slice(0, 80);
  }
  return '计划';
}
/** 对话里的计划卡片照 Claude 的四项：拒绝、继续改计划、接受、接受并使用自动模式。 */
function planCardActions(view) {
  var revise = '<button type="button" class="zq-plan-action" data-decision-option="revise">继续改计划</button>';
  var ask = '<button type="button" class="zq-plan-action is-primary" data-decision-option="ask">接受</button>';
  // Claude 的最后一个接受按钮带一个下拉：同一份 auto / ask 的两种走法。主按钮直接 auto，箭头才展开。
  var auto = '<span class="zq-plan-split">'
    + '<button type="button" class="zq-plan-action is-primary" data-decision-option="auto">接受并使用自动模式</button>'
    + '<button type="button" class="zq-plan-more" data-plan-more aria-haspopup="menu" aria-expanded="false" aria-label="更多接受方式">' + icon('chevron-down') + '</button>'
    + '<span class="zq-plan-mode-menu" role="menu" hidden>'
    + '<button type="button" role="menuitem" class="zq-plan-mode" data-decision-option="ask">接受并逐步确认</button>'
    + '<button type="button" role="menuitem" class="zq-plan-mode" data-decision-option="auto">接受并使用自动模式</button>'
    + '</span></span>';
  var reject = view.local ? '<button type="button" class="zq-plan-action" data-decision-cancel>拒绝</button>' : '';
  // 旧宿主只有两项时也给出这一套：编号就是宿主认识的 auto / ask / revise。
  return reject + revise + ask + auto;
}
/**
 * 计划卡跟着对话一起滚（第三百零六轮）：第一次到达时把卡带到可见范围。
 *
 * <p>卡在 `#zq-chat` 里、是消息后面的最后一项。用 `block:'nearest'` 只走最短的那一段：
 * 卡比对话区矮时整张露出来（按钮和标题都在），比对话区高时先露出按钮那一端；
 * 之后用户往上翻，卡就跟着对话一起往下走，不再像以前那样钉在输入框上方。
 */
function revealPlanCard(card) {
  var host = $('#zq-chat');
  if (!host || !card || card.hidden || typeof card.scrollIntoView !== 'function') return;
  var go = function () {
    if (!card.hidden) card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
  else go();
}
function renderDecision(viewOverride) {
  var panel = $('#zq-decision');
  var planHost = $('#zq-plan-panel');
  var planCard = $('#zq-plan-card');
  if (!panel) return;
  var view = viewOverride || currentDecision();
  var plan = isPlanDecision(view);
  if (planHost) {
    planHost.hidden = !plan;
    if (!plan) planHost.innerHTML = '';
  }
  if (planCard) {
    planCard.hidden = !plan;
    if (!plan) planCard.innerHTML = '';
  }
  if (plan) {
    panel.hidden = true;
    panel.innerHTML = '';
    var question = view.questions[0];
    var planMarkdown = typeof renderMarkdown === 'function' ? renderMarkdown(question.question || '') : esc(question.question || '');
    var side = document.querySelector('[data-zq-collapse="right"]');
    // Claude：计划先收起右侧的主面板，内容放在对话里的提案卡里；卡片自己可以往下滑，「打开计划」再展开右侧。
    if (side && !view.planPaneOpened) side.classList.add('zq-collapsed');
    var paneOpen = !!(side && !side.classList.contains('zq-collapsed'));
    planHost.dataset.decisionRun = String(view.runId || '');
    planHost.innerHTML = '<div class="zq-plan-panel-head">' + icon('layout-dashboard') + '<strong>计划</strong><span>批准之后才开始改</span>'
      + '<button type="button" class="zq-plan-collapse" data-plan-collapse aria-label="收起计划面板" title="收起">' + icon('chevron-right') + '</button></div>'
      + '<div class="zq-plan-body zq-plan-prose">' + planMarkdown + '</div>'
      + (view.error ? '<div class="zq-decision-error" role="alert">' + esc(view.error) + '</div>' : '')
      + (view.submitting ? '<p class="zq-plan-wait">正在提交…</p>' : '');
    if (planCard) {
      // 先确保卡在对话滚动区里（静态页面可能被旧结构 / 测试替身放在外面）。
      var chatHost = $('#zq-chat');
      if (chatHost && planCard.parentNode !== chatHost) chatHost.appendChild(planCard);
      planCard.dataset.decisionRun = String(view.runId || '');
      planCard.classList.toggle('is-pane-open', paneOpen);
      planCard.innerHTML = '<div class="zq-plan-card-head"><span class="zq-plan-card-kicker">AI 提出了一个计划</span>'
        + '<button type="button" class="zq-plan-open" data-plan-open>打开计划</button></div>'
        + '<strong class="zq-plan-card-title">' + esc(planTitleOf(question.question)) + '</strong>'
        + '<div class="zq-plan-card-body zq-plan-prose">' + planMarkdown + '</div>'
        + '<div class="zq-plan-card-actions">' + planCardActions(view) + '</div>'
        + (view.error ? '<div class="zq-decision-error" role="alert">' + esc(view.error) + '</div>' : '')
        + (view.submitting ? '<p class="zq-plan-wait">正在提交…</p>' : '');
      // 只在第一次到达时带过去；提交中 / 报错重画不把人从别处拽回来。
      if (!view.planRevealed) {
        view.planRevealed = true;
        revealPlanCard(planCard);
      }
    }
    return;
  }
  panel.hidden = !view;
  if (!view) { panel.innerHTML = ''; return; }
  var question = view.questions[view.index];
  if (!question) { panel.hidden = true; panel.innerHTML = ''; return; }
  var answered = view.questions.filter(function (q) { return !!view.answers[q.id]; }).length;
  var options = question.options.map(function (option) {
    var selected = view.answers[question.id] && view.answers[question.id].optionId === option.id;
    return '<button type="button" class="zq-decision-option" role="radio" aria-checked="' + (selected ? 'true' : 'false')
      + '" data-decision-option="' + esc(option.id) + '"><span class="zq-decision-option-head">' + esc(option.label)
      + (option.recommended ? '<span class="zq-decision-recommended">（推荐）</span>' : '') + '</span>'
      + (option.description ? '<span class="zq-decision-option-desc">' + esc(option.description) + '</span>' : '') + '</button>';
  }).join('');
  if (question.allowOther) {
    var otherSelected = view.answers[question.id] && view.answers[question.id].optionId === DECISION_OTHER;
    options += '<button type="button" class="zq-decision-option" role="radio" aria-checked="' + (otherSelected ? 'true' : 'false')
      + '" data-decision-option="' + DECISION_OTHER + '"><span class="zq-decision-option-head">其他输入…</span>'
      + '<span class="zq-decision-option-desc">以上方案都不合适时，自己写一种</span></button>';
    if (otherSelected) {
      options += '<textarea class="zq-decision-other" data-decision-other rows="3" maxlength="2000" aria-label="其他输入" placeholder="写下你的方案或补充说明">'
        + esc((view.answers[question.id] && view.answers[question.id].otherText) || '') + '</textarea>';
    }
  }
  var complete = decisionComplete(view);
  panel.innerHTML = '<div class="zq-decision-head"><div class="zq-decision-kicker">需要你决定'
    + (question.header ? ' · ' + esc(question.header) : '') + '<span class="zq-decision-count">第 ' + (view.index + 1) + ' / ' + view.questions.length + ' 题</span></div>'
    + '<div class="zq-decision-nav"><button type="button" class="zq-composer-icon" data-decision-move="-1" aria-label="上一题" title="上一题">' + icon('chevron-left') + '</button>'
    + '<button type="button" class="zq-composer-icon" data-decision-move="1" aria-label="下一题" title="下一题">' + icon('chevron-right') + '</button></div></div>'
    + '<div class="zq-decision-question">' + esc(question.question) + '</div>'
    + '<div class="zq-decision-options" role="radiogroup" aria-label="候选方案">' + options + '</div>'
    + (view.error ? '<div class="zq-decision-error" role="alert">' + esc(view.error) + '</div>' : '')
    + '<div class="zq-decision-foot"><span class="zq-decision-progress">已答 ' + answered + ' / ' + view.questions.length + ' 题</span>'
    + '<button type="button" class="zq-btn" data-decision-submit ' + (!complete || view.submitting ? 'disabled' : '') + '>'
    + (view.submitting ? '提交中…' : '提交答案') + '</button></div>';
}

function closePlanMenus(except) {
  var menus = document.querySelectorAll('.zq-plan-mode-menu');
  Array.prototype.forEach.call(menus, function (menu) {
    if (except && except.contains(menu)) return;
    menu.hidden = true;
    var split = menu.parentElement;
    var more = split && split.querySelector('[data-plan-more]');
    if (more) more.setAttribute('aria-expanded', 'false');
  });
}
function bindDecisionPanel() {
  if (!document.__zqPlanMenusBound) {
    document.__zqPlanMenusBound = true;
    document.addEventListener('click', function (event) {
      if (!event.target.closest || !event.target.closest('.zq-plan-split')) closePlanMenus();
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') closePlanMenus();
    });
  }
  ['#zq-decision', '#zq-plan-panel', '#zq-plan-card'].forEach(function (sel) {
    var panel = $(sel);
    if (panel && !panel.dataset.decisionBound) {
      panel.dataset.decisionBound = '1';
      bindOneDecisionPanel(panel);
    }
  });
}
function bindOneDecisionPanel(panel) {
  panel.addEventListener('click', function (event) {
    // 计划卡片 / 右侧栏可能落在切换对话之后的旧视图上：优先用当前视图，找不到就用这块面板最后画的 run。
    var view = currentDecision() || decisionRuns[String(panel.dataset.decisionRun || '')] || null;
    if (!view) return;
    if (event.target.closest('[data-plan-more]')) {
      var split = event.target.closest('.zq-plan-split');
      var menu = split && split.querySelector('.zq-plan-mode-menu');
      if (menu) {
        menu.hidden = !menu.hidden;
        var more = split.querySelector('[data-plan-more]');
        if (more) more.setAttribute('aria-expanded', menu.hidden ? 'false' : 'true');
      }
      return;
    }
    if (event.target.closest('[data-plan-open]')) {
      view.planPaneOpened = true;
      var side = document.querySelector('[data-zq-collapse="right"]');
      if (side) {
        side.classList.remove('zq-collapsed');
        if (side.scrollIntoView) side.scrollIntoView({ block: 'nearest' });
      }
      syncTurnUi(view);
      return;
    }
    if (event.target.closest('[data-plan-collapse]')) {
      view.planPaneOpened = false;
      var pane = document.querySelector('[data-zq-collapse="right"]');
      if (pane) pane.classList.add('zq-collapsed');
      syncTurnUi(view);
      return;
    }
    var cancel = event.target.closest('[data-decision-cancel]');
    if (cancel) {
      // 计划答案交出去之后桥不回音：这里也能退出，不把右侧面板锁死。
      view.submitSeq = (view.submitSeq || 0) + 1;
      view.submitting = false;
      if (view.local) {
        try {
          var stopping = localCall({ action: 'stop' });
          if (stopping && stopping.catch) stopping.catch(function () { /* 外壳没接住，终态照实回来 */ });
        } catch (e) { /* 外壳不在 */ }
      }
      delete decisionRuns[String(view.runId)];
      syncTurnUi();
      toast('已停止这一轮');
      return;
    }
    if (view.submitting) return;
    var move = event.target.closest('[data-decision-move]');
    if (move) {
      var delta = Number(move.dataset.decisionMove) || 0;
      view.index = (view.index + delta + view.questions.length) % view.questions.length;
      view.error = '';
      renderDecision();
      return;
    }
    var option = event.target.closest('[data-decision-option]');
    if (option) {
      var question = view.questions[view.index], previous = view.answers[question.id];
      view.answers[question.id] = { optionId: option.dataset.decisionOption };
      if (isPlanDecision(view)) {
        view.error = '';
        submitDecision(view);
        return;
      }
      if (option.dataset.decisionOption === DECISION_OTHER) view.answers[question.id].otherText = previous && previous.optionId === DECISION_OTHER ? previous.otherText || '' : '';
      view.error = '';
      renderDecision();
      if (option.dataset.decisionOption === DECISION_OTHER) {
        var input = panel.querySelector('[data-decision-other]');
        if (input) input.focus();
      }
      return;
    }
    if (event.target.closest('[data-decision-submit]')) submitDecision(view);
  });
  panel.addEventListener('input', function (event) {
    if (!event.target.matches('[data-decision-other]')) return;
    var view = currentDecision();
    if (!view) return;
    var question = view.questions[view.index];
    if (!view.answers[question.id] || view.answers[question.id].optionId !== DECISION_OTHER) return;
    view.answers[question.id].otherText = event.target.value;
    var submit = panel.querySelector('[data-decision-submit]');
    if (submit) submit.disabled = !decisionComplete(view) || view.submitting;
  });
  panel.addEventListener('keydown', function (event) {
    if (event.target.matches('textarea, input') || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    var view = currentDecision();
    if (!view || view.submitting) return;
    event.preventDefault();
    var delta = event.key === 'ArrowLeft' ? -1 : 1;
    view.index = (view.index + delta + view.questions.length) % view.questions.length;
    renderDecision();
  });
}

/** 计划被接受后把页面左下角的档位一起换掉：auto → EXEC，ask → WRITE；下一轮 level 也跟着走。 */
function applyPlanTier(answer) {
  var id = answer && answer.optionId;
  if (id !== 'auto' && id !== 'ask') return;
  if (!wsStatus) return;
  var mode = id === 'auto' ? 'EXEC' : 'WRITE';
  if ((wsStatus.selectedMode || 'OFF') === mode) return;
  var root = wsStatus.selectedRoot || '';
  wsStatus = Object.assign({}, wsStatus, { selectedMode: mode });
  paintWorkspaceChoice();
  switchWorkspace(mode, root, true);
}

async function submitDecision(view) {
  if (!decisionComplete(view) || view.submitting) return;
  view.submitting = true;
  view.submitSeq = (view.submitSeq || 0) + 1;
  var seq = view.submitSeq;
  view.error = '';
  renderDecision();
  // 本机桥没有回音时别把面板锁死：15 秒后放回可点状态，并给一个「停止这一轮」的出口。
  var timer = setTimeout(function () {
    if (view.submitSeq !== seq || !view.submitting) return;
    view.submitSeq += 1;
    view.submitting = false;
    view.error = '本机代码助手没有回应，计划还在这里；可以再点一次，或点「停止这一轮」';
    renderDecision(view);
  }, DECISION_SUBMIT_TIMEOUT_MS);
  try {
    var payload = decisionPayload(view);
    var result = view.local
      ? await localCall(Object.assign({ action: 'answer', runId: view.runId, decisionId: view.decisionId }, payload))
      : await api.post('/ai/runs/' + encodeURIComponent(view.runId) + '/decisions/' + encodeURIComponent(view.decisionId) + '/answer', payload);
    if (view.submitSeq !== seq) return;
    if (!result || result.accepted !== true) {
      view.submitting = false;
      view.error = result && result.error || '这批问题已经失效，请等当前回答结束';
      renderDecision(view);
      return;
    }
    if (isPlanDecision(view)) applyPlanTier(view.answers[view.questions[0].id]);
    delete decisionRuns[String(view.runId)];
    syncTurnUi();
  } catch (e) {
    if (view.submitSeq !== seq) return;
    view.submitting = false;
    view.error = '答案没有确认提交，请检查网络后重试';
    renderDecision(view);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 一条流事件的落地（第一百三十三轮）：发送时和「回来接上」时用的是同一份。
 *
 * <p>两份实现迟早分叉，而分叉的表现就是「刷新之后和没刷新长得不一样」—— 那正是这一轮要修的东西。
 *
 * <p>st：{ assistant, sameNb, reasoningMode, stored, dropped, completed, failed, marked }
 */
function makeStreamApplier(st) {
  var assistant = st.assistant;
  if (st.nb === undefined) st.nb = state.notebookId;
  if (st.ctxKey === undefined) st.ctxKey = ctxKey();
  return function (event, data) {
    data = data || {};
    st.gotEvent = true;
    // 第一条事件就绑定数据库 ID，而不是等 done；切回会话时靠 ID 把流和列表里的消息对上。
    if (data.assistantMessageId) assistant.id = data.assistantMessageId;
    if (data.userMessageId && st.user) st.user.id = data.userMessageId;
    if (!assistant.requestId && data.requestId) assistant.requestId = data.requestId;
    if (!st.marked && data.agentRunId) {
      st.marked = true;
      st.runId = data.agentRunId;
      assistant.agentRunId = data.agentRunId;
      markRunningTurn(data.agentRunId, st.nb, data.assistantMessageId || assistant.id);
    }
    if (!st.stored && data && data.userMessageId) {
      st.stored = true;
      if (st.onStored) st.onStored();
    }
    if (event === 'message.delta') {
      var text = data.text || data.delta || data.content || '';
      if (st.replay) {
        st.replayContent = (st.replayContent || '') + text;
        var previousContentLength = String(assistant.content || '').length;
        // 全量重放在旁边累计，追上快照之后才替换；不先清空、不重复追加已看过的内容。
        if (st.replayContent.length >= previousContentLength) assistant.content = st.replayContent;
        if (st.replayContent.length > previousContentLength) { assistant._activityPhase = 'writing'; assistant._processing = ''; }
      } else {
        assistant.content = (assistant.content || '') + text;
        assistant._activityPhase = 'writing'; assistant._processing = '';
      }
      // 只改这一条气泡。退回全量渲染的两种情形：节点还没渲染出来（第一个增量），
      // 或 DOM 不是预期形状。不假装成功，也不静默什么都不做。
      if (st.sameNb() && !patchStreamingMessage(state.messages.indexOf(assistant))) renderAiMessages();
    }
    else if (event === 'reasoning.delta' && (assistant.reasoningMode || 'AUTO') !== 'OFF') {
      var reasoning = data.text || data.delta || '';
      if (st.replay) {
        st.replayReasoning = (st.replayReasoning || '') + reasoning;
        var previousReasoningLength = String(assistant.reasoningSummary || '').length;
        if (st.replayReasoning.length >= previousReasoningLength) assistant.reasoningSummary = st.replayReasoning;
        if (st.replayReasoning.length > previousReasoningLength) { assistant._activityPhase = 'thinking'; assistant._processing = ''; }
      } else {
        assistant.reasoningSummary = (assistant.reasoningSummary || '') + reasoning;
        assistant._activityPhase = 'thinking'; assistant._processing = '';
      }
      if (st.sameNb()) renderAiMessages();
    }
    else if (event === 'agent.step.start' || event === 'agent.step.done' || event === 'agent.step.note') {
      // 右侧的「执行轨迹」去掉了（第一百四十九轮，用户：每一步已经按顺序列在回答里）。这几个事件只剩一个用处：
      // 这一轮还在动，「产物」那块正在取的旧快照不能盖回去（renderAgentPanels 比这个版本号）
      if (st.sameNb()) state.agentArtifactRevision = (state.agentArtifactRevision || 0) + 1;
    }
    else if (event === 'decision.ask') {
      receiveDecision(st, data);
    }
    else if (event === 'decision.resolved') {
      resolveDecision(st, data);
    }
    else if (event === 'trace.step') {
      var step = data.step;
      var prior = (assistant.steps && assistant.steps.steps || []).find(function (s) { return step && s.id === step.id; });
      // 已知完成的步骤不能在补齐旧事件时倒退成运行中；快照只有摘要时仍补上重放里的细节。
      var oldTerminal = prior && /^(OK|DONE|FAILED|ERROR|CANCELED)$/.test(String(prior.status || '').toUpperCase());
      var newTerminal = step && /^(OK|DONE|FAILED|ERROR|CANCELED)$/.test(String(step.status || '').toUpperCase());
      if (!st.replay || !oldTerminal || newTerminal) {
        var activityBeforeReplay = assistant._activityPhase, processingBeforeReplay = assistant._processing;
        mergeTraceStep(assistant, step);
        if (st.replay && oldTerminal) {
          assistant._activityPhase = activityBeforeReplay;
          assistant._processing = processingBeforeReplay;
        }
      }
      if (st.sameNb() && !patchStreamingMessage(state.messages.indexOf(assistant))) renderAiMessages();
    }
    // 消息太长被截了中间（后端 UserMessageFit）：说给用户，而且多停一会儿 —— 这句话要读完
    else if (event === 'message.notice') { toast((data && data.message) || '这条消息被截短了', data && data.level === 'error' ? 'error' : 'warn', 9000); }
    else if (event === 'message.processing') {
      if (!assistant._planDraftReady && assistant.status === 'STREAMING' && data && data.stage === 'PLAN_DRAFT') {
        assistant._processing = data.message || '正在整理可确认的计划草稿…';
        if (st.sameNb()) renderAiMessages();
      }
    }
    else if (event === 'artifact.created') {
      if (st.sameNb()) {
        var incoming = receiveAgentArtifact(data);
        if (incoming && isPlanDraft(incoming)) {
          var readyItems = planDraftItems(incoming);
          if (readyItems.tasks.length || readyItems.routines.length) {
            assistant._planDraftReady = true;
            assistant._processing = '';
            renderAiMessages();
          }
        }
      }
    }
    // 中途补充（第一百五十二轮）：收下了不等于模型看到了 —— 排队条里那一行写「待送达」，
    // 读到了（delivered）才拿掉；这一轮用不上的（returned）变回排队、排到最前面，这一轮结束就发
    else if (event === 'message.steer.delivered') {
      if (steerSettled((data && data.texts) || [], 'delivered')) toast('模型已读到你的补充');
    }
    else if (event === 'message.steer.returned') {
      if (steerSettled((data && data.texts) || [], 'returned')) toast('补充没赶上这一轮，它一结束就发');
    }
    // 缓冲缺了前半段就不拼残缺正文；保留已显示的内容，断开观察连接并从库里跟进最新快照。
    else if (event === 'stream.reset') {
      st.reset = true;
      throw requestError('正在同步最新进度', { resync: true });
    }
    // 这一轮已经不在服务端内存里了（重启过 / 早就结束）：回去读消息列表
    else if (event === 'stream.gone') {
      clearRunningTurn(st.nb, st.runId, st.localChat);
      clearDecision(st);
      st.gone = true;
    }
    else if (event === 'done') {
      clearRunningTurn(st.nb, st.runId, st.localChat);
      clearDecision(st);
      assistant._processing = '';
      if (data && (data.dropped || data.status === 'CANCELED')) {
        st.dropped = true;
        assistant.status = '';
        toast(data.message || 'Notebook 已删除，本轮回答未保存', 'error');
      } else {
        if (data && data.content && !assistant.content) assistant.content = data.content;
        if ((assistant.reasoningMode || 'AUTO') !== 'OFF' && data && data.reasoningSummary) {
          assistant.reasoningSummary = data.reasoningSummary;
        }
        if (data && data.assistantMessageId) assistant.id = data.assistantMessageId;
        if (data && data.requestId) assistant.requestId = data.requestId;
        if (data && data.steps && data.steps.steps) assistant.steps = data.steps;
        if (data && data.notice) assistant.notice = data.notice;
        // 上下文占用（第二百六十五轮）：代码模式用宿主交回的拆分，普通聊天这一轮完了重新问一次后端
        if (data && data.contextUsage) rememberContextUsage(data.contextUsage, st.ctxKey, data.contextSource || 'host');
        else refreshContextUsage();
        assistant.status = '';
        st.completed = true;
        if (st.sameNb()) renderAiMessages();
      }
    }
    else if (event === 'error') {
      clearRunningTurn(st.nb, st.runId, st.localChat);
      clearDecision(st);
      st.failed = true;
      assistant._processing = '';
      assistant.status = '';
      // 已经收到的半截留着，原因另起一行说（原来有半截就不说原因 —— 看着像是模型说完了）
      assistant.errorMessage = (data && data.message) || '未知错误';
      if (st.sameNb()) renderAiMessages();
    }
    persistTurn(st);
  };
}

/**
 * 页面回来时，如果上一轮还在服务端跑着，重新接上（第一百三十三轮）。
 *
 * <p>用户：「回答到一半我去查看索引了，回来就没了」。原来页面回来只能重新拉消息列表，
 * 而那一轮还在生成 —— 列表里只有已经落库的半截，后面的永远接不回来。
 */
var reattachTried = {};
async function reattachRunningTurn() {
  if (currentTurn()) return;
  var info = runningTurn();
  if (info && info.kind === 'desktop') return resumeDesktopTurn(info);
  // 不依赖浏览器记号：即使发送时还没收到 runId 就切页，列表里的运行编号仍能找到后台任务。
  var assistant = (state.messages || []).slice().reverse().find(function (m) {
    return m.role === 'assistant' && String(m.status || '').toUpperCase() === 'STREAMING'
      && (info && info.msg ? String(m.id) === String(info.msg) : !!m.agentRunId);
  });
  if (!assistant) { if (info) clearRunningTurn(info.nb, info.runId, info.localId ? { id: info.localId, folder: info.localFolder || '' } : null); return; }
  if (!info) {
    markRunningTurn(assistant.agentRunId, state.notebookId, assistant.id);
    info = runningTurn() || { runId: assistant.agentRunId, nb: state.notebookId };
  }
  if (reattachTried[info.runId]) return;   // 每个运行在此文档只接一次；失败后由快照轮询跟进
  reattachTried[info.runId] = true;
  var replayLocal = info.localId ? { id: info.localId, folder: info.localFolder || '' } : null;
  var st = { nb: info.nb, localChat: replayLocal, ctxKey: ctxKey(), runId: info.runId, assistant: assistant,
    sameNb: function () { return sameChat(info.nb, replayLocal); }, replay: true,
    stored: true, dropped: false, completed: false, failed: false, marked: true };
  beginTurn(st);
  renderAiMessages();
  try {
    await streamRunStream(info.runId, 0, makeStreamApplier(st), st);
  } catch (e) {
    // 观察连接失败不等于任务失败；保留半截和生成状态，退回每两秒同步。
  } finally {
    persistTurn(st, true);
    endTurn(st);
    if (st.dropped) { if (st.sameNb()) setAiNotebookId(null); await loadAiNotebooks(); }
    if (st.sameNb()) {
      await loadAiMessages();
      await renderAgentPanels();
      pumpSendQueue();
    }
  }
}

async function sendAiMessage(queuedText) {
  if (localChatDeleting(state.localChatFolder, state.localChatId)) { toast('正在删除这段对话，请稍候', 'error'); return; }
  // 只认字符串：DOM 事件、数字之类当没传（第一百三十四轮，点击发送时传进来的是 PointerEvent）
  if (queuedText != null && typeof queuedText !== 'string') queuedText = null;
  var inp = $('#zq-draft'), txt = String(queuedText != null ? queuedText : (inp && inp.value) || '').trim();
  if (!txt) return;
  // 连点发送：这一下还没进「正在回答」之前，后几次丢掉。已经在回答的不挡，下面会排队。
  var streamingNow = state.aiSending || (state.messages || []).some(function (m) { return m.status === 'STREAMING'; });
  if (state.sendEntering && !streamingNow && queuedText == null) return;
  if (!streamingNow && queuedText == null) state.sendEntering = true;
  // 斜杠命令和选文件夹只在桌面应用里（第一百三十一轮，用户：网页上没有）。网页里 / 开头就是一句话
  var slash = inDesktop() && queuedText == null ? parseSlash(inp.value) : null, codeCommand = null;
  closeSlashMenu();
  if (slash && !slash.def.turn) { state.sendEntering = false; runLocalSlash(slash); return; }
  // 正在回答时又发了一条（第一百三十二轮）：普通的话排进队列，这一轮结束自动发。
  // 原来这里是 `if (state.aiSending) return;` —— 字被吃掉了，用户以为发出去了。
  // 命令（/review 这种要起一轮的）不排：一轮没完不发新的一轮，字留着，等完了再按
  var pendingRun = runningTurn();
  if (state.aiSending || (pendingRun && pendingRun.kind === 'desktop')
      || (state.messages || []).some(function (m) { return m.status === 'STREAMING'; })) {
    if (pendingRun && pendingRun.kind === 'desktop' && !currentTurn()) resumeDesktopTurn(pendingRun);
    if (slash) { toast('正在回答，命令等这一轮完了再发'); return; }
    // 默认补充给这一轮（第一百五十二轮，用户定的）：模型跑完当前这一步就读到。补不了的（还没拿到这一轮的编号、别的对话的）照旧排队；
    // 桌面本机那一轮第一百五十三轮起也能补（经外壳交给宿主）
    if (canSteer(pendingRun)) steerSend(txt);
    else enqueueSend(txt);
    return;
  }
  if (slash) {
    var blocked = slashBlocked(slash.def);
    if (blocked) { state.sendEntering = false; toast(blocked, 'error'); return; }   // 字留着，切好了接着发；没叫模型
    codeCommand = slash.def.name.slice(1);
  }
  // 文件夹以前在这台电脑跑过、但外壳没在「选文件夹」里授权过：先让用户选一次，
  // 不要先建对话、再在起本机一轮时被外壳拒掉（第二百五十六轮）
  var turnFolder = (!state.chatOnly && inDesktop())
    ? ((wsStatus && wsStatus.selectedRoot) || state.localChatFolder || '') : '';
  if (turnFolder && (codeCommand || codeModeOn()) && !(await folderRunnable(turnFolder))) {
    state.sendEntering = false;
    promptAuthorizeFolder(turnFolder);
    return;
  }
  // 看着文件夹里的原文时再发送：在同一个文件夹里新开一段，不把这句话写进那段旧记录，也不挪到「只聊天」。
  if (state.transcriptOnly && !codeCommand) {
    var stayFolder = state.localChatFolder || (wsStatus && wsStatus.selectedRoot) || '';
    state.transcriptOnly = false;
    state.transcriptMissing = false;
    state.messages = [];
    if (stayFolder) {
      var opened = await startFolderChat(stayFolder);
      if (!opened) { state.sendEntering = false; return; }
    } else {
      state.localChatId = '';
      state.localChatTitle = '';
      state.localChatFolder = '';
      state.freshChat = true;
      state.notebookId = null;
    }
  }
  var watchTitle = false;
  if (!codeCommand && state.freshChat) {
    watchTitle = true;
    // 输入区已经是某个文件夹时，这句话就开在那个文件夹里。只点了文件夹、还没点加号，
    // 原来这里仍建一条没有 folderPath 的笔记本，标题出来之后挂在「只聊天」。
    var openFolder = !state.chatOnly && ((wsStatus && wsStatus.selectedRoot) || state.localChatFolder);
    try {
      if (folderChatFlight) {
        var pendingOpen = await folderChatFlight;
        if (!pendingOpen) { state.sendEntering = false; return; }
      } else if (openFolder) {
        var openedFolder = await startFolderChat(openFolder);
        if (!openedFolder) { state.sendEntering = false; return; }
      } else {
        await ensureFreshNotebook();
      }
    } catch (e) {
      state.sendEntering = false;
      toast('没能开始新对话：' + ((e && e.message) || '请稍后再试'), 'error');
      return;
    }
  } else if (!codeCommand && state.notebookId != null) {
    var said = (state.messages || []).some(function (m) { return m && m.role === 'user'; });
    var nbNow = (state.notebooks || []).find(function (x) { return Number(x.id) === Number(state.notebookId); });
    watchTitle = !said && !!nbNow && isProvisionalTitle(nbNow.title);
    // 笔记本是早先的空白「新对话」，文件夹是后来才选的：第一句还没人说过，就归到当前文件夹。
    // 已经有人说过话的只聊天留在原地，不因为现在选着一个文件夹就被挪走。
    var bindFolder = !state.chatOnly && !said && nbNow && !nbNow.folderPath && !isCliArchive(nbNow)
      && inDesktop() && ((wsStatus && wsStatus.selectedRoot) || state.localChatFolder);
    if (bindFolder) {
      try {
        await api.put('/ai/notebooks/' + nbNow.id, { folderPath: bindFolder, deviceId: deviceId() });
        nbNow.folderPath = bindFolder;
        rememberFolderDraft(nbNow.id, bindFolder);
        state.localChatId = 'app-' + nbNow.id;
        state.localChatFolder = bindFolder;
        state.localChatTitle = nbNow.title || '未命名聊天';
        if (!state.folderOpen) state.folderOpen = {};
        state.folderOpen[bindFolder] = true;
        await loadLocalChats();
        paintChatOnly();
      } catch (e) { /* 文件夹没写上：这句话仍发出去，刷新后还在只聊天 */ }
    }
  }
  if ((state.pendingSources || []).some(function (source) { return !!source._file; })) {
    try {
      await uploadStagedSources();
    } catch (e) {
      state.sendEntering = false;
      toast('文件还没上传完成：' + ((e && e.message) || '请稍后重试'), 'error');
      return;
    }
  }
  var desktopTurn = inDesktop() && (codeCommand || codeModeOn());
  if (watchTitle && state.notebookId != null && !desktopTurn) watchAutoTitle(state.notebookId);
  if (desktopTurn) {
    if (watchTitle && state.notebookId != null) requestAutoTitle(state.notebookId, txt);
    state.sendEntering = false;
    return sendDesktopTurn(txt, codeCommand);
  }
  // 草稿等服务器确认收到了这条消息（任一事件带 userMessageId）才删；没收到就把字放回输入框（第十五轮）。
  // 原来一按发送就清空：没配模型、被限流、一刷新，这句话就没了。
  if (state.chatDraft) state.chatDraft.flush();
  var draftKeyAtSend = state.chatDraft ? state.chatDraft.key() : null;
  inp.value = '';
  setDraftHeight(inp, DRAFT_BASE_HEIGHT); // 收回单行，否则清空后仍撑着上一条的高度
  paintSlash();
  state.aiSending = true;
  state.sendEntering = false;
  markPendingSend(txt);   // 中途被导航打断的话，回来能知道「这一条没落地」
  stopStreamWatch();   // SSE 接管，轮询再跑就会和它抢着改同一批消息
  var sendButton = $('#zq-send');
  // 发送键只有一个箭头（第四十四轮）：生成中换成转圈（样式表画），读屏念「生成中」
  if (sendButton) { sendButton.classList.add('is-busy'); sendButton.setAttribute('aria-label', '生成中（发送 = 补充给这一轮）'); }
  var reasoningMode = reasoningModeForRequest();
  // READY（有分块，走检索）和 IMAGE（无分块，走视觉内容块）都要发给后端。
  // 只发 READY 的话图片就被挡在这一层，后端永远收不到它。
  var selectedSourceIds = state.pendingSources
    .filter(function (source) {
      var st = String(source.status || '').toUpperCase();
      return st === 'READY' || String(source.sourceType || '').toUpperCase() === 'IMAGE';
    })
    .map(function (source) { return Number(source.id); });
  var clientKey = 'stream-' + Date.now();
  var assistant = {
    role: 'assistant',
    content: '',
    reasoningSummary: '',
    reasoningMode: reasoningMode,
    status: 'STREAMING',
    _clientKey: clientKey,
    _startedAt: nowMs()
  };
  var sentFiles = state.pendingSources.filter(sourceCanAttach).map(function (source) {
    return { id: source.id, title: source.title || source.fileName || '文件', sourceType: source.sourceType, previewUrl: source.previewUrl };
  });
  state.messages.push({ role: 'user', content: txt, attachments: sentFiles, _clientKey: clientKey + '-user' }, assistant);
  // 用户刚按下发送，这是他自己的动作：无条件回到底部，之后再由他的滚动决定跟不跟随
  state.chatFollow = true;
  renderAiMessages();
  state.agentArtifacts = [];
  // 这一轮推过来的产物属于正在说话的这一段；手里的文件是别的对话的就清掉，是这一段的留着（前面几轮的卡片不闪掉）
  if (String(state.filesOf) !== String(state.notebookId)) { state.generatedFiles = []; state.filesOf = state.notebookId; }
  clearPlanModalQueue();
  state.agentArtifactRevision = (state.agentArtifactRevision || 0) + 1;
  renderArtifacts([]);
  var modelSel = $('#zq-model');
  var body = {
    message: txt,
    modelConfigId: modelSel && modelSel.value ? Number(modelSel.value) : null,
    enableWebSearch: false,
    reasoningMode: reasoningMode,
    notebookId: state.notebookId || null,
    agentMode: 'AUTO',
    contextOptions: {
      includeWiki: true,
      selectedSourceIds: selectedSourceIds,
      codeMode: codeModeOn(),
      // 网页版的工作区设置只改得到本机；把左下角选的 plan / manual / auto 一起带给后端，
      // 后端只允许它比工作区 effectiveMode 更小，所以页面的 plan 能约束这一轮，但提不了权。
      codeLevel: (wsStatus && wsStatus.selectedMode) || 'READ',
      codeCommand: codeCommand || undefined,
      userDecision: true
    }
  };
  // SSE 回调期间用户可能切换 notebook:快照发送时的 id,不再渲染/改写新窗口的全局流式状态
  var sentNb = state.notebookId;
  var sentLocal = localScope();
  var sameNb = function () { return sameChat(sentNb, sentLocal); };
  // 传输层断开（与 SSE 的 error 事件不同：那是流正常结束）。断了之后要去把
  // 后端已经落库的部分接回来，见下面的 finally。
  var disconnected = false;
  // 一个字都没收到就连不上（断着网点了发送）：多半根本没发出去
  var notSent = false;
  var st = { nb: sentNb, localChat: sentLocal, ctxKey: ctxKey(), assistant: assistant, user: state.messages[state.messages.length - 2], sameNb: sameNb,
    stored: false, dropped: false, completed: false, failed: false,
    onStored: function () { clearPendingSend(sentNb); if (draftKeyAtSend) drafts.clearIf(draftKeyAtSend, txt); } };
  beginTurn(st);
  try {
    await safe('AI 发送', async function () {
    try {
      await streamAiChat(body, makeStreamApplier(st));
    } catch (e) {
      if (!st.gotEvent && e && e.beforeResponse) {
        // 断着网点了发送：原来这里也当成「流到一半断了」—— 气泡里写「（连接中断，正在尝试接回…）」，可根本没有什么可接的，
        // 而且一直挂在那（第二十二轮断网实测）。本地先摆上的这两条撤掉，字放回输入框（finally），照实说没发出去。
        // 万一其实发到了（回应丢在路上）：网回来之后拉一次消息，那两条会从服务器那边回来
        notSent = true;
        var at = state.messages.indexOf(assistant);
        if (at > 0 && state.messages[at - 1]._clientKey === clientKey + '-user') state.messages.splice(at - 1, 2);
        renderAiMessages();
        throw requestError(e.message + '，这句没发出去 —— 字放回输入框了，连上网再发', { network: true });
      }
      // 连接断了，但后端多半还在生成 —— 而正文已经在阶段性落库（flushStreamingContent）。
      // 所以这里不再是死路。真正的重新拉取放在 finally 里：那时 state.aiSending 才置回
      // false，watchStreamingMessages 才会真的开始轮询（它见 aiSending 为真就直接返回）。
      // 在这里拉的话，轮询会被自己的「本页正在流」判断挡掉，接回悄悄失效。
      disconnected = true;
      // 断的是观察连接，后台仍在跑；保留 STREAMING，让回来后的快照同步继续更新。
      assistant.status = 'STREAMING';
      renderAiMessages();
      if (!st.gotEvent && e && e.timedOut) {
        // 服务器等满 30 秒都没回应：这句可能已经存上了、正在回答。不说「没发出去」（那会诱导再发一遍、问两次），
        // 等一下从服务器拉一次（finally 里的 whenOnline）：存上了就接着显示，没存上那两条会自己消失
        throw requestError(e.message + '，不确定这句发出去没有 —— 稍后会从服务器拉一次，先别重发', { network: true });
      }
      throw e && e.network ? requestError('连接断了，网回来之后会把回答接上', { network: true }) : e;
    }
    if (st.dropped) {
      // 当前会话若还挂在已删 notebook 上,回落到默认选择(与右键删除 notebook 的刷新流程一致);
      // 重新拉列表+消息会自然清掉未保存的临时问答
      if (sameNb()) setAiNotebookId(null);
      await loadAiNotebooks();
      await loadAiMessages();
      await renderAgentPanels();
      return;
    }
    assistant.status = '';
    if (st.completed && sameNb()) clearUsedPendingSources(selectedSourceIds);
    renderAiMessages();
    // 出错时**不能**重新拉取。streamChatInternal 的四道前置检查（requireModel / 空消息 /
    // 深度思考支持 / 联网搜索可用）全部跑在落库之前，任一道抛 BusinessException 就是
    // 一条也没入库；而 /ai/messages 找不到会话会返回空列表，
    // state.messages = list || [] 会把本地这两条连同上面那句错误原因一起清空。
    // 用户看到的就是「闪一下两条，然后什么都没有」—— 而唯一说明"为什么不行"的那句话，
    // 恰好被这一步删掉了，于是他连去查什么都不知道。
    // 实测（未修时，全新用户无模型配置）：SSE 返回
    //   {"message":"请先在「设置 → AI 模型」里配置可用的 AI 模型","nonRetryable":true}
    // 随后 /ai/messages 返回 []，页面消息节点归零。
    endTurn(st);
    if (!st.failed && sameNb()) await loadAiMessages();
    if (sameNb()) await renderAgentPanels();
    });
  } finally {
    persistTurn(st, true);
    endTurn(st);
    // 服务器没收到这句（没配模型、限流、根本没连上）：字放回输入框，草稿里也还在 —— 改一改就能再发。
    // 收到了（事件带过 userMessageId）的不放回：那会诱导再发一遍、存两条
    if (!st.stored && (st.failed || !st.gotEvent) && sameNb() && inp && !inp.value.trim()) {
      inp.value = txt;
      growDraft();
    }
    // 断线接回：此刻 aiSending 已经是 false，loadAiMessages 末尾的 watchStreamingMessages
    // 才会真的开始轮询，把后端继续生成的部分续上。不用用户手动刷新。
    // 网还断着的话这一下拉不到 —— 原来就停在这了；现在等网回来再拉（whenOnline）
    if (disconnected || notSent) whenOnline(function () { return sameNb() && !state.aiSending ? loadAiMessages() : null; });
    // 排队的那几条：这一轮完了接着发（第一百三十二轮）
    pumpSendQueue();
  }
}
/**
 * 网回来之后做一次 fn（返回 promise）：现在就试；失败了等 online 事件或 3 秒再试，最多试 40 次（约两分钟）。
 * 「网还断着」浏览器不一定知道（Wi-Fi 连着、外面不通），所以不只等 online 事件。
 */
function whenOnline(fn) {
  var tries = 0;
  function attempt() {
    tries++;
    Promise.resolve().then(fn).catch(function () {
      if (tries >= 40) return;
      var fired = false;
      var go = function () { if (fired) return; fired = true; window.removeEventListener('online', go); clearTimeout(timer); attempt(); };
      var timer = setTimeout(go, 3000);
      window.addEventListener('online', go);
    });
  }
  attempt();
}


// ───────────────────────── 代码工作区：选项目、切档位 ─────────────────────────
// 斜杠命令和选择文件夹只在桌面应用里（第一百三十一轮）。网页上没有这座桥，这两处都不露。
function inDesktop() {
  try {
    var w = typeof window === 'undefined' ? null : window;
    var h = w && w.webkit && w.webkit.messageHandlers;
    return !!(h && h.zqLocal && typeof h.zqLocal.postMessage === 'function');
  } catch (e) { return false; }
}
function localCall(body) {
  return window.webkit.messageHandlers.zqLocal.postMessage(body);
}
// 12 小时的本机代码令牌一直复用（第三百零一轮 F77）：原来每一轮、每次上下文面板都新签一张，
// 设置里的令牌列表和库里的行无限累积。11 小时后重新签一张，留一小时余量。
var desktopTokenCache = { token: '', at: 0 };
async function desktopCodeToken() {
  if (desktopTokenCache.token && Date.now() - desktopTokenCache.at < 11 * 3600 * 1000) return desktopTokenCache.token;
  var minted = await api.post('/access-tokens/desktop-code', {});
  if (minted && minted.token) {
    desktopTokenCache = { token: minted.token, at: Date.now() };
    return minted.token;
  }
  return '';
}
// 用户 2026-11-02：「在输入框上方选择项目里面选择目录，参考其他的 coding agent 产品，几个模式档位也用按钮点击切换」「模式的名字改成plan，auto，manual，close」；
// 2026-11-05：「左侧下面的工作区去掉」「点击选择文件夹应该直接打开系统的文件夹和文件页面」「档位切换有明显卡顿，放在输入框下方，点击向上拉起切换档位的面板」。
// 项目按钮在输入框上方，档位按钮在输入框下面那条工具里。前提（回环 / 目录存在 / 本机的请求）由后端裁决，前端不复述 ——
// 选了的档位没生效时，把后端说的原因（reason）写出来，不偷偷改按钮。
var WS_MODE_ORDER = ['OFF', 'READ', 'WRITE', 'EXEC'];   // 按能力从小到大，最常用的离按钮最近
// OFF 保留为旧设置和后端默认安全状态，菜单只提供三个可选档位。
var WS_MODE_CHOICES = ['READ', 'WRITE', 'EXEC'];
var WS_MODE_NAME = { OFF: '未开启', READ: 'plan', WRITE: 'manual', EXEC: 'auto' };
var WS_MODE_DESC = {
  OFF: '关闭。普通聊天，AI 助手看不到任何本机文件。',
  READ: '只读。AI 能读项目文件夹、跑命令查东西，出方案；命令关在系统沙箱里，一个字节都改不了。',
  WRITE: '能改文件，每一处改动都要你在草稿里确认后才落盘；命令还是只读的。',
  EXEC: '能改文件，还能自己跑命令：有系统沙箱时命令只能写这个文件夹、读不到家目录，联网默认开着（可以关）；Windows 没有系统沙箱时是本机直接命令，能读写当前用户的文件、能联网。写的东西直接落盘；AI 用编辑工具改的照样要你确认。仅本机自用。'
};
var WS_MODE_HINT = {
  READ: '先出计划，批准了再改',
  WRITE: '改文件之前先问你',
  EXEC: '自己做，做完再给你看'
};
// 最近用过的项目只记在这台浏览器里（每个人自己的方便，不是要存的状态）；存不了就当没有
var WS_RECENT_KEY = 'zq.ws.recent';
function recentProjects() {
  try {
    var v = JSON.parse(localStorage.getItem(WS_RECENT_KEY) || '[]');
    return Array.isArray(v) ? v.filter(function (x) { return typeof x === 'string' && x; }).slice(0, 6) : [];
  } catch (e) { return []; }
}
function rememberProject(root) {
  if (!root) return;
  try { localStorage.setItem(WS_RECENT_KEY, JSON.stringify([root].concat(recentProjects().filter(function (x) { return x !== root; })).slice(0, 6))); } catch (e) { /* 存不了就算了 */ }
}
function projectName(root) {
  var parts = String(root || '').replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || String(root || '');
}

var wsStatus = null, wsBarBusy = false, wsBarNext = null;
// 这一句走不走代码模式：档位开着（不是 close，而且生效了）就走。用户 2026-11-05：「代码按钮删掉，感觉多余了」——
// 选了项目、选了档位就是要它在里面干活；普通聊天使用「只聊天」入口。
// 能不能写、能不能跑照旧由档位卡在后端（门在 CodeWorkspaceAgent）；编辑工具的改动先成草稿，auto 档 shell 写的直接落盘（用户定的）
function codeModeOn() {
  if (state.chatOnly) return false;   // 只聊天：网页和桌面都不走代码模式，上下文按普通聊天算
  if (!wsStatus || !wsStatus.enabled) return false;
  // 桌面应用没有选中的文件夹就不走本机代码（网页上档位开着、没选文件夹是生成到产物）
  if (inDesktop()) return !!wsStatus.selectedRoot;
  return true;
}

// ───────────────────────── 输入框里的 / 命令（第一百一十八轮；第一百三十一轮起只在桌面应用里）
// 用户 2026-11-07 在网页里要过这层面板。2026-11-12 改了：面板和选择文件夹只有桌面应用有，网页上打 / 就是一句话。
// 只有第一个词正好是认识的命令才算命令：「/usr/bin 有问题」照常发给模型；不接参数的命令后面跟了字（「/init 是什么意思」）也是一句话。
// 全部走现有的功能，这里不另存一份档位、模型。桌面里的档位和文件夹记在这台电脑上，不改服务器的工作区。
// /compact（第一百三十六轮，用户：「为什么应用版没有 /compact」）。
//
// 后端在对话太长时会说「请先压缩（/compact）」，而页面上根本打不出这个命令 —— 命令表里没有。
// 桌面路径的历史是这一页自己组装的（下面 sendDesktopTurn 里 slice(-40)），所以压缩也在这一页做：
// 把较早的对话按原话摘成一段（用户的话留全一点，回答只留第一段），按 notebook 存进 localStorage，
// 之后发送时用「摘要 + 压缩点之后的消息」代替「最近 40 条」。聊天记录一个字都不动。
//
// 不调模型：压缩本身不该再花一次调用，也不该因为模型挂了而失败。摘要说的都是原话，不编。
var COMPACT_KEEP_RECENT = 12;
function compactKey(nb) { return 'zhiqu.compact.' + (nb || 'none'); }
function readCompact(nb) {
  try {
    var raw = localStorage.getItem(compactKey(nb));
    var v = raw ? JSON.parse(raw) : null;
    return v && v.text && Number(v.count) > 0 ? v : null;
  } catch (e) { return null; }
}
function compactLine(m) {
  var t = String(m.content || '').replace(/\r/g, '').trim();
  var head = t.split(/\n\s*\n/)[0] || t;   // 第一段：后面的细节本来就压不住
  var keep = m.role === 'user' ? 400 : 240;
  if (head.length > keep) head = head.slice(0, keep) + '…';
  return (m.role === 'user' ? '用户：' : '我：') + head.replace(/\s*\n\s*/g, ' ').trim();
}
function compactableMessages(exclude) {
  return (state.messages || []).filter(function (m) {
    return m && m !== exclude && (m.role === 'user' || m.role === 'assistant')
      && m.content && String(m.status || '').toUpperCase() !== 'STREAMING';
  });
}

var SLASH_COMMANDS = [
  { name: '/mode', args: 'plan | manual | auto', desc: '切换档位', choices: function () {
    return WS_MODE_CHOICES.map(function (m) { return { value: WS_MODE_NAME[m], desc: WS_MODE_DESC[m] }; });
  } },
  { name: '/effort', args: 'instant | medium | high | extra | max', desc: '思考档位：想得越久答得越稳，也越慢、越费 token', choices: function () {
    return AI_EFFORTS.map(function (e) { return { value: e, desc: AI_EFFORT_DESC[e] }; });
  } },
  { name: '/model', args: '模型名', desc: '查看 / 切换模型', choices: function () { return slashModels().map(function (m) { return { value: m.label, desc: '' }; }); } },
  { name: '/project', args: '文件夹路径', desc: '选项目；不写路径就打开选择', folder: true },
  { name: '/new', desc: '新建一个 Notebook', bare: true },
  { name: '/compact', desc: '把较早的对话压成摘要（只影响发给模型的上下文，聊天记录不变）', bare: true },
  { name: '/init', desc: '读项目，写一份 ZHIQU.md 初稿', bare: true, turn: true, folder: true },
  { name: '/review', args: '[--base 分支 | --commit 提交] [说明]', desc: '只读地审查改动，按 P0–P3 列问题', turn: true, folder: true },
  { name: '/help', desc: '列出这些命令', bare: true },
];
var slashItems = [], slashActive = 0, slashDismissed = null;

function slashDef(name) { return SLASH_COMMANDS.filter(function (c) { return c.name === name; })[0] || null; }
/** 认得的命令才返回：{ def, rest }。开头有空格不算（那一段要和输入框的字逐个对齐上色，也不像在打命令） */
function parseSlash(text) {
  var m = /^(\/[a-z]+)(?:\s+([\s\S]*))?$/.exec(String(text || ''));
  if (!m) return null;
  var def = slashDef(m[1]);
  var rest = (m[2] || '').trim();
  if (!def || (def.bare && rest)) return null;
  return { def: def, rest: rest };
}
/** 现在这段字对应面板里哪几项。{ name, args, desc }：name 是选中后输入框里的样子 */
function slashMatches(text) {
  var value = String(text || '');
  if (value.charAt(0) !== '/' || /\n/.test(value)) return [];
  if (!/\s/.test(value)) {
    return SLASH_COMMANDS.filter(function (c) {
      return c.name.indexOf(value) === 0;   // 要文件夹的命令只在桌面里列（面板本身也只在桌面里开）
    }).map(function (c) { return { name: c.name, args: c.args || '', desc: c.desc }; });
  }
  var m = /^(\/[a-z]+)\s+(.*)$/.exec(value);
  var def = m && slashDef(m[1]);
  if (!def || !def.choices) return [];
  var typed = m[2].trim().toLowerCase();
  return def.choices().filter(function (c) { return c.value.toLowerCase().indexOf(typed) === 0; })
    .map(function (c) { return { name: def.name + ' ' + c.value, args: '', desc: c.desc }; });
}
function slashModels() {
  var sel = $('#zq-model');
  return sel && sel.options ? Array.prototype.slice.call(sel.options).filter(function (o) { return o.value; })
    .map(function (o) { return { value: o.value, label: String(o.textContent || '').trim() }; }) : [];
}
/** /init、/review 现在做不了的话，告诉用户差什么（不叫模型）。能做返回 null */
function slashBlocked(def) {
  if (!inDesktop()) return def.name + ' 只在桌面应用里';
  if (!wsStatus || (wsStatus.selectedMode || 'OFF') === 'OFF') return '代码工作区尚未开启。先切档位：/mode ' + (def.name === '/review' ? 'plan' : 'manual');
  if (!wsStatus.selectedRoot) return def.name + ' 要先选项目：/project';
  if (!wsStatus.enabled) return '代码工作区没有生效：' + (wsStatus.reason || '看一下项目和档位');
  if (def.name === '/init' && wsStatus.selectedMode === 'READ') return 'plan 是只读的，写不了 ZHIQU.md。先切档位：/mode manual';
  return null;
}
/** 当场做完的命令。参数不对就说、字留着；做了就清掉输入框 */
function runLocalSlash(slash) {
  var ok = localSlashActions[slash.def.name](slash.rest);
  if (ok === false) return;
  var inp = $('#zq-draft');
  inp.value = slash.def.name === '/help' ? '/' : '';
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  if (state.chatDraft) state.chatDraft.flush();
  if (slash.def.name === '/help') inp.focus();
}
function slashNo(text) { toast(text, 'error'); return false; }
var localSlashActions = {
  '/mode': function (arg) {
    if (!wsStatus) return slashNo('工作区的状态还没读到，等一下再切');
    if (!arg) { toggleTierMenu(); return true; }
    var mode = arg === 'close' ? 'OFF' : WS_MODE_CHOICES.filter(function (m) { return WS_MODE_NAME[m] === arg; })[0];
    if (!mode) return slashNo('/mode 接 plan、manual、auto，收到 ' + arg);
    chooseTier(mode);
    return true;
  },
  '/effort': function (arg) {
    if (!arg) { toggleEffortMenu(); return true; }
    if (AI_EFFORTS.indexOf(arg) < 0) return slashNo('/effort 接 ' + AI_EFFORTS.join('、') + '，收到 ' + arg);
    chooseEffort(arg);
    return true;
  },
  '/model': function (arg) {
    var sel = $('#zq-model'), models = slashModels();
    if (!sel) return false;
    if (!arg) {
      sel.focus();
      try { sel.showPicker(); } catch (e) { /* 老的 WebKit 没有，焦点已经在上面了 */ }
      return true;
    }
    var typed = arg.toLowerCase();
    var exact = models.filter(function (m) { return m.label.toLowerCase() === typed || m.value === arg; });
    var hits = exact.length ? exact : models.filter(function (m) { return m.label.toLowerCase().indexOf(typed) >= 0; });
    if (hits.length !== 1) {
      return slashNo(hits.length ? arg + ' 对得上几个：' + hits.map(function (m) { return m.label; }).join('、')
        : models.length ? '没有叫 ' + arg + ' 的模型，可以选：' + models.map(function (m) { return m.label; }).join('、') : '还没有可用的模型');
    }
    sel.value = hits[0].value;
    saveComposerPref('model', sel.value);
    toast('模型：' + hits[0].label);
    return true;
  },
  '/project': function (arg) {
    if (!wsStatus) return slashNo('工作区的状态还没读到，等一下再选');
    if (!inDesktop()) return slashNo('选择文件夹只在桌面应用里');
    if (!arg) { toggleProjectMenu(); return true; }
    var folder = arg.replace(/^(["'])(.*)\1$/, '$2');
    // 不是路径就不去切（「/project 这个目录怎么样」）：切了，这句话就没了
    if (!/^(\/|[A-Za-z]:[\\/])/.test(folder)) return slashNo('/project 接文件夹的绝对路径，收到 ' + arg);
    switchWorkspace(modeForProject(wsStatus.selectedMode), folder);
    return true;
  },
  '/new': function () { $('#zq-new-notebook').click(); return true; },
  '/compact': function () {
    var msgs = compactableMessages(null);
    if (msgs.length <= COMPACT_KEEP_RECENT + 2) return slashNo('对话还不长（' + msgs.length + ' 条），不用压');
    var older = msgs.slice(0, msgs.length - COMPACT_KEEP_RECENT);
    var lines = older.map(compactLine).filter(Boolean);
    if (!lines.length) return slashNo('没有可压缩的内容');
    try {
      localStorage.setItem(compactKey(state.notebookId), JSON.stringify({ at: nowMs(), count: older.length, text: lines.join('\n') }));
    } catch (e) { return slashNo('存不下（浏览器不让写本地存储）'); }
    toast('已把前 ' + older.length + ' 条压成摘要：之后发给模型的上下文从这里接上，聊天记录不变');
    return true;
  },
  '/help': function () { return true; },
};

function closeSlashMenu() {
  var menu = $('#zq-slash-menu'), inp = $('#zq-draft');
  slashItems = [];
  if (!menu || !inp) return;
  menu.hidden = true;
  inp.removeAttribute('aria-activedescendant');
}
function slashOpen() { return slashItems.length > 0; }
/** 命令那一段换颜色：输入框不能一段一段上色，后面垫一层排版一样的字。只有在打命令时才启用，平时还是原来的输入框 */
function paintSlash() {
  var inp = $('#zq-draft'), mirror = $('#zq-draft-mirror'), box = $('#zq-composer');
  if (!inp || !mirror || !box) return;
  if (!inDesktop()) {
    box.classList.remove('has-command');
    if (mirror.innerHTML) mirror.innerHTML = '';
    closeSlashMenu();
    return;
  }
  var slash = parseSlash(inp.value);
  box.classList.toggle('has-command', !!slash);
  if (slash) {
    // 末尾的零宽字符：最后一个字是换行时，后面这层也要多出一行，不然滚到底对不齐
    mirror.innerHTML = '<span class="zq-draft-cmd">' + esc(slash.def.name) + '</span>' + esc(inp.value.slice(slash.def.name.length)) + '\u200b';
    mirror.scrollTop = inp.scrollTop;
  } else if (mirror.innerHTML) mirror.innerHTML = '';
  paintSlashMenu();
}
function paintSlashMenu() {
  var menu = $('#zq-slash-menu'), inp = $('#zq-draft');
  if (!menu || !inp) return;
  if (!inDesktop()) { closeSlashMenu(); return; }
  var value = inp.value;
  var items = slashDismissed === value || (document.activeElement && document.activeElement !== inp) ? [] : slashMatches(value);
  if (!items.length) { closeSlashMenu(); return; }
  slashItems = items;
  slashActive = 0;
  menu.innerHTML = items.map(function (it, i) {
    return '<button type="button" role="option" tabindex="-1" class="zq-slash-item" id="zq-slash-' + i + '" data-slash-i="' + i + '" aria-selected="' + (i === 0) + '">'
      + '<span class="zq-slash-name">' + esc(it.name) + '</span>'
      + (it.args ? '<span class="zq-slash-args">' + esc(it.args) + '</span>' : '')
      + '<span class="zq-slash-desc">' + esc(it.desc) + '</span></button>';
  }).join('');
  menu.hidden = false;
  inp.setAttribute('aria-activedescendant', 'zq-slash-0');
}
function moveSlash(step) {
  var menu = $('#zq-slash-menu'), inp = $('#zq-draft');
  slashActive = (slashActive + step + slashItems.length) % slashItems.length;
  $all('[data-slash-i]', menu).forEach(function (b, i) {
    b.setAttribute('aria-selected', i === slashActive ? 'true' : 'false');
    if (i === slashActive && b.scrollIntoView) b.scrollIntoView({ block: 'nearest' });
  });
  inp.setAttribute('aria-activedescendant', 'zq-slash-' + slashActive);
}
function setDraftText(text) {
  var inp = $('#zq-draft');
  inp.value = text;
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.focus();
}
/** Tab：补全，接着打参数（要参数的后面留一个空格） */
function completeSlash(item) {
  var def = slashDef(item.name);
  setDraftText(item.name + (def && def.args ? ' ' : ''));
}
/** 回车、点一下：就是它，执行 */
function acceptSlash(item) {
  setDraftText(item.name);
  sendAiMessage();
}
function bindSlash(draft) {
  draft.setAttribute('aria-autocomplete', 'list');
  draft.setAttribute('aria-controls', 'zq-slash-menu');
  draft.addEventListener('input', function () { slashDismissed = null; growDraft(); });
  draft.addEventListener('scroll', function () {
    var mirror = $('#zq-draft-mirror');
    if (mirror) mirror.scrollTop = draft.scrollTop;
  });
  draft.addEventListener('focus', paintSlashMenu);
  draft.addEventListener('blur', closeSlashMenu);
  draft.addEventListener('keydown', slashKeydown);
  var menu = $('#zq-slash-menu');
  if (!menu) return;
  // 按下时不让输入框失焦（失焦就收起了，这一下点不到）
  menu.addEventListener('mousedown', function (event) { event.preventDefault(); });
  menu.addEventListener('click', function (event) {
    var row = event.target.closest && event.target.closest('[data-slash-i]');
    if (row) acceptSlash(slashItems[Number(row.getAttribute('data-slash-i'))]);
  });
}
function slashKeydown(event) {
  // 回车发送、Shift + 回车换行（第三百零一轮照 Claude；用户 2026-12-12 说「继续改」）。
  // 正在选拼音时这个回车是选字的，不算；面板开着时这个回车是选命令的，两处各管各就会发两次。
  if (event.isComposing || event.keyCode === 229) return;
  var enter = event.key === 'Enter' && !event.shiftKey;
  if (slashOpen()) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); moveSlash(event.key === 'ArrowDown' ? 1 : -1); return; }
    if (event.key === 'Tab' && !event.shiftKey) { event.preventDefault(); completeSlash(slashItems[slashActive]); return; }
    if (event.key === 'Escape') { event.preventDefault(); slashDismissed = event.target.value; closeSlashMenu(); return; }
    if (enter) { event.preventDefault(); acceptSlash(slashItems[slashActive]); return; }
    return;
  }
  if (enter) { event.preventDefault(); sendAiMessage(); }
}
// 切换只发这一个请求，回来的就是新状态，直接画（第一百零五轮：原来再读一遍设置、再读一遍文件树，库在远程时每个都要多走一趟）。
// 一次只发一个。在途时又选了：记下最后选的，这一个回来再发它（最后选的生效）。失败了照后端重画（名字是选的时候先改的，要退回去）
async function applyWorkspace(mode, root) {
  if (wsBarBusy) { wsBarNext = { mode: mode, root: root }; return; }
  wsBarBusy = true;
  var fresh = null;
  try {
    await safe('切换代码工作区', async function () {
      fresh = await api.put('/workspace/settings', { mode: mode, root: root });
      if (mode !== 'OFF') rememberProject(root);
    });
  } finally {
    wsBarBusy = false;
    var next = wsBarNext; wsBarNext = null;
    if (next) await applyWorkspace(next.mode, next.root);
    else if (fresh) paintWorkspaceBar(fresh);
    else await loadWorkspace();
  }
}
// 名字先变、面板先收，请求在后面走：点下去不等网络
function switchWorkspace(mode, root, allowDuringSend) {
  if (state.sendEntering && !allowDuringSend) return;
  // 桌面应用的档位和文件夹记在这台电脑上，不改服务器的工作区（服务器碰不到用户的磁盘）
  if (inDesktop()) {
    var folders = (wsStatus && wsStatus.folders) || [];
    var known = listedFolder(folders, root);
    if (root && folders.length && !known) {
      toast('这个文件夹还没在本机授权过：用「选择文件夹…」再选一次它就行', 'error');
      return;
    }
    if (known) root = known;
    try {
      localStorage.setItem('zq.desktop.mode', mode);
      if (root) localStorage.setItem('zq.desktop.folder', root);
      else localStorage.removeItem('zq.desktop.folder');
    } catch (e) { /* 存不了也先切上 */ }
    if (root) rememberProject(root);
    var available = !wsStatus || wsStatus.available !== false;
    wsStatus = Object.assign({}, wsStatus || {}, {
      selectedMode: mode, selectedRoot: root, desktop: true, folders: folders,
      enabled: mode !== 'OFF' && !!root && available,
      reason: mode !== 'OFF' && !root ? '先选一个项目文件夹' : null
    });
    paintWorkspaceChoice();
    var note = $('#zq-ws-bar-note');
    if (note) note.textContent = mode !== 'OFF' && !wsStatus.enabled && wsStatus.reason ? '没有生效：' + wsStatus.reason : '';
    return;
  }
  // 切到 close 马上算关了（紧接着发的那句不走代码模式）；开着的要等后端说生效了才算
  wsStatus = Object.assign({}, wsStatus, { selectedMode: mode, selectedRoot: root, enabled: mode === 'OFF' ? false : wsStatus.enabled });
  paintWorkspaceChoice();
  applyWorkspace(mode, root);
}
// 选了项目而档位还是 close：开成 plan（只读，最小的那一档），不然选了像没选
function modeForProject(mode) { return mode && mode !== 'OFF' ? mode : 'READ'; }

function paintWorkspaceChoice() {
  var mode = wsStatus.selectedMode || 'OFF', root = wsStatus.selectedRoot || '';
  var btn = $('#zq-ws-project');
  // 档位开着、没选文件夹：生成到产物（第一百一十六轮）
  var toArtifact = mode !== 'OFF' && !root;
  $('#zq-ws-project-name').textContent = root ? projectName(root) : toArtifact ? '生成到产物' : '选择项目';
  btn.title = root ? '项目：' + root + '（点开换一个）'
    : toArtifact ? '没选文件夹：文件生成到产物，能预览、下载（点开选一个文件夹）' : '选择项目：AI 只读写这一个文件夹；不选就生成到产物';
  $('#zq-tier-name').textContent = WS_MODE_NAME[mode] || mode;
  $('#zq-tier').title = '代码工作区的档位：' + (WS_MODE_DESC[mode] || '');
  if (typeof paintModelButton === 'function') paintModelButton();
}

function titleRollHtml(text) {
  return '<span class="zq-title-roll">' + Array.from(String(text || '')).map(function (ch) {
    return '<span>' + esc(ch) + '</span>';
  }).join('') + '</span>';
}
function rollingTitle(notebookId) {
  return state.rollTitleId != null && Number(state.rollTitleId) === Number(notebookId);
}
function revealTitle(notebookId, title) {
  var nb = (state.notebooks || []).find(function (x) { return Number(x.id) === Number(notebookId); });
  if (nb && title) nb.title = title;
  if (state.localChatId === 'app-' + notebookId && title) state.localChatTitle = title;
  state.rollTitleId = Number(notebookId);
  renderCurrentNotebookLabel();
  renderChatSidebar();
  if (state.rollTimer) clearTimeout(state.rollTimer);
  state.rollTimer = setTimeout(function () {
    if (Number(state.rollTitleId) !== Number(notebookId)) return;
    state.rollTitleId = null;
    renderCurrentNotebookLabel();
    renderChatSidebar();
  }, 1100);
}
/** 桌面本机这一轮不走聊天流。第一句一发出就请模型起标题，不必等命令跑完，也不把原话截成 20 个字。 */
function requestAutoTitle(notebookId, message) {
  if (notebookId == null) return;
  var nb = (state.notebooks || []).find(function (x) { return Number(x.id) === Number(notebookId); });
  if (nb && !isProvisionalTitle(nb.title)) return;
  api.post('/ai/notebooks/' + notebookId + '/auto-title', { message: String(message || '').slice(0, 800) }).then(function (data) {
    var title = data && data.title;
    if (!title || isProvisionalTitle(title)) return;
    var row = (state.notebooks || []).find(function (x) { return Number(x.id) === Number(notebookId); });
    if (row && row.title === title) return;
    revealTitle(notebookId, title);
  }).catch(function () {});
}
function isProvisionalTitle(title) {
  var t = String(title || '').trim();
  return t === '新对话' || t === '默认 Notebook' || t === '未命名聊天' || t === '未命名对话';
}
/** Windows 盘符和 UNC 不区分大小写，斜杠两边都能写。Linux 上只差大小写的两个目录仍是两个。 */
function folderKey(path) {
  var text = String(path || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[a-zA-Z]:\//.test(text) || text.slice(0, 2) === '//') text = text.toLowerCase();
  return text;
}
function sameFolder(a, b) {
  var left = folderKey(a), right = folderKey(b);
  return !!left && left === right;
}
function listedFolder(list, path) {
  var key = folderKey(path);
  if (!key) return '';
  for (var i = 0; i < (list || []).length; i++) if (folderKey(list[i]) === key) return list[i];
  return '';
}

// 文件夹里的对话按设备分（第二百五十四轮）：只聊天仍然全设备同步。设备号只存在这台设备的 localStorage 里，
// 不进账号设置、也不跟到别的电脑；文件夹本来就是这台电脑上的东西。
var DEVICE_KEY = 'zq.device.id';
var deviceIdCache = null;
function deviceId() {
  if (deviceIdCache) return deviceIdCache;
  try {
    var saved = localStorage.getItem(DEVICE_KEY);
    if (saved && /^[A-Za-z0-9_-]{8,64}$/.test(saved)) { deviceIdCache = saved; return saved; }
    var id = '';
    try {
      if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') id = crypto.randomUUID();
    } catch (e) { id = ''; }
    if (!id) id = 'dev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
    localStorage.setItem(DEVICE_KEY, id);
    deviceIdCache = id;
    return id;
  } catch (e) {
    return '';   // 存不了站点数据：不发设备号，按旧数据那条（本机知道这个文件夹）认
  }
}
/**
 * 这条对话在这台设备上该不该出现（第二百五十四轮）。没有 folderPath 的只聊天照旧全设备同步；
 * 带 folderPath 的，文件夹必须先是「这台电脑的文件夹」（外壳授权过），再比设备号。
 * 文件夹不在这台电脑的列表里就整条不出现 —— 否则左侧会多一个点不动的文件夹，右侧加号还会提示
 * 「这个文件夹还没在本机授权过」（第二百五十五轮）。旧数据没有设备号，文件夹在这台电脑的列表里就算。
 * 网页没有文件夹栏，文件夹对话一律不显示（也不自动打开）。
 */
function folderChatVisible(nb, folders) {
  if (!nb || !nb.folderPath) return true;
  if (!inDesktop()) return false;
  if (!listedFolder(folders || knownFolders(), nb.folderPath)) return false;
  if (nb.deviceId) {
    var mine = deviceId();
    return !!mine && nb.deviceId === mine;
  }
  return true;
}

// 这台电脑真正在「选文件夹」里授权过（能跑命令）的文件夹。外壳 status.folders 还会带上只能读历史记录的
// 文件夹（以前用命令行 / 本机后端开过的）：那些能看旧记录，但建文件夹对话、起本机一轮会被外壳拒掉
// （「这个文件夹还没在「选文件夹」里选过」）。用一个 read 探测：没授权的外壳在进 read 之前就拒了。
// 第二百五十六轮。
var runnableFolders = {};
function folderRunnable(folder) {
  var key = folderKey(folder);
  if (!key) return Promise.resolve(false);
  if (runnableFolders[key] !== undefined) return Promise.resolve(runnableFolders[key]);
  if (!inDesktop()) return Promise.resolve(false);
  return localCall({ action: 'read', folder: folder, path: '__zhiqu_probe__' }).then(function () {
    runnableFolders[key] = true;
    return true;
  }, function (error) {
    var text = String(error && error.message || error || '');
    // 旧外壳不认 read（「认不出的请求」）时照旧按授权过处理，别因为探测本身挡路
    var unknown = /认不出的请求|unknown|not supported/i.test(text);
    runnableFolders[key] = unknown;
    return unknown;
  });
}
function markFolderRunnable(folder) {
  var key = folderKey(folder);
  if (key) runnableFolders[key] = true;
}
/** 这个文件夹以前用过、但还没在系统「选文件夹」里授权（多半是命令行 / 本机后端留下的历史）：让用户选一次。 */
function promptAuthorizeFolder(folder, then) {
  toast('「' + projectName(folder) + '」以前用过，但这台电脑还没在「选文件夹」里选过它：点「选择文件夹…」选一次就行（文字和附件都留着）', 'error');
  pickProjectFolder(folder, function (picked) {
    if (picked) { markFolderRunnable(picked); if (then) then(picked); }
  });
}
function folderDrafts() {
  try {
    var list = JSON.parse(localStorage.getItem('zq.folder.drafts') || '[]');
    return Array.isArray(list) ? list.filter(function (d) { return d && d.id != null && d.folder; }) : [];
  } catch (e) { return []; }
}
function rememberFolderDraft(id, folder) {
  var list = folderDrafts().filter(function (d) { return Number(d.id) !== Number(id); });
  list.unshift({ id: Number(id), folder: folder });
  try { localStorage.setItem('zq.folder.drafts', JSON.stringify(list.slice(0, 40))); } catch (e) {}
}
function forgetFolderDraft(id) {
  try {
    localStorage.setItem('zq.folder.drafts', JSON.stringify(folderDrafts().filter(function (d) { return Number(d.id) !== Number(id); })));
  } catch (e) {}
}
/** 没人说过话、标题也还是占位的，不进文件夹下面。刚点加号建的那条（draft）留下。 */
function listedFolderSession(session) {
  if (!session || !session.id) return false;
  // 应用自己的那段（app-编号）在左侧删掉之后，本机的记录文件还在：列表读回来时它不该又冒出来（第二百三十九轮）
  var appId = /^app-(\d+)$/.exec(String(session.id));
  if (state.notebooksLoaded && appId && !sessionNotebook(session)
      && !(state.notebooks || []).some(function (nb) { return Number(nb.id) === Number(appId[1]); })) return false;
  // 本机会话索引里可能留着另一台设备建的文件夹对话：它的 notebook 行带别人的设备号时也不能列（第三百零一轮 F56）。
  var nb = sessionNotebook(session);
  if (nb && nb.deviceId && String(nb.deviceId) !== String(deviceId())) return false;
  if (session.draft) return true;
  var count = Number(session.messages);
  if (!Number.isFinite(count)) count = 0;
  if (count > 0) return true;
  var title = String(session.title || '').trim();
  return !!title && !isProvisionalTitle(title);
}
function sessionNotebook(session) {
  var m = /^app-(\d+)$/.exec(String(session && session.id || ''));
  if (!m) return null;
  return (state.notebooks || []).find(function (nb) {
    return Number(nb.id) === Number(m[1]) && session.folder && nb.folderPath && sameFolder(session.folder, nb.folderPath);
  }) || null;
}
function sessionLabel(session) {
  var nb = sessionNotebook(session);
  if (nb && nb.title) return nb.title;
  return localTitles()[localTitleKey(session.folder, session.id)] || session.title || '未命名聊天';
}
/** 命令行记录的改名只记在这台电脑上（文件夹 + 记录编号），不改文件夹里的那份。 */
function localTitleKey(folder, id) { return folderKey(folder) + '\n' + String(id || ''); }
function localTitles() {
  try {
    var map = JSON.parse(localStorage.getItem('zq.local.titles') || '{}');
    return map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  } catch (e) { return {}; }
}
function rememberLocalTitle(folder, id, title) {
  var map = localTitles();
  map[localTitleKey(folder, id)] = String(title).slice(0, 40);
  try { localStorage.setItem('zq.local.titles', JSON.stringify(map)); } catch (e) {}
}
/**
 * 只聊天（第二百三十九轮）：这段对话不挂文件夹。输入框上方的文件夹和档位收起来，发出去不走代码模式，
 * 第一句也不补记到文件夹。外壳那边选着的文件夹不动，点回一个文件夹就回来。
 */
function setChatOnly(on) {
  state.chatOnly = !!on;
  paintChatOnly();
  if (typeof refreshContextUsage === 'function') refreshContextUsage();
}
/** 当前这段对话属于哪个文件夹；新对话 / 只聊天 / 没绑文件夹就是空。 */
function chatFolderOfCurrent() {
  if (state.transcriptOnly && state.localChatFolder) return state.localChatFolder;
  if (state.localChatId && state.localChatFolder) return state.localChatFolder;
  var nb = (state.notebooks || []).find(function (x) { return Number(x.id) === Number(state.notebookId); });
  return nb && nb.folderPath ? nb.folderPath : '';
}
function paintChatOnly() {
  var hide = !!state.chatOnly && inDesktop();
  ['#zq-ws-bar', '#zq-tier-pick'].forEach(function (sel) {
    var el = $(sel);
    if (el) el.setAttribute('data-chat-only', hide ? 'true' : 'false');
  });
  // 第三百零一轮：已经在某个文件夹里的对话，输入框上方不再挂项目（用户：「在具体的文件夹里的对话……不显示文件夹」）。
  // 只聊天连档位一起收（第二百三十九轮）；文件夹里的对话档位还要用，只收项目那一条。
  var bar = $('#zq-ws-bar');
  if (bar) bar.setAttribute('data-folder-hidden', (!state.chatOnly && chatFolderOfCurrent()) ? 'true' : 'false');
  if (hide) closeWorkspaceMenu();
}
function selectFolder(path, allowDuringSend) {
  if (state.sendEntering && !allowDuringSend) return;
  if (!path) return;
  setChatOnly(false);
  if (!wsStatus) {
    wsStatus = { selectedMode: 'READ', selectedRoot: path, folders: [path], enabled: false, desktop: inDesktop() };
    paintWorkspaceChoice();
    return;
  }
  if (sameFolder(wsStatus.selectedRoot, path)) {
    paintWorkspaceChoice();
    return;
  }
  switchWorkspace(modeForProject(wsStatus.selectedMode), path, allowDuringSend);
}
function draftPlaceholder() {
  return inDesktop()
    ? '输入 / 查看命令'
    : '今天想先处理什么？';
}
var folderChatFlight = null;
async function startFolderChat(folder) {
  if (!folder) return null;
  if (inDesktop() && !(await folderRunnable(folder))) {
    promptAuthorizeFolder(folder);
    return null;
  }
  setChatOnly(false);
  if (folderChatFlight) return folderChatFlight;
  folderChatFlight = openNewFolderChat(folder);
  try { return await folderChatFlight; }
  finally { folderChatFlight = null; }
}
async function openNewFolderChat(folder) {
  selectFolder(folder, true);
  if (!state.folderOpen) state.folderOpen = {};
  state.folderOpen[folder] = true;
  var nb;
  try {
    nb = await api.post('/ai/notebooks', { title: '未命名聊天', description: '', folderPath: folder, deviceId: deviceId() });
  } catch (e) {
    toast('没能开始新对话：' + ((e && e.message) || '请稍后再试'), 'error');
    return null;
  }
  if (!nb || !nb.id) {
    toast('没能开始新对话', 'error');
    return null;
  }
  nb.folderPath = nb.folderPath || folder;
  rememberFolderDraft(nb.id, folder);
  var list = state.notebooks || [];
  if (!list.some(function (item) { return Number(item.id) === Number(nb.id); })) {
    list.unshift(nb);
    state.notebooks = list;
  }
  state.freshChat = false;
  state.transcriptOnly = false;
  state.transcriptMissing = false;
  state.localChatId = 'app-' + nb.id;
  state.localChatTitle = '未命名聊天';
  state.localChatFolder = folder;
  setAiNotebookId(nb.id);
  rebindNewChatDraft();
  rememberNotebook(nb.id);
  state.messages = [];
  messageLoadRevision++;
  state.historyOf = { notebookId: nb.id };
  refreshContextUsage().catch(function () { /* 圆圈不更新而已 */ });
  renderCurrentNotebookLabel();
  renderAiMessages();
  renderArtifacts([]);
  loadLocalChats();
  var draft = $('#zq-draft');
  if (draft) {
    draft.placeholder = draftPlaceholder();
    draft.focus();
  }
  return nb.id;
}
function startFreshChat() {
  if (state.sendEntering) return;
  setChatOnly(false);
  var folder = inDesktop() && wsStatus && wsStatus.selectedRoot;
  if (folder) { prepareFolderChat(folder); return; }
  openBlankChat();
}
/** New和文件夹加号只准备空白编辑态；名字、编号与文件夹归档留到第一句发送。 */
async function prepareFolderChat(folder) {
  if (state.sendEntering) return;
  if (!folder) return;
  if (inDesktop() && !(await folderRunnable(folder))) {
    promptAuthorizeFolder(folder, function (picked) { prepareFolderChat(picked); });
    return;
  }
  selectFolder(folder);
  openBlankChat();
  state.localChatFolder = folder || '';
}
/** 只聊天的入口（第二百三十九轮）：左侧「只聊天」的加号、输入框上方文件夹菜单里的「只聊天」。 */
function startChatOnly() {
  if (state.sendEntering) return;
  setChatOnly(true);
  openBlankChat();
}
function openBlankChat() {
  if (state.sendEntering) return;
  if (state.freshChat && state.notebookId == null && !(state.messages || []).length && !state.transcriptOnly) {
    renderChatSidebar();
    var stay = $('#zq-draft');
    if (stay) stay.focus();
    return;
  }
  state.freshChat = true;
  state.transcriptOnly = false;
  state.transcriptMissing = false;
  state.localChatId = '';
  state.localChatTitle = '';
  state.localChatFolder = '';
  state.messages = [];
  messageLoadRevision++;
  showUnscopedChat();
  rememberNotebook(null);
  paintContextUsage(true);
  refreshContextUsage().catch(function () { /* 圆圈不更新而已 */ });
  state.historyOf = { notebookId: null };
  clearSessionFiles();
  clearPendingSources();
  renderNotebooks();
  renderChatSidebar();
  renderAiMessages();
  renderArtifacts([]);
  var draft = $('#zq-draft');
  if (draft) {
    draft.placeholder = inDesktop()
      ? '输入 / 查看命令'
      : '今天想先处理什么？';
    draft.focus();
  }
}
async function ensureFreshNotebook() {
  var nb = await api.post('/ai/notebooks', { title: '新对话', description: '' });
  if (!nb || !nb.id) throw new Error('没能开始新对话');
  state.freshChat = false;
  state.transcriptOnly = false;
  state.localChatId = '';
  setAiNotebookId(nb.id);
  rebindNewChatDraft();
  rememberNotebook(nb.id);
  var list = state.notebooks || [];
  if (!list.some(function (item) { return Number(item.id) === Number(nb.id); })) {
    list.unshift(nb);
    state.notebooks = list;
  }
  renderChatSidebar();
  renderCurrentNotebookLabel();
  return nb.id;
}
/** 空白草稿变为新Notebook时迁移输入框，旧会话的草稿不动，附件仍留在当前发送里。 */
function rebindNewChatDraft() {
  var draft = $('#zq-draft'), binding = state.chatDraft;
  if (!draft || !binding || binding.key() === chatDraftKey()) return;
  var text = draft.value, oldKey = binding.key();
  binding.flush();
  binding.reload();
  draft.value = text;
  draft.dispatchEvent(new Event('input', { bubbles: true }));
  binding.flush();
  if (oldKey && drafts) drafts.clearIf(oldKey, text);
}
function watchAutoTitle(notebookId) {
  if (state.titleWatchFor === notebookId) return;
  state.titleWatchFor = notebookId;
  var tries = 0;
  function tick() {
    var nb = (state.notebooks || []).find(function (x) { return Number(x.id) === Number(notebookId); });
    if (nb && nb.title && !isProvisionalTitle(nb.title)) {
      state.titleWatchFor = null;
      if (state.rollTitleId == null) revealTitle(notebookId, nb.title);
      return;
    }
    if (tries++ >= 20) { state.titleWatchFor = null; return; }
    setTimeout(function () {
      api.get('/ai/notebooks').then(function (list) {
        var next = (list || []).find(function (x) { return Number(x.id) === Number(notebookId); });
        var arrived = next && next.title && !isProvisionalTitle(next.title);
        state.notebooks = list || [];
        if (arrived) {
          state.titleWatchFor = null;
          revealTitle(notebookId, next.title);
          return;
        }
        tick();
      }).catch(function () { tick(); });
    }, 400);
  }
  tick();
}
function isCliArchive(nb) {
  return !!(nb && typeof nb.description === 'string' && nb.description.indexOf('命令行会话 ') === 0);
}
function chatOnlyNotebooks() {
  var taken = {};
  if (inDesktop()) {
    (state.localSessions || []).forEach(function (s) {
      var m = /^app-(\d+)$/.exec(String(s.id || ''));
      if (m && sessionNotebook(s)) taken[m[1]] = true;
    });
    folderDrafts().forEach(function (d) { taken[String(d.id)] = true; });
  }
  return (state.notebooks || []).filter(function (nb) {
    if (isCliArchive(nb)) return false;
    if (!inDesktop() && nb.clientSessionId && /^app-\d+$/.test(String(nb.clientSessionId))) return false;
    if (nb.folderPath) return false;
    if (taken[String(nb.id)]) return false;
    return true;
  });
}
function chatRowHtml(nb) {
  var on = !state.freshChat && !state.transcriptOnly && !state.localChatId && Number(nb.id) === Number(state.notebookId);
  return '<div class="zq-chat-row" data-chat-nb="' + nb.id + '"' + (on ? ' aria-current="true"' : '') + '>'
    + '<button type="button" class="zq-chat-row-name">' + (rollingTitle(nb.id) ? titleRollHtml(nb.title || '新对话') : esc(nb.title || '新对话')) + '</button>'
    + '<button type="button" class="zq-chat-row-more" data-chat-more="' + nb.id + '" aria-label="对话操作" title="对话操作">' + icon('more-horizontal') + '</button>'
    + '</div>';
}
function renderChatSidebar() {
  var host = $('#zq-local-chats');
  if (!host) return;
  // 重画会换掉整段 DOM。滚动记在侧栏上，画完放回去，点文件夹不会把列表弹回最上面。
  var side = host.closest && host.closest('.zq-ai-side');
  var keptScroll = side ? side.scrollTop : 0;
  var chats = chatOnlyNotebooks();
  var html = '<div class="zq-side-head"><div class="zq-side-label">只聊天</div>'
    + '<button type="button" class="zq-local-folder-add" data-chat-only-new="1" aria-label="新开一段只聊天" title="新开一段只聊天">' + icon('plus') + '</button></div>';
  html += chats.length ? chats.map(chatRowHtml).join('')
    : '<div class="zq-chat-empty">还没有只聊天。点「新对话」，发出第一句之后会出现标题。</div>';
  if (inDesktop()) html += folderSectionHtml();
  host.innerHTML = html;
  wireChatSidebar(host);
  if (side) side.scrollTop = keptScroll;
}
function folderSectionHtml() {
  var blocks = state.folderBlocks || [];
  var html = '<div class="zq-side-label">文件夹</div>';
  if (!blocks.length) {
    html += '<div class="zq-chat-empty">还没有文件夹。之前选过的会出现在这里。</div>';
  } else {
    html += blocks.map(function (f) {
      var shown = (f.sessions || []).filter(listedFolderSession);
      // 和只聊天同一种行（第二百三十九轮）：悬停出三个点。原来是一个光秃秃的按钮，删不了、也改不了名。
      // 本机记录只删这一条会话，不删除工作区文件；由本机宿主再次检查路径和运行锁。
      // 收起时也把对话行画进 DOM（第二百五十九轮）：就地展开要有内容可展开，折叠动画也才有高度可过渡。
      var chats = shown.length ? shown.map(function (s) {
        var on = state.localChatId === s.id && sameFolder(state.localChatFolder, f.path);
        var owner = sessionNotebook(s);
        return '<div class="zq-chat-row zq-chat-row-nested" data-local-row="' + esc(s.id) + '" data-local-folder="' + esc(f.path) + '"' + (on ? ' aria-current="true"' : '') + '>'
          + '<button type="button" class="zq-chat-row-name" data-local-chat="' + esc(s.id) + '" data-local-folder="' + esc(f.path) + '">'
          + ((owner && rollingTitle(owner.id)) ? titleRollHtml(sessionLabel(s)) : esc(sessionLabel(s))) + '</button>'
          + (owner ? '<button type="button" class="zq-chat-row-more" data-chat-more="' + owner.id + '" aria-label="对话操作" title="对话操作">' + icon('more-horizontal') + '</button>'
            : '<button type="button" class="zq-chat-row-more" data-local-more="' + esc(s.id) + '" data-local-folder="' + esc(f.path) + '" aria-label="对话操作" title="对话操作">' + icon('more-horizontal') + '</button>')
          + '</div>';
      }).join('') : '<div class="zq-local-empty">这个文件夹里还没有对话</div>';
      var current = !state.chatOnly && wsStatus && sameFolder(wsStatus.selectedRoot, f.path);
      return '<div class="zq-local-folder' + (f.open ? ' is-open' : '') + '">'
        + '<div class="zq-local-folder-row">'
        + '<button type="button" class="zq-local-folder-btn" data-folder="' + esc(f.path) + '" aria-expanded="' + (f.open ? 'true' : 'false') + '"' + (current ? ' aria-current="true"' : '') + ' title="' + esc(f.path) + '">'
        + '<span class="zq-local-folder-caret" aria-hidden="true">' + icon('chevron-right') + '</span>'
        + icon('folder') + '<span>' + esc(f.name) + '</span></button>'
        + '<button type="button" class="zq-local-folder-add" data-folder-new="' + esc(f.path) + '" aria-label="在这个文件夹里新开一段聊天" title="在这个文件夹里新开一段聊天">' + icon('plus') + '</button>'
        + '</div>'
        + '<div class="zq-local-folder-chats"><div class="zq-local-folder-chats-inner">' + chats + '</div></div></div>';
    }).join('');
  }
  html += '<button type="button" class="zq-local-folder-btn" data-add-folder="1">' + icon('plus') + '<span>添加文件夹</span></button>';
  return html;
}
function wireChatSidebar(host) {
  $all('[data-chat-nb]', host).forEach(function (row) {
    var id = Number(row.getAttribute('data-chat-nb'));
    var name = row.querySelector('.zq-chat-row-name');
    if (name) name.onclick = function () { openChatNotebook(id); };
  });
  // 只聊天和文件夹里的对话同一套三个点：重命名、删除
  $all('[data-chat-more]', host).forEach(function (more) {
    var id = Number(more.getAttribute('data-chat-more'));
    var localRow = more.closest ? more.closest('[data-local-row]') : null;
    var localId = localRow ? localRow.getAttribute('data-local-row') : '';
    var localFolder = localRow ? localRow.getAttribute('data-local-folder') : '';
    more.onclick = function (e) {
      e.stopPropagation();
      var nb = (state.notebooks || []).find(function (x) { return Number(x.id) === id; });
      if (!nb) return;
      var rect = more.getBoundingClientRect();
      popMenu(rect.left, rect.bottom + 4, [
        { label: '重命名', onClick: function () {
          if (localId) openLocalChat(localId, localFolder); else openChatNotebook(id);
          beginTitleEdit();
        } },
        { label: '删除', danger: true, onClick: function () { deleteChatNotebook(nb); } }
      ]);
    };
  });
  $all('[data-local-more]', host).forEach(function (more) {
    var localId = more.getAttribute('data-local-more');
    var folder = more.getAttribute('data-local-folder');
    more.onclick = function (e) {
      e.stopPropagation();
      var row = (state.localSessions || []).find(function (s) { return s.id === localId && (!folder || sameFolder(s.folder, folder)); });
      if (!row) return;
      var rect = more.getBoundingClientRect();
      popMenu(rect.left, rect.bottom + 4, [
        { label: '重命名', onClick: function () { openLocalChat(localId, folder); beginTitleEdit(); } },
        { label: '删除', danger: true, onClick: function () { deleteLocalChat(row); } }
      ]);
    };
  });
  var chatOnlyNew = $('[data-chat-only-new]', host);
  if (chatOnlyNew) chatOnlyNew.onclick = function () { startChatOnly(); };
  wireLocalChats(host);
}
function openChatNotebook(id) {
  if (state.sendEntering) return;
  setChatOnly(true);
  if (Number(state.notebookId) === Number(id) && !state.freshChat && !state.transcriptOnly && !state.localChatId) return;
  state.freshChat = false;
  state.transcriptOnly = false;
  state.transcriptMissing = false;
  state.localChatId = '';
  state.localChatTitle = '';
  setAiNotebookId(Number(id));
  rememberNotebook(id);
  clearSessionFiles();
  clearPendingSources();
  state.messages = [];
  messageLoadRevision++;
  renderNotebooks();
  renderChatSidebar();
  renderAiMessages();
  renderArtifacts([]);
  loadAiSources();
  renderAgentPanels();
  safe('加载聊天记录', loadAiMessages);
  var draft = $('#zq-draft');
  if (draft && !draft.value) {
    draft.placeholder = inDesktop()
      ? '输入 / 查看命令'
      : '今天想先处理什么？';
  }
}
var deletingLocalChats = {};
function localChatDeleteKey(folder, id) { return folderKey(folder) + '\n' + String(id || ''); }
function localChatDeleting(folder, id) { return !!(id && deletingLocalChats[localChatDeleteKey(folder, id)]); }
function localChatDeletionBusy(row) {
  return state.localChatId === row.id && sameFolder(state.localChatFolder, row.folder)
    && (state.sendEntering || state.aiSending || currentTurn() || runningTurn());
}
async function deleteLocalChat(row) {
  if (!row || !row.id || !row.folder) return;
  var owner = sessionNotebook(row);
  if (owner) return deleteChatNotebook(owner);
  var id = row.id, folder = row.folder, key = localChatDeleteKey(folder, id);
  if (deletingLocalChats[key]) return;
  if (localChatDeletionBusy(row)) { toast('这段对话正在生成，请结束后再删除', 'error'); return; }
  deletingLocalChats[key] = true;
  try {
    if (!await askConfirm({ title: '删除对话',
      message: '删除「' + sessionLabel(row) + '」的本机聊天记录和附属截图？工作区文件会保留。删除后不可恢复。',
      okText: '删除', danger: true })) return;
    if (localChatDeletionBusy(row)) { toast('这段对话正在生成，请结束后再删除', 'error'); return; }
    return await safe('删除对话', async function () {
      var receipt;
      try {
        receipt = inDesktop() ? await localCall({ action: 'deleteSession', folder: folder, id: id })
          : await api.del('/workspace/local-session?root=' + encodeURIComponent(folder) + '&id=' + encodeURIComponent(id));
      } catch (error) {
        if (inDesktop() && /认不出的请求|unknown.*request|not supported/i.test(String(error && error.message || error))) {
          throw new Error('请更新桌面应用后再删除本机聊天记录');
        }
        throw error;
      }
      if (!receipt || receipt.deleted !== id) throw new Error('没能确认聊天记录已删除，请刷新后重试');
      var current = state.localChatId === id && sameFolder(state.localChatFolder, folder);
      state.localSessions = (state.localSessions || []).filter(function (s) { return s.id !== id || !sameFolder(s.folder, folder); });
      (state.folderBlocks || []).forEach(function (block) {
        if (sameFolder(block.path, folder)) block.sessions = (block.sessions || []).filter(function (s) { return s.id !== id; });
      });
      var titles = localTitles();
      delete titles[localTitleKey(folder, id)];
      try { localStorage.setItem('zq.local.titles', JSON.stringify(titles)); } catch (e) {}
      if (current) { setChatOnly(false); openBlankChat(); state.localChatFolder = folder; }
      renderChatSidebar();
      toast(receipt.warning || '已删除');
      await renderAgentPanels();
    });
  } finally { delete deletingLocalChats[key]; }
}
function notebookDeletionBusy(nb) {
  return !!(chatTurns[turnKey(nb.id)] || runningTurn(nb.id)
    || (state.sendEntering && Number(state.notebookId) === Number(nb.id)));
}
async function deleteChatNotebook(nb) {
  if (!nb) return;
  if (notebookDeletionBusy(nb)) { toast('这段对话正在生成，请结束后再删除', 'error'); return; }
  if (!await askConfirm({
    title: '删除对话',
    message: '删除「' + (nb.title || '新对话') + '」？聊天记录和资料会一并删除。删除后不可恢复。',
    okText: '删除',
    danger: true
  })) return;
  if (notebookDeletionBusy(nb)) { toast('这段对话正在生成，请结束后再删除', 'error'); return; }
  return safe('删除对话', async function () {
    await api.del('/ai/notebooks/' + nb.id);
    var wasLocal = state.localChatId === 'app-' + nb.id && nb.folderPath
      && sameFolder(state.localChatFolder, nb.folderPath);
    var wasCurrent = state.localChatId ? wasLocal : !state.transcriptOnly && Number(state.notebookId) === Number(nb.id);
    forgetFolderDraft(nb.id);
    state.notebooks = (state.notebooks || []).filter(function (x) { return Number(x.id) !== Number(nb.id); });
    if (wasCurrent) {
      // 删的是正看着的这段：回到同一处的空白新对话（文件夹里的回文件夹，只聊天的回只聊天），不跳到别的对话（照 Claude）
      setAiNotebookId(null);
      state.notebookId = null;
      state.localChatId = '';
      state.localChatTitle = '';
      state.messages = [];
      clearPendingSources();
      // 不预先建一段（左侧会多出一条空的「未命名聊天」）：发出第一句时才建，文件夹里的照样建在这个文件夹里
      setChatOnly(!(nb.folderPath || wasLocal));
      openBlankChat();
    }
    toast('已删除');
    await loadAiNotebooks();
    loadLocalChats();
    await renderAgentPanels();
  });
}
async function loadLocalChats() {
  var host = $('#zq-local-chats');
  if (!host) return;
  var folders = inDesktop() ? knownFolders() : await rememberedFolders();
  if (!folders.length && !inDesktop()) {
    state.localSessions = [];
    state.folderBlocks = [];
    renderChatSidebar();
    return;
  }
  if (!state.folderOpen) state.folderOpen = {};
  if (!folders.length) {
    state.localSessions = [];
    state.folderBlocks = [];
    renderChatSidebar();
    return;
  }
  var blocks = [];
  var flat = [];
  for (var i = 0; i < folders.length; i++) {
    var path = folders[i];
    var data = null;
    try { data = await fetchLocalIndex(path); } catch (e) { data = null; }
    var sessions = data && data.sessions || [];
    sessions.forEach(function (s) { s.folder = path; });
    sessions = sessions.filter(listedFolderSession);
    flat = flat.concat(sessions);
    if (state.folderOpen[path] == null) {
      var current = wsStatus && (wsStatus.root || wsStatus.selectedRoot);
      state.folderOpen[path] = current ? sameFolder(path, current) : i === 0;
    }
    blocks.push({ path: path, name: (data && data.folder) || projectName(path), sessions: sessions, open: !!state.folderOpen[path] });
  }
  (state.notebooks || []).forEach(function (nb) {
    if (!nb || !nb.folderPath) return;
    // 文件夹里的对话只在这台设备上出现（第二百五十四轮）
    if (!folderChatVisible(nb, folders)) return;
    var block = null;
    for (var n = 0; n < blocks.length; n++) if (sameFolder(blocks[n].path, nb.folderPath)) block = blocks[n];
    if (!block) {
      block = { path: nb.folderPath, name: projectName(nb.folderPath), sessions: [], open: true };
      blocks.push(block);
    }
    var sid = 'app-' + nb.id;
    if (block.sessions.some(function (s) { return s.id === sid; })) return;
    var row = { id: sid, title: nb.title || '未命名聊天', messages: 0, folder: block.path, draft: true };
    block.sessions.unshift(row);
    flat.unshift(row);
  });
  folderDrafts().forEach(function (d) {
    var block = null;
    for (var j = 0; j < blocks.length; j++) if (sameFolder(blocks[j].path, d.folder)) block = blocks[j];
    if (!block) return;
    var sid = 'app-' + d.id;
    if (block.sessions.some(function (s) { return s.id === sid; })) return;
    var row = { id: sid, title: '未命名聊天', messages: 0, folder: block.path, draft: true };
    block.sessions.unshift(row);
    flat.unshift(row);
  });
  state.localSessions = flat;
  state.folderBlocks = blocks;
  renderChatSidebar();
}
async function rememberedFolders() {
  try {
    var data = await api.get('/workspace/remembered-folders');
    var list = data && data.folders;
    return Array.isArray(list) ? list.filter(function (x) { return typeof x === 'string' && x; }).slice(0, 20) : [];
  } catch (e) {
    return [];
  }
}
function fetchLocalIndex(path) {
  if (inDesktop()) return localCall({ action: 'sessions', folder: path });
  return api.get('/workspace/local-sessions?root=' + encodeURIComponent(path));
}
function fetchLocalTranscript(folder, id) {
  if (inDesktop()) return localCall({ action: 'transcript', folder: folder, id: id });
  return api.get('/workspace/local-session?root=' + encodeURIComponent(folder) + '&id=' + encodeURIComponent(id));
}
/** 左侧文件夹的顺序。点一下只是选中、在原地展开，不把这一条挪到最上面（Claude 的项目列表也停在原地）。 */
function folderSidebarOrder(status, recents) {
  var root = status && (status.root || status.selectedRoot) || '';
  var list = [].concat((status && status.folders) || [], recents || []);
  if (root) list.push(root);
  return list.filter(function (x, i, all) {
    if (!x) return false;
    for (var j = 0; j < i; j++) if (sameFolder(all[j], x)) return false;
    return true;
  }).slice(0, 20);
}
function knownFolders() {
  // 桌面里只列外壳真授权过的文件夹：最近项目可能留着挪走 / 改名前的旧路径，老页面也可能把别的电脑的
  // 路径记进来。列出来也点不动，右侧加号还会弹「这个文件夹还没在本机授权过」（第二百五十五轮）。
  var allowed = (wsStatus && wsStatus.folders) || [];
  var recents = recentProjects().filter(function (path) { return !inDesktop() || !!listedFolder(allowed, path); });
  var list = folderSidebarOrder(wsStatus, recents);
  if (!inDesktop()) return list;
  return list.filter(function (path) { return !!listedFolder(allowed, path); });
}
function wireLocalChats(host) {
  $all('[data-local-chat]', host).forEach(function (b) {
    b.onclick = function () { openLocalChat(b.getAttribute('data-local-chat'), b.getAttribute('data-local-folder')); };
  });
  $all('[data-folder]', host).forEach(function (b) {
    b.onclick = function () { toggleFolderOpen(b.getAttribute('data-folder'), b); };
  });
  $all('[data-folder-new]', host).forEach(function (b) {
    b.onclick = function (e) {
      if (e.stopPropagation) e.stopPropagation();
      prepareFolderChat(b.getAttribute('data-folder-new'));
    };
  });
  var add = $('[data-add-folder]', host);
  if (add) add.onclick = function () {
    pickProjectFolder('', function (picked) {
      rememberProject(picked);
      if (wsStatus) switchWorkspace(modeForProject(wsStatus.selectedMode), picked);
      else loadLocalChats();
    });
  };
}
/**
 * 点文件夹那一行：只管展开 / 收起（第二百五十九轮，照 Claude 的项目列表）。
 * 不再切换工作区 —— 切过去靠点里面的对话，或行右边的加号。
 * 就地改类和 aria-expanded，不重画整段侧栏：重画会把折叠动画吃掉。
 */
function toggleFolderOpen(path, button) {
  if (!path) return;
  if (!state.folderOpen) state.folderOpen = {};
  var next = !state.folderOpen[path];
  state.folderOpen[path] = next;
  (state.folderBlocks || []).forEach(function (block) { if (sameFolder(block.path, path)) block.open = next; });
  var wrap = button && button.closest ? button.closest('.zq-local-folder') : null;
  if (!wrap) { renderChatSidebar(); return; }
  wrap.classList.toggle('is-open', next);
  button.setAttribute('aria-expanded', next ? 'true' : 'false');
}
function localChatLabel(current) {
  if (!state.localChatId || !state.localChatTitle) return '';
  if (current && state.localChatId === 'app-' + current.id) return '';
  return state.localChatTitle;
}
/** 本机旧记录没有独立trace时，只复用真正存下的思考、工具调用与匹配结果；不猜耗时和退出码。 */
function localTranscriptMessages(messages, sessionId) {
  var actions = {
    shell: ['run', '运行'], run_command: ['run', '运行'], read_file: ['read', '读取'], list_files: ['list', '列出'],
    search: ['search', '搜索'], glob: ['list', '找文件'], write_file: ['create', '写入'], edit_file: ['edit', '修改'],
    apply_patch: ['patch', '打补丁'], delete_file: ['delete', '删除']
  };
  // 第二百六十轮：记录里每一轮模型调用是一条助手消息，只有工具调用、没有正文的那几条原来各画一条灰色
  // 「做了 N 步」。现在它们不单独成一条，步骤留给下一条有正文的回答（用户定的）；一路没等到正文的，
  // 整轮留一条说明（第二百六十二轮），步骤仍然不画。
  var out = [];
  var pending = [];
  var pendingDropped = 0;
  var sawAssistant = false, emitted = false, lastRequestId = '';
  function closeTurn() {
    if (sawAssistant && !emitted) {
      out.push({ role: 'assistant', content: '', requestId: lastRequestId, noOutput: true, hiddenSteps: pending.length });
    }
    pending = [];
    pendingDropped = 0;
    sawAssistant = false;
    emitted = false;
    lastRequestId = '';
  }
  (messages || []).forEach(function (m, index) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return;
    var requestId = 'local:' + sessionId + ':' + index;
    if (m.role === 'user') {
      closeTurn();   // 换了一个回合：前面没等到正文的步骤不再往后带
      out.push({ role: 'user', content: m.content || '', requestId: requestId });
      return;
    }
    sawAssistant = true;
    lastRequestId = requestId;
    var result = { role: 'assistant', content: m.content || '', requestId: requestId };
    var saved = Array.isArray(m.steps) ? m.steps : m.steps && m.steps.steps;
    var steps = Array.isArray(saved) ? saved.filter(function (s) { return s && typeof s === 'object'; }).slice(0, 200) : [];
    var dropped = (m.steps && m.steps.dropped || 0) + Math.max(0, (Array.isArray(saved) ? saved.length : 0) - steps.length);
    if (!steps.length) {
      if (m.reasoning) steps.push({ id: 'reasoning', kind: 'thinking', title: '思考', status: 'recorded', summary: '历史思考', detail: { text: String(m.reasoning) } });
      (m.toolCalls || []).slice(0, 200).forEach(function (call, callIndex) {
        var args = {};
        try { args = JSON.parse(call.arguments || '{}'); } catch (e) { /* 坏参数保留原文，不执行 */ }
        if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
        var action = actions[call.name] || ['other', call.name || '工具调用'];
        var found = (m.toolResults || []).filter(function (row) { return row.id === call.id; });
        var output = found.map(function (row) { return row.content || ''; }).join('\n');
        var step = { id: 'tool-' + callIndex, kind: action[0], title: action[1], status: 'recorded',
          target: String(args.command || args.path || args.query || args.pattern || ''), summary: found.length ? '历史工具结果' : '仅有调用记录，没有工具结果' };
        if (step.kind === 'run') step.detail = { command: String(args.command || call.name || '') + (Array.isArray(args.args) && args.args.length ? ' ' + args.args.join(' ') : ''), output: output || (found.length ? '（记录的输出为空）' : '这段记录没有保存工具结果。') };
        else step.detail = { items: ['调用参数：' + (call.arguments || '{}')].concat(found.length ? output.split('\n') : ['这段记录没有保存工具结果。']) };
        steps.push(step);
      });
    }
    if (!String(result.content || '').trim()) {
      // 合并后 id 不能撞：每一轮自己的 id（reasoning / tool-0）会重复，按来源轮次加前缀
      pending = pending.concat(steps.map(function (s) { return Object.assign({}, s, { id: 'r' + index + '-' + s.id }); }));
      pendingDropped += dropped;
      return;
    }
    var all = pending.concat(steps);
    if (all.length) result.steps = { steps: all, dropped: pendingDropped + dropped };
    pending = [];
    pendingDropped = 0;
    emitted = true;
    out.push(result);
  });
  closeTurn();
  return out;
}
function openLocalChat(id, folderHint) {
  if (state.sendEntering) return;
  clearSessionFiles();
  setChatOnly(false);
  var sessions = state.localSessions || [];
  state.freshChat = false;
  state.localChatId = id;
  var row = sessions.find(function (s) { return s.id === id && (!folderHint || sameFolder(s.folder, folderHint)); });
  state.localChatTitle = row ? sessionLabel(row) : '';
  state.localChatFolder = row && row.folder || '';
  if (state.localChatFolder) selectFolder(state.localChatFolder);
  paintChatOnly();
  var app = /^app-(\d+)$/.exec(id || '');
  var owned = app && row && sessionNotebook(row);
  if (owned) {
    state.transcriptOnly = false;
    state.transcriptMissing = false;
    setAiNotebookId(Number(app[1]));
    rememberNotebook(state.notebookId);
    clearPendingSources();
    state.messages = [];
    state.chatHasMore = false;
    state.chatLoadingMore = false;
    renderNotebooks();
    renderAiMessages();
    renderArtifacts([]);
    loadAiSources();
    loadAiMessages();
    renderAgentPanels();
    loadLocalChats();
    var ownedDraft = $('#zq-draft');
    if (ownedDraft && !ownedDraft.value) ownedDraft.placeholder = draftPlaceholder();
    return;
  }
  state.transcriptOnly = true;
  // 直接改号不会重画决策：上一段的计划会留在右侧（setAiNotebookId 才会收）
  showUnscopedChat();
  // 这段记录只在本机：圆圈上要的是它的数，不是上一段对话的（第二百六十九轮）；数从本机宿主来（和命令行 /usage 同一个口径）
  paintContextUsage(true);
  refreshContextUsage().catch(function () { /* 圆圈不更新而已 */ });
  askLocalContext(ctxKey()).catch(function () { /* 问不到本机宿主就照服务器那份 */ });
  state.transcriptMissing = false;
  state.transcriptEarlier = false;
  state.messages = [];
  restoreLiveTurn();
  messageLoadRevision++;
  state.historyOf = { notebookId: state.notebookId };
  renderCurrentNotebookLabel();
  renderAiMessages();
  renderChatSidebar();
  var draft = $('#zq-draft');
  if (draft && !draft.value) draft.placeholder = draftPlaceholder();
  var folder = row && row.folder;
  if (!folder) {
    state.transcriptMissing = true;
    renderAiMessages();
    return;
  }
  fetchLocalTranscript(folder, id).then(function (data) {
    if (state.localChatId !== id || !sameFolder(state.localChatFolder, folder)) return;
    var msgs = (data && data.messages) || [];
    state.transcriptMissing = !msgs.length;
    state.transcriptEarlier = !!(data && data.earlier);
    state.messages = localTranscriptMessages(msgs, id);
    restoreLiveTurn();
    state.historyOf = { notebookId: state.notebookId };
    renderAiMessages();
  }).catch(function () {
    if (state.localChatId !== id || !sameFolder(state.localChatFolder, folder)) return;
    state.transcriptMissing = true;
    state.messages = [];
    restoreLiveTurn();
    state.historyOf = { notebookId: state.notebookId };
    renderAiMessages();
  });
}

function paintWorkspaceBar(status) {
  var bar = $('#zq-ws-bar'), tier = $('#zq-tier-pick');
  if (!bar) return;
  closeWorkspaceMenu();
  wsStatus = status;
  var only = !!(status && status.artifactOnly);   // 服务器上：没有文件夹，只有产物
  bar.hidden = !status || (only && (status.selectedMode || 'OFF') === 'OFF');   // 只剩一句说明：close 时没什么可说
  if (tier) tier.hidden = !status;
  if (!status) { loadLocalChats(); return; }
  $('#zq-ws-project').hidden = !inDesktop() || only;   // 选择文件夹只在桌面应用里
  paintWorkspaceChoice();
  loadLocalChats();
  $('#zq-ws-project').onclick = function () { toggleProjectMenu(); };
  $('#zq-tier').onclick = function () { toggleTierMenu(); };
  var mode = status.selectedMode || 'OFF';
  $('#zq-ws-bar-note').textContent = mode !== 'OFF' && !status.enabled && status.reason ? '没有生效：' + status.reason : '';
  paintChatOnly();
}

// 两个弹出的面板（项目、档位）同一套开关：同时只开一个；点别处、按 Esc 收起（Esc 之后焦点回到按钮）；上下键在几项之间走
var wsMenuOpen = null;
function closeWorkspaceMenu() {
  if (!wsMenuOpen) return;
  var open = wsMenuOpen; wsMenuOpen = null;
  open.menu.hidden = true;
  open.btn.setAttribute('aria-expanded', 'false');
  open.off();
}
function openWorkspaceMenu(menu, btn, focusSelector, opts) {
  closeWorkspaceMenu();
  menu.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  var first = $(focusSelector, menu) || $('button', menu);
  if (first) first.focus();
  var persist = !!(opts && opts.persist);
  function away(e) { if (!menu.contains(e.target) && !btn.contains(e.target)) closeWorkspaceMenu(); }
  function onKey(e) {
    if (e.key === 'Escape') {
      if (persist) return;
      closeWorkspaceMenu(); btn.focus(); return;
    }
    if (e.key === 'Enter' && menu.contains(document.activeElement) && document.activeElement !== btn) {
      e.preventDefault();
      document.activeElement.click();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    var items = $all('button', menu).filter(function (b) { return b.offsetParent !== null; });
    var at = items.indexOf(document.activeElement);
    if (!items.length) return;
    e.preventDefault();
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  }
  if (!persist) document.addEventListener('mousedown', away);
  document.addEventListener('keydown', onKey);
  wsMenuOpen = { menu: menu, btn: btn, off: function () {
    if (!persist) document.removeEventListener('mousedown', away);
    document.removeEventListener('keydown', onKey);
  } };
}

function toggleTierMenu() {
  var menu = $('#zq-tier-menu'), btn = $('#zq-tier');
  if (wsMenuOpen && wsMenuOpen.menu === menu) { closeWorkspaceMenu(); return; }
  var current = wsStatus.selectedMode || 'OFF';
  menu.innerHTML = WS_MODE_CHOICES.map(function (m) {
    var on = m === current;
    return '<button type="button" role="menuitemradio" class="zq-tier-item" data-ws-mode="' + m + '" aria-checked="' + on + '" title="' + esc(WS_MODE_DESC[m]) + '">'
      + '<span class="zq-menu-label">' + esc(WS_MODE_NAME[m]) + '</span>'
      + '<span class="zq-menu-hint">' + esc(WS_MODE_HINT[m]) + '</span>'
      + '<span class="zq-menu-mark">' + (on ? icon('check') : '') + '</span></button>';
  }).join('');
  $all('[data-ws-mode]', menu).forEach(function (b) {
    b.onclick = function () { chooseTier(b.getAttribute('data-ws-mode')); };
  });
  openWorkspaceMenu(menu, btn, '[aria-checked="true"]');
}
function chooseTier(mode) {
  closeWorkspaceMenu();
  if (mode === (wsStatus.selectedMode || 'OFF')) return;
  var root = wsStatus.selectedRoot || '';
  // 没选项目也能开：就是生成到产物。要文件夹点项目那个按钮（第一百一十六轮，原来这里直接弹选文件夹的框）
  switchWorkspace(mode, root);
}

function toggleProjectMenu() {
  var menu = $('#zq-ws-menu'), btn = $('#zq-ws-project');
  if (wsMenuOpen && wsMenuOpen.menu === menu) { closeWorkspaceMenu(); return; }
  var root = wsStatus.selectedRoot || '';
  var desktop = inDesktop();
  function toProject(picked) { switchWorkspace(modeForProject(wsStatus.selectedMode), picked); }
  // 桌面里只列外壳真的授权过的：最近项目里可能留着网页那会儿的路径（服务器上的目录），
  // 在桌面上点它只会得到一句「没授权过」—— 那不如不列
  var recents = recentProjects().filter(function (r) { return !desktop || listedFolder(wsStatus.folders || [], r); });
  var list = [root].concat(desktop ? (wsStatus.folders || []) : []).concat(recents).filter(function (x, i, all) {
    if (!x) return false;
    for (var j = 0; j < i; j++) if (sameFolder(all[j], x)) return false;
    return true;
  });
  menu.innerHTML = (list.length ? '<div class="zq-ws-menu-head">最近的项目</div>' : '')
    + list.map(function (r) {
      return '<button type="button" role="menuitem" class="zq-ws-menu-item" data-ws-root="' + esc(r) + '"' + (sameFolder(r, root) ? ' aria-current="true"' : '') + ' title="' + esc(r) + '">'
        + icon('folder') + '<span class="zq-ws-menu-name">' + esc(projectName(r)) + '</span><span class="zq-ws-menu-path">' + esc(r) + '</span></button>';
    }).join('')
    + '<div class="zq-ws-menu-sep"></div>'
    + '<button type="button" role="menuitem" class="zq-ws-menu-item" data-ws-browse="1">' + icon('plus') + '<span class="zq-ws-menu-name">选择文件夹…</span></button>'
    + (desktop ? '<button type="button" role="menuitem" class="zq-ws-menu-item" data-ws-chat-only="1">' + icon('message-square') + '<span class="zq-ws-menu-name">只聊天</span><span class="zq-ws-menu-path">不用文件夹</span></button>' : '')
    + (desktop ? '' : '<button type="button" role="menuitem" class="zq-ws-menu-item" data-ws-artifact="1"' + (root ? '' : ' aria-current="true"') + '>' + icon('file') + '<span class="zq-ws-menu-name">不选文件夹，生成到产物</span></button>');
  $all('[data-ws-root]', menu).forEach(function (b) {
    b.onclick = function () {
      var r = b.getAttribute('data-ws-root');
      closeWorkspaceMenu();
      if (r !== root || wsStatus.selectedMode === 'OFF') toProject(r);
    };
  });
  $('[data-ws-browse]', menu).onclick = function () {
    closeWorkspaceMenu();
    pickProjectFolder(root, toProject);
  };
  var chatOnlyBtn = $('[data-ws-chat-only]', menu);
  if (chatOnlyBtn) chatOnlyBtn.onclick = function () { closeWorkspaceMenu(); startChatOnly(); };
  var artifactBtn = $('[data-ws-artifact]', menu);
  if (artifactBtn) artifactBtn.onclick = function () {
    closeWorkspaceMenu();
    if (root || wsStatus.selectedMode === 'OFF') switchWorkspace(modeForProject(wsStatus.selectedMode), '');
  };
  openWorkspaceMenu(menu, btn, '[aria-current="true"]');
}

/**
 * 把外壳那边的文件夹列表拉一遍（第一百三十三轮）。
 *
 * <p>用户：「为什么会显示这个文件夹还没有在选择文件夹里面选过」。桌面里选文件夹走的是系统框，
 * 外壳把安全书签加进自己的列表，<b>页面手里的 wsStatus.folders 还是上一次的</b> ——
 * 于是刚选完就切过去，会被 switchWorkspace 的「没授权过」挡下来。选完先拉一次再切。
 */
async function refreshDesktopFolders() {
  try {
    var st = await localCall({ action: 'status' });
    if (!st || !Array.isArray(st.folders)) return;
    wsStatus = Object.assign({}, wsStatus || {}, {
      desktop: true,
      folders: st.folders.filter(function (x) { return typeof x === 'string' && x; }),
      available: st.available !== false
    });
  } catch (e) { /* 拉不到就按旧的判，最坏是让用户再点一次 */ }
}

// 选文件夹：弹系统的选择框（后端起的，它和用户在同一台电脑上），等用户选完才回，所以超时给得比后端 10 分钟的上限长。
// 弹不了才退回页面里那个一层层点的。连点两下只弹一个
var WS_PICK_TIMEOUT_MS = 11 * 60 * 1000;
var wsPicking = false;
async function pickProjectFolder(start, onPick) {
  if (wsPicking) return;
  wsPicking = true;
  if (inDesktop()) {
    try {
      await safe('选择文件夹', async function () {
        var res = await localCall({ action: 'pick' });
        if (res && res.folder) {
          // 外壳刚把书签加进去，页面手里的 folders 还是上一次的 —— 不刷新的话
          // switchWorkspace 会拿旧列表把刚选的那个判成「没选过」
          await refreshDesktopFolders();
          markFolderRunnable(res.folder);
          onPick(res.folder);
        }
      });
    } finally { wsPicking = false; }
    return;
  }
  try {
    await safe('选择文件夹', async function () {
      var res = await api.post('/workspace/pick-folder', { start: start || '' }, null, { timeoutMs: WS_PICK_TIMEOUT_MS });
      if (res && res.path) onPick(res.path);
      else if (res && res.unavailable) { toast(res.unavailable + '，用页面里的选择器'); openWorkspaceFolderPicker(start, onPick); }
    });
  } finally {
    wsPicking = false;
  }
}

// 文件夹选择器：走后端 /workspace/browse 一层层点进去。onPick(绝对路径) 选定当前文件夹。
function openWorkspaceFolderPicker(startPath, onPick) {
  var cur = { path: startPath || '', parent: null };
  var h = openModal({
    title: '选择工作文件夹',
    width: 480,
    bodyHtml:
      '<div id="zq-fp-cur" class="zq-mono zq-fp-cur">读取中…</div>' +
      '<div class="zq-fp-bar">' +
        '<button id="zq-fp-up" class="zq-btn-ghost">' + icon('arrow-up') + '上一层</button>' +
        '<button id="zq-fp-pick" class="zq-btn">选定当前文件夹</button>' +
      '</div>' +
      '<div id="zq-fp-list" class="zq-fp-list"></div>',
    onMount: function (body) {
      async function go(path) {
        var res;
        try {
          res = await api.get('/workspace/browse' + (path ? '?path=' + encodeURIComponent(path) : ''));
        } catch (e) { toast('读不了这个目录', 'error'); return; }
        cur.path = res.path; cur.parent = res.parent;
        $('#zq-fp-cur', body).textContent = res.path;
        $('#zq-fp-up', body).disabled = !res.parent;   // 灰掉的样子在样式表（.zq-fp-bar .zq-btn-ghost:disabled）
        var list = $('#zq-fp-list', body);
        var dirs = res.dirs || [];
        list.innerHTML = dirs.length ? '' : '<div class="zq-fp-note">（没有子文件夹）</div>';
        // 一项是一个按钮（原来是没有 href 的 <a>，键盘 Tab 不到）；悬停的底色在样式表
        dirs.forEach(function (d) {
          var a = document.createElement('button');
          a.type = 'button';
          a.className = 'zq-fp-item';
          a.innerHTML = icon('folder') + '<span class="zq-fp-name">' + esc(d.name) + '</span>';
          a.onclick = function () { go(d.path); };
          list.appendChild(a);
        });
        if (res.truncated) {
          var more = document.createElement('div');
          more.className = 'zq-fp-note';
          more.textContent = '子文件夹太多，只显示了前 500 个';
          list.appendChild(more);
        }
      }
      $('#zq-fp-up', body).onclick = function () { if (cur.parent) go(cur.parent); };
      $('#zq-fp-pick', body).onclick = function () {
        if (!cur.path) return;
        onPick(cur.path);
        h.close();
      };
      go(cur.path);
    }
  });
}


async function loadDesktopWorkspace() {
  var st = null;
  try { st = await localCall({ action: 'status' }); } catch (e) { paintWorkspaceBar(null); return; }
  var folders = st && Array.isArray(st.folders) ? st.folders.filter(function (x) { return typeof x === 'string' && x; }) : [];
  var mode = 'OFF', root = '';
  try {
    var savedMode = localStorage.getItem('zq.desktop.mode');
    if (WS_MODE_ORDER.indexOf(savedMode) >= 0) mode = savedMode;
    root = localStorage.getItem('zq.desktop.folder') || '';
  } catch (e) { /* 没有就关着 */ }
  root = listedFolder(folders, root) || folders[0] || '';
  var available = !!(st && st.available);
  paintWorkspaceBar({
    selectedMode: mode, selectedRoot: root, folders: folders, desktop: true, available: available,
    enabled: mode !== 'OFF' && !!root && available,
    reason: mode !== 'OFF' && !root ? '先选一个项目文件夹' : (mode !== 'OFF' && !available ? '这台电脑没有本机代码助手' : null)
  });
}
async function loadWorkspace() {
  if (inDesktop()) { await loadDesktopWorkspace(); return; }
  var status = null;
  try {
    // /settings 只认本机的请求（第一百一十五轮起登录的用户都能用）：拿得到 = 在本机，选项目和档位就该显示（哪怕当前 close，要给他开的地方）。拿不到（403）= 非管理员，静默不显示
    status = await api.get('/workspace/settings');
  } catch (e) { /* 不显示 */ }
  paintWorkspaceBar(status);
}

/**
 * 生成中又发了一条：排进队列（第一百三十二轮）。
 * 原来 sendAiMessage 一开头就是  —— 字被静默吃掉，用户以为发出去了。
 * 现在进队列，这一轮回答完自动发；每条可以「立即」（打断这一轮）或者「×」删掉。
 */
function queueStorageKey() {
  return 'zq.ai.queue.' + String(state.user && state.user.id != null ? state.user.id : 'anonymous');
}
function restoreSendQueue() {
  try {
    var list = JSON.parse(sessionStorage.getItem(queueStorageKey()) || '[]');
    state.sendQueue = Array.isArray(list) ? list.filter(function (item) {
      return item && typeof item.text === 'string' && item.text.trim() && Date.now() - Number(item.at || 0) < 24 * 60 * 60 * 1000;
    }) : [];
  } catch (e) { state.sendQueue = []; }
}
function saveSendQueue() {
  try { sessionStorage.setItem(queueStorageKey(), JSON.stringify(state.sendQueue || [])); } catch (e) { /* 隐私模式 */ }
}
function enqueueSend(text) {
  state.sendQueue = state.sendQueue || [];
  var here = localScope();
  state.sendQueue.push({ text: text, nb: state.notebookId || null, localId: here ? here.id : '', folder: here ? here.folder : '', at: Date.now() });
  var inp = $('#zq-draft');
  if (inp) { inp.value = ''; setDraftHeight(inp, DRAFT_BASE_HEIGHT); paintSlash(); }
  if (state.chatDraft) state.chatDraft.flush();
  renderSendQueue();
  toast('已排队：这一轮回答完就发');
}

/** 这一轮能不能补充：拿到了编号、就是这个对话的。桌面本机那一轮（第一百五十三轮）要在桌面应用里（经外壳交给宿主） */
function canSteer(info) {
  if (!info || !info.runId || (info.kind === 'desktop' && !inDesktop())) return false;
  return sameChat(info.nb, info.localId ? { id: info.localId, folder: info.localFolder || info.folder || '' } : null);
}
function sameSlot(a, b) {
  var aLocal = a && a.localId ? { id: a.localId, folder: a.localFolder || a.folder || '' } : null;
  var bLocal = b && b.localId ? { id: b.localId, folder: b.folder || '' } : null;
  if (aLocal || bLocal) return !!(aLocal && bLocal && aLocal.id === bLocal.id && folderKey(aLocal.folder) === folderKey(bLocal.folder));
  return (a && a.nb || null) === (b && b.nb || null);
}
/** 把一句补充交给这一轮，回 { delivered: 'current' | 'next' }：服务端那一轮问 /say，桌面本机那一轮问外壳 */
function steerCall(info, text) {
  if (info.kind !== 'desktop') return api.post('/ai/runs/' + info.runId + '/say', { text: text });
  return localCall({ action: 'say', runId: info.runId, text: text }).then(function (res) {
    return { delivered: res && res.accepted === true ? 'current' : 'next' };
  }, function (e) {
    // 旧外壳不认 say：不是出错，是这个版本补不了 —— 排队，告诉用户更新
    var msg = String((e && e.message) || e || '');
    if (msg.indexOf('认不出') >= 0) return { delivered: 'next', outdated: true };
    throw e;
  });
}

/**
 * 补充给正在跑的这一轮（第一百五十二轮，docs/steer-plan.md 第 3 步）：排队条里先放一行「待送达」，问服务端收不收。
 * 收下（current）：等 message.steer.delivered 再拿掉；接不了（next：已经在写最终回答 / 收尾了）：变回排队，这一轮结束就发。
 */
function steerSend(text) {
  state.sendQueue = state.sendQueue || [];
  var queuedHere = localScope();
  var item = { text: text, nb: state.notebookId || null, localId: queuedHere ? queuedHere.id : '', folder: queuedHere ? queuedHere.folder : '', at: Date.now(), steer: 'sending' };
  state.sendQueue.push(item);
  var inp = $('#zq-draft');
  if (inp) { inp.value = ''; setDraftHeight(inp, DRAFT_BASE_HEIGHT); paintSlash(); }
  if (state.chatDraft) state.chatDraft.flush();
  renderSendQueue();
  steerItem(item);
}
function steerItem(item) {
  var info = runningTurn();
  if (!canSteer(info) || !sameSlot(info, item)) { delete item.steer; renderSendQueue(); return; }
  item.steer = 'sending';
  renderSendQueue();
  steerCall(info, item.text).then(function (res) {
    if (item.steer !== 'sending') return;   // 等回音的时候已经送达 / 被交回了
    if (res && res.delivered === 'current') {
      item.steer = 'pending';
    } else {
      delete item.steer;
      toast(res && res.outdated ? '更新桌面应用后才能中途补充，这句排到这一轮结束后发' : '这一轮已经在收尾，这句排到它结束后立刻发');
    }
    renderSendQueue();
    if (!item.steer && !state.aiSending) pumpSendQueue();
  }).catch(function () {
    delete item.steer;
    renderSendQueue();
    toast('没补进去，已经排队，这一轮结束就发', 'error');
  });
}
/** 送达 / 交回：按原话找排队条里「待送达」的那一行。返回有没有对上的（重放时早就处理过的不再提示） */
function steerSettled(texts, how) {
  var hit = false;
  (texts || []).forEach(function (text) {
    var list = state.sendQueue || [];
    var at = list.findIndex(function (item) { return item.steer && item.text === String(text); });
    if (at < 0) return;
    hit = true;
    var item = list.splice(at, 1)[0];
    if (how === 'returned') {
      delete item.steer;
      list.unshift(item);
    }
  });
  if (hit) renderSendQueue();
  return hit;
}

/** 排队条：在输入框上方，一行一条（样式在 .zq-send-queue，JS 只挂 class） */
function renderSendQueue() {
  saveSendQueue();
  var list = (state.sendQueue || []).map(function (item, i) { return { item: item, index: i }; })
    .filter(function (entry) { return sameChat(entry.item.nb, entry.item.localId ? { id: entry.item.localId, folder: entry.item.folder } : null); });
  var host = $('#zq-send-queue');
  if (!host) {
    var draft = $('#zq-draft');
    if (!draft || !draft.parentNode) return;
    host = document.createElement('div');
    host.id = 'zq-send-queue';
    host.className = 'zq-send-queue';
    draft.parentNode.insertBefore(host, draft);
  }
  host.innerHTML = '';
  // 样式全在 .zq-send-queue 那几条规则里：JS 只挂 class（AiLookTest 盯着，样式不许写在脚本里）
  host.hidden = !list.length;
  if (!list.length) return;
  var queued = 0;
  list.forEach(function (entry) {
    var item = entry.item, i = entry.index;
    var row = document.createElement('div');
    row.className = 'zq-send-queue-row';
    var label = document.createElement('span');
    label.className = 'zq-send-queue-text';
    var brief = item.text.length > 40 ? item.text.slice(0, 40) + '…' : item.text;
    // 补给这一轮、还没被读到的：撤不回来（已经在服务端 / 宿主手里），只写状态，没有按钮
    if (item.steer) {
      row.setAttribute('data-state', 'steer');
      label.textContent = (item.steer === 'sending' ? '补充 · 发送中：' : '补充 · 待送达：') + brief;
      row.appendChild(label);
      host.appendChild(row);
      return;
    }
    label.textContent = '排队 ' + (++queued) + '：' + brief;
    var now = document.createElement('button');
    now.type = 'button'; now.className = 'zq-send-queue-now'; now.textContent = '立即补充';
    now.title = '补给正在回答的这一轮：跑完当前这一步就读到';
    now.onclick = function () { sendQueuedNow(i); };
    var del = document.createElement('button');
    del.type = 'button'; del.className = 'zq-send-queue-del';
    del.innerHTML = icon('x');
    del.setAttribute('aria-label', '取消这条排队');
    del.onclick = function () { state.sendQueue.splice(i, 1); renderSendQueue(); };
    row.appendChild(label); row.appendChild(now); row.appendChild(del);
    host.appendChild(row);
  });
}

/**
 * 「立即补充」：不是打断这一轮，而是把这句话补进这一轮的上下文（第一百三十三轮；第一百五十二轮起代码模式也读得到）。
 *
 * <p>用户：「不是要终止这一轮，是给模型补充信息」。原来这里是 abort 当前这条流 ——
 * 用户看着出来的半截回答当场没了。现在先问服务端能不能补进这一轮（delivered === 'current' 才算收下），
 * 收下了等送达；接不了就留在排队里，这一轮结束立刻发。
 */
function sendQueuedNow(i) {
  var item = (state.sendQueue || [])[i];
  if (!item) return;
  var info = runningTurn();
  if (!canSteer(info) || !sameSlot(info, item)) {
    // 没有可补的那一轮（已经结束了、不在桌面应用里接着的本机那一轮）：排到最前面，等它结束
    state.sendQueue.splice(i, 1);
    state.sendQueue.unshift(item);
    renderSendQueue();
    toast('这一轮补不进去，已经排到最前面，它一结束就发');
    if (!state.aiSending) pumpSendQueue();
    return;
  }
  steerItem(item);
}

/** 这一轮结束了：把队首那条发出去 */
function pumpSendQueue() {
  var info = runningTurn();
  if (state.aiSending || (info && info.kind === 'desktop')
      || (state.messages || []).some(function (m) { return m.status === 'STREAMING'; })) return;
  state.sendQueue = state.sendQueue || [];
  // 这一轮已经结束：还写着「待送达」的（交回的事件没赶上、刷新过页面）就是没读到 —— 变回排队，照顺序发（用户定的：没赶上就接着发）
  state.sendQueue.forEach(function (item) { if (item.steer) delete item.steer; });
  var at = state.sendQueue.findIndex(function (item) { return sameChat(item.nb, item.localId ? { id: item.localId, folder: item.folder } : null); });
  if (at < 0) { renderSendQueue(); return; }
  var next = state.sendQueue.splice(at, 1)[0];
  renderSendQueue();
  sendAiMessage(next.text);
}

// 给测试直接 import 的纯函数（第三十七轮）：step-note-check.js（执行轨迹里一条叙述的转义）、diff-check.js（改动草稿的逐行对比）。
// 它们只用到 esc —— 测试 bind 一个只有 esc 的 sh 就能跑。
export { filesForTurn, traceStepsHtml, traceActivitySummary, mergeTraceStep, liveActivityText, makeStreamApplier, diffLines, diffHtml, generatedFilesHtml, chatTurnFilesHtml, attachmentTileHtml, sentFileTileHtml, sideFileGridHtml, panelArtifactCards, genPreviewKind, genPreviewNode, humanSize, earlierGeneratedFiles, earlierFilesCard, listedFolderSession, isProvisionalTitle, sameFolder, listedFolder, folderSidebarOrder, parseSlash, slashMatches, slashBlocked, bindSlash, paintSlash, sendAiMessage, paintWorkspaceBar, createDecisionView, decisionComplete, decisionPayload };
