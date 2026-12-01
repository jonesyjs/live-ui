#!/usr/bin/env python3
"""Find Claude Code sessions on this machine, so the voice bot's back agent can continue one.

    sessions.py list [--cwd <folder>] [--limit 15]     recent sessions as JSON (newest first)
    sessions.py find <session-id>                       one session as JSON

A session is a transcript at ~/.claude/projects/<encoded folder>/<session-id>.jsonl. Resuming it with the
Agent SDK (resume=<id>, no fork) continues the SAME session: new turns are appended to that transcript.
Only one place should be in a session at a time.
"""
import json
import os
import sys
from pathlib import Path

PROJECTS = Path.home() / ".claude" / "projects"


def _head_cwd(f: Path) -> str | None:
    with open(f, "rb") as fh:
        for raw in fh.read(256_000).splitlines():
            try:
                d = json.loads(raw)
            except Exception:
                continue
            if d.get("cwd"):
                return d["cwd"]
    return None


def _first_prompt(f: Path) -> str:
    with open(f, "rb") as fh:
        for raw in fh.read(512_000).splitlines():
            try:
                d = json.loads(raw)
            except Exception:
                continue
            if d.get("type") != "user":
                continue
            c = (d.get("message") or {}).get("content")
            if isinstance(c, list):
                c = " ".join(b.get("text", "") for b in c if isinstance(b, dict) and b.get("type") == "text")
            if isinstance(c, str):
                c = c.strip()
                if c and not c.startswith("<") and not c.startswith("Caveat"):
                    return c[:100]
    return ""


def _title(f: Path) -> str:
    """Newest custom or AI title in the transcript tail; else the first prompt."""
    size = f.stat().st_size
    with open(f, "rb") as fh:
        fh.seek(max(0, size - 400_000))
        tail = fh.read().splitlines()
    for raw in reversed(tail):
        if b'"custom-title"' not in raw and b'"ai-title"' not in raw:
            continue
        try:
            d = json.loads(raw)
        except Exception:
            continue
        t = d.get("customTitle") or d.get("title") or d.get("aiTitle")
        if t:
            return t
    return _first_prompt(f) or f.stem


def info(f: Path) -> dict:
    return {"id": f.stem, "title": _title(f), "cwd": _head_cwd(f), "modified": f.stat().st_mtime,
            "size_mb": round(f.stat().st_size / 1e6, 1), "path": str(f)}


def find(sid: str) -> dict | None:
    for f in PROJECTS.glob(f"*/{sid}.jsonl"):
        return info(f)
    return None


def recent(cwd: str | None = None, limit: int = 15) -> list[dict]:
    files = sorted(PROJECTS.glob("*/*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)
    out = []
    want = os.path.realpath(cwd) if cwd else None
    for f in files[:200]:
        try:
            i = info(f)
        except Exception:
            continue
        if want and (not i["cwd"] or os.path.realpath(i["cwd"]) != want):
            continue
        first = _first_prompt(f)
        if first.startswith(("Simon just connected", "Task t")):  # the voice bot's own sessions
            continue
        out.append(i)
        if len(out) >= limit:
            break
    return out


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["find"] and len(a) > 1:
        print(json.dumps(find(a[1])))
    else:
        cwd = a[a.index("--cwd") + 1] if "--cwd" in a else None
        limit = int(a[a.index("--limit") + 1]) if "--limit" in a else 15
        print(json.dumps(recent(cwd, limit)))


def recent_turns(sid: str, n: int = 16, max_chars: int = 350) -> list[dict]:
    """The last n spoken-style turns of a session (user prompts and Claude's text replies), for the talk agent."""
    s = find(sid)
    if not s:
        return []
    f = Path(s["path"])
    size = f.stat().st_size
    with open(f, "rb") as fh:
        fh.seek(max(0, size - 4_000_000))
        lines = fh.read().splitlines()
    turns = []
    for raw in lines:
        if b'"type":"user"' not in raw and b'"type":"assistant"' not in raw:
            continue
        try:
            d = json.loads(raw)
        except Exception:
            continue
        role = d.get("type")
        c = (d.get("message") or {}).get("content")
        if isinstance(c, list):
            c = " ".join(b.get("text", "") for b in c if isinstance(b, dict) and b.get("type") == "text")
        if not isinstance(c, str):
            continue
        c = " ".join(c.split())
        if not c or c.startswith(("<", "[Request interrupted", "Caveat")) or "tool_use_id" in c:
            continue
        if turns and turns[-1]["role"] == role:
            turns[-1]["text"] = (turns[-1]["text"] + " " + c)[-max_chars:]
        else:
            turns.append({"role": "Simon" if role == "user" else "Claude", "text": c[:max_chars]})
    for t in turns:
        if t["role"] in ("user", "assistant"):
            t["role"] = "Simon" if t["role"] == "user" else "Claude"
    return turns[-n:]
