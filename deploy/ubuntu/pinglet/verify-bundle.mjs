import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function bundleFiles(root, part = '') {
  const result = [];
  for (const name of (await readdir(join(root, part))).sort()) {
    if (!part && name === 'bundle.manifest.json') continue;
    const path = part ? part + '/' + name : name;
    const stat = await lstat(join(root, path));
    if (stat.isSymbolicLink()) throw new Error('Bundle must not contain symlinks');
    if (stat.isDirectory()) result.push(...await bundleFiles(root, path));
    else if (stat.isFile()) result.push(path);
    else throw new Error('Unsupported bundle entry');
  }
  return result;
}
export async function verifyBundle(root) {
  const manifest = JSON.parse(await readFile(join(root, 'bundle.manifest.json'), 'utf8'));
  if (manifest.version !== '0.2.2' || !Array.isArray(manifest.files) || manifest.files.length < 10) throw new Error('Incomplete Pinglet bundle');
  const actual = await bundleFiles(root);
  const expected = manifest.files.map(item => item.path);
  if (new Set(expected).size !== expected.length || JSON.stringify(actual.sort()) !== JSON.stringify([...expected].sort())) throw new Error('Bundle file list mismatch');
  for (const file of manifest.files) {
    if (typeof file.path !== 'string' || file.path.startsWith('/') || file.path.includes('\\') || file.path.split('/').includes('..') || !/^[a-f0-9]{64}$/.test(file.sha256)) throw new Error('Invalid bundle manifest');
    const hash = createHash('sha256').update(await readFile(join(root, file.path))).digest('hex');
    if (hash !== file.sha256) throw new Error('Pinglet bundle checksum mismatch: ' + file.path);
  }
  const packageInfo = JSON.parse(await readFile(join(root, 'node_modules/@black-knight.dev/pinglet/package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  if (packageInfo.version !== '0.2.2' || lock.packages?.['node_modules/@black-knight.dev/pinglet']?.version !== '0.2.2') throw new Error('Unexpected Pinglet version');
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await verifyBundle(resolve(process.argv[2]));
  console.log('Pinglet bundle checksums verified');
}
