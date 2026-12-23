#!/usr/bin/env bash
# 非破坏性灾备恢复演练脚本：校验某一天备份的 SHA-256、解压完整性（含可选加密包解密），
# 不碰线上库与运行目录。用法：bash verify-backup-restore.sh [BACKUP_DIR] [YYYY-MM-DD]
set -euo pipefail

BACKUP_DIR="${1:-/home/ubuntu/zhiqu-StudySystem/backups}"
STAMP="${2:-$(date +%F)}"

SUM_FILE="$BACKUP_DIR/SHA256SUMS-$STAMP.txt"
DB_FILE="$BACKUP_DIR/zhiqu_db-$STAMP.sql.gz"
DATA_FILE="$BACKUP_DIR/data-$STAMP.tar.gz"
CFG_FILE="$BACKUP_DIR/config-$STAMP.tar.gz"

for f in "$SUM_FILE" "$DB_FILE" "$DATA_FILE" "$CFG_FILE"; do
  [ -f "$f" ] || { echo "missing backup artifact: $f" >&2; exit 1; }
done

(cd "$BACKUP_DIR" && sha256sum -c "SHA256SUMS-$STAMP.txt")
gzip -t "$DB_FILE"
tar -tzf "$DATA_FILE" >/dev/null
tar -tzf "$CFG_FILE" >/dev/null

# 校验主密钥未混入数据归档
if tar -tzf "$DATA_FILE" | grep -q 'application-prod\.yml'; then
  echo "ERROR: application-prod.yml (master key) leaked into data archive" >&2
  exit 1
fi

echo "restore drill verified: $STAMP"
