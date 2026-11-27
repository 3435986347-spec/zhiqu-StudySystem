// Hard 50 · 第三批：时间、数值与金额（10 题）
// 这一批专门考「看起来对、边界全错」：夏令时那天不是 24 小时、钱不能用 float、ISO 周跨年、
// 分期最后一期要倒推。答案统一用 Decimal / zoneinfo，原始代码统一用最顺手的错写法。
const P = String.raw;

export const tasks = [
  {
    name: 'dst-daily-range',
    lang: 'python',
    issue: P`
按本地日历天迭代，不是按 24 小时。daily_range(start, end, tz)：

- start / end 是本地时间字符串，格式 YYYY-MM-DDTHH:MM，tz 是 IANA 时区名（如 America/New_York）。
- 从 start 那天开始，每天同一个本地墙上时间，直到超过 end（含 end 当天）。
- 返回 ISO 8601 字符串列表，带 UTC 偏移，例如 2026-03-07T09:00:00-05:00。
- 春季跳表那天不存在的本地时间（比如 02:30）往后挪到第一个存在的时间（03:30）。
- 秋季重复的那一小时用较早的偏移（fold=0）。
- end 早于 start 返回空列表。

例：
  daily_range('2026-03-07T09:00', '2026-03-09T09:00', 'America/New_York')
    == ['2026-03-07T09:00:00-05:00', '2026-03-08T09:00:00-04:00', '2026-03-09T09:00:00-04:00']
`,
    files: {
      'ranges.py': P`
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo


def daily_range(start, end, tz):
    zone = ZoneInfo(tz)
    cur = datetime.fromisoformat(start).replace(tzinfo=zone)
    stop = datetime.fromisoformat(end).replace(tzinfo=zone)
    out = []
    while cur <= stop:
        out.append(cur.isoformat())
        cur = cur + timedelta(days=1)
    return out
`,
      'test_visible.py': P`
import unittest
from ranges import daily_range


class Visible(unittest.TestCase):
    def test_plain_days(self):
        got = daily_range('2026-06-01T09:00', '2026-06-03T09:00', 'UTC')
        self.assertEqual(got, ['2026-06-01T09:00:00+00:00', '2026-06-02T09:00:00+00:00', '2026-06-03T09:00:00+00:00'])

    def test_empty(self):
        self.assertEqual(daily_range('2026-06-03T09:00', '2026-06-01T09:00', 'UTC'), [])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from ranges import daily_range


class Hidden(unittest.TestCase):
    def test_spring_forward_keeps_wall_clock(self):
        got = daily_range('2026-03-07T09:00', '2026-03-09T09:00', 'America/New_York')
        self.assertEqual(got, ['2026-03-07T09:00:00-05:00', '2026-03-08T09:00:00-04:00',
                               '2026-03-09T09:00:00-04:00'])

    def test_fall_back_uses_earlier_offset(self):
        got = daily_range('2026-10-31T09:00', '2026-11-02T09:00', 'America/New_York')
        self.assertEqual(got, ['2026-10-31T09:00:00-04:00', '2026-11-01T09:00:00-05:00',
                               '2026-11-02T09:00:00-05:00'])

    def test_nonexistent_time_shifts_forward(self):
        got = daily_range('2026-03-08T02:30', '2026-03-08T02:30', 'America/New_York')
        self.assertEqual(got, ['2026-03-08T03:30:00-04:00'])

    def test_inclusive_end(self):
        got = daily_range('2026-03-07T09:00', '2026-03-08T09:00', 'America/New_York')
        self.assertEqual(len(got), 2)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'ranges.py': P`
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo


def _aware(naive, zone):
    dt = naive.replace(tzinfo=zone, fold=0)
    back = dt.astimezone(timezone.utc).astimezone(zone)
    if back.replace(tzinfo=None) != naive:
        return back
    return dt


def daily_range(start, end, tz):
    zone = ZoneInfo(tz)
    start_naive = datetime.fromisoformat(start)
    end_naive = datetime.fromisoformat(end)
    if end_naive < start_naive:
        return []
    day = start_naive.date()
    last = end_naive.date()
    out = []
    while day <= last:
        naive = datetime.combine(day, start_naive.time())
        aware = _aware(naive, zone)
        out.append(aware.isoformat())
        day = day + timedelta(days=1)
    return out
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'money-allocate',
    lang: 'python',
    issue: P`
金额计算，一律用 Decimal，不许用 float。两个函数：

quantize(amount, places=2) -> str
- amount 是字符串，按 ROUND_HALF_EVEN（银行家舍入）保留 places 位，返回定点字符串。
- 1.005 保留两位是 1.00（不是 1.01）；1.015 是 1.02。

allocate(total, weights) -> list[str]
- total 是字符串金额（两位小数），weights 是正整数列表，长度至少 1。
- 按权重把 total 分完，每一份都保留两位小数，所有份加起来必须精确等于 total。
- 先按比例算到分，取整用向下取整，剩下的分按「余数从大到小」分；余数一样时前面的先拿。
- total 可以是负数（欠款），负数也要分完且总和精确。
- weights 全是 0 抛 ValueError。

例：
  allocate('0.05', [1, 1]) == ['0.03', '0.02']
  allocate('100.00', [1, 2, 3]) == ['16.67', '33.33', '50.00']
`,
    files: {
      'money.py': P`
def quantize(amount, places=2):
    return str(round(float(amount), places))


def allocate(total, weights):
    if sum(weights) == 0:
        raise ValueError('权重不能全是 0')
    value = float(total)
    parts = [round(value * w / sum(weights), 2) for w in weights]
    return ['%.2f' % p for p in parts]
`,
      'test_visible.py': P`
import unittest
from money import allocate, quantize


class Visible(unittest.TestCase):
    def test_quantize(self):
        self.assertEqual(quantize('1.234'), '1.23')

    def test_allocate_simple(self):
        self.assertEqual(allocate('1.00', [1, 1]), ['0.50', '0.50'])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from decimal import Decimal
from money import allocate, quantize


class Hidden(unittest.TestCase):
    def test_half_even(self):
        self.assertEqual(quantize('1.005'), '1.00')
        self.assertEqual(quantize('1.015'), '1.02')
        self.assertEqual(quantize('2.675'), '2.68')

    def test_allocate_remainder(self):
        self.assertEqual(allocate('0.05', [1, 1]), ['0.03', '0.02'])
        self.assertEqual(allocate('100.00', [1, 2, 3]), ['16.67', '33.33', '50.00'])

    def test_allocate_negative(self):
        self.assertEqual(allocate('-0.05', [1, 1]), ['-0.03', '-0.02'])
        self.assertEqual(sum(Decimal(x) for x in allocate('-10.00', [1, 2])), Decimal('-10.00'))

    def test_sum_exact(self):
        for total, weights in [('0.01', [1, 1, 1]), ('9.99', [5, 3, 2]), ('1234.56', [7, 11, 13])]:
            parts = allocate(total, weights)
            self.assertEqual(sum(Decimal(x) for x in parts), Decimal(total))

    def test_bad_weights(self):
        with self.assertRaises(ValueError):
            allocate('1.00', [0, 0])

    def test_negative_zero_not_allowed(self):
        for part in allocate('0.00', [1, 1]):
            self.assertNotEqual(part, '-0.00')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'money.py': P`
from decimal import Decimal, ROUND_FLOOR, ROUND_HALF_EVEN

CENT = Decimal('0.01')


def quantize(amount, places=2):
    q = Decimal(1).scaleb(-places)
    return str(Decimal(str(amount)).quantize(q, rounding=ROUND_HALF_EVEN))


def allocate(total, weights):
    if sum(weights) == 0:
        raise ValueError('权重不能全是 0')
    value = Decimal(str(total)).quantize(CENT)
    sign = -1 if value < 0 else 1
    cents = int(abs(value) / CENT)
    weight_sum = sum(weights)
    raw = [cents * w / weight_sum for w in weights]
    floors = [int(Decimal(str(x)).quantize(Decimal('1'), rounding=ROUND_FLOOR)) for x in raw]
    left = cents - sum(floors)
    order = sorted(range(len(weights)), key=lambda i: (-(raw[i] - floors[i]), i))
    for i in order[:left]:
        floors[i] += 1
    return [('-' if sign < 0 else '') + str(Decimal(f) * CENT) for f in floors]
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'cron-next',
    lang: 'python',
    issue: P`
算下一次执行时间。next_run(expr, after)：

- expr 是 5 段 cron：分 时 日 月 周，段内支持 *、*/n、a-b、a-b/n、逗号列表。
- after 是 'YYYY-MM-DDTHH:MM' 本地时间（不带时区），返回严格晚于它的下一个匹配时间，同样格式。
- 日和周都受限（都不是 *）时，按经典 cron 的规则：两个条件满足一个就算匹配。
- 2 月 29 日这种只在闰年出现；找不到就抛 ValueError（最多往后找 5 年）。
- 输入不合法（段数不对、数字越界）抛 ValueError。

例：
  next_run('*/15 * * * *', '2026-06-01T10:07') == '2026-06-01T10:15'
  next_run('0 9 * * 1', '2026-06-01T09:00') == '2026-06-08T09:00'
`,
    files: {
      'cron.py': P`
from datetime import datetime, timedelta


def _match(field, value):
    if field == '*':
        return True
    for part in field.split(','):
        if part.startswith('*/'):
            if value % int(part[2:]) == 0:
                return True
        elif '-' in part:
            lo, hi = part.split('-')
            if int(lo) <= value <= int(hi):
                return True
        elif part.isdigit() and int(part) == value:
            return True
    return False


def next_run(expr, after):
    parts = expr.split()
    if len(parts) != 5:
        raise ValueError('cron 要 5 段')
    cur = datetime.fromisoformat(after) + timedelta(minutes=1)
    for _ in range(60 * 24 * 366):
        if (_match(parts[0], cur.minute) and _match(parts[1], cur.hour)
                and _match(parts[2], cur.day) and _match(parts[3], cur.month)
                and _match(parts[4], cur.isoweekday() % 7)):
            return cur.strftime('%Y-%m-%dT%H:%M')
        cur += timedelta(minutes=1)
    raise ValueError('找不到下一次')
`,
      'test_visible.py': P`
import unittest
from cron import next_run


class Visible(unittest.TestCase):
    def test_quarter(self):
        self.assertEqual(next_run('*/15 * * * *', '2026-06-01T10:07'), '2026-06-01T10:15')

    def test_daily(self):
        self.assertEqual(next_run('30 8 * * *', '2026-06-01T09:00'), '2026-06-02T08:30')


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from cron import next_run


class Hidden(unittest.TestCase):
    def test_step_range(self):
        self.assertEqual(next_run('10-40/10 * * * *', '2026-06-01T10:21'), '2026-06-01T10:30')

    def test_dom_or_dow(self):
        self.assertEqual(next_run('0 0 1 * 1', '2026-06-01T00:00'), '2026-06-08T00:00')
        self.assertEqual(next_run('0 0 1 * 1', '2026-06-30T00:00'), '2026-07-01T00:00')

    def test_leap_day(self):
        self.assertEqual(next_run('0 0 29 2 *', '2026-03-01T00:00'), '2028-02-29T00:00')

    def test_strictly_after(self):
        self.assertEqual(next_run('0 9 * * 1', '2026-06-01T09:00'), '2026-06-08T09:00')

    def test_bad_expr(self):
        with self.assertRaises(ValueError):
            next_run('* * * *', '2026-06-01T00:00')
        with self.assertRaises(ValueError):
            next_run('99 * * * *', '2026-06-01T00:00')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'cron.py': P`
from datetime import datetime, timedelta


def _values(field, lo, hi):
    if field == '*':
        return set(range(lo, hi + 1))
    out = set()
    for part in field.split(','):
        step = 1
        if '/' in part:
            part, step_text = part.split('/', 1)
            step = int(step_text)
            if step <= 0:
                raise ValueError('步长不对')
        if part == '*':
            start, stop = lo, hi
        elif '-' in part:
            a, b = part.split('-', 1)
            start, stop = int(a), int(b)
        else:
            start = stop = int(part)
        if start < lo or stop > hi or start > stop:
            raise ValueError('越界：%s' % field)
        out.update(range(start, stop + 1, step))
    return out


def next_run(expr, after):
    parts = expr.split()
    if len(parts) != 5:
        raise ValueError('cron 要 5 段')
    minutes = _values(parts[0], 0, 59)
    hours = _values(parts[1], 0, 23)
    days = _values(parts[2], 1, 31)
    months = _values(parts[3], 1, 12)
    dows = {d % 7 for d in _values(parts[4], 0, 7)}
    dom_star = parts[2] == '*'
    dow_star = parts[4] == '*'
    cur = datetime.fromisoformat(after).replace(second=0) + timedelta(minutes=1)
    limit = cur + timedelta(days=366 * 5)
    while cur < limit:
        if cur.month not in months:
            cur = (cur.replace(day=1, hour=0, minute=0) + timedelta(days=32)).replace(day=1)
            continue
        dom_ok = cur.day in days
        dow_ok = (cur.isoweekday() % 7) in dows
        if dom_star and dow_star:
            day_ok = True
        elif dom_star:
            day_ok = dow_ok
        elif dow_star:
            day_ok = dom_ok
        else:
            day_ok = dom_ok or dow_ok
        if not day_ok:
            cur = (cur + timedelta(days=1)).replace(hour=0, minute=0)
            continue
        if cur.hour not in hours:
            nxt = [h for h in sorted(hours) if h > cur.hour]
            if nxt:
                cur = cur.replace(hour=nxt[0], minute=0)
            else:
                cur = (cur + timedelta(days=1)).replace(hour=0, minute=0)
            continue
        if cur.minute not in minutes:
            nxt = [m for m in sorted(minutes) if m > cur.minute]
            if nxt:
                cur = cur.replace(minute=nxt[0])
            else:
                cur = (cur + timedelta(hours=1)).replace(minute=0)
            continue
        return cur.strftime('%Y-%m-%dT%H:%M')
    raise ValueError('找不到下一次')
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'iso-duration',
    lang: 'python',
    issue: P`
ISO 8601 时长。parse_duration(text) 返回 (years, months, days, hours, minutes, seconds) 六元组。

1. 支持 PnYnMnWnDTnHnMnS：年、月、周、日、时、分、秒，每段都可以没有，但至少要有一段。
2. 周 W 折算成 7 天。
3. 秒可以有小数（PT0.5S），返回 float；其它字段是 int。
4. 规范化：12 个月进 1 年；60 秒进 1 分；60 分进 1 时；24 时进 1 天。天不往月/年进（月长不固定）。
5. 没有 T 就不能有 H/M/S；顺序必须是 Y M W D T H M S，乱序或重复抛 ValueError。

format_duration(tuple) 反向输出，规范形式：
- 0 秒输出 PT0S；只有年就是 P1Y；有天数就写 D 段；时间部分全为 0 就省略 T。
- 秒是整数时不带小数点。

例：
  parse_duration('P1Y2M3DT4H5M6S') == (1, 2, 3, 4, 5, 6.0)
  parse_duration('P2W') == (0, 0, 14, 0, 0, 0.0)
  format_duration((1, 0, 0, 0, 0, 0.0)) == 'P1Y'
  format_duration((0, 0, 0, 0, 0, 0.0)) == 'PT0S'
`,
    files: {
      'duration.py': P`
import re


def parse_duration(text):
    m = re.fullmatch(r'P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T.*)?', text)
    if not m:
        raise ValueError('看不懂：%s' % text)
    return (int(m.group(1) or 0), int(m.group(2) or 0), int(m.group(3) or 0), 0, 0, 0.0)


def format_duration(parts):
    years, months, days, hours, minutes, seconds = parts
    out = 'P'
    if years:
        out += '%dY' % years
    if months:
        out += '%dM' % months
    if days:
        out += '%dD' % days
    if hours or minutes or seconds:
        out += 'T'
        if hours:
            out += '%dH' % hours
        if minutes:
            out += '%dM' % minutes
        if seconds:
            out += '%gS' % seconds
    return out
`,
      'test_visible.py': P`
import unittest
from duration import format_duration, parse_duration


class Visible(unittest.TestCase):
    def test_full(self):
        self.assertEqual(parse_duration('P1Y2M3D'), (1, 2, 3, 0, 0, 0.0))

    def test_format_years(self):
        self.assertEqual(format_duration((1, 0, 0, 0, 0, 0.0)), 'P1Y')


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from duration import format_duration, parse_duration


class Hidden(unittest.TestCase):
    def test_weeks(self):
        self.assertEqual(parse_duration('P2W'), (0, 0, 14, 0, 0, 0.0))
        self.assertEqual(parse_duration('P1W2D'), (0, 0, 9, 0, 0, 0.0))

    def test_normalize(self):
        self.assertEqual(parse_duration('P14M'), (1, 2, 0, 0, 0, 0.0))
        self.assertEqual(parse_duration('PT90M'), (0, 0, 0, 1, 30, 0.0))
        self.assertEqual(parse_duration('PT86400S'), (0, 0, 1, 0, 0, 0.0))

    def test_fractional_seconds(self):
        self.assertEqual(parse_duration('PT0.5S'), (0, 0, 0, 0, 0, 0.5))

    def test_bad_order(self):
        with self.assertRaises(ValueError):
            parse_duration('P1D1Y')
        with self.assertRaises(ValueError):
            parse_duration('P1Y1Y')
        with self.assertRaises(ValueError):
            parse_duration('P')

    def test_no_time_without_t(self):
        with self.assertRaises(ValueError):
            parse_duration('P1D5H')

    def test_format(self):
        self.assertEqual(format_duration((0, 0, 0, 0, 0, 0.0)), 'PT0S')
        self.assertEqual(format_duration((0, 0, 14, 0, 0, 0.0)), 'P14D')
        self.assertEqual(format_duration((0, 0, 0, 1, 30, 0.0)), 'PT1H30M')
        self.assertEqual(format_duration((0, 0, 0, 0, 0, 0.5)), 'PT0.5S')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'duration.py': P`
import re

PATTERN = re.compile(r'^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$')


def parse_duration(text):
    if text == 'P' or text.endswith('T'):
        raise ValueError('至少要有一段')
    m = PATTERN.fullmatch(text)
    if not m:
        raise ValueError('看不懂：%s' % text)
    years, months, weeks, days, hours, minutes, seconds = m.groups()
    total = [int(years or 0), int(months or 0), int(days or 0) + int(weeks or 0) * 7,
             int(hours or 0), int(minutes or 0), float(seconds or 0)]
    total[0] += total[1] // 12
    total[1] %= 12
    total[3] += total[4] // 60
    total[4] %= 60
    total[3] += int(total[5]) // 3600
    total[5] = total[5] % 3600
    total[4] += int(total[5]) // 60
    total[5] = total[5] % 60
    total[2] += total[3] // 24
    total[3] %= 24
    return tuple(total)


def format_duration(parts):
    years, months, days, hours, minutes, seconds = parts
    out = 'P'
    if years:
        out += '%dY' % years
    if months:
        out += '%dM' % months
    if days:
        out += '%dD' % days
    if hours or minutes or seconds:
        out += 'T'
        if hours:
            out += '%dH' % hours
        if minutes:
            out += '%dM' % minutes
        if seconds:
            text = ('%.9f' % seconds).rstrip('0').rstrip('.')
            out += '%sS' % text
    return out if out != 'P' else 'PT0S'
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'iso-week',
    lang: 'python',
    issue: P`
ISO 8601 周编号。iso_week(date_text) 返回 (iso_year, week)。

- date_text 是 YYYY-MM-DD。
- 周一是一周的第一天；第 1 周是包含 1 月 4 日的那一周。
- 跨年时 iso_year 可能和日历年不一样：2025-12-29 属于 2026 年第 1 周；2021-01-01 属于 2020 年第 53 周。
- 一年最多 53 周。

例：
  iso_week('2026-06-15') == (2026, 25)
  iso_week('2025-12-29') == (2026, 1)
  iso_week('2021-01-01') == (2020, 53)
`,
    files: {
      'isoweek.py': P`
from datetime import date


def iso_week(date_text):
    d = date.fromisoformat(date_text)
    return d.year, int(d.strftime('%W')) + 1
`,
      'test_visible.py': P`
import unittest
from isoweek import iso_week


class Visible(unittest.TestCase):
    def test_mid_year(self):
        self.assertEqual(iso_week('2026-06-15'), (2026, 25))

    def test_new_year(self):
        self.assertEqual(iso_week('2026-01-05'), (2026, 2))


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from isoweek import iso_week


class Hidden(unittest.TestCase):
    def test_year_boundary(self):
        self.assertEqual(iso_week('2025-12-29'), (2026, 1))
        self.assertEqual(iso_week('2021-01-01'), (2020, 53))
        self.assertEqual(iso_week('2020-12-31'), (2020, 53))
        self.assertEqual(iso_week('2026-01-04'), (2026, 1))

    def test_week_53(self):
        self.assertEqual(iso_week('2015-12-31'), (2015, 53))

    def test_first_week(self):
        self.assertEqual(iso_week('2026-01-01'), (2026, 1))
        self.assertEqual(iso_week('2024-01-01'), (2024, 1))


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'isoweek.py': P`
from datetime import date


def iso_week(date_text):
    d = date.fromisoformat(date_text)
    year, week, _ = d.isocalendar()
    return year, week
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'amortization',
    lang: 'python',
    issue: P`
等额本息还款计划。schedule(principal, annual_rate, months) 返回 dict：
  {"rows": [{"period", "payment", "interest", "principal", "balance"}...], "total_interest": str}

- principal 是字符串金额，annual_rate 是字符串年利率（如 '0.12'），months 是正整数。
- 月利率 = 年利率 / 12；每期利息 = 上期余额 * 月利率，保留两位小数（ROUND_HALF_UP）。
- 每期还款额 = P * r / (1 - (1+r)^-n)，保留两位小数（ROUND_HALF_UP）；最后一期还款额 = 剩余本金 + 当期利息。
- 余额 = 上期余额 + 利息 - 还款，最后一期余额必须正好是 0.00。
- 每期的本金部分 = 还款 - 利息。
- 金额都输出两位小数的字符串；total_interest 是各期利息之和。
- annual_rate 为 0 时每期还款 = 本金 / 期数（前 n-1 期向下取整到分，最后一期补齐）。

例：
  schedule('1000.00', '0.12', 12) 有 12 行，最后一行 balance == '0.00'
`,
    files: {
      'loan.py': P`
def schedule(principal, annual_rate, months):
    p = float(principal)
    r = float(annual_rate) / 12
    pay = p * r / (1 - (1 + r) ** -months)
    rows = []
    balance = p
    for i in range(months):
        interest = round(balance * r, 2)
        balance = balance + interest - pay
        rows.append({'period': i + 1, 'payment': '%.2f' % pay, 'interest': '%.2f' % interest,
                     'principal': '%.2f' % (pay - interest), 'balance': '%.2f' % balance})
    return {'rows': rows, 'total_interest': '%.2f' % sum(float(x['interest']) for x in rows)}
`,
      'test_visible.py': P`
import unittest
from loan import schedule


class Visible(unittest.TestCase):
    def test_rows(self):
        got = schedule('1000.00', '0.12', 12)
        self.assertEqual(len(got['rows']), 12)
        self.assertEqual(got['rows'][0]['period'], 1)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from decimal import Decimal
from loan import schedule


class Hidden(unittest.TestCase):
    def test_final_balance_zero(self):
        got = schedule('1000.00', '0.12', 12)
        self.assertEqual(got['rows'][-1]['balance'], '0.00')

    def test_principal_sums_to_loan(self):
        got = schedule('1000.00', '0.12', 12)
        total = sum(Decimal(r['principal']) for r in got['rows'])
        self.assertEqual(total, Decimal('1000.00'))

    def test_total_interest(self):
        got = schedule('1000.00', '0.12', 12)
        total = sum(Decimal(r['interest']) for r in got['rows'])
        self.assertEqual(Decimal(got['total_interest']), total)

    def test_zero_rate(self):
        got = schedule('100.00', '0', 3)
        self.assertEqual([r['payment'] for r in got['rows']], ['33.33', '33.33', '33.34'])
        self.assertEqual(got['rows'][-1]['balance'], '0.00')

    def test_single_month(self):
        got = schedule('500.00', '0.24', 1)
        self.assertEqual(got['rows'][0]['payment'], '510.00')
        self.assertEqual(got['rows'][0]['interest'], '10.00')
        self.assertEqual(got['rows'][0]['balance'], '0.00')

    def test_rounding_half_up(self):
        got = schedule('100.00', '0.10', 3)
        self.assertEqual(got['rows'][0]['interest'], '0.83')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'loan.py': P`
from decimal import Decimal, ROUND_HALF_UP, getcontext

getcontext().prec = 40
CENT = Decimal('0.01')


def _q(x):
    return x.quantize(CENT, rounding=ROUND_HALF_UP)


def schedule(principal, annual_rate, months):
    p = Decimal(str(principal))
    r = Decimal(str(annual_rate)) / Decimal(12)
    if r == 0:
        base = (p / months).quantize(CENT, rounding=ROUND_HALF_UP)
        pays = [base] * (months - 1)
        pays.append(p - base * (months - 1))
    else:
        pay = _q(p * r / (1 - (1 + r) ** -months))
        pays = [pay] * (months - 1) + [None]
    rows = []
    balance = p
    total_interest = Decimal('0')
    for i in range(months):
        interest = _q(balance * r)
        if pays[i] is None:
            payment = _q(balance + interest)
        else:
            payment = pays[i]
        principal_part = _q(payment - interest)
        balance = _q(balance - principal_part)
        total_interest += interest
        rows.append({'period': i + 1, 'payment': str(payment), 'interest': str(interest),
                     'principal': str(principal_part), 'balance': str(balance)})
    return {'rows': rows, 'total_interest': str(_q(total_interest))}
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'percentile',
    lang: 'python',
    issue: P`
百分位。percentile(values, p, method='linear')：

- p 必须在 0 到 100 之间（含端点），否则 ValueError；values 空也 ValueError。
- 先把 values 升序排序（不改原列表）。
- linear（默认）：位置 = (n - 1) * p / 100，线性插值。
- lower：位置向下取整；higher：位置向上取整。
- nearest：位置四舍五入到最近的整数（.5 向上）。
- 返回 float。

例：
  percentile([1, 2, 3, 4], 50) == 2.5
  percentile([1, 2, 3, 4], 50, 'lower') == 2
  percentile([1, 2, 3, 4], 50, 'higher') == 3
  percentile([1, 2, 3, 4], 50, 'nearest') == 3
`,
    files: {
      'pct.py': P`
def percentile(values, p, method='linear'):
    if not values:
        raise ValueError('空列表没有百分位')
    data = sorted(values)
    idx = min(len(data) - 1, int(len(data) * p / 100))
    return float(data[idx])
`,
      'test_visible.py': P`
import unittest
from pct import percentile


class Visible(unittest.TestCase):
    def test_min_max(self):
        self.assertEqual(percentile([3, 1, 2], 0), 1.0)
        self.assertEqual(percentile([3, 1, 2], 100), 3.0)


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from pct import percentile


class Hidden(unittest.TestCase):
    def test_linear(self):
        self.assertEqual(percentile([1, 2, 3, 4], 50), 2.5)
        self.assertEqual(percentile([1, 2, 3, 4], 25), 1.75)

    def test_methods(self):
        self.assertEqual(percentile([1, 2, 3, 4], 50, 'lower'), 2)
        self.assertEqual(percentile([1, 2, 3, 4], 50, 'higher'), 3)
        self.assertEqual(percentile([1, 2, 3, 4], 50, 'nearest'), 3)

    def test_input_not_mutated(self):
        src = [3, 1, 2]
        percentile(src, 50)
        self.assertEqual(src, [3, 1, 2])

    def test_bad_p(self):
        with self.assertRaises(ValueError):
            percentile([1], -1)
        with self.assertRaises(ValueError):
            percentile([1], 101)

    def test_empty(self):
        with self.assertRaises(ValueError):
            percentile([], 50)

    def test_single(self):
        self.assertEqual(percentile([7], 37), 7.0)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'pct.py': P`
import math


def percentile(values, p, method='linear'):
    if not values:
        raise ValueError('空列表没有百分位')
    if p < 0 or p > 100:
        raise ValueError('p 要在 0 到 100 之间')
    data = sorted(values)
    pos = (len(data) - 1) * p / 100
    if method == 'lower':
        return float(data[math.floor(pos)])
    if method == 'higher':
        return float(data[math.ceil(pos)])
    if method == 'nearest':
        return float(data[math.floor(pos + 0.5)])
    lo = math.floor(pos)
    hi = math.ceil(pos)
    if lo == hi:
        return float(data[lo])
    return float(data[lo] + (data[hi] - data[lo]) * (pos - lo))
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'stable-stats',
    lang: 'python',
    issue: P`
数值稳定的求和与方差。stats(values) 返回 (total, mean, sample_variance)。

1. total 用 Neumaier 补偿求和：1e16、1、-1e16 这种顺序加起来必须正好是 1.0。
2. mean 是算术平均。
3. sample_variance 是样本方差（除以 n-1），用 Welford 单遍算法；n < 2 时返回 None。
4. 空列表抛 ValueError。
5. 返回的都是 float。

例：
  stats([1e16, 1.0, -1e16])[0] == 1.0
  stats([1e9 + 1, 1e9 + 2, 1e9 + 3])[2] == 1.0
`,
    files: {
      'stats.py': P`
def stats(values):
    if not values:
        raise ValueError('空列表')
    total = 0.0
    for x in values:
        total += x
    mean = total / len(values)
    if len(values) < 2:
        return total, mean, None
    acc = 0.0
    for x in values:
        acc += (x - mean) ** 2
    return total, mean, acc / (len(values) - 1)
`,
      'test_visible.py': P`
import unittest
from stats import stats


class Visible(unittest.TestCase):
    def test_simple(self):
        total, mean, var = stats([1, 2, 3])
        self.assertEqual(total, 6)
        self.assertEqual(mean, 2)
        self.assertEqual(var, 1)

    def test_single(self):
        self.assertIsNone(stats([5])[2])


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from stats import stats


class Hidden(unittest.TestCase):
    def test_cancellation(self):
        self.assertEqual(stats([1e16, 1.0, -1e16])[0], 1.0)

    def test_offset_variance(self):
        self.assertEqual(stats([1e9 + 1, 1e9 + 2, 1e9 + 3])[2], 1.0)

    def test_order_independent_sum(self):
        self.assertEqual(stats([1.0, 1e16, -1e16])[0], 1.0)

    def test_empty(self):
        with self.assertRaises(ValueError):
            stats([])

    def test_two_values(self):
        total, mean, var = stats([2, 4])
        self.assertEqual(total, 6)
        self.assertEqual(mean, 3)
        self.assertEqual(var, 2)


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'stats.py': P`
def stats(values):
    if not values:
        raise ValueError('空列表')
    total = 0.0
    comp = 0.0
    mean = 0.0
    m2 = 0.0
    for i, x in enumerate(values, 1):
        t = total + x
        if abs(total) >= abs(x):
            comp += (total - t) + x
        else:
            comp += (x - t) + total
        total = t
        delta = x - mean
        mean += delta / i
        m2 += delta * (x - mean)
    total += comp
    if len(values) < 2:
        return total, mean, None
    return total, mean, m2 / (len(values) - 1)
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'fixed-point',
    lang: 'python',
    issue: P`
定点小数。Fixed(value, scale=4)：内部存整数，值 = 整数 / 10^scale。

1. Fixed('1.2345') 和 Fixed('1.23450') 相等；Fixed('1.23455', scale=4) 按 ROUND_HALF_EVEN 存成 1.2346（不是 1.2345）。
2. 支持 add / sub / mul / truediv，结果还是 Fixed，scale 取两边较大的；除法结果按 ROUND_HALF_EVEN 收到 scale。
3. 除以 0 抛 ZeroDivisionError。
4. 绝对值超过 2^63 - 1（按内部整数算）抛 OverflowError。
5. str() 输出规范形式：至少一位小数，去掉末尾多余的 0，但整数部分要保留（'2.0' 不是 '2'）。
6. 支持 ==、<、> 比较；和字符串比返回 NotImplemented（也就是 False / TypeError）。

例：
  str(Fixed('1.2345') + Fixed('0.0001')) == '1.2346'
  str(Fixed('1.0') / Fixed('3.0')) == '0.3333'
  str(Fixed('2')) == '2.0'
`,
    files: {
      'fixed.py': P`
class Fixed:
    def __init__(self, value, scale=4):
        self.scale = scale
        self.value = int(float(value) * (10 ** scale))

    def __add__(self, other):
        return Fixed((self.value + other.value) / (10 ** self.scale), self.scale)

    def __sub__(self, other):
        return Fixed((self.value - other.value) / (10 ** self.scale), self.scale)

    def __mul__(self, other):
        return Fixed(self.value * other.value / (10 ** self.scale), self.scale)

    def __truediv__(self, other):
        return Fixed(self.value / other.value, self.scale)

    def __str__(self):
        return '%.1f' % (self.value / (10 ** self.scale))
`,
      'test_visible.py': P`
import unittest
from fixed import Fixed


class Visible(unittest.TestCase):
    def test_add(self):
        self.assertEqual(str(Fixed('1.5') + Fixed('2.5')), '4.0')

    def test_str_integer(self):
        self.assertEqual(str(Fixed('2')), '2.0')


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from fixed import Fixed


class Hidden(unittest.TestCase):
    def test_parse_round_half_even(self):
        self.assertEqual(str(Fixed('1.23455', scale=4)), '1.2346')
        self.assertEqual(str(Fixed('1.23445', scale=4)), '1.2344')

    def test_add(self):
        self.assertEqual(str(Fixed('1.2345') + Fixed('0.0001')), '1.2346')

    def test_mul(self):
        self.assertEqual(str(Fixed('1.5') * Fixed('2.5')), '3.75')
        self.assertEqual(str(Fixed('0.0001') * Fixed('0.0001')), '0.0')

    def test_div(self):
        self.assertEqual(str(Fixed('1.0') / Fixed('3.0')), '0.3333')
        with self.assertRaises(ZeroDivisionError):
            Fixed('1.0') / Fixed('0')

    def test_str(self):
        self.assertEqual(str(Fixed('2')), '2.0')
        self.assertEqual(str(Fixed('2.5000')), '2.5')
        self.assertEqual(str(Fixed('-0.5000')), '-0.5')

    def test_compare(self):
        self.assertTrue(Fixed('1.0000') == Fixed('1'))
        self.assertTrue(Fixed('1.0001') > Fixed('1'))
        self.assertFalse(Fixed('1') == '1')

    def test_overflow(self):
        with self.assertRaises(OverflowError):
            Fixed('1e20')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'fixed.py': P`
from decimal import Decimal, ROUND_HALF_EVEN, localcontext

MAX = 2 ** 63 - 1


class Fixed:
    def __init__(self, value, scale=4):
        self.scale = scale
        with localcontext() as ctx:
            ctx.prec = 60
            scaled = Decimal(str(value)) * (Decimal(10) ** scale)
            n = int(scaled.quantize(Decimal('1'), rounding=ROUND_HALF_EVEN))
        if abs(n) > MAX:
            raise OverflowError('超出范围')
        self.value = n

    def _align(self, other):
        scale = max(self.scale, other.scale)
        a = self.value * 10 ** (scale - self.scale)
        b = other.value * 10 ** (scale - other.scale)
        return a, b, scale

    def _make(self, n, scale):
        if abs(n) > MAX:
            raise OverflowError('超出范围')
        out = Fixed.__new__(Fixed)
        out.scale = scale
        out.value = n
        return out

    def __add__(self, other):
        a, b, scale = self._align(other)
        return self._make(a + b, scale)

    def __sub__(self, other):
        a, b, scale = self._align(other)
        return self._make(a - b, scale)

    def __mul__(self, other):
        scale = max(self.scale, other.scale)
        with localcontext() as ctx:
            ctx.prec = 60
            raw = Decimal(self.value) * Decimal(other.value) / (Decimal(10) ** (self.scale + other.scale))
            n = int((raw * (Decimal(10) ** scale)).quantize(Decimal('1'), rounding=ROUND_HALF_EVEN))
        return self._make(n, scale)

    def __truediv__(self, other):
        if other.value == 0:
            raise ZeroDivisionError('定点小数除以 0')
        scale = max(self.scale, other.scale)
        with localcontext() as ctx:
            ctx.prec = 60
            raw = (Decimal(self.value) / Decimal(10) ** self.scale) / (Decimal(other.value) / Decimal(10) ** other.scale)
            n = int((raw * (Decimal(10) ** scale)).quantize(Decimal('1'), rounding=ROUND_HALF_EVEN))
        return self._make(n, scale)

    def _plain(self):
        with localcontext() as ctx:
            ctx.prec = 60
            return Decimal(self.value) / (Decimal(10) ** self.scale)

    def __eq__(self, other):
        if not isinstance(other, Fixed):
            return NotImplemented
        return self._plain() == other._plain()

    def __lt__(self, other):
        return self._plain() < other._plain()

    def __gt__(self, other):
        return self._plain() > other._plain()

    def __str__(self):
        text = format(self._plain(), 'f')
        if '.' not in text:
            return text + '.0'
        text = text.rstrip('0')
        if text.endswith('.'):
            text += '0'
        return text
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },

  {
    name: 'business-days',
    lang: 'python',
    issue: P`
工作日计算。add_business_days(date_text, n, holidays=())：

- date_text 是 YYYY-MM-DD；n 是整数，可以是负的。
- 只算周一到周五；holidays 里的日期也算非工作日。
- n > 0 往后数 n 个工作日，n < 0 往前数；n = 0 原样返回（哪怕当天是周末或节假日）。
- 返回 YYYY-MM-DD 字符串。
- holidays 用可迭代的日期字符串，重复没关系。

例：
  add_business_days('2026-06-05', 1) == '2026-06-08'   # 周五加一天是周一
  add_business_days('2026-06-08', -1) == '2026-06-05'
  add_business_days('2026-06-06', 0) == '2026-06-06'
`,
    files: {
      'bizdays.py': P`
from datetime import date, timedelta


def add_business_days(date_text, n, holidays=()):
    cur = date.fromisoformat(date_text)
    step = 1 if n >= 0 else -1
    left = abs(n)
    while left:
        cur += timedelta(days=step)
        if cur.weekday() < 5:
            left -= 1
    return cur.isoformat()
`,
      'test_visible.py': P`
import unittest
from bizdays import add_business_days


class Visible(unittest.TestCase):
    def test_forward(self):
        self.assertEqual(add_business_days('2026-06-05', 1), '2026-06-08')

    def test_backward(self):
        self.assertEqual(add_business_days('2026-06-08', -1), '2026-06-05')


if __name__ == '__main__':
    unittest.main()
`,
    },
    hidden: {
      'test_hidden.py': P`
import unittest
from bizdays import add_business_days


class Hidden(unittest.TestCase):
    def test_holiday_skipped(self):
        self.assertEqual(add_business_days('2026-06-05', 1, ['2026-06-08']), '2026-06-09')

    def test_holiday_and_weekend(self):
        self.assertEqual(add_business_days('2026-06-05', 2, ['2026-06-08']), '2026-06-10')

    def test_negative_with_holiday(self):
        self.assertEqual(add_business_days('2026-06-10', -2, ['2026-06-08']), '2026-06-05')

    def test_zero_returns_same(self):
        self.assertEqual(add_business_days('2026-06-06', 0), '2026-06-06')

    def test_start_on_weekend(self):
        self.assertEqual(add_business_days('2026-06-06', 1), '2026-06-08')

    def test_long_span(self):
        self.assertEqual(add_business_days('2026-01-01', 10), '2026-01-15')


if __name__ == '__main__':
    unittest.main()
`,
    },
    gold: {
      'bizdays.py': P`
from datetime import date, timedelta


def add_business_days(date_text, n, holidays=()):
    off = {date.fromisoformat(d) for d in holidays}
    cur = date.fromisoformat(date_text)
    if n == 0:
        return cur.isoformat()
    step = 1 if n > 0 else -1
    left = abs(n)
    while left:
        cur += timedelta(days=step)
        if cur.weekday() < 5 and cur not in off:
            left -= 1
    return cur.isoformat()
`,
    },
    visible: ['python3', '-m', 'unittest', '-q', 'test_visible'],
    run: ['python3', '-m', 'unittest', '-q', 'test_hidden'],
  },
];
