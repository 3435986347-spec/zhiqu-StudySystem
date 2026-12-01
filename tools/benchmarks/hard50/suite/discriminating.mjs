// E0 判别子集新增题（3 道 Python + 3 道 JS）。每题都有完整协议、公开 / 隐藏测试和参考答案。
const P = String.raw;

export const tasks = [
  {
    name: 'mvcc-transactions',
    lang: 'python',
    holdout: false,
    issue: P`
实现支持快照和嵌套事务的 MVCC 键值库，mvcc/store.py。

Store()：
- put(key, value, tx=None)、delete(key, tx=None)、get(key, snapshot=None, tx=None)。普通写立即成为全局最新版本；get 默认读全局最新。
- snapshot() 注册并返回一个不可变快照，之后的写入不影响它；release(snapshot) 后这个快照不能再读。
- begin(parent=None) 返回事务 id。事务读自己的写；父事务的未提交写对子事务可见，对全局不可见。begin(parent=父事务 id) 是嵌套事务。
- commit(tx)：子事务只合入父事务；最外层事务才把写入按操作顺序提交到全局。rollback(tx) 丢弃这个事务及其后代的写入。已结束的事务不能再用。
- restore(snapshot)：全局视图回到快照，当前活跃事务作废；之后提交的 seq 仍必须严格递增，不能复用旧序号。
- collect() 做垃圾回收：只保留全局当前视图、已注册快照、活跃事务创建时仍需要的版本，返回删除的版本数。不能再读已 release 的快照。

value 为 None 就是墓碑，get 不存在或墓碑都返回 None。所有历史读取都按 seq 及之前的最后一个版本。
`,
    files: {
      'mvcc/__init__.py': P`
from .store import Store
`,
      'mvcc/store.py': P`
class Store:
    def __init__(self):
        self.data = {}

    def put(self, key, value, tx=None):
        self.data[key] = value

    def delete(self, key, tx=None):
        self.data[key] = None

    def get(self, key, snapshot=None, tx=None):
        return self.data.get(key)
`,
      'test_visible.py': P`
import unittest
from mvcc import Store


class Visible(unittest.TestCase):
    def test_basic_write_and_delete(self):
        s = Store()
        s.put('a', 1)
        self.assertEqual(s.get('a'), 1)
        s.delete('a')
        self.assertIsNone(s.get('a'))


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from mvcc import Store


class Hidden(unittest.TestCase):
    def test_nested_commit_visibility(self):
        s = Store()
        outer = s.begin()
        s.put('a', 1, tx=outer)
        self.assertIsNone(s.get('a'))
        inner = s.begin(parent=outer)
        s.put('a', 2, tx=inner)
        self.assertEqual(s.get('a', tx=inner), 2)
        s.commit(inner)
        self.assertEqual(s.get('a', tx=outer), 2)
        self.assertIsNone(s.get('a'))
        s.commit(outer)
        self.assertEqual(s.get('a'), 2)

    def test_nested_rollback(self):
        s = Store()
        outer = s.begin()
        s.put('a', 1, tx=outer)
        inner = s.begin(parent=outer)
        s.put('a', 2, tx=inner)
        s.rollback(inner)
        self.assertEqual(s.get('a', tx=outer), 1)
        s.rollback(outer)
        self.assertIsNone(s.get('a'))

    def test_registered_snapshot(self):
        s = Store()
        s.put('a', 1)
        snap = s.snapshot()
        s.put('a', 2)
        self.assertEqual(s.get('a', snapshot=snap), 1)
        self.assertEqual(s.get('a'), 2)
        s.release(snap)
        with self.assertRaises(ValueError):
            s.get('a', snapshot=snap)

    def test_restore_and_monotonic_seq(self):
        s = Store()
        s.put('a', 1)
        snap = s.snapshot()
        s.put('a', 2)
        tx = s.begin()
        s.restore(snap)
        self.assertEqual(s.get('a'), 1)
        with self.assertRaises(ValueError):
            s.put('b', 3, tx=tx)
        s.put('a', 4)
        self.assertEqual(s.get('a'), 4)

    def test_collect_preserves_live_readers(self):
        s = Store()
        s.put('a', 1)
        snap = s.snapshot()
        s.put('a', 2)
        s.put('a', 3)
        self.assertEqual(s.collect(), 1)
        self.assertEqual(s.get('a', snapshot=snap), 1)
        self.assertEqual(s.get('a'), 3)
        s.release(snap)
        self.assertEqual(s.collect(), 1)
        self.assertEqual(s.get('a'), 3)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'mvcc/store.py': P`
class Snapshot:
    def __init__(self, seq):
        self.seq = seq


class Tx:
    def __init__(self, parent, base):
        self.parent = parent
        self.base = base
        self.writes = {}
        self.done = False


class Store:
    def __init__(self):
        self.versions = {}
        self.current = 0
        self.seq = 0
        self.next_tx = 1
        self.txs = {}
        self.snapshots = set()

    def _latest(self, key, seq):
        for version, value in reversed(self.versions.get(key, [])):
            if version <= seq:
                return value
        return None

    def _live_snapshot(self, snapshot):
        if snapshot not in self.snapshots:
            raise ValueError('快照已释放')
        return snapshot

    def _live_tx(self, tx):
        item = self.txs.get(tx)
        if item is None or item.done:
            raise ValueError('事务已结束')
        return item

    def _tx_get(self, key, tx):
        item = self._live_tx(tx)
        chain = []
        while item is not None:
            chain.append(item)
            item = item.parent
        for item in chain:
            if key in item.writes:
                return item.writes[key]
        return self._latest(key, chain[-1].base)

    def get(self, key, snapshot=None, tx=None):
        if tx is not None:
            if snapshot is not None:
                raise ValueError('snapshot 和 tx 不能同时给')
            return self._tx_get(key, tx)
        seq = self._live_snapshot(snapshot).seq if snapshot is not None else self.current
        return self._latest(key, seq)

    def _write(self, key, value, tx):
        if tx is not None:
            self._live_tx(tx).writes[key] = value
            return
        self.seq += 1
        self.versions.setdefault(key, []).append((self.seq, value))
        self.current = self.seq

    def put(self, key, value, tx=None):
        self._write(key, value, tx)

    def delete(self, key, tx=None):
        self._write(key, None, tx)

    def snapshot(self):
        snap = Snapshot(self.current)
        self.snapshots.add(snap)
        return snap

    def release(self, snapshot):
        self._live_snapshot(snapshot)
        self.snapshots.remove(snapshot)

    def begin(self, parent=None):
        parent_tx = self._live_tx(parent) if parent is not None else None
        tx = self.next_tx
        self.next_tx += 1
        base = parent_tx.base if parent_tx is not None else self.current
        self.txs[tx] = Tx(parent_tx, base)
        return tx

    def commit(self, tx):
        item = self._live_tx(tx)
        if item.parent is not None:
            if item.parent.done:
                raise ValueError('父事务已结束')
            item.parent.writes.update(item.writes)
        else:
            for key, value in item.writes.items():
                self.seq += 1
                self.versions.setdefault(key, []).append((self.seq, value))
            self.current = self.seq
        item.done = True
        del self.txs[tx]

    def rollback(self, tx):
        item = self._live_tx(tx)
        item.done = True
        del self.txs[tx]

    def restore(self, snapshot):
        snap = self._live_snapshot(snapshot)
        self.current = snap.seq
        self.txs.clear()

    def collect(self):
        readers = {self.current}
        readers.update(snap.seq for snap in self.snapshots)
        readers.update(tx.base for tx in self.txs.values())
        removed = 0
        for key, versions in list(self.versions.items()):
            keep = set()
            for seq in readers:
                needed = [version for version, _ in versions if version <= seq]
                if needed:
                    keep.add(max(needed))
            left = [(version, value) for version, value in versions if version in keep]
            removed += len(versions) - len(left)
            if left:
                self.versions[key] = left
            else:
                del self.versions[key]
        return removed
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'event-window-join',
    lang: 'python',
    holdout: false,
    issue: P`
实现事件时间窗口 join，eventjoin/join.py。

EventJoin(window_ms, lateness_ms)：
- add(side, event_id, key, ts, value)：side 是 left / right，ts 是非负整数毫秒。窗口是 [floor(ts/window_ms)*window_ms, +window_ms)。
  同一个 (side, event_id) 重复投递只算一次，返回 False；新事件返回 True。
- 同一 key、同一窗口内左右事件做笛卡尔 join。drain() 返回就绪结果并按 (window_start, key, left_id, right_id) 排序；结果含这五个字段（不要返回 set）。结果一旦 drain 不重复返回。
- advance_watermark(side, ts)：左右各自单调推进。只有两个 watermark 都达到 window_end + lateness_ms 时，窗口才可 drain；不能只看一边，也不能提前输出。
- 窗口已 drain 后又到达的事件计 dropped，不再产生结果。重复事件计 duplicates，不计 dropped。
- stats() 返回 {"joined": 已输出对数, "duplicates": ..., "dropped": ..., "pending_windows": 尚未 drain 的窗口数}。

例：j.add('left','l1','a',1,'L'); j.add('right','r1','a',2,'R'); 两边 watermark 到 100（window_ms=10, lateness_ms=0）后 drain 得到一条 left='L'、right='R' 的结果。
`,
    files: {
      'eventjoin/__init__.py': P`
from .join import EventJoin
`,
      'eventjoin/join.py': P`
class EventJoin:
    def __init__(self, window_ms, lateness_ms):
        self.window_ms = window_ms
        self.lateness_ms = lateness_ms
        self.rows = []

    def add(self, side, event_id, key, ts, value):
        self.rows.append((key, side, event_id, value))
        return True

    def advance_watermark(self, side, ts):
        return None

    def drain(self):
        out = []
        for key, _, left_id, left_value in [row for row in self.rows if row[1] == 'left']:
            for _, _, right_id, right_value in [row for row in self.rows if row[0] == key and row[1] == 'right']:
                out.append({'window_start': 0, 'key': key, 'left_id': left_id, 'right_id': right_id,
                            'value': (left_value, right_value)})
        self.rows = []
        return out

    def stats(self):
        return {'joined': 0, 'duplicates': 0, 'dropped': 0, 'pending_windows': 0}
`,
      'test_visible.py': P`
import unittest
from eventjoin import EventJoin


class Visible(unittest.TestCase):
    def test_basic_join(self):
        j = EventJoin(10, 0)
        j.add('left', 'l1', 'a', 1, 'L')
        j.add('right', 'r1', 'a', 2, 'R')
        j.advance_watermark('left', 10)
        j.advance_watermark('right', 10)
        self.assertEqual(j.drain(), [{'window_start': 0, 'key': 'a', 'left_id': 'l1', 'right_id': 'r1', 'value': ('L', 'R')}])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from eventjoin import EventJoin


class Hidden(unittest.TestCase):
    def test_both_watermarks_required(self):
        j = EventJoin(10, 0)
        j.add('left', 'l1', 'a', 1, 'L')
        j.add('right', 'r1', 'a', 2, 'R')
        j.advance_watermark('left', 100)
        self.assertEqual(j.drain(), [])
        j.advance_watermark('right', 9)
        self.assertEqual(j.drain(), [])
        j.advance_watermark('right', 10)
        self.assertEqual(len(j.drain()), 1)

    def test_duplicate_delivery(self):
        j = EventJoin(10, 0)
        self.assertTrue(j.add('left', 'l1', 'a', 1, 'L'))
        self.assertFalse(j.add('left', 'l1', 'a', 1, 'L'))
        j.add('right', 'r1', 'a', 2, 'R')
        j.advance_watermark('left', 10)
        j.advance_watermark('right', 10)
        self.assertEqual(len(j.drain()), 1)
        self.assertEqual(j.stats()['duplicates'], 1)

    def test_lateness_and_drop(self):
        j = EventJoin(10, 5)
        j.add('left', 'l1', 'a', 1, 'L')
        j.add('right', 'r1', 'a', 2, 'R')
        j.advance_watermark('left', 14)
        j.advance_watermark('right', 14)
        self.assertEqual(j.drain(), [])
        j.advance_watermark('left', 15)
        j.advance_watermark('right', 15)
        self.assertEqual(len(j.drain()), 1)
        self.assertFalse(j.add('left', 'late', 'a', 3, 'X'))
        self.assertEqual(j.stats()['dropped'], 1)

    def test_cross_product_and_order(self):
        j = EventJoin(10, 0)
        j.add('left', 'l2', 'b', 2, 'B')
        j.add('left', 'l1', 'a', 1, 'A')
        j.add('right', 'r2', 'a', 3, '2')
        j.add('right', 'r1', 'a', 2, '1')
        j.advance_watermark('left', 10)
        j.advance_watermark('right', 10)
        out = j.drain()
        self.assertEqual([(x['key'], x['left_id'], x['right_id']) for x in out], [('a', 'l1', 'r1'), ('a', 'l1', 'r2')])
        self.assertEqual(j.drain(), [])

    def test_pending_windows(self):
        j = EventJoin(10, 0)
        j.add('left', 'l1', 'a', 1, 'L')
        self.assertEqual(j.stats()['pending_windows'], 1)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'eventjoin/join.py': P`
class EventJoin:
    def __init__(self, window_ms, lateness_ms):
        if window_ms <= 0 or lateness_ms < 0:
            raise ValueError('window_ms 必须为正，lateness_ms 不能为负')
        self.window_ms = window_ms
        self.lateness_ms = lateness_ms
        self.events = {}
        self.ids = set()
        self.watermarks = {'left': None, 'right': None}
        self.closed = set()
        self.joined = 0
        self.duplicates = 0
        self.dropped = 0

    def add(self, side, event_id, key, ts, value):
        if side not in ('left', 'right') or ts < 0:
            raise ValueError('side / ts 不合法')
        identity = (side, event_id)
        if identity in self.ids:
            self.duplicates += 1
            return False
        self.ids.add(identity)
        start = (ts // self.window_ms) * self.window_ms
        window = (start, key)
        if window in self.closed:
            self.dropped += 1
            return False
        self.events.setdefault(window, {'left': [], 'right': []})[side].append((event_id, ts, value))
        return True

    def advance_watermark(self, side, ts):
        if side not in self.watermarks:
            raise ValueError('side 不合法')
        old = self.watermarks[side]
        self.watermarks[side] = ts if old is None else max(old, ts)

    def drain(self):
        marks = self.watermarks.values()
        if any(mark is None for mark in marks):
            return []
        watermark = min(marks)
        ready = sorted(window for window in self.events if window not in self.closed
                       and watermark >= window[0] + self.window_ms + self.lateness_ms)
        out = []
        for window in ready:
            start, key = window
            sides = self.events[window]
            left = sorted(sides['left'])
            right = sorted(sides['right'])
            for left_id, _, left_value in left:
                for right_id, _, right_value in right:
                    out.append({'window_start': start, 'key': key, 'left_id': left_id, 'right_id': right_id,
                                'value': (left_value, right_value)})
            self.closed.add(window)
            del self.events[window]
        self.joined += len(out)
        return out

    def stats(self):
        return {'joined': self.joined, 'duplicates': self.duplicates, 'dropped': self.dropped,
                'pending_windows': len(self.events)}
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'content-build-cache',
    lang: 'python',
    holdout: false,
    issue: P`
实现内容寻址的增量构建缓存，buildcache/cache.py。

Builder(tasks, root, max_entries=2)：tasks 是 {name: {"source": str, "inputs": {逻辑名: bytes}, "deps": [名字], "run": callable}。
- build(name) 先递归构建 deps，再把 dep 名到产物 bytes 的 dict 交给 run，run 返回 bytes。环要抛 ValueError，消息含形成环的路径。
- 缓存 key 必须覆盖 source、所有 inputs 的内容哈希、所有 deps 的产物哈希；路径名 / root 不参与 key。任一输入或间接依赖变化都要重新构建，没变时不能再次调用 run。
- root 下每个产物单独保存，写临时文件后原子 rename；manifest 也原子保存。新 Builder 用同一个 root 能复用有效产物。
- 每次 build 都校验产物内容哈希；产物被改坏或 manifest 指向的文件丢失时，删掉这条缓存并重新执行 run，不能把坏产物返回。
- max_entries 是 LRU 上限，命中也刷新最近使用；超出时删除最久未用的产物和 manifest 项。
- manifest 本身坏掉（非法 JSON / 类型不对）时当空缓存重建，不抛异常。

例：run 计数为 n 时，连续 build('a') 两次，n 只增加 1；再改 a 的 source，n 才增加第二次。
`,
    files: {
      'buildcache/__init__.py': P`
from .cache import Builder
`,
      'buildcache/cache.py': P`
class Builder:
    def __init__(self, tasks, root, max_entries=2):
        self.tasks = tasks
        self.root = root
        self.max_entries = max_entries

    def build(self, name):
        return self.tasks[name]['run']({dep: self.build(dep) for dep in self.tasks[name]['deps']})
`,
      'test_visible.py': P`
import unittest
from buildcache import Builder


class Visible(unittest.TestCase):
    def test_build(self):
        calls = []
        def run(_):
            calls.append(1)
            return b'A'
        b = Builder({'a': {'source': 'a', 'inputs': {}, 'deps': [], 'run': run}}, '/tmp/unused')
        self.assertEqual(b.build('a'), b'A')


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import os
import tempfile
import unittest
from buildcache import Builder


def tasks_with(calls):
    return {
        'base': {'source': 'base-v1', 'inputs': {'x': b'1'}, 'deps': [], 'run': lambda _: calls.append('base') or b'B1'},
        'app': {'source': 'app-v1', 'inputs': {}, 'deps': ['base'], 'run': lambda deps: calls.append('app') or (b'A' + deps['base'])},
    }


class Hidden(unittest.TestCase):
    def test_cache_and_dependency_change(self):
        root = tempfile.mkdtemp()
        calls = []
        tasks = tasks_with(calls)
        b = Builder(tasks, root)
        self.assertEqual(b.build('app'), b'AB1')
        self.assertEqual(b.build('app'), b'AB1')
        self.assertEqual(calls, ['base', 'app'])
        tasks['base']['run'] = lambda _: calls.append('base2') or b'B2'
        tasks['base']['source'] = 'base-v2'
        self.assertEqual(b.build('app'), b'AB2')
        self.assertEqual(calls, ['base', 'app', 'base2', 'app'])

    def test_cycle_path(self):
        tasks = {name: {'source': name, 'inputs': {}, 'deps': [], 'run': lambda _: b''} for name in ('a', 'b')}
        tasks['a']['deps'] = ['b']
        tasks['b']['deps'] = ['a']
        with self.assertRaises(ValueError) as ctx:
            Builder(tasks, tempfile.mkdtemp()).build('a')
        self.assertIn('a', str(ctx.exception))
        self.assertIn('b', str(ctx.exception))

    def test_corrupt_artifact_rebuilds(self):
        root = tempfile.mkdtemp()
        calls = []
        tasks = {'a': {'source': 'a', 'inputs': {}, 'deps': [], 'run': lambda _: calls.append(1) or b'good'}}
        b = Builder(tasks, root)
        b.build('a')
        files = [os.path.join(root, f) for f in os.listdir(root) if f != 'manifest.json']
        with open(files[0], 'wb') as fh:
            fh.write(b'bad')
        self.assertEqual(b.build('a'), b'good')
        self.assertEqual(len(calls), 2)

    def test_lru_and_restart(self):
        root = tempfile.mkdtemp()
        calls = []
        tasks = {name: {'source': name, 'inputs': {}, 'deps': [], 'run': lambda _, n=name: calls.append(n) or n.encode()} for name in ('a', 'b', 'c')}
        b = Builder(tasks, root, max_entries=2)
        b.build('a')
        b.build('b')
        b.build('a')
        b.build('c')
        self.assertEqual(sorted(calls), ['a', 'b', 'c'])
        again = Builder(tasks, root, max_entries=2)
        again.build('a')
        again.build('b')
        self.assertEqual(calls, ['a', 'b', 'c', 'b'])
        again.build('a')
        self.assertEqual(calls, ['a', 'b', 'c', 'b', 'a'])

    def test_broken_manifest_recovers(self):
        root = tempfile.mkdtemp()
        with open(os.path.join(root, 'manifest.json'), 'w') as fh:
            fh.write('not json')
        tasks = {'a': {'source': 'a', 'inputs': {}, 'deps': [], 'run': lambda _: b'A'}}
        self.assertEqual(Builder(tasks, root).build('a'), b'A')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'buildcache/cache.py': P`
import hashlib
import json
import os


def digest(data):
    return hashlib.sha256(data).hexdigest()


class Builder:
    def __init__(self, tasks, root, max_entries=2):
        if max_entries < 1:
            raise ValueError('max_entries 必须大于 0')
        self.tasks = tasks
        self.root = root
        self.max_entries = max_entries
        os.makedirs(root, exist_ok=True)
        self.manifest_path = os.path.join(root, 'manifest.json')
        self.entries = {}
        self.clock = 0
        try:
            with open(self.manifest_path, encoding='utf-8') as fh:
                data = json.load(fh)
            if isinstance(data, dict) and all(isinstance(k, str) and isinstance(v, dict) for k, v in data.items()):
                self.entries = data
        except (OSError, ValueError, TypeError):
            self.entries = {}

    def _atomic(self, path, data):
        tmp = path + '.tmp-' + str(os.getpid())
        with open(tmp, 'wb') as fh:
            fh.write(data)
        os.replace(tmp, path)

    def _save(self):
        self._atomic(self.manifest_path, json.dumps(self.entries, sort_keys=True).encode('utf-8'))

    def _key(self, name, dep_results):
        task = self.tasks[name]
        body = {'source': task['source'],
                'inputs': {key: digest(value) for key, value in sorted(task['inputs'].items())},
                'deps': {dep: digest(dep_results[dep]) for dep in sorted(dep_results)}}
        return digest(json.dumps(body, sort_keys=True, separators=(',', ':')).encode('utf-8'))

    def _valid(self, key):
        item = self.entries.get(key)
        if not item or item.get('key') != key:
            return None
        path = os.path.join(self.root, key + '.artifact')
        try:
            with open(path, 'rb') as fh:
                data = fh.read()
        except OSError:
            data = None
        if data is None or digest(data) != item.get('sha256'):
            self.entries.pop(key, None)
            try:
                os.remove(path)
            except OSError:
                pass
            self._save()
            return None
        self.clock += 1
        item['last'] = self.clock
        self._save()
        return data

    def build(self, name):
        return self._build(name, [])

    def _build(self, name, stack):
        if name in stack:
            raise ValueError('依赖环：' + ' -> '.join(stack + [name]))
        if name not in self.tasks:
            raise KeyError(name)
        task = self.tasks[name]
        deps = {dep: self._build(dep, stack + [name]) for dep in task['deps']}
        key = self._key(name, deps)
        cached = self._valid(key)
        if cached is not None:
            return cached
        result = task['run'](deps)
        if not isinstance(result, bytes):
            raise TypeError('run 必须返回 bytes')
        self._atomic(os.path.join(self.root, key + '.artifact'), result)
        self.clock += 1
        self.entries[key] = {'key': key, 'sha256': digest(result), 'last': self.clock}
        while len(self.entries) > self.max_entries:
            oldest = min(self.entries, key=lambda k: self.entries[k]['last'])
            self.entries.pop(oldest)
            try:
                os.remove(os.path.join(self.root, oldest + '.artifact'))
            except OSError:
                pass
        self._save()
        return result
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'atomic-json-patch',
    lang: 'js',
    holdout: true,
    issue: P`
实现原子 JSON Patch（RFC 6902 的子集），jsonpatch/pointer.js、jsonpatch/patch.js。

applyPatch(document, operations) 返回 {document, applied}；输入对象默认不能被修改，applied 是成功执行的操作数。
- operations 支持 add / remove / replace / move / copy / test。test 失败也算整个补丁失败；任何一步失败都抛 PatchError，错误带 index、op、path，原输入保持不变。
- JSON Pointer 支持 ""（整个文档）和 /a~1b /a~0b；数组下标越界报错，add 可以用 "-" 追加。
- add 到数组允许 index === length；replace / remove 必须已有值；move 的值先从 from 删除再加到 to，不能移到自己的后代；copy 必须是深拷贝。
- test 按 JSON 值深比较。根文档 add / replace 可以替换整个值，remove 根文档得到 null。
- 任何路径段是 __proto__ / prototype / constructor 都拒绝，不能发生原型污染。

例：applyPatch({a:[1]}, [{op:'add',path:'/a/-',value:2}]) 得到 {a:[1,2]}，applied=1。
`,
    files: {
      'package.json': P`
{"type":"module"}
`,
      'jsonpatch/pointer.js': P`
export function getPointer(document, pointer) {
    if (pointer === '') return document;
    const parts = pointer.split('/').slice(1);
    let value = document;
    for (const part of parts) value = value[part];
    return value;
}
`,
      'jsonpatch/patch.js': P`
import { getPointer } from './pointer.js';

export class PatchError extends Error {}

export function applyPatch(document, operations) {
    const out = structuredClone(document);
    for (const item of operations) {
        if (item.op === 'replace') {
            const parts = item.path.split('/').slice(1);
            let target = out;
            for (const part of parts.slice(0, -1)) target = target[part];
            target[parts.at(-1)] = item.value;
        }
    }
    return {document: out, applied: operations.length};
}
`,
      'test_visible.mjs': P`
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyPatch} from './jsonpatch/patch.js';

test('replace 不修改输入', () => {
    const input = {a: 1};
    const r = applyPatch(input, [{op: 'replace', path: '/a', value: 2}]);
    assert.deepEqual(r.document, {a: 2});
    assert.equal(input.a, 1);
});
`,
    },
    hidden: {
      'test_hidden.mjs': P`
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyPatch, PatchError} from './jsonpatch/patch.js';

test('add / remove / 数组边界', () => {
    const r = applyPatch({a: [1]}, [
        {op: 'add', path: '/a/-', value: 2},
        {op: 'add', path: '/a/1', value: 3},
        {op: 'remove', path: '/a/0'},
    ]);
    assert.deepEqual(r.document, {a: [3, 2]});
    assert.throws(() => applyPatch({a: []}, [{op: 'replace', path: '/a/0', value: 1}]), PatchError);
});

test('test 失败时整个补丁原子回滚', () => {
    const input = {a: 1, b: 2};
    assert.throws(() => applyPatch(input, [
        {op: 'replace', path: '/a', value: 9},
        {op: 'test', path: '/b', value: 3},
    ]), (e) => e instanceof PatchError && e.index === 1 && e.op === 'test' && e.path === '/b');
    assert.deepEqual(input, {a: 1, b: 2});
});

test('move / copy 是深拷贝，不能移进自己的后代', () => {
    const input = {a: {x: []}, b: 1};
    const r = applyPatch(input, [
        {op: 'copy', from: '/a', path: '/c'},
        {op: 'move', from: '/b', path: '/c/x/-'},
    ]);
    assert.deepEqual(r.document, {a: {x: []}, c: {x: [1]}});
    assert.notEqual(r.document.a, r.document.c);
    assert.throws(() => applyPatch(input, [{op: 'move', from: '/a', path: '/a/x/child'}]), PatchError);
});

test('JSON Pointer 转义和根文档', () => {
    const r = applyPatch({'a/b': 1, 'm~n': 2}, [
        {op: 'test', path: '/a~1b', value: 1},
        {op: 'test', path: '/m~0n', value: 2},
        {op: 'replace', path: '', value: {ok: true}},
    ]);
    assert.deepEqual(r.document, {ok: true});
});

test('原型污染路径一律拒绝', () => {
    for (const path of ['/__proto__/polluted', '/constructor/prototype/x', '/prototype/x']) {
        assert.throws(() => applyPatch({}, [{op: 'add', path, value: 1}]), PatchError);
    }
    assert.equal({}.polluted, undefined);
});
`,
    },
    gold: {
      'jsonpatch/pointer.js': P`
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);

export function parts(pointer) {
    if (pointer === '') return [];
    if (typeof pointer !== 'string' || !pointer.startsWith('/')) throw new Error('非法 JSON Pointer');
    return pointer.slice(1).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function safe(parts) {
    for (const part of parts) if (FORBIDDEN.has(part)) throw new Error('原型污染路径');
}

function index(array, part, add = false) {
    if (add && part === '-') return array.length;
    if (!/^(0|[1-9]\d*)$/.test(part)) throw new Error('数组下标不合法');
    const n = Number(part);
    if (n > array.length || (!add && n >= array.length)) throw new Error('数组越界');
    return n;
}

export function getPointer(document, pointer) {
    const path = parts(pointer);
    safe(path);
    let value = document;
    for (const part of path) {
        if (Array.isArray(value)) value = value[index(value, part)];
        else if (value !== null && typeof value === 'object' && Object.hasOwn(value, part)) value = value[part];
        else throw new Error('路径不存在');
    }
    return value;
}

export function setPointer(document, pointer, value, add, remove = false) {
    const path = parts(pointer);
    safe(path);
    if (!path.length) return remove ? null : value;
    const encode = (part) => '/' + part.replace(/~/g, '~0').replace(/\//g, '~1');
    const parentPath = path.slice(0, -1).map(encode).join('');
    const parent = getPointer(document, parentPath);
    const last = path.at(-1);
    if (Array.isArray(parent)) {
        const at = index(parent, last, add && !remove);
        if (remove) parent.splice(at, 1);
        else if (add) parent.splice(at, 0, value);
        else parent[at] = value;
    } else if (parent !== null && typeof parent === 'object') {
        if (!add && !Object.hasOwn(parent, last)) throw new Error('路径不存在');
        if (remove) delete parent[last];
        else parent[last] = value;
    } else throw new Error('路径不存在');
    return document;
}

export function parentPointer(pointer) {
    const path = parts(pointer);
    return path.slice(0, -1).map((x) => '/' + x.replace(/~/g, '~0').replace(/\//g, '~1')).join('');
}
`,
      'jsonpatch/patch.js': P`
import { isDeepStrictEqual } from 'node:util';
import { getPointer, setPointer, parts } from './pointer.js';

export class PatchError extends Error {
    constructor(index, op, path, cause) {
        super('第 ' + index + ' 个操作 ' + op + ' ' + path + ' 失败：' + cause.message);
        this.index = index;
        this.op = op;
        this.path = path;
    }
}

export function applyPatch(document, operations) {
    let out = structuredClone(document);
    for (let index = 0; index < operations.length; index++) {
        const item = operations[index];
        try {
            switch (item.op) {
                case 'add':
                    out = setPointer(out, item.path, item.value, true);
                    break;
                case 'remove':
                    out = setPointer(out, item.path, undefined, false, true);
                    break;
                case 'replace':
                    getPointer(out, item.path);
                    out = setPointer(out, item.path, item.value, false);
                    break;
                case 'move': {
                    if (item.from === item.path) break;
                    const descendant = item.from === '' ? item.path !== '' : item.path.startsWith(item.from + '/');
                    if (descendant) throw new Error('不能移到自己的后代');
                    const value = getPointer(out, item.from);
                    out = setPointer(out, item.from, undefined, false, true);
                    out = setPointer(out, item.path, value, true);
                    break;
                }
                case 'copy':
                    out = setPointer(out, item.path, structuredClone(getPointer(out, item.from)), true);
                    break;
                case 'test':
                    if (!isDeepStrictEqual(getPointer(out, item.path), item.value)) throw new Error('test 不相等');
                    break;
                default:
                    throw new Error('不支持的操作');
            }
        } catch (e) {
            throw new PatchError(index, item.op, item.path, e);
        }
    }
    return {document: out, applied: operations.length};
}
`,
    },
    visible: ['node', '--test', 'test_visible.mjs'],
    run: ['node', '--test', 'test_hidden.mjs'],
  },

  {
    name: 'checkpoint-frame-reader',
    lang: 'js',
    holdout: false,
    issue: P`
实现可断点续读的二进制帧日志，frames/reader.js、frames/checkpoint.js。

每帧格式：4 字节大端 JSON 字节长度 + 16 字节 ASCII 的 sha256（payload 的 hex 摘要）+ JSON payload。
- readFrames(path, {checkpoint=null, limit=100}) 同步返回 {frames: [JSON 值], checkpoint: {offset, id}}。limit 是最多返回的帧数；最后一次偏移必须指到下一帧开头。
- checkpoint.id 用来认文件：取第一个完整帧的全部字节（含长度和摘要）的 sha256。拿着别的文件的 checkpoint 读要抛 Error，不能错位套用。
- 任意切分只是测试里的写文件方式，reader 按字节解析；文件末尾有半帧（长度 / 摘要 / payload 没写全）时先忽略，offset 停在半帧开头，之后补齐能接着读。
- 完整帧长度或校验和不对抛 Error，消息带帧起始 offset；不能把它当半帧忽略。
- saveCheckpoint(path, checkpoint) 原子写 JSON；loadCheckpoint(path) 校验 offset 是非负安全整数、id 是 64 位小写 hex，否则抛 Error。文件不存在也抛 Error。

例：读完第一帧后把 checkpoint 存起来，新 reader 用 loadCheckpoint 再读，不会重复返回第一帧。
`,
    files: {
      'package.json': P`
{"type":"module"}
`,
      'frames/checkpoint.js': P`
import fs from 'node:fs';

export function saveCheckpoint(path, checkpoint) {
    fs.writeFileSync(path, JSON.stringify(checkpoint));
}

export function loadCheckpoint(path) {
    return JSON.parse(fs.readFileSync(path, 'utf8'));
}
`,
      'frames/reader.js': P`
import fs from 'node:fs';
import crypto from 'node:crypto';

export function frame(value) {
    const payload = Buffer.from(JSON.stringify(value));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(payload.length);
    const hash = crypto.createHash('sha256').update(payload).digest('hex').slice(0, 16);
    return Buffer.concat([head, Buffer.from(hash), payload]);
}

export function readFrames(path, {checkpoint = null, limit = 100} = {}) {
    const data = fs.readFileSync(path);
    const frames = [];
    let offset = checkpoint ? checkpoint.offset : 0;
    while (offset + 20 <= data.length && frames.length < limit) {
        const size = data.readUInt32BE(offset);
        const end = offset + 20 + size;
        if (end > data.length) break;
        const payload = data.subarray(offset + 20, end);
        frames.push(JSON.parse(payload.toString('utf8')));
        offset = end;
    }
    return {frames, checkpoint: {offset, id: ''}};
}
`,
      'test_visible.mjs': P`
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {frame, readFrames} from './frames/reader.js';

test('读完整帧', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'frames-')), 'x.bin');
    fs.writeFileSync(file, frame({a: 1}));
    assert.deepEqual(readFrames(file).frames, [{a: 1}]);
});
`,
    },
    hidden: {
      'test_hidden.mjs': P`
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {frame, readFrames} from './frames/reader.js';
import {loadCheckpoint, saveCheckpoint} from './frames/checkpoint.js';

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'frames-hidden-'));
const write = (parts) => {
    const file = path.join(dir(), 'x.bin');
    for (const part of parts) fs.appendFileSync(file, part);
    return file;
};

test('半帧先忽略，补齐后继续；checkpoint 不重复', () => {
    const a = frame({a: 1});
    const b = frame({b: 2});
    const file = write([a, b.subarray(0, 9)]);
    const first = readFrames(file);
    assert.deepEqual(first.frames, [{a: 1}]);
    assert.equal(first.checkpoint.offset, a.length);
    fs.appendFileSync(file, b.subarray(9));
    const second = readFrames(file, {checkpoint: first.checkpoint});
    assert.deepEqual(second.frames, [{b: 2}]);
    assert.equal(second.checkpoint.offset, a.length + b.length);
    assert.match(second.checkpoint.id, /^[0-9a-f]{64}$/);
});

test('坏校验和报帧 offset', () => {
    const bad = frame({a: 1});
    bad[7] = 48;
    const file = write([bad]);
    assert.throws(() => readFrames(file), /0/);
});

test('limit 和逐页续读', () => {
    const file = write([frame({n: 1}), frame({n: 2}), frame({n: 3})]);
    const page = readFrames(file, {limit: 2});
    assert.deepEqual(page.frames, [{n: 1}, {n: 2}]);
    assert.deepEqual(readFrames(file, {checkpoint: page.checkpoint}).frames, [{n: 3}]);
});

test('别的文件的 checkpoint 不能套用', () => {
    const one = readFrames(write([frame({a: 1})]));
    const other = write([frame({b: 2})]);
    assert.throws(() => readFrames(other, {checkpoint: one.checkpoint}), /文件|checkpoint|id/i);
});

test('checkpoint 原子保存和严格校验', () => {
    const file = path.join(dir(), 'checkpoint.json');
    saveCheckpoint(file, {offset: 12, id: 'a'.repeat(64)});
    assert.deepEqual(loadCheckpoint(file), {offset: 12, id: 'a'.repeat(64)});
    fs.writeFileSync(file, JSON.stringify({offset: -1, id: 'a'.repeat(64)}));
    assert.throws(() => loadCheckpoint(file), /offset/);
});
`,
    },
    gold: {
      'frames/checkpoint.js': P`
import fs from 'node:fs';

export function saveCheckpoint(path, checkpoint) {
    const tmp = path + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(checkpoint));
    fs.renameSync(tmp, path);
}

export function loadCheckpoint(path) {
    const value = JSON.parse(fs.readFileSync(path, 'utf8'));
    if (!value || !Number.isSafeInteger(value.offset) || value.offset < 0) throw new Error('checkpoint offset 不合法');
    if (typeof value.id !== 'string' || !/^[0-9a-f]{64}$/.test(value.id)) throw new Error('checkpoint id 不合法');
    return value;
}
`,
      'frames/reader.js': P`
import fs from 'node:fs';
import crypto from 'node:crypto';

const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');

export function frame(value) {
    const payload = Buffer.from(JSON.stringify(value));
    const head = Buffer.alloc(4);
    head.writeUInt32BE(payload.length);
    return Buffer.concat([head, Buffer.from(sha(payload).slice(0, 16)), payload]);
}

function fileId(data) {
    if (data.length < 20) return '';
    const end = 20 + data.readUInt32BE(0);
    return end <= data.length ? sha(data.subarray(0, end)) : '';
}

export function readFrames(path, {checkpoint = null, limit = 100} = {}) {
    const data = fs.readFileSync(path);
    const id = fileId(data);
    if (checkpoint && checkpoint.id !== id) throw new Error('checkpoint 属于另一个文件');
    const frames = [];
    let offset = checkpoint ? checkpoint.offset : 0;
    if (offset > data.length) throw new Error('checkpoint 越界：' + offset);
    while (frames.length < limit && offset < data.length) {
        if (offset + 20 > data.length) break;
        const size = data.readUInt32BE(offset);
        const end = offset + 20 + size;
        if (end > data.length) break;
        const payload = data.subarray(offset + 20, end);
        if (sha(payload).slice(0, 16) !== data.toString('ascii', offset + 4, offset + 20)) throw new Error('帧 ' + offset + ' 校验和不对');
        frames.push(JSON.parse(data.toString('utf8', offset + 20, end)));
        offset = end;
    }
    return {frames, checkpoint: {offset, id}};
}
`,
    },
    visible: ['node', '--test', 'test_visible.mjs'],
    run: ['node', '--test', 'test_hidden.mjs'],
  },

  {
    name: 'persistent-task-queue',
    lang: 'js',
    holdout: true,
    issue: P`
实现可崩溃恢复的持久任务队列，taskqueue/queue.js。

new TaskQueue(path, {leaseMs=1000})。每次状态变化都要原子写临时文件再 rename；新实例从同一个 path 恢复。文件存在但 JSON / 结构坏了要抛 Error，不能静默清掉任务。
- add(id, payload, {runAfter=0, priority=0, maxAttempts=3})：同 id 幂等，返回 false 且不改变旧任务；新任务返回 true。priority 大者先出，其次 runAfter 早者，再其次入队序号。
- claim(now)：返回最早可跑的 ready 任务并把它变成 running，attempts 加 1、leaseUntil=now+leaseMs；没有返回 null。running 且 leaseUntil<=now 的租约到期：attempts 已达 maxAttempts 就 dead，否则重新 ready 排队。
- complete(id, attempt, result)：只有 running 且 attempt 等于当前 attempts 才有效，标记 done 并保存 result，返回 true；重复或过期 worker 的完成返回 false，不能覆盖新状态。
- fail(id, attempt, {now, retryAt, error})：同样校验 running + attempt。未达 maxAttempts 时 ready、runAfter=retryAt；达到则 dead。过期失败返回 false，不能把新 attempt 或 done 的任务改坏。
- stats() 返回 {ready, running, done, dead} 四种状态的数量。

例：add('a', {x:1}) 后 claim(0).attempts === 1；complete('a', 1, 'ok') 后 stats().done === 1。
`,
    files: {
      'package.json': P`
{"type":"module"}
`,
      'taskqueue/queue.js': P`
import fs from 'node:fs';

export class TaskQueue {
    constructor(path, {leaseMs = 1000} = {}) {
        this.path = path;
        this.leaseMs = leaseMs;
        this.jobs = new Map();
        this.seq = 0;
    }

    add(id, payload, {runAfter = 0, priority = 0, maxAttempts = 3} = {}) {
        if (this.jobs.has(id)) return false;
        this.jobs.set(id, {id, payload, runAfter, priority, maxAttempts, attempts: 0, state: 'ready', seq: this.seq++});
        return true;
    }

    claim(now) {
        const job = [...this.jobs.values()].filter((j) => j.state === 'ready' && j.runAfter <= now)
            .sort((a, b) => b.priority - a.priority || a.runAfter - b.runAfter || a.seq - b.seq)[0];
        if (!job) return null;
        job.state = 'running';
        job.attempts += 1;
        return structuredClone(job);
    }

    complete(id, attempt, result) {
        const job = this.jobs.get(id);
        if (!job || job.state !== 'running' || job.attempts !== attempt) return false;
        job.state = 'done';
        job.result = result;
        return true;
    }

    fail(id, attempt, {now, retryAt, error}) {
        const job = this.jobs.get(id);
        if (!job || job.state !== 'running' || job.attempts !== attempt) return false;
        job.state = job.attempts >= job.maxAttempts ? 'dead' : 'ready';
        job.runAfter = retryAt;
        return true;
    }

    stats() {
        const out = {ready: 0, running: 0, done: 0, dead: 0};
        for (const job of this.jobs.values()) out[job.state] += 1;
        return out;
    }
}
`,
      'test_visible.mjs': P`
import {test} from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {TaskQueue} from './taskqueue/queue.js';

test('add / claim / complete', () => {
    const q = new TaskQueue(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-')), 'q.json'));
    assert.equal(q.add('a', {x: 1}), true);
    assert.equal(q.claim(0).attempts, 1);
    assert.equal(q.complete('a', 1, 'ok'), true);
    assert.equal(q.stats().done, 1);
});
`,
    },
    hidden: {
      'test_hidden.mjs': P`
import {test} from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {TaskQueue} from './taskqueue/queue.js';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'queue-hidden-')), 'q.json');

test('同 id 幂等，排序是 priority / runAfter / seq', () => {
    const q = new TaskQueue(file());
    q.add('low', {}, {priority: 0});
    q.add('late-high', {}, {priority: 2, runAfter: 5});
    q.add('high', {}, {priority: 2});
    assert.equal(q.add('low', {changed: true}), false);
    assert.equal(q.claim(0).id, 'high');
    assert.equal(q.claim(0).id, 'low');
    assert.equal(q.claim(0), null);
    assert.equal(q.claim(5).id, 'late-high');
});

test('过期 worker 不能覆盖新的 attempt', () => {
    const q = new TaskQueue(file(), {leaseMs: 10});
    q.add('a', {});
    q.claim(0);
    assert.equal(q.claim(9), null);
    const second = q.claim(10);
    assert.equal(second.attempts, 2);
    assert.equal(q.complete('a', 1, 'old'), false);
    assert.equal(q.complete('a', 2, 'new'), true);
    assert.equal(q.fail('a', 2, {now: 11, retryAt: 12}), false);
});

test('租约和 maxAttempts', () => {
    const q = new TaskQueue(file(), {leaseMs: 5});
    q.add('a', {}, {maxAttempts: 2});
    q.claim(0);
    q.claim(5);
    assert.equal(q.claim(10), null);
    assert.equal(q.stats().dead, 1);
});

test('重开恢复 running / done / ready', () => {
    const path = file();
    const q = new TaskQueue(path, {leaseMs: 100});
    q.add('a', {});
    q.add('b', {});
    const a = q.claim(0);
    q.complete(a.id, a.attempts, 'done');
    q.claim(0);
    const restored = new TaskQueue(path, {leaseMs: 100});
    assert.equal(restored.stats().done, 1);
    assert.equal(restored.stats().running, 1);
    assert.equal(restored.claim(101).id, 'b');
});

test('坏文件不能静默清空', () => {
    const path = file();
    fs.writeFileSync(path, '{bad');
    assert.throws(() => new TaskQueue(path), /JSON|格式|queue/i);
});
`,
    },
    gold: {
      'taskqueue/queue.js': P`
import fs from 'node:fs';

export class TaskQueue {
    constructor(path, {leaseMs = 1000} = {}) {
        this.path = path;
        this.leaseMs = leaseMs;
        this.jobs = new Map();
        this.seq = 0;
        if (fs.existsSync(path)) {
            const data = JSON.parse(fs.readFileSync(path, 'utf8'));
            if (!data || !Array.isArray(data.jobs) || !Number.isSafeInteger(data.seq)) throw new Error('queue 格式不对');
            this.seq = data.seq;
            for (const job of data.jobs) this.jobs.set(job.id, job);
        }
    }

    save() {
        const tmp = this.path + '.' + process.pid + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify({seq: this.seq, jobs: [...this.jobs.values()]}));
        fs.renameSync(tmp, this.path);
    }

    add(id, payload, {runAfter = 0, priority = 0, maxAttempts = 3} = {}) {
        if (this.jobs.has(id)) return false;
        this.jobs.set(id, {id, payload, runAfter, priority, maxAttempts, attempts: 0, state: 'ready', seq: this.seq++});
        this.save();
        return true;
    }

    expire(now) {
        for (const job of this.jobs.values()) {
            if (job.state === 'running' && job.leaseUntil <= now) {
                if (job.attempts >= job.maxAttempts) job.state = 'dead';
                else job.state = 'ready';
            }
        }
    }

    claim(now) {
        this.expire(now);
        const job = [...this.jobs.values()].filter((j) => j.state === 'ready' && j.runAfter <= now)
            .sort((a, b) => b.priority - a.priority || a.runAfter - b.runAfter || a.seq - b.seq)[0];
        if (!job) {
            this.save();
            return null;
        }
        job.state = 'running';
        job.attempts += 1;
        job.leaseUntil = now + this.leaseMs;
        this.save();
        return structuredClone(job);
    }

    complete(id, attempt, result) {
        const job = this.jobs.get(id);
        if (!job || job.state !== 'running' || job.attempts !== attempt) return false;
        job.state = 'done';
        job.result = result;
        delete job.leaseUntil;
        this.save();
        return true;
    }

    fail(id, attempt, {now, retryAt, error}) {
        const job = this.jobs.get(id);
        if (!job || job.state !== 'running' || job.attempts !== attempt) return false;
        if (job.attempts >= job.maxAttempts) job.state = 'dead';
        else {
            job.state = 'ready';
            job.runAfter = retryAt;
            job.error = String(error || 'failed');
        }
        delete job.leaseUntil;
        this.save();
        return true;
    }

    stats() {
        this.expire(0);
        const out = {ready: 0, running: 0, done: 0, dead: 0};
        for (const job of this.jobs.values()) out[job.state] += 1;
        return out;
    }
}
`,
    },
    visible: ['node', '--test', 'test_visible.mjs'],
    run: ['node', '--test', 'test_hidden.mjs'],
  },
];
