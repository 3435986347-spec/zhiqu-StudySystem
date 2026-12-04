// 先在本机 npm ci，再复制已经校验过完整性的纯JS依赖；服务器安装时不需要npm或外网。
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { bundleFiles, verifyBundle } from './verify-bundle.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const output = resolve(process.argv[2] || join(here, '../../../build/pinglet-bundle'));
if (!output.endsWith('/pinglet-bundle') && !output.endsWith('\\pinglet-bundle')) throw new Error('Output directory must be named pinglet-bundle');
const installed = JSON.parse(await readFile(join(here, 'node_modules/@black-knight.dev/pinglet/package.json'), 'utf8'));
if (installed.version !== '0.2.2') throw new Error('Run npm ci in deploy/ubuntu/pinglet first (requires Pinglet 0.2.2)');
try {
  const present = await readdir(output);
  if (present.length && !present.includes('bundle.manifest.json')) throw new Error('Refusing to replace an unrecognized nonempty directory');
} catch (error) { if (error.code !== 'ENOENT') throw error; }
await mkdir(dirname(output), { recursive: true });
const staging = await mkdtemp(output + '.new-');
try {
  for (const file of ['package.json', 'package-lock.json', 'server.mjs']) await cp(join(here, file), join(staging, file));
  await cp(join(here, 'node_modules/@black-knight.dev/pinglet'), join(staging, 'node_modules/@black-knight.dev/pinglet'), { recursive: true });
  const files = [];
  for (const file of await bundleFiles(staging)) files.push({ path: file, sha256: createHash('sha256').update(await readFile(join(staging, file))).digest('hex') });
  await writeFile(join(staging, 'bundle.manifest.json'), JSON.stringify({ version: '0.2.2', files }, null, 2) + '\n');
  await verifyBundle(staging);
  await rm(output, { recursive: true, force: true });
  await rename(staging, output);
  console.log(`Pinglet 0.2.2 offline bundle ready (${files.length} files): ${output}`);
} finally { await rm(staging, { recursive: true, force: true }); }
