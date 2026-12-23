#!/usr/bin/env bash
# 每晚一份容灾备份：数据库 + 上传资料 + Pinglet 统计归档，与包含主密钥的 config 目录严格分包。
# 为什么分包：config/application-prod.yml 含 app.crypto.master-key，把主密钥与数据库密文打进同一归档、
# 或仅存在同一台机器上，均存在单点丢失与密钥同泄风险。
#
# 可选异地同步与加密（由 /etc/default/zhiqu-backup 或环境变量传入，密钥不进命令行）：
#   BACKUP_OFFSITE_TARGET=rclone:zhiqu-dr/backups  或  s3://my-bucket/zhiqu-backups
#   BACKUP_KEY_OFFSITE_TARGET=...                  （建议将 config 加密包同步到与数据桶隔离的密钥库）
#   BACKUP_PASSPHRASE_FILE=/root/.zhiqu-backup.pass（存在时，异地上传前使用 AES-256-CBC PBKDF2 加密）
set -euo pipefail
BASE=${BASE:-/home/ubuntu/zhiqu-StudySystem}
DEST=$BASE/backups
STAMP=$(date +%F)
umask 077
mkdir -p "$DEST"

if [ -f /etc/default/zhiqu-backup ]; then
  # shellcheck disable=SC1091
  source /etc/default/zhiqu-backup
fi

# 1. 数据库备份（纯数据，不含主密钥）
mysqldump --single-transaction --routines --no-tablespaces zhiqu_db | gzip > "$DEST/.db-$STAMP.tmp"
mv "$DEST/.db-$STAMP.tmp" "$DEST/zhiqu_db-$STAMP.sql.gz"

# 2. 用户上传与 Pinglet 快照（数据层）
DATA_FILES=(-C "$BASE" data/uploads)
SNAPSHOT=''
trap 'if [ -n "$SNAPSHOT" ]; then rm -rf "$SNAPSHOT"; fi' EXIT
if [ -d "$BASE/data/pinglet" ]; then
  SNAPSHOT=$(mktemp -d "$DEST/.pinglet-snapshot.XXXXXX")
  # NDJSON在持续追加：按打开文件时的长度做固定快照，并只留下完整行。
  # 只处理统计目录，不用ignore-failed-read掩盖上传资料或配置的读取失败。
  ZQ_PINGLET_SOURCE="$BASE/data/pinglet" ZQ_PINGLET_SNAPSHOT="$SNAPSHOT/data/pinglet" python3 - <<'PY'
import os, stat
from pathlib import Path
source, dest = Path(os.environ['ZQ_PINGLET_SOURCE']), Path(os.environ['ZQ_PINGLET_SNAPSHOT'])
dest.mkdir(parents=True, mode=0o700)
for entry in source.iterdir():
    fd = os.open(entry, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise RuntimeError('Pinglet backup expects regular files')
        left, end, last_line = info.st_size, 0, 0
        with (dest / entry.name).open('xb') as out:
            while left:
                chunk = os.read(fd, min(left, 65536))
                if not chunk:
                    break
                out.write(chunk)
                cut = chunk.rfind(b'\n')
                if cut >= 0:
                    last_line = end + cut + 1
                end += len(chunk)
                left -= len(chunk)
            if entry.suffix == '.ndjson':
                out.truncate(last_line)
    finally:
        os.close(fd)
PY
  DATA_FILES+=(-C "$SNAPSHOT" data/pinglet)
fi
tar -czf "$DEST/.data-$STAMP.tmp" "${DATA_FILES[@]}"
mv "$DEST/.data-$STAMP.tmp" "$DEST/data-$STAMP.tar.gz"

# 3. 配置文件（含主密钥）独立打包，不与业务数据混在同一归档
tar -czf "$DEST/.config-$STAMP.tmp" -C "$BASE" config
mv "$DEST/.config-$STAMP.tmp" "$DEST/config-$STAMP.tar.gz"

# 4. 生成 SHA-256 校验清单（便于异地拉取后与恢复演练核对完整性）
(cd "$DEST" && sha256sum "zhiqu_db-$STAMP.sql.gz" "data-$STAMP.tar.gz" "config-$STAMP.tar.gz" > "SHA256SUMS-$STAMP.txt")

upload_file() {
  local src="$1"
  local target="$2"
  local payload="$src"
  local enc_tmp=""
  if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -f "$BACKUP_PASSPHRASE_FILE" ]; then
    enc_tmp="${src}.enc"
    openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in "$src" -out "$enc_tmp" -pass "file:$BACKUP_PASSPHRASE_FILE"
    payload="$enc_tmp"
  fi
  if [[ "$target" == s3://* ]]; then
    aws s3 cp "$payload" "${target%/}/$(basename "$payload")" --only-show-errors
  else
    rclone copy "$payload" "$target"
  fi
  if [ -n "$enc_tmp" ]; then
    rm -f "$enc_tmp"
  fi
}

# 5. 可选异地同步（数据与主密钥分桶/分目标）
if [ -n "${BACKUP_OFFSITE_TARGET:-}" ]; then
  upload_file "$DEST/zhiqu_db-$STAMP.sql.gz" "$BACKUP_OFFSITE_TARGET"
  upload_file "$DEST/data-$STAMP.tar.gz" "$BACKUP_OFFSITE_TARGET"
  upload_file "$DEST/SHA256SUMS-$STAMP.txt" "$BACKUP_OFFSITE_TARGET"
fi
if [ -n "${BACKUP_KEY_OFFSITE_TARGET:-}" ]; then
  upload_file "$DEST/config-$STAMP.tar.gz" "$BACKUP_KEY_OFFSITE_TARGET"
fi

find "$DEST" -maxdepth 1 -type f -mtime +7 -delete
echo "backup ok: $STAMP"
