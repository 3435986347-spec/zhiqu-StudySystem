// Hard 50 · 硬题第二批（4 道）：限流服务、依赖求解、指标暴露、ETL 命令行。
// 共同点：不是「实现一个函数」，而是几个文件 + 持久化 / 回溯 / 精确输出格式 / 端到端退出码。
const P = String.raw;

export const tasks = [
  {
    name: 'cluster-limiter',
    lang: 'python',
    issue: P`
实现一个多租户限流服务，limiter/policy.py、limiter/store.py、limiter/service.py。

Service(config, clock, path=None)：
- config = {"tenants": {"a": {"rate": 1, "capacity": 2}}, "global": {"rate": 10, "capacity": 20}}。
- allow(tenant, cost=1)：租户桶和全局限流桶**都要**有足够令牌才放行，放行时两边同时扣。
  任意一边不够就拒绝，且两边都不扣（不能出现「全局拒了但租户被扣了」）。
- 令牌桶是小数：按 clock() 的间隔补 min(capacity, tokens + 间隔 * rate)；时间倒退按 0 处理。
- 未知租户抛 KeyError；cost > 任一 capacity 抛 ValueError。
- path 不为 None 时，每次 allow 之后把状态原子地写进这个 JSON 文件（先写临时文件再 rename）；
  Service 构造时如果文件存在就恢复状态；文件坏了（不是合法 JSON / 字段不对）就当空状态开始，不抛异常。
- stats() 返回 {"global": tokens, "tenants": {name: tokens}}，都保留 6 位小数。

要求：随机 2000 次 allow 和内存模型一致；20 次「全局拒但租户够」的情况下租户令牌不能被扣；
持久化往返后继续 allow 的结果和不重启一致；20000 次 allow（path=None）在 2 秒内跑完。

例：
  s = Service({'tenants': {'a': {'rate': 1, 'capacity': 1}}, 'global': {'rate': 1, 'capacity': 10}}, clock)
  s.allow('a') is True; s.allow('a') is False
`,
    files: {
      'limiter/__init__.py': P`
from .service import Service
`,
      'limiter/policy.py': P`
class Bucket:
    def __init__(self, rate, capacity):
        self.rate = rate
        self.capacity = capacity
        self.tokens = capacity
        self.last = None

    def refill(self, now):
        if self.last is None:
            self.last = now
            return
        elapsed = max(0, now - self.last)
        self.tokens = min(self.capacity, self.tokens + elapsed * self.rate)
        self.last = now
`,
      'limiter/store.py': P`
import json


def save(path, state):
    with open(path, 'w', encoding='utf-8') as fh:
        json.dump(state, fh)


def load(path):
    with open(path, encoding='utf-8') as fh:
        return json.load(fh)
`,
      'limiter/service.py': P`
from .policy import Bucket
from .store import load, save


class Service:
    def __init__(self, config, clock, path=None):
        self.clock = clock
        self.path = path
        self.global_bucket = Bucket(config['global']['rate'], config['global']['capacity'])
        self.buckets = {name: Bucket(spec['rate'], spec['capacity'])
                        for name, spec in config['tenants'].items()}

    def allow(self, tenant, cost=1):
        bucket = self.buckets[tenant]
        now = self.clock()
        bucket.refill(now)
        self.global_bucket.refill(now)
        if bucket.tokens >= cost and self.global_bucket.tokens >= cost:
            bucket.tokens -= cost
            self.global_bucket.tokens -= cost
            return True
        return False

    def stats(self):
        return {'global': round(self.global_bucket.tokens, 6),
                'tenants': {name: round(b.tokens, 6) for name, b in self.buckets.items()}}
`,
      'test_visible.py': P`
import unittest
from limiter import Service


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now


class Visible(unittest.TestCase):
    def test_burst(self):
        s = Service({'tenants': {'a': {'rate': 1, 'capacity': 1}},
                     'global': {'rate': 1, 'capacity': 10}}, Clock())
        self.assertTrue(s.allow('a'))
        self.assertFalse(s.allow('a'))

    def test_refill(self):
        clock = Clock()
        s = Service({'tenants': {'a': {'rate': 1, 'capacity': 1}},
                     'global': {'rate': 1, 'capacity': 10}}, clock)
        s.allow('a')
        clock.now = 1
        self.assertTrue(s.allow('a'))


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import json
import os
import random
import tempfile
import time
import unittest
from limiter import Service


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now


def config():
    return {'tenants': {'a': {'rate': 1, 'capacity': 2}, 'b': {'rate': 2, 'capacity': 3}},
            'global': {'rate': 5, 'capacity': 10}}


class Hidden(unittest.TestCase):
    def test_atomic_on_global_deny(self):
        clock = Clock()
        s = Service({'tenants': {'a': {'rate': 0, 'capacity': 5}},
                     'global': {'rate': 0, 'capacity': 2}}, clock)
        self.assertTrue(s.allow('a'))
        self.assertTrue(s.allow('a'))
        self.assertFalse(s.allow('a'))
        self.assertEqual(s.stats()['tenants']['a'], 3.0)

    def test_unknown_and_cost(self):
        s = Service(config(), Clock())
        with self.assertRaises(KeyError):
            s.allow('nope')
        with self.assertRaises(ValueError):
            s.allow('a', 99)

    def test_clock_backwards(self):
        clock = Clock()
        s = Service({'tenants': {'a': {'rate': 1, 'capacity': 2}},
                     'global': {'rate': 1, 'capacity': 5}}, clock)
        s.allow('a')
        clock.now = -100
        self.assertTrue(s.allow('a'))

    def test_persistence(self):
        path = os.path.join(tempfile.mkdtemp(), 'state.json')
        clock = Clock()
        first = Service(config(), clock, path)
        first.allow('a')
        first.allow('b')
        second = Service(config(), clock, path)
        self.assertEqual(second.stats(), first.stats())
        clock.now = 0.5
        self.assertEqual(second.allow('a'), first.allow('a'))

    def test_corrupt_file(self):
        path = os.path.join(tempfile.mkdtemp(), 'state.json')
        with open(path, 'w', encoding='utf-8') as fh:
            fh.write('{not json')
        s = Service(config(), Clock(), path)
        self.assertTrue(s.allow('a'))

    def test_random_against_model(self):
        rng = random.Random(21)
        clock = Clock()
        s = Service(config(), clock)
        model = {'a': [2.0, 0.0], 'b': [3.0, 0.0]}
        global_model = [10.0, 0.0]
        for _ in range(2000):
            clock.now += rng.choice([0, 0.1, 0.25, 1.0])
            tenant = rng.choice(['a', 'b'])
            for state, rate, cap in ((model[tenant], 1 if tenant == 'a' else 2,
                                      2 if tenant == 'a' else 3), (global_model, 5, 10)):
                elapsed = max(0, clock.now - state[1])
                state[0] = min(cap, state[0] + elapsed * rate)
                state[1] = clock.now
            cost = 1
            expected = model[tenant][0] >= cost and global_model[0] >= cost
            self.assertEqual(s.allow(tenant, cost), expected)
            if expected:
                model[tenant][0] -= cost
                global_model[0] -= cost

    def test_performance(self):
        s = Service(config(), Clock())
        start = time.time()
        for i in range(20000):
            s.allow('a' if i % 2 else 'b')
        self.assertLess(time.time() - start, 2.0)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'limiter/policy.py': P`
class Bucket:
    def __init__(self, rate, capacity):
        self.rate = rate
        self.capacity = capacity
        self.tokens = float(capacity)
        self.last = None

    def refill(self, now):
        if self.last is None:
            self.last = now
            return
        elapsed = max(0.0, now - self.last)
        self.tokens = min(float(self.capacity), self.tokens + elapsed * self.rate)
        self.last = now

    def dump(self):
        return {'tokens': self.tokens, 'last': self.last}

    def restore(self, data):
        self.tokens = float(data['tokens'])
        self.last = data.get('last')
`,
      'limiter/store.py': P`
import json
import os


def save(path, state):
    tmp = '%s.%d.tmp' % (path, os.getpid())
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(state, fh)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def load(path):
    try:
        with open(path, encoding='utf-8') as fh:
            data = json.load(fh)
        if not isinstance(data, dict) or 'global' not in data or 'tenants' not in data:
            return None
        return data
    except (OSError, ValueError):
        return None
`,
      'limiter/service.py': P`
from .policy import Bucket
from .store import load, save


class Service:
    def __init__(self, config, clock, path=None):
        self.clock = clock
        self.path = path
        self.config = config
        self.global_bucket = Bucket(config['global']['rate'], config['global']['capacity'])
        self.buckets = {name: Bucket(spec['rate'], spec['capacity'])
                        for name, spec in config['tenants'].items()}
        if path:
            state = load(path)
            if state:
                try:
                    self.global_bucket.restore(state['global'])
                    for name, bucket in self.buckets.items():
                        bucket.restore(state['tenants'][name])
                except (KeyError, TypeError, ValueError):
                    self.global_bucket = Bucket(config['global']['rate'], config['global']['capacity'])
                    self.buckets = {n: Bucket(s['rate'], s['capacity'])
                                    for n, s in config['tenants'].items()}

    def _persist(self):
        if not self.path:
            return
        save(self.path, {'global': self.global_bucket.dump(),
                         'tenants': {name: b.dump() for name, b in self.buckets.items()}})

    def allow(self, tenant, cost=1):
        if tenant not in self.buckets:
            raise KeyError(tenant)
        bucket = self.buckets[tenant]
        if cost > bucket.capacity or cost > self.global_bucket.capacity:
            raise ValueError('cost 超过桶容量')
        now = self.clock()
        bucket.refill(now)
        self.global_bucket.refill(now)
        allowed = bucket.tokens >= cost and self.global_bucket.tokens >= cost
        if allowed:
            bucket.tokens -= cost
            self.global_bucket.tokens -= cost
        self._persist()
        return allowed

    def stats(self):
        return {'global': round(self.global_bucket.tokens, 6),
                'tenants': {name: round(b.tokens, 6) for name, b in self.buckets.items()}}
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'dep-resolver',
    lang: 'python',
    issue: P`
实现一个会回溯的依赖求解器，resolver/version.py 和 resolver/solver.py。

version.satisfies(version, spec)：
- spec 支持 '1.2.3'（精确）、'>=1.0.0'、'<2.0.0'、'>=1.0.0 <2.0.0'（空格是 AND）、'^1.2.3'、'~1.2.3'。
- 版本是三段数字，比较按数值。

solver.resolve(root, index)：
- root 是 {包名: 版本范围}；index 是 {包名: {版本: {"deps": {包名: 范围}}}}。
- 每个包只能选一个版本；选中之后它的 deps 也要满足。
- 优先选满足当前所有约束的**最高**版本；选错了要能回退（回溯），不能一条路走到黑。
- 已经选过的包被再次约束时，只检查当前选中的版本是否满足新范围。
- 无解抛 ResolutionError，异常的 package 属性是有冲突的包名（选最先无法满足的那个）。
- 循环依赖是合法的（只要版本能对上）。

要求：随机 200 个小依赖图，结果和暴力枚举（测试里自带）一致；没有解的时候必须抛 ResolutionError。

例：
  index = {'a': {'2.0.0': {'deps': {'c': '^2.0.0'}}, '1.0.0': {'deps': {'c': '^1.0.0'}}},
           'c': {'1.0.0': {}, '2.0.0': {}}}
  resolve({'a': '^1.0.0'}, index) == {'a': '1.0.0', 'c': '1.0.0'}
`,
    files: {
      'resolver/__init__.py': P`
from .solver import ResolutionError, resolve
`,
      'resolver/version.py': P`
def parse(text):
    return tuple(int(x) for x in text.split('.'))


def satisfies(version, spec):
    for token in spec.split():
        if token.startswith('>='):
            if not parse(version) >= parse(token[2:]):
                return False
        elif token.startswith('<'):
            if not parse(version) < parse(token[1:]):
                return False
        elif token.startswith('^'):
            base = parse(token[1:])
            if not parse(version) >= base or parse(version)[0] != base[0]:
                return False
        elif token.startswith('~'):
            base = parse(token[1:])
            if not parse(version) >= base or parse(version)[:2] != base[:2]:
                return False
        elif token != version:
            return False
    return True
`,
      'resolver/solver.py': P`
from .version import satisfies


class ResolutionError(Exception):
    def __init__(self, package):
        super().__init__('无法满足：%s' % package)
        self.package = package


def resolve(root, index):
    chosen = {}
    for name, spec in root.items():
        versions = [v for v in index.get(name, {}) if satisfies(v, spec)]
        if not versions:
            raise ResolutionError(name)
        chosen[name] = sorted(versions)[-1]
    return chosen
`,
      'test_visible.py': P`
import unittest
from resolver import resolve


class Visible(unittest.TestCase):
    def test_simple(self):
        index = {'a': {'1.0.0': {'deps': {}}, '1.1.0': {'deps': {}}}}
        self.assertEqual(resolve({'a': '^1.0.0'}, index), {'a': '1.1.0'})

    def test_exact(self):
        index = {'a': {'1.0.0': {'deps': {}}}}
        self.assertEqual(resolve({'a': '1.0.0'}, index), {'a': '1.0.0'})


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import itertools
import random
import unittest
from resolver import ResolutionError, resolve


def brute(root, index):
    names = sorted(index)
    def rec(i, chosen):
        if i == len(names):
            for name, spec in root.items():
                if name not in chosen:
                    return False
                if not __import__('resolver.version', fromlist=['satisfies']).satisfies(chosen[name], spec):
                    return False
            reachable = set(root)
            stack = list(root)
            while stack:
                name = stack.pop()
                for dep in index.get(name, {}).get(chosen[name], {}).get('deps', {}):
                    if dep not in reachable:
                        reachable.add(dep)
                        stack.append(dep)
            for name in reachable:
                if name not in chosen:
                    return False
                for dep, spec in index.get(name, {}).get(chosen[name], {}).get('deps', {}).items():
                    if dep not in chosen:
                        return False
                    if not __import__('resolver.version', fromlist=['satisfies']).satisfies(chosen[dep], spec):
                        return False
            return True
        name = names[i]
        for version in sorted(index[name], reverse=True):
            chosen[name] = version
            if rec(i + 1, chosen):
                return True
            del chosen[name]
        return False
    return rec(0, {})


class Hidden(unittest.TestCase):
    def test_backtracking(self):
        index = {
            'a': {'2.0.0': {'deps': {'c': '^2.0.0'}}, '1.0.0': {'deps': {'c': '^1.0.0'}}},
            'c': {'1.0.0': {}, '2.0.0': {}},
        }
        self.assertEqual(resolve({'a': '^1.0.0'}, index), {'a': '1.0.0', 'c': '1.0.0'})

    def test_highest_preferred(self):
        index = {'a': {'1.0.0': {}, '1.5.0': {}, '2.0.0': {}}}
        self.assertEqual(resolve({'a': '^1.0.0'}, index)['a'], '1.5.0')

    def test_conflict(self):
        index = {
            'a': {'1.0.0': {'deps': {'c': '^1.0.0'}}},
            'b': {'1.0.0': {'deps': {'c': '^2.0.0'}}},
            'c': {'1.0.0': {}, '2.0.0': {}},
        }
        with self.assertRaises(ResolutionError) as ctx:
            resolve({'a': '^1.0.0', 'b': '^1.0.0'}, index)
        self.assertIn(ctx.exception.package, {'a', 'b', 'c'})

    def test_cycle(self):
        index = {'a': {'1.0.0': {'deps': {'b': '^1.0.0'}}},
                 'b': {'1.0.0': {'deps': {'a': '^1.0.0'}}}}
        self.assertEqual(resolve({'a': '^1.0.0'}, index), {'a': '1.0.0', 'b': '1.0.0'})

    def test_random_against_brute(self):
        rng = random.Random(4)
        names = ['a', 'b', 'c', 'd']
        for case in range(200):
            index = {}
            for name in names:
                index[name] = {}
                for version in ('1.0.0', '1.1.0', '2.0.0'):
                    deps = {}
                    for other in names:
                        if other != name and rng.random() < 0.25:
                            deps[other] = rng.choice(['^1.0.0', '^2.0.0', '>=1.0.0 <2.0.0'])
                    index[name][version] = {'deps': deps}
            root = {name: rng.choice(['^1.0.0', '^2.0.0', '>=1.0.0'])
                    for name in names if rng.random() < 0.6}
            if not root:
                root = {'a': '^1.0.0'}
            expected = brute(root, index)
            try:
                got = resolve(root, index)
            except ResolutionError:
                self.assertFalse(expected, 'case %d' % case)
            else:
                self.assertTrue(expected, 'case %d' % case)
                for name, spec in root.items():
                    self.assertTrue(__import__('resolver.version', fromlist=['satisfies']).satisfies(got[name], spec))
                for name, version in got.items():
                    for dep, spec in index[name][version].get('deps', {}).items():
                        self.assertIn(dep, got, 'case %d' % case)
                        self.assertTrue(__import__('resolver.version', fromlist=['satisfies']).satisfies(got[dep], spec))


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'resolver/version.py': P`
def parse(text):
    parts = text.split('.')
    while len(parts) < 3:
        parts.append('0')
    return tuple(int(x) for x in parts[:3])


def _upper(base, op):
    major, minor, patch = base
    if op == '^':
        if major:
            return (major + 1, 0, 0)
        if minor:
            return (0, minor + 1, 0)
        return (0, 0, patch + 1)
    return (major, minor + 1, 0)


def satisfies(version, spec):
    v = parse(version)
    for token in spec.split():
        if token.startswith('>='):
            if not v >= parse(token[2:]):
                return False
        elif token.startswith('<='):
            if not v <= parse(token[2:]):
                return False
        elif token.startswith('>'):
            if not v > parse(token[1:]):
                return False
        elif token.startswith('<'):
            if not v < parse(token[1:]):
                return False
        elif token.startswith('^') or token.startswith('~'):
            base = parse(token[1:])
            if not v >= base or not v < _upper(base, token[0]):
                return False
        elif token.startswith('='):
            if v != parse(token[1:]):
                return False
        elif v != parse(token):
            return False
    return True
`,
      'resolver/solver.py': P`
from .version import satisfies


class ResolutionError(Exception):
    def __init__(self, package):
        super().__init__('无法满足：%s' % package)
        self.package = package


def resolve(root, index):
    constraints = {name: [spec] for name, spec in root.items()}
    chosen = {}

    def candidates(name):
        versions = [v for v in index.get(name, {}) if all(satisfies(v, s) for s in constraints.get(name, []))]
        return sorted(versions, key=lambda v: tuple(int(x) for x in v.split('.')), reverse=True)

    def solve(pending):
        if not pending:
            return True
        name = min(pending)
        rest = pending - {name}
        for version in candidates(name):
            chosen[name] = version
            added = []
            ok = True
            for dep, spec in index.get(name, {}).get(version, {}).get('deps', {}).items():
                if dep in chosen:
                    if not satisfies(chosen[dep], spec):
                        ok = False
                        break
                    continue
                constraints.setdefault(dep, []).append(spec)
                added.append(dep)
                if dep not in index:
                    ok = False
                    break
            if ok and solve(rest | set(added)):
                return True
            for dep in added:
                constraints[dep].pop()
                if not constraints[dep]:
                    del constraints[dep]
            del chosen[name]
        return False

    if not solve(set(root)):
        for name in sorted(root):
            if not candidates(name):
                raise ResolutionError(name)
        raise ResolutionError(sorted(root)[0])
    return dict(chosen)
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'metrics-exposition',
    lang: 'python',
    issue: P`
实现一个最小的指标注册表和 Prometheus 文本暴露格式，metrics/registry.py、metrics/exposition.py。

Registry(cardinality_limit=100)：
- counter(name, **labels) -> Counter，inc(value=1)。
- gauge(name, **labels) -> Gauge，set(value)。
- histogram(name, buckets=(0.1, 1, 10), **labels) -> Histogram，observe(value)。
- 同一组 (name, labels) 返回同一个对象；标签顺序不影响身份。
- 每个指标最多 cardinality_limit 个序列；超了就淘汰**最久没被访问**的那个（访问 = 取对象或写入）。
- exposition() 返回 Prometheus 文本格式，按指标名排序，同名序列按标签字典序排序：
    # TYPE http_requests_total counter
    http_requests_total{method="get",path="/"} 3
    # TYPE temp gauge
    temp 21.5
    # TYPE latency_seconds histogram
    latency_seconds_bucket{le="0.1"} 1
    latency_seconds_bucket{le="1"} 2
    latency_seconds_bucket{le="+Inf"} 3
    latency_seconds_sum 1.7
    latency_seconds_count 3
- 标签值要转义：反斜杠 -> \\，双引号 -> \"，换行 -> \n。
- 数字：整数原样，浮点用最短表示（Python repr 的 1.0 要输出 1）；+Inf 桶的 le 是字符串 "+Inf"。
- 直方图的桶是累计计数；observe 超过最大桶只进 +Inf。

例：
  r = Registry(); r.counter('c', a='x').inc(2); r.counter('c', a='y').inc()
  exposition() 里两行 c{a="x"} 2 / c{a="y"} 1
`,
    files: {
      'metrics/__init__.py': P`
from .registry import Registry
`,
      'metrics/registry.py': P`
from .exposition import render


class Counter:
    def __init__(self):
        self.value = 0

    def inc(self, value=1):
        self.value += value


class Gauge:
    def __init__(self):
        self.value = 0

    def set(self, value):
        self.value = value


class Registry:
    def __init__(self, cardinality_limit=100):
        self.limit = cardinality_limit
        self.series = {}

    def counter(self, name, **labels):
        key = (name, tuple(sorted(labels.items())))
        if key not in self.series:
            self.series[key] = Counter()
        return self.series[key]

    def gauge(self, name, **labels):
        key = (name, tuple(sorted(labels.items())))
        if key not in self.series:
            self.series[key] = Gauge()
        return self.series[key]

    def histogram(self, name, buckets=(0.1, 1, 10), **labels):
        raise NotImplementedError

    def exposition(self):
        return render(self.series)
`,
      'metrics/exposition.py': P`
def render(series):
    lines = []
    for (name, labels), obj in series.items():
        text = ','.join('%s="%s"' % (k, v) for k, v in labels)
        lines.append('%s{%s} %s' % (name, text, obj.value) if text else '%s %s' % (name, obj.value))
    return '\n'.join(lines) + '\n'
`,
      'test_visible.py': P`
import unittest
from metrics import Registry


class Visible(unittest.TestCase):
    def test_counter(self):
        r = Registry()
        r.counter('c').inc(2)
        self.assertIn('c 2', r.exposition())

    def test_labels(self):
        r = Registry()
        r.counter('c', a='x').inc()
        self.assertIn('c{a="x"} 1', r.exposition())


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from metrics import Registry


class Hidden(unittest.TestCase):
    def test_exact_text(self):
        r = Registry()
        r.counter('http_requests_total', method='get', path='/').inc(3)
        r.gauge('temp').set(21.5)
        got = r.exposition()
        self.assertEqual(got, '# TYPE http_requests_total counter\n'
                              'http_requests_total{method="get",path="/"} 3\n'
                              '# TYPE temp gauge\n'
                              'temp 21.5\n')

    def test_histogram(self):
        r = Registry()
        h = r.histogram('latency_seconds', buckets=(0.1, 1, 10))
        for v in (0.05, 0.5, 5, 50):
            h.observe(v)
        got = r.exposition()
        self.assertIn('latency_seconds_bucket{le="0.1"} 1', got)
        self.assertIn('latency_seconds_bucket{le="1"} 2', got)
        self.assertIn('latency_seconds_bucket{le="10"} 3', got)
        self.assertIn('latency_seconds_bucket{le="+Inf"} 4', got)
        self.assertIn('latency_seconds_sum 55.55', got)
        self.assertIn('latency_seconds_count 4', got)

    def test_label_escaping(self):
        r = Registry()
        r.counter('c', path='a"b\\c\nd').inc()
        self.assertIn('c{path="a\\"b\\\\c\\nd"} 1', r.exposition())

    def test_same_series(self):
        r = Registry()
        a = r.counter('c', x='1', y='2')
        b = r.counter('c', y='2', x='1')
        a.inc(2)
        b.inc(3)
        self.assertIn('c{x="1",y="2"} 5', r.exposition())

    def test_cardinality_eviction(self):
        r = Registry(cardinality_limit=2)
        r.counter('c', k='1').inc()
        r.counter('c', k='2').inc()
        r.counter('c', k='1').inc()
        r.counter('c', k='3').inc()
        got = r.exposition()
        self.assertNotIn('k="2"', got)
        self.assertIn('k="1"', got)
        self.assertIn('k="3"', got)

    def test_float_format(self):
        r = Registry()
        r.gauge('g').set(1.0)
        self.assertIn('g 1\n', r.exposition())


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'metrics/exposition.py': P`
def escape(value):
    return str(value).replace('\\', '\\\\').replace('"', '\\"').replace('\n', '\\n')


def number(value):
    if isinstance(value, float):
        value = round(value, 10)
        if value.is_integer():
            return str(int(value))
        return repr(value)
    return str(value)


def render(series):
    names = sorted({name for name, _ in series})
    lines = []
    for name in names:
        kinds = {obj.kind for (n, _), obj in series.items() if n == name}
        kind = sorted(kinds)[0]
        lines.append('# TYPE %s %s' % (name, kind))
        rows = [((n, labels), obj) for (n, labels), obj in series.items() if n == name]
        rows.sort(key=lambda item: item[0][1])
        for (_, labels), obj in rows:
            tags = ','.join('%s="%s"' % (k, escape(v)) for k, v in labels)
            if obj.kind == 'histogram':
                for bound in obj.buckets:
                    lines.append('%s_bucket{%sle="%s"} %d' % (name, tags + ',' if tags else '', number(bound), obj.counts[bound]))
                lines.append('%s_bucket{%sle="+Inf"} %d' % (name, tags + ',' if tags else '', obj.count))
                lines.append('%s_sum%s %s' % (name, '{%s}' % tags if tags else '', number(obj.total)))
                lines.append('%s_count%s %d' % (name, '{%s}' % tags if tags else '', obj.count))
            else:
                lines.append('%s{%s} %s' % (name, tags, number(obj.value)) if tags
                             else '%s %s' % (name, number(obj.value)))
    return '\n'.join(lines) + '\n'
`,
      'metrics/registry.py': P`
from collections import OrderedDict

from .exposition import render


class Counter:
    kind = 'counter'

    def __init__(self):
        self.value = 0

    def inc(self, value=1):
        self.value += value


class Gauge:
    kind = 'gauge'

    def __init__(self):
        self.value = 0

    def set(self, value):
        self.value = value


class Histogram:
    kind = 'histogram'

    def __init__(self, buckets):
        self.buckets = sorted(buckets)
        self.counts = {b: 0 for b in self.buckets}
        self.count = 0
        self.total = 0.0

    def observe(self, value):
        self.count += 1
        self.total += value
        for bound in self.buckets:
            if value <= bound:
                self.counts[bound] += 1


class Registry:
    def __init__(self, cardinality_limit=100):
        self.limit = cardinality_limit
        self.series = OrderedDict()

    def _touch(self, key):
        self.series.move_to_end(key)
        while len(self.series) > self.limit:
            self.series.popitem(last=False)

    def _get(self, key, factory):
        if key in self.series:
            self.series.move_to_end(key)
            return self.series[key]
        obj = factory()
        self.series[key] = obj
        self._touch(key)
        return obj

    def counter(self, name, **labels):
        return self._get((name, tuple(sorted(labels.items()))), Counter)

    def gauge(self, name, **labels):
        return self._get((name, tuple(sorted(labels.items()))), Gauge)

    def histogram(self, name, buckets=(0.1, 1, 10), **labels):
        return self._get((name, tuple(sorted(labels.items()))), lambda: Histogram(buckets))

    def exposition(self):
        return render(self.series)
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'csv-etl-cli',
    lang: 'python',
    issue: P`
实现一个 CSV 清洗命令行，etl/reader.py、etl/rules.py、etl/pipeline.py，入口 cli.py。

运行：python3 cli.py input.csv
- 第一行是表头；字段用逗号分隔，支持双引号字段（含逗号和 "" 转义）、CRLF。
- 规则（etl/rules.py）：id 必须是正整数；email 必须含 @，处理后转小写；created 必须是 YYYY-MM-DD；
  name 不能为空。id 重复时保留第一次出现的行，后面的算 duplicate。
- 输出 JSON（stdout）：{"ok": 有效行数, "duplicates": 重复行数,
  "rejected": [{"line": 行号, "reason": "..."}]}。行号从 1 开始，表头是第 1 行，数据从第 2 行开始。
  rejected 按行号升序；reason 只要非空字符串，不要求固定文案。
- 文件不存在 / 表头缺列：stderr 打一行错误，退出码 2；有被拒绝的行退出码 1；全部有效退出码 0。
- 不允许把整个文件读进来再 split(',') —— 带引号的逗号必须正确解析。

要求：随机 500 行（含引号、CRLF、重复 id、坏日期）跑完，ok + duplicates + len(rejected) 等于数据行数；
退出码和 rejected 对应。

例：
  python3 cli.py good.csv → 退出码 0，stdout 是 {"ok": N, "duplicates": 0, "rejected": []}
`,
    files: {
      'etl/__init__.py': P`
from .pipeline import run
`,
      'etl/reader.py': P`
def read_csv(text):
    rows = []
    for line in text.splitlines():
        if line:
            rows.append(line.split(','))
    return rows
`,
      'etl/rules.py': P`
import re


def check(row):
    return None
`,
      'etl/pipeline.py': P`
from .reader import read_csv
from .rules import check


def run(path):
    with open(path, encoding='utf-8') as fh:
        rows = read_csv(fh.read())
    header = rows[0]
    good = []
    rejected = []
    for i, row in enumerate(rows[1:], start=2):
        reason = check(dict(zip(header, row)))
        if reason:
            rejected.append({'line': i, 'reason': reason})
        else:
            good.append(dict(zip(header, row)))
    return {'ok': len(good), 'duplicates': 0, 'rejected': rejected}
`,
      'cli.py': P`
import json
import sys

from etl import run


def main():
    if len(sys.argv) != 2:
        print('用法：cli.py <csv>', file=sys.stderr)
        return 2
    try:
        report = run(sys.argv[1])
    except OSError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    print(json.dumps(report, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == '__main__':
    sys.exit(main())
`,
      'test_visible.py': P`
import json
import os
import subprocess
import sys
import tempfile
import unittest


class Visible(unittest.TestCase):
    def test_good_file(self):
        path = os.path.join(tempfile.mkdtemp(), 'in.csv')
        with open(path, 'w', encoding='utf-8') as fh:
            fh.write('id,name,email,created\n1,Ada,ada@x.com,2026-01-02\n')
        proc = subprocess.run([sys.executable, 'cli.py', path], capture_output=True, text=True)
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(json.loads(proc.stdout)['ok'], 1)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import json
import os
import random
import subprocess
import sys
import tempfile
import unittest

HEADER = 'id,name,email,created'


def write(rows):
    path = os.path.join(tempfile.mkdtemp(), 'in.csv')
    with open(path, 'w', encoding='utf-8', newline='') as fh:
        fh.write(HEADER + '\r\n')
        for row in rows:
            fh.write(row + '\r\n')
    return path


def call(path):
    return subprocess.run([sys.executable, 'cli.py', path], capture_output=True, text=True)


class Hidden(unittest.TestCase):
    def test_quoted_comma_and_escape(self):
        path = write(['1,"Ada, Lovelace",ada@x.com,2026-01-02', '2,"Bob ""B""",bob@x.com,2026-01-03'])
        proc = call(path)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(json.loads(proc.stdout)['ok'], 2)

    def test_rejections_and_exit_code(self):
        path = write(['1,Ada,ada@x.com,2026-01-02', 'x,Bob,bob@x.com,2026-01-03',
                      '2,,c@x.com,2026-01-04', '3,Cid,cid@x.com,2026-13-01'])
        proc = call(path)
        self.assertEqual(proc.returncode, 1)
        report = json.loads(proc.stdout)
        self.assertEqual(report['ok'], 1)
        self.assertEqual([r['line'] for r in report['rejected']], [3, 4, 5])
        for item in report['rejected']:
            self.assertTrue(item['reason'])

    def test_duplicates_keep_first(self):
        path = write(['1,Ada,ada@x.com,2026-01-02', '1,Ada2,ada2@x.com,2026-01-03'])
        report = json.loads(call(path).stdout)
        self.assertEqual(report['ok'], 1)
        self.assertEqual(report['duplicates'], 1)

    def test_email_lowercased(self):
        path = write(['1,Ada,ADA@X.COM,2026-01-02'])
        report = json.loads(call(path).stdout)
        self.assertEqual(report['ok'], 1)

    def test_missing_file(self):
        proc = call('/nonexistent/nope.csv')
        self.assertEqual(proc.returncode, 2)
        self.assertTrue(proc.stderr.strip())

    def test_missing_column(self):
        path = os.path.join(tempfile.mkdtemp(), 'bad.csv')
        with open(path, 'w', encoding='utf-8') as fh:
            fh.write('id,name\n1,Ada\n')
        proc = call(path)
        self.assertEqual(proc.returncode, 2)
        self.assertTrue(proc.stderr.strip())

    def test_random_rows_accounting(self):
        rng = random.Random(31)
        rows = []
        expected_bad = 0
        for i in range(500):
            kind = rng.random()
            rid = str(i + 1)
            if kind < 0.1:
                rid = 'x'
                expected_bad += 1
            name = '' if kind > 0.9 else 'n%d' % i
            if kind > 0.9:
                expected_bad += 1
            email = ('e%d@x.com' % i) if kind < 0.8 else 'bad'
            if kind >= 0.8 and kind <= 0.9:
                expected_bad += 1
            created = '2026-01-02' if kind < 0.85 else '2026-99-99'
            if kind >= 0.85 and kind <= 0.9:
                expected_bad += 1
            rows.append('%s,%s,%s,%s' % (rid, name, email, created))
        path = write(rows)
        report = json.loads(call(path).stdout)
        self.assertEqual(report['ok'] + report['duplicates'] + len(report['rejected']), 500)
        self.assertGreaterEqual(len(report['rejected']), 1)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'etl/reader.py': P`
def read_csv(text):
    rows = []
    row = []
    field = ''
    quoted = False
    i = 0
    while i < len(text):
        ch = text[i]
        if quoted:
            if ch == '"':
                if i + 1 < len(text) and text[i + 1] == '"':
                    field += '"'
                    i += 2
                    continue
                quoted = False
                i += 1
                continue
            field += ch
            i += 1
            continue
        if ch == '"' and field == '':
            quoted = True
            i += 1
            continue
        if ch == ',':
            row.append(field)
            field = ''
            i += 1
            continue
        if ch in '\r\n':
            row.append(field)
            rows.append(row)
            row, field = [], ''
            if ch == '\r' and i + 1 < len(text) and text[i + 1] == '\n':
                i += 2
            else:
                i += 1
            continue
        field += ch
        i += 1
    if field != '' or row:
        row.append(field)
        rows.append(row)
    return rows
`,
      'etl/rules.py': P`
import datetime
import re

DATE = re.compile(r'^\d{4}-\d{2}-\d{2}$')


def _date_ok(text):
    if not DATE.match(text or ''):
        return False
    try:
        datetime.date.fromisoformat(text)
    except ValueError:
        return False
    return True


def check(row):
    try:
        rid = int(row.get('id', ''))
        if rid <= 0:
            return 'id 必须是正整数'
    except (TypeError, ValueError):
        return 'id 不是整数'
    if not (row.get('name') or '').strip():
        return 'name 不能为空'
    email = (row.get('email') or '').strip()
    if '@' not in email:
        return 'email 不合法'
    if not _date_ok((row.get('created') or '').strip()):
        return 'created 不是合法日期'
    return None


def normalize(row):
    out = dict(row)
    out['email'] = row['email'].strip().lower()
    out['name'] = row['name'].strip()
    return out
`,
      'etl/pipeline.py': P`
from .reader import read_csv
from .rules import check, normalize

REQUIRED = ['id', 'name', 'email', 'created']


def run(path):
    with open(path, encoding='utf-8') as fh:
        rows = read_csv(fh.read())
    if not rows:
        raise ValueError('空文件')
    header = rows[0]
    missing = [c for c in REQUIRED if c not in header]
    if missing:
        raise ValueError('缺列：%s' % ','.join(missing))
    good = []
    rejected = []
    duplicates = 0
    seen = set()
    for line, row in enumerate(rows[1:], start=2):
        record = dict(zip(header, row))
        reason = check(record)
        if reason:
            rejected.append({'line': line, 'reason': reason})
            continue
        key = int(record['id'])
        if key in seen:
            duplicates += 1
            continue
        seen.add(key)
        good.append(normalize(record))
    return {'ok': len(good), 'duplicates': duplicates, 'rejected': rejected}
`,
      'cli.py': P`
import json
import sys

from etl import run


def main():
    if len(sys.argv) != 2:
        print('用法：cli.py <csv>', file=sys.stderr)
        return 2
    try:
        report = run(sys.argv[1])
    except (OSError, ValueError) as exc:
        print(str(exc), file=sys.stderr)
        return 2
    print(json.dumps(report, ensure_ascii=False, sort_keys=True))
    return 1 if report['rejected'] else 0


if __name__ == '__main__':
    sys.exit(main())
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },
];
