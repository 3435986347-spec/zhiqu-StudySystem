import test from 'node:test';
import assert from 'node:assert/strict';
import * as geo from '../src/geography.js';

const sample = 'const points = [{name:"雁门关", lat:39.59,lng:112.9,source:"https://example.org/data"}]';
const now = Date.now();
function response({ name = '雁门关', lat = 39, lon = 112.9, age = 0 } = {}) {
  return { status: 200, headers: { date: new Date(now - age).toUTCString() },
    text: JSON.stringify({ query: { pages: [{ title: name, pageid: 123, coordinates: [{ lat, lon, primary: true }] }] } }) };
}
async function run(source, opts = {}, network = 'on') {
  let sent;
  const observations = await geo.auditGeography?.([source], { network, prompt: '允许联网查地标', request: async url => { sent = url; return response(opts); } });
  return [observations?.[0], sent];
}
test('独立参考检出约 66 公里偏差，外部请求只含实体名', async () => {
  const [r, sent] = await run(sample);
  assert.equal(r?.grade, 'conflict');
  assert.equal(Math.round(r.km), 66);
  assert.doesNotMatch(decodeURIComponent(sent), /地标|example|39.59/);
  assert.equal((await run(sample, { lat: 39.59 }))[0].grade, 'verified');
});
test('无权限、同源、自述、过期和错实体不可通过', async () => {
  for (const args of [[sample, {}, 'off'], [sample.replace('example.org', 'zh.wikipedia.org')], ['我查到雁门关在这里'], [sample, { age: 86400000 }], [sample, { name: '别处' }]]) {
    assert.equal((await run(...args))[0]?.grade, 'unknown');
  }
});
test('嵌套照片与长 data URI 不妨碍读取复合名称', async () => {
  const name = '山地·森林';
  const body = JSON.stringify([{ name, lat: 39.59, lng: 112.9, photo: { src: 'data:image/png;base64,' + 'a'.repeat(9000) } }]);
  const [r] = await run(body, { name });
  assert.equal(r?.grade, 'conflict');
});
