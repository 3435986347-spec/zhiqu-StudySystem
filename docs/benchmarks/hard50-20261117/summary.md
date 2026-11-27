# Hard 50 评测结果（deepseek-flash-hard）

- 模型：deepseek-flash（直连）
- 时间：2026-11-17T08:18:19.720Z
- 题数：50，跑了 3 遍，共 150 次
- pass@1：137/150（91%）
- 稳定通过（3/3 遍全过）：42/50（84%）
- 中位耗时：16s，合计工具轮次 2295
- token：输入 75,946,623（缓存命中 73,870,464），输出 1,409,034
- 估算花费：¥23.154（**未设金额上限**，只是记账）

| 题 | 第 1 遍 | 第 2 遍 | 第 3 遍 | 中位秒 | 总花费 |
|---|---|---|---|---|---|
| amortization | 过 | 过 | 过 | 10 | ¥0.062 |
| ansi-truncate | 过 | 过 | 过 | 17 | ¥0.076 |
| bm25-ranking | 过 | 过 | 过 | 9 | ¥0.052 |
| bounded-queue | 过 | 过 | 过 | 11 | ¥0.059 |
| circuit-breaker | 过 | 过 | 过 | 13 | ¥0.066 |
| cli-arg-parse | 过 | 过 | 过 | 15 | ¥0.070 |
| cluster-limiter | 过 | 过 | 过 | 23 | ¥0.168 |
| config-layers | 过 | 过 | 过 | 20 | ¥0.124 |
| consistent-hash | 过 | 过 | 过 | 21 | ¥0.068 |
| cron-next | 过 | 过 | 过 | 13 | ¥0.074 |
| csv-etl-cli | 过 | 过 | 过 | 27 | ¥0.146 |
| csv-rfc4180 | 过 | 过 | 过 | 40 | ¥2.039 |
| cursor-pagination | 过 | 过 | 过 | 9 | ¥0.060 |
| dag-scheduler | 过 | 过 | 过 | 23 | ¥0.144 |
| dep-resolver | 没过 | 过 | 过 | 86 | ¥1.764 |
| display-width | 过 | 过 | 过 | 25 | ¥5.699 |
| dst-daily-range | 过 | 过 | 过 | 31 | ¥0.185 |
| event-replay | 过 | 过 | 过 | 8 | ¥0.052 |
| fixed-point | 过 | 过 | 过 | 27 | ¥0.127 |
| fsm-guards | 过 | 过 | 过 | 12 | ¥0.065 |
| glob-match | 过 | 过 | 没过 | 248 | ¥0.737 |
| idempotency-store | 过 | 过 | 过 | 15 | ¥0.067 |
| interval-merge | 过 | 过 | 过 | 8 | ¥0.052 |
| iso-duration | 过 | 过 | 过 | 11 | ¥0.132 |
| iso-week | 过 | 过 | 过 | 8 | ¥0.048 |
| json-merge-patch | 过 | 过 | 过 | 9 | ¥0.053 |
| json-pointer-patch | 过 | 过 | 过 | 17 | ¥0.085 |
| json-schema-subset | 过 | 过 | 过 | 17 | ¥0.083 |
| lease-fencing | 过 | 过 | 过 | 13 | ¥0.064 |
| ledger-engine | 过 | 过 | 过 | 21 | ¥0.109 |
| log-compaction | 没过 | 没过 | 没过 | 18 | ¥0.087 |
| lru-ttl | 过 | 过 | 过 | 15 | ¥0.083 |
| md-table-align | 过 | 过 | 过 | 13 | ¥0.065 |
| metrics-exposition | 没过 | 过 | 过 | 31 | ¥0.135 |
| migration-runner | 过 | 过 | 过 | 9 | ¥0.053 |
| money-allocate | 过 | 过 | 过 | 15 | ¥0.069 |
| ndjson-framer | 过 | 过 | 过 | 10 | ¥0.056 |
| piece-table-editor | 没过 | 没过 | 没过 | 350 | ¥2.131 |
| rollback-dsu | 过 | 过 | 过 | 12 | ¥1.110 |
| saga-compensation | 过 | 过 | 过 | 11 | ¥0.058 |
| semver-range | 没过 | 过 | 没过 | 28 | ¥0.154 |
| shell-split | 过 | 过 | 过 | 14 | ¥0.073 |
| sliding-window-log | 过 | 过 | 过 | 8 | ¥0.050 |
| sql-where | 过 | 过 | 过 | 27 | ¥0.121 |
| stream-median | 没过 | 过 | 过 | 159 | ¥4.115 |
| token-bucket | 过 | 过 | 过 | 7 | ¥0.051 |
| undo-redo-coalesce | 过 | 过 | 过 | 12 | ¥0.062 |
| unified-diff | 没过 | 过 | 过 | 184 | ¥1.471 |
| varint-b64url | 过 | 过 | 过 | 22 | ¥0.106 |
| wrap-width | 过 | 过 | 过 | 54 | ¥0.575 |

## 没过的记录

### semver-range（第 1 遍）
```
_parse
    self.assertEqual(parse('1.2.3-alpha.1+build.9'), (1, 2, 3, ('alpha', '1'), ('build', '9')))
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
AssertionError: Tuples differ: (1, 2, 3, ('alpha', 1), ('build', '9')) != (1, 2, 3, ('alpha', '1'), ('build', '9'))

First differing element 3:
('alpha', 1)
('alpha', '1')

- (1, 2, 3, ('alpha', 1), ('build', '9'))
+ (1, 2, 3, ('alpha', '1'), ('build', '9'))
?                     + +


----------------------------------------------------------------------
Ran 7 tests in 0.001s

FAILED (failures=1)
```

### stream-median（第 1 遍）
```
======================================================================
FAIL: test_interleaved (test_hidden.Hidden.test_interleaved)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/private/var/folders/j5/7p7ks_q516q4vdxpxv5n9qnc0000gp/T/ruler-stream-median-hZpySo/test_hidden.py", line 48, in test_interleaved
    self.assertEqual(s.median(), 4)
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^
AssertionError: 3.5 != 4

----------------------------------------------------------------------
Ran 6 tests in 0.000s

FAILED (failures=1)
```

### unified-diff（第 1 遍）
```
========
FAIL: test_context_zero (test_hidden.Hidden.test_context_zero)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/private/var/folders/j5/7p7ks_q516q4vdxpxv5n9qnc0000gp/T/ruler-unified-diff-FWZFaT/test_hidden.py", line 13, in test_context_zero
    self.assertIn('@@ -2,1 +2,1 @@', got)
    ~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^^^^^^
AssertionError: '@@ -2,1 +2,1 @@' not found in '--- a\n+++ b\n@@ -2 +2 @@\n-b\n+B\n'

----------------------------------------------------------------------
Ran 5 tests in 0.000s

FAILED (failures=1)
```

### log-compaction（第 1 遍）
```
s (test_hidden.Hidden.test_compact_preserves_reads)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/private/var/folders/j5/7p7ks_q516q4vdxpxv5n9qnc0000gp/T/ruler-log-compaction-Iy1Tcr/test_hidden.py", line 34, in test_compact_preserves_reads
    self.assertEqual(s.segments(), [1])
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^
AssertionError: Lists differ: [2] != [1]

First differing element 0:
2
1

- [2]
+ [1]

----------------------------------------------------------------------
Ran 6 tests in 0.010s

FAILED (failures=1, errors=1)
```

### metrics-exposition（第 1 遍）
```
r-metrics-exposition-ZA85UV/test_hidden.py", line 24, in test_histogram
    self.assertIn('latency_seconds_bucket{le="1"} 2', got)
    ~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
AssertionError: 'latency_seconds_bucket{le="1"} 2' not found in '# TYPE latency_seconds histogram\nlatency_seconds_bucket{le="0.1"} 1\nlatency_seconds_bucket{le="1"} 1\nlatency_seconds_bucket{le="10"} 1\nlatency_seconds_bucket{le="+Inf"} 4\nlatency_seconds_sum 55.55\nlatency_seconds_count 4\n'

----------------------------------------------------------------------
Ran 6 tests in 0.001s

FAILED (failures=1)
```

### dep-resolver（第 1 遍）
```
==============
FAIL: test_random_against_brute (test_hidden.Hidden.test_random_against_brute)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/private/var/folders/j5/7p7ks_q516q4vdxpxv5n9qnc0000gp/T/ruler-dep-resolver-0L1ZMy/test_hidden.py", line 94, in test_random_against_brute
    self.assertTrue(expected, 'case %d' % case)
    ~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^^^^^^^^^^
AssertionError: False is not true : case 0

----------------------------------------------------------------------
Ran 5 tests in 0.001s

FAILED (failures=1)
```

### piece-table-editor（第 1 遍）
```
================================================
FAIL: test_redo_and_clear (test_hidden.Hidden.test_redo_and_clear)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/private/var/folders/j5/7p7ks_q516q4vdxpxv5n9qnc0000gp/T/ruler-piece-table-editor-eaFQ9N/test_hidden.py", line 49, in test_redo_and_clear
    self.assertEqual(e.text(), 'xy')
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^
AssertionError: 'x' != 'xy'
- x
+ xy
?  +


----------------------------------------------------------------------
Ran 7 tests in 0.016s

FAILED (failures=4)
```

### log-compaction（第 2 遍）
```
s (test_hidden.Hidden.test_compact_preserves_reads)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/private/var/folders/j5/7p7ks_q516q4vdxpxv5n9qnc0000gp/T/ruler-log-compaction-Y9F9oJ/test_hidden.py", line 34, in test_compact_preserves_reads
    self.assertEqual(s.segments(), [1])
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^
AssertionError: Lists differ: [2] != [1]

First differing element 0:
2
1

- [2]
+ [1]

----------------------------------------------------------------------
Ran 6 tests in 0.007s

FAILED (failures=1, errors=1)
```

### semver-range（第 3 遍）
```
elf.assertEqual(parse('1.2.3-alpha.1+build.9'), (1, 2, 3, ('alpha', '1'), ('build', '9')))
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
AssertionError: Tuples differ: (1, 2, 3, ('alpha', 1), ('build', 9)) != (1, 2, 3, ('alpha', '1'), ('build', '9'))

First differing element 3:
('alpha', 1)
('alpha', '1')

- (1, 2, 3, ('alpha', 1), ('build', 9))
+ (1, 2, 3, ('alpha', '1'), ('build', '9'))
?                     + +             + +


----------------------------------------------------------------------
Ran 7 tests in 0.001s

FAILED (failures=1)
```

### glob-match（第 3 遍）
```
rue

======================================================================
FAIL: test_dotfiles (test_hidden.Hidden.test_dotfiles)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/private/var/folders/j5/7p7ks_q516q4vdxpxv5n9qnc0000gp/T/ruler-glob-match-Cni9Nr/test_hidden.py", line 32, in test_dotfiles
    self.assertFalse(match('.env', '*'))
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^^
AssertionError: True is not false

----------------------------------------------------------------------
Ran 8 tests in 0.001s

FAILED (failures=2)
```

### piece-table-editor（第 2 遍）
```
========================================================
FAIL: test_coalesce_inserts (test_hidden.Hidden.test_coalesce_inserts)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/private/var/folders/j5/7p7ks_q516q4vdxpxv5n9qnc0000gp/T/ruler-piece-table-editor-ppghnl/test_hidden.py", line 34, in test_coalesce_inserts
    self.assertEqual(e.text(), '')
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^
AssertionError: 'ba' != ''
- ba


----------------------------------------------------------------------
Ran 7 tests in 0.014s

FAILED (failures=1)
```

### log-compaction（第 3 遍）
```
s (test_hidden.Hidden.test_compact_preserves_reads)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/private/var/folders/j5/7p7ks_q516q4vdxpxv5n9qnc0000gp/T/ruler-log-compaction-JpvKvE/test_hidden.py", line 34, in test_compact_preserves_reads
    self.assertEqual(s.segments(), [1])
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^^^^^^
AssertionError: Lists differ: [2] != [1]

First differing element 0:
2
1

- [2]
+ [1]

----------------------------------------------------------------------
Ran 6 tests in 0.007s

FAILED (failures=1, errors=1)
```

### piece-table-editor（第 3 遍）
```
========================================================
FAIL: test_coalesce_inserts (test_hidden.Hidden.test_coalesce_inserts)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/private/var/folders/j5/7p7ks_q516q4vdxpxv5n9qnc0000gp/T/ruler-piece-table-editor-mKaGo8/test_hidden.py", line 34, in test_coalesce_inserts
    self.assertEqual(e.text(), '')
    ~~~~~~~~~~~~~~~~^^^^^^^^^^^^^^
AssertionError: 'ba' != ''
- ba


----------------------------------------------------------------------
Ran 7 tests in 0.068s

FAILED (failures=1)
```
