// Hard 50 · 第二批：文本、编码与格式（10 题）
// 这一批的难点几乎全在「按显示宽度算」和「规范里那些不起眼的一句话」：CJK 算两格、转义管道不算分隔符、
// 预发布版本只在同号段才参与比较、截断 ANSI 不能把转义序列劈开。
const P = String.raw;

export const tasks = [
  {
    name: 'display-width',
    lang: 'python',
    issue: P`
算字符串在终端里占几格。width(text) 返回整数。

规则：
1. East Asian Width 是 W 或 F 的字符算 2 格（汉字、全角标点、大部分 emoji）。
2. 组合记号（Unicode 类别 Mn、Me）算 0 格。
3. 格式字符（类别 Cf，包括零宽连接符 U+200D）算 0 格。
4. 控制字符（类别 Cc，包括换行、制表符）抛 ValueError。
5. 其它算 1 格。空串是 0。
6. 不合并 emoji 组合序列，按码位累加（一家四口的 emoji 会算成 6 格，这是约定，不是 bug）。

例：
  width('abc') == 3
  width('中文') == 4
  width('e' + '\u0301') == 1
  width('🇨🇳') == 2
`,
    files: {
      'width.py': P`
def width(text):
    return len(text)
`,
      'test_visible.py': P`
import unittest
from width import width


class Visible(unittest.TestCase):
    def test_ascii(self):
        self.assertEqual(width('abc'), 3)

    def test_empty(self):
        self.assertEqual(width(''), 0)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from width import width


class Hidden(unittest.TestCase):
    def test_cjk(self):
        self.assertEqual(width('中文'), 4)
        self.assertEqual(width('a中b'), 4)

    def test_fullwidth_punctuation(self):
        self.assertEqual(width('，。'), 4)

    def test_combining(self):
        self.assertEqual(width('e\u0301'), 1)
        self.assertEqual(width('a\u0308\u0304b'), 2)

    def test_format_chars(self):
        self.assertEqual(width('a\u200db'), 2)

    def test_flag(self):
        self.assertEqual(width('\U0001F1E8\U0001F1F3'), 2)

    def test_control_raises(self):
        with self.assertRaises(ValueError):
            width('a\nb')
        with self.assertRaises(ValueError):
            width('\t')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'width.py': P`
import unicodedata


def width(text):
    total = 0
    for ch in text:
        cat = unicodedata.category(ch)
        if cat == 'Cc':
            raise ValueError('控制字符没有显示宽度：%r' % ch)
        if cat in ('Mn', 'Me', 'Cf'):
            continue
        total += 2 if unicodedata.east_asian_width(ch) in ('W', 'F') else 1
    return total
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'wrap-width',
    lang: 'python',
    issue: P`
按显示宽度折行（宽度算法同 display-width：CJK 2 格、组合记号 0 格）。wrap(text, width) 返回行列表。

1. 原有换行是硬换行，必须保留（空行也保留成空串）。
2. 英文在空格处断行，断点处的空格丢掉；连续空格只当一个分隔。
3. 一个词比 width 还宽，就按宽度硬切，但不能把宽字符切开（宁可这行少一格）。
4. 中文可以在任意两个汉字之间断行。
5. 行首禁则：一行不能以 。，、；：！？）】」』 开头。如果按宽度该断在这里，把标点留在上一行（上一行可以因此超宽一格）。
6. width < 1 抛 ValueError。

例（width=4）：
  wrap('ab cd', 4) == ['ab', 'cd']
  wrap('中文字', 4) == ['中文', '字']
  wrap('中文。', 4) == ['中文。']
`,
    files: {
      'wrap.py': P`
def wrap(text, width):
    if width < 1:
        raise ValueError('宽度至少是 1')
    lines = []
    for para in text.split('\n'):
        while len(para) > width:
            lines.append(para[:width])
            para = para[width:]
        lines.append(para)
    return lines
`,
      'test_visible.py': P`
import unittest
from wrap import wrap


class Visible(unittest.TestCase):
    def test_short(self):
        self.assertEqual(wrap('ab cd', 10), ['ab cd'])

    def test_hard_newline(self):
        self.assertEqual(wrap('a\nb', 10), ['a', 'b'])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from wrap import wrap


class Hidden(unittest.TestCase):
    def test_words(self):
        self.assertEqual(wrap('ab cd', 4), ['ab', 'cd'])
        self.assertEqual(wrap('ab   cd', 4), ['ab', 'cd'])

    def test_cjk(self):
        self.assertEqual(wrap('中文字', 4), ['中文', '字'])

    def test_kinsoku(self):
        self.assertEqual(wrap('中文。', 4), ['中文。'])
        self.assertEqual(wrap('中文，好', 4), ['中文，', '好'])

    def test_long_word(self):
        self.assertEqual(wrap('abcdefg', 3), ['abc', 'def', 'g'])

    def test_wide_char_not_split(self):
        self.assertEqual(wrap('中中中', 3), ['中', '中', '中'])

    def test_empty_line_kept(self):
        self.assertEqual(wrap('a\n\nb', 10), ['a', '', 'b'])

    def test_bad_width(self):
        with self.assertRaises(ValueError):
            wrap('x', 0)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'wrap.py': P`
import unicodedata

NO_START = set('。，、；：！？）】」』')


def _w(ch):
    if unicodedata.category(ch) in ('Mn', 'Me', 'Cf'):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ('W', 'F') else 1


def _tokens(para):
    out = []
    word = ''
    for ch in para:
        if ch == ' ':
            if word:
                out.append(word)
                word = ''
            if out and out[-1] != ' ':
                out.append(' ')
        elif _w(ch) == 2 or ch in NO_START:
            if word:
                out.append(word)
                word = ''
            out.append(ch)
        else:
            word += ch
    if word:
        out.append(word)
    return out


def _split_long(token, width):
    parts = []
    cur = ''
    used = 0
    for ch in token:
        w = _w(ch)
        if used + w > width and cur:
            parts.append(cur)
            cur, used = '', 0
        cur += ch
        used += w
    if cur:
        parts.append(cur)
    return parts


def wrap(text, width):
    if width < 1:
        raise ValueError('宽度至少是 1')
    lines = []
    for para in text.split('\n'):
        if para == '':
            lines.append('')
            continue
        cur = ''
        used = 0
        for token in _tokens(para):
            if token == ' ':
                if cur and used + 1 <= width:
                    cur += ' '
                    used += 1
                elif cur:
                    lines.append(cur.rstrip())
                    cur, used = '', 0
                continue
            pieces = _split_long(token, width) if _w(token[0]) <= 1 and len(token) > 1 else [token]
            for piece in pieces:
                w = sum(_w(c) for c in piece)
                if cur and used + w > width:
                    if piece in NO_START and len(cur) > 1:
                        cur += piece
                        lines.append(cur)
                        cur, used = '', 0
                        continue
                    lines.append(cur.rstrip())
                    cur, used = '', 0
                cur += piece
                used += w
        if cur:
            lines.append(cur.rstrip())
    return lines
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'md-table-align',
    lang: 'python',
    issue: P`
把二维数据排成 Markdown 表格，按显示宽度对齐（CJK 2 格）。

format_table(headers, rows, aligns)：
1. headers 是列名列表；rows 是等长的字符串行；aligns 是每列的 'left' / 'right' / 'center'。
2. 每列宽度 = 该列所有单元格（含表头）显示宽度的最大值，至少 3（分隔行要放得下 ---）。
3. 单元格里的 | 必须转义成 \|；反斜杠本身不转义。
4. 行格式：| 内容 | 内容 |，单元格按对齐补空格：left 右边补，right 左边补，center 左右尽量均分（多出来的那个空格放右边）。
5. 分隔行：left 是 ---，right 是 ---:，center 是 :---:，长度等于列宽。
6. 返回的字符串以换行结尾。

例：
  format_table(['名称', 'n'], [['中文', '1']], ['left', 'right'])
  第一行是 | 名称 | n |，第二行是 | ---- | -: | 之类按宽度算出来的分隔行。
`,
    files: {
      'table.py': P`
def _pad(text, width, align):
    if align == 'right':
        return text.rjust(width)
    if align == 'center':
        left = (width - len(text)) // 2
        return ' ' * left + text + ' ' * (width - len(text) - left)
    return text.ljust(width)


def format_table(headers, rows, aligns):
    widths = [max(len(str(r[i])) for r in [headers] + rows) for i in range(len(headers))]
    out = []
    for row in [headers] + rows:
        out.append('| ' + ' | '.join(_pad(str(c), widths[i], aligns[i]) for i, c in enumerate(row)) + ' |')
        if row is headers:
            sep = []
            for i, w in enumerate(widths):
                sep.append({'left': '-' * w, 'right': '-' * (w - 1) + ':', 'center': ':' + '-' * (w - 2) + ':'}[aligns[i]])
            out.append('| ' + ' | '.join(sep) + ' |')
    return '\n'.join(out) + '\n'
`,
      'test_visible.py': P`
import unittest
from table import format_table


class Visible(unittest.TestCase):
    def test_ascii(self):
        got = format_table(['aaa', 'bbb'], [['1', '22']], ['left', 'left'])
        self.assertEqual(got.splitlines()[0], '| aaa | bbb |')
        self.assertEqual(got.splitlines()[1], '| --- | --- |')
        self.assertEqual(got.splitlines()[2], '| 1   | 22  |')


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from table import format_table


class Hidden(unittest.TestCase):
    def test_cjk_width(self):
        got = format_table(['名称', 'n'], [['中文', '1']], ['left', 'right'])
        lines = got.splitlines()
        self.assertEqual(lines[0], '| 名称 |   n |')
        self.assertEqual(lines[1], '| ---- | --: |')
        self.assertEqual(lines[2], '| 中文 |   1 |')

    def test_alignment(self):
        got = format_table(['a', 'b', 'c'], [['1', '2', '3']], ['left', 'right', 'center'])
        lines = got.splitlines()
        self.assertEqual(lines[0], '| a   |   b |  c  |')
        self.assertEqual(lines[1], '| --- | --: | :-: |')
        self.assertEqual(lines[2], '| 1   |   2 |  3  |')

    def test_escaped_pipe(self):
        got = format_table(['x'], [['a|b']], ['left'])
        self.assertIn('a\\|b', got)

    def test_center_extra_space_right(self):
        got = format_table(['x'], [['ab']], ['center'])
        lines = got.splitlines()
        self.assertEqual(lines[2], '| ab  |')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'table.py': P`
import unicodedata


def _w(text):
    total = 0
    for ch in text:
        if unicodedata.category(ch) in ('Mn', 'Me', 'Cf'):
            continue
        total += 2 if unicodedata.east_asian_width(ch) in ('W', 'F') else 1
    return total


def _esc(text):
    return text.replace('|', '\\|')


def _pad(text, width, align):
    gap = width - _w(text)
    if align == 'right':
        return ' ' * gap + text
    if align == 'center':
        left = gap // 2
        return ' ' * left + text + ' ' * (gap - left)
    return text + ' ' * gap


def format_table(headers, rows, aligns):
    cells = [[_esc(str(c)) for c in row] for row in [headers] + rows]
    widths = [max(3, max(_w(row[i]) for row in cells)) for i in range(len(headers))]
    sep = []
    for i, w in enumerate(widths):
        if aligns[i] == 'right':
            sep.append('-' * (w - 1) + ':')
        elif aligns[i] == 'center':
            sep.append(':' + '-' * (w - 2) + ':')
        else:
            sep.append('-' * w)
    out = []
    for n, row in enumerate(cells):
        out.append('| ' + ' | '.join(_pad(row[i], widths[i], aligns[i]) for i in range(len(headers))) + ' |')
        if n == 0:
            out.append('| ' + ' | '.join(sep) + ' |')
    return '\n'.join(out) + '\n'
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'json-pointer-patch',
    lang: 'python',
    issue: P`
按 RFC 6902 打 JSON Patch。apply_patch(doc, patch) 返回新文档，不改传进来的 doc。

支持 add / remove / replace / move / copy / test。
- 路径是 JSON Pointer：空串是根，/a/b 是键，/0 是数组下标，- 表示数组末尾追加。
- add 到数组下标就是插入，后面的元素往后挪；下标等于数组长度也可以；超过长度报 PatchError。
- remove / replace 目标不存在报 PatchError；数组下标越界也报。
- move 的 from 是 move 自己的路径，先从 from 取出来再删，再 add 到 path；path 是 from 的子路径报 PatchError。
- test 不相等报 PatchError（相等按 Python 的 == 算，但 True 和 1 不算相等）。
- 指针里的 ~1 还原成 /，~0 还原成 ~。
- 出错统一抛 PatchError（自定义异常，带 path 属性）。

例：
  apply_patch({'a': [1, 2]}, [{'op': 'add', 'path': '/a/-', 'value': 3}]) == {'a': [1, 2, 3]}
  apply_patch({'a': 1}, [{'op': 'test', 'path': '/a', 'value': 2}]) 抛 PatchError
`,
    files: {
      'patch.py': P`
class PatchError(Exception):
    def __init__(self, path, message):
        super().__init__(message)
        self.path = path


def _walk(doc, path):
    cur = doc
    for part in path:
        cur = cur[part]
    return cur


def apply_patch(doc, patch):
    import copy
    doc = copy.deepcopy(doc)
    for op in patch:
        parts = [p for p in op['path'].split('/') if p]
        if op['op'] == 'add':
            if not parts:
                doc = op['value']
                continue
            parent = _walk(doc, parts[:-1])
            if isinstance(parent, list):
                parent.insert(int(parts[-1]), op['value'])
            else:
                parent[parts[-1]] = op['value']
        elif op['op'] == 'replace':
            parent = _walk(doc, parts[:-1])
            parent[parts[-1]] = op['value']
        elif op['op'] == 'remove':
            parent = _walk(doc, parts[:-1])
            del parent[parts[-1]]
        else:
            raise PatchError(op['path'], '不支持的 op：%s' % op['op'])
    return doc
`,
      'test_visible.py': P`
import unittest
from patch import apply_patch


class Visible(unittest.TestCase):
    def test_add_and_replace(self):
        doc = {'a': 1}
        self.assertEqual(apply_patch(doc, [{'op': 'add', 'path': '/b', 'value': 2}]), {'a': 1, 'b': 2})
        self.assertEqual(apply_patch(doc, [{'op': 'replace', 'path': '/a', 'value': 9}]), {'a': 9})

    def test_remove(self):
        self.assertEqual(apply_patch({'a': 1}, [{'op': 'remove', 'path': '/a'}]), {})


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from patch import PatchError, apply_patch


class Hidden(unittest.TestCase):
    def test_append_and_insert(self):
        self.assertEqual(apply_patch({'a': [1, 2]}, [{'op': 'add', 'path': '/a/-', 'value': 3}]), {'a': [1, 2, 3]})
        self.assertEqual(apply_patch({'a': [1, 2]}, [{'op': 'add', 'path': '/a/0', 'value': 0}]), {'a': [0, 1, 2]})

    def test_test_op(self):
        with self.assertRaises(PatchError):
            apply_patch({'a': 1}, [{'op': 'test', 'path': '/a', 'value': 2}])
        self.assertEqual(apply_patch({'a': 1}, [{'op': 'test', 'path': '/a', 'value': 1}]), {'a': 1})

    def test_test_bool_not_int(self):
        with self.assertRaises(PatchError):
            apply_patch({'a': True}, [{'op': 'test', 'path': '/a', 'value': 1}])

    def test_move(self):
        doc = {'a': {'x': 1}, 'b': {}}
        got = apply_patch(doc, [{'op': 'move', 'from': '/a/x', 'path': '/b/y'}])
        self.assertEqual(got, {'a': {}, 'b': {'y': 1}})

    def test_copy(self):
        doc = {'a': {'x': 1}}
        got = apply_patch(doc, [{'op': 'copy', 'from': '/a', 'path': '/b'}])
        self.assertEqual(got, {'a': {'x': 1}, 'b': {'x': 1}})
        got['b']['x'] = 9
        self.assertEqual(got['a']['x'], 1)

    def test_remove_missing(self):
        with self.assertRaises(PatchError):
            apply_patch({'a': 1}, [{'op': 'remove', 'path': '/z'}])

    def test_array_out_of_range(self):
        with self.assertRaises(PatchError):
            apply_patch({'a': [1]}, [{'op': 'add', 'path': '/a/5', 'value': 2}])

    def test_pointer_escapes(self):
        doc = {'a/b': {'c~d': 1}}
        got = apply_patch(doc, [{'op': 'replace', 'path': '/a~1b/c~0d', 'value': 2}])
        self.assertEqual(got, {'a/b': {'c~d': 2}})

    def test_input_not_mutated(self):
        doc = {'a': [1]}
        apply_patch(doc, [{'op': 'add', 'path': '/a/-', 'value': 2}])
        self.assertEqual(doc, {'a': [1]})


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'patch.py': P`
import copy


class PatchError(Exception):
    def __init__(self, path, message):
        super().__init__(message)
        self.path = path


def _parts(path):
    if path == '':
        return []
    if not path.startswith('/'):
        raise PatchError(path, '指针必须以 / 开头')
    return [p.replace('~1', '/').replace('~0', '~') for p in path.split('/')[1:]]


def _get(doc, parts, path):
    cur = doc
    for p in parts:
        if isinstance(cur, list):
            try:
                cur = cur[int(p)]
            except (ValueError, IndexError):
                raise PatchError(path, '数组下标不对：%s' % p)
        elif isinstance(cur, dict) and p in cur:
            cur = cur[p]
        else:
            raise PatchError(path, '路径不存在：%s' % p)
    return cur


def _add(doc, parts, value, path):
    if not parts:
        return value
    parent = _get(doc, parts[:-1], path)
    key = parts[-1]
    if isinstance(parent, list):
        if key == '-':
            parent.append(value)
            return doc
        try:
            at = int(key)
        except ValueError:
            raise PatchError(path, '数组下标不对：%s' % key)
        if at < 0 or at > len(parent):
            raise PatchError(path, '数组下标越界：%d' % at)
        parent.insert(at, value)
        return doc
    if not isinstance(parent, dict):
        raise PatchError(path, '父节点不是对象或数组')
    parent[key] = value
    return doc


def _remove(doc, parts, path):
    if not parts:
        raise PatchError(path, '不能删除根')
    parent = _get(doc, parts[:-1], path)
    key = parts[-1]
    if isinstance(parent, list):
        try:
            at = int(key)
            parent.pop(at)
        except (ValueError, IndexError):
            raise PatchError(path, '数组下标不对：%s' % key)
        return doc
    if not isinstance(parent, dict) or key not in parent:
        raise PatchError(path, '路径不存在：%s' % key)
    del parent[key]
    return doc


def _same(a, b):
    if isinstance(a, bool) != isinstance(b, bool):
        return False
    return a == b


def apply_patch(doc, patch):
    doc = copy.deepcopy(doc)
    for op in patch:
        kind = op.get('op')
        path = op.get('path', '')
        parts = _parts(path)
        if kind == 'add':
            doc = _add(doc, parts, copy.deepcopy(op['value']), path)
        elif kind == 'remove':
            doc = _remove(doc, parts, path)
        elif kind == 'replace':
            _get(doc, parts, path)
            doc = _remove(doc, parts, path)
            doc = _add(doc, parts, copy.deepcopy(op['value']), path)
        elif kind == 'move':
            src = _parts(op['from'])
            if src[:len(parts)] == parts and len(src) > len(parts):
                raise PatchError(path, '不能把节点移到自己的子路径')
            value = copy.deepcopy(_get(doc, src, op['from']))
            doc = _remove(doc, src, op['from'])
            doc = _add(doc, parts, value, path)
        elif kind == 'copy':
            value = copy.deepcopy(_get(doc, _parts(op['from']), op['from']))
            doc = _add(doc, parts, value, path)
        elif kind == 'test':
            if not _same(_get(doc, parts, path), op['value']):
                raise PatchError(path, 'test 不相等')
        else:
            raise PatchError(path, '不支持的 op：%s' % kind)
    return doc
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'json-merge-patch',
    lang: 'python',
    issue: P`
按 RFC 7386 合并 JSON。merge_patch(target, patch) 返回新对象，不改入参。

1. patch 里值为 null 的键表示删除这个键；键本来就没有就什么也不做。
2. 两边都是对象就递归合并。
3. 其它情况（数组、标量、类型不一样）直接用 patch 的值整个替换。
4. 空对象 patch 等于什么都不做，但要返回一份新的（可以安全改）。
5. target 不是对象时，patch 是对象就按「从空对象开始合并」处理。

例：
  merge_patch({'a': 1, 'b': {'x': 1, 'y': 2}}, {'b': {'x': None, 'z': 3}})
    == {'a': 1, 'b': {'y': 2, 'z': 3}}
  merge_patch({'a': [1, 2]}, {'a': [3]}) == {'a': [3]}
`,
    files: {
      'merge.py': P`
def merge_patch(target, patch):
    if not isinstance(target, dict) or not isinstance(patch, dict):
        return patch
    for key, value in patch.items():
        target[key] = value
    return target
`,
      'test_visible.py': P`
import unittest
from merge import merge_patch


class Visible(unittest.TestCase):
    def test_add(self):
        self.assertEqual(merge_patch({'a': 1}, {'b': 2}), {'a': 1, 'b': 2})

    def test_overwrite(self):
        self.assertEqual(merge_patch({'a': 1}, {'a': 2}), {'a': 2})


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from merge import merge_patch


class Hidden(unittest.TestCase):
    def test_null_deletes(self):
        self.assertEqual(merge_patch({'a': 1, 'b': 2}, {'a': None}), {'b': 2})

    def test_nested(self):
        got = merge_patch({'a': 1, 'b': {'x': 1, 'y': 2}}, {'b': {'x': None, 'z': 3}})
        self.assertEqual(got, {'a': 1, 'b': {'y': 2, 'z': 3}})

    def test_array_replaced(self):
        self.assertEqual(merge_patch({'a': [1, 2]}, {'a': [3]}), {'a': [3]})

    def test_type_change(self):
        self.assertEqual(merge_patch({'a': {'x': 1}}, {'a': 5}), {'a': 5})

    def test_empty_patch_is_new_copy(self):
        src = {'a': 1}
        got = merge_patch(src, {})
        self.assertEqual(got, src)
        got['a'] = 2
        self.assertEqual(src['a'], 1)

    def test_non_object_target(self):
        self.assertEqual(merge_patch(5, {'a': 1}), {'a': 1})

    def test_input_not_mutated(self):
        src = {'a': {'x': 1}}
        merge_patch(src, {'a': {'y': 2}})
        self.assertEqual(src, {'a': {'x': 1}})


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'merge.py': P`
import copy


def merge_patch(target, patch):
    if not isinstance(patch, dict):
        return copy.deepcopy(patch)
    if not isinstance(target, dict):
        target = {}
    out = copy.deepcopy(target)
    for key, value in patch.items():
        if value is None:
            out.pop(key, None)
        elif isinstance(value, dict):
            out[key] = merge_patch(out.get(key), value)
        else:
            out[key] = copy.deepcopy(value)
    return out
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'csv-rfc4180',
    lang: 'python',
    issue: P`
解析 CSV（RFC 4180 的常用子集）。parse_csv(text) 返回二维字符串列表。

1. 字段用逗号分隔，记录用 CRLF 或 LF 分隔；两种混用也要认。
2. 双引号包起来的字段可以包含逗号、换行和 "" （两个双引号表示一个双引号）。
3. 引号只有出现在字段最开头才算引号字段；前面有空格的引号按普通字符处理（引号会留在结果里）。
   引号字段前后的空格算字段内容的一部分，不要裁掉。
4. 行尾多一个逗号表示最后还有一个空字段。
5. 最后一行如果是空行（没有内容）就忽略；中间的空行解析成 ['']。
6. 引号没闭合抛 ValueError。

例：
  parse_csv('a,b\r\n1,2\r\n') == [['a', 'b'], ['1', '2']]
  parse_csv('a,',) == [['a', '']]
  parse_csv('"x,y",z') == [['x,y', 'z']]
`,
    files: {
      'csvparse.py': P`
def parse_csv(text):
    rows = []
    for line in text.splitlines():
        if line == '':
            continue
        rows.append(line.split(','))
    return rows
`,
      'test_visible.py': P`
import unittest
from csvparse import parse_csv


class Visible(unittest.TestCase):
    def test_simple(self):
        self.assertEqual(parse_csv('a,b\n1,2\n'), [['a', 'b'], ['1', '2']])

    def test_crlf(self):
        self.assertEqual(parse_csv('a,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from csvparse import parse_csv


class Hidden(unittest.TestCase):
    def test_quoted_comma(self):
        self.assertEqual(parse_csv('"x,y",z'), [['x,y', 'z']])

    def test_escaped_quote(self):
        self.assertEqual(parse_csv('"a""b",c'), [['a"b', 'c']])

    def test_newline_inside_quotes(self):
        self.assertEqual(parse_csv('"a\nb",c'), [['a\nb', 'c']])

    def test_trailing_empty(self):
        self.assertEqual(parse_csv('a,'), [['a', '']])
        self.assertEqual(parse_csv('a,,b'), [['a', '', 'b']])

    def test_spaces_preserved(self):
        self.assertEqual(parse_csv(' "a" , b'), [[' "a" ', ' b']])

    def test_unclosed_quote(self):
        with self.assertRaises(ValueError):
            parse_csv('"abc')

    def test_blank_line_in_middle(self):
        self.assertEqual(parse_csv('a\n\nb'), [['a'], [''], ['b']])

    def test_mixed_endings(self):
        self.assertEqual(parse_csv('a\r\n1\n2\r\n'), [['a'], ['1'], ['2']])


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'csvparse.py': P`
def parse_csv(text):
    rows = []
    row = []
    field = ''
    quoted = False
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if quoted:
            if ch == '"':
                if i + 1 < n and text[i + 1] == '"':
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
        if ch == '\r' or ch == '\n':
            row.append(field)
            rows.append(row)
            row, field = [], ''
            if ch == '\r' and i + 1 < n and text[i + 1] == '\n':
                i += 2
            else:
                i += 1
            continue
        field += ch
        i += 1
    if quoted:
        raise ValueError('引号没有闭合')
    if field != '' or row:
        row.append(field)
        rows.append(row)
    if rows and rows[-1] == ['']:
        rows.pop()
    return rows
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'semver-range',
    lang: 'python',
    issue: P`
语义化版本和范围判断。

parse(version) 返回 (major, minor, patch, prerelease_tuple, build)。prerelease 按点分段，
纯数字段当整数比，非数字当字符串比（数字段永远比非数字段小）；没有 prerelease 的版本比任何同号段的 prerelease 都大。
build 不参与比较。

satisfies(version, range_text)：
- 空格分隔的比较符是 AND，|| 分隔的是 OR。
- 支持 >=、>、<=、<、=、裸版本（等于）、^、~。
- ^1.2.3 表示 >=1.2.3 <2.0.0；^0.2.3 表示 >=0.2.3 <0.3.0；^0.0.3 表示 >=0.0.3 <0.0.4。
- ~1.2.3 表示 >=1.2.3 <1.3.0；~1.2 表示 >=1.2.0 <1.3.0。
- 预发布版本只有在范围里有一个比较符的 major.minor.patch 和它完全相同、且那个比较符自己带预发布时才算满足；
  否则预发布版本一律不满足。

例：
  satisfies('1.2.3', '^1.2.0') is True
  satisfies('2.0.0', '^1.2.0') is False
  satisfies('1.0.0-alpha', '>=1.0.0-alpha <1.0.0') is True
  satisfies('1.0.1-alpha', '>=1.0.0-alpha <1.0.0') is False
`,
    files: {
      'semver.py': P`
def parse(version):
    core = version.split('+')[0]
    pre = ()
    if '-' in core:
        core, pre_text = core.split('-', 1)
        pre = tuple(pre_text.split('.'))
    parts = core.split('.')
    return int(parts[0]), int(parts[1]), int(parts[2]), pre, ()


def compare(a, b):
    pa, pb = parse(a), parse(b)
    if pa[:3] != pb[:3]:
        return -1 if pa[:3] < pb[:3] else 1
    return 0


def satisfies(version, range_text):
    for alt in range_text.split('||'):
        ok = True
        for token in alt.split():
            token = token.strip()
            if token.startswith('>='):
                ok = ok and compare(version, token[2:]) >= 0
            elif token.startswith('<='):
                ok = ok and compare(version, token[2:]) <= 0
            elif token.startswith('>'):
                ok = ok and compare(version, token[1:]) > 0
            elif token.startswith('<'):
                ok = ok and compare(version, token[1:]) < 0
            elif token.startswith('^'):
                base = parse(token[1:])
                ok = ok and compare(version, token[1:]) >= 0 and parse(version)[0] == base[0]
            elif token.startswith('~'):
                base = parse(token[1:])
                ok = ok and compare(version, token[1:]) >= 0 and parse(version)[:2] == base[:2]
            else:
                ok = ok and compare(version, token.lstrip('=')) == 0
        if ok:
            return True
    return False
`,
      'test_visible.py': P`
import unittest
from semver import parse, satisfies


class Visible(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(parse('1.2.3'), (1, 2, 3, (), ()))

    def test_simple_range(self):
        self.assertTrue(satisfies('1.2.3', '>=1.0.0'))
        self.assertFalse(satisfies('0.9.0', '>=1.0.0'))


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from semver import parse, satisfies


class Hidden(unittest.TestCase):
    def test_prerelease_parse(self):
        self.assertEqual(parse('1.2.3-alpha.1+build.9'), (1, 2, 3, ('alpha', '1'), ('build', '9')))

    def test_prerelease_precedence(self):
        self.assertFalse(satisfies('1.0.0-alpha', '<1.0.0'))
        self.assertTrue(satisfies('1.0.0-alpha', '<1.0.0-beta'))
        self.assertTrue(satisfies('1.0.0-beta.2', '<1.0.0-beta.11'))

    def test_build_ignored(self):
        self.assertTrue(satisfies('1.2.3+build.1', '=1.2.3'))

    def test_caret(self):
        self.assertTrue(satisfies('1.9.9', '^1.2.3'))
        self.assertFalse(satisfies('2.0.0', '^1.2.3'))
        self.assertTrue(satisfies('0.2.9', '^0.2.3'))
        self.assertFalse(satisfies('0.3.0', '^0.2.3'))
        self.assertTrue(satisfies('0.0.3', '^0.0.3'))
        self.assertFalse(satisfies('0.0.4', '^0.0.3'))

    def test_tilde(self):
        self.assertTrue(satisfies('1.2.9', '~1.2.3'))
        self.assertFalse(satisfies('1.3.0', '~1.2.3'))
        self.assertTrue(satisfies('1.2.9', '~1.2'))

    def test_or(self):
        self.assertTrue(satisfies('3.1.0', '^1.0.0 || ^3.0.0'))
        self.assertFalse(satisfies('2.5.0', '^1.0.0 || ^3.0.0'))

    def test_prerelease_excluded(self):
        self.assertFalse(satisfies('1.2.4-alpha', '^1.2.0'))
        self.assertTrue(satisfies('1.2.4-alpha', '>=1.2.4-alpha <2.0.0'))


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'semver.py': P`
def parse(version):
    build = ()
    if '+' in version:
        version, build_text = version.split('+', 1)
        build = tuple(build_text.split('.'))
    pre = ()
    if '-' in version:
        version, pre_text = version.split('-', 1)
        pre = tuple(pre_text.split('.'))
    parts = version.split('.')
    while len(parts) < 3:
        parts.append('0')
    return int(parts[0]), int(parts[1]), int(parts[2]), pre, build


def _pre_cmp(a, b):
    if not a and not b:
        return 0
    if not a:
        return 1
    if not b:
        return -1
    for x, y in zip(a, b):
        if x == y:
            continue
        xd, yd = x.isdigit(), y.isdigit()
        if xd and yd:
            return -1 if int(x) < int(y) else 1
        if xd != yd:
            return -1 if xd else 1
        return -1 if x < y else 1
    if len(a) == len(b):
        return 0
    return -1 if len(a) < len(b) else 1


def compare(a, b):
    pa, pb = parse(a), parse(b)
    if pa[:3] != pb[:3]:
        return -1 if pa[:3] < pb[:3] else 1
    return _pre_cmp(pa[3], pb[3])


def _upper(version, op):
    major, minor, patch, pre, _ = parse(version)
    if op == '^':
        if major:
            return '%d.0.0' % (major + 1)
        if minor:
            return '0.%d.0' % (minor + 1)
        return '0.0.%d' % (patch + 1)
    return '%d.%d.0' % (major, minor + 1)


def _cmp_ok(version, token):
    for op in ('>=', '<=', '>', '<'):
        if token.startswith(op):
            c = compare(version, token[len(op):].strip())
            return {'>=': c >= 0, '<=': c <= 0, '>': c > 0, '<': c < 0}[op]
    if token.startswith('^') or token.startswith('~'):
        op = token[0]
        base = token[1:].strip()
        return compare(version, base) >= 0 and compare(version, _upper(base, op)) < 0
    return compare(version, token.lstrip('=')) == 0


def _has_prerelease_anchor(version, alt):
    v = parse(version)
    if not v[3]:
        return True
    for token in alt.split():
        token = token.strip().lstrip('=<>^~')
        if not token:
            continue
        try:
            other = parse(token)
        except ValueError:
            continue
        if other[:3] == v[:3] and other[3]:
            return True
    return False


def satisfies(version, range_text):
    for alt in range_text.split('||'):
        if not _has_prerelease_anchor(version, alt):
            continue
        if all(_cmp_ok(version, token) for token in alt.split()):
            return True
    return False
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'varint-b64url',
    lang: 'python',
    issue: P`
无符号整数的 LEB128 变长编码，加上不带填充的 base64url。

encode_varint(n) -> bytes：7 位一组，低位在前，最高位表示后面还有。
decode_varint(data, offset=0) -> (value, next_offset)：只解一个数，返回下一个位置。
1. n 必须是整数、非负、不超过 2^53 - 1，否则抛 ValueError（bool 不算整数）。
2. 数据截断（最后一个字节最高位还是 1）抛 ValueError。
3. 解出来的数超过 2^53 - 1 抛 ValueError。

b64url_encode(data) -> str：标准 base64url 字母表，去掉末尾的 =。
b64url_decode(text) -> bytes：可以没有 = 填充；有非法字符抛 ValueError。

例：
  encode_varint(0) == b'\x00'
  encode_varint(127) == b'\x7f'
  encode_varint(128) == b'\x80\x01'
  b64url_encode(b'\xfb\xff') == '-_8'
`,
    files: {
      'codec.py': P`
import base64
import struct


def encode_varint(n):
    if n < 128:
        return n.to_bytes(1, 'little')
    return struct.pack('<I', n)


def decode_varint(data, offset=0):
    value = data[offset]
    return value, offset + 1


def b64url_encode(data):
    return base64.b64encode(data).decode('ascii')


def b64url_decode(text):
    return base64.b64decode(text)
`,
      'test_visible.py': P`
import unittest
from codec import b64url_decode, b64url_encode, decode_varint, encode_varint


class Visible(unittest.TestCase):
    def test_small(self):
        self.assertEqual(encode_varint(1), b'\x01')
        self.assertEqual(decode_varint(b'\x01'), (1, 1))

    def test_b64_roundtrip(self):
        self.assertEqual(b64url_decode(b64url_encode(b'abc')), b'abc')


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from codec import b64url_decode, b64url_encode, decode_varint, encode_varint


class Hidden(unittest.TestCase):
    def test_boundaries(self):
        for n, raw in [(0, b'\x00'), (127, b'\x7f'), (128, b'\x80\x01'),
                       (16383, b'\xff\x7f'), (16384, b'\x80\x80\x01')]:
            self.assertEqual(encode_varint(n), raw, n)
            self.assertEqual(decode_varint(raw), (n, len(raw)), n)

    def test_max(self):
        n = 2 ** 53 - 1
        raw = encode_varint(n)
        self.assertEqual(decode_varint(raw), (n, len(raw)))

    def test_offset(self):
        raw = b'\xaa' + encode_varint(300)
        self.assertEqual(decode_varint(raw, 1), (300, len(raw)))

    def test_truncated(self):
        with self.assertRaises(ValueError):
            decode_varint(b'\x80')

    def test_too_large(self):
        with self.assertRaises(ValueError):
            decode_varint(b'\xff\xff\xff\xff\xff\xff\xff\xff\x7f')

    def test_bad_input(self):
        with self.assertRaises(ValueError):
            encode_varint(-1)
        with self.assertRaises(ValueError):
            encode_varint(True)

    def test_b64url_alphabet(self):
        self.assertEqual(b64url_encode(b'\xfb\xff'), '-_8')
        self.assertEqual(b64url_decode('-_8'), b'\xfb\xff')

    def test_b64url_no_padding(self):
        self.assertEqual(b64url_encode(b'a'), 'YQ')
        self.assertEqual(b64url_decode('YQ'), b'a')

    def test_b64url_invalid(self):
        with self.assertRaises(ValueError):
            b64url_decode('a+b/')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'codec.py': P`
import base64
import binascii

MAX = 2 ** 53 - 1


def encode_varint(n):
    if isinstance(n, bool) or not isinstance(n, int) or n < 0 or n > MAX:
        raise ValueError('只接受 0 到 2^53-1 的整数')
    out = bytearray()
    while True:
        byte = n & 0x7f
        n >>= 7
        if n:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def decode_varint(data, offset=0):
    shift = 0
    value = 0
    i = offset
    while i < len(data):
        byte = data[i]
        value |= (byte & 0x7f) << shift
        i += 1
        if value > MAX:
            raise ValueError('数太大了')
        if not byte & 0x80:
            return value, i
        shift += 7
    raise ValueError('数据被截断了')


def b64url_encode(data):
    return base64.urlsafe_b64encode(data).decode('ascii').rstrip('=')


def b64url_decode(text):
    if any(c not in 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_=' for c in text):
        raise ValueError('不是 base64url')
    pad = '=' * ((4 - len(text) % 4) % 4)
    try:
        return base64.b64decode(text + pad, altchars=b'-_', validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError(str(exc))
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'glob-match',
    lang: 'python',
    issue: P`
实现通配符匹配。match(path, pattern) 返回 bool，必须整条路径都匹配。

1. * 匹配除 / 以外的任意多个字符；** 匹配包括 / 在内的任意多个字符。
2. **/ 可以匹配零层目录：a/**/b 既匹配 a/b 也匹配 a/x/b。
3. ? 匹配除 / 以外的一个字符。
4. [abc]、[a-z] 是字符集合，[!a] 或 [^a] 是排除；字符集合里的 / 没有特殊含义。
5. {a,b,c} 是或，可以出现在任意位置，不支持嵌套。
6. 以 . 开头的文件名，不能被同一层开头的 * 或 ? 匹配（点号必须显式写出来）；** 也不吃掉以 . 开头的段。
7. 路径和模式都用 / 分隔，不处理 Windows 反斜杠。

例：
  match('a/b', 'a/*') is True
  match('a/x/y', 'a/*') is False
  match('a/x/y', 'a/**') is True
  match('a/b', 'a/**/b') is True
  match('.env', '*') is False
`,
    files: {
      'globmatch.py': P`
import fnmatch
import re


def match(path, pattern):
    regex = ''
    for ch in pattern:
        if ch == '*':
            regex += '.*'
        elif ch == '?':
            regex += '.'
        elif ch == '{':
            regex += '('
        elif ch == '}':
            regex += ')'
        elif ch == ',':
            regex += '|'
        else:
            regex += re.escape(ch)
    return re.fullmatch(regex, path) is not None
`,
      'test_visible.py': P`
import unittest
from globmatch import match


class Visible(unittest.TestCase):
    def test_plain(self):
        self.assertTrue(match('a/b', 'a/b'))
        self.assertFalse(match('a/b', 'a/c'))

    def test_star(self):
        self.assertTrue(match('abc', 'a*c'))


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from globmatch import match


class Hidden(unittest.TestCase):
    def test_star_does_not_cross_slash(self):
        self.assertTrue(match('a/b', 'a/*'))
        self.assertFalse(match('a/x/y', 'a/*'))

    def test_double_star(self):
        self.assertTrue(match('a/x/y', 'a/**'))
        self.assertTrue(match('a/b', 'a/**/b'))
        self.assertTrue(match('a/x/y/b', 'a/**/b'))

    def test_question(self):
        self.assertTrue(match('ab', 'a?'))
        self.assertFalse(match('a/b', 'a?b'))

    def test_char_class(self):
        self.assertTrue(match('a1', 'a[0-9]'))
        self.assertFalse(match('ax', 'a[0-9]'))
        self.assertTrue(match('ax', 'a[!0-9]'))
        self.assertTrue(match('ax', 'a[^0-9]'))

    def test_brace(self):
        self.assertTrue(match('a.js', '*.{js,ts}'))
        self.assertTrue(match('a.ts', '*.{js,ts}'))
        self.assertFalse(match('a.css', '*.{js,ts}'))

    def test_dotfiles(self):
        self.assertFalse(match('.env', '*'))
        self.assertFalse(match('a/.env', 'a/*'))
        self.assertTrue(match('.env', '.env'))
        self.assertTrue(match('.env', '.*'))

    def test_double_star_skips_dot_segments(self):
        self.assertFalse(match('a/.git/config', 'a/**'))

    def test_whole_path(self):
        self.assertFalse(match('a/b/c', 'a/b'))


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'globmatch.py': P`
import re


def _expand_braces(pattern):
    start = pattern.find('{')
    if start < 0:
        return [pattern]
    depth = 0
    for i in range(start, len(pattern)):
        if pattern[i] == '{':
            depth += 1
        elif pattern[i] == '}':
            depth -= 1
            if depth == 0:
                body = pattern[start + 1:i]
                parts = []
                level = 0
                cur = ''
                for ch in body:
                    if ch == '{':
                        level += 1
                    elif ch == '}':
                        level -= 1
                    if ch == ',' and level == 0:
                        parts.append(cur)
                        cur = ''
                    else:
                        cur += ch
                parts.append(cur)
                out = []
                for part in parts:
                    out.extend(_expand_braces(pattern[:start] + part + pattern[i + 1:]))
                return out
    return [pattern]


def _translate(pattern):
    out = ['^']
    i = 0
    seg_start = True
    while i < len(pattern):
        ch = pattern[i]
        if ch == '*':
            if i + 1 < len(pattern) and pattern[i + 1] == '*':
                if seg_start:
                    out.append('(?!\\.)[^/]*(?:/(?!\\.)[^/]*)*')
                else:
                    out.append('.*')
                i += 2
                if i < len(pattern) and pattern[i] == '/':
                    i += 1
                    seg_start = True
                    out.append('/?')
                continue
            out.append('[^/]*' if not seg_start else '(?!\\.)[^/]*')
            i += 1
            seg_start = False
            continue
        if ch == '?':
            out.append('[^/]' if not seg_start else '(?!\\.)[^/]')
            i += 1
            seg_start = False
            continue
        if ch == '[':
            end = pattern.find(']', i + 1)
            if end < 0:
                out.append('\\[')
                i += 1
                seg_start = False
                continue
            body = pattern[i + 1:end]
            if body.startswith('!'):
                body = '^' + body[1:]
            elif body.startswith('^'):
                body = '^' + body[1:]
            out.append('[' + body.replace('\\', '\\\\') + ']')
            i = end + 1
            seg_start = False
            continue
        if ch == '/':
            out.append('/')
            i += 1
            seg_start = True
            continue
        out.append(re.escape(ch))
        i += 1
        seg_start = False
    out.append('$')
    return ''.join(out)


def match(path, pattern):
    for expanded in _expand_braces(pattern):
        if re.match(_translate(expanded), path):
            return True
    return False
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'ansi-truncate',
    lang: 'python',
    issue: P`
截断带 ANSI 颜色的文本。truncate_ansi(text, width) 返回 (结果, 可见宽度)。

1. SGR 序列（ESC [ ... m）宽度为 0，整段原样保留，绝不能从中间切开。
2. 其它 ESC 开头的序列抛 ValueError。
3. 可见宽度按显示宽度算（CJK 2 格）。放不下一个宽字符就停在它前面，不要切一半。
4. 如果因为截断丢了字符，并且还有没关掉的 SGR 样式，在末尾补一个 ESC[0m。
5. 没有截断就原样返回，不要多补 reset。
6. 第二个返回值是结果里真正的可见宽度（不算 ANSI）。

例：
  truncate_ansi('\x1b[31mabcdef\x1b[0m', 3) == ('\x1b[31mabc\x1b[0m', 3)
  truncate_ansi('\x1b[31mabcdef', 3) == ('\x1b[31mabc\x1b[0m', 3)
  truncate_ansi('中文', 3) == ('中', 2)
`,
    files: {
      'ansi.py': P`
def truncate_ansi(text, width):
    return text[:width], len(text[:width])
`,
      'test_visible.py': P`
import unittest
from ansi import truncate_ansi


class Visible(unittest.TestCase):
    def test_plain(self):
        self.assertEqual(truncate_ansi('abcdef', 3), ('abc', 3))

    def test_short(self):
        self.assertEqual(truncate_ansi('ab', 5), ('ab', 2))


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from ansi import truncate_ansi


class Hidden(unittest.TestCase):
    def test_keeps_sgr_and_resets(self):
        self.assertEqual(truncate_ansi('\x1b[31mabcdef\x1b[0m', 3), ('\x1b[31mabc\x1b[0m', 3))

    def test_reset_added_when_open(self):
        self.assertEqual(truncate_ansi('\x1b[31mabcdef', 3), ('\x1b[31mabc\x1b[0m', 3))

    def test_no_reset_when_not_truncated(self):
        self.assertEqual(truncate_ansi('\x1b[31mab', 5), ('\x1b[31mab', 2))

    def test_wide_char_not_split(self):
        self.assertEqual(truncate_ansi('中文', 3), ('中', 2))

    def test_cjk_with_color(self):
        self.assertEqual(truncate_ansi('\x1b[1m中文\x1b[0m', 2), ('\x1b[1m中\x1b[0m', 2))

    def test_escape_not_split(self):
        out, w = truncate_ansi('a\x1b[32mbc', 1)
        self.assertEqual(out, 'a\x1b[32m\x1b[0m')
        self.assertEqual(w, 1)

    def test_bad_escape(self):
        with self.assertRaises(ValueError):
            truncate_ansi('a\x1b[2Jb', 5)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'ansi.py': P`
import re
import unicodedata

SGR = re.compile(r'\x1b\[[0-9;]*m')


def _w(ch):
    if unicodedata.category(ch) in ('Mn', 'Me', 'Cf'):
        return 0
    return 2 if unicodedata.east_asian_width(ch) in ('W', 'F') else 1


def truncate_ansi(text, width):
    out = []
    used = 0
    cut = False
    open_style = False
    i = 0
    while i < len(text):
        if text[i] == '\x1b':
            m = SGR.match(text, i)
            if not m:
                raise ValueError('不认识的转义序列')
            seq = m.group(0)
            out.append(seq)
            if seq == '\x1b[0m' or seq == '\x1b[m':
                open_style = False
            else:
                open_style = True
            i = m.end()
            continue
        ch = text[i]
        w = _w(ch)
        if used + w > width:
            cut = True
            break
        out.append(ch)
        used += w
        i += 1
    if cut and open_style:
        out.append('\x1b[0m')
    return ''.join(out), used
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },
];
