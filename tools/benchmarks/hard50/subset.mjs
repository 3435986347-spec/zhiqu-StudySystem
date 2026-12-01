import fs from 'node:fs';

export function subsetNames(file, { includeHoldout = false } = {}) {
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (spec.version !== 1 || !Array.isArray(spec.tasks) || !Array.isArray(spec.holdout)) throw new Error('判别子集格式不对');
  const names = [...spec.tasks, ...(includeHoldout ? spec.holdout : [])];
  if (names.some((name) => typeof name !== 'string' || !name) || new Set(names).size !== names.length) throw new Error('判别子集有非法或重复题名');
  return names;
}
