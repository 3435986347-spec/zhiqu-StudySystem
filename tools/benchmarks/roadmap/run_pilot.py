#!/usr/bin/env python3
"""RoadmapBench 两题 pilot 的可信控制、真实 zhiqu 生成与官方评分编排。"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
from pathlib import Path
import shutil
import subprocess
import time
import tomllib
import uuid

REPO = Path(__file__).resolve().parents[3]
CONTROLS = REPO / "benchmark-work/roadmapbench/controls"
DEFAULT_OUT = REPO / "benchmark-work/roadmapbench/pilot-20261120"
TASKS = ("vbt-1.2.0-roadmap", "plr-1.39.0-roadmap")


def now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.chmod(path, 0o600)


def task_spec(task: str) -> dict:
    if task not in TASKS:
        raise ValueError(f"未配置的 RoadmapBench 任务：{task}")
    root = CONTROLS / task
    with (root / "task.toml").open("rb") as handle:
        spec = tomllib.load(handle)
    spec["root"] = root
    spec["official_image"] = spec["environment"]["docker_image"]
    return spec


def execute(argv: list[str], log: Path, *, input_text: str | None = None,
            timeout: int = 1800, stop_container: str | None = None) -> dict:
    started = time.monotonic()
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open("w", encoding="utf-8") as stream:
        process = subprocess.Popen(argv, stdin=subprocess.PIPE if input_text is not None else subprocess.DEVNULL,
                                   stdout=stream, stderr=subprocess.STDOUT, text=True)
        timed_out = False
        try:
            process.communicate(input_text, timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            if stop_container:
                subprocess.run(["docker", "rm", "-f", stop_container], stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, timeout=30)
            process.kill()
            process.communicate()
    return {"exit_code": process.returncode, "timed_out": timed_out,
            "duration_ms": round((time.monotonic() - started) * 1000), "log": str(log)}


def inspect_image(image: str) -> dict:
    result = subprocess.run(["docker", "image", "inspect", image], check=True, capture_output=True, text=True)
    data = json.loads(result.stdout)[0]
    return {"image": image, "id": data["Id"], "repo_digests": data.get("RepoDigests", [])}


def common_docker() -> list[str]:
    return ["docker", "run", "--rm", "--platform", "linux/amd64", "--cpus", "2", "--memory", "4g",
            "--workdir", "/app"]


def mount(kind: str, source: Path | str, target: str, readonly: bool = False) -> list[str]:
    value = f"type={kind},src={source},dst={target}" + (",readonly" if readonly else "")
    return ["--mount", value]


def reward_from(logs: Path) -> dict | None:
    path = logs / "verifier/reward.json"
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def run_control(task: str, kind: str, out: Path) -> dict:
    spec = task_spec(task)
    directory = out / "controls" / task / kind
    logs = directory / "logs"
    if directory.exists():
        shutil.rmtree(directory)
    logs.mkdir(parents=True)
    argv = common_docker() + ["--network", "none", "--init"]
    argv += mount("bind", spec["root"] / "tests", "/tests", True)
    argv += mount("bind", logs, "/logs")
    command = "bash /tests/test.sh"
    if kind == "gold":
        argv += mount("bind", spec["root"] / "solution", "/solution", True)
        command = "bash /solution/solve.sh && bash /tests/test.sh"
    argv += [spec["official_image"], "/bin/bash", "-c", command]
    process = execute(argv, directory / "test-output.log", timeout=1800)
    reward = reward_from(logs)
    expected = 1 if kind == "gold" else 0
    result = {"task_id": task, "kind": kind, "started_at": now(), **inspect_image(spec["official_image"]),
              **process, "reward": reward,
              "valid": reward is not None and reward.get("reward") == expected and not process["timed_out"]}
    write_json(directory / "result.json", result)
    return result


def controls(tasks: list[str], out: Path) -> int:
    result_file = out / "control-results.json"
    results = json.loads(result_file.read_text(encoding="utf-8")) if result_file.exists() else {}
    for task in tasks:
        results[task] = {}
        for kind in ("empty", "gold"):
            result = run_control(task, kind, out)
            results[task][kind] = result
            print(f"{task} {kind}: reward={result['reward']} valid={result['valid']}", flush=True)
            if not result["valid"]:
                write_json(out / "control-results.json", results)
                return 2
    write_json(out / "control-results.json", results)
    return 0


def require_controls(task: str, out: Path) -> None:
    data = json.loads((out / "control-results.json").read_text(encoding="utf-8"))
    if not data.get(task, {}).get("empty", {}).get("valid") or not data.get(task, {}).get("gold", {}).get("valid"):
        raise RuntimeError(f"{task} 的 empty/gold 控制未通过，拒绝付费生成")


def ensure_agent_image(task: str, out: Path) -> dict:
    spec = task_spec(task)
    probe = subprocess.run(["docker", "run", "--rm", "--platform", "linux/amd64", "--entrypoint", "node",
                            spec["official_image"], "--version"], capture_output=True, text=True, timeout=60)
    if probe.returncode == 0:
        return {**inspect_image(spec["official_image"]), "node_version": probe.stdout.strip(), "environment_change": None}
    # 官方 Python 环境不含 Node。只给生成环境加同一个 Debian Node 20 二进制；评分仍用原官方镜像。
    node_source = task_spec("vbt-1.2.0-roadmap")["official_image"]
    tag = f"zhiqu-roadmapbench-{task}:node20"
    build = out / "images" / task
    build.mkdir(parents=True, exist_ok=True)
    dockerfile = (f"FROM --platform=linux/amd64 {node_source} AS node\n"
                  f"FROM --platform=linux/amd64 {spec['official_image']}\n"
                  "COPY --from=node /usr/local/bin/node /usr/local/bin/node\n")
    (build / "Dockerfile").write_text(dockerfile, encoding="utf-8")
    result = execute(["docker", "build", "--pull=false", "--platform", "linux/amd64", "-t", tag, str(build)],
                     build / "build.log", timeout=600)
    if result["exit_code"] != 0:
        raise RuntimeError(f"{task} 评测 Node 环境构建失败，见 {build / 'build.log'}")
    version = subprocess.run(["docker", "run", "--rm", "--platform", "linux/amd64", "--entrypoint", "node",
                              tag, "--version"], check=True, capture_output=True, text=True, timeout=60).stdout.strip()
    return {**inspect_image(tag), "node_version": version,
            "environment_change": "仅在生成镜像加入 Node 20 可执行文件；官方评分镜像不变", "base": spec["official_image"]}


def export_candidate(task: str, volume: str, directory: Path) -> dict:
    spec = task_spec(task)
    # 意图添加让 git diff 同时包含新文件；由可信宿主收集，不让模型执行写 Git 命令。
    prep = common_docker() + ["--network", "none"] + mount("volume", volume, "/app") + [
        spec["official_image"], "/bin/bash", "-c", "git add -N . && git status --short && git diff --stat"]
    status = execute(prep, directory / "git-status.log", timeout=120)
    patch_log = directory / "candidate.patch"
    patch = execute(common_docker() + ["--network", "none"] + mount("volume", volume, "/app") + [
        spec["official_image"], "git", "-C", "/app", "diff", "--binary"], patch_log, timeout=120)
    return {"status": status, "patch": patch, "patch_bytes": patch_log.stat().st_size if patch_log.exists() else 0}


def candidate(task: str, out: Path, auth_path: Path, arm: str = "multi", repetition: int = 1) -> dict:
    if arm not in ("multi", "single"):
        raise ValueError("对照臂只能是 multi 或 single")
    if repetition not in (1, 2, 3):
        raise ValueError("重复编号只能是 1、2、3")
    require_controls(task, out)
    spec = task_spec(task)
    auth = json.loads(auth_path.read_text(encoding="utf-8"))
    if not auth.get("server") or not auth.get("token"):
        raise RuntimeError("复制后的 zhiqu 配置没有 server/token")
    agent_image = ensure_agent_image(task, out)
    run_id = f"roadmap-{arm}-r{repetition}-" + dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    directory = out / "runs" / run_id / task
    logs = directory / "logs"
    logs.mkdir(parents=True)
    volume = f"zhiqu-roadmap-{task}-{uuid.uuid4().hex[:10]}"
    name = f"zhiqu-roadmap-agent-{uuid.uuid4().hex[:10]}"
    payload = {"taskId": task, "modelId": 5, "arm": arm,
               "auth": {"server": auth["server"], "token": auth["token"]},
               "limits": {"maxRounds": 80, "timeoutMs": 1_800_000}}
    argv = common_docker()[:1] + ["run", "--rm", "-i", "--init", "--name", name] + common_docker()[2:]
    argv += ["--env", "HOME=/tmp/home", "--add-host", "host.docker.internal:host-gateway"]
    for host in ("github.com", "api.github.com", "raw.githubusercontent.com", "codeload.github.com", "huggingface.co"):
        argv += ["--add-host", f"{host}:0.0.0.0"]
    argv += mount("volume", volume, "/app")
    argv += mount("bind", REPO / "zhiqu-cli", "/opt/zhiqu/zhiqu-cli", True)
    argv += mount("bind", REPO / "tools/benchmarks/roadmap", "/opt/zhiqu/tools/benchmarks/roadmap", True)
    argv += mount("bind", spec["root"] / "instruction.md", "/task/instruction.md", True)
    argv += mount("bind", logs, "/logs")
    argv += [agent_image["image"], "node", "/opt/zhiqu/tools/benchmarks/roadmap/zhiqu-agent.mjs"]
    protocol = {"task_id": task, "run_id": run_id, "arm": arm, "repetition": repetition,
                "planned_repetitions": 3, "started_at": now(), "model_id": 5,
                "model_name": "deepseek-flash", "effort": "high", "max_rounds": 80, "timeout_ms": 1_800_000,
                "generation_image": agent_image, "grading_image": inspect_image(spec["official_image"]),
                "source_revision": json.loads((CONTROLS / "source-manifest.json").read_text(encoding="utf-8"))["revision"],
                "blocked_hosts": ["github.com", "api.github.com", "raw.githubusercontent.com", "codeload.github.com", "huggingface.co"],
                "extra_allowed_commands": ["pnpm", "npx"] if task.startswith("vbt-") else [],
                "hidden_materials_mounted_to_generation": False, "repeats": 1}
    write_json(directory / "protocol.json", protocol)
    process = execute(argv, directory / "process.log", input_text=json.dumps(payload), timeout=1930, stop_container=name)
    agent_result_path = logs / "agent-result.json"
    agent_result = json.loads(agent_result_path.read_text(encoding="utf-8")) if agent_result_path.exists() else None
    exported = export_candidate(task, volume, directory)
    grade_logs = directory / "grading-logs"
    grade_logs.mkdir()
    grade_argv = common_docker() + ["--network", "none", "--init"] + mount("volume", volume, "/app")
    grade_argv += mount("bind", spec["root"] / "tests", "/tests", True) + mount("bind", grade_logs, "/logs")
    grade_argv += [spec["official_image"], "/bin/bash", "/tests/test.sh"]
    grading_process = execute(grade_argv, directory / "grading-output.log", timeout=1800)
    reward = reward_from(grade_logs)
    subprocess.run(["docker", "volume", "rm", "-f", volume], capture_output=True, timeout=60)
    result = {"task_id": task, "run_id": run_id, "arm": arm, "repetition": repetition,
              "finished_at": now(), "generation_process": process, "generation": agent_result,
              "collection": exported, "grading_process": grading_process, "reward": reward,
              "valid_score": reward is not None and not grading_process["timed_out"]}
    write_json(directory / "result.json", result)
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    control_parser = sub.add_parser("controls")
    control_parser.add_argument("--tasks", default=",".join(TASKS))
    control_parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    run_parser = sub.add_parser("candidate")
    run_parser.add_argument("--task", required=True, choices=TASKS)
    run_parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    run_parser.add_argument("--auth", type=Path, default=REPO / "benchmark-work/auth/config.json")
    run_parser.add_argument("--arm", choices=("multi", "single"), default="multi")
    run_parser.add_argument("--repetition", type=int, choices=(1, 2, 3), default=1)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    if args.command == "controls":
        raise SystemExit(controls([x.strip() for x in args.tasks.split(",") if x.strip()], out))
    result = candidate(args.task, out, args.auth.resolve(), args.arm, args.repetition)
    print(json.dumps({"task_id": args.task, "run_id": result["run_id"], "arm": result["arm"],
                      "repetition": result["repetition"], "reward": result["reward"],
                      "generation_status": result["generation"] and result["generation"]["generation_status"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
