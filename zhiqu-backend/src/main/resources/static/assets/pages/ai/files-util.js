// AI 助手纯函数子模块：产物文件类型识别与大小格式化（从 ai-assistant.js 拆出）。
export const GEN_IMAGE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml'
};

export const GEN_TEXT_PREVIEW_BYTES = 200 * 1024;

export function genExtension(path) {
  var name = String(path || '').split('/').pop();
  var dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function genPreviewKind(path) {
  var ext = genExtension(path);
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  return GEN_IMAGE_TYPES[ext] ? 'image' : 'text';
}

export function humanSize(bytes) {
  var n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}
