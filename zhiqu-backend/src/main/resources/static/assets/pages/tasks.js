// 任务页 —— 第三十四轮从 zhiqu-api.js 挪过来的页面模块（方案第 4 步）。形状见 pages/admin.js 的开头。
// 任务表单（openTaskForm）看板也用，留在壳里经 zqShared 给；列表的状态（state.tasks / taskQuery / taskTotal）照旧放在壳的 state 上 ——
// 表单编辑时要从那里找原来那条任务。打开表单时把 bootTasks 作为「保存之后刷新什么」传进去。
// 第五十二轮（界面打磨第 6 步）：五个下拉 +「查询」换成一行工具条（搜索、状态分段、「筛选」展开第二行，改了就查）；
// 表格的行从一长串内联样式换成样式表里的类（列宽只在 .zq-task-grid 写一处），编辑 / 删除悬停或键盘移到这一行时才出现。

let api, esc, $, $all, empty, fmtDate, safe, askConfirm, state, latestOnly, normalizeTask, qKey, qLabel, pLabel, sLabel, openTaskForm,
  icon, nowMs, serverTime, today, openModal, toast;
export function bind(sh) {
  ({ api, esc, $, $all, empty, fmtDate, safe, askConfirm, state, latestOnly, normalizeTask, qKey, qLabel, pLabel, sLabel, openTaskForm,
    icon, nowMs, serverTime, today, openModal, toast } = sh);
}

export const boots = { 'tasks.html': (sh) => { bind(sh); return bootTasks(); } };

/** 新建、编辑、删除、换状态之后都叫它：工具条只接一次，列表按现在的条件重新取 */
async function bootTasks() {
  wireTools();
  await loadTasks();
}

/** 搜索框打字停多久才查（每个字都查的话，打「周报」要发四趟） */
var SEARCH_DELAY_MS = 300;
/** 排序的默认值（「筛选」上的数字不算它） */
var DEFAULT_SORT = 'updatedAt:desc';

/** 工具条上现在的条件 */
function readFilters() {
  var pressed = $('.zq-task-tools .zq-seg [aria-pressed="true"]');
  var val = function (sel) { var el = $(sel); return el ? el.value : ''; };
  return { keyword: val('#zq-task-q'), status: pressed ? pressed.dataset.status : '', quadrant: val('#zq-task-quadrant'), priority: val('#zq-task-priority'),
    sort: val('#zq-task-sort') || DEFAULT_SORT };
}
/** 条件 → 查询参数（纯函数，tasks-check.js 直接跑） */
function taskParams(f) {
  var params = new URLSearchParams();
  if (f.quadrant) params.set('quadrant', f.quadrant);
  if (f.status !== '') params.set('status', f.status);
  if (f.priority !== '') params.set('priority', f.priority);
  var sort = String(f.sort || DEFAULT_SORT).split(':');
  params.set('sortBy', sort[0]);
  params.set('sortOrder', sort[1] === 'asc' ? 'asc' : 'desc');
  var kw = String(f.keyword || '').trim();
  if (kw) params.set('keyword', kw);
  return params;
}
/** 「筛选」里改过几个（象限、优先级、不是默认的排序）—— 收起来的时候按钮上写出来，不然看不出列表被筛过 */
function extraCount(f) {
  return (f.quadrant ? 1 : 0) + (f.priority !== '' ? 1 : 0) + (f.sort && f.sort !== DEFAULT_SORT ? 1 : 0);
}
function isFiltered(f) {
  return !!(String(f.keyword || '').trim() || f.status !== '' || f.quadrant || f.priority !== '');
}

var toolsWired = false;
var searchTimer = null;
function wireTools() {
  if (toolsWired) return;
  toolsWired = true;
  var reload = function () { clearTimeout(searchTimer); safe('查任务', loadTasks); };
  var newBtn = $('#zq-task-new');
  if (newBtn) newBtn.onclick = function () { openTaskForm(null, bootTasks); };
  var q = $('#zq-task-q');
  if (q) {
    q.addEventListener('input', function () { clearTimeout(searchTimer); searchTimer = setTimeout(reload, SEARCH_DELAY_MS); });
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); reload(); } });
  }
  $all('.zq-task-tools .zq-seg button').forEach(function (b) {
    b.onclick = function () {
      $all('.zq-task-tools .zq-seg button').forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
      reload();
    };
  });
  var more = $('#zq-task-more'), panel = $('#zq-task-filters');
  if (more && panel) {
    more.onclick = function () {
      panel.hidden = !panel.hidden;
      more.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
    };
  }
  ['#zq-task-quadrant', '#zq-task-priority', '#zq-task-sort'].forEach(function (sel) {
    var el = $(sel); if (el) el.onchange = function () { paintMore(); reload(); };
  });
  var clear = $('#zq-task-clear');
  if (clear) clear.onclick = function () { clearFilters(); reload(); };
  $all('[data-task-view]').forEach(function (btn) {
    btn.onclick = function () {
      var mode = btn.getAttribute('data-task-view') || 'list';
      state.taskView = mode;
      $all('[data-task-view]').forEach(function (x) { x.setAttribute('aria-pressed', x === btn ? 'true' : 'false'); });
      var tbl = $('#zq-task-table-wrap'), mat = $('#zq-task-matrix');
      if (tbl) tbl.hidden = mode === 'matrix';
      if (mat) mat.hidden = mode !== 'matrix';
      if (mode === 'matrix') renderTaskMatrix(state.tasks || []);
    };
  });
  var icsBtn = $('#zq-task-ics');
  if (icsBtn) icsBtn.onclick = openIcsImportModal;
}
/** 「筛选」按钮上的数字 */
function paintMore() {
  var label = $('#zq-task-more-label'), more = $('#zq-task-more');
  var n = extraCount(readFilters());
  if (label) label.textContent = n ? '筛选 · ' + n : '筛选';
  if (more) more.classList.toggle('is-active', n > 0);
}
/** 回到什么都不筛：搜索框清空、状态「全部」、象限 / 优先级「全部」、排序默认 */
function clearFilters() {
  var q = $('#zq-task-q'); if (q) q.value = '';
  $all('.zq-task-tools .zq-seg button').forEach(function (x) { x.setAttribute('aria-pressed', x.dataset.status === '' ? 'true' : 'false'); });
  ['#zq-task-quadrant', '#zq-task-priority'].forEach(function (sel) { var el = $(sel); if (el) el.value = ''; });
  var sort = $('#zq-task-sort'); if (sort) sort.value = DEFAULT_SORT;
  paintMore();
}

async function loadTasks() {
  var f = readFilters();
  var params = taskParams(f);
  // 连着打字、连点分段时几趟请求一起在路上，回来的先后不一定：只认最后一次的
  var current = latestOnly('tasks');
  var page = await api.get('/task/page?' + params.toString() + '&offset=0&limit=' + TASK_PAGE_SIZE);
  if (!current()) return;
  state.taskQuery = params.toString();
  state.tasks = (page.items || []).map(normalizeTask);
  state.taskTotal = Number(page.total || 0);
  // 搜索只看了前几条：记下服务端说的条数（没给就只说「没有全部找完」）—— 原来页面里写死 5000，服务端改了上限就说错
  state.taskCapped = page.searchCapped ? (Number(page.searchLimit) || -1) : 0;
  state.taskFiltered = isFiltered(f);
  renderTaskRows(state.tasks);
}

/**
 * 任务页一次取一页（第十七轮）。用了两年的账号有几千条任务：原来一次全取回来（1.6MB）、画出四万多个节点，
 * 页面要卡好几秒。现在先给 100 条，「加载更多」再取下一页；页头写的是真的总数。
 */
var TASK_PAGE_SIZE = 100;
async function loadMoreTasks() {
  var query = state.taskQuery;
  var page = await api.get('/task/page?' + query + '&offset=' + state.tasks.length + '&limit=' + TASK_PAGE_SIZE);
  // 这期间换了筛选条件（loadTasks 重新来过）：这一页是旧条件下的，不能接到新列表后面
  if (query !== state.taskQuery) return;
  state.tasks = state.tasks.concat((page.items || []).map(normalizeTask));
  state.taskTotal = Number(page.total || 0);
  renderTaskRows(state.tasks);
}

/** 时间写短一点：今年的不写年份（「10-14 09:00」），别的年份只写日期 —— 截止和提醒挤进一格，表格在最窄的桌面窗口里也不用横着滚 */
function shortWhen(v, thisYear) {
  var s = fmtDate(v);
  if (s === '—') return s;
  return s.slice(0, 4) === thisYear ? s.slice(5) : s.slice(0, 10);
}
/**
 * 一行（纯函数）：标题点了就编辑；象限是小圆点 + 名字（和看板一样）；截止和提醒在一格里（提醒是下面一行小字）、逾期没做完的截止时间红字；
 * 编辑 / 删除是两个图标按钮。原来截止、提醒各一列，表格最少 880px 宽 —— 桌面应用最窄时正文只有 700px 上下，编辑 / 删除在右边滚出去看不见
 */
function taskRowHtml(t, now, thisYear) {
  var overdue = t.status !== 2 && !!t.deadline && serverTime(t.deadline) < now;
  var name = esc(t.title);
  return '<div class="zq-task-line zq-task-grid' + (t.status === 2 ? ' is-done' : '') + '">'
    + '<div class="zq-task-main"><button type="button" class="zq-task-title" data-edit-task="' + t.id + '" title="' + name + '">' + name + '</button>'
    + (t.description ? '<div class="zq-task-desc">' + esc(t.description) + '</div>' : '') + '</div>'
    + '<span class="zq-task-quad"><i class="' + qKey(t.quadrant) + '"></i>' + esc(qLabel(t.quadrant)) + '</span>'
    + '<span class="zq-task-pri">' + esc(pLabel(t.priority)) + '</span>'
    + '<span class="zq-task-st"><button type="button" class="zq-task-status' + (t.status === 1 ? ' is-doing' : '') + '" data-cycle-task="' + t.id
    + '" title="点一下换到下一个状态：待办 → 进行中 → 已完成">' + esc(sLabel(t.status)) + '</button></span>'
    + '<span class="zq-task-time"><span class="zq-task-when zq-num' + (overdue ? ' is-overdue" title="已经过了截止时间' : '') + '">' + esc(shortWhen(t.deadline, thisYear)) + '</span>'
    + (t.reminderTime ? '<span class="zq-task-remind zq-num" title="提醒时间">提醒 ' + esc(shortWhen(t.reminderTime, thisYear)) + '</span>' : '') + '</span>'
    + '<span class="zq-task-acts">'
    + '<button type="button" class="zq-icon-btn" data-edit-task="' + t.id + '" aria-label="编辑「' + name + '」" title="编辑">' + icon('pencil') + '</button>'
    + '<button type="button" class="zq-icon-btn is-danger" data-del-task="' + t.id + '" aria-label="删除「' + name + '」" title="删除">' + icon('trash-2') + '</button>'
    + '</span></div>';
}
/** 页头那一行小字：共几条 / 找到几条；关键词搜索看的条数到了上限要说出来（不然「没找到」可能是假的）。capped：只看了前几条（0 = 全看了，-1 = 没说几条） */
function countText(total, shown, filtered, capped) {
  var t = (filtered ? '找到 ' : '共 ') + total + ' 条';
  if (total > shown) t += '（先显示 ' + shown + ' 条）';
  if (capped > 0) t += ' · 只在前 ' + capped + ' 条里找了';
  else if (capped) t += ' · 没有全部找完';
  return t;
}
function renderTaskRows(list) {
  var host = $('#zq-rows'); if (!host) return;
  var now = nowMs(), thisYear = today().slice(0, 4);
  var total = Math.max(state.taskTotal || 0, list.length);
  if (list.length) host.innerHTML = list.map(function (t) { return taskRowHtml(t, now, thisYear); }).join('');
  else if (state.taskFiltered) host.innerHTML = '<div class="zq-empty">没有符合条件的任务 <button type="button" class="zq-btn-ghost" data-clear-filters>清除筛选</button></div>';
  else host.innerHTML = empty('还没有任务 —— 点右上角「新建任务」，或者在 AI 助手里说一句');
  var count = $('#zq-task-count');
  if (count) count.textContent = countText(total, list.length, state.taskFiltered, state.taskCapped);
  if (total > list.length) {
    host.insertAdjacentHTML('beforeend', '<div class="zq-task-more-row"><button type="button" class="zq-btn-ghost" data-more-tasks>加载更多（还有 ' + (total - list.length) + ' 条）</button></div>');
    var more = $('[data-more-tasks]', host);
    if (more) more.onclick = function () { more.disabled = true; safe('加载任务', loadMoreTasks); };
  }
  var clear = $('[data-clear-filters]', host);
  if (clear) clear.onclick = function () { clearFilters(); safe('查任务', loadTasks); };
  $all('[data-cycle-task]', host).forEach(function (b) { b.onclick = function () { cycleTask(Number(b.dataset.cycleTask)); }; });
  $all('[data-del-task]', host).forEach(function (b) { b.onclick = function () { deleteTask(Number(b.dataset.delTask)); }; });
  $all('[data-edit-task]', host).forEach(function (b) { b.onclick = function () { safe('打开任务', function () { return openTaskForm(Number(b.dataset.editTask), bootTasks); }); }; });
  if (state.taskView === 'matrix') renderTaskMatrix(list);
}

function renderTaskMatrix(list) {
  var host = $('#zq-task-matrix');
  if (!host) return;
  var defs = [
    { q: 1, title: '重要且紧急', sub: '立即聚焦处理' },
    { q: 2, title: '重要不紧急', sub: '高价值排期推进' },
    { q: 3, title: '紧急不重要', sub: '快速委派或批处理' },
    { q: 4, title: '不重要不紧急', sub: '精简或延后' }
  ];
  var thisYear = today().slice(0, 4);
  host.innerHTML = defs.map(function (d) {
    var items = (list || []).filter(function (t) { return Number(t.quadrant || 2) === d.q; });
    var cards = items.length ? items.map(function (t) {
      return '<article class="zq-matrix-card' + (t.status === 2 ? ' is-done' : '') + '" draggable="true" data-drag-task="' + t.id + '">'
        + '<button type="button" class="zq-matrix-title" data-edit-task="' + t.id + '">' + esc(t.title) + '</button>'
        + '<div class="zq-matrix-meta"><span class="zq-num">' + esc(shortWhen(t.deadline, thisYear)) + '</span>'
        + '<button type="button" class="zq-task-status" data-cycle-task="' + t.id + '">' + esc(sLabel(t.status)) + '</button></div></article>';
    }).join('') : '<div class="zq-matrix-empty">拖入任务到「' + d.title + '」</div>';
    return '<section class="zq-matrix-col" data-drop-quad="' + d.q + '" data-q="' + d.q + '">'
      + '<header class="zq-matrix-head"><div><strong class="zq-matrix-name">' + d.title + '</strong><span>' + d.sub + '</span></div>'
      + '<span class="zq-badge zq-num">' + items.length + '</span></header>'
      + '<div class="zq-matrix-list">' + cards + '</div></section>';
  }).join('');
  $all('[data-drag-task]', host).forEach(function (card) {
    card.addEventListener('dragstart', function (e) {
      if (e.dataTransfer) e.dataTransfer.setData('text/plain', card.getAttribute('data-drag-task'));
      card.classList.add('is-dragging');
    });
    card.addEventListener('dragend', function () { card.classList.remove('is-dragging'); });
  });
  $all('[data-drop-quad]', host).forEach(function (col) {
    col.addEventListener('dragover', function (e) { e.preventDefault(); col.classList.add('is-drop-over'); });
    col.addEventListener('dragleave', function () { col.classList.remove('is-drop-over'); });
    col.addEventListener('drop', function (e) {
      e.preventDefault();
      col.classList.remove('is-drop-over');
      var id = Number(e.dataTransfer ? e.dataTransfer.getData('text/plain') : 0);
      var targetQ = Number(col.getAttribute('data-drop-quad'));
      var task = (state.tasks || []).find(function (x) { return x.id === id; });
      if (!task || Number(task.quadrant) === targetQ) return;
      safe('调整象限', async function () {
        await api.put('/task/' + id, {
          title: task.title,
          description: task.description || '',
          quadrant: targetQ,
          priority: task.priority,
          status: task.status,
          startTime: task.startTime || null,
          durationMinutes: task.durationMinutes || null,
          deadline: task.deadline || null,
          reminderTime: task.reminderTime || null,
          taskType: task.taskType || null,
          difficulty: task.difficulty || null,
          version: task.version
        });
        toast('已移至「' + qLabel(targetQ) + '」');
        await bootTasks();
      });
    });
  });
  $all('[data-cycle-task]', host).forEach(function (b) { b.onclick = function () { cycleTask(Number(b.dataset.cycleTask)); }; });
  $all('[data-edit-task]', host).forEach(function (b) { b.onclick = function () { safe('打开任务', function () { return openTaskForm(Number(b.dataset.editTask), bootTasks); }); }; });
}

function openIcsImportModal() {
  openModal({
    title: '导入外部日历（.ics 草稿预览）',
    width: '560px',
    bodyHtml: '<div class="zq-share-box"><p class="zq-share-note">粘贴或导入 Apple / Google / Outlook / 飞书导出的 .ics 内容，先解析成草稿预览，确认后逐条写入任务。</p>'
      + '<textarea id="zq-ics-input" class="zq-input zq-ics-ta" rows="6" placeholder="BEGIN:VCALENDAR..."></textarea>'
      + '<div class="zq-share-acts"><button type="button" class="zq-btn" id="zq-ics-parse">解析日历日程</button></div>'
      + '<div id="zq-ics-out" class="zq-remote-list" hidden></div></div>',
    onMount: function (body) {
      var ta = body.querySelector('#zq-ics-input'), out = body.querySelector('#zq-ics-out');
      body.querySelector('#zq-ics-parse').onclick = function () {
        var text = (ta.value || '').trim();
        if (!text) return toast('请先粘贴 .ics 内容', 'error');
        safe('解析日历', async function () {
          var res = await api.post('/calendar/import-preview', { ics: text });
          var items = (res && res.drafts) || [];
          out.hidden = false;
          if (!items.length) { out.innerHTML = empty('未解析出日程条目'); return; }
          out.innerHTML = items.map(function (it, idx) {
            return '<div class="zq-remote-draft"><div><strong>' + esc(it.title) + '</strong><span>' + esc(it.startTime || '') + '</span></div>'
              + '<button type="button" class="zq-btn zq-btn-xs" data-ics-add="' + idx + '">采纳为任务</button></div>';
          }).join('');
          $all('[data-ics-add]', out).forEach(function (btn) {
            btn.onclick = function () {
              var item = items[Number(btn.getAttribute('data-ics-add'))];
              safe('创建任务', async function () {
                await api.post('/task', { title: item.title, description: item.description || '', quadrant: item.quadrant || 2, priority: 1 });
                btn.disabled = true;
                btn.textContent = '已加入';
                await bootTasks();
              });
            };
          });
        });
      };
    }
  });
}

async function deleteTask(id) {
  if (!await askConfirm({ title: '删除任务', message: '确定删除这个任务？删除后不可恢复。', okText: '删除', danger: true })) return;
  await safe('删除任务', async function () { await api.del('/task/' + id); await bootTasks(); });
}
async function cycleTask(id) {
  var t = state.tasks.find(function (x) { return x.id === id; }); if (!t) return;
  await safe('切换状态', async function () { await api.put('/task/' + id + '/status?status=' + ((t.status + 1) % 3)); await bootTasks(); });
}
