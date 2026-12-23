// AI 助手纯函数子模块：临时对话标题与跨平台项目目录归一排序（从 ai-assistant.js 拆出）。
export function isProvisionalTitle(title) {
  var t = String(title || '').trim();
  return t === '新对话' || t === '默认 Notebook' || t === '未命名聊天' || t === '未命名对话';
}

export function folderKey(path) {
  var text = String(path || '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[a-zA-Z]:\//.test(text) || text.slice(0, 2) === '//') text = text.toLowerCase();
  return text;
}

export function sameFolder(a, b) {
  var left = folderKey(a), right = folderKey(b);
  return !!left && left === right;
}

export function listedFolder(list, path) {
  var key = folderKey(path);
  if (!key) return '';
  for (var i = 0; i < (list || []).length; i++) if (folderKey(list[i]) === key) return list[i];
  return '';
}

export function folderSidebarOrder(status, recents) {
  var root = status && (status.root || status.selectedRoot) || '';
  var list = [].concat((status && status.folders) || [], recents || []);
  if (root) list.push(root);
  return list.filter(function (x, i, all) {
    if (!x) return false;
    for (var j = 0; j < i; j++) if (sameFolder(all[j], x)) return false;
    return true;
  }).slice(0, 20);
}
