#!/usr/bin/env python3
"""两题、两种代理臂、各三遍；复用首遍多代理，只执行其余十遍。"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys

REPO = Path(__file__).resolve().parents[3]
PILOT = REPO / "benchmark-work/roadmapbench/pilot-20261120"
DEFAULT_OUT = REPO / "benchmark-work/roadmapbench/replication-20261120"
TASKS = ("plr-1.39.0-roadmap", "vbt-1.2.0-roadmap")
# 交错任务和对照臂，降低时间漂移只落在某一臂上的风险。
PLAN = [(task, arm, repetition) for repetition in (1, 2, 3)
        for arm, tasks in (("single", TASKS), ("multi", TASKS))
        for task in tasks if not (arm == "multi" and repetition == 1)]
REUSED = {
    ("plr-1.39.0-roadmap", "multi", 1): "pilot-20261120-013904",
    ("vbt-1.2.0-roadmap", "multi", 1): "pilot-20261120-015217",
}


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.chmod(0o600)
    temporary.replace(path)


def existing(out: Path, task: str, arm: str, repetition: int):
    runs = out / "runs"
    if not runs.exists():
        return None
    matches = []
    for protocol in runs.glob(f"*/{task}/protocol.json"):
        data = json.loads(protocol.read_text(encoding="utf-8"))
        if data.get("arm") == arm and data.get("repetition") == repetition:
            matches.append(protocol.parent)
    if not matches:
        return None
    if len(matches) != 1:
        raise RuntimeError(f"{task} {arm} r{repetition} 有重复目录，停止以免混淆")
    directory = matches[0]
    result_path = directory / "result.json"
    if not result_path.exists():
        raise RuntimeError(f"{directory} 有未完成运行，需人工检查，不能自动重复生成")
    result = json.loads(result_path.read_text(encoding="utf-8"))
    if not result.get("valid_score") or result.get("reward") is None:
        raise RuntimeError(f"{directory} 没有有效官方分数，需人工检查")
    if result.get("generation", {}).get("generation_status") in ("gateway_error", "protocol_error", "model_mismatch"):
        raise RuntimeError(f"{directory} 是基础设施／协议异常，不能作为已完成能力样本")
    return directory


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--auth", type=Path, default=REPO / "benchmark-work/auth/config.json")
    parser.add_argument("--plan-only", action="store_true")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    controls = PILOT / "control-results.json"
    target_controls = out / "control-results.json"
    if target_controls.exists():
        assert json.loads(target_controls.read_text(encoding="utf-8")) == json.loads(controls.read_text(encoding="utf-8"))
    else:
        shutil.copyfile(controls, target_controls)
    worker = REPO / "tools/benchmarks/roadmap/zhiqu-agent.mjs"
    worker_sha = hashlib.sha256(worker.read_bytes()).hexdigest()
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=REPO, text=True).strip()
    cli_tree = subprocess.check_output(["git", "rev-parse", "HEAD:zhiqu-cli"], cwd=REPO, text=True).strip()
    manifest = {"schema_version": 1, "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
                "repository_commit": commit, "cli_tree": cli_tree, "worker_sha256": worker_sha,
                "model_id": 5, "model_name": "deepseek-flash", "effort": "high", "max_rounds": 80,
                "planned_per_task_arm": 3, "new_runs": len(PLAN), "reused_runs": [
                    {"task_id": task, "arm": arm, "repetition": repetition, "run_id": run,
                     "path": str(PILOT / "runs" / run / task)}
                    for (task, arm, repetition), run in REUSED.items()],
                "plan": [{"task_id": task, "arm": arm, "repetition": repetition} for task, arm, repetition in PLAN]}
    write_json(out / "matrix-manifest.json", manifest)
    print(json.dumps({"out": str(out), "new_runs": len(PLAN), "worker_sha256": worker_sha}, ensure_ascii=False), flush=True)
    if args.plan_only:
        return
    progress_path = out / "matrix-progress.json"
    for index, (task, arm, repetition) in enumerate(PLAN, 1):
        done = existing(out, task, arm, repetition)
        if done:
            print(f"[{index}/{len(PLAN)}] 跳过已有有效结果：{done}", flush=True)
            continue
        assert hashlib.sha256(worker.read_bytes()).hexdigest() == worker_sha, "运行中 worker 发生变化"
        print(f"[{index}/{len(PLAN)}] 开始 {task} {arm} r{repetition}：{dt.datetime.now().isoformat()}", flush=True)
        write_json(progress_path, {"status": "running", "index": index, "total": len(PLAN),
                                   "task_id": task, "arm": arm, "repetition": repetition,
                                   "started_at": dt.datetime.now(dt.timezone.utc).isoformat()})
        command = [sys.executable, str(REPO / "tools/benchmarks/roadmap/run_pilot.py"), "candidate",
                   "--task", task, "--arm", arm, "--repetition", str(repetition),
                   "--out", str(out), "--auth", str(args.auth.resolve())]
        completed = subprocess.run(command, cwd=REPO)
        if completed.returncode != 0:
            write_json(progress_path, {"status": "failed", "index": index, "total": len(PLAN),
                                       "task_id": task, "arm": arm, "repetition": repetition,
                                       "exit_code": completed.returncode})
            raise SystemExit(completed.returncode)
        directory = existing(out, task, arm, repetition)
        assert directory is not None
        result = json.loads((directory / "result.json").read_text(encoding="utf-8"))
        print(f"[{index}/{len(PLAN)}] 完成 {task} {arm} r{repetition}："
              f"reward={result['reward']} status={result['generation']['generation_status']}", flush=True)
    write_json(progress_path, {"status": "done", "completed_new_runs": len(PLAN),
                               "finished_at": dt.datetime.now(dt.timezone.utc).isoformat()})
    print("十遍新增生成及官方评分全部完成。", flush=True)


if __name__ == "__main__":
    main()
