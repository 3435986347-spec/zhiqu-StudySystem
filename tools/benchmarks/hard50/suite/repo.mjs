// Hard 50 · 第五批：仓库与工具链（10 题）
// 这批更接近日常改代码：命令行参数、配置分层、diff、分页游标、迁移、缓存失效、检索排序、
// schema 校验、迷你 SQL、shell 引号。每一题都有一条「看起来能跑、边界就错」的原始实现。
const P = String.raw;

export const tasks = [
  {
    name: 'cli-arg-parse',
    lang: 'python',
    issue: P`
解析命令行参数。parse(argv, spec) 返回 {"options": {...}, "positional": [...]}。

spec 形如 {"verbose": {"short": "v", "type": "bool"}, "output": {"short": "o", "type": "str"},
           "count": {"type": "int", "repeat": True}}。

规则：
1. --name=value、--name value 都行；bool 类型不带值（写了 = 值就报错）。
2. 短选项可以合并：-vv、-abc；合并里最后一个可以带值：-ofile 或 -o file。
3. -- 之后全部当位置参数，-- 本身不算。
4. 未知选项、缺值、int 转不过去都抛 ArgError（自定义异常）。
5. repeat=True 的选项收集成列表（没出现就是空列表）；不 repeat 的重复出现，后面的覆盖前面的。
6. bool 没出现是 False；其它没出现是 None（repeat 是 []）。
7. 位置参数保持原顺序；单独一个 - 当位置参数。

例：
  parse(['-vv', 'x'], {'verbose': {'short': 'v', 'type': 'bool'}})
    == {'options': {'verbose': True}, 'positional': ['x']}
  parse(['--n=3', '--n', '4'], {'n': {'type': 'int', 'repeat': True}})
    == {'options': {'n': [3, 4]}, 'positional': []}
`,
    files: {
      'args.py': P`
class ArgError(Exception):
    pass


def parse(argv, spec):
    options = {name: ([] if cfg.get('repeat') else (False if cfg.get('type') == 'bool' else None))
               for name, cfg in spec.items()}
    positional = []
    i = 0
    while i < len(argv):
        token = argv[i]
        if token.startswith('--'):
            name, sep, value = token[2:].partition('=')
            if name not in spec:
                raise ArgError('未知选项：%s' % name)
            if spec[name].get('type') == 'bool':
                options[name] = True
            else:
                if not sep:
                    i += 1
                    value = argv[i] if i < len(argv) else ''
                options[name] = value
        else:
            positional.append(token)
        i += 1
    return {'options': options, 'positional': positional}
`,
      'test_visible.py': P`
import unittest
from args import parse


class Visible(unittest.TestCase):
    def test_long(self):
        got = parse(['--name', 'bob', 'x'], {'name': {'type': 'str'}})
        self.assertEqual(got, {'options': {'name': 'bob'}, 'positional': ['x']})

    def test_bool(self):
        got = parse(['--verbose'], {'verbose': {'type': 'bool'}})
        self.assertEqual(got['options']['verbose'], True)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from args import ArgError, parse


class Hidden(unittest.TestCase):
    def test_equals(self):
        self.assertEqual(parse(['--name=bob'], {'name': {'type': 'str'}})['options']['name'], 'bob')

    def test_short_bundle(self):
        spec = {'a': {'short': 'a', 'type': 'bool'}, 'b': {'short': 'b', 'type': 'bool'}}
        self.assertEqual(parse(['-ab'], spec)['options'], {'a': True, 'b': True})

    def test_short_value(self):
        spec = {'output': {'short': 'o', 'type': 'str'}}
        self.assertEqual(parse(['-ofile.txt'], spec)['options']['output'], 'file.txt')
        self.assertEqual(parse(['-o', 'file.txt'], spec)['options']['output'], 'file.txt')

    def test_terminator(self):
        got = parse(['--', '--name', '-x'], {'name': {'type': 'str'}})
        self.assertEqual(got, {'options': {'name': None}, 'positional': ['--name', '-x']})

    def test_repeat(self):
        got = parse(['--n=3', '--n', '4'], {'n': {'type': 'int', 'repeat': True}})
        self.assertEqual(got['options']['n'], [3, 4])

    def test_last_wins(self):
        got = parse(['--n=1', '--n=2'], {'n': {'type': 'int'}})
        self.assertEqual(got['options']['n'], 2)

    def test_errors(self):
        with self.assertRaises(ArgError):
            parse(['--nope'], {})
        with self.assertRaises(ArgError):
            parse(['--name'], {'name': {'type': 'str'}})
        with self.assertRaises(ArgError):
            parse(['--n=x'], {'n': {'type': 'int'}})
        with self.assertRaises(ArgError):
            parse(['--v=1'], {'v': {'type': 'bool'}})

    def test_single_dash_positional(self):
        self.assertEqual(parse(['-'], {})['positional'], ['-'])


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'args.py': P`
class ArgError(Exception):
    pass


def parse(argv, spec):
    by_short = {cfg['short']: name for name, cfg in spec.items() if cfg.get('short')}
    options = {}
    for name, cfg in spec.items():
        if cfg.get('type') == 'bool':
            options[name] = False
        elif cfg.get('repeat'):
            options[name] = []
        else:
            options[name] = None

    def put(name, raw):
        cfg = spec[name]
        kind = cfg.get('type', 'str')
        if kind == 'int':
            try:
                value = int(raw)
            except (TypeError, ValueError):
                raise ArgError('不是整数：%s' % raw)
        else:
            value = raw
        if cfg.get('repeat'):
            options[name].append(value)
        else:
            options[name] = value

    positional = []
    i = 0
    while i < len(argv):
        token = argv[i]
        if token == '--':
            positional.extend(argv[i + 1:])
            break
        if token.startswith('--'):
            name, sep, value = token[2:].partition('=')
            if name not in spec:
                raise ArgError('未知选项：--%s' % name)
            if spec[name].get('type') == 'bool':
                if sep:
                    raise ArgError('布尔选项不带值：--%s' % name)
                options[name] = True
            else:
                if not sep:
                    if i + 1 >= len(argv):
                        raise ArgError('缺值：--%s' % name)
                    i += 1
                    value = argv[i]
                put(name, value)
        elif token.startswith('-') and token != '-':
            body = token[1:]
            j = 0
            while j < len(body):
                ch = body[j]
                if ch not in by_short:
                    raise ArgError('未知短选项：-%s' % ch)
                name = by_short[ch]
                if spec[name].get('type') == 'bool':
                    options[name] = True
                    j += 1
                    continue
                rest = body[j + 1:]
                if rest:
                    put(name, rest)
                else:
                    if i + 1 >= len(argv):
                        raise ArgError('缺值：-%s' % ch)
                    i += 1
                    put(name, argv[i])
                break
        else:
            positional.append(token)
        i += 1
    return {'options': options, 'positional': positional}
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'config-layers',
    lang: 'python',
    issue: P`
分层配置。resolve(defaults, file, env, cli, prefix='APP') 返回 {"values": {...}, "provenance": {...}}。

1. 四层优先级从低到高：defaults < file < env < cli。
2. 对象要深合并，数组和标量直接替换（后一层整个盖掉前一层）。
3. env 的键形如 APP_DB__HOST：去掉 prefix 和第一个下划线，剩下的 __ 变成 .，单个 _ 变成 -
   然后小写（所以 APP_DB__HOST → db.host，APP_MAX_RETRIES → max-retries）。
4. env 的值按 JSON 解析：能解析成 int / float / bool / null / 数组 / 对象就用解析结果，否则当字符串。
5. cli 是已经解析好的字典（嵌套结构），直接覆盖。
6. provenance 记录每个叶子最终来自哪一层（'defaults' / 'file' / 'env' / 'cli'），键是点分路径。
7. 不改任何入参。

例：
  resolve({'db': {'host': 'x', 'port': 1}}, {'db': {'port': 2}}, {'APP_DB__HOST': 'y'}, {})
    values == {'db': {'host': 'y', 'port': 2}}
    provenance == {'db.host': 'env', 'db.port': 'file'}
`,
    files: {
      'config.py': P`
def resolve(defaults, file, env, cli, prefix='APP'):
    values = dict(defaults)
    values.update(file)
    for key, value in env.items():
        if key.startswith(prefix + '_'):
            values[key[len(prefix) + 1:].lower()] = value
    values.update(cli)
    return {'values': values, 'provenance': {}}
`,
      'test_visible.py': P`
import unittest
from config import resolve


class Visible(unittest.TestCase):
    def test_cli_wins(self):
        got = resolve({'a': 1}, {}, {}, {'a': 2})
        self.assertEqual(got['values'], {'a': 2})

    def test_empty(self):
        self.assertEqual(resolve({}, {}, {}, {})['values'], {})


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from config import resolve


class Hidden(unittest.TestCase):
    def test_deep_merge(self):
        got = resolve({'db': {'host': 'x', 'port': 1}}, {'db': {'port': 2}}, {}, {})
        self.assertEqual(got['values'], {'db': {'host': 'x', 'port': 2}})

    def test_list_replaced(self):
        got = resolve({'a': [1, 2]}, {'a': [3]}, {}, {})
        self.assertEqual(got['values'], {'a': [3]})

    def test_env_mapping_and_coercion(self):
        got = resolve({}, {}, {'APP_DB__HOST': 'y', 'APP_MAX_RETRIES': '3', 'APP_FLAG': 'true', 'APP_LIST': '[1,2]'}, {})
        self.assertEqual(got['values'], {'db': {'host': 'y'}, 'max-retries': 3, 'flag': True, 'list': [1, 2]})

    def test_provenance(self):
        got = resolve({'db': {'host': 'x', 'port': 1}}, {'db': {'port': 2}}, {'APP_DB__HOST': 'y'}, {})
        self.assertEqual(got['provenance'], {'db.host': 'env', 'db.port': 'file'})

    def test_cli_deep(self):
        got = resolve({'db': {'host': 'x', 'port': 1}}, {}, {}, {'db': {'port': 9}})
        self.assertEqual(got['values'], {'db': {'host': 'x', 'port': 9}})
        self.assertEqual(got['provenance']['db.port'], 'cli')

    def test_no_mutation(self):
        src = {'db': {'host': 'x'}}
        resolve(src, {'db': {'port': 1}}, {}, {})
        self.assertEqual(src, {'db': {'host': 'x'}})


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'config.py': P`
import copy
import json


def _merge(base, patch, layer, path, prov):
    out = copy.deepcopy(base) if isinstance(base, dict) else {}
    for key, value in patch.items():
        here = path + [key]
        if isinstance(value, dict):
            out[key] = _merge(out.get(key), value, layer, here, prov)
        else:
            out[key] = copy.deepcopy(value)
            prov['.'.join(here)] = layer
    return out


def _env_tree(env, prefix):
    out = {}
    for key, value in env.items():
        if not key.startswith(prefix + '_'):
            continue
        name = key[len(prefix) + 1:].replace('__', '.').replace('_', '-').lower()
        try:
            parsed = json.loads(value)
        except (TypeError, ValueError):
            parsed = value
        cur = out
        parts = name.split('.')
        for part in parts[:-1]:
            cur = cur.setdefault(part, {})
        cur[parts[-1]] = parsed
    return out


def resolve(defaults, file, env, cli, prefix='APP'):
    prov = {}
    values = _merge({}, defaults, 'defaults', [], prov)
    values = _merge(values, file, 'file', [], prov)
    values = _merge(values, _env_tree(env, prefix), 'env', [], prov)
    values = _merge(values, cli, 'cli', [], prov)
    return {'values': values, 'provenance': prov}
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'unified-diff',
    lang: 'python',
    issue: P`
生成 unified diff。unified_diff(old, new, old_name='a', new_name='b', context=3) 返回字符串。

- old / new 是完整文本，按行切（保留换行信息）。
- 输出以 --- old_name 和 +++ new_name 两行开头，然后是若干 hunk。
- hunk 头格式 @@ -起点,行数 +起点,行数 @@，行数按 hunk 里实际的行数算（删除算旧文件、增加算新文件、上下文两边都算）。
- 每行前缀：上下文空格、删除 -、增加 +。
- 没有差异时只返回两行头（不返回 hunk）。
- context 默认 3，可以是 0。

例（context=3）：
  unified_diff('a\nb\nc\n', 'a\nB\nc\n') ==
    '--- a\n+++ b\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n'
`,
    files: {
      'diff.py': P`
def unified_diff(old, new, old_name='a', new_name='b', context=1):
    a = old.splitlines()
    b = new.splitlines()
    out = ['--- %s' % old_name, '+++ %s' % new_name]
    if a == b:
        return '\n'.join(out) + '\n'
    out.append('@@ -1,%d +1,%d @@' % (len(a), len(b)))
    for line in a:
        out.append((' ' if line in b else '-') + line)
    for line in b:
        if line not in a:
            out.append('+' + line)
    return '\n'.join(out) + '\n'
`,
      'test_visible.py': P`
import unittest
from diff import unified_diff


class Visible(unittest.TestCase):
    def test_headers(self):
        got = unified_diff('a\n', 'a\n')
        self.assertEqual(got, '--- a\n+++ b\n')

    def test_one_change(self):
        got = unified_diff('a\nb\n', 'a\nB\n')
        self.assertIn('-b', got)
        self.assertIn('+B', got)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from diff import unified_diff


class Hidden(unittest.TestCase):
    def test_exact_single_hunk(self):
        got = unified_diff('a\nb\nc\n', 'a\nB\nc\n')
        self.assertEqual(got, '--- a\n+++ b\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n')

    def test_context_zero(self):
        got = unified_diff('a\nb\nc\n', 'a\nB\nc\n', context=0)
        self.assertIn('@@ -2,1 +2,1 @@', got)

    def test_two_hunks(self):
        old = ''.join('line%d\n' % i for i in range(1, 21))
        new = old.replace('line2\n', 'LINE2\n').replace('line19\n', 'LINE19\n')
        got = unified_diff(old, new)
        self.assertEqual(got.count('\n@@'), 2)
        self.assertIn('@@ -1,5 +1,5 @@', got)
        self.assertIn('@@ -16,5 +16,5 @@', got)

    def test_no_diff(self):
        self.assertEqual(unified_diff('x\ny\n', 'x\ny\n'), '--- a\n+++ b\n')

    def test_names(self):
        got = unified_diff('a\n', 'b\n', old_name='old.txt', new_name='new.txt')
        self.assertTrue(got.startswith('--- old.txt\n+++ new.txt\n'))


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'diff.py': P`
import difflib
import re


def _full_counts(line):
    m = re.match(r'@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@', line)
    if not m:
        return line
    a, ac, b, bc = m.groups()
    return '@@ -%s,%s +%s,%s @@' % (a, ac or '1', b, bc or '1')


def unified_diff(old, new, old_name='a', new_name='b', context=3):
    a = old.splitlines()
    b = new.splitlines()
    out = ['--- %s' % old_name, '+++ %s' % new_name]
    body = list(difflib.unified_diff(a, b, n=context, lineterm=''))
    for line in body[2:]:
        out.append(_full_counts(line))
    return '\n'.join(out) + '\n'
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'cursor-pagination',
    lang: 'python',
    issue: P`
游标分页。paginate(items, limit, cursor=None, key='created') 返回 {"items": [...], "next": 游标或 None}。

1. 排序键是 (item[key], item['id'])，升序；id 用来打破平局。
2. 游标是 base64url（不带 =）编码的 JSON 数组 [排序键, id]。
3. 给了 cursor 就只返回严格大于这个位置的项。
4. next 是这一页最后一项的游标；没有更多项时是 None。
5. limit 必须大于 0，否则 ValueError；cursor 解不开或格式不对抛 ValueError。
6. 不修改 items，也不要求 items 已经排好序。

例：
  page = paginate([{'id': 'a', 'created': 1}, {'id': 'b', 'created': 2}], 1)
  page['items'] == [{'id': 'a', 'created': 1}]
  paginate(items, 1, page['next'])['items'] == [{'id': 'b', 'created': 2}]
`,
    files: {
      'paging.py': P`
import base64
import json


def _encode(item, key):
    raw = json.dumps([item[key], item['id']]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip('=')


def _decode(cursor):
    pad = '=' * ((4 - len(cursor) % 4) % 4)
    return json.loads(base64.urlsafe_b64decode(cursor + pad))


def paginate(items, limit, cursor=None, key='created'):
    ordered = sorted(items, key=lambda x: x[key])
    start = 0
    if cursor:
        start = int(cursor)
    page = ordered[start:start + limit]
    nxt = _encode(page[-1], key) if len(ordered) > start + limit else None
    return {'items': page, 'next': nxt}
`,
      'test_visible.py': P`
import unittest
from paging import paginate


class Visible(unittest.TestCase):
    def test_first_page(self):
        items = [{'id': 'a', 'created': 1}, {'id': 'b', 'created': 2}]
        page = paginate(items, 1)
        self.assertEqual(page['items'], [{'id': 'a', 'created': 1}])
        self.assertIsNotNone(page['next'])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from paging import paginate


ITEMS = [{'id': 'c', 'created': 3}, {'id': 'a', 'created': 1}, {'id': 'b', 'created': 2}]


class Hidden(unittest.TestCase):
    def test_sorted_and_paged(self):
        page = paginate(ITEMS, 2)
        self.assertEqual([x['id'] for x in page['items']], ['a', 'b'])
        second = paginate(ITEMS, 2, page['next'])
        self.assertEqual([x['id'] for x in second['items']], ['c'])
        self.assertIsNone(second['next'])

    def test_tie_break_by_id(self):
        items = [{'id': 'b', 'created': 1}, {'id': 'a', 'created': 1}]
        self.assertEqual([x['id'] for x in paginate(items, 2)['items']], ['a', 'b'])

    def test_stable_under_insert(self):
        page = paginate(ITEMS, 2)
        grown = ITEMS + [{'id': 'd', 'created': 2.5}]
        self.assertEqual([x['id'] for x in paginate(grown, 2, page['next'])['items']], ['d', 'c'])

    def test_bad_cursor(self):
        with self.assertRaises(ValueError):
            paginate(ITEMS, 1, 'not-a-cursor')

    def test_bad_limit(self):
        with self.assertRaises(ValueError):
            paginate(ITEMS, 0)

    def test_no_mutation(self):
        src = list(ITEMS)
        paginate(ITEMS, 1)
        self.assertEqual(ITEMS, src)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'paging.py': P`
import base64
import json


def _encode(item, key):
    raw = json.dumps([item[key], item['id']]).encode('utf-8')
    return base64.urlsafe_b64encode(raw).decode('ascii').rstrip('=')


def _decode(cursor):
    pad = '=' * ((4 - len(cursor) % 4) % 4)
    try:
        value = json.loads(base64.urlsafe_b64decode(cursor + pad))
        if not isinstance(value, list) or len(value) != 2:
            raise ValueError('游标格式不对')
        return value
    except Exception as exc:
        raise ValueError('游标解不开：%s' % exc)


def paginate(items, limit, cursor=None, key='created'):
    if limit <= 0:
        raise ValueError('limit 必须大于 0')
    ordered = sorted(items, key=lambda x: (x[key], x['id']))
    if cursor:
        mark = tuple(_decode(cursor))
        ordered = [x for x in ordered if (x[key], x['id']) > mark]
    page = ordered[:limit]
    nxt = _encode(page[-1], key) if len(ordered) > limit else None
    return {'items': page, 'next': nxt}
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'migration-runner',
    lang: 'python',
    issue: P`
迁移执行器。run_migrations(state, migrations, applied) 返回 (new_state, new_applied, applied_now)。

- migrations 是 [{"version": 3, "checksum": "abc", "up": fn(state)->state}...]。
- applied 是 {version: checksum}，记录已经执行过的。
- 按 version 升序执行没执行过的；已执行且 checksum 一样就跳过。
- 已执行但 checksum 不一样抛 ChecksumMismatch（不要执行）。
- 某个 up 抛异常：这次迁移和它之后的都不执行，state 和 applied 保持执行前的样子（已经成功的保留），
  异常继续往外抛。
- applied_now 是这次真正执行的 version 列表。
- 不改传进来的 state / applied。

例：
  run_migrations({'n': 0}, [{'version': 1, 'checksum': 'a', 'up': lambda s: {'n': s['n'] + 1}}], {})
    == ({'n': 1}, {1: 'a'}, [1])
`,
    files: {
      'migrate.py': P`
class ChecksumMismatch(Exception):
    pass


def run_migrations(state, migrations, applied):
    now = []
    for m in sorted(migrations, key=lambda x: x['version']):
        state = m['up'](state)
        applied[m['version']] = m['checksum']
        now.append(m['version'])
    return state, applied, now
`,
      'test_visible.py': P`
import unittest
from migrate import run_migrations


class Visible(unittest.TestCase):
    def test_one(self):
        m = {'version': 1, 'checksum': 'a', 'up': lambda s: {'n': s['n'] + 1}}
        state, applied, now = run_migrations({'n': 0}, [m], {})
        self.assertEqual(state, {'n': 1})
        self.assertEqual(applied, {1: 'a'})
        self.assertEqual(now, [1])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from migrate import ChecksumMismatch, run_migrations


def inc(state):
    return {'n': state['n'] + 1}


class Hidden(unittest.TestCase):
    def test_skips_applied(self):
        m = {'version': 1, 'checksum': 'a', 'up': inc}
        state, applied, now = run_migrations({'n': 5}, [m], {1: 'a'})
        self.assertEqual(state, {'n': 5})
        self.assertEqual(now, [])

    def test_checksum_mismatch(self):
        m = {'version': 1, 'checksum': 'b', 'up': inc}
        with self.assertRaises(ChecksumMismatch):
            run_migrations({'n': 0}, [m], {1: 'a'})

    def test_order(self):
        ms = [
            {'version': 2, 'checksum': 'b', 'up': inc},
            {'version': 1, 'checksum': 'a', 'up': inc},
        ]
        state, _, now = run_migrations({'n': 0}, ms, {})
        self.assertEqual(now, [1, 2])
        self.assertEqual(state, {'n': 2})

    def test_failure_keeps_previous(self):
        def boom(state):
            raise RuntimeError('坏了')

        ms = [
            {'version': 1, 'checksum': 'a', 'up': inc},
            {'version': 2, 'checksum': 'b', 'up': boom},
            {'version': 3, 'checksum': 'c', 'up': inc},
        ]
        with self.assertRaises(RuntimeError):
            run_migrations({'n': 0}, ms, {})
        state, applied, now = run_migrations({'n': 0}, ms[:1], {})
        self.assertEqual(state, {'n': 1})

    def test_no_mutation(self):
        src = {'n': 0}
        applied = {}
        m = {'version': 1, 'checksum': 'a', 'up': inc}
        run_migrations(src, [m], applied)
        self.assertEqual(src, {'n': 0})
        self.assertEqual(applied, {})


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'migrate.py': P`
import copy


class ChecksumMismatch(Exception):
    pass


def run_migrations(state, migrations, applied):
    current = copy.deepcopy(state)
    record = dict(applied)
    now = []
    for m in sorted(migrations, key=lambda x: x['version']):
        version = m['version']
        if version in record:
            if record[version] != m['checksum']:
                raise ChecksumMismatch('迁移 %s 的校验和变了' % version)
            continue
        trial = copy.deepcopy(current)
        result = m['up'](trial)
        current = result if result is not None else trial
        record[version] = m['checksum']
        now.append(version)
    return current, record, now
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'tag-cache',
    lang: 'python',
    issue: P`
带标签和依赖的缓存。TagCache 有 set / get / invalidate / stats。

- set(key, value, tags=(), depends_on=())：存一个值；tags 是字符串集合，depends_on 是别的 key 集合。
- get(key, compute=None)：命中就返回；没有就调用 compute()（如果给了），把结果存下来（无标签）并返回；
  没给 compute 返回 None。
- invalidate(tag)：删掉带这个标签的所有 key，以及**传递地**依赖这些 key 的所有 key；返回删掉的 key 列表（排序）。
- 被依赖的 key 失效时，依赖它的也要失效，哪怕它自己没这个标签。
- stats() 返回 {"size", "hits", "misses"}。

例：
  c.set('user:1', 'u', tags=['user'])
  c.set('feed:1', 'f', depends_on=['user:1'])
  c.invalidate('user') == ['feed:1', 'user:1']
`,
    files: {
      'cache.py': P`
class TagCache:
    def __init__(self):
        self.entries = {}
        self.hits = 0
        self.misses = 0

    def set(self, key, value, tags=(), depends_on=()):
        self.entries[key] = {'value': value, 'tags': set(tags), 'deps': set(depends_on)}

    def get(self, key, compute=None):
        if key in self.entries:
            self.hits += 1
            return self.entries[key]['value']
        self.misses += 1
        if compute is None:
            return None
        value = compute()
        self.entries[key] = {'value': value, 'tags': set(), 'deps': set()}
        return value

    def invalidate(self, tag):
        gone = [k for k, e in self.entries.items() if tag in e['tags']]
        for k in gone:
            del self.entries[k]
        return sorted(gone)

    def stats(self):
        return {'size': len(self.entries), 'hits': self.hits, 'misses': self.misses}
`,
      'test_visible.py': P`
import unittest
from cache import TagCache


class Visible(unittest.TestCase):
    def test_get(self):
        c = TagCache()
        c.set('a', 1)
        self.assertEqual(c.get('a'), 1)

    def test_miss(self):
        c = TagCache()
        self.assertEqual(c.get('nope'), None)
        self.assertEqual(c.stats()['misses'], 1)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from cache import TagCache


class Hidden(unittest.TestCase):
    def test_direct_invalidate(self):
        c = TagCache()
        c.set('a', 1, tags=['x'])
        c.set('b', 2, tags=['y'])
        self.assertEqual(c.invalidate('x'), ['a'])
        self.assertEqual(c.get('a'), None)
        self.assertEqual(c.get('b'), 2)

    def test_transitive(self):
        c = TagCache()
        c.set('user:1', 'u', tags=['user'])
        c.set('feed:1', 'f', depends_on=['user:1'])
        c.set('page:1', 'p', depends_on=['feed:1'])
        self.assertEqual(c.invalidate('user'), ['feed:1', 'page:1', 'user:1'])
        self.assertEqual(c.stats()['size'], 0)

    def test_compute(self):
        c = TagCache()
        self.assertEqual(c.get('k', lambda: 7), 7)
        self.assertEqual(c.get('k', lambda: 9), 7)
        self.assertEqual(c.stats(), {'size': 1, 'hits': 1, 'misses': 1})

    def test_missing_dep_does_not_crash(self):
        c = TagCache()
        c.set('a', 1, depends_on=['ghost'])
        self.assertEqual(c.invalidate('x'), [])
        self.assertEqual(c.get('a'), 1)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'cache.py': P`
class TagCache:
    def __init__(self):
        self.entries = {}
        self.hits = 0
        self.misses = 0

    def set(self, key, value, tags=(), depends_on=()):
        self.entries[key] = {'value': value, 'tags': set(tags), 'deps': set(depends_on)}

    def get(self, key, compute=None):
        if key in self.entries:
            self.hits += 1
            return self.entries[key]['value']
        self.misses += 1
        if compute is None:
            return None
        value = compute()
        self.entries[key] = {'value': value, 'tags': set(), 'deps': set()}
        return value

    def invalidate(self, tag):
        gone = {k for k, e in self.entries.items() if tag in e['tags']}
        changed = True
        while changed:
            changed = False
            for k, e in self.entries.items():
                if k not in gone and e['deps'] & gone:
                    gone.add(k)
                    changed = True
        for k in gone:
            del self.entries[k]
        return sorted(gone)

    def stats(self):
        return {'size': len(self.entries), 'hits': self.hits, 'misses': self.misses}
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'bm25-ranking',
    lang: 'python',
    issue: P`
BM25 检索。bm25(docs, query, k1=1.2, b=0.75, top_k=None) 返回 [(id, score)...]，按分数降序、同分按 id 升序。

- docs 是 [{"id": "d1", "text": "..."}...]；按空白切词、转小写。
- N 是文档数，df 是包含该词的文档数，idf = ln(1 + (N - df + 0.5) / (df + 0.5))。
- tf 是词在文档里出现的次数，dl 是文档长度，avgdl 是平均长度。
- 每个词贡献 idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * dl / avgdl))。
- query 里的词可以重复，重复就多算一次。
- 分数为 0 的文档不返回；空 query 或空 docs 返回 []。
- top_k 不是 None 时只返回前 top_k 个。

例：
  bm25([{'id': 'a', 'text': 'x y'}, {'id': 'b', 'text': 'x'}], 'x')
  两个都命中，短文档 b 的分数更高。
`,
    files: {
      'bm25.py': P`
import math


def bm25(docs, query, k1=1.2, b=0.75, top_k=None):
    terms = query.lower().split()
    scored = []
    for doc in docs:
        words = doc['text'].lower().split()
        score = 0.0
        for term in terms:
            score += words.count(term)
        if score > 0:
            scored.append((doc['id'], score))
    scored.sort(key=lambda x: -x[1])
    return scored[:top_k] if top_k else scored
`,
      'test_visible.py': P`
import unittest
from bm25 import bm25


class Visible(unittest.TestCase):
    def test_basic(self):
        got = bm25([{'id': 'a', 'text': 'x y'}, {'id': 'b', 'text': 'z'}], 'x')
        self.assertEqual([x[0] for x in got], ['a'])

    def test_empty(self):
        self.assertEqual(bm25([], 'x'), [])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import math
import unittest
from bm25 import bm25


class Hidden(unittest.TestCase):
    def test_formula(self):
        docs = [{'id': 'a', 'text': 'x y'}, {'id': 'b', 'text': 'x'}]
        got = dict(bm25(docs, 'x'))
        idf = math.log(1 + (2 - 2 + 0.5) / (2 + 0.5))
        avgdl = 1.5
        a = idf * 1 * 2.2 / (1 + 1.2 * (0.25 + 0.75 * 2 / avgdl))
        b = idf * 1 * 2.2 / (1 + 1.2 * (0.25 + 0.75 * 1 / avgdl))
        self.assertAlmostEqual(got['a'], a)
        self.assertAlmostEqual(got['b'], b)

    def test_shorter_doc_wins(self):
        docs = [{'id': 'a', 'text': 'x y'}, {'id': 'b', 'text': 'x'}]
        self.assertEqual([x[0] for x in bm25(docs, 'x')], ['b', 'a'])

    def test_tie_break_by_id(self):
        docs = [{'id': 'b', 'text': 'x'}, {'id': 'a', 'text': 'x'}]
        self.assertEqual([x[0] for x in bm25(docs, 'x')], ['a', 'b'])

    def test_duplicate_query_terms(self):
        docs = [{'id': 'a', 'text': 'x'}, {'id': 'b', 'text': 'x x'}]
        one = dict(bm25(docs, 'x'))['a']
        two = dict(bm25(docs, 'x x'))['a']
        self.assertAlmostEqual(two, one * 2)

    def test_top_k_and_empty(self):
        docs = [{'id': 'a', 'text': 'x'}, {'id': 'b', 'text': 'x'}]
        self.assertEqual(len(bm25(docs, 'x', top_k=1)), 1)
        self.assertEqual(bm25(docs, ''), [])


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'bm25.py': P`
import math


def bm25(docs, query, k1=1.2, b=0.75, top_k=None):
    terms = query.lower().split()
    if not docs or not terms:
        return []
    tokenized = [doc['text'].lower().split() for doc in docs]
    n = len(docs)
    avgdl = sum(len(words) for words in tokenized) / n
    scores = []
    for doc, words in zip(docs, tokenized):
        dl = len(words)
        score = 0.0
        for term in terms:
            df = sum(1 for w in tokenized if term in w)
            if df == 0:
                continue
            tf = words.count(term)
            if tf == 0:
                continue
            idf = math.log(1 + (n - df + 0.5) / (df + 0.5))
            score += idf * tf * (k1 + 1) / (tf + k1 * (1 - b + b * dl / avgdl))
        if score > 0:
            scores.append((doc['id'], score))
    scores.sort(key=lambda x: (-x[1], x[0]))
    return scores[:top_k] if top_k is not None else scores
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'json-schema-subset',
    lang: 'python',
    issue: P`
JSON Schema 子集校验。validate(instance, schema, root=None) 返回错误列表，按 JSON Pointer 排序。

支持的关键字：
- type：string / number / integer / boolean / array / object / null；integer 也接受不带小数部分的 float（1.0 算 integer，1.5 不算）。
- required：[...]，缺字段报错，指针指向对象本身。
- properties：逐个校验子字段。
- additionalProperties: false：出现没在 properties 里的字段就报错。
- items：数组每项都按这个 schema 校验。
- enum：[...]，值必须在里面（用 == 比，但 True 和 1 不算相等）。
- minimum：数字下限。
- oneOf：[...]，必须正好有一个子 schema 通过。
- $ref：'#/definitions/xxx'，从 root（默认就是 schema 自己）里找。

错误是 {"path": 指针, "message": 字符串}；指针用 /a/0/b 这种形式，根是空串。
同一个节点只报第一条类型错误，不要继续往它下面钻。

例：
  validate({'a': 1}, {'type': 'object', 'properties': {'a': {'type': 'string'}}})
    == [{'path': '/a', 'message': '类型应为 string'}]
`,
    files: {
      'schema.py': P`
def validate(instance, schema, root=None):
    if schema.get('type') == 'object' and not isinstance(instance, dict):
        return [{'path': '', 'message': '类型应为 object'}]
    if schema.get('type') == 'string' and not isinstance(instance, str):
        return [{'path': '', 'message': '类型应为 string'}]
    return []
`,
      'test_visible.py': P`
import unittest
from schema import validate


class Visible(unittest.TestCase):
    def test_ok(self):
        self.assertEqual(validate({'a': 'x'}, {'type': 'object', 'properties': {'a': {'type': 'string'}}}), [])

    def test_wrong_type(self):
        self.assertEqual(validate(1, {'type': 'string'}), [{'path': '', 'message': '类型应为 string'}])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from schema import validate


class Hidden(unittest.TestCase):
    def test_nested_pointer(self):
        got = validate({'a': 1}, {'type': 'object', 'properties': {'a': {'type': 'string'}}})
        self.assertEqual(got, [{'path': '/a', 'message': '类型应为 string'}])

    def test_required(self):
        got = validate({}, {'type': 'object', 'required': ['a']})
        self.assertEqual(got[0]['path'], '')

    def test_additional_properties(self):
        schema = {'type': 'object', 'properties': {'a': {}}, 'additionalProperties': False}
        got = validate({'a': 1, 'b': 2}, schema)
        self.assertEqual([e['path'] for e in got], ['/b'])
        self.assertTrue(got[0]['message'])

    def test_items(self):
        schema = {'type': 'array', 'items': {'type': 'integer'}}
        got = validate([1, 2.0, 2.5], schema)
        self.assertEqual([e['path'] for e in got], ['/2'])
        self.assertIn('integer', got[0]['message'])

    def test_enum_and_bool(self):
        got = validate(1, {'enum': [True]})
        self.assertEqual([e['path'] for e in got], [''])
        self.assertTrue(got[0]['message'])

    def test_one_of(self):
        schema = {'oneOf': [{'type': 'string'}, {'type': 'integer'}]}
        self.assertEqual(validate('x', schema), [])
        self.assertEqual(validate(1, schema), [])
        self.assertEqual(len(validate(True, schema)), 1)

    def test_ref(self):
        schema = {'definitions': {'n': {'type': 'number', 'minimum': 5}},
                  'type': 'object', 'properties': {'a': {'$ref': '#/definitions/n'}}}
        self.assertEqual(validate({'a': 6}, schema), [])
        got = validate({'a': 1}, schema)
        self.assertEqual([e['path'] for e in got], ['/a'])
        self.assertTrue(got[0]['message'])

    def test_sorted(self):
        schema = {'type': 'object', 'properties': {'b': {'type': 'string'}, 'a': {'type': 'string'}}}
        got = validate({'b': 1, 'a': 2}, schema)
        self.assertEqual([e['path'] for e in got], ['/a', '/b'])


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'schema.py': P`
def _type_ok(value, kind):
    if kind == 'string':
        return isinstance(value, str)
    if kind == 'number':
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if kind == 'integer':
        return (isinstance(value, int) and not isinstance(value, bool)) or (
            isinstance(value, float) and value.is_integer())
    if kind == 'boolean':
        return isinstance(value, bool)
    if kind == 'array':
        return isinstance(value, list)
    if kind == 'object':
        return isinstance(value, dict)
    if kind == 'null':
        return value is None
    return True


def _same(a, b):
    if isinstance(a, bool) != isinstance(b, bool):
        return False
    return a == b


def _resolve(schema, root):
    while '$ref' in schema:
        ref = schema['$ref']
        if not ref.startswith('#/'):
            break
        cur = root
        for part in ref[2:].split('/'):
            cur = cur[part]
        schema = cur
    return schema


def _validate(instance, schema, root, path, errors):
    schema = _resolve(schema, root)
    kind = schema.get('type')
    if kind and not _type_ok(instance, kind):
        errors.append({'path': path, 'message': '类型应为 %s' % kind})
        return
    if 'enum' in schema and not any(_same(instance, v) for v in schema['enum']):
        errors.append({'path': path, 'message': '不在枚举里'})
        return
    if 'oneOf' in schema:
        ok = 0
        for sub in schema['oneOf']:
            sub_errors = []
            _validate(instance, sub, root, path, sub_errors)
            if not sub_errors:
                ok += 1
        if ok != 1:
            errors.append({'path': path, 'message': 'oneOf 要正好命中一个'})
            return
    if isinstance(instance, dict):
        for key in schema.get('required', []):
            if key not in instance:
                errors.append({'path': path, 'message': '缺少字段 %s' % key})
        props = schema.get('properties', {})
        if schema.get('additionalProperties') is False:
            for key in instance:
                if key not in props:
                    errors.append({'path': path + '/' + key, 'message': '不允许的字段'})
        for key, sub in props.items():
            if key in instance:
                _validate(instance[key], sub, root, path + '/' + key, errors)
    if isinstance(instance, list) and 'items' in schema:
        for i, item in enumerate(instance):
            _validate(item, schema['items'], root, path + '/%d' % i, errors)
    if 'minimum' in schema and isinstance(instance, (int, float)) and not isinstance(instance, bool):
        if instance < schema['minimum']:
            errors.append({'path': path, 'message': '小于最小值'})


def validate(instance, schema, root=None):
    errors = []
    _validate(instance, schema, root or schema, '', errors)
    return sorted(errors, key=lambda e: e['path'])
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'sql-where',
    lang: 'python',
    issue: P`
迷你查询。query(rows, sql) 支持：

  SELECT a, b FROM t WHERE a > 1 AND b IS NOT NULL ORDER BY a DESC, b ASC LIMIT 2

- SELECT 的列用逗号分隔，* 表示全部列。
- WHERE 支持 = != > >= < <=、IS NULL、IS NOT NULL，用 AND / OR 连接（AND 优先）。
- 和 NULL 比较（=、> 等）结果都是未知，不选中；只有 IS NULL / IS NOT NULL 能判断 NULL。
- 字符串值用单引号，数字当 int / float；NULL 关键字是空值。
- ORDER BY 支持多列，每列可以 DESC；NULL 永远排在最后（不管 ASC 还是 DESC）。
- LIMIT 取前 n 条；没有 ORDER BY 时保持原顺序。
- 语法不对抛 ValueError。

例：
  rows = [{'a': 1, 'b': None}, {'a': 2, 'b': 'x'}]
  query(rows, "SELECT a FROM t WHERE b IS NOT NULL") == [{'a': 2}]
`,
    files: {
      'sql.py': P`
import re


def query(rows, sql):
    m = re.match(r'SELECT (.+) FROM \w+(?: WHERE (.+))?', sql)
    if not m:
        raise ValueError('看不懂')
    cols = [c.strip() for c in m.group(1).split(',')]
    where = m.group(2)
    out = []
    for row in rows:
        if where:
            key, _, value = where.partition('=')
            if str(row.get(key.strip())) != value.strip().strip("'"):
                continue
        out.append({c: row.get(c) for c in cols})
    return out
`,
      'test_visible.py': P`
import unittest
from sql import query


ROWS = [{'a': 1, 'b': 'x'}, {'a': 2, 'b': 'y'}]


class Visible(unittest.TestCase):
    def test_all(self):
        self.assertEqual(query(ROWS, 'SELECT a FROM t'), [{'a': 1}, {'a': 2}])

    def test_where(self):
        self.assertEqual(query(ROWS, "SELECT a FROM t WHERE b = 'x'"), [{'a': 1}])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from sql import query


ROWS = [
    {'a': 1, 'b': None},
    {'a': 2, 'b': 'x'},
    {'a': 3, 'b': 'y'},
]


class Hidden(unittest.TestCase):
    def test_is_null(self):
        self.assertEqual(query(ROWS, 'SELECT a FROM t WHERE b IS NULL'), [{'a': 1}])
        self.assertEqual(query(ROWS, 'SELECT a FROM t WHERE b IS NOT NULL'), [{'a': 2}, {'a': 3}])

    def test_null_comparison_is_unknown(self):
        self.assertEqual(query(ROWS, 'SELECT a FROM t WHERE b != NULL'), [])
        self.assertEqual(query(ROWS, 'SELECT a FROM t WHERE a > NULL'), [])

    def test_and_or_precedence(self):
        got = query(ROWS, "SELECT a FROM t WHERE b = 'x' OR b = 'y' AND a = 3")
        self.assertEqual([r['a'] for r in got], [2, 3])

    def test_order_and_nulls_last(self):
        got = query(ROWS, 'SELECT a FROM t ORDER BY b DESC')
        self.assertEqual([r['a'] for r in got], [3, 2, 1])

    def test_multi_order_and_limit(self):
        rows = [{'a': 1, 'b': 2}, {'a': 1, 'b': 1}, {'a': 2, 'b': 0}]
        got = query(rows, 'SELECT a, b FROM t ORDER BY a DESC, b ASC LIMIT 2')
        self.assertEqual(got, [{'a': 2, 'b': 0}, {'a': 1, 'b': 1}])

    def test_star(self):
        self.assertEqual(query(ROWS, 'SELECT * FROM t LIMIT 1'), [ROWS[0]])

    def test_bad_sql(self):
        with self.assertRaises(ValueError):
            query(ROWS, 'DELETE FROM t')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'sql.py': P`
import re

OPS = ['>=', '<=', '!=', '=', '>', '<']


def _value(text):
    text = text.strip()
    if text == 'NULL':
        return None
    if text.startswith("'") and text.endswith("'"):
        return text[1:-1].replace("''", "'")
    try:
        return int(text)
    except ValueError:
        return float(text)


def _compare(row, token):
    for op in OPS:
        at = token.find(op)
        if at > 0:
            col = token[:at].strip()
            val = _value(token[at + len(op):])
            left = row.get(col)
            if left is None or val is None:
                return False
            if op == '=':
                return left == val
            if op == '!=':
                return left != val
            if op == '>':
                return left > val
            if op == '<':
                return left < val
            if op == '>=':
                return left >= val
            return left <= val
    if ' IS NOT NULL' in token:
        return row.get(token.replace(' IS NOT NULL', '').strip()) is not None
    if ' IS NULL' in token:
        return row.get(token.replace(' IS NULL', '').strip()) is None
    raise ValueError('看不懂条件：%s' % token)


def _where(row, text):
    for part in text.split(' OR '):
        if all(_compare(row, t) for t in part.split(' AND ')):
            return True
    return False


def query(rows, sql):
    m = re.fullmatch(r'SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY (.+?))?(?: LIMIT (\d+))?', sql.strip())
    if not m:
        raise ValueError('看不懂 SQL')
    cols, _table, where, order, limit = m.groups()
    out = [row for row in rows if not where or _where(row, where)]
    if order:
        for term in reversed([t.strip() for t in order.split(',')]):
            name, _, direction = term.partition(' ')
            desc = direction.upper() == 'DESC'
            present = [r for r in out if r.get(name) is not None]
            missing = [r for r in out if r.get(name) is None]
            present.sort(key=lambda r: r[name], reverse=desc)
            out = present + missing
    if limit:
        out = out[:int(limit)]
    if cols.strip() == '*':
        return [dict(r) for r in out]
    names = [c.strip() for c in cols.split(',')]
    return [{n: r.get(n) for n in names} for r in out]
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'shell-split',
    lang: 'python',
    issue: P`
shell 风格的参数拆分和还原。split(cmd) 和 join(args)。

split：
1. 空白分隔参数（连续空白算一个）。
2. 单引号里所有字符都是字面量，包括反斜杠。
3. 双引号里 \" 和 \\ 是转义，其它反斜杠保持原样。
4. 引号外面反斜杠转义下一个字符（包括空格）。
5. 空引号产生一个空字符串参数（'' 和 "" 都是）。
6. 引号没闭合抛 ValueError。
7. 引号可以和别的字符拼在一起：a"b c"d → 一个参数 ab cd。

join：
- 不需要引号的参数原样输出（只含字母数字和 _ - . / : = @ 的）。
- 其它参数用单引号包起来，内部的单引号写成 '\''。
- 空字符串输出 ''。

例：
  split("a 'b c' \"d e\"") == ['a', 'b c', 'd e']
  split("a\ b") == ['a b']
  join(['a b', 'c']) == "'a b' c"
`,
    files: {
      'shell.py': P`
def split(cmd):
    return cmd.split()


def join(args):
    return ' '.join(args)
`,
      'test_visible.py': P`
import unittest
from shell import join, split


class Visible(unittest.TestCase):
    def test_plain(self):
        self.assertEqual(split('a b'), ['a', 'b'])

    def test_join_plain(self):
        self.assertEqual(join(['a', 'b']), 'a b')


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from shell import join, split


class Hidden(unittest.TestCase):
    def test_quotes(self):
        self.assertEqual(split("a 'b c' \"d e\""), ['a', 'b c', 'd e'])

    def test_backslash_outside(self):
        self.assertEqual(split('a\\ b'), ['a b'])

    def test_single_quote_literal(self):
        self.assertEqual(split("'a\\b'"), ['a\\b'])

    def test_double_quote_escapes(self):
        self.assertEqual(split('"a\\"b"'), ['a"b'])
        self.assertEqual(split('"a\\\\b"'), ['a\\b'])

    def test_empty_quotes(self):
        self.assertEqual(split("'' \"\""), ['', ''])

    def test_concatenated(self):
        self.assertEqual(split('a"b c"d'), ['ab cd'])

    def test_unclosed(self):
        with self.assertRaises(ValueError):
            split("'abc")

    def test_join(self):
        self.assertEqual(join(['a b', 'c']), "'a b' c")
        self.assertEqual(join(['']), "''")
        self.assertEqual(join(["a'b"]), "'a'\\''b'")

    def test_roundtrip(self):
        args = ['a b', "c'd", '', 'plain']
        self.assertEqual(split(join(args)), args)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'shell.py': P`
SAFE = set('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-./:=@')


def split(cmd):
    out = []
    cur = ''
    started = False
    i = 0
    while i < len(cmd):
        ch = cmd[i]
        if ch in ' \t\n':
            if started:
                out.append(cur)
                cur = ''
                started = False
            i += 1
            continue
        started = True
        if ch == "'":
            end = cmd.find("'", i + 1)
            if end < 0:
                raise ValueError('单引号没有闭合')
            cur += cmd[i + 1:end]
            i = end + 1
            continue
        if ch == '"':
            i += 1
            while i < len(cmd) and cmd[i] != '"':
                if cmd[i] == '\\' and i + 1 < len(cmd) and cmd[i + 1] in '"\\':
                    cur += cmd[i + 1]
                    i += 2
                else:
                    cur += cmd[i]
                    i += 1
            if i >= len(cmd):
                raise ValueError('双引号没有闭合')
            i += 1
            continue
        if ch == '\\':
            if i + 1 >= len(cmd):
                raise ValueError('反斜杠后面没有东西')
            cur += cmd[i + 1]
            i += 2
            continue
        cur += ch
        i += 1
    if started:
        out.append(cur)
    return out


def join(args):
    parts = []
    for arg in args:
        if arg and all(ch in SAFE for ch in arg):
            parts.append(arg)
        else:
            parts.append("'" + arg.replace("'", "'\\''") + "'")
    return ' '.join(parts)
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },
];
