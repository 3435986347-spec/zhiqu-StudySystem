#!/usr/bin/env bash
# 在服务器sudo执行：密钥从root配置进入Node环境，不进命令行、终端输出或浏览器。
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "要用 sudo 跑" >&2; exit 1; }
BASE=${BASE:-/home/ubuntu/zhiqu-StudySystem}
[[ $# = 0 || ( $# = 1 && "$1" = --json ) ]] || { echo "用法：sudo pinglet-stats.sh [--json]" >&2; exit 1; }
[ -r "$BASE/config/pinglet.env" ] || { echo "尚未安装Pinglet" >&2; exit 1; }
set -a
source "$BASE/config/pinglet.env"
set +a
ZQ_PINGLET_JSON=${1:-} /usr/bin/node --input-type=module - <<'JS'
try {
  const headers = { Authorization: 'Basic ' + Buffer.from(process.env.PINGLET_ADMIN_USER + ':' + process.env.PINGLET_ADMIN_PASSWORD).toString('base64') };
  const response = await fetch('http://127.0.0.1:3456/stats?pkg=zhiqu-web', { headers, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('服务返回HTTP ' + response.status);
  const data = await response.json();
  if (process.env.ZQ_PINGLET_JSON === '--json') console.log(JSON.stringify(data, null, 2));
  else {
    console.log('知趣网站访客统计（Pinglet）');
    console.log('累计页面访问（PV）：' + data.totalPings);
    console.log('累计独立浏览器：' + data.uniqueUsers + '（跨设备/清理本地存储会重新计数，不代表真实人数）');
    console.log('每日页面访问（UTC日期，非每日UV）：');
    const days = Object.entries(data.days || {}).sort(([a], [b]) => b.localeCompare(a));
    if (!days.length) console.log('  暂无数据');
    for (const [day, count] of days) console.log('  ' + day + '  ' + count);
  }
} catch (error) { console.error('读取访客统计失败：' + error.message); process.exitCode = 1; }
JS
