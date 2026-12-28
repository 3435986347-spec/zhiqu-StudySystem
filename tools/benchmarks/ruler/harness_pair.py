"""Compare local records without executing calls or emitting prompts, arguments or replies."""
import json
import pathlib
import sqlite3
import sys
from collections import Counter
from contextlib import closing


def require(condition):
    if not condition:
        raise ValueError()


def total(rows, field):
    values = [r.get(field) for r in rows]
    if values and all(type(v) is int and v >= 0 for v in values):
        return sum(values)
    return None


def input_usage(rows, minimax=False):
    # Only compare like quantities. MiniMax can report the cache separately,
    # whereas the CLI records cached tokens as a subset of the prompt.
    if minimax:
        raw = total(rows, "input_tokens")
        cached = total(rows, "cache_read")
        if None in (raw, cached, total(rows, "total_tokens"), total(rows, "output_tokens")):
            prompt = None
        elif all(r["total_tokens"] == r["input_tokens"] + r["cache_read"] + r["output_tokens"] for r in rows):
            prompt = raw + cached
        elif all(r["total_tokens"] == r["input_tokens"] + r["output_tokens"] and
                 r["input_tokens"] >= r["cache_read"] for r in rows):
            prompt = raw
        else:
            prompt = None
    else:
        prompt, cached = total(rows, "prompt"), total(rows, "cached")
        if cached is not None and prompt is not None and any(r["cached"] > r["prompt"] for r in rows):
            cached = None
    return dict(prompt_tokens=prompt, cached_tokens=cached,
                uncached_tokens=None if None in (prompt, cached) else prompt - cached)


def prompts(values):
    require(values and all(isinstance(v, str) and v.strip() for v in values))
    require(all(v in ("继续", "continue") for v in values[1:]))
    return values[0]


def summary(rows, usage, tools):
    counts = Counter()
    for t in tools:
        name = t.get("tool_name") or (t.get("function") or {}).get("name")
        require(isinstance(name, str) and name)
        if name in ("preview_page", "check_page", "view_shot", "mcp_browser"):
            counts["browser"] += 1
        elif name in ("write", "edit", "write_file", "edit_file", "apply_patch"):
            counts["edits"] += 1
        elif name in ("web_search", "web_fetch"):
            counts["research"] += 1
        else:
            counts["other"] += 1
    return dict(continuations=len(rows)-1, completions=len(usage), tool_calls=len(tools),
                browser=counts["browser"], edits=counts["edits"], research=counts["research"],
                other=counts["other"])


def minimax(database, session):
    uri = pathlib.Path(database).resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as db:
        db.execute("pragma query_only=on")
        db.execute("pragma trusted_schema=off")
        rows = [json.loads(row[0]) for row in db.execute(
            "select data_json from local_runtime_message_rows where session_id=? order by id", (session,))]
    user = [r["msg_content"] for r in rows if r["role"] == "user"]
    assistant = [r for r in rows if r["role"] == "assistant"]
    usage = [r.get("usage") or {} for r in assistant]
    tools = [t for r in assistant for t in r.get("tool_calls") or []]
    flags = []
    for tool in tools:
        data = tool.get("tool_call_result_data") or {}
        if isinstance(data, str):
            try:
                data = json.loads(data)
            except ValueError:
                data = {}
        details = data.get("details") or {} if isinstance(data, dict) else {}
        if isinstance(details, dict) and isinstance(details.get("is_error"), bool):
            flags.append(details["is_error"])
    status_three = sum(t.get("tool_call_status") == 3 for t in tools)
    return prompts(user), dict(summary(user, usage, tools), **input_usage(usage, minimax=True),
                               completion_tokens=total(usage, "output_tokens"), model_failures=None,
                               tool_failures=sum(flags) if len(flags) == len(tools) else None,
                               explicit_tool_errors=sum(flags) if flags else None,
                               tool_status_3=status_three if tools else None, quality_passed=None,
                               stopped=assistant[-1].get("finish_reason") == "stop" if assistant else None)


def zhiqu(path):
    with open(path, encoding="utf-8") as stream:
        rows = [json.loads(line) for line in stream if line.strip()]
    require(not any(r["type"] == "steer" and r.get("text") not in ("继续", "continue") for r in rows))
    user = [r["text"] for r in rows if r["type"] in ("said", "steer")]
    messages = [r["message"] for r in rows if r["type"] == "message"]
    recorded = [r["message"]["content"] for r in rows if r["type"] == "message"
                and r["message"]["role"] == "user" and not r.get("origin")]
    if not user:
        user = recorded
    elif recorded and (not any(r["type"] == "said" for r in rows) or len(recorded) > len(user)):
        require(prompts(recorded) == prompts(user))
    assistant = [m for m in messages if m["role"] == "assistant"]
    tools = [t for r in assistant for t in r.get("tool_calls") or []]
    usage = [r for r in rows if r["type"] == "usage"]
    quality = [r.get("passed") for r in rows if r["type"] == "quality"]
    failures = sum(r["type"] == "model_failure" for r in rows)
    return prompts(user), dict(summary(user, usage, tools), **input_usage(usage),
                               completion_tokens=total(usage, "completion"), model_failures=failures if failures or usage else None,
                               tool_failures=None, explicit_tool_errors=None, tool_status_3=None, quality_passed=quality[-1] if quality else None,
                               stopped=bool(messages[-1].get("content") and messages[-1]["role"] == "assistant"
                                            and not messages[-1].get("tool_calls")) if messages else None)


def pair(database, session, path):
    first, a = minimax(database, session)
    second, b = zhiqu(path)
    require(first == second)
    delta = {key: b[key] - a[key] if type(a[key]) is int and type(b[key]) is int else None for key in a}
    return dict(minimax=a, zhiqu=b, difference=delta,
                missing={name: [key for key, val in report.items() if val is None]
                         for name, report in (("minimax", a), ("zhiqu", b))})


if __name__ == "__main__":
    try:
        print(json.dumps(pair(*sys.argv[1:]), indent=2))
    except (OSError, sqlite3.Error, KeyError, ValueError, TypeError, AttributeError):
        print("Invalid records, mismatched prompt or additional task.", file=sys.stderr)
        sys.exit(2)
