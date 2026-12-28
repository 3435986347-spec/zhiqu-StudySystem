// 只解析交付物引用的数据，不执行脚本，不接受会话中的“核对结果”。
// 对命名点核对 WGS84 直线距离；不把示意地图的屏幕像素反推成坐标。
import { request as httpRequest } from './http.js';

function extract(source) {
  const points = [];
  for (const match of source.matchAll(/\{[^{}]{0,4000}/g)) {
    const item = match[0];
    const name = /(?:^|[,{\s])["']?(?:name|title)["']?\s*:\s*["']([\p{Script=Han}][\p{Script=Han}· 0-9（）()\-]{1,27})["']/u.exec(item)?.[1];
    const lat = /\b(?:lat|latitude)["']?\s*:\s*(-?\d+(?:\.\d+)?)\s*(?:[,}]|$)/.exec(item)?.[1];
    const lon = /\b(?:lon|lng|longitude)["']?\s*:\s*(-?\d+(?:\.\d+)?)\s*(?:[,}]|$)/.exec(item)?.[1];
    if (!name || lat == null || lon == null) continue;
    const origin = /\b(?:coordinateSource|geoSource|source)["']?\s*:\s*["'](https:\/\/[^"'\s]+)["']/.exec(item)?.[1];
    let host;
    try { host = new URL(origin).hostname; } catch { /* 缺数据源，不能正面核实 */ }
    points.push({ name, lat: Number(lat), lon: Number(lon), host });
  }
  return points;
}

function distance(a, b) {
  const rad = Math.PI / 180;
  const square = d => Math.sin(d * rad / 2) ** 2;
  const h = square(b.lat - a.lat) + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * square(b.lon - a.lon);
  return Math.round(127420 * Math.asin(Math.sqrt(Math.min(1, h)))) / 10;
}

const valid = p => Number.isFinite(p?.lat) && Number.isFinite(p?.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
const unknown = (label, reason) => ({ label, grade: 'unknown', issues: [reason] });

export async function auditGeography(sources, { network, prompt, permitPrompt = prompt, signal, authorized = false, request = httpRequest }) {
  const points = sources.flatMap(extract);
  const names = [...new Set(points.map(p => p.name))];
  const absent = reason => [unknown('地标坐标', reason)];
  if (!names.length) return absent('未找到交付页面中的地标经纬度');
  if (network !== 'on' || (!authorized && !/(?:可以|允许|同意|请|需要|务必)(?:使用)?(?:联网|上网|在线查|网络查)|联网(?:搜索|查询|核对|查找)|use the internet|online lookup/i.test(permitPrompt)) ||
      /禁止联网|不(?:许|要|能|可)?联网|不(?:允许|得)联网|不要外传|勿联网|离线|私有|私密|保密|隐私|内部|offline|private|confidential|do not (?:use the )?(?:network|internet)/i.test(prompt)) return absent('未获联网核对授权');
  // 固定端点、一次有界批量请求，不提交项目路径、提示、页面或候选坐标。
  const selected = names.slice(0, 30);
  const url = new URL('https://zh.wikipedia.org/w/api.php');
  url.search = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', prop: 'coordinates|pageprops', titles: selected.join('|') });
  let pages, date;
  try {
    signal?.throwIfAborted();
    const response = await request(url.href, { signal, timeoutMs: 8000, headers: { 'User-Agent': 'Zhiqu-CLI/1 (https://zhiqustudy.com)' } });
    date = Date.parse(response.headers.date);
    if (response.status !== 200 || !Number.isFinite(date) || Math.abs(Date.now() - date) > 3600000 ||
        Number(response.headers.age || 0) > 3600) return absent('参考过期或不可用');
    pages = JSON.parse(response.text).query?.pages;
    if (!Array.isArray(pages)) return absent('未收到独立参考');
  } catch (e) {
    if (signal?.aborted) throw e;
    return absent('独立参考不可用');
  }
  const evidence = [];
  for (const name of selected) {
    const candidates = points.filter(p => p.name === name);
    const point = candidates[0];
    const matches = pages.filter(p => p?.title === name && p.pageid > 0 && p.pageprops?.disambiguation === undefined);
    const references = matches[0]?.coordinates;
    if (matches.length !== 1 || references?.length !== 1 || !valid(references[0]) ||
        !valid(point) || candidates.some(p => p.lat !== point.lat || p.lon !== point.lon || p.host !== point.host)) {
      evidence.push(unknown(name, '参考缺失、坐标无效或存在歧义'));
      continue;
    }
    if (/(?:^|\.)(?:wikipedia|wikidata|wikimedia)\.org\.?$/i.test(point.host || '')) {
      evidence.push(unknown(name, '同源数据不能独立核实'));
      continue;
    }
    const ref = references[0];
    const km = distance(point, ref);
    const grade = km > 5 ? 'conflict' : !point.host ? 'unknown' : 'verified';
    evidence.push({ label: name, grade, km, reference: 'https://zh.wikipedia.org/?curid=' + matches[0].pageid,
      date, origin: point.host || null, observed: [point.lat, point.lon], expected: [ref.lat, ref.lon],
      issues: grade === 'verified' ? [] : [grade === 'conflict' ? '与独立参考偏差约 ' + km + ' 公里' : '未说明交付坐标来源，无法排除同源'] });
  }
  if (names.length !== selected.length) evidence.push(unknown('地标坐标', '超过本次地标核对上限'));
  for (const m of prompt.matchAll(/(?:包含|包括|标注|展示|核对|[、，：])([\p{Script=Han}]{1,10}(?:关|寺|塔|山|古城|石窟|故居))(?=[、，。\s]|$)/gu)) {
    if (!names.some(name => name.includes(m[1]))) evidence.push(unknown(m[1], '缺少指定地标'));
  }
  return evidence;
}
