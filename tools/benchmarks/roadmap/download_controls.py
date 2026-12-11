#!/usr/bin/env python3
"""下载 RoadmapBench 的公开说明与私有控制文件，不下载整份源码快照。

预构建 Docker 镜像提供 V_OLD 源码；agent 只看到 instruction.md。tests/ 与
solution/ 只挂载到空补丁、参考答案和候选评分容器，绝不挂载到生成容器。
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import time
from urllib.parse import quote
from urllib.request import Request, urlopen

DATASET = "UnipatAI/RoadmapBench"
API = f"https://huggingface.co/api/datasets/{DATASET}"
RESOLVE = f"https://huggingface.co/datasets/{DATASET}/resolve"


def fetch(url: str, retries: int = 3) -> bytes:
    last = None
    for attempt in range(retries):
        try:
            req = Request(url, headers={"User-Agent": "zhiqu-roadmap-eval/1"})
            with urlopen(req, timeout=60) as response:
                return response.read()
        except Exception as exc:  # 网络错误最后一次再抛出
            last = exc
            if attempt + 1 < retries:
                time.sleep(1 + attempt * 2)
    raise RuntimeError(f"下载失败：{url}: {last}")


def json_at(url: str):
    return json.loads(fetch(url).decode("utf-8"))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tasks", required=True, help="逗号分隔的 task_id")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    tasks = [x.strip() for x in args.tasks.split(",") if x.strip()]
    if not tasks:
        raise SystemExit("至少给一个 task_id")

    info = json_at(API)
    revision = info.get("sha")
    if not revision:
        raise SystemExit("数据集元数据没有 commit sha")
    root = args.out.resolve()
    root.mkdir(parents=True, exist_ok=True)
    manifest = {"dataset": DATASET, "revision": revision, "tasks": {}}

    for task in tasks:
        entries = {}
        for section in ("tests", "solution"):
            url = f"{API}/tree/{quote(revision, safe='')}/{quote(task, safe='')}/{section}"
            entries[section] = json_at(url)
        files = [f"{task}/instruction.md", f"{task}/task.toml"]
        files += [x["path"] for section in entries.values() for x in section if x.get("type") == "file"]
        record = []
        for name in files:
            data = fetch(f"{RESOLVE}/{quote(revision, safe='')}/{quote(name, safe='/')}")
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
            record.append({"path": name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
        manifest["tasks"][task] = {"files": sorted(record, key=lambda x: x["path"])}
        print(f"{task}: {len(record)} 个控制文件")

    overview = fetch(f"{RESOLVE}/{quote(revision, safe='')}/tasks_overview.jsonl")
    (root / "tasks_overview.jsonl").write_bytes(overview)
    manifest["overview_sha256"] = hashlib.sha256(overview).hexdigest()
    (root / "source-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"固定数据集 revision：{revision}")


if __name__ == "__main__":
    main()
