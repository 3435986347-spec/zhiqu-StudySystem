import fs from 'node:fs';
import path from 'node:path';

// 验收材料只在本地工具返回时产生。既不从对话中扫描图片，也不接受模型传来的截图路径。
const transient = new WeakMap();
const normalize = p => String(p || '').replace(/^\.\//, '').replace(/[?#].*$/, '').replace(/（已删除）$/, '');
function htmlFiles(text) {
  return [...String(text).matchAll(/[\p{L}\p{N}_./-]+\.html?\b/giu)].flatMap(m => {
    // 中文指令和拉丁文件名之间常省略空格。保留原文，以兼容中英混合文件名。
    const file = normalize(m[0]);
    const short = file.replace(/^[\p{Script=Han}]*?(?:完成|验证|检查|打开|修改|创建|生成|写入|保存到)(?=[a-z0-9_.])/iu, '');
    return short === file ? [file] : [file, normalize(short)];
  });
}
const named = goal => htmlFiles(goal.text).concat(htmlFiles(goal.criteria));
function matches(page, target) {
  if (!/^https?:/.test(page)) return page === target;
  try { return decodeURIComponent(new URL(page).pathname).slice(1) === target.replace(/^\//, ''); }
  catch { return false; }
}

export function pagePath(ctx, raw) {
  const file = normalize(raw);
  if (/^https?:/.test(file)) return file;
  const rel = path.posix.normalize(file || '.');
  if (/\.html?$/i.test(rel)) return rel;
  const index = path.posix.join(rel, 'index.html');
  return ctx.local?.guard?.resolveReadable?.(index)?.path ? index : rel;
}

export function rankedPages(goal, pages = goal.observed?.previews || []) {
  const targets = named(goal);
  const score = p => (targets.some(t => matches(p.path || '', t)) ? 16 : 0)
    + (p.tool === 'check_page' ? 4 : 0) + (p.interactive ? 2 : 0) + (p.frames > 1 ? 1 : 0);
  return [...pages].reverse().sort((a, b) => score(b) - score(a));
}

export function observePage(ctx, tool, args, result, shot) {
  if (!result.error && !result.errorCount && (result.observed?.frames || shot?.base64)) {
    ctx.creation?.artifacts?.preview(pagePath(ctx, args.path), tool);
  }
  const goal = ctx.goal;
  if (goal?.status !== 'active') return;
  const seen = goal.observed ||= { commands: [], previews: [] };
  const text = String(result.content || '');
  const page = {
    tool, path: pagePath(ctx, args.path).slice(0, 300), interactive: Boolean(args.actions?.length),
    grid: result.observed?.grid ?? /亮度格/.test(text), frames: result.observed?.frames || 1,
    errors: result.errorCount ?? null,
    result: text.length > 1200 ? text.slice(0, 800) + '…' + text.slice(-400) : text,
  };
  if (shot) {
    const part = { type: 'image_url', image_url: { url: `data:${shot.mediaType};base64,${shot.base64}` } };
    const ref = ctx.session && ctx.store?.externalize?.(ctx.session.id, { content: [part] }).content[0];
    if (ref?.type === 'image_ref') page.ref = ref;
    else transient.set(page, part);
  }
  watchFiles(ctx, [page.path]);
  seen.previews.push(page);
  if (seen.previews.length > 12) {
    // 同页新结果可能只有报错、没有截图，不能让较早的高清截图挤掉最新失败。
    const older = seen.previews.slice(0, -1);
    const repeated = older.filter(p => p.path === page.path);
    const worst = rankedPages(goal, repeated.length ? repeated : older).at(-1);
    seen.previews.splice(seen.previews.indexOf(worst), 1);
  }
}

export function goalShot(ctx) {
  for (const page of relevantPages(ctx.goal, rankedPages(ctx.goal))) {
    const part = page.ref?.type === 'image_ref' && ctx.session
      ? ctx.store?.hydrate?.(ctx.session.id, { content: [page.ref] }).content[0] : transient.get(page);
    if (part?.type === 'image_url') return { part, source: `${page.tool} ${page.path}` };
  }
  return null;
}

export function relevantPages(goal, pages) {
  const targets = named(goal);
  if (!targets.length) return pages;
  return pages.filter(p => targets.some(t => matches(p.path || '', t)));
}

export function changedArtifact(ctx, raw) {
  ctx.changedFiles.add(raw);
  ctx.creation?.artifacts?.write(normalize(raw));
  if (ctx.creation) { ctx.creation.files.add(normalize(raw)); ctx.creation.checks.length = 0; }
  const goal = ctx.goal;
  if (goal?.status !== 'active') return;
  const file = normalize(raw);
  goal.files = [...new Set([...(goal.files || []), raw])].slice(-100);
  if (!goal.observed || /\.(?:md|txt|log)$/i.test(file)) return;
  if (goal.watched) goal.watched = goal.watched.filter(([path]) => path !== file);
  goal.observed.commands = [];
  // 独立页面可以分别验证。脚本、样式和共享资源改过时保守失效。
  goal.observed.previews = /\.html?$/i.test(file)
    ? goal.observed.previews.filter(p => p.path && !matches(p.path, file) && !/^https?:/.test(p.path))
    : [];
}

// 编辑器、其他会话、/undo 等也会改产物。只检查守卫允许的文件元数据，旧存档没有这一项仍可读。
function version(ctx, file) {
  const resolved = ctx.local?.guard?.resolveReadable?.(file);
  if (!resolved?.path) return null;
  try {
    const st = fs.statSync(resolved.path);
    return `${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch { return null; }
}

export function watchFiles(ctx, paths) {
  const goal = ctx.goal;
  const watched = new Map(goal.watched);
  for (const file of [...(goal.files || []), ...paths].slice(-100)) {
    if (watched.has(file) || /^https?:/.test(file)) continue;
    const stamp = version(ctx, file);
    if (stamp) watched.set(file, stamp);
  }
  goal.watched = [...watched].slice(-100);
}

export function refreshProof(ctx) {
  for (const [file, stamp] of ctx.goal?.watched || []) {
    if (version(ctx, file) !== stamp) changedArtifact(ctx, file);
  }
}
