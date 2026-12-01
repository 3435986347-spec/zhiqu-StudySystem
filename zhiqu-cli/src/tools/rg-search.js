import { spawnSync } from 'node:child_process';

const MAX_BATCH_FILES = 200;
const MAX_BATCH_CHARS = 48 * 1024;
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

function batches(files) {
  const out = [];
  let batch = [];
  let chars = 0;
  for (const file of files) {
    if (batch.length && (batch.length >= MAX_BATCH_FILES || chars + file.length > MAX_BATCH_CHARS)) {
      out.push(batch);
      batch = [];
      chars = 0;
    }
    batch.push(file);
    chars += file.length + 1;
  }
  if (batch.length) out.push(batch);
  return out;
}

function launch(rg, args, timeoutMs) {
  const command = typeof rg === 'string' ? rg : rg.command;
  const prefix = typeof rg === 'string' ? [] : rg.args || [];
  try {
    return spawnSync(command, [...prefix, ...args], {
      encoding: 'utf8', timeout: Math.max(1, Math.ceil(timeoutMs)), maxBuffer: MAX_OUTPUT_BYTES,
      env: process.env, shell: false, windowsHide: true,
    });
  } catch (error) {
    return { error, status: null, stdout: '', stderr: '' };
  }
}

function failed(r) {
  return Boolean(r.error) || (r.status !== 0 && r.status !== 1);
}

function parseJson(stdout) {
  const hits = [];
  for (const line of stdout.split('\n')) {
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { return null; }
    if (msg.type !== 'match') continue;
    const data = msg.data || {};
    if (!data.path || data.path.text == null || !data.lines || data.lines.text == null || data.line_number == null) return null;
    const text = data.lines.text;
    if (text.includes('\0')) return null;
    hits.push({ file: data.path.text, lineNo: data.line_number, line: text.endsWith('\n') ? text.slice(0, -1) : text });
  }
  return hits;
}

function parseCounts(stdout) {
  const hits = [];
  let pos = 0;
  while (pos < stdout.length) {
    const nul = stdout.indexOf('\0', pos);
    if (nul < 0) return null;
    let end = stdout.indexOf('\n', nul + 1);
    if (end < 0) end = stdout.length;
    const count = Number(stdout.slice(nul + 1, end));
    if (!Number.isSafeInteger(count) || count < 1) return null;
    hits.push({ file: stdout.slice(pos, nul), count });
    pos = end + 1;
  }
  return hits;
}

export function searchWithRipgrep({ rg, files, query, ignoreCase = false, filesOnly = false, timeoutMs = 5000 }) {
  if (!rg || !files.length) return { hits: [] };
  const started = Date.now();
  const hits = [];
  for (const batch of batches(files)) {
    const common = [filesOnly ? '--count' : '--json', '--fixed-strings', '--with-filename', '--no-ignore', '--hidden', '--text', '--threads', '1'];
    if (!filesOnly) common.push('--line-number', '--max-count', '81');
    if (filesOnly) common.push('--null');
    if (ignoreCase) common.push('--ignore-case');
    const r = launch(rg, [...common, '--', query, ...batch], timeoutMs - (Date.now() - started));
    if (failed(r)) return null;
    const parsed = filesOnly ? parseCounts(r.stdout) : parseJson(r.stdout);
    if (!parsed) return null;
    hits.push(...parsed);
    if (hits.length > 80 || Date.now() - started >= timeoutMs) break;
  }
  return { hits: hits.slice(0, 81) };
}
