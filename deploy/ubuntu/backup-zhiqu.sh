#!/usr/bin/env bash
# 每晚一份：数据库、上传的文件、配置（配置里有主密钥：没有它，库里的密文解不开）。留 7 天，只有 root 读得了。
# 这份备份和数据在同一台机器上，机器没了它也没了：要真的安全，再把 backups/ 同步到别处。
set -euo pipefail
BASE=${BASE:-/home/ubuntu/zhiqu-StudySystem}
DEST=$BASE/backups
STAMP=$(date +%F)
umask 077
mkdir -p "$DEST"
mysqldump --single-transaction --routines --no-tablespaces zhiqu_db | gzip > "$DEST/.db-$STAMP.tmp"
mv "$DEST/.db-$STAMP.tmp" "$DEST/zhiqu_db-$STAMP.sql.gz"
FILES=(-C "$BASE" data/uploads config)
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
  FILES+=(-C "$SNAPSHOT" data/pinglet)
fi
tar -czf "$DEST/.files-$STAMP.tmp" "${FILES[@]}"
mv "$DEST/.files-$STAMP.tmp" "$DEST/files-$STAMP.tar.gz"
find "$DEST" -maxdepth 1 -type f -mtime +7 -delete
echo "backup ok: $STAMP"
