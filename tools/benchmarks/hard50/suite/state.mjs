// Hard 50 · 第四批：状态机、协议与并发语义（10 题）
// 这批考的是「状态什么时候该变」：半开只放一个探针、补偿要倒着来、幂等键换了载荷就是冲突、
// 租约过期以后老持有人的令牌必须作废。
const P = String.raw;

export const tasks = [
  {
    name: 'retry-backoff',
    lang: 'python',
    issue: P`
指数退避。plan(attempts, base=0.5, factor=2, cap=30, rng=None, full_jitter=True) 返回每次重试前等多久。

1. 第 i 次重试（i 从 0 开始）的原始间隔 = min(cap, base * factor ** i)。
2. full_jitter=True 时实际间隔 = rng() * 原始间隔；rng 不给就用 random.random。结果四舍五入到 6 位小数。
3. full_jitter=False 时直接用原始间隔。
4. 返回值长度是 attempts - 1（最后一次尝试失败后不再等）。
5. attempts < 1 抛 ValueError。

例：
  plan(1) == []
  plan(3, base=0.5, rng=lambda: 0.5) == [0.25, 0.5]
  plan(4, base=1, factor=10, cap=5, rng=lambda: 1.0) == [1, 5, 5]
`,
    files: {
      'backoff.py': P`
def plan(attempts, base=0.5, factor=2, cap=30, rng=None, full_jitter=True):
    out = []
    for i in range(attempts - 1):
        out.append(base * factor ** i)
    return out
`,
      'test_visible.py': P`
import unittest
from backoff import plan


class Visible(unittest.TestCase):
    def test_single_attempt(self):
        self.assertEqual(plan(1), [])

    def test_growth(self):
        self.assertEqual(plan(3, base=1, factor=2, rng=lambda: 1.0), [1, 2])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from backoff import plan


class Hidden(unittest.TestCase):
    def test_jitter(self):
        self.assertEqual(plan(3, base=0.5, rng=lambda: 0.5), [0.25, 0.5])

    def test_cap(self):
        self.assertEqual(plan(4, base=1, factor=10, cap=5, rng=lambda: 1.0), [1, 5, 5])

    def test_no_jitter(self):
        self.assertEqual(plan(3, base=1, factor=3, full_jitter=False), [1, 3])

    def test_rounding(self):
        self.assertEqual(plan(2, base=1, rng=lambda: 0.123456789), [0.123457])

    def test_bad_attempts(self):
        with self.assertRaises(ValueError):
            plan(0)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'backoff.py': P`
import random


def plan(attempts, base=0.5, factor=2, cap=30, rng=None, full_jitter=True):
    if attempts < 1:
        raise ValueError('attempts 至少是 1')
    rand = rng or random.random
    out = []
    for i in range(attempts - 1):
        raw = min(cap, base * factor ** i)
        out.append(round(rand() * raw, 6) if full_jitter else raw)
    return out
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'circuit-breaker',
    lang: 'python',
    issue: P`
熔断器。CircuitBreaker(failure_threshold, window_seconds, open_seconds, clock)。

- call(fn)：成功就返回结果；失败（抛异常）把异常继续往外抛，但先记账。
- closed：统计窗口 window_seconds 内的失败次数，达到 failure_threshold 就进入 open，直到 now + open_seconds；成功一次清空失败记录。
- open：call 直接抛 CircuitOpen，不执行 fn。
- open 到期后进入 half_open：只允许一个探针进去；探针成功 → closed 并清空失败记录；探针失败 → 重新 open 一个完整周期。
- half_open 时如果已经有一个探针在跑，再来的 call 抛 CircuitOpen。
- state 属性返回 'closed' / 'open' / 'half_open'。

例：
  b = CircuitBreaker(2, 60, 30, clock)
  b.call(fail); b.call(fail)  → state == 'open'
  b.call(ok)                  → 抛 CircuitOpen
`,
    files: {
      'breaker.py': P`
class CircuitOpen(Exception):
    pass


class CircuitBreaker:
    def __init__(self, failure_threshold, window_seconds, open_seconds, clock):
        self.threshold = failure_threshold
        self.window = window_seconds
        self.open_seconds = open_seconds
        self.clock = clock
        self.failures = 0
        self.opened_at = None

    @property
    def state(self):
        return 'open' if self.opened_at is not None else 'closed'

    def call(self, fn):
        if self.opened_at is not None:
            if self.clock() - self.opened_at < self.open_seconds:
                raise CircuitOpen('熔断了')
            self.opened_at = None
        try:
            result = fn()
        except Exception:
            self.failures += 1
            if self.failures >= self.threshold:
                self.opened_at = self.clock()
            raise
        return result
`,
      'test_visible.py': P`
import unittest
from breaker import CircuitBreaker, CircuitOpen


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now


class Visible(unittest.TestCase):
    def test_opens(self):
        b = CircuitBreaker(2, 60, 30, Clock())
        for _ in range(2):
            with self.assertRaises(ValueError):
                b.call(lambda: (_ for _ in ()).throw(ValueError('x')))
        self.assertEqual(b.state, 'open')
        with self.assertRaises(CircuitOpen):
            b.call(lambda: 1)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from breaker import CircuitBreaker, CircuitOpen


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now

    def advance(self, s):
        self.now += s


def boom():
    raise ValueError('x')


class Hidden(unittest.TestCase):
    def test_window_expiry(self):
        clock = Clock()
        b = CircuitBreaker(2, 10, 30, clock)
        with self.assertRaises(ValueError):
            b.call(boom)
        clock.advance(11)
        with self.assertRaises(ValueError):
            b.call(boom)
        self.assertEqual(b.state, 'closed')

    def test_half_open_single_probe(self):
        clock = Clock()
        b = CircuitBreaker(1, 60, 10, clock)
        with self.assertRaises(ValueError):
            b.call(boom)
        clock.advance(10)
        self.assertEqual(b.state, 'half_open')
        seen = []

        def probe():
            try:
                b.call(lambda: 'inner')
            except CircuitOpen:
                seen.append('blocked')
            return 'ok'

        self.assertEqual(b.call(probe), 'ok')
        self.assertEqual(seen, ['blocked'])
        self.assertEqual(b.state, 'closed')

    def test_probe_success_closes(self):
        clock = Clock()
        b = CircuitBreaker(1, 60, 10, clock)
        with self.assertRaises(ValueError):
            b.call(boom)
        clock.advance(10)
        self.assertEqual(b.call(lambda: 'ok'), 'ok')
        self.assertEqual(b.state, 'closed')

    def test_probe_failure_reopens(self):
        clock = Clock()
        b = CircuitBreaker(1, 60, 10, clock)
        with self.assertRaises(ValueError):
            b.call(boom)
        clock.advance(10)
        with self.assertRaises(ValueError):
            b.call(boom)
        self.assertEqual(b.state, 'open')
        clock.advance(9)
        with self.assertRaises(CircuitOpen):
            b.call(lambda: 'ok')

    def test_success_resets_failures(self):
        clock = Clock()
        b = CircuitBreaker(2, 60, 10, clock)
        with self.assertRaises(ValueError):
            b.call(boom)
        b.call(lambda: 'ok')
        with self.assertRaises(ValueError):
            b.call(boom)
        self.assertEqual(b.state, 'closed')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'breaker.py': P`
class CircuitOpen(Exception):
    pass


class CircuitBreaker:
    def __init__(self, failure_threshold, window_seconds, open_seconds, clock):
        self.threshold = failure_threshold
        self.window = window_seconds
        self.open_seconds = open_seconds
        self.clock = clock
        self.failures = []
        self.opened_at = None
        self.probe = False

    @property
    def state(self):
        if self.opened_at is None:
            return 'closed'
        return 'half_open' if self.clock() - self.opened_at >= self.open_seconds else 'open'

    def call(self, fn):
        now = self.clock()
        if self.opened_at is not None:
            if now - self.opened_at < self.open_seconds:
                raise CircuitOpen('熔断了')
            if self.probe:
                raise CircuitOpen('已经有探针在跑')
            self.probe = True
        try:
            result = fn()
        except Exception:
            if self.probe:
                self.probe = False
                self.opened_at = now
            else:
                self.failures = [t for t in self.failures if now - t <= self.window]
                self.failures.append(now)
                if len(self.failures) >= self.threshold:
                    self.opened_at = now
            raise
        if self.probe:
            self.probe = False
            self.opened_at = None
            self.failures = []
        else:
            self.failures = []
        return result
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'saga-compensation',
    lang: 'python',
    issue: P`
Saga。run_saga(steps, max_attempts=2)，steps 是 [{"name", "action", "compensate"}...]。

1. 按顺序执行 action()；某一步抛异常就重试，最多 max_attempts 次。
2. 还是失败，就按**倒序**对已经成功的步骤调用 compensate()；compensated 记的是**尝试补偿过**的步骤，
   补偿本身失败也照样记进去（错误另外放在 errors 里）。
3. 补偿自己抛异常时记下来继续补偿别的，不要中断。
4. 失败的这一步不补偿（它没成功）。
5. 返回 {"ok": bool, "completed": [名字...], "failed": 名字或 None,
        "compensated": [名字...], "errors": [{"step", "phase", "error"}...]}。
6. 全部成功时 failed 是 None，compensated 和 errors 都是空列表。

例：
  steps = [a, b, c]；b 一直失败 → completed == ['a']，compensated == ['a']，failed == 'b'
`,
    files: {
      'saga.py': P`
def run_saga(steps, max_attempts=2):
    completed = []
    done_steps = []
    for step in steps:
        try:
            step['action']()
        except Exception as exc:
            return {'ok': False, 'completed': completed, 'failed': step['name'],
                    'compensated': [], 'errors': [{'step': step['name'], 'phase': 'action', 'error': str(exc)}]}
        completed.append(step['name'])
        done_steps.append(step)
    return {'ok': True, 'completed': completed, 'failed': None, 'compensated': [], 'errors': []}
`,
      'test_visible.py': P`
import unittest
from saga import run_saga


class Visible(unittest.TestCase):
    def test_all_ok(self):
        got = run_saga([{'name': 'a', 'action': lambda: None, 'compensate': lambda: None}])
        self.assertTrue(got['ok'])
        self.assertEqual(got['completed'], ['a'])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from saga import run_saga


class Hidden(unittest.TestCase):
    def test_retry_then_success(self):
        calls = []

        def flaky():
            calls.append(1)
            if len(calls) < 2:
                raise ValueError('第一次失败')

        got = run_saga([{'name': 'a', 'action': flaky, 'compensate': lambda: None}], max_attempts=2)
        self.assertTrue(got['ok'])
        self.assertEqual(len(calls), 2)

    def test_compensates_reverse(self):
        order = []

        def fail():
            raise ValueError('坏了')

        steps = [
            {'name': 'a', 'action': lambda: order.append('a'), 'compensate': lambda: order.append('undo-a')},
            {'name': 'b', 'action': lambda: order.append('b'), 'compensate': lambda: order.append('undo-b')},
            {'name': 'c', 'action': fail, 'compensate': lambda: order.append('undo-c')},
        ]
        got = run_saga(steps, max_attempts=1)
        self.assertEqual(got['completed'], ['a', 'b'])
        self.assertEqual(got['failed'], 'c')
        self.assertEqual(got['compensated'], ['b', 'a'])
        self.assertEqual(order, ['a', 'b', 'undo-b', 'undo-a'])

    def test_compensation_error_collected(self):
        def bad_undo():
            raise RuntimeError('补偿也坏了')

        steps = [
            {'name': 'a', 'action': lambda: None, 'compensate': bad_undo},
            {'name': 'b', 'action': lambda: None, 'compensate': lambda: None},
            {'name': 'c', 'action': lambda: (_ for _ in ()).throw(ValueError('x')), 'compensate': lambda: None},
        ]
        got = run_saga(steps, max_attempts=1)
        self.assertEqual(got['compensated'], ['b', 'a'])
        self.assertEqual(got['errors'][-1]['step'], 'a')
        self.assertEqual(got['errors'][-1]['phase'], 'compensate')

    def test_failed_step_not_compensated(self):
        got = run_saga([{'name': 'a', 'action': lambda: (_ for _ in ()).throw(ValueError('x')),
                         'compensate': lambda: None}], max_attempts=1)
        self.assertEqual(got['compensated'], [])


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'saga.py': P`
def run_saga(steps, max_attempts=2):
    completed = []
    done_steps = []
    errors = []
    for step in steps:
        last = None
        for _ in range(max_attempts):
            try:
                step['action']()
                last = None
                break
            except Exception as exc:
                last = exc
        if last is not None:
            errors.append({'step': step['name'], 'phase': 'action', 'error': str(last)})
            compensated = []
            for done in reversed(done_steps):
                compensated.append(done['name'])
                try:
                    done['compensate']()
                except Exception as exc:
                    errors.append({'step': done['name'], 'phase': 'compensate', 'error': str(exc)})
            return {'ok': False, 'completed': completed, 'failed': step['name'],
                    'compensated': compensated, 'errors': errors}
        completed.append(step['name'])
        done_steps.append(step)
    return {'ok': True, 'completed': completed, 'failed': None, 'compensated': [], 'errors': []}
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'event-replay',
    lang: 'python',
    issue: P`
事件回放。replay(events, handlers, state) 返回 (state, last_seq)。

- events 是 [{"seq": 1, "type": "...", "payload": {...}}...]。
- seq 必须严格递增；乱序（比上一个已处理的 seq 小）抛 ValueError。可以从快照之后接着回放（首条 seq 不要求是 1）。
- 同一个 seq 重复出现：payload 完全相同就当没看见（幂等），payload 不同抛 ValueError。
- handlers 是 {type: fn(state, payload)}；不认识的 type 跳过，但 seq 照样记。
- 返回最后一个处理过的 seq；events 为空时 last_seq 是 0。

例：
  replay([{'seq': 1, 'type': 'add', 'payload': {'n': 2}}], {'add': lambda s, p: s + p['n']}, 0)
    == (2, 1)
`,
    files: {
      'replay.py': P`
def replay(events, handlers, state):
    last = 0
    for event in events:
        handler = handlers.get(event['type'])
        if handler:
            state = handler(state, event['payload'])
        last = event['seq']
    return state, last
`,
      'test_visible.py': P`
import unittest
from replay import replay


class Visible(unittest.TestCase):
    def test_add(self):
        events = [{'seq': 1, 'type': 'add', 'payload': {'n': 2}}]
        self.assertEqual(replay(events, {'add': lambda s, p: s + p['n']}, 0), (2, 1))

    def test_empty(self):
        self.assertEqual(replay([], {}, 'x'), ('x', 0))


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from replay import replay


class Hidden(unittest.TestCase):
    def test_duplicate_is_idempotent(self):
        events = [{'seq': 1, 'type': 'add', 'payload': {'n': 2}},
                  {'seq': 1, 'type': 'add', 'payload': {'n': 2}}]
        self.assertEqual(replay(events, {'add': lambda s, p: s + p['n']}, 0), (2, 1))

    def test_conflicting_duplicate(self):
        events = [{'seq': 1, 'type': 'add', 'payload': {'n': 2}},
                  {'seq': 1, 'type': 'add', 'payload': {'n': 3}}]
        with self.assertRaises(ValueError):
            replay(events, {'add': lambda s, p: s + p['n']}, 0)

    def test_out_of_order(self):
        events = [{'seq': 1, 'type': 'add', 'payload': {'n': 1}},
                  {'seq': 0, 'type': 'add', 'payload': {'n': 1}}]
        with self.assertRaises(ValueError):
            replay(events, {'add': lambda s, p: s + p['n']}, 0)

    def test_unknown_type_still_counts(self):
        events = [{'seq': 1, 'type': 'x', 'payload': {}}, {'seq': 2, 'type': 'add', 'payload': {'n': 1}}]
        self.assertEqual(replay(events, {'add': lambda s, p: s + p['n']}, 0), (1, 2))

    def test_snapshot_tail(self):
        events = [{'seq': 3, 'type': 'add', 'payload': {'n': 1}},
                  {'seq': 4, 'type': 'add', 'payload': {'n': 2}}]
        self.assertEqual(replay(events, {'add': lambda s, p: s + p['n']}, 10), (13, 4))


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'replay.py': P`
def replay(events, handlers, state):
    last = 0
    seen = {}
    for event in events:
        seq = event['seq']
        if seq in seen:
            if seen[seq] != event:
                raise ValueError('同一个 seq 的内容不一样：%s' % seq)
            continue
        if seq < 1 or seq <= last:
            raise ValueError('seq 乱序：%s' % seq)
        seen[seq] = event
        last = seq
        handler = handlers.get(event['type'])
        if handler:
            state = handler(state, event['payload'])
    return state, last
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'undo-redo-coalesce',
    lang: 'python',
    issue: P`
带合并的撤销 / 重做。History(limit=100, coalesce_ms=500)。

- set(key, value, at_ms)：改一个键；返回是否合并进了上一步。
- 连续两次改**同一个键**，并且时间差 <= coalesce_ms，合并成一步撤销（撤销一次回到第一次改之前）。
- 改不同的键不合并。
- 新的 set 会清空 redo 栈。
- undo() 返回是否真的撤销了；redo() 同理。
- state() 返回当前 {key: value} 的副本。
- 撤销步数超过 limit 时丢掉最老的。

例：
  h.set('a', 1, 0); h.set('a', 2, 100); h.undo()
  → state() == {}（两次合并成一步）
`,
    files: {
      'history.py': P`
class History:
    def __init__(self, limit=100, coalesce_ms=500):
        self.limit = limit
        self.coalesce_ms = coalesce_ms
        self.data = {}
        self.undo_stack = []
        self.redo_stack = []

    def set(self, key, value, at_ms):
        self.undo_stack.append((key, self.data.get(key), at_ms))
        self.data[key] = value
        return False

    def undo(self):
        if not self.undo_stack:
            return False
        key, old, _ = self.undo_stack.pop()
        if old is None:
            self.data.pop(key, None)
        else:
            self.data[key] = old
        return True

    def redo(self):
        return False

    def state(self):
        return dict(self.data)
`,
      'test_visible.py': P`
import unittest
from history import History


class Visible(unittest.TestCase):
    def test_set_and_undo(self):
        h = History()
        h.set('a', 1, 0)
        self.assertTrue(h.undo())
        self.assertEqual(h.state(), {})

    def test_redo_nothing(self):
        self.assertFalse(History().redo())


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from history import History


class Hidden(unittest.TestCase):
    def test_coalesce_same_key(self):
        h = History()
        h.set('a', 1, 0)
        h.set('a', 2, 100)
        h.set('a', 3, 200)
        h.undo()
        self.assertEqual(h.state(), {})

    def test_no_coalesce_different_keys(self):
        h = History()
        h.set('a', 1, 0)
        h.set('b', 2, 10)
        h.undo()
        self.assertEqual(h.state(), {'a': 1})

    def test_no_coalesce_after_window(self):
        h = History()
        h.set('a', 1, 0)
        h.set('a', 2, 600)
        h.undo()
        self.assertEqual(h.state(), {'a': 1})

    def test_redo(self):
        h = History()
        h.set('a', 1, 0)
        h.undo()
        self.assertTrue(h.redo())
        self.assertEqual(h.state(), {'a': 1})

    def test_new_set_clears_redo(self):
        h = History()
        h.set('a', 1, 0)
        h.undo()
        h.set('b', 2, 1000)
        self.assertFalse(h.redo())
        self.assertEqual(h.state(), {'b': 2})

    def test_limit(self):
        h = History(limit=2)
        h.set('a', 1, 0)
        h.set('b', 2, 1000)
        h.set('c', 3, 2000)
        self.assertTrue(h.undo())
        self.assertTrue(h.undo())
        self.assertFalse(h.undo())


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'history.py': P`
class History:
    def __init__(self, limit=100, coalesce_ms=500):
        self.limit = limit
        self.coalesce_ms = coalesce_ms
        self.data = {}
        self.undo_stack = []
        self.redo_stack = []

    def set(self, key, value, at_ms):
        self.redo_stack = []
        merged = False
        if self.undo_stack:
            last_key, last_old, last_at = self.undo_stack[-1]
            if last_key == key and at_ms - last_at <= self.coalesce_ms:
                self.undo_stack[-1] = (last_key, last_old, at_ms)
                merged = True
        if not merged:
            self.undo_stack.append((key, self.data.get(key), at_ms))
            if len(self.undo_stack) > self.limit:
                self.undo_stack.pop(0)
        self.data[key] = value
        return merged

    def undo(self):
        if not self.undo_stack:
            return False
        key, old, _ = self.undo_stack.pop()
        self.redo_stack.append((key, self.data.get(key)))
        if old is None:
            self.data.pop(key, None)
        else:
            self.data[key] = old
        return True

    def redo(self):
        if not self.redo_stack:
            return False
        key, value = self.redo_stack.pop()
        self.undo_stack.append((key, self.data.get(key), 0))
        self.data[key] = value
        return True

    def state(self):
        return dict(self.data)
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'idempotency-store',
    lang: 'python',
    issue: P`
幂等键存储。Store(ttl, clock)。

- begin(key, payload)：payload 是字符串（比如请求体哈希）。
  - 没有这个键：返回 ('started', token)，token 是自增整数，标记这次处理。
  - 有已完成的记录且 payload 相同：返回 ('replay', response)。
  - 有已完成的记录但 payload 不同：抛 Conflict。
  - 有正在处理的记录（不管 payload）：抛 InFlight。
- complete(key, token, response)：token 不对抛 ValueError；成功后记录 response 和完成时间。
- get(key)：有已完成的记录就返回 response，否则 None。
- 记录超过 ttl 秒（从完成时间算）就失效，可以重新 begin。
- 正在处理但没有 complete 的记录，超过 ttl 也从 begin 的视角失效（可以重新开始）。

例：
  s.begin('k', 'p') == ('started', 1)
  s.complete('k', 1, {'ok': True})
  s.begin('k', 'p') == ('replay', {'ok': True})
  s.begin('k', 'other') 抛 Conflict
`,
    files: {
      'idem.py': P`
class Conflict(Exception):
    pass


class InFlight(Exception):
    pass


class Store:
    def __init__(self, ttl, clock):
        self.ttl = ttl
        self.clock = clock
        self.done = {}
        self.next_token = 1

    def begin(self, key, payload):
        if key in self.done:
            return 'replay', self.done[key][1]
        token = self.next_token
        self.next_token += 1
        self.done[key] = (payload, None)
        return 'started', token

    def complete(self, key, token, response):
        if key not in self.done:
            raise ValueError('没有这个键')
        self.done[key] = (self.done[key][0], response)

    def get(self, key):
        if key not in self.done:
            return None
        return self.done[key][1]
`,
      'test_visible.py': P`
import unittest
from idem import Store


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now


class Visible(unittest.TestCase):
    def test_roundtrip(self):
        s = Store(60, Clock())
        kind, token = s.begin('k', 'p')
        self.assertEqual(kind, 'started')
        s.complete('k', token, {'ok': True})
        self.assertEqual(s.get('k'), {'ok': True})


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from idem import Conflict, InFlight, Store


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now

    def advance(self, s):
        self.now += s


class Hidden(unittest.TestCase):
    def test_replay(self):
        s = Store(60, Clock())
        _, token = s.begin('k', 'p')
        s.complete('k', token, {'ok': True})
        self.assertEqual(s.begin('k', 'p'), ('replay', {'ok': True}))

    def test_conflict(self):
        s = Store(60, Clock())
        _, token = s.begin('k', 'p')
        s.complete('k', token, 1)
        with self.assertRaises(Conflict):
            s.begin('k', 'other')

    def test_in_flight(self):
        s = Store(60, Clock())
        s.begin('k', 'p')
        with self.assertRaises(InFlight):
            s.begin('k', 'p')

    def test_ttl(self):
        clock = Clock()
        s = Store(10, clock)
        _, token = s.begin('k', 'p')
        s.complete('k', token, 1)
        clock.advance(11)
        self.assertIsNone(s.get('k'))
        kind, _ = s.begin('k', 'q')
        self.assertEqual(kind, 'started')

    def test_stale_token(self):
        s = Store(60, Clock())
        _, token = s.begin('k', 'p')
        with self.assertRaises(ValueError):
            s.complete('k', token + 99, 1)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'idem.py': P`
class Conflict(Exception):
    pass


class InFlight(Exception):
    pass


class Store:
    def __init__(self, ttl, clock):
        self.ttl = ttl
        self.clock = clock
        self.entries = {}
        self.next_token = 1

    def _live(self, key):
        entry = self.entries.get(key)
        if not entry:
            return None
        if self.clock() - entry['at'] > self.ttl:
            del self.entries[key]
            return None
        return entry

    def begin(self, key, payload):
        entry = self._live(key)
        if entry:
            if entry['payload'] != payload:
                raise Conflict('同一个键换了载荷')
            if entry['response'] is None:
                raise InFlight('还在处理')
            return 'replay', entry['response']
        token = self.next_token
        self.next_token += 1
        self.entries[key] = {'payload': payload, 'response': None, 'token': token, 'at': self.clock()}
        return 'started', token

    def complete(self, key, token, response):
        entry = self._live(key)
        if not entry or entry['token'] != token:
            raise ValueError('token 不对')
        entry['response'] = response
        entry['at'] = self.clock()

    def get(self, key):
        entry = self._live(key)
        return entry['response'] if entry else None
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'ndjson-framer',
    lang: 'python',
    issue: P`
流式 NDJSON 解析。Framer 有 feed(chunk) 和 finish()。

- feed(chunk) 接收任意切分的字符串，返回这次能凑齐的完整行解析出来的对象列表。
- 一行一个 JSON；空行跳过。
- 一行可能被切成好几块，也可能一块里有多行。
- CRLF 也算行尾。
- JSON 不合法抛 ValueError，消息里带上行号（从 1 开始）。
- finish() 处理最后没有换行符的残余；残余不完整或不是合法 JSON 抛 ValueError。finish 之后不能再 feed。

例：
  f = Framer(); f.feed('{"a":1}\n{"b"') == [{'a': 1}]
  f.feed(':2}\n') == [{'b': 2}]
`,
    files: {
      'framer.py': P`
import json


class Framer:
    def __init__(self):
        self.buffer = ''

    def feed(self, chunk):
        self.buffer += chunk
        out = []
        for line in self.buffer.split('\n'):
            if line.strip():
                out.append(json.loads(line))
        self.buffer = ''
        return out

    def finish(self):
        return []
`,
      'test_visible.py': P`
import unittest
from framer import Framer


class Visible(unittest.TestCase):
    def test_one_line(self):
        f = Framer()
        self.assertEqual(f.feed('{"a": 1}\n'), [{'a': 1}])

    def test_blank(self):
        self.assertEqual(Framer().feed('\n\n'), [])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from framer import Framer


class Hidden(unittest.TestCase):
    def test_split_line(self):
        f = Framer()
        self.assertEqual(f.feed('{"a":1}\n{"b"'), [{'a': 1}])
        self.assertEqual(f.feed(':2}\n'), [{'b': 2}])

    def test_multiple_per_chunk(self):
        f = Framer()
        self.assertEqual(f.feed('{"a":1}\n{"b":2}\n'), [{'a': 1}, {'b': 2}])

    def test_crlf(self):
        f = Framer()
        self.assertEqual(f.feed('{"a":1}\r\n'), [{'a': 1}])

    def test_invalid_json_line_number(self):
        f = Framer()
        with self.assertRaises(ValueError) as ctx:
            f.feed('{"a":1}\nnot json\n')
        self.assertIn('2', str(ctx.exception))

    def test_finish_tail(self):
        f = Framer()
        self.assertEqual(f.feed('{"a":1}'), [])
        self.assertEqual(f.finish(), [{'a': 1}])

    def test_finish_bad_tail(self):
        f = Framer()
        f.feed('{"a"')
        with self.assertRaises(ValueError):
            f.finish()

    def test_no_feed_after_finish(self):
        f = Framer()
        f.finish()
        with self.assertRaises(ValueError):
            f.feed('{}\n')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'framer.py': P`
import json


class Framer:
    def __init__(self):
        self.buffer = ''
        self.lines = 0
        self.closed = False

    def _parse(self, line):
        self.lines += 1
        if not line.strip():
            return None
        try:
            return json.loads(line)
        except json.JSONDecodeError as exc:
            raise ValueError('第 %d 行不是合法 JSON：%s' % (self.lines, exc))

    def feed(self, chunk):
        if self.closed:
            raise ValueError('已经 finish 过了')
        self.buffer += chunk
        out = []
        while True:
            at = self.buffer.find('\n')
            if at < 0:
                break
            line = self.buffer[:at]
            self.buffer = self.buffer[at + 1:]
            if line.endswith('\r'):
                line = line[:-1]
            value = self._parse(line)
            if value is not None:
                out.append(value)
        return out

    def finish(self):
        if self.closed:
            raise ValueError('已经 finish 过了')
        self.closed = True
        rest = self.buffer.rstrip('\r')
        self.buffer = ''
        if not rest.strip():
            return []
        value = self._parse(rest)
        return [] if value is None else [value]
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'bounded-queue',
    lang: 'python',
    issue: P`
有界队列。BoundedQueue(capacity, policy='drop_oldest')，policy 是 drop_oldest / drop_newest / error。

- push(item)：返回 True 表示这次的东西进了队列（可能是挤掉了最老的），False 表示被丢了。
- 满了的时候：
  - drop_oldest：扔掉队头，放新的，dropped 加一，返回 True；
  - drop_newest：新的不要，dropped 加一，返回 False；
  - error：抛 Full，不动队列，dropped 不加。
- pop() 空队列抛 Empty；peek() 空队列抛 Empty。
- drain() 返回全部元素并清空（先进先出）。
- stats() 返回 {"pushed": 成功进队的次数, "dropped": 丢掉的个数, "size": 当前长度}。
- capacity 必须大于 0，否则 ValueError。

例：
  q = BoundedQueue(2, 'drop_oldest'); q.push(1); q.push(2); q.push(3)
  q.drain() == [2, 3]; q.stats()['dropped'] == 1
`,
    files: {
      'queue.py': P`
class Full(Exception):
    pass


class Empty(Exception):
    pass


class BoundedQueue:
    def __init__(self, capacity, policy='drop_oldest'):
        self.capacity = capacity
        self.policy = policy
        self.items = []
        self.pushed = 0
        self.dropped = 0

    def push(self, item):
        self.items.append(item)
        self.pushed += 1
        return True

    def pop(self):
        if not self.items:
            raise Empty('空了')
        return self.items.pop(0)

    def peek(self):
        if not self.items:
            raise Empty('空了')
        return self.items[0]

    def drain(self):
        out = self.items
        self.items = []
        return out

    def stats(self):
        return {'pushed': self.pushed, 'dropped': self.dropped, 'size': len(self.items)}
`,
      'test_visible.py': P`
import unittest
from queue import BoundedQueue, Empty


class Visible(unittest.TestCase):
    def test_fifo(self):
        q = BoundedQueue(3)
        q.push(1)
        q.push(2)
        self.assertEqual(q.pop(), 1)
        self.assertEqual(q.peek(), 2)

    def test_empty(self):
        with self.assertRaises(Empty):
            BoundedQueue(1).pop()


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from queue import BoundedQueue, Empty, Full


class Hidden(unittest.TestCase):
    def test_drop_oldest(self):
        q = BoundedQueue(2, 'drop_oldest')
        q.push(1)
        q.push(2)
        self.assertTrue(q.push(3))
        self.assertEqual(q.drain(), [2, 3])
        self.assertEqual(q.stats()['dropped'], 1)

    def test_drop_newest(self):
        q = BoundedQueue(2, 'drop_newest')
        q.push(1)
        q.push(2)
        self.assertFalse(q.push(3))
        self.assertEqual(q.drain(), [1, 2])
        self.assertEqual(q.stats()['dropped'], 1)

    def test_error(self):
        q = BoundedQueue(1, 'error')
        q.push(1)
        with self.assertRaises(Full):
            q.push(2)
        self.assertEqual(q.stats()['dropped'], 0)
        self.assertEqual(q.drain(), [1])

    def test_stats(self):
        q = BoundedQueue(2)
        q.push(1)
        q.push(2)
        q.push(3)
        self.assertEqual(q.stats(), {'pushed': 3, 'dropped': 1, 'size': 2})

    def test_bad_capacity(self):
        with self.assertRaises(ValueError):
            BoundedQueue(0)

    def test_peek_empty(self):
        with self.assertRaises(Empty):
            BoundedQueue(1).peek()


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'queue.py': P`
class Full(Exception):
    pass


class Empty(Exception):
    pass


class BoundedQueue:
    def __init__(self, capacity, policy='drop_oldest'):
        if capacity <= 0:
            raise ValueError('capacity 必须大于 0')
        self.capacity = capacity
        self.policy = policy
        self.items = []
        self.pushed = 0
        self.dropped = 0

    def push(self, item):
        if len(self.items) >= self.capacity:
            if self.policy == 'error':
                raise Full('队列满了')
            self.dropped += 1
            if self.policy == 'drop_newest':
                return False
            self.items.pop(0)
        self.items.append(item)
        self.pushed += 1
        return True

    def pop(self):
        if not self.items:
            raise Empty('空了')
        return self.items.pop(0)

    def peek(self):
        if not self.items:
            raise Empty('空了')
        return self.items[0]

    def drain(self):
        out = self.items
        self.items = []
        return out

    def stats(self):
        return {'pushed': self.pushed, 'dropped': self.dropped, 'size': len(self.items)}
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'fsm-guards',
    lang: 'python',
    issue: P`
带守卫的状态机。Machine(states, transitions, initial)。

- transitions 是 [(src, event, dst, guard)]，guard 是 fn(ctx) -> bool，可以是 None。
- fire(event, ctx)：找当前状态出发、事件匹配、且 guard 为真（或没有 guard）的转移，执行它。
- 执行顺序：先调 on_exit[src](ctx)，再改状态，再调 on_enter[dst](ctx)。
- 找不到可用转移抛 InvalidTransition，异常的 allowed 属性是**从当前状态出发、guard 为真的所有事件名**
  （去重、按字典序；和这次 fire 的事件无关）。guard 没过的转移不算 allowed。
- can(event, ctx) 返回 bool，不改变状态。
- state 属性是当前状态。

例：
  m = Machine(['a', 'b'], [('a', 'go', 'b', None)], 'a')
  m.fire('go', {}) → state == 'b'
`,
    files: {
      'fsm.py': P`
class InvalidTransition(Exception):
    def __init__(self, state, event):
        super().__init__('不能从 %s 处理 %s' % (state, event))
        self.state = state
        self.event = event
        self.allowed = []


class Machine:
    def __init__(self, states, transitions, initial):
        self.states = list(states)
        self.transitions = list(transitions)
        self.state = initial
        self.on_enter = {}
        self.on_exit = {}

    def can(self, event, ctx):
        for src, ev, dst, guard in self.transitions:
            if src == self.state and ev == event:
                return True
        return False

    def fire(self, event, ctx):
        for src, ev, dst, guard in self.transitions:
            if src == self.state and ev == event:
                if src in self.on_exit:
                    self.on_exit[src](ctx)
                self.state = dst
                if dst in self.on_enter:
                    self.on_enter[dst](ctx)
                return dst
        raise InvalidTransition(self.state, event)
`,
      'test_visible.py': P`
import unittest
from fsm import Machine


class Visible(unittest.TestCase):
    def test_simple(self):
        m = Machine(['a', 'b'], [('a', 'go', 'b', None)], 'a')
        m.fire('go', {})
        self.assertEqual(m.state, 'b')

    def test_invalid(self):
        m = Machine(['a'], [], 'a')
        with self.assertRaises(Exception):
            m.fire('nope', {})


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from fsm import InvalidTransition, Machine


class Hidden(unittest.TestCase):
    def test_guard(self):
        m = Machine(['a', 'b'], [('a', 'go', 'b', lambda ctx: ctx.get('ok'))], 'a')
        with self.assertRaises(InvalidTransition):
            m.fire('go', {'ok': False})
        self.assertEqual(m.state, 'a')
        m.fire('go', {'ok': True})
        self.assertEqual(m.state, 'b')

    def test_allowed_list(self):
        m = Machine(['a', 'b', 'c'], [
            ('a', 'go', 'b', lambda ctx: False),
            ('a', 'stay', 'c', lambda ctx: True),
        ], 'a')
        with self.assertRaises(InvalidTransition) as ctx:
            m.fire('go', {})
        self.assertEqual(ctx.exception.allowed, ['stay'])

    def test_callbacks_order(self):
        order = []
        m = Machine(['a', 'b'], [('a', 'go', 'b', None)], 'a')
        m.on_exit['a'] = lambda ctx: order.append('exit-a')
        m.on_enter['b'] = lambda ctx: order.append('enter-b')
        m.fire('go', {})
        self.assertEqual(order, ['exit-a', 'enter-b'])

    def test_can(self):
        m = Machine(['a', 'b'], [('a', 'go', 'b', lambda ctx: ctx.get('ok'))], 'a')
        self.assertFalse(m.can('go', {'ok': False}))
        self.assertTrue(m.can('go', {'ok': True}))
        self.assertEqual(m.state, 'a')

    def test_no_transition(self):
        m = Machine(['a'], [], 'a')
        with self.assertRaises(InvalidTransition):
            m.fire('x', {})


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'fsm.py': P`
class InvalidTransition(Exception):
    def __init__(self, state, event, allowed=()):
        super().__init__('不能从 %s 处理 %s' % (state, event))
        self.state = state
        self.event = event
        self.allowed = list(allowed)


class Machine:
    def __init__(self, states, transitions, initial):
        self.states = list(states)
        self.transitions = list(transitions)
        self.state = initial
        self.on_enter = {}
        self.on_exit = {}

    def _candidates(self, event, ctx):
        out = []
        for src, ev, dst, guard in self.transitions:
            if src == self.state and ev == event:
                if guard is None or guard(ctx):
                    out.append((dst, guard))
        return out

    def can(self, event, ctx):
        return bool(self._candidates(event, ctx))

    def fire(self, event, ctx):
        candidates = self._candidates(event, ctx)
        if not candidates:
            allowed = sorted({ev for src, ev, dst, guard in self.transitions
                              if src == self.state and (guard is None or guard(ctx))})
            raise InvalidTransition(self.state, event, allowed)
        dst = candidates[0][0]
        if self.state in self.on_exit:
            self.on_exit[self.state](ctx)
        self.state = dst
        if dst in self.on_enter:
            self.on_enter[dst](ctx)
        return dst
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'lease-fencing',
    lang: 'python',
    issue: P`
带 fencing token 的租约。LeaseManager(ttl, clock)。

- acquire(owner) -> token：没有有效租约时发给 owner，token 是全局自增整数（从 1 开始），永不重复。
- renew(token)：租约还有效且 token 匹配就续到 now + ttl 并返回 True；token 不匹配或已过期抛 LeaseExpired。
- is_valid(token)：这个 token 现在是否还有效。
- release(token)：有效就释放，之后 acquire 会发新 token；无效抛 LeaseExpired。
- 有效租约没过期时 acquire 抛 LeaseHeld。
- 过期以后再 acquire，新 token 必须比旧的大（老持有人的令牌不能再用）。

例：
  m = LeaseManager(10, clock); t = m.acquire('a')
  clock.advance(10); m.is_valid(t) is False
  m.acquire('b') > t
`,
    files: {
      'lease.py': P`
class LeaseHeld(Exception):
    pass


class LeaseExpired(Exception):
    pass


class LeaseManager:
    def __init__(self, ttl, clock):
        self.ttl = ttl
        self.clock = clock
        self.owner = None
        self.token = 0

    def acquire(self, owner):
        if self.owner is not None:
            raise LeaseHeld('已经有人了')
        self.token += 1
        self.owner = owner
        return self.token

    def renew(self, token):
        if token != self.token:
            raise LeaseExpired('令牌不对')
        return True

    def is_valid(self, token):
        return token == self.token

    def release(self, token):
        if token != self.token:
            raise LeaseExpired('令牌不对')
        self.owner = None
`,
      'test_visible.py': P`
import unittest
from lease import LeaseManager


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now


class Visible(unittest.TestCase):
    def test_acquire(self):
        m = LeaseManager(10, Clock())
        token = m.acquire('a')
        self.assertTrue(m.is_valid(token))
        self.assertTrue(m.renew(token))


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from lease import LeaseExpired, LeaseHeld, LeaseManager


class Clock:
    def __init__(self):
        self.now = 0

    def __call__(self):
        return self.now

    def advance(self, s):
        self.now += s


class Hidden(unittest.TestCase):
    def test_expiry(self):
        clock = Clock()
        m = LeaseManager(10, clock)
        token = m.acquire('a')
        clock.advance(10)
        self.assertFalse(m.is_valid(token))
        with self.assertRaises(LeaseExpired):
            m.renew(token)

    def test_fencing_increases(self):
        clock = Clock()
        m = LeaseManager(10, clock)
        first = m.acquire('a')
        clock.advance(11)
        second = m.acquire('b')
        self.assertGreater(second, first)
        self.assertFalse(m.is_valid(first))
        self.assertTrue(m.is_valid(second))

    def test_held(self):
        m = LeaseManager(10, Clock())
        m.acquire('a')
        with self.assertRaises(LeaseHeld):
            m.acquire('b')

    def test_release(self):
        m = LeaseManager(10, Clock())
        token = m.acquire('a')
        m.release(token)
        self.assertFalse(m.is_valid(token))
        self.assertGreater(m.acquire('b'), token)

    def test_renew_extends(self):
        clock = Clock()
        m = LeaseManager(10, clock)
        token = m.acquire('a')
        clock.advance(9)
        m.renew(token)
        clock.advance(9)
        self.assertTrue(m.is_valid(token))


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'lease.py': P`
class LeaseHeld(Exception):
    pass


class LeaseExpired(Exception):
    pass


class LeaseManager:
    def __init__(self, ttl, clock):
        self.ttl = ttl
        self.clock = clock
        self.owner = None
        self.token = 0
        self.expires = None

    def _live(self, token):
        return (self.owner is not None and token == self.token
                and self.clock() < self.expires)

    def acquire(self, owner):
        if self.owner is not None and self.clock() < self.expires:
            raise LeaseHeld('已经有人了')
        self.token += 1
        self.owner = owner
        self.expires = self.clock() + self.ttl
        return self.token

    def renew(self, token):
        if not self._live(token):
            raise LeaseExpired('令牌不对或已过期')
        self.expires = self.clock() + self.ttl
        return True

    def is_valid(self, token):
        return self._live(token)

    def release(self, token):
        if not self._live(token):
            raise LeaseExpired('令牌不对或已过期')
        self.owner = None
        self.expires = None
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },
];
