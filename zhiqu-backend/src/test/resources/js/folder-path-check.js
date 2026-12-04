// Windows 上同一个文件夹会以反斜杠、正斜杠、盘符大小写同时出现。
// 页面要把它们当成一个，否则左侧点了、输入区仍停在另一个，外壳还说「没授权」。
const assert = require('assert/strict');
const path = require('path');

globalThis.document = { createElement: () => ({ setAttribute() {} }), addEventListener() {} };
globalThis.URL.createObjectURL = () => 'blob:x';

(async () => {
  const mod = await import('file://' + path.resolve(process.argv[2]));
  assert.equal(mod.sameFolder('C:\\月考资料', 'c:/月考资料/'), true, '盘符大小写和斜杠应该是同一个文件夹');
  assert.equal(mod.sameFolder('C:\\月考资料', 'C:\\作业'), false);
  assert.equal(mod.sameFolder('/home/A', '/home/a'), false, 'Linux 上只差大小写的两个目录不能并成一个');
  assert.equal(mod.listedFolder(['C:\\月考资料', 'D:\\作业'], 'c:/月考资料'), 'C:\\月考资料');
  assert.equal(mod.listedFolder(['C:\\月考资料'], 'D:\\没有'), '');
  assert.deepEqual(mod.folderSidebarOrder(
    { selectedRoot: '/proj/zhiqu', folders: ['/proj/test', '/proj/zhiqu', '/proj/专用'] }, []),
    ['/proj/test', '/proj/zhiqu', '/proj/专用'],
    '点选中的文件夹不该被提到文件夹列表最上面');
  assert.deepEqual(mod.folderSidebarOrder(
    { selectedRoot: 'c:/proj/zhiqu', folders: ['C:\\proj\\test', 'C:\\proj\\zhiqu'] }, ['c:/proj/zhiqu']),
    ['C:\\proj\\test', 'C:\\proj\\zhiqu'],
    '同一种写法已经在列表里时，再点一次不该另起一条，也不该挪到最前');
  console.log('ALL-GREEN');
})().catch((e) => { console.error(e); process.exit(1); });
