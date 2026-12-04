import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

function entry(file, kind, optional = false) {
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) {
    if (optional && error.code === 'ENOENT') return null;
    throw error;
  }
  if (stat.isSymbolicLink() || (kind === 'dir' ? !stat.isDirectory() : !stat.isFile())) {
    throw new Error('聊天记录路径包含链接或类型异常，已停止删除以保护文件安全');
  }
  return stat;
}

// 删除不能沿用运行锁的 fail-open 路径。无法确认锁主已退出时，一律保留记录。
function exclusive(file, turn = false) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd;
    try { fd = fs.openSync(file, 'wx', 0o600); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (turn) {
        entry(file, 'file');
        let owner;
        try { owner = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* 未写完或锁格式未知，保守拒绝 */ }
        const pid = owner && owner.pid;
        let exited = false;
        if (Number.isSafeInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); } catch (check) { exited = check.code === 'ESRCH'; }
        }
        if (exited) { fs.unlinkSync(file); continue; }
        throw new Error('这段对话正在运行或被其他进程使用，请结束后再删除');
      }
      throw new Error('会话索引正在修改，请稍后再删除');
    }
    const stat = fs.fstatSync(fd);
    try { fs.writeSync(fd, JSON.stringify({ pid: process.pid, who: 'delete-session', at: new Date().toISOString() })); }
    catch (error) { fs.closeSync(fd); fs.unlinkSync(file); throw error; }
    return () => {
      fs.closeSync(fd);
      try {
        const current = fs.lstatSync(file);
        if (current.ino === stat.ino && current.dev === stat.dev) fs.unlinkSync(file);
      } catch { /* 不移除别的进程重建的锁 */ }
    };
  }
  throw new Error('会话锁正在使用，请稍后再删除');
}

export function deleteLocalSession(root, id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error('会话 id 编号不对');
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('项目文件夹不对');
  const real = fs.realpathSync(root);
  const metadata = path.join(real, '.zhiqu'), sessions = path.join(metadata, 'sessions');
  entry(metadata, 'dir'); entry(sessions, 'dir');
  const record = path.join(sessions, id + '.jsonl'), assets = path.join(sessions, id);
  const indexFile = path.join(metadata, 'setup.json');
  entry(record, 'file', true); entry(assets, 'dir', true); entry(indexFile, 'file', true);
  const releaseTurn = exclusive(path.join(sessions, id + '.turn.lock'), true);
  let releaseIndex;
  const moved = [];
  const nonce = crypto.randomBytes(12).toString('hex');
  const indexTemp = path.join(metadata, '.session-delete-' + nonce + '.tmp');
  let committed = false;
  try {
    releaseIndex = exclusive(indexFile + '.lock');
    entry(metadata, 'dir'); entry(sessions, 'dir');
    const recordStat = entry(record, 'file', true), assetStat = entry(assets, 'dir', true);
    const indexStat = entry(indexFile, 'file', true);
    let index = null;
    if (indexStat) {
      try { index = JSON.parse(fs.readFileSync(indexFile, 'utf8')); } catch { throw new Error('会话索引无法读取，已保留原记录'); }
      if (!index || !Array.isArray(index.sessions)) throw new Error('会话索引格式不对，已保留原记录');
    }
    const indexed = index && index.sessions.some(row => row && row.id === id);
    if (!recordStat && !assetStat && !indexed) throw new Error('这条本机聊天记录已经不在了');
    if (index) {
      index.sessions = index.sessions.filter(row => !row || row.id !== id);
      if (index.lastSessionId === id) index.lastSessionId = [...index.sessions].filter(Boolean)
        .sort((a,b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0]?.id || null;
      fs.writeFileSync(indexTemp, JSON.stringify(index, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
    // 提交前只做同目录原子改名；索引写入失败时，聊天和截图都能原样移回。
    for (const [file, exists, suffix] of [[record, recordStat, 'record'], [assets, assetStat, 'assets']]) {
      if (!exists) continue;
      const staged = path.join(sessions, '.delete-' + id + '-' + nonce + '-' + suffix + '.pending');
      fs.renameSync(file, staged); moved.push([file, staged]);
    }
    if (index) fs.renameSync(indexTemp, indexFile);
    committed = true;
    let cleanupPending = false;
    for (const [,staged] of moved) {
      try { fs.rmSync(staged, { recursive: true, force: true }); } catch { cleanupPending = true; }
    }
    return { deleted: id, ...(cleanupPending ? { warning: '聊天记录已删除，部分附属文件清理未完成' } : {}) };
  } catch (error) {
    if (!committed) for (const [file, staged] of moved.reverse()) fs.renameSync(staged, file);
    throw error;
  } finally {
    try { fs.unlinkSync(indexTemp); } catch { /* 没有未提交的索引 */ }
    if (releaseIndex) releaseIndex();
    releaseTurn();
  }
}

async function main() {
  try {
    let input = '';
    for await (const chunk of process.stdin) {
      input += chunk;
      if (Buffer.byteLength(input) > 16_384) throw new Error('删除请求过大');
    }
    const request = JSON.parse(input);
    if (!request || request.action !== 'deleteSession') throw new Error('认不出的聊天记录操作');
    const result = deleteLocalSession(request.root, request.id);
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({ error: error.message }) + '\n');
    process.exitCode = 1;
  }
}

const realPath = file => { try { return fs.realpathSync(path.resolve(file)); } catch { return path.resolve(file); } };
if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) main();
