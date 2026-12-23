#!/usr/bin/env node
// 桌面双端共享本地守护进程底座（架构 #9）：
// 把 macOS (Swift) 与 Windows (C#) 平行重复实现的非平台本机协调逻辑——文件夹授权名单、会话列表索引、
// 更新包版本对比与 SHA-256 校验——统一收口至随包内置的 Node 模块，外壳仅保留原生薄层（WebView / 系统文件框 / 通知 / 迷你窗）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

export function normalizeFolderPath(p) {
  if (typeof p !== 'string') return '';
  const cleaned = p.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!cleaned) return '';
  return /^[A-Za-z]:\//.test(cleaned) || cleaned.startsWith('//') ? cleaned.toLowerCase() : cleaned;
}

export function compareSemver(a, b) {
  const pa = String(a || '0.0.0').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0.0.0').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

export function verifyFileSha256(filePath, expectedHex) {
  if (!expectedHex || !/^[0-9a-fA-F]{64}$/.test(expectedHex.trim())) return false;
  const hash = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  return hash.toLowerCase() === expectedHex.trim().toLowerCase();
}

export class LocalDesktopDaemon {
  constructor({ stateFile, homeDir }) {
    this.stateFile = stateFile;
    this.homeDir = normalizeFolderPath(homeDir || '');
    this.folders = this._loadFolders();
  }

  _loadFolders() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      return Array.isArray(raw.folders) ? raw.folders.filter((x) => typeof x === 'string' && x.trim()) : [];
    } catch {
      return [];
    }
  }

  _saveFolders() {
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true, mode: 0o700 });
    const tmp = `${this.stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ folders: this.folders }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.stateFile);
  }

  authorizeFolder(folderPath) {
    const norm = normalizeFolderPath(folderPath);
    if (!norm) throw new Error('文件夹路径不能为空');
    if (this.homeDir && (norm === this.homeDir || this.homeDir.startsWith(`${norm}/`))) {
      throw new Error('不允许直接授权用户家目录或其父目录');
    }
    if (!this.folders.some((f) => normalizeFolderPath(f) === norm)) {
      this.folders.unshift(folderPath.trim());
      this._saveFolders();
    }
    return { authorized: true, folders: [...this.folders] };
  }

  isAuthorized(folderPath) {
    const norm = normalizeFolderPath(folderPath);
    return Boolean(norm && this.folders.some((f) => normalizeFolderPath(f) === norm));
  }

  handle(req) {
    if (!req || typeof req.action !== 'string') return { ok: false, error: 'missing action' };
    try {
      switch (req.action) {
        case 'ping':
          return { ok: true, daemon: 'zhiqu-local-daemon', version: '1.0' };
        case 'folders.list':
          return { ok: true, folders: [...this.folders] };
        case 'folders.authorize':
          return { ok: true, ...this.authorizeFolder(req.path) };
        case 'folders.check':
          return { ok: true, authorized: this.isAuthorized(req.path) };
        case 'update.compare':
          return {
            ok: true,
            updateAvailable: compareSemver(req.remoteVersion, req.currentVersion) > 0,
            comparison: compareSemver(req.remoteVersion, req.currentVersion),
          };
        case 'update.verify':
          return { ok: true, valid: verifyFileSha256(req.filePath, req.expectedSha256) };
        default:
          return { ok: false, error: `unknown action: ${req.action}` };
      }
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
  }
}

export async function runDaemonStdio(daemon, { input = process.stdin, output = process.stdout } = {}) {
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let req;
    try { req = JSON.parse(line); } catch {
      output.write(`${JSON.stringify({ ok: false, error: 'invalid json' })}\n`);
      continue;
    }
    output.write(`${JSON.stringify({ id: req.id ?? null, ...daemon.handle(req) })}\n`);
  }
}
