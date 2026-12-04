#!/usr/bin/env bash
# 只装本机准备好的离线包；配置/数据永不随发布替换。ENABLE_PINGLET=0显式跳过本次安装或更新。
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "要用 sudo 跑" >&2; exit 1; }
if [ "${ENABLE_PINGLET:-1}" = 0 ]; then echo "ENABLE_PINGLET=0：跳过访客统计安装/更新"; exit 0; fi
HERE=$(cd "$(dirname "$0")" && pwd)
BASE=${BASE:-/home/ubuntu/zhiqu-StudySystem}
BUNDLE=${1:-$BASE/incoming/pinglet-bundle}
[[ "$BASE" =~ ^/[A-Za-z0-9._/-]+$ && "$BASE" != *..* ]] || { echo "BASE 必须是无空格和..的绝对路径" >&2; exit 1; }
[ -f "$BUNDLE/bundle.manifest.json" ] || { echo "缺少Pinglet离线包：先按README在开发机npm ci、prepare-bundle并上传，或执行正常deploy脚本" >&2; exit 1; }
/usr/bin/node "$HERE/pinglet/verify-bundle.mjs" "$BUNDLE"
/usr/bin/node -e 'if(Number(process.versions.node.split(".")[0])<18)process.exit(1)'

id zhiqu-pinglet >/dev/null 2>&1 || useradd --system --home-dir /var/lib/zhiqu-pinglet --create-home --shell /usr/sbin/nologin zhiqu-pinglet
install -d -o root -g root -m 755 "$BASE/app/pinglet" "$BASE/app/pinglet/releases"
install -d -o zhiqu-pinglet -g zhiqu-pinglet -m 700 "$BASE/data/pinglet"
# 不把服务加进后端的zhiqu组：只授予穿过父目录的权限，不能读其他配置和业务数据。
setfacl -m u:zhiqu-pinglet:--x "$(dirname "$BASE")" "$BASE/config" "$BASE/data"
CONFIG=$BASE/config/pinglet.env
if [ ! -f "$CONFIG" ]; then
  umask 077
  ZQ_PINGLET_CONFIG="$CONFIG" ZQ_PINGLET_DATA="$BASE/data/pinglet" python3 - <<'PY'
import os, secrets
fd = os.open(os.environ['ZQ_PINGLET_CONFIG'], os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o640)
with os.fdopen(fd, 'w', encoding='utf8') as file:
    file.write('PINGLET_ADMIN_USER=admin\nPINGLET_ADMIN_PASSWORD=' + secrets.token_hex(32) + '\nPINGLET_DATA_DIR=' + os.environ['ZQ_PINGLET_DATA'] + '\n')
PY
fi
chown root:zhiqu-pinglet "$CONFIG"
chmod 640 "$CONFIG"
STAMP=$(date +%Y%m%d%H%M%S)-$$
APP=$BASE/app/pinglet
RELEASE=$APP/releases/0.2.2-$STAMP
install -d -o root -g root -m 755 "$RELEASE"
cp -R "$BUNDLE/." "$RELEASE/"
chown -R root:root "$RELEASE"
chmod -R a+rX "$RELEASE"
PREVIOUS=$(readlink "$APP/current" || true)
ln -s "$RELEASE" "$APP/.current-$STAMP"
mv -Tf "$APP/.current-$STAMP" "$APP/current"
ZQ_PINGLET_UNIT="$HERE/zhiqu-pinglet.service" ZQ_PINGLET_BASE="$BASE" python3 - <<'PY'
import os
from pathlib import Path
source = Path(os.environ['ZQ_PINGLET_UNIT']).read_text()
Path('/etc/systemd/system/zhiqu-pinglet.service').write_text(source.replace('/home/ubuntu/zhiqu-StudySystem', os.environ['ZQ_PINGLET_BASE']))
PY
chmod 644 /etc/systemd/system/zhiqu-pinglet.service
install -m 755 "$HERE/pinglet-stats.sh" "$BASE/deploy/pinglet-stats.sh"
systemctl daemon-reload
systemctl enable zhiqu-pinglet >/dev/null
READY=0
if systemctl restart zhiqu-pinglet; then
  for attempt in $(seq 1 20); do
    if systemctl is-active --quiet zhiqu-pinglet && curl -fsS --max-time 1 http://127.0.0.1:3456/health | python3 -c 'import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get("ok") is True and d.get("version")=="0.2.2" else 1)' >/dev/null 2>&1; then READY=1; break; fi
    sleep 1
  done
fi
if [ "$READY" != 1 ]; then
  if [ -n "$PREVIOUS" ]; then
    ln -s "$PREVIOUS" "$APP/.rollback-$STAMP"
    mv -Tf "$APP/.rollback-$STAMP" "$APP/current"
    systemctl restart zhiqu-pinglet || true
  else
    systemctl stop zhiqu-pinglet || true
  fi
  echo "Pinglet未通过本机健康检查；已有旧版时已恢复程序链接，数据/密码未改。请看journalctl -u zhiqu-pinglet" >&2
  exit 1
fi
# validate通过才原子替换，不让配置错误带走已有网站。仅reload Caddy，不重启后端。
install -m 644 "$HERE/Caddyfile" /etc/caddy/.Caddyfile.pinglet.new
caddy validate --config /etc/caddy/.Caddyfile.pinglet.new --adapter caddyfile
if [ -f /etc/caddy/Caddyfile ]; then cp -p /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak-pinglet-$STAMP"; fi
mv /etc/caddy/.Caddyfile.pinglet.new /etc/caddy/Caddyfile
if systemctl is-active --quiet caddy; then systemctl reload caddy; else systemctl enable --now caddy; fi
echo "Pinglet 0.2.2已安装；统计只在本机，运行 sudo $BASE/deploy/pinglet-stats.sh 查看。"
