// 工作区路径规则 —— 与服务器端 WorkspaceGuard（Java）是同一套，共用 conformance/workspace-rules.json。
//
// 一处两边不同：**加进来的目录（extraRoots，/add-dir）只有命令行这一边有**。
// 服务器端那个工作区（网页 / 桌面应用的代码模式）没有「再加一个目录」这个动作，所以它的守卫仍是一个根。
//
// 每条拒绝都有自己的理由，因为用户要做的事不一样：
//   OUTSIDE_ROOT          路径跳出了工作区（../、绝对路径、中间某一段是指向外面的软链）
//   SYMLINK               最后一段本身是软链（指向里面的也不跟随）
//   NOT_REGULAR_FILE      不存在、或者是目录
//   EXTENSION_NOT_ALLOWED 不在扩展名白名单里 —— 不是为了安全（包含性才是），是别把 .env / .pem / id_rsa 读进模型上下文
//   TOO_LARGE             超过单文件上限（按字节算，不是按字符）
//   PARENT_NOT_FOUND      写入时上级路径被一个文件占着，目录建不出来
import fs from 'node:fs';
import path from 'node:path';

export const Reason = Object.freeze({
  OK: 'OK', EMPTY: 'EMPTY', OUTSIDE_ROOT: 'OUTSIDE_ROOT', SYMLINK: 'SYMLINK', NOT_REGULAR_FILE: 'NOT_REGULAR_FILE',
  EXTENSION_NOT_ALLOWED: 'EXTENSION_NOT_ALLOWED', TOO_LARGE: 'TOO_LARGE', PARENT_NOT_FOUND: 'PARENT_NOT_FOUND',
  // 加进来的目录（/add-dir）只给了读：往里写要用户明说 --write
  READ_ONLY_ROOT: 'READ_ONLY_ROOT',
});

export const DEFAULT_EXTENSIONS = ['java', 'kt', 'py', 'js', 'ts', 'jsx', 'tsx', 'go', 'rs', 'rb', 'php', 'c', 'h', 'cpp',
  'hpp', 'cc', 'cs', 'swift', 'm', 'scala', 'sql', 'sh', 'bat', 'ps1', 'html', 'css', 'scss', 'less', 'vue', 'svelte',
  'json', 'yml', 'yaml', 'toml', 'xml', 'properties', 'md', 'txt', 'csv', 'gradle', 'makefile', 'dockerfile',
  // 以下几种原来只有命令行有，第八十一轮起服务器端（WorkspaceProperties.allowedExtensions）也有 —— 两边一份，WorkspaceExtensionsTest 钉着
  'mjs', 'cjs', 'gitignore', 'lock', 'env.example', 'svg', 'ini', 'cfg', 'kts', 'dart', 'lua', 'r', 'ipynb',
  // 第八十六轮：Python 项目的 README / changelog 是 .rst，类型桩 .pyi、Cython、MANIFEST.in / requirements.in 都常见 ——
  // 原来读不了，仓库评测里模型写脚本绕过去读写 .rst（这道关什么都没拦住，白花约 10 轮）；服务器端同一份
  'rst', 'pyi', 'pyx', 'pxd', 'in', 'tex', 'adoc', 'proto', 'graphql', 'tsv', 'cmake'];
export const DEFAULT_MAX_FILE_BYTES = 256 * 1024;

function lexists(p) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}
function isSymlink(p) {
  try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; }
}
function statOrNull(p) {
  try { return fs.statSync(p); } catch { return null; }
}
function realOrNormal(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}
/** 逐段比较的「在里面」：/root2 不在 /root 里面（字符串前缀会说在）。 */
export function within(root, p) {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}
function isAbsoluteAnywhere(p) {
  // Windows 的 C:\x、\\server\x 在 posix 上 path.isAbsolute 认不出来 —— 两边都按绝对路径拒
  return path.isAbsolute(p) || path.win32.isAbsolute(p) || /^[A-Za-z]:/.test(p);
}

export class WorkspaceGuard {
  constructor(root, { extensions = DEFAULT_EXTENSIONS, maxFileBytes = DEFAULT_MAX_FILE_BYTES, extraRoots = [] } = {}) {
    // root 存 realpath：包含性检查要在「软链都解开之后」的世界里做。
    // macOS 上 /tmp 其实是 /private/tmp —— 只解候选路径不解 root 的话，正常文件全会被判成「超出工作区」。
    this.root = realOrNormal(path.resolve(root));
    this.extensions = new Set(extensions.map((e) => String(e).trim().toLowerCase()).filter(Boolean));
    this.maxFileBytes = maxFileBytes;
    // 加进来的目录（/add-dir）：{ dir, writable }。writable 只有用户明说 --write 才是真的。
    this.extraRoots = (extraRoots || [])
      .map((r) => ({ dir: realOrNormal(path.resolve(typeof r === 'string' ? r : r.dir)), writable: Boolean(typeof r === 'object' && r && r.writable) }))
      .filter((r) => r.dir && r.dir !== this.root);
  }

  /** 这个绝对路径落在哪个加进来的目录里（没有就是不在）。 */
  extraRootFor(abs) {
    return this.extraRoots.find((r) => within(r.dir, abs) || within(r.dir, realOrNormal(abs))) || null;
  }

  candidate(rel) {
    if (rel == null || String(rel).trim() === '') return { reason: Reason.EMPTY };
    const given = String(rel).trim();
    // 绝对路径：工作区根之外的那些，只认 /add-dir 加进来的（跟 Claude Code 一样用绝对路径指）。
    // path.resolve 遇到绝对路径会直接丢掉 root，前缀检查随后当然通过 —— 所以这里必须自己判。
    if (isAbsoluteAnywhere(given)) {
      const abs = path.resolve(given);
      const hit = this.extraRootFor(abs);
      if (hit) return { path: abs, extra: hit };
      return { reason: Reason.OUTSIDE_ROOT };
    }
    return { path: path.resolve(this.root, given) };
  }

  /** normalize 是纯字符串运算，看不出中间某一段是软链；这里从最近一个真实存在的祖先解开再比。 */
  containedAfterSymlinks(candidate) {
    const start = candidate && candidate.path ? candidate.path : candidate;
    const extra = candidate && candidate.extra ? candidate.extra : null;
    let existing = start;
    const tail = [];
    while (!lexists(existing)) {
      const parent = path.dirname(existing);
      if (parent === existing) return false;
      tail.unshift(path.basename(existing));
      existing = parent;
    }
    const real = realOrNormal(existing);
    const p = tail.length ? path.resolve(real, ...tail) : real;
    if (within(this.root, p)) return true;
    // 加进来的目录：按它自己的根再判一次（软链跳出去照样不行）
    return Boolean(extra && within(extra.dir, p));
  }

  extensionAllowed(file) {
    const name = path.basename(file).toLowerCase();
    const dot = name.lastIndexOf('.');
    const key = dot >= 0 && dot < name.length - 1 ? name.slice(dot + 1) : name;
    return this.extensions.has(key);
  }

  // Explicit raster reference input only. Keep text tools' extension list intact.
  resolveReference(rel) {
    if (!/\.(png|jpe?g)$/i.test(rel) || isAbsoluteAnywhere(rel)) return { reason: Reason.EXTENSION_NOT_ALLOWED };
    const c = this.candidate(rel);
    if (!c.path) return c;
    if (isSymlink(c.path)) return { reason: Reason.SYMLINK };
    if (!this.containedAfterSymlinks(c)) return { reason: Reason.OUTSIDE_ROOT };
    const st = statOrNull(c.path);
    if (!st?.isFile()) return { reason: Reason.NOT_REGULAR_FILE };
    if (st.size > Math.min(1000000,this.maxFileBytes)) return { reason: Reason.TOO_LARGE };
    return { path: c.path, reason: Reason.OK };
  }

  resolveReadable(rel) {
    const c = this.candidate(rel);
    if (!c.path) return c;
    // 软链排在包含性之前：最后一段本身是软链时，理由该说「这是软链」而不是含混的「超出工作区」
    if (isSymlink(c.path)) return { reason: Reason.SYMLINK };
    if (!this.containedAfterSymlinks(c)) return { reason: Reason.OUTSIDE_ROOT };
    const st = statOrNull(c.path);
    if (!st || !st.isFile()) return { reason: Reason.NOT_REGULAR_FILE };
    if (!this.extensionAllowed(c.path)) return { reason: Reason.EXTENSION_NOT_ALLOWED };
    // 太大的也带上路径和大小：判定不变（还是 TOO_LARGE），但命令行可以流式读其中一段（local.js 的 readLarge）
    if (st.size > this.maxFileBytes) return { reason: Reason.TOO_LARGE, path: c.path, size: st.size };
    return { path: c.path, reason: Reason.OK, base: c.extra ? c.extra.dir : this.root };
  }

  resolveWritable(rel, { allowExtension = false } = {}) {
    const c = this.candidate(rel);
    if (!c.path) return c;
    if (isSymlink(c.path)) return { reason: Reason.SYMLINK };
    // 加进来但没给写权限的目录：读可以，写不行
    if (c.extra && !c.extra.writable) return { reason: Reason.READ_ONLY_ROOT };
    if (!this.containedAfterSymlinks(c)) return { reason: Reason.OUTSIDE_ROOT };
    if (c.path === this.root) return { reason: Reason.NOT_REGULAR_FILE };
    const st = statOrNull(c.path);
    if (st && !st.isFile()) return { reason: Reason.NOT_REGULAR_FILE };
    if (!allowExtension && !this.extensionAllowed(c.path)) return { reason: Reason.EXTENSION_NOT_ALLOWED };
    // 上级目录不存在可以建；最近一个存在的祖先必须是目录（被文件占着就建不出来）
    let existing = path.dirname(c.path);
    while (!lexists(existing)) {
      const parent = path.dirname(existing);
      if (parent === existing) return { reason: Reason.PARENT_NOT_FOUND };
      existing = parent;
    }
    const pst = statOrNull(existing);
    if (!pst || !pst.isDirectory()) return { reason: Reason.PARENT_NOT_FOUND };
    return { path: c.path, reason: Reason.OK, base: c.extra ? c.extra.dir : this.root };
  }

  resolveDirectory(rel) {
    const given = rel == null ? '' : String(rel).trim();
    const c = (given === '' || given === '.') ? { path: this.root } : this.candidate(given);
    if (!c.path) return c;
    if (!this.containedAfterSymlinks(c)) return { reason: Reason.OUTSIDE_ROOT };
    if (isSymlink(c.path)) return { reason: Reason.SYMLINK };
    const st = statOrNull(c.path);
    if (!st || !st.isDirectory()) return { reason: Reason.NOT_REGULAR_FILE };
    return { path: c.path, reason: Reason.OK, base: c.extra ? c.extra.dir : this.root };
  }

  /** 写这个文件要新建的目录（相对工作区根，从外到里，用 / 分隔）。 */
  missingParents(rel) {
    const w = this.resolveWritable(rel);
    if (w.reason !== Reason.OK) return [];
    const out = [];
    const base = w.base || this.root;
    for (let dir = path.dirname(w.path); dir !== base && !lexists(dir); dir = path.dirname(dir)) {
      out.unshift(path.relative(base, dir).split(path.sep).join('/'));
    }
    return out;
  }

  /** 相对工作区根、用 / 分隔 —— 给模型和用户看的路径。 */
  display(abs) {
    // 加进来的目录：在工作区根外面，相对路径（../../lib/x）读不懂，给绝对路径
    if (this.extraRootFor(abs)) return abs;
    return path.relative(this.root, abs).split(path.sep).join('/') || '.';
  }
}

/** 拒绝理由翻译成人话。 */
export function describe(reason, p, maxFileBytes = DEFAULT_MAX_FILE_BYTES) {
  switch (reason) {
    case Reason.EMPTY: return '没有给出路径';
    case Reason.OUTSIDE_ROOT: return `路径超出了工作区范围（只接受相对路径，且不能用 ../ 或软链跳出去）：${p}`;
    case Reason.SYMLINK: return `这是一个符号链接，工作区不跟随链接：${p}`;
    case Reason.NOT_REGULAR_FILE: return `不是一个普通文件（可能不存在，或者是目录）：${p}`;
    case Reason.EXTENSION_NOT_ALLOWED: return `这个类型的文件不在允许清单里（避免把密钥、证书这类内容读进上下文）：${p}。`
      + '确实要读写它，请用户在 .zhiqu/settings.json 的 extensions 里列上这个扩展名（这一项会整个替换默认清单）；不要写脚本绕过去读';
    case Reason.TOO_LARGE: return `文件超过了 ${maxFileBytes} 字节的上限：${p}`;
    case Reason.PARENT_NOT_FOUND: return `上级路径被一个文件占着，没法在它下面建文件：${p}`;
    case Reason.READ_ONLY_ROOT: return `这个目录是加进来的（只读），不能在里面写文件：${p}。要在那儿改东西，加的时候说 --write，或者到那个目录再开一段会话`;
    default: return '';
  }
}
