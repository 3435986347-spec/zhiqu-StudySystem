// Hard 50 · 硬题第一批（5 道）：每题都是 3–4 个文件的小系统，隐藏测试带随机化和性能门槛。
// 这些题替换掉原来最容易的几道 —— 单文件、照着例子就能写对的那种不算「困难任务」。
const P = String.raw;

export const tasks = [
  {
    name: 'ledger-engine',
    lang: 'python',
    issue: P`
实现一个小型复式记账引擎。包 ledger 下已经有 money / journal / reports 三个模块，接口不完整。

money.parse(text) -> int（分）
- 只接受可选负号 + 数字 + 最多两位小数：'10'、'-1.05'、'0.01'。
- 超过两位小数、科学计数法、空串、带空格都抛 ValueError。
- 必须精确，不许经过 float。
money.fmt(minor) -> str，两位小数，负数带 -。

Ledger：
- open(name, kind)：kind 是 asset / liability / equity / income / expense；重名或未知 kind 抛 ValueError。
- post(txn_id, lines)：lines 是 [(account, debit, credit)]，金额是分的整数，debit / credit 恰好一个为正、另一个为 0。
  返回 True 表示记上了，False 表示这个 txn_id 之前已经用**完全相同**的内容记过（幂等重放）。
  同一个 txn_id 换了内容抛 Conflict。
- 校验（任何一条不满足都抛 ValueError，且账本一点都不能变）：
  txn_id 非空；至少两行；账户都存在；金额是非负整数；每行恰好一边为正；借贷总额相等且大于 0。
- balance(account) 返回净额（借 - 贷），未知账户抛 KeyError。
- reports.trial_balance(ledger) 返回 {"accounts": {name: {"debit": 借方合计, "credit": 贷方合计}},
  "total_debit": ..., "total_credit": ...}。这里要的是**流水合计**，不是净额：一个账户既借又贷时两边都要有数。

要求：post 要么全成要么全不成；随机 300 笔交易之后 total_debit 必须等于 total_credit；
20000 行的批量入账在 2 秒内跑完。

例：
  l = Ledger(); l.open('cash', 'asset'); l.open('sales', 'income')
  l.post('t1', [('cash', 1000, 0), ('sales', 0, 1000)]) is True
  l.post('t1', [('cash', 1000, 0), ('sales', 0, 1000)]) is False
`,
    files: {
      'ledger/__init__.py': P`
from .journal import Conflict, Ledger
from .money import fmt, parse
`,
      'ledger/money.py': P`
def parse(text):
    return int(round(float(text) * 100))


def fmt(minor):
    return '%.2f' % (minor / 100)
`,
      'ledger/journal.py': P`
class Conflict(Exception):
    pass


class Ledger:
    def __init__(self):
        self.accounts = {}
        self.balances = {}
        self.seen = {}

    def open(self, name, kind):
        self.accounts[name] = kind
        self.balances[name] = 0

    def post(self, txn_id, lines):
        for account, debit, credit in lines:
            self.balances[account] = self.balances.get(account, 0) + debit - credit
        self.seen[txn_id] = lines
        return True

    def balance(self, account):
        return self.balances[account]
`,
      'ledger/reports.py': P`
def trial_balance(ledger):
    accounts = {}
    for name, net in ledger.balances.items():
        accounts[name] = {'debit': max(net, 0), 'credit': max(-net, 0)}
    return {
        'accounts': accounts,
        'total_debit': sum(a['debit'] for a in accounts.values()),
        'total_credit': sum(a['credit'] for a in accounts.values()),
    }
`,
      'test_visible.py': P`
import unittest
from ledger import Ledger, fmt, parse
from ledger.reports import trial_balance


class Visible(unittest.TestCase):
    def test_money(self):
        self.assertEqual(parse('1.23'), 123)
        self.assertEqual(fmt(123), '1.23')

    def test_post(self):
        l = Ledger()
        l.open('cash', 'asset')
        l.open('sales', 'income')
        self.assertTrue(l.post('t1', [('cash', 1000, 0), ('sales', 0, 1000)]))
        self.assertEqual(l.balance('cash'), 1000)
        self.assertEqual(trial_balance(l)['total_debit'], 1000)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import random
import time
import unittest
from ledger import Conflict, Ledger, fmt, parse
from ledger.reports import trial_balance


def book():
    l = Ledger()
    for name in ('cash', 'bank', 'sales', 'rent', 'equity'):
        l.open(name, 'asset' if name in ('cash', 'bank') else 'income')
    return l


class Hidden(unittest.TestCase):
    def test_money_exact(self):
        self.assertEqual(parse('0.01'), 1)
        self.assertEqual(parse('-1.05'), -105)
        self.assertEqual(parse('10'), 1000)
        for bad in ('1.005', '1e3', '', ' 1.00', 'abc', '1.'):
            with self.assertRaises(ValueError):
                parse(bad)
        self.assertEqual(fmt(-105), '-1.05')

    def test_unbalanced_is_atomic(self):
        l = book()
        before = dict(l.balances)
        with self.assertRaises(ValueError):
            l.post('t1', [('cash', 100, 0), ('sales', 0, 90)])
        self.assertEqual(l.balances, before)

    def test_unknown_account(self):
        l = book()
        with self.assertRaises(ValueError):
            l.post('t1', [('cash', 100, 0), ('nope', 0, 100)])

    def test_bad_lines(self):
        l = book()
        for lines in ([('cash', 100, 0)], [('cash', 0, 0), ('sales', 0, 0)],
                      [('cash', 100, 100), ('sales', 0, 100)], [('cash', -100, 0), ('sales', 0, -100)]):
            with self.assertRaises(ValueError):
                l.post('x', lines)

    def test_idempotent_and_conflict(self):
        l = book()
        lines = [('cash', 500, 0), ('sales', 0, 500)]
        self.assertTrue(l.post('t1', lines))
        self.assertFalse(l.post('t1', lines))
        with self.assertRaises(Conflict):
            l.post('t1', [('cash', 500, 0), ('equity', 0, 500)])
        self.assertEqual(l.balance('cash'), 500)

    def test_trial_balance_is_flow_not_net(self):
        l = book()
        l.post('t1', [('cash', 500, 0), ('sales', 0, 500)])
        l.post('t2', [('rent', 200, 0), ('cash', 0, 200)])
        tb = trial_balance(l)
        self.assertEqual(tb['accounts']['cash'], {'debit': 500, 'credit': 200})
        self.assertEqual(tb['total_debit'], tb['total_credit'])
        self.assertEqual(tb['total_debit'], 700)

    def test_random_invariant(self):
        rng = random.Random(7)
        l = book()
        names = list(l.accounts)
        total = 0
        for i in range(300):
            amount = rng.randint(1, 5000)
            a, b = rng.sample(names, 2)
            self.assertTrue(l.post('t%d' % i, [(a, amount, 0), (b, 0, amount)]))
            total += amount
        tb = trial_balance(l)
        self.assertEqual(tb['total_debit'], total)
        self.assertEqual(tb['total_credit'], total)

    def test_bulk_performance(self):
        l = book()
        start = time.time()
        for i in range(10000):
            l.post('b%d' % i, [('cash', 100, 0), ('sales', 0, 100)])
        self.assertLess(time.time() - start, 2.0)
        self.assertEqual(l.balance('cash'), 1000000)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'ledger/money.py': P`
import re

PATTERN = re.compile(r'^-?\d+(?:\.\d{1,2})?$')


def parse(text):
    if not isinstance(text, str) or not PATTERN.match(text):
        raise ValueError('金额格式不对：%r' % (text,))
    sign = -1 if text.startswith('-') else 1
    body = text[1:] if sign < 0 else text
    whole, _, frac = body.partition('.')
    return sign * (int(whole) * 100 + int((frac + '00')[:2]))


def fmt(minor):
    sign = '-' if minor < 0 else ''
    value = abs(int(minor))
    return '%s%d.%02d' % (sign, value // 100, value % 100)
`,
      'ledger/journal.py': P`
from .money import parse


class Conflict(Exception):
    pass


KINDS = {'asset', 'liability', 'equity', 'income', 'expense'}


class Ledger:
    def __init__(self):
        self.accounts = {}
        self.balances = {}
        self.flows = {}
        self.seen = {}

    def open(self, name, kind):
        if kind not in KINDS:
            raise ValueError('未知账户类型：%s' % kind)
        if name in self.accounts:
            raise ValueError('账户已存在：%s' % name)
        self.accounts[name] = kind
        self.balances[name] = 0
        self.flows[name] = [0, 0]

    def _check(self, txn_id, lines):
        if not isinstance(txn_id, str) or not txn_id:
            raise ValueError('txn_id 不能为空')
        if not isinstance(lines, (list, tuple)) or len(lines) < 2:
            raise ValueError('至少要两行')
        debit = credit = 0
        for line in lines:
            if not isinstance(line, (list, tuple)) or len(line) != 3:
                raise ValueError('每行必须是 (account, debit, credit)')
            account, d, c = line
            if account not in self.accounts:
                raise ValueError('账户不存在：%s' % account)
            for amount in (d, c):
                if isinstance(amount, bool) or not isinstance(amount, int) or amount < 0:
                    raise ValueError('金额必须是非负整数')
            if (d > 0) == (c > 0):
                raise ValueError('每行必须恰好一边为正')
            debit += d
            credit += c
        if debit != credit or debit == 0:
            raise ValueError('借贷不平')

    def post(self, txn_id, lines):
        canonical = [(a, d, c) for a, d, c in lines]
        self._check(txn_id, canonical)
        if txn_id in self.seen:
            if self.seen[txn_id] == canonical:
                return False
            raise Conflict('同一个 txn_id 内容不同：%s' % txn_id)
        for account, debit, credit in canonical:
            self.balances[account] += debit - credit
            self.flows[account][0] += debit
            self.flows[account][1] += credit
        self.seen[txn_id] = canonical
        return True

    def balance(self, account):
        if account not in self.balances:
            raise KeyError(account)
        return self.balances[account]
`,
      'ledger/reports.py': P`
def trial_balance(ledger):
    accounts = {name: {'debit': flows[0], 'credit': flows[1]} for name, flows in ledger.flows.items()}
    return {
        'accounts': accounts,
        'total_debit': sum(a['debit'] for a in accounts.values()),
        'total_credit': sum(a['credit'] for a in accounts.values()),
    }
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'piece-table-editor',
    lang: 'python',
    issue: P`
实现一个文本编辑器内核，三个文件：editor/buffer.py、editor/history.py、editor/editor.py。

Editor(text='')：
- insert(pos, text, now=0)：pos 是**码位**下标（0 到当前长度）；now 是毫秒时间戳，用来合并撤销步。
- delete(start, end, now=0)：删 [start, end)，end 可以等于 start（什么都不做）。
- undo() / redo()：返回是否真的动了。
- text()：当前全文。
- line_col(pos) -> (行, 列)，都从 1 开始；pos 等于长度时指向最后一行末尾。
- pos(line, col) -> 码位下标；行列越界抛 ValueError。

撤销规则：
- 每次 insert / delete 是一步。
- 连续两次 insert，位置相同、时间差 <= 300ms，合并成一步（撤销一次把两次插的都删掉）。
- 新的编辑清空 redo。
- delete 不合并。

性能：20 万字符的文本上做 2000 次随机编辑，最后取一次 text()，总共 2 秒内完成。
不许用「每次操作都把整个字符串拼一遍」的实现（那样 2000 次就是 4 亿字符的拷贝）。

例：
  e = Editor('abc'); e.insert(1, 'X'); e.text() == 'aXbc'
  e.undo(); e.text() == 'abc'
`,
    files: {
      'editor/__init__.py': P`
from .editor import Editor
`,
      'editor/buffer.py': P`
class Buffer:
    def __init__(self, text=''):
        self.data = text

    def insert(self, pos, text):
        self.data = self.data[:pos] + text + self.data[pos:]

    def delete(self, start, end):
        self.data = self.data[:start] + self.data[end:]

    def text(self):
        return self.data
`,
      'editor/history.py': P`
class History:
    def __init__(self):
        self.undo_stack = []
        self.redo_stack = []

    def push(self, text):
        self.undo_stack.append(text)
        self.redo_stack = []

    def undo(self, current):
        if not self.undo_stack:
            return None
        self.redo_stack.append(current)
        return self.undo_stack.pop()

    def redo(self, current):
        return None
`,
      'editor/editor.py': P`
from .buffer import Buffer
from .history import History


class Editor:
    def __init__(self, text=''):
        self.buffer = Buffer(text)
        self.history = History()

    def insert(self, pos, text, now=0):
        self.history.push(self.buffer.text())
        self.buffer.insert(pos, text)

    def delete(self, start, end, now=0):
        self.history.push(self.buffer.text())
        self.buffer.delete(start, end)

    def undo(self):
        value = self.history.undo(self.buffer.text())
        if value is None:
            return False
        self.buffer.data = value
        return True

    def redo(self):
        return False

    def text(self):
        return self.buffer.text()

    def line_col(self, pos):
        text = self.buffer.text()
        line = text.count('\n', 0, pos) + 1
        return line, pos - text.rfind('\n', 0, pos)

    def pos(self, line, col):
        text = self.buffer.text()
        lines = text.split('\n')
        if line < 1 or line > len(lines):
            raise ValueError('行越界')
        if col < 1 or col > len(lines[line - 1]) + 1:
            raise ValueError('列越界')
        return sum(len(x) + 1 for x in lines[:line - 1]) + col - 1
`,
      'test_visible.py': P`
import unittest
from editor import Editor


class Visible(unittest.TestCase):
    def test_insert_delete(self):
        e = Editor('abc')
        e.insert(1, 'X')
        self.assertEqual(e.text(), 'aXbc')
        e.delete(1, 2)
        self.assertEqual(e.text(), 'abc')

    def test_undo(self):
        e = Editor('abc')
        e.insert(3, 'd')
        self.assertTrue(e.undo())
        self.assertEqual(e.text(), 'abc')


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import random
import time
import unittest
from editor import Editor


class Hidden(unittest.TestCase):
    def test_unicode_positions(self):
        e = Editor('a\U0001F600b')
        e.insert(2, '中')
        self.assertEqual(e.text(), 'a\U0001F600中b')
        e.delete(1, 3)
        self.assertEqual(e.text(), 'ab')

    def test_line_col(self):
        e = Editor('ab\ncd\nef')
        self.assertEqual(e.line_col(0), (1, 1))
        self.assertEqual(e.line_col(3), (2, 1))
        self.assertEqual(e.line_col(6), (3, 1))
        self.assertEqual(e.line_col(8), (3, 3))
        self.assertEqual(e.pos(2, 2), 4)
        with self.assertRaises(ValueError):
            e.pos(9, 1)
        with self.assertRaises(ValueError):
            e.pos(1, 9)

    def test_coalesce_inserts(self):
        e = Editor('')
        e.insert(0, 'a', now=0)
        e.insert(0, 'b', now=100)
        e.insert(0, 'c', now=200)
        e.undo()
        self.assertEqual(e.text(), '')
        self.assertTrue(e.undo() is False or e.text() == '')

    def test_no_coalesce_after_window(self):
        e = Editor('')
        e.insert(0, 'a', now=0)
        e.insert(0, 'b', now=500)
        e.undo()
        self.assertEqual(e.text(), 'a')

    def test_redo_and_clear(self):
        e = Editor('x')
        e.insert(1, 'y', now=0)
        e.undo()
        self.assertTrue(e.redo())
        self.assertEqual(e.text(), 'xy')
        e.undo()
        e.insert(0, 'z', now=1000)
        self.assertFalse(e.redo())

    def test_random_against_string(self):
        rng = random.Random(11)
        e = Editor('hello')
        model = 'hello'
        for step in range(800):
            if rng.random() < 0.65 or not model:
                pos = rng.randint(0, len(model))
                text = rng.choice(['a', 'bb', '中', '\U0001F600'])
                e.insert(pos, text, now=step * 400)
                model = model[:pos] + text + model[pos:]
            else:
                start = rng.randint(0, len(model) - 1)
                end = rng.randint(start + 1, min(len(model), start + 4))
                e.delete(start, end, now=step * 400)
                model = model[:start] + model[end:]
            self.assertEqual(e.text(), model, 'step %d' % step)

    def test_performance(self):
        e = Editor('x' * 200000)
        rng = random.Random(3)
        length = 200000
        start = time.time()
        for i in range(2000):
            pos = rng.randint(0, length)
            e.insert(pos, 'ab', now=i * 1000)
            length += 2
        self.assertEqual(len(e.text()), 204000)
        self.assertLess(time.time() - start, 2.0)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'editor/buffer.py': P`
class Buffer:
    def __init__(self, text=''):
        self.pieces = [text] if text else []

    def _locate(self, pos):
        for i, piece in enumerate(self.pieces):
            if pos <= len(piece):
                return i, pos
            pos -= len(piece)
        raise IndexError('位置越界')

    def insert(self, pos, text):
        if not text:
            return
        if not self.pieces:
            self.pieces = [text]
            return
        i, off = self._locate(pos)
        piece = self.pieces[i]
        self.pieces[i:i + 1] = [piece[:off], text, piece[off:]]
        self.pieces = [p for p in self.pieces if p]

    def delete(self, start, end):
        if start >= end:
            return
        out = []
        pos = 0
        for piece in self.pieces:
            a, b = pos, pos + len(piece)
            if b <= start or a >= end:
                out.append(piece)
            else:
                if a < start:
                    out.append(piece[:start - a])
                if b > end:
                    out.append(piece[end - a:])
            pos = b
        self.pieces = [p for p in out if p]

    def text(self):
        return ''.join(self.pieces)
`,
      'editor/history.py': P`
class History:
    def __init__(self):
        self.undo_stack = []
        self.redo_stack = []
        self.last_insert = None

    def record_insert(self, pos, text, now):
        if (self.last_insert is not None and self.last_insert[0] == pos
                and now - self.last_insert[2] <= 300):
            merged = self.last_insert[1] + text
            self.undo_stack[-1] = (('delete', pos, pos + len(merged)), ('insert', pos, merged))
            self.last_insert = (pos, merged, now)
        else:
            self.undo_stack.append((('delete', pos, pos + len(text)), ('insert', pos, text)))
            self.last_insert = (pos, text, now)
        self.redo_stack = []

    def record_delete(self, start, end, removed):
        self.undo_stack.append((('insert', start, removed), ('delete', start, end)))
        self.redo_stack = []
        self.last_insert = None

    def undo(self):
        if not self.undo_stack:
            return None
        entry = self.undo_stack.pop()
        self.redo_stack.append(entry)
        self.last_insert = None
        return entry[0]

    def redo(self):
        if not self.redo_stack:
            return None
        entry = self.redo_stack.pop()
        self.undo_stack.append(entry)
        self.last_insert = None
        return entry[1]
`,
      'editor/editor.py': P`
from .buffer import Buffer
from .history import History


class Editor:
    def __init__(self, text=''):
        self.buffer = Buffer(text)
        self.history = History()

    def insert(self, pos, text, now=0):
        if not text:
            return
        self.buffer.insert(pos, text)
        self.history.record_insert(pos, text, now)

    def delete(self, start, end, now=0):
        if start >= end:
            return
        removed = self.buffer.text()[start:end]
        self.buffer.delete(start, end)
        self.history.record_delete(start, end, removed)

    def _apply(self, op):
        kind, a, b = op
        if kind == 'delete':
            self.buffer.delete(a, b)
        else:
            self.buffer.insert(a, b)

    def undo(self):
        op = self.history.undo()
        if op is None:
            return False
        self._apply(op)
        return True

    def redo(self):
        op = self.history.redo()
        if op is None:
            return False
        self._apply(op)
        return True

    def text(self):
        return self.buffer.text()

    def line_col(self, pos):
        text = self.buffer.text()
        line = text.count('\n', 0, pos) + 1
        return line, pos - text.rfind('\n', 0, pos)

    def pos(self, line, col):
        text = self.buffer.text()
        lines = text.split('\n')
        if line < 1 or line > len(lines):
            raise ValueError('行越界')
        if col < 1 or col > len(lines[line - 1]) + 1:
            raise ValueError('列越界')
        return sum(len(x) + 1 for x in lines[:line - 1]) + col - 1
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'dag-scheduler',
    lang: 'python',
    issue: P`
实现一个确定性的 DAG 调度器，scheduler/graph.py 和 scheduler/runner.py。

Scheduler(tasks).run()：
- tasks 是 {name: {"deps": [name...], "priority": int, "run": fn, "max_retries": int}}。
- 每一轮从「依赖都成功了」的任务里挑：优先级高的先跑，一样高按名字字典序。
- run() 抛异常就重试，最多再试 max_retries 次；用完了标记 failed。
- 一个任务 failed，所有传递依赖它的任务标记 skipped，不再执行。
- 返回 {"order": [真正执行过的名字，按执行顺序], "status": {name: ok/failed/skipped},
        "attempts": {name: 实际尝试次数}}。
- 依赖不存在、自依赖、有环，都抛 ValueError（在跑任何任务之前）。
- 不依赖 tasks 字典的插入顺序。

要求：2000 个任务的 DAG 在 2 秒内跑完；随机 DAG 下，每个任务的 deps 必须都在它之前成功。

例：
  s = Scheduler({'a': {...}, 'b': {'deps': ['a'], ...}})
  r = s.run() → order 里 a 在 b 前面
`,
    files: {
      'scheduler/__init__.py': P`
from .runner import Scheduler
`,
      'scheduler/graph.py': P`
def order(tasks):
    done = []
    remaining = dict(tasks)
    while remaining:
        ready = [name for name, task in remaining.items()
                 if all(dep in done for dep in task.get('deps', []))]
        if not ready:
            raise ValueError('有环')
        ready.sort()
        name = ready[0]
        done.append(name)
        del remaining[name]
    return done
`,
      'scheduler/runner.py': P`
from .graph import order


class Scheduler:
    def __init__(self, tasks):
        self.tasks = tasks

    def run(self):
        report = {'order': [], 'status': {}, 'attempts': {}}
        for name in order(self.tasks):
            report['order'].append(name)
            try:
                self.tasks[name]['run']()
                report['status'][name] = 'ok'
            except Exception:
                report['status'][name] = 'failed'
            report['attempts'][name] = 1
        return report
`,
      'test_visible.py': P`
import unittest
from scheduler import Scheduler


def task(deps, run, priority=0, retries=0):
    return {'deps': deps, 'run': run, 'priority': priority, 'max_retries': retries}


class Visible(unittest.TestCase):
    def test_chain(self):
        seen = []
        s = Scheduler({'a': task([], lambda: seen.append('a')),
                       'b': task(['a'], lambda: seen.append('b'))})
        report = s.run()
        self.assertEqual(report['order'], ['a', 'b'])
        self.assertEqual(seen, ['a', 'b'])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import random
import time
import unittest
from scheduler import Scheduler


def task(deps, run, priority=0, retries=0):
    return {'deps': deps, 'run': run, 'priority': priority, 'max_retries': retries}


class Hidden(unittest.TestCase):
    def test_priority_and_name(self):
        seen = []
        s = Scheduler({
            'b': task([], lambda: seen.append('b'), 1),
            'a': task([], lambda: seen.append('a'), 1),
            'c': task([], lambda: seen.append('c'), 5),
        })
        self.assertEqual(s.run()['order'], ['c', 'a', 'b'])

    def test_retry(self):
        calls = []

        def flaky():
            calls.append(1)
            if len(calls) < 3:
                raise ValueError('x')

        report = Scheduler({'a': task([], flaky, retries=2)}).run()
        self.assertEqual(report['status']['a'], 'ok')
        self.assertEqual(report['attempts']['a'], 3)

    def test_failed_and_skipped(self):
        def boom():
            raise ValueError('x')

        report = Scheduler({
            'a': task([], boom, retries=1),
            'b': task(['a'], lambda: None),
            'c': task(['b'], lambda: None),
            'd': task([], lambda: None),
        }).run()
        self.assertEqual(report['status'], {'a': 'failed', 'b': 'skipped', 'c': 'skipped', 'd': 'ok'})
        self.assertNotIn('b', report['order'])
        self.assertEqual(report['attempts']['a'], 2)

    def test_cycle_and_unknown(self):
        with self.assertRaises(ValueError):
            Scheduler({'a': task(['b'], lambda: None), 'b': task(['a'], lambda: None)}).run()
        with self.assertRaises(ValueError):
            Scheduler({'a': task(['ghost'], lambda: None)}).run()

    def test_random_dag_invariants(self):
        rng = random.Random(5)
        names = ['t%d' % i for i in range(200)]
        tasks = {}
        for i, name in enumerate(names):
            deps = [names[j] for j in range(i) if rng.random() < 0.08]
            tasks[name] = task(deps, lambda: None, rng.randint(0, 5))
        report = Scheduler(tasks).run()
        position = {name: i for i, name in enumerate(report['order'])}
        self.assertEqual(len(report['order']), 200)
        for name, spec in tasks.items():
            for dep in spec['deps']:
                self.assertLess(position[dep], position[name])

    def test_performance(self):
        tasks = {'t%d' % i: task([] if i == 0 else ['t%d' % (i - 1)], lambda: None) for i in range(2000)}
        start = time.time()
        report = Scheduler(tasks).run()
        self.assertLess(time.time() - start, 2.0)
        self.assertEqual(len(report['order']), 2000)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'scheduler/graph.py': P`
def validate(tasks):
    for name, task in tasks.items():
        for dep in task.get('deps', []):
            if dep not in tasks:
                raise ValueError('依赖不存在：%s' % dep)
            if dep == name:
                raise ValueError('自依赖：%s' % name)


def dependents(tasks):
    out = {name: [] for name in tasks}
    for name, task in tasks.items():
        for dep in task.get('deps', []):
            out[dep].append(name)
    return out
`,
      'scheduler/runner.py': P`
import heapq

from .graph import dependents, validate


class Scheduler:
    def __init__(self, tasks):
        self.tasks = tasks

    def run(self):
        validate(self.tasks)
        children = dependents(self.tasks)
        waiting = {name: len(task.get('deps', [])) for name, task in self.tasks.items()}
        ready = [(-task.get('priority', 0), name) for name, task in self.tasks.items() if waiting[name] == 0]
        heapq.heapify(ready)
        report = {'order': [], 'status': {}, 'attempts': {}}
        blocked = set()
        while ready:
            _, name = heapq.heappop(ready)
            if name in blocked:
                continue
            spec = self.tasks[name]
            report['order'].append(name)
            attempts = 0
            ok = False
            while attempts < 1 + int(spec.get('max_retries', 0)):
                attempts += 1
                try:
                    spec['run']()
                    ok = True
                    break
                except Exception:
                    ok = False
            report['attempts'][name] = attempts
            if not ok:
                report['status'][name] = 'failed'
                stack = list(children[name])
                while stack:
                    child = stack.pop()
                    if child not in blocked:
                        blocked.add(child)
                        report['status'][child] = 'skipped'
                        stack.extend(children[child])
                continue
            report['status'][name] = 'ok'
            for child in children[name]:
                waiting[child] -= 1
                if waiting[child] == 0 and child not in blocked:
                    heapq.heappush(ready, (-self.tasks[child].get('priority', 0), child))
        if len(report['status']) < len(self.tasks):
            raise ValueError('有环')
        return report
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'log-compaction',
    lang: 'python',
    issue: P`
实现一个带分段和压缩的键值日志，logstore/segment.py 和 logstore/store.py。

Store(segment_size=3)：
- append(key, value, seq)：seq 必须严格递增，否则 ValueError；value 为 None 表示删除（墓碑）。
- read(key, seq=None)：返回这个 key 在 seq 及之前（不给 seq 就是全部）最后一次写入的值；墓碑返回 None。
- compact()：把日志压实成「每个 key 只留最后一条」，**墓碑（value 为 None 的最后一条）直接丢掉**。
  压缩后**不带 seq 的 read** 结果必须和压缩前完全一样；带 seq 的历史读取在压缩后可能读不到旧版本
  （这是压实的代价，不要为了保留历史而拒绝压缩）。
- segments()：每个段的记录数列表。压缩后按 segment_size 重新切段，最后一段可以不满。
- save(path) / load(path)：JSON 文件，**顶层必须是数组**，一个元素对应一个段；每段必须是
  {"records": [[key, value, seq], ...], "checksum": "..."} 这样的对象，不能再包一层 segments / segment_size。
  checksum 是对 records 执行 json.dumps(records, sort_keys=True, ensure_ascii=False) 所得字符串的 sha256 前 16 位。
  load 必须逐段核对 checksum，对不上抛 ValueError，文件不存在也抛 ValueError。

要求：随机 500 次写入 + 压缩之后，read 结果和内存模型一致；压缩不能让段无限增长；
save/load 往返后行为一致。

例：
  s = Store(2); s.append('a', 1, 1); s.append('a', 2, 2)
  s.compact(); s.read('a') == 2; s.segments() == [1]
`,
    files: {
      'logstore/__init__.py': P`
from .store import Store
`,
      'logstore/segment.py': P`
class Segment:
    def __init__(self):
        self.records = []

    def append(self, key, value, seq):
        self.records.append((key, value, seq))
`,
      'logstore/store.py': P`
import hashlib
import json

from .segment import Segment


class Store:
    def __init__(self, segment_size=3):
        self.segment_size = segment_size
        self.segments_list = [Segment()]

    def append(self, key, value, seq):
        last = self.segments_list[-1]
        if len(last.records) >= self.segment_size:
            last = Segment()
            self.segments_list.append(last)
        last.append(key, value, seq)

    def read(self, key, seq=None):
        found = None
        for segment in self.segments_list:
            for k, value, s in segment.records:
                if k == key and (seq is None or s <= seq):
                    found = value
        return found

    def compact(self):
        return None

    def segments(self):
        return [len(s.records) for s in self.segments_list]

    def save(self, path):
        data = []
        for segment in self.segments_list:
            records = [list(r) for r in segment.records]
            text = json.dumps(records, sort_keys=True, ensure_ascii=False)
            checksum = hashlib.sha256(text.encode('utf-8')).hexdigest()[:16]
            data.append({'records': records, 'checksum': checksum})
        with open(path, 'w', encoding='utf-8') as fh:
            json.dump(data, fh)

    def load(self, path):
        with open(path, encoding='utf-8') as fh:
            data = json.load(fh)
        self.segments_list = []
        for records in data:
            seg = Segment()
            seg.records = [tuple(r) for r in records]
            self.segments_list.append(seg)
`,
      'test_visible.py': P`
import hashlib
import json
import os
import tempfile
import unittest
from logstore import Store


class Visible(unittest.TestCase):
    def test_append_read(self):
        s = Store(2)
        s.append('a', 1, 1)
        s.append('b', 2, 2)
        self.assertEqual(s.read('a'), 1)
        self.assertEqual(s.segments(), [2])

    def test_tombstone(self):
        s = Store(2)
        s.append('a', 1, 1)
        s.append('a', None, 2)
        self.assertIsNone(s.read('a'))

    def test_save_format(self):
        s = Store(2)
        s.append('a', 1, 1)
        path = os.path.join(tempfile.mkdtemp(), 'log.json')
        s.save(path)
        with open(path, encoding='utf-8') as fh:
            data = json.load(fh)
        self.assertIsInstance(data, list)
        self.assertEqual(len(data), 1)
        self.assertEqual(set(data[0]), {'records', 'checksum'})
        self.assertEqual(data[0]['records'], [['a', 1, 1]])
        text = json.dumps(data[0]['records'], sort_keys=True, ensure_ascii=False)
        expected = hashlib.sha256(text.encode('utf-8')).hexdigest()[:16]
        self.assertEqual(data[0]['checksum'], expected)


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
import unittest
from logstore import Store


class Hidden(unittest.TestCase):
    def test_seq_must_increase(self):
        s = Store(2)
        s.append('a', 1, 5)
        with self.assertRaises(ValueError):
            s.append('b', 2, 5)

    def test_read_at_seq(self):
        s = Store(2)
        s.append('a', 1, 1)
        s.append('a', 2, 2)
        self.assertEqual(s.read('a', 1), 1)
        self.assertEqual(s.read('a', 2), 2)
        self.assertIsNone(s.read('a', 0))

    def test_compact_preserves_reads(self):
        s = Store(2)
        s.append('a', 1, 1)
        s.append('b', 2, 2)
        s.append('a', 3, 3)
        s.append('a', None, 4)
        before = {k: s.read(k) for k in ('a', 'b')}
        s.compact()
        self.assertEqual({k: s.read(k) for k in ('a', 'b')}, before)
        self.assertEqual(s.segments(), [1])

    def test_compact_random_model(self):
        rng = random.Random(9)
        s = Store(3)
        model = {}
        seq = 0
        for _ in range(500):
            seq += 1
            key = 'k%d' % rng.randint(0, 30)
            value = None if rng.random() < 0.2 else rng.randint(0, 999)
            s.append(key, value, seq)
            model[key] = value
            if rng.random() < 0.1:
                s.compact()
                self.assertEqual({k: s.read(k) for k in model}, model)
        s.compact()
        self.assertEqual({k: s.read(k) for k in model}, model)
        self.assertLessEqual(max(s.segments()), 3)

    def test_save_load(self):
        s = Store(2)
        s.append('a', 1, 1)
        s.append('b', None, 2)
        path = os.path.join(tempfile.mkdtemp(), 'log.json')
        s.save(path)
        other = Store(2)
        other.load(path)
        self.assertEqual(other.read('a'), 1)
        self.assertIsNone(other.read('b'))
        self.assertEqual(other.segments(), s.segments())

    def test_corrupt_file(self):
        s = Store(2)
        s.append('a', 1, 1)
        path = os.path.join(tempfile.mkdtemp(), 'log.json')
        s.save(path)
        with open(path, encoding='utf-8') as fh:
            data = json.load(fh)
        data[0]['records'][0][1] = 999
        with open(path, 'w', encoding='utf-8') as fh:
            json.dump(data, fh)
        with self.assertRaises(ValueError):
            Store(2).load(path)
        with self.assertRaises(ValueError):
            Store(2).load(path + '.missing')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'logstore/segment.py': P`
import hashlib
import json


class Segment:
    def __init__(self):
        self.records = []

    def append(self, key, value, seq):
        self.records.append((key, value, seq))

    def checksum(self):
        text = json.dumps([list(r) for r in self.records], sort_keys=True, ensure_ascii=False)
        return hashlib.sha256(text.encode('utf-8')).hexdigest()[:16]

    def dump(self):
        return {'checksum': self.checksum(), 'records': [list(r) for r in self.records]}

    @classmethod
    def load(cls, data):
        records = [tuple(r) for r in data['records']]
        seg = cls()
        seg.records = records
        if seg.checksum() != data.get('checksum'):
            raise ValueError('段校验和不匹配')
        return seg
`,
      'logstore/store.py': P`
import json

from .segment import Segment


class Store:
    def __init__(self, segment_size=3):
        self.segment_size = segment_size
        self.segments_list = [Segment()]
        self.last_seq = 0

    def append(self, key, value, seq):
        if seq <= self.last_seq:
            raise ValueError('seq 必须递增')
        self.last_seq = seq
        last = self.segments_list[-1]
        if len(last.records) >= self.segment_size:
            last = Segment()
            self.segments_list.append(last)
        last.append(key, value, seq)

    def read(self, key, seq=None):
        found = None
        for segment in self.segments_list:
            for k, value, s in segment.records:
                if k == key and (seq is None or s <= seq):
                    found = value
        return found

    def compact(self):
        latest = {}
        order = []
        for segment in self.segments_list:
            for key, value, seq in segment.records:
                if key not in latest:
                    order.append(key)
                latest[key] = (value, seq)
        records = [(key, latest[key][0], latest[key][1]) for key in order if latest[key][0] is not None]
        records.sort(key=lambda r: r[2])
        self.segments_list = []
        for i in range(0, len(records), self.segment_size):
            seg = Segment()
            seg.records = records[i:i + self.segment_size]
            self.segments_list.append(seg)
        if not self.segments_list:
            self.segments_list = [Segment()]

    def segments(self):
        return [len(s.records) for s in self.segments_list]

    def save(self, path):
        with open(path, 'w', encoding='utf-8') as fh:
            json.dump([s.dump() for s in self.segments_list], fh)

    def load(self, path):
        try:
            with open(path, encoding='utf-8') as fh:
                data = json.load(fh)
        except (OSError, ValueError) as exc:
            raise ValueError('读不了日志：%s' % exc)
        segments = [Segment.load(item) for item in data]
        self.segments_list = segments or [Segment()]
        self.last_seq = max((r[2] for s in segments for r in s.records), default=0)
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },
];
