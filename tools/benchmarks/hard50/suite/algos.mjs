// Hard 50 · 第一批：算法与数据结构语义（10 题）
// 每题都是一份带毛病的小仓库 + 一份看得见的测试（原始代码能过）+ 隐藏测试（原始代码过不了）。
// 难点不在写算法，在把 issue 里那些边界读全：相邻算不算重叠、过期条目占不占容量、环要不要报出来。
const P = String.raw;

export const tasks = [
  {
    name: 'interval-merge',
    lang: 'python',
    issue: P`
合并闭区间。每个区间是 (start, end, label)，start <= end，都是整数。

要求：
1. 相邻也算连在一起：前一个的 end 加 1 正好是后一个的 start，就合并（[1,2] 和 [3,4] 合成 [1,4]）。
2. 合并后 label 去重、按字典序排成 tuple；同一区间里有重复 label 只留一个。
3. 输入可能乱序、可能有完全重复的区间；空列表返回空列表。
4. 输出是 (start, end, labels) 的 list，按 start 升序。
5. 不要改传进来的列表。

例：
  merge([(5, 7, 'x'), (1, 4, 'y')]) == [(1, 7, ('x', 'y'))]
  merge([(1, 10, 'a'), (2, 3, 'b')]) == [(1, 10, ('a', 'b'))]
  merge([(1, 2, 'a'), (4, 5, 'b')]) == [(1, 2, ('a',)), (4, 5, ('b',))]
`,
    files: {
      'intervals.py': P`
def merge(intervals):
    if not intervals:
        return []
    ordered = sorted(intervals, key=lambda x: x[0])
    out = [[ordered[0][0], ordered[0][1], {ordered[0][2]}]]
    for start, end, label in ordered[1:]:
        if start <= out[-1][1]:
            out[-1][1] = max(out[-1][1], end)
            out[-1][2].add(label)
        else:
            out.append([start, end, {label}])
    return [(a, b, tuple(sorted(c))) for a, b, c in out]
`,
      'test_visible.py': P`
import unittest
from intervals import merge


class Visible(unittest.TestCase):
    def test_overlapping(self):
        self.assertEqual(merge([(1, 3, 'a'), (2, 4, 'b')]), [(1, 4, ('a', 'b'))])

    def test_empty(self):
        self.assertEqual(merge([]), [])

    def test_single(self):
        self.assertEqual(merge([(1, 1, 'a')]), [(1, 1, ('a',))])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from intervals import merge


class Hidden(unittest.TestCase):
    def test_touching_merges(self):
        self.assertEqual(merge([(1, 2, 'a'), (3, 4, 'b')]), [(1, 4, ('a', 'b'))])

    def test_touching_unsorted(self):
        self.assertEqual(merge([(5, 7, 'x'), (1, 4, 'y')]), [(1, 7, ('x', 'y'))])

    def test_gap_does_not_merge(self):
        self.assertEqual(merge([(1, 2, 'a'), (4, 5, 'b')]), [(1, 2, ('a',)), (4, 5, ('b',))])

    def test_nested_keeps_longest_end(self):
        self.assertEqual(merge([(1, 10, 'a'), (2, 3, 'b')]), [(1, 10, ('a', 'b'))])

    def test_labels_sorted_and_deduped(self):
        self.assertEqual(merge([(1, 5, 'b'), (2, 3, 'a'), (4, 4, 'a')]), [(1, 5, ('a', 'b'))])

    def test_input_not_mutated(self):
        src = [(1, 3, 'a'), (2, 4, 'b')]
        merge(src)
        self.assertEqual(src, [(1, 3, 'a'), (2, 4, 'b')])


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'intervals.py': P`
def merge(intervals):
    if not intervals:
        return []
    ordered = sorted(intervals, key=lambda x: x[0])
    out = [[ordered[0][0], ordered[0][1], {ordered[0][2]}]]
    for start, end, label in ordered[1:]:
        if start <= out[-1][1] + 1:
            out[-1][1] = max(out[-1][1], end)
            out[-1][2].add(label)
        else:
            out.append([start, end, {label}])
    return [(a, b, tuple(sorted(c))) for a, b, c in out]
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'topo-cycle-report',
    lang: 'python',
    issue: P`
拓扑排序，但要把环报出来而不是抛异常。

topo(nodes, edges) 返回 dict：{"order": [...], "cycle": [...]}。
- nodes 是字符串列表；edges 是 (a, b) 表示 a 必须在 b 前面。
- 同时有多个可选的节点时，永远先取字典序最小的那个（结果必须稳定）。
- 重复的边只算一次；边上出现 nodes 里没有的节点也算进图里。
- 有环时：order 是 Kahn 算法在卡住之前已经能输出的那些节点（按上面的规则），
  cycle 是剩下那些入度还大于 0 的节点，按字典序排。自环算环。
- 没有环时 cycle 是空列表，order 包含全部节点。

例：
  topo(['a', 'b', 'c'], [('a', 'b'), ('a', 'c')]) == {'order': ['a', 'b', 'c'], 'cycle': []}
  topo(['a', 'b'], [('a', 'b'), ('b', 'a')]) == {'order': [], 'cycle': ['a', 'b']}
`,
    files: {
      'topo.py': P`
def topo(nodes, edges):
    graph = {n: set() for n in nodes}
    indeg = {n: 0 for n in nodes}
    for a, b in edges:
        graph.setdefault(a, set())
        graph.setdefault(b, set())
        indeg.setdefault(a, 0)
        indeg.setdefault(b, 0)
        if b not in graph[a]:
            graph[a].add(b)
            indeg[b] += 1
    ready = [n for n in nodes if indeg[n] == 0]
    order = []
    while ready:
        n = ready.pop(0)
        order.append(n)
        for m in graph[n]:
            indeg[m] -= 1
            if indeg[m] == 0:
                ready.append(m)
    return {'order': order, 'cycle': []}
`,
      'test_visible.py': P`
import unittest
from topo import topo


class Visible(unittest.TestCase):
    def test_chain(self):
        self.assertEqual(topo(['a', 'b', 'c'], [('a', 'b'), ('b', 'c')]), {'order': ['a', 'b', 'c'], 'cycle': []})

    def test_empty(self):
        self.assertEqual(topo([], []), {'order': [], 'cycle': []})


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from topo import topo


class Hidden(unittest.TestCase):
    def test_stable_lexicographic(self):
        self.assertEqual(topo(['c', 'b', 'a'], []), {'order': ['a', 'b', 'c'], 'cycle': []})

    def test_lexicographic_among_ready(self):
        got = topo(['d', 'b', 'a', 'c'], [('a', 'd'), ('b', 'd'), ('c', 'd')])
        self.assertEqual(got['order'], ['a', 'b', 'c', 'd'])

    def test_two_node_cycle(self):
        self.assertEqual(topo(['a', 'b'], [('a', 'b'), ('b', 'a')]), {'order': [], 'cycle': ['a', 'b']})

    def test_partial_order_before_cycle(self):
        got = topo(['a', 'b', 'c'], [('a', 'b'), ('b', 'c'), ('c', 'b')])
        self.assertEqual(got['order'], ['a'])
        self.assertEqual(got['cycle'], ['b', 'c'])

    def test_self_loop(self):
        self.assertEqual(topo(['a', 'b'], [('a', 'a')]), {'order': ['b'], 'cycle': ['a']})

    def test_duplicate_edges(self):
        self.assertEqual(topo(['a', 'b'], [('a', 'b'), ('a', 'b')]), {'order': ['a', 'b'], 'cycle': []})

    def test_unknown_nodes_in_edges(self):
        got = topo(['a'], [('a', 'z')])
        self.assertEqual(got, {'order': ['a', 'z'], 'cycle': []})


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'topo.py': P`
import heapq


def topo(nodes, edges):
    graph = {n: set() for n in nodes}
    indeg = {n: 0 for n in nodes}
    for a, b in edges:
        graph.setdefault(a, set())
        graph.setdefault(b, set())
        indeg.setdefault(a, 0)
        indeg.setdefault(b, 0)
        if b not in graph[a]:
            graph[a].add(b)
            indeg[b] += 1
    ready = [n for n in indeg if indeg[n] == 0]
    heapq.heapify(ready)
    order = []
    while ready:
        n = heapq.heappop(ready)
        order.append(n)
        for m in sorted(graph[n]):
            indeg[m] -= 1
            if indeg[m] == 0:
                heapq.heappush(ready, m)
    cycle = sorted(n for n in indeg if indeg[n] > 0)
    return {'order': order, 'cycle': cycle}
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'lru-ttl',
    lang: 'python',
    issue: P`
带过期时间的 LRU 缓存。Cache(capacity, ttl, clock) 里 clock 是返回秒数的函数（测试会传假的）。

语义：
1. get(key)：没有或已过期都返回 None 并记一次 miss；过期条目要顺手删掉，不能留着占位。命中返回 value，记一次 hit，并把它变成最近使用。
2. put(key, value)：已存在且没过期 → 更新值、把过期时间重设为 clock() + ttl、变成最近使用，不算新条目。
   已存在但已过期 → 当成新的。容量满的时候先清掉所有过期条目，还满才淘汰最久没用的，evictions 加一。
3. peek(key)：看一眼值，不改变最近使用顺序，也不改 hits / misses。
4. stats() 返回 {"hits": int, "misses": int, "evictions": int, "size": int}，size 只数还活着的条目。
5. 过期条目不许占容量：capacity=2 时放两个过期的进去，再放一个新的，不能触发淘汰。

例（ttl=10）：
  c = Cache(2, 10, clock); c.put('a', 1); c.put('b', 2); clock.advance(11)
  c.put('c', 3)  → size 是 1，evictions 是 0
`,
    files: {
      'cache.py': P`
from collections import OrderedDict


class Cache:
    def __init__(self, capacity, ttl, clock):
        self.capacity = capacity
        self.ttl = ttl
        self.clock = clock
        self.data = OrderedDict()
        self.hits = 0
        self.misses = 0
        self.evictions = 0

    def get(self, key):
        if key not in self.data:
            self.misses += 1
            return None
        self.hits += 1
        value, _ = self.data.pop(key)
        self.data[key] = (value, self.clock() + self.ttl)
        return value

    def put(self, key, value):
        if key in self.data:
            self.data.pop(key)
            self.data[key] = (value, self.clock() + self.ttl)
            return
        if len(self.data) >= self.capacity:
            self.data.popitem(last=False)
            self.evictions += 1
        self.data[key] = (value, self.clock() + self.ttl)

    def peek(self, key):
        if key not in self.data:
            return None
        value, _ = self.data[key]
        self.data.move_to_end(key)
        return value

    def stats(self):
        return {'hits': self.hits, 'misses': self.misses, 'evictions': self.evictions, 'size': len(self.data)}
`,
      'test_visible.py': P`
import unittest
from cache import Cache


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now


class Visible(unittest.TestCase):
    def test_basic(self):
        c = Cache(2, 10, Clock())
        c.put('a', 1)
        self.assertEqual(c.get('a'), 1)
        self.assertEqual(c.stats()['hits'], 1)

    def test_evicts_lru(self):
        c = Cache(2, 10, Clock())
        c.put('a', 1)
        c.put('b', 2)
        c.put('c', 3)
        self.assertIsNone(c.get('a'))
        self.assertEqual(c.get('c'), 3)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from cache import Cache


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now

    def advance(self, s):
        self.now += s


class Hidden(unittest.TestCase):
    def test_expired_get_is_miss_and_removed(self):
        clock = Clock()
        c = Cache(2, 10, clock)
        c.put('a', 1)
        clock.advance(10)
        self.assertIsNone(c.get('a'))
        self.assertEqual(c.stats(), {'hits': 0, 'misses': 1, 'evictions': 0, 'size': 0})

    def test_expired_does_not_consume_capacity(self):
        clock = Clock()
        c = Cache(2, 10, clock)
        c.put('a', 1)
        c.put('b', 2)
        clock.advance(11)
        c.put('c', 3)
        self.assertEqual(c.stats()['evictions'], 0)
        self.assertEqual(c.stats()['size'], 1)
        self.assertEqual(c.get('c'), 3)

    def test_put_refreshes_ttl(self):
        clock = Clock()
        c = Cache(2, 10, clock)
        c.put('a', 1)
        clock.advance(8)
        c.put('a', 2)
        clock.advance(5)
        self.assertEqual(c.get('a'), 2)

    def test_peek_does_not_change_recency_or_stats(self):
        c = Cache(2, 10, Clock())
        c.put('a', 1)
        c.put('b', 2)
        self.assertEqual(c.peek('a'), 1)
        self.assertEqual(c.stats()['hits'], 0)
        c.put('c', 3)
        self.assertIsNone(c.get('a'))
        self.assertEqual(c.get('b'), 2)

    def test_get_moves_to_mru(self):
        c = Cache(2, 10, Clock())
        c.put('a', 1)
        c.put('b', 2)
        c.get('a')
        c.put('c', 3)
        self.assertIsNone(c.get('b'))
        self.assertEqual(c.get('a'), 1)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'cache.py': P`
from collections import OrderedDict


class Cache:
    def __init__(self, capacity, ttl, clock):
        self.capacity = capacity
        self.ttl = ttl
        self.clock = clock
        self.data = OrderedDict()
        self.hits = 0
        self.misses = 0
        self.evictions = 0

    def _expired(self, key):
        return self.data[key][1] <= self.clock()

    def _drop_expired(self):
        for key in [k for k in self.data if self._expired(k)]:
            del self.data[key]

    def get(self, key):
        if key not in self.data or self._expired(key):
            if key in self.data:
                del self.data[key]
            self.misses += 1
            return None
        value, _ = self.data.pop(key)
        self.data[key] = (value, self.clock() + self.ttl)
        self.hits += 1
        return value

    def put(self, key, value):
        if key in self.data:
            self.data.pop(key)
        else:
            self._drop_expired()
            if len(self.data) >= self.capacity:
                self.data.popitem(last=False)
                self.evictions += 1
        self.data[key] = (value, self.clock() + self.ttl)

    def peek(self, key):
        if key not in self.data or self._expired(key):
            return None
        return self.data[key][0]

    def stats(self):
        return {'hits': self.hits, 'misses': self.misses, 'evictions': self.evictions,
                'size': sum(1 for k in self.data if not self._expired(k))}
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'smooth-wrr',
    lang: 'python',
    issue: P`
平滑加权轮询（nginx 那套）。SmoothWRR(weights) 里 weights 是 {名字: 权重}。

next() 每次返回一个名字，规则：
1. 每个名字的 current 先加上自己的权重；
2. 取 current 最大的那个（一样大就取字典序最小的名字）；
3. 被选中的 current 减去所有正权重之和。
权重为 0 或负数的节点永远不选。总权重为 0 时 next() 抛 ValueError。
set_weight(name, weight) 可以在运行中改权重，从下一次 next() 开始生效。

权重 {"a": 5, "b": 1, "c": 1} 连取 7 次的序列必须正好是：
  a, a, b, a, c, a, a

例：
  w = SmoothWRR({'a': 1, 'b': 1}); [w.next(), w.next(), w.next()] == ['a', 'b', 'a']
`,
    files: {
      'wrr.py': P`
class SmoothWRR:
    def __init__(self, weights):
        self.weights = dict(weights)
        self.current = {name: 0 for name in weights}
        self.calls = 0

    def set_weight(self, name, weight):
        self.weights[name] = weight
        self.current.setdefault(name, 0)

    def next(self):
        total = sum(w for w in self.weights.values() if w > 0)
        if total == 0:
            raise ValueError('没有可用的节点')
        names = [n for n, w in self.weights.items() if w > 0]
        self.calls += 1
        return names[(self.calls - 1) % len(names)]
`,
      'test_visible.py': P`
import unittest
from wrr import SmoothWRR


class Visible(unittest.TestCase):
    def test_single(self):
        w = SmoothWRR({'a': 1})
        self.assertEqual([w.next() for _ in range(3)], ['a', 'a', 'a'])

    def test_zero_weight_never_picked(self):
        w = SmoothWRR({'a': 1, 'b': 0})
        self.assertEqual({w.next() for _ in range(6)}, {'a'})


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from wrr import SmoothWRR


class Hidden(unittest.TestCase):
    def test_exact_smooth_sequence(self):
        w = SmoothWRR({'a': 5, 'b': 1, 'c': 1})
        self.assertEqual([w.next() for _ in range(7)], ['a', 'a', 'b', 'a', 'c', 'a', 'a'])

    def test_equal_weights_alternate(self):
        w = SmoothWRR({'a': 1, 'b': 1})
        self.assertEqual([w.next() for _ in range(4)], ['a', 'b', 'a', 'b'])

    def test_tie_breaks_lexicographically(self):
        w = SmoothWRR({'b': 1, 'a': 1})
        self.assertEqual([w.next() for _ in range(4)], ['a', 'b', 'a', 'b'])

    def test_set_weight_takes_effect(self):
        w = SmoothWRR({'a': 1, 'b': 1})
        self.assertEqual([w.next(), w.next()], ['a', 'b'])
        w.set_weight('b', 3)
        got = [w.next() for _ in range(4)]
        self.assertEqual(got.count('b'), 3)

    def test_all_zero_raises(self):
        w = SmoothWRR({'a': 0, 'b': 0})
        with self.assertRaises(ValueError):
            w.next()


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'wrr.py': P`
class SmoothWRR:
    def __init__(self, weights):
        self.weights = dict(weights)
        self.current = {name: 0 for name in weights}

    def set_weight(self, name, weight):
        self.weights[name] = weight
        self.current.setdefault(name, 0)

    def next(self):
        total = sum(w for w in self.weights.values() if w > 0)
        if total == 0:
            raise ValueError('没有可用的节点')
        for name, weight in self.weights.items():
            if weight > 0:
                self.current[name] = self.current.get(name, 0) + weight
        best = None
        for name in sorted(self.weights):
            if self.weights[name] <= 0:
                continue
            if best is None or self.current[name] > self.current[best]:
                best = name
        self.current[best] -= total
        return best
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'bloom-sizing',
    lang: 'python',
    issue: P`
布隆过滤器，位数组大小和哈希个数要按公式算出来，不能拍脑袋。

Bloom(n, p)：n 是预期元素数，p 是目标误判率。
1. m = ceil(-n * ln(p) / (ln 2)^2)
2. k = max(1, round(m / n * ln 2))
3. 哈希：对元素 UTF-8 字节做 sha256；h1 = 前 8 字节的大端整数，h2 = 接下来 8 字节的大端整数，h2 必须是奇数（偶数就加 1）。
   第 i 个位置（i 从 0 到 k-1）是 (h1 + i * h2) % m。
4. add(item) 返回 True 表示这次真的新加了；已经可能在集合里返回 False。contains(item) 判存在。
5. 不能有假阴性：加过的元素一定 contains 为 True。
6. m 和 k 作为属性 m、k 暴露出来。

例：
  b = Bloom(1000, 0.01); b.m == 9586; b.k == 7
  b.add('x') is True; b.add('x') is False; 'x' in b is True
`,
    files: {
      'bloom.py': P`
import hashlib
import math


class Bloom:
    def __init__(self, n, p):
        self.n = n
        self.p = p
        self.m = n * 10
        self.k = 1
        self.bits = [False] * self.m

    def _index(self, item, i):
        digest = hashlib.sha256(item.encode('utf-8')).digest()
        h1 = int.from_bytes(digest[:8], 'big')
        return h1 % self.m

    def add(self, item):
        idx = self._index(item, 0)
        if self.bits[idx]:
            return False
        self.bits[idx] = True
        return True

    def __contains__(self, item):
        return self.bits[self._index(item, 0)]
`,
      'test_visible.py': P`
import unittest
from bloom import Bloom


class Visible(unittest.TestCase):
    def test_add_and_contains(self):
        b = Bloom(100, 0.01)
        self.assertTrue(b.add('alpha'))
        self.assertFalse(b.add('alpha'))
        self.assertIn('alpha', b)

    def test_missing(self):
        b = Bloom(100, 0.01)
        self.assertNotIn('nope', b)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import math
import unittest
from bloom import Bloom


class Hidden(unittest.TestCase):
    def test_sizing_formula(self):
        b = Bloom(1000, 0.01)
        self.assertEqual(b.m, 9586)
        self.assertEqual(b.k, 7)

    def test_sizing_another(self):
        b = Bloom(5000, 0.001)
        self.assertEqual(b.m, math.ceil(-5000 * math.log(0.001) / (math.log(2) ** 2)))
        self.assertEqual(b.k, max(1, round(b.m / 5000 * math.log(2))))

    def test_no_false_negatives(self):
        b = Bloom(500, 0.01)
        items = ['key-%d' % i for i in range(500)]
        for item in items:
            b.add(item)
        for item in items:
            self.assertIn(item, b)

    def test_false_positive_rate(self):
        b = Bloom(1000, 0.01)
        for i in range(1000):
            b.add('in-%d' % i)
        fp = sum(1 for i in range(2000) if ('out-%d' % i) in b)
        self.assertLess(fp / 2000, 0.02)

    def test_newly_added_flag(self):
        b = Bloom(100, 0.05)
        self.assertTrue(b.add('x'))
        self.assertFalse(b.add('x'))


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'bloom.py': P`
import hashlib
import math


class Bloom:
    def __init__(self, n, p):
        self.n = n
        self.p = p
        self.m = math.ceil(-n * math.log(p) / (math.log(2) ** 2))
        self.k = max(1, round(self.m / n * math.log(2)))
        self.bits = [False] * self.m

    def _hashes(self, item):
        digest = hashlib.sha256(item.encode('utf-8')).digest()
        h1 = int.from_bytes(digest[:8], 'big')
        h2 = int.from_bytes(digest[8:16], 'big')
        if h2 % 2 == 0:
            h2 += 1
        return h1, h2

    def add(self, item):
        h1, h2 = self._hashes(item)
        fresh = False
        for i in range(self.k):
            idx = (h1 + i * h2) % self.m
            if not self.bits[idx]:
                self.bits[idx] = True
                fresh = True
        return fresh

    def __contains__(self, item):
        h1, h2 = self._hashes(item)
        return all(self.bits[(h1 + i * h2) % self.m] for i in range(self.k))
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'consistent-hash',
    lang: 'python',
    issue: P`
一致性哈希环。Ring(nodes, vnodes=100)，每个节点在环上放 vnodes 个点：
  点的哈希 = md5((node + '#' + str(i)).encode()).hexdigest() 前 8 个十六进制字符当整数。
get(key) 用 md5(key.encode()).hexdigest() 前 8 个十六进制字符当整数，沿环顺时针找第一个 >= 它的点，越过末尾就回到开头。
add_node / remove_node 动态增删。环空的时候 get 抛 LookupError。

要求：
1. 同样的节点集合，不管构造顺序，get 的结果一样。
2. 加一个节点，被改判的 key 比例不超过 1/(n+1) 的 1.5 倍（n 是原来的节点数）。
3. 删掉一个节点，原来落在它上面的 key 会分给别的节点，不会丢。

例：
  r = Ring(['a', 'b', 'c']); r.get('user-1') 稳定返回同一个节点
`,
    files: {
      'ring.py': P`
import hashlib


def _h(text):
    return int(hashlib.md5(text.encode('utf-8')).hexdigest()[:8], 16)


class Ring:
    def __init__(self, nodes, vnodes=100):
        self.vnodes = vnodes
        self.nodes = list(nodes)

    def add_node(self, node):
        self.nodes.append(node)

    def remove_node(self, node):
        self.nodes.remove(node)

    def get(self, key):
        if not self.nodes:
            raise LookupError('环是空的')
        return self.nodes[_h(key) % len(self.nodes)]
`,
      'test_visible.py': P`
import unittest
from ring import Ring


class Visible(unittest.TestCase):
    def test_single_node(self):
        r = Ring(['a'])
        self.assertEqual({r.get('k%d' % i) for i in range(20)}, {'a'})

    def test_stable(self):
        r = Ring(['a', 'b', 'c'])
        self.assertEqual(r.get('user-1'), r.get('user-1'))


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from ring import Ring


class Hidden(unittest.TestCase):
    def test_empty_raises(self):
        with self.assertRaises(LookupError):
            Ring([]).get('x')

    def test_order_independent(self):
        keys = ['k%d' % i for i in range(300)]
        a = Ring(['a', 'b', 'c'])
        b = Ring(['c', 'a', 'b'])
        self.assertEqual([a.get(k) for k in keys], [b.get(k) for k in keys])

    def test_add_node_moves_bounded_share(self):
        keys = ['k%d' % i for i in range(2000)]
        r = Ring(['a', 'b', 'c', 'd'])
        before = {k: r.get(k) for k in keys}
        r.add_node('e')
        moved = sum(1 for k in keys if r.get(k) != before[k])
        self.assertLessEqual(moved / len(keys), (1 / 5) * 1.5)

    def test_remove_node_reassigns(self):
        keys = ['k%d' % i for i in range(500)]
        r = Ring(['a', 'b', 'c'])
        r.remove_node('b')
        for k in keys:
            self.assertIn(r.get(k), {'a', 'c'})

    def test_distribution_is_not_all_one_node(self):
        r = Ring(['a', 'b', 'c', 'd'])
        owners = {r.get('k%d' % i) for i in range(500)}
        self.assertGreaterEqual(len(owners), 3)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'ring.py': P`
import bisect
import hashlib


def _h(text):
    return int(hashlib.md5(text.encode('utf-8')).hexdigest()[:8], 16)


class Ring:
    def __init__(self, nodes, vnodes=100):
        self.vnodes = vnodes
        self.points = []
        self.keys = []
        self.owners = {}
        for node in nodes:
            self.add_node(node)

    def _build(self):
        self.points = sorted(self.owners)
        self.keys = sorted(self.owners)

    def add_node(self, node):
        for i in range(self.vnodes):
            self.owners[_h('%s#%d' % (node, i))] = node
        self._build()

    def remove_node(self, node):
        for i in range(self.vnodes):
            self.owners.pop(_h('%s#%d' % (node, i)), None)
        self._build()

    def get(self, key):
        if not self.keys:
            raise LookupError('环是空的')
        at = bisect.bisect_left(self.keys, _h(key))
        if at == len(self.keys):
            at = 0
        return self.owners[self.keys[at]]
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'stream-median',
    lang: 'python',
    issue: P`
数据流中位数。MedianStream 支持 add(x)、remove(x)、median()。

1. add 可以有重复值。
2. remove(x) 删掉一个 x；没有 x 抛 KeyError。
3. median() 空的时候抛 ValueError；奇数个返回中间那个；偶数个返回中间两个的平均值（float）。
4. 数值可以是负数、0、小数。
5. add / remove / median 都要能反复交错调用。

例：
  s = MedianStream(); s.add(1); s.add(2); s.median() == 1.5
  s.add(3); s.median() == 2
  s.remove(2); s.median() == 2.0
`,
    files: {
      'median.py': P`
import heapq


class MedianStream:
    def __init__(self):
        self.low = []
        self.high = []

    def add(self, x):
        heapq.heappush(self.low, -x)
        if len(self.low) - len(self.high) > 1:
            heapq.heappush(self.high, -heapq.heappop(self.low))
        if self.high and -self.low[0] > self.high[0]:
            a = -heapq.heappop(self.low)
            b = heapq.heappop(self.high)
            heapq.heappush(self.low, -b)
            heapq.heappush(self.high, a)

    def remove(self, x):
        raise KeyError(x)

    def median(self):
        if not self.low:
            raise ValueError('空的数据流没有中位数')
        return -self.low[0]
`,
      'test_visible.py': P`
import unittest
from median import MedianStream


class Visible(unittest.TestCase):
    def test_odd(self):
        s = MedianStream()
        for x in (1, 2, 3):
            s.add(x)
        self.assertEqual(s.median(), 2)

    def test_empty_raises(self):
        with self.assertRaises(ValueError):
            MedianStream().median()


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from median import MedianStream


class Hidden(unittest.TestCase):
    def test_even_average(self):
        s = MedianStream()
        s.add(1)
        s.add(2)
        self.assertEqual(s.median(), 1.5)

    def test_remove(self):
        s = MedianStream()
        for x in (1, 2, 3, 4):
            s.add(x)
        s.remove(2)
        self.assertEqual(s.median(), 3)

    def test_remove_missing(self):
        s = MedianStream()
        s.add(1)
        with self.assertRaises(KeyError):
            s.remove(9)

    def test_duplicates(self):
        s = MedianStream()
        for x in (5, 5, 5, 5):
            s.add(x)
        self.assertEqual(s.median(), 5)
        s.remove(5)
        self.assertEqual(s.median(), 5)

    def test_negative_and_float(self):
        s = MedianStream()
        for x in (-2.5, 0, 1.5):
            s.add(x)
        self.assertEqual(s.median(), 0)
        s.add(10)
        self.assertEqual(s.median(), 0.75)

    def test_interleaved(self):
        s = MedianStream()
        for x in (4, 1, 7, 3):
            s.add(x)
        self.assertEqual(s.median(), 3.5)
        s.remove(1)
        self.assertEqual(s.median(), 4)
        s.add(9)
        self.assertEqual(s.median(), 5.5)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'median.py': P`
import bisect


class MedianStream:
    def __init__(self):
        self.data = []

    def add(self, x):
        bisect.insort(self.data, x)

    def remove(self, x):
        at = bisect.bisect_left(self.data, x)
        if at >= len(self.data) or self.data[at] != x:
            raise KeyError(x)
        self.data.pop(at)

    def median(self):
        n = len(self.data)
        if n == 0:
            raise ValueError('空的数据流没有中位数')
        mid = n // 2
        if n % 2:
            return self.data[mid]
        return (self.data[mid - 1] + self.data[mid]) / 2
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'sliding-window-log',
    lang: 'python',
    issue: P`
滑动窗口限流。SlidingWindow(limit, window_seconds)，allow(now) 返回 (allowed, remaining, reset_at)。

1. 窗口是「最近 window_seconds 秒」：先把时间戳 <= now - window_seconds 的记录清掉（正好等于边界的算过期）。
2. 窗口里的请求数小于 limit 就放行，把 now 记进去；否则拒绝，且拒绝的这次不记录（不占额度）。
3. remaining 是这次调用之后窗口里还能放几个；被拒绝时是 0。
4. reset_at 是窗口里最早那条记录过期的时间（最早时间戳 + window_seconds）；窗口空的时候等于 now。
5. now 是浮点秒，可以往回走吗？不用管，测试只让它单调不减。

例（limit=2, window=10）：
  allow(0) -> (True, 1, 10.0)
  allow(1) -> (True, 0, 10.0)
  allow(2) -> (False, 0, 10.0)
  allow(10) -> (True, 1, 11.0)   # 0 那条正好过期
`,
    files: {
      'limiter.py': P`
import math


class SlidingWindow:
    def __init__(self, limit, window_seconds):
        self.limit = limit
        self.window = window_seconds
        self.hits = []

    def allow(self, now):
        bucket = math.floor(now / self.window)
        self.hits = [h for h in self.hits if math.floor(h / self.window) == bucket]
        if len(self.hits) < self.limit:
            self.hits.append(now)
            return True, self.limit - len(self.hits), (bucket + 1) * self.window
        return False, 0, (bucket + 1) * self.window
`,
      'test_visible.py': P`
import unittest
from limiter import SlidingWindow


class Visible(unittest.TestCase):
    def test_basic_limit(self):
        s = SlidingWindow(2, 10)
        self.assertTrue(s.allow(0)[0])
        self.assertTrue(s.allow(1)[0])
        self.assertFalse(s.allow(2)[0])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from limiter import SlidingWindow


class Hidden(unittest.TestCase):
    def test_remaining_and_reset(self):
        s = SlidingWindow(2, 10)
        self.assertEqual(s.allow(0), (True, 1, 10.0))
        self.assertEqual(s.allow(1), (True, 0, 10.0))
        self.assertEqual(s.allow(2), (False, 0, 10.0))

    def test_boundary_expires(self):
        s = SlidingWindow(2, 10)
        s.allow(0)
        s.allow(1)
        self.assertEqual(s.allow(10), (True, 0, 11))

    def test_denied_does_not_consume(self):
        s = SlidingWindow(1, 10)
        self.assertTrue(s.allow(5)[0])
        self.assertFalse(s.allow(6)[0])
        self.assertFalse(s.allow(7)[0])
        self.assertTrue(s.allow(15)[0])

    def test_empty_reset_is_now(self):
        s = SlidingWindow(3, 10)
        self.assertEqual(s.allow(4.5), (True, 2, 14.5))

    def test_sliding_not_fixed(self):
        s = SlidingWindow(1, 10)
        self.assertTrue(s.allow(9.5)[0])
        self.assertFalse(s.allow(10.0)[0])


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'limiter.py': P`
class SlidingWindow:
    def __init__(self, limit, window_seconds):
        self.limit = limit
        self.window = window_seconds
        self.hits = []

    def allow(self, now):
        cutoff = now - self.window
        self.hits = [h for h in self.hits if h > cutoff]
        if len(self.hits) < self.limit:
            self.hits.append(now)
            allowed = True
        else:
            allowed = False
        remaining = self.limit - len(self.hits)
        reset_at = (self.hits[0] + self.window) if self.hits else now
        return allowed, remaining, reset_at
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'token-bucket',
    lang: 'python',
    issue: P`
令牌桶。TokenBucket(rate, capacity, clock)：rate 是每秒补多少令牌，capacity 是桶容量，clock 返回浮点秒。
桶一开始是满的。allow(cost=1.0) 返回 (allowed, tokens_left)。

1. 每次调用先按 clock() 和上次时间补令牌：补 min(capacity, tokens + 间隔 * rate)。
2. 令牌够 cost 就扣掉、放行；不够就不扣、拒绝。tokens_left 是这次调用之后桶里的令牌数，四舍五入到 6 位小数。
3. 令牌是小数，不能截断成整数：rate=1、过了 0.5 秒就是 0.5 个。
4. cost > capacity 直接抛 ValueError（永远不可能放行）。
5. 时间戳往回走不用管，测试只让它单调不减。

例（rate=1, capacity=2）：
  allow() -> (True, 1.0)
  allow() -> (True, 0.0)
  allow() -> (False, 0.0)
`,
    files: {
      'bucket.py': P`
class TokenBucket:
    def __init__(self, rate, capacity, clock):
        self.rate = rate
        self.capacity = capacity
        self.clock = clock
        self.tokens = capacity
        self.last = clock()

    def allow(self, cost=1.0):
        if cost > self.capacity:
            raise ValueError('一次要的比桶还大')
        now = self.clock()
        elapsed = now - self.last
        self.last = now
        self.tokens = min(self.capacity, self.tokens + int(elapsed) * self.rate)
        if self.tokens >= cost:
            self.tokens = int(self.tokens - cost)
            return True, float(self.tokens)
        return False, float(self.tokens)
`,
      'test_visible.py': P`
import unittest
from bucket import TokenBucket


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now


class Visible(unittest.TestCase):
    def test_burst_then_deny(self):
        b = TokenBucket(1, 2, Clock())
        self.assertEqual(b.allow(), (True, 1.0))
        self.assertEqual(b.allow(), (True, 0.0))
        self.assertEqual(b.allow(), (False, 0.0))


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from bucket import TokenBucket


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now

    def advance(self, s):
        self.now += s


class Hidden(unittest.TestCase):
    def test_fractional_refill(self):
        clock = Clock()
        b = TokenBucket(1, 2, clock)
        b.allow()
        b.allow()
        clock.advance(0.5)
        self.assertEqual(b.allow(), (False, 0.5))

    def test_fractional_accumulates(self):
        clock = Clock()
        b = TokenBucket(1, 2, clock)
        b.allow()
        b.allow()
        clock.advance(1.5)
        self.assertEqual(b.allow(), (True, 0.5))

    def test_cap(self):
        clock = Clock()
        b = TokenBucket(1, 2, clock)
        b.allow()
        b.allow()
        clock.advance(100)
        self.assertEqual(b.allow(), (True, 1.0))

    def test_cost_over_capacity(self):
        b = TokenBucket(1, 2, Clock())
        with self.assertRaises(ValueError):
            b.allow(3)

    def test_cost_float(self):
        clock = Clock()
        b = TokenBucket(2, 5, clock)
        self.assertEqual(b.allow(2.5), (True, 2.5))
        clock.advance(0.2)
        self.assertEqual(b.allow(3), (False, 2.9))


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'bucket.py': P`
class TokenBucket:
    def __init__(self, rate, capacity, clock):
        self.rate = rate
        self.capacity = capacity
        self.clock = clock
        self.tokens = float(capacity)
        self.last = clock()

    def allow(self, cost=1.0):
        if cost > self.capacity:
            raise ValueError('一次要的比桶还大')
        now = self.clock()
        self.tokens = min(self.capacity, self.tokens + max(0.0, now - self.last) * self.rate)
        self.last = now
        if self.tokens >= cost:
            self.tokens -= cost
            return True, round(self.tokens, 6)
        return False, round(self.tokens, 6)
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'rollback-dsu',
    lang: 'python',
    issue: P`
可回滚的并查集。RollbackDSU(n)：元素是 0 到 n-1。

1. find(x) 返回根；**不要做路径压缩**（压缩会让回滚回不去）。
2. union(a, b) 按大小合并（小的挂到大的下面），合并成功返回 True，本来就在一起返回 False。
3. snapshot() 返回一个不透明的 token（整数），rollback(token) 把状态恢复到那一刻：父子关系、每个集合的大小、components 数量都要回去。
4. 可以连续 snapshot 多次，再依次回滚；回滚到一个更早的 token 之后，后面的 token 就作废了（不用支持再回到它）。
5. components 属性是当前集合个数。

例：
  d = RollbackDSU(3); s = d.snapshot(); d.union(0, 1); d.components == 2
  d.rollback(s); d.components == 3; d.find(0) == 0
`,
    files: {
      'dsu.py': P`
class RollbackDSU:
    def __init__(self, n):
        self.parent = list(range(n))
        self.size = [1] * n
        self.components = n
        self.history = []

    def find(self, x):
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra == rb:
            return False
        if self.size[ra] < self.size[rb]:
            ra, rb = rb, ra
        self.parent[rb] = ra
        self.size[ra] += self.size[rb]
        self.components -= 1
        self.history.append(('union', ra, rb))
        return True

    def snapshot(self):
        return len(self.history)

    def rollback(self, token):
        while len(self.history) > token:
            _, ra, rb = self.history.pop()
            self.parent[rb] = rb
`,
      'test_visible.py': P`
import unittest
from dsu import RollbackDSU


class Visible(unittest.TestCase):
    def test_union_and_find(self):
        d = RollbackDSU(3)
        self.assertTrue(d.union(0, 1))
        self.assertEqual(d.find(0), d.find(1))
        self.assertFalse(d.union(1, 0))

    def test_components(self):
        d = RollbackDSU(4)
        d.union(0, 1)
        d.union(2, 3)
        self.assertEqual(d.components, 2)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from dsu import RollbackDSU


class Hidden(unittest.TestCase):
    def test_rollback_restores_parent(self):
        d = RollbackDSU(3)
        s = d.snapshot()
        d.union(0, 1)
        self.assertEqual(d.components, 2)
        d.rollback(s)
        self.assertEqual(d.components, 3)
        self.assertEqual(d.find(0), 0)
        self.assertEqual(d.find(1), 1)

    def test_rollback_restores_size(self):
        d = RollbackDSU(4)
        s = d.snapshot()
        d.union(0, 1)
        d.union(1, 2)
        d.rollback(s)
        self.assertTrue(d.union(3, 0))
        self.assertEqual(d.find(3), d.find(0))

    def test_multiple_snapshots(self):
        d = RollbackDSU(4)
        s1 = d.snapshot()
        d.union(0, 1)
        s2 = d.snapshot()
        d.union(2, 3)
        self.assertEqual(d.components, 2)
        d.rollback(s2)
        self.assertEqual(d.components, 3)
        d.rollback(s1)
        self.assertEqual(d.components, 4)

    def test_rollback_to_earlier_invalidates_later(self):
        d = RollbackDSU(3)
        s1 = d.snapshot()
        d.union(0, 1)
        d.rollback(s1)
        d.union(1, 2)
        self.assertEqual(d.components, 2)
        self.assertEqual(d.find(1), d.find(2))

    def test_find_does_not_compress(self):
        d = RollbackDSU(3)
        s = d.snapshot()
        d.union(0, 1)
        d.union(1, 2)
        d.find(2)
        d.rollback(s)
        self.assertEqual(d.parent, [0, 1, 2])


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'dsu.py': P`
class RollbackDSU:
    def __init__(self, n):
        self.parent = list(range(n))
        self.size = [1] * n
        self.components = n
        self.history = []

    def find(self, x):
        while self.parent[x] != x:
            x = self.parent[x]
        return x

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra == rb:
            return False
        if self.size[ra] < self.size[rb]:
            ra, rb = rb, ra
        self.parent[rb] = ra
        self.size[ra] += self.size[rb]
        self.components -= 1
        self.history.append((ra, rb, self.size[rb]))
        return True

    def snapshot(self):
        return len(self.history)

    def rollback(self, token):
        while len(self.history) > token:
            ra, rb, rb_size = self.history.pop()
            self.parent[rb] = rb
            self.size[ra] -= rb_size
            self.components += 1
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },
];
