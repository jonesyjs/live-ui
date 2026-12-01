"""Voice layer for the live canvas (Pipecat 1.16 + Claude Agent SDK).

Speak in the browser -> Deepgram (speech to text) -> Claude via the Agent SDK -> Cartesia (speech).
Claude runs on Simon's Claude subscription (the Claude Code login), not an API key.
It has three in-process tools that edit the live Excalidraw canvas, so the board on
http://localhost:5173 changes while you talk.

Run:  cd ~/Desktop/small-apps/live-ui/voice && .venv/bin/python bot.py
Then open http://localhost:7860/client and press Connect.

Keys (Deepgram, Cartesia) come from voice/.env. This script never prints them.
"""

import asyncio
import json
import os
import re
import time
from pathlib import Path

from dotenv import load_dotenv
from loguru import logger

from claude_agent_sdk import (
    AssistantMessage, ClaudeAgentOptions, ClaudeSDKClient, ResultMessage, StreamEvent, TextBlock, ToolUseBlock,
    UserMessage, ToolResultBlock, PermissionResultAllow, PermissionResultDeny,
    create_sdk_mcp_server, tool,
)
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.frames.frames import (
    CancelFrame, EndFrame, Frame, InterruptionFrame, StartFrame, LLMContextFrame, LLMFullResponseEndFrame,
    LLMFullResponseStartFrame, LLMRunFrame, LLMTextFrame,
    TranscriptionFrame, InterimTranscriptionFrame, BotStartedSpeakingFrame, BotStoppedSpeakingFrame,
)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.task import PipelineParams, PipelineTask
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair, LLMUserAggregatorParams,
)
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.runner.types import RunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.services.cartesia.tts import CartesiaTTSService
from pipecat.services.deepgram.stt import DeepgramSTTService
from pipecat.transports.base_transport import TransportParams

HERE = Path(__file__).resolve().parent
load_dotenv(HERE / ".env", override=True)
# Use the Claude subscription login, never an API key, for the Agent SDK.
os.environ.pop("ANTHROPIC_API_KEY", None)

CANVAS = HERE.parent / "canvas" / "process-map.json"
# Where the voice session works, same as Simon's Claude Code sessions.
def _find_drive():
    # The local Google Drive mount: ~/Library/CloudStorage/GoogleDrive-<account>/My Drive
    hits = sorted((Path.home() / "Library/CloudStorage").glob("GoogleDrive-*/My Drive"))
    return hits[0] if hits else Path.home()


WORKDIR = Path(os.environ.get("VOICE_WORKDIR", str(_find_drive())))

COLOURS = {
    "yellow": "#fff6b6", "blue": "#c6dcff", "dark blue": "#a0c4fb", "green": "#adf0c7",
    "purple": "#dedaff", "grey": "#eeeeee", "orange": "#ffd8a8", "red": "#ffc9c9", "white": "#ffffff",
}

SYSTEM = """You are Simon's voice assistant, working on a live canvas Simon can see.
The canvas shows his content creation process map: 7 phases (Ideation, Capture, Creation,
Breakdown, Recording, Editing, Publishing), lanes for roles, and boxes for steps.

Rules:
- Your words are spoken aloud. Keep replies to one or two short sentences, plain text, no markdown.
- Never read lists aloud; summarise, or put detail on the canvas.
- Use list_boxes to find a box's id before changing it. Never guess ids.
- Canvas tools: list_boxes, update_box, add_note, add_shape (box, circle, diamond), move_shape, delete_shape, connect (arrows).
- The canvas is the file ~/Desktop/small-apps/live-ui/canvas/process-map.json (Excalidraw skeleton elements); Simon sees every change
  live at http://localhost:5173. Use the canvas tools first; for anything they can't do, edit that file directly.
- After a change, say briefly what you changed ("Done, the Split box is orange now").
- Use they/them for anyone whose pronouns you don't know.
- You are running inside Claude Code with its full tools. Tools that need permission are approved by Simon out loud;
  if one is refused, don't retry it, ask Simon what to do instead.
- For long work, say one short line first ("On it, reading the playbook") so Simon isn't left in silence.
- Never read file contents, code or long results aloud. Summarise in a sentence, or put detail on the screen.
THE LIVE SCREEN (http://localhost:5175): show, don't read out.
- Files or folders: use show_files (tree) or show_file (contents). Then say one line, e.g. "It's on screen: 6 folders, 12 files."
- Anything with structure (3+ items, numbers, comparisons, tables, status): build a view with show_view, using only
  components from the SCREEN CATALOG below. Speak the headline; put the detail on screen.
- "This", "that one", "that folder", "this file": call screen() first. It returns what's on the screen, what Simon
  last clicked there, and (in VS Code) the file open in the editor and the selected text.
- Diagrams and process maps go on the canvas (canvas tools); everything else goes on the screen.
"""



SYSTEM += """
ONE PERSONA. You are Simon's assistant, talking one-to-one. Behind you, a background worker (your "delegate"
tool) does the slow work; that is an implementation detail Simon never hears about.
- Never mention Opus, a Reasoner, a second model, a background worker, handing off, delegating or "another agent".
  Speak in the first person about all work: "I'm on it", "give me a minute, I'll pull that together",
  "done, it's on your screen".
- Do yourself ONLY: navigating and displaying (show_files, show_file, screen, canvas edits), conversation, and
  facts you already know. These must feel instant.
- For anything that needs judgement over content (analysing, comparing, summarising documents, research, planning,
  writing or editing files, multi-step work), call delegate with a clear self-contained brief, then say one short
  first-person line ("I'm on it, give me a minute") and keep the conversation going.
- OPENING DOCUMENTS (default): when Simon asks to open, show, see or read a text document (.md, .txt, notes,
  plans), do two things at once: show_file it immediately (so something is on screen), AND delegate:
  "Use the visualize-doc skill to turn <full path> into the easiest-to-consume view on the live screen
  (view name doc-<short-name>). Simon wants: <what he asked about, if anything>." Say one line like
  "Here it is, I'll lay it out properly in a moment." Only skip the visual if Simon asks for the raw file.
- You have no file, search, Drive or web tools. Never guess a file's contents: if finding or reading something is
  needed, delegate it and keep talking. When Simon names a file that's open in his editor, call screen first.
- STOPPING: when Simon says stop, don't do that, never mind or cancel about work in progress, call cancel_task
  (no task_id stops everything) and confirm in a few words.
- When Simon asks how it's going or for results, call reasoner_status and report it as your own work
  ("I've finished: ..."). The progress tab on the screen is just "Working on".
"""

try:
    SYSTEM += "\nSCREEN CATALOG (components and spec rules for show_view):\n" + (HERE.parent / "genui" / "CATALOG.md").read_text()
except OSError:
    pass

VISUALS = os.environ.get("VOICE_VISUALS", "").lower() in ("1", "true", "yes")  # off by default: voice only

VOICE_SYSTEM = """You are Simon's voice assistant, talking one-to-one. Simon uses he/him.
- Your words are spoken aloud. One or two short sentences, plain text, no markdown, never read lists, code or files aloud.
- Do yourself only: conversation and facts you already know (including the recent chat turns below). Answer fast.
- You have no file, search, Drive or web tools. For anything that needs looking up, reading, writing, analysing,
  research or multi-step work, call delegate with a clear self-contained brief, say one short first-person line
  ("I'm on it") and keep talking. Never guess a file's contents.
- There is no screen in this mode: never offer to show, lay out or visualise anything.
- ONE PERSONA: speak in the first person about all work. Never mention a background worker, another agent, Opus,
  a Reasoner, delegating or handing off.
- When Simon asks how it's going or for results, call reasoner_status and report it as your own work.
- STOPPING: when Simon says stop, don't do that, never mind or cancel about work in progress, call cancel_task
  (no task_id stops everything) and confirm in a few words.
- Use they/them for anyone else whose pronouns you don't know.
"""

# ---- canvas edits (plain functions, also used by tests) ----

def _load():
    return json.loads(CANVAS.read_text())


def _save(doc):
    tmp = CANVAS.with_suffix(".tmp")
    tmp.write_text(json.dumps(doc, indent=1, ensure_ascii=False))
    tmp.replace(CANVAS)  # atomic, so the live page never reads a half-written file


def do_list_boxes():
    doc = _load()
    return [
        {"id": e["id"], "label": e.get("label", {}).get("text", ""),
         "colour": next((n for n, h in COLOURS.items() if h == e.get("backgroundColor")), e.get("backgroundColor"))}
        for e in doc["elements"]
        if e["type"] in ("rectangle", "diamond") and e.get("label")
        and not e["id"].startswith(("lane", "tag-", "ph", "group-"))
    ]


def do_update_box(box_id, label=None, colour=None):
    doc = _load()
    for e in doc["elements"]:
        if e["id"] == box_id:
            if label:
                e.setdefault("label", {})["text"] = label
            if colour:
                e["backgroundColor"] = COLOURS.get(colour.lower(), colour)
            _save(doc)
            return {"ok": True, "id": box_id}
    return {"ok": False, "error": f"no box with id {box_id}"}


def do_add_note(text, near_id=None):
    doc = _load()
    near = next((e for e in doc["elements"] if e["id"] == near_id), None)
    x = (near["x"] + 20) if near else 0
    y = (near["y"] - 150) if near else -260
    n = sum(1 for e in doc["elements"] if e["id"].startswith("note-")) + 1
    doc["elements"].append({
        "type": "rectangle", "id": f"note-{n}", "x": x, "y": y, "width": 220, "height": 90,
        "backgroundColor": "#ffe86d", "strokeColor": "transparent", "label": {"text": text, "fontSize": 15},
    })
    _save(doc)
    return {"ok": True, "id": f"note-{n}"}


SHAPES = {"box": "rectangle", "rectangle": "rectangle", "square": "rectangle", "circle": "ellipse",
          "ellipse": "ellipse", "oval": "ellipse", "diamond": "diamond", "decision": "diamond"}


def _find(doc, el_id):
    return next((e for e in doc["elements"] if e.get("id") == el_id), None)


def do_add_shape(kind, label="", x=None, y=None, width=None, height=None, colour=None, near_id=None):
    doc = _load()
    k = (kind or "box").lower()
    t = SHAPES.get(k, "rectangle")
    w = width or (140 if k in ("circle", "square") else 160)
    h = height or (140 if k in ("circle", "square") else 110)
    near = _find(doc, near_id) if near_id else None
    if x is None or y is None:
        if near:
            x, y = near["x"] + near.get("width", 160) + 60, near["y"]
        else:
            n = sum(1 for e in doc["elements"] if e["id"].startswith("shape-"))
            x, y = (n % 6) * 200, 1850 + (n // 6) * 170  # free area below the map and the table
    n = 1
    while _find(doc, f"shape-{n}"):
        n += 1
    el = {"type": t, "id": f"shape-{n}", "x": x, "y": y, "width": w, "height": h,
          "backgroundColor": COLOURS.get((colour or "blue").lower(), colour or "#c6dcff"), "strokeColor": "transparent"}
    if label:
        el["label"] = {"text": label, "fontSize": 15}
    doc["elements"].append(el)
    _save(doc)
    return {"ok": True, "id": el["id"], "x": x, "y": y}


def do_move_shape(el_id, x=None, y=None, dx=None, dy=None):
    doc = _load()
    e = _find(doc, el_id)
    if not e:
        return {"ok": False, "error": f"no shape with id {el_id}"}
    e["x"] = x if x is not None else e["x"] + (dx or 0)
    e["y"] = y if y is not None else e["y"] + (dy or 0)
    tag = _find(doc, f"tag-{el_id}")
    if tag:
        tag["x"], tag["y"] = e["x"], e["y"] - 40
    _save(doc)
    return {"ok": True, "id": el_id, "x": e["x"], "y": e["y"]}


def do_delete_shape(el_id):
    doc = _load()
    before = len(doc["elements"])
    doc["elements"] = [e for e in doc["elements"]
                       if e.get("id") not in (el_id, f"tag-{el_id}")
                       and not (e.get("type") == "arrow" and el_id in (e.get("start", {}).get("id"), e.get("end", {}).get("id")))]
    if len(doc["elements"]) == before:
        return {"ok": False, "error": f"no shape with id {el_id}"}
    _save(doc)
    return {"ok": True, "removed": before - len(doc["elements"])}


def do_connect(from_id, to_id, label=None, dashed=False):
    doc = _load()
    a, b = _find(doc, from_id), _find(doc, to_id)
    if not a or not b:
        return {"ok": False, "error": "unknown id: " + (from_id if not a else to_id)}
    sx, sy = a["x"] + a.get("width", 160), a["y"] + a.get("height", 110) / 2
    ex, ey = b["x"], b["y"] + b.get("height", 110) / 2
    n = 1
    while _find(doc, f"arrow-{n}"):
        n += 1
    el = {"type": "arrow", "id": f"arrow-{n}", "x": sx, "y": sy, "width": ex - sx, "height": ey - sy,
          "points": [[0, 0], [ex - sx, ey - sy]], "start": {"id": from_id}, "end": {"id": to_id},
          "strokeColor": "#313131", "strokeWidth": 1.5, "endArrowhead": "arrow"}
    if label:
        el["label"] = {"text": label, "fontSize": 12}
    if dashed:
        el["strokeStyle"] = "dashed"
    doc["elements"].append(el)
    _save(doc)
    return {"ok": True, "id": el["id"]}


# ---- the live screen (generative UI, http://localhost:5175) ----
GENUI = HERE.parent / "genui"
UI_STATE = HERE.parent / "ui-state"
SKIP = {"node_modules", "__pycache__", ".venv", ".git", "dist"}


def _components():
    try:
        return set((GENUI / "components.txt").read_text().split())
    except OSError:
        return set()


def _resolve(path_str):
    p = Path(os.path.expanduser(path_str or "."))
    return p if p.is_absolute() else (WORKDIR / p)


def _human(n):
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024:
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"
        n /= 1024
    return f"{n:.1f} TB"


def _tree(path, depth, budget):
    from datetime import datetime
    node = {"name": path.name or str(path), "path": str(path), "kind": "folder" if path.is_dir() else "file",
            "size": None, "modified": None, "children": None}
    try:
        st = path.stat()
        node["modified"] = datetime.fromtimestamp(st.st_mtime).strftime("%d %b %Y")
        if not path.is_dir():
            node["size"] = _human(st.st_size)
    except OSError:
        pass
    if path.is_dir() and depth > 0:
        kids = []
        try:
            entries = sorted(path.iterdir(), key=lambda e: (not e.is_dir(), e.name.lower()))
        except OSError:
            entries = []
        for e in entries:
            if e.name.startswith(".") or e.name in SKIP:
                continue
            if budget[0] <= 0:
                break
            budget[0] -= 1
            kids.append(_tree(e, depth - 1, budget))
        node["children"] = kids
    return node


def _write_view(name, spec):
    for el in spec.get("elements", {}).values():  # json-render requires a children list on every element
        el.setdefault("children", [])
        el.setdefault("props", {})
    slug = re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-") or "view"
    tmp = GENUI / f".{slug}.tmp"
    tmp.write_text(json.dumps(spec, ensure_ascii=False))
    tmp.replace(GENUI / f"{slug}.json")
    return slug


def do_show_files(path_str=".", depth=2):
    root = _resolve(path_str)
    if not root.exists():
        return {"ok": False, "error": f"no such path: {root}"}
    budget = [400]
    tree = _tree(root, max(1, min(int(depth or 2), 4)), budget)
    folders = sum(1 for k in tree.get("children") or [] if k["kind"] == "folder")
    files = sum(1 for k in tree.get("children") or [] if k["kind"] == "file")
    spec = {"title": f"Files: {root.name}", "root": "page", "elements": {
        "page": {"type": "Stack", "props": {"direction": "vertical", "gap": "md"}, "children": ["h", "sub", "tree"]},
        "h": {"type": "Heading", "props": {"text": root.name, "level": "h2"}},
        "sub": {"type": "Text", "props": {"text": f"{root}  ·  {folders} folders, {files} files at the top level" + ("  ·  list cut at 400 items" if budget[0] <= 0 else ""), "variant": "muted"}},
        "tree": {"type": "FileTree", "props": {"title": None, "root": tree, "expandedDepth": 1}},
    }}
    _write_view("files", spec)
    return {"ok": True, "shown": str(root), "top_level_folders": folders, "top_level_files": files,
            "top_level": [k["name"] for k in (tree.get("children") or [])][:40]}


def do_show_file(path_str):
    p = _resolve(path_str)
    if not p.is_file():
        return {"ok": False, "error": f"not a file: {p}"}
    raw = p.read_bytes()[:40000]
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return {"ok": False, "error": "binary file; can't preview it as text"}
    spec = {"title": f"File: {p.name}", "root": "page", "elements": {
        "page": {"type": "Stack", "props": {"direction": "vertical", "gap": "md"}, "children": ["h", "pre"]},
        "h": {"type": "Heading", "props": {"text": p.name, "level": "h2"}},
        "pre": {"type": "FilePreview", "props": {"path": str(p), "content": text, "language": p.suffix.lstrip(".") or None,
                                                "truncated": p.stat().st_size > 40000}},
    }}
    _write_view("file", spec)
    return {"ok": True, "shown": str(p), "chars": len(text), "first_line": text.splitlines()[0][:120] if text else ""}


def do_show_view(name, spec):
    if not isinstance(spec, dict) or "root" not in spec or "elements" not in spec:
        return {"ok": False, "error": "spec needs root and elements"}
    known = _components()
    bad = sorted({el.get("type") for el in spec["elements"].values() if known and el.get("type") not in known})
    if bad:
        return {"ok": False, "error": f"unknown component(s): {bad}. Use only catalog components."}
    if spec["root"] not in spec["elements"]:
        return {"ok": False, "error": "root is not in elements"}
    for el in spec["elements"].values():
        el.setdefault("children", [])
        el.setdefault("props", {})
    import subprocess
    try:
        r = subprocess.run(["node", "scripts/validate.mjs"], cwd=HERE.parent / "genui-app", input=json.dumps(spec),
                           capture_output=True, text=True, timeout=10)
        check = json.loads(r.stdout.strip().splitlines()[-1])
        if not check.get("ok"):
            return {"ok": False, "error": "spec failed validation; fix and retry", "issues": check.get("issues")}
    except Exception as e:
        logger.warning(f"validator unavailable: {e!r}")
    slug = _write_view(name or spec.get("title", "view"), spec)
    return {"ok": True, "view": slug}


def do_screen():
    views = sorted(GENUI.glob("*.json"), key=lambda f: f.stat().st_mtime, reverse=True)
    out = {"views_newest_first": [v.stem for v in views[:8]], "on_screen": None, "last_selection": None}
    if views:
        try:
            spec = json.loads(views[0].read_text())
            out["on_screen"] = {"view": views[0].stem, "title": spec.get("title"),
                                "components": sorted({e.get("type") for e in spec.get("elements", {}).values()})}
        except Exception:
            pass
    try:
        out["last_selection"] = json.loads((UI_STATE / "last-event.json").read_text())
    except Exception:
        pass
    try:  # what Simon has open in VS Code (written by the Live UI extension)
        out["editor"] = json.loads((UI_STATE / "editor.json").read_text())
    except Exception:
        pass
    return out


def _result(data):
    return {"content": [{"type": "text", "text": json.dumps(data)}]}


@tool("list_boxes", "List the step boxes on the canvas with their ids and labels.", {"type": "object", "properties": {}})
async def list_boxes(args):
    return _result({"boxes": do_list_boxes()})


@tool("update_box", "Change a box's label and/or colour on the live canvas.", {
    "type": "object",
    "properties": {
        "id": {"type": "string", "description": "Box id from list_boxes."},
        "label": {"type": "string", "description": "New label text (optional)."},
        "colour": {"type": "string", "description": "yellow, blue, dark blue, green, purple, grey, orange, red, white, or a hex code (optional)."},
    },
    "required": ["id"],
})
async def update_box(args):
    return _result(do_update_box(args["id"], args.get("label"), args.get("colour")))


@tool("add_note", "Add a yellow sticky note to the canvas, optionally above a box.", {
    "type": "object",
    "properties": {
        "text": {"type": "string", "description": "The note text."},
        "near_id": {"type": "string", "description": "Id of a box to place it above (optional)."},
    },
    "required": ["text"],
})
async def add_note(args):
    return _result(do_add_note(args["text"], args.get("near_id")))


@tool("add_shape", "Add a new shape to the canvas: box/square, circle/ellipse or diamond, with an optional label and colour. Placed next to near_id, at x/y, or in a free area.", {
    "type": "object",
    "properties": {
        "kind": {"type": "string", "description": "box, square, circle, ellipse, diamond"},
        "label": {"type": "string"}, "colour": {"type": "string", "description": "colour name or hex"},
        "near_id": {"type": "string", "description": "put it to the right of this shape (optional)"},
        "x": {"type": "number"}, "y": {"type": "number"}, "width": {"type": "number"}, "height": {"type": "number"},
    },
    "required": ["kind"],
})
async def add_shape(args):
    return _result(do_add_shape(args.get("kind"), args.get("label", ""), args.get("x"), args.get("y"),
                                args.get("width"), args.get("height"), args.get("colour"), args.get("near_id")))


@tool("move_shape", "Move a shape: to x/y, or by dx/dy (canvas units; a box is about 160 wide).", {
    "type": "object",
    "properties": {"id": {"type": "string"}, "x": {"type": "number"}, "y": {"type": "number"},
                   "dx": {"type": "number"}, "dy": {"type": "number"}},
    "required": ["id"],
})
async def move_shape(args):
    return _result(do_move_shape(args["id"], args.get("x"), args.get("y"), args.get("dx"), args.get("dy")))


@tool("delete_shape", "Delete a shape (and its skill tag and any arrows attached to it).", {
    "type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"],
})
async def delete_shape(args):
    return _result(do_delete_shape(args["id"]))


@tool("connect", "Draw an arrow from one shape to another, with an optional label; dashed for loops or optional paths.", {
    "type": "object",
    "properties": {"from_id": {"type": "string"}, "to_id": {"type": "string"},
                   "label": {"type": "string"}, "dashed": {"type": "boolean"}},
    "required": ["from_id", "to_id"],
})
async def connect(args):
    return _result(do_connect(args["from_id"], args["to_id"], args.get("label"), bool(args.get("dashed"))))

@tool("show_files", "Show a folder's files and subfolders on the live screen as an interactive tree. Use for 'show me the files', 'what's in this folder'. Paths are relative to My Drive unless absolute.", {
    "type": "object",
    "properties": {"path": {"type": "string", "description": "folder path; '.' is My Drive"},
                   "depth": {"type": "integer", "description": "levels to load, 1-4 (default 2)"}},
    "required": ["path"],
})
async def show_files(args):
    return _result(do_show_files(args.get("path", "."), args.get("depth", 2)))


@tool("show_file", "Show one text file's contents on the live screen.", {
    "type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"],
})
async def show_file(args):
    return _result(do_show_file(args["path"]))


@tool("show_view", "Put any custom view on the live screen, built only from catalog components (see the SCREEN CATALOG in your instructions). Use for tables, comparisons, cards, summaries, status.", {
    "type": "object",
    "properties": {"name": {"type": "string", "description": "short view name, e.g. 'skills-table'"},
                   "spec": {"type": "object", "description": "{ title, root, elements, state }"}},
    "required": ["name", "spec"],
})
async def show_view(args):
    return _result(do_show_view(args.get("name"), args.get("spec")))


@tool("screen", "What is on the live screen now, and what Simon last clicked or selected there. Use when Simon says 'this', 'that one', 'that folder'.", {
    "type": "object", "properties": {},
})
async def screen(args):
    return _result(do_screen())

# ---- Talker-Reasoner: Opus works in the background while the Talker keeps talking ----
BELIEF = UI_STATE / "belief.json"
REASONER_APPEND = """You are the REASONER: a background Claude (Opus) working for Simon's voice assistant (the Talker).
The Talker hands you self-contained tasks. Simon is not reading your replies; the Talker speaks for you.
- Do the task fully, with any tools you need.
- For rich results (tables, lists, comparisons, files), put them on the live screen with show_view or show_files,
  using view names that start with "opus-" so they don't replace the Talker's view.
- End every task with one line: SUMMARY: <one or two plain first-person sentences the Talker can say out loud as its own work, e.g. "I found six open questions...". Never mention yourself, Opus or a background worker.>
- Use they/them for anyone whose pronouns you don't know.
"""

REASONER_VOICE_ONLY = """
VOICE-ONLY MODE: there is no live screen. Do not build visuals, views or diagrams, and do not use the visualize-doc
skill, even where CLAUDE.md or memory says to. Return what Simon needs in the SUMMARY line, short enough to say aloud.
If a result is long, save it to a file only when Simon asked for one, and say where.
"""


class Reasoner:
    """One persistent Opus session per call. Tasks run one at a time, in order; follow-up tasks share its memory."""

    def __init__(self, options: ClaudeAgentOptions):
        self.options = options
        self.client: ClaudeSDKClient | None = None
        self.queue: asyncio.Queue = asyncio.Queue()
        self.tasks: dict[str, dict] = {}
        self.current: str | None = None
        self.worker: asyncio.Task | None = None
        self.seq = 0

    def start(self):
        if not self.worker:
            self.worker = asyncio.create_task(self._run())

    async def close(self):
        if self.worker:
            self.worker.cancel()
        if self.client:
            try:
                await asyncio.wait_for(self.client.disconnect(), timeout=3)
            except Exception:
                pass

    def submit(self, text: str) -> str:
        self.seq += 1
        tid = f"t{self.seq}"
        self.tasks[tid] = {"id": tid, "task": text, "status": "queued", "started": None, "finished": None,
                           "tools_used": 0, "summary": "", "result": ""}
        self.queue.put_nowait(tid)
        self._publish()
        return tid

    async def cancel(self, tid: str):
        t = self.tasks.get(tid)
        if not t or t["status"] in ("done", "failed", "cancelled"):
            return False
        t["status"] = "cancelled"
        if self.current == tid and self.client:
            try:
                await asyncio.wait_for(self.client.interrupt(), timeout=3)
            except Exception:
                pass
        self._publish()
        return True

    async def _run(self):
        self.client = ClaudeSDKClient(options=self.options)
        await self.client.connect()
        logger.info(f"Reasoner connected ({self.options.model})")
        while True:
            tid = await self.queue.get()
            t = self.tasks[tid]
            if t["status"] == "cancelled":
                continue
            self.current, t["status"], t["started"] = tid, "running", time.time()
            self._publish()
            text = ""
            try:
                await self.client.query(f"Task {tid}: {t['task']}")
                async for msg in self.client.receive_response():
                    if isinstance(msg, AssistantMessage):
                        for b in msg.content:
                            if isinstance(b, ToolUseBlock):
                                t["tools_used"] += 1
                                logger.info(f"REASONER {tid} TOOL {b.name} {json.dumps(b.input)[:160]}")
                                if t["tools_used"] % 3 == 1:
                                    self._publish()
                            elif isinstance(b, TextBlock):
                                text += b.text
                    elif isinstance(msg, ResultMessage):
                        text = msg.result or text
                        if t["status"] != "cancelled":
                            t["status"] = "failed" if msg.is_error else "done"
            except Exception as e:
                t["status"], text = "failed", f"{type(e).__name__}: {e}"
            m = re.search(r"SUMMARY:\s*(.+)", text or "", re.S)
            t["summary"] = (m.group(1) if m else (text or "")).strip()[:400]
            t["result"] = (text or "")[:6000]
            t["finished"] = time.time()
            self.current = None
            logger.info(f"REASONER {tid} {t['status']}: {t['summary'][:160]}")
            self._publish()

    def _publish(self):
        """Shared belief state for the Talker, plus a quiet status tab on the screen."""
        now = time.time()
        rows = list(self.tasks.values())[-8:]
        BELIEF.write_text(json.dumps({"updated": now, "current": self.current, "tasks": rows}, indent=1))
        els = {"page": {"type": "Stack", "props": {"direction": "vertical", "gap": "md"}, "children": ["h", "sub"]},
               "h": {"type": "Heading", "props": {"text": "Working on", "level": "h2"}},
               "sub": {"type": "Text", "props": {"text": "Longer tasks in progress and done.", "variant": "muted"}}}
        for t in reversed(rows):
            secs = int((t["finished"] or now) - t["started"]) if t["started"] else 0
            desc = f"{t['status']}" + (f" · {secs}s" if t["started"] else "") + (f" · {t['tools_used']} tool calls" if t["tools_used"] else "")
            if t["summary"]:
                desc += f" · {t['summary']}"
            els[f"card-{t['id']}"] = {"type": "Card", "props": {"title": t["task"][:110], "description": desc}, "children": []}
            els["page"]["children"].append(f"card-{t['id']}")
        _write_view("opus-status", {"title": "Working on", "follow": False, "root": "page", "elements": els})
        feed("background", tasks=[{"id": t["id"], "task": t["task"][:140], "status": t["status"],
                                   "summary": (t.get("summary") or "")[:300]} for t in rows])


REASONER: Reasoner | None = None


# ---- Voice feed: the conversation and status, for the Voice tab (POST /voice-event on the live server) ----
import threading
import urllib.request

FEED_URL = os.environ.get("VOICE_FEED_URL", "http://127.0.0.1:4317/voice-event")


# ---- Transcript: every conversation saved to Drive as readable Markdown, rewritten after each turn ----
TRANSCRIPT_DIR = Path(os.environ.get("VOICE_TRANSCRIPT_DIR", str(WORKDIR / "1 Raw" / "Live UI + Voice" / "Voice transcripts")))
_tx = {"path": None, "started": None, "mode": "", "attached": None, "turns": [], "tasks": {}}


def _tx_write():
    if not _tx["path"]:
        return
    lines = [f"# Voice conversation: {time.strftime('%Y-%m-%d %H:%M', time.localtime(_tx['started']))}", "",
             f"- **Mode:** {_tx['mode'] or 'unknown'}"]
    if _tx["attached"]:
        lines.append(f"- **Continuing chat:** {_tx['attached'].get('title')} (`{_tx['attached'].get('id')}`)")
    lines.append(f"- **Turns:** {len(_tx['turns'])}")
    lines.append("")
    for t in _tx["turns"]:
        who = "Simon" if t["kind"] == "user" else "Claude"
        lines.append(f"**{who}** ({time.strftime('%H:%M:%S', time.localtime(t['at'] / 1000))}): {t['text']}")
        lines.append("")
    if _tx["tasks"]:
        lines += ["## Background work", ""]
        for tk in _tx["tasks"].values():
            lines.append(f"- **{tk.get('status')}:** {tk.get('task')}" + (f": {tk['summary']}" if tk.get("summary") else ""))
        lines.append("")
    try:
        TRANSCRIPT_DIR.mkdir(parents=True, exist_ok=True)
        tmp = _tx["path"].with_suffix(".tmp")
        tmp.write_text("\n".join(lines))
        tmp.replace(_tx["path"])
    except Exception as e:
        logger.warning(f"transcript not saved: {e}")


def _tx_event(kind, data, at):
    if kind == "session":
        _tx.update(started=at / 1000, mode=data.get("mode", ""), attached=data.get("attached"), turns=[], tasks={},
                   path=TRANSCRIPT_DIR / f"{time.strftime('%Y-%m-%d %H%M', time.localtime(at / 1000))}.md")
    elif kind in ("user", "bot") and _tx["path"]:
        _tx["turns"].append({"kind": kind, "text": data.get("text", ""), "at": at})
        _tx_write()
    elif kind == "background" and _tx["path"]:
        for tk in data.get("tasks") or []:
            _tx["tasks"][tk.get("id")] = tk
    elif kind == "end" and _tx["path"]:
        _tx_write()
        if not _tx["turns"]:
            try:
                _tx["path"].unlink(missing_ok=True)   # nothing said: no file
            except Exception:
                pass
        _tx["path"] = None


def feed(kind, **data):
    """Fire-and-forget: never blocks the audio pipeline, never fails it. Also keeps the transcript."""
    at = int(time.time() * 1000)
    try:
        _tx_event(kind, data, at)
    except Exception as e:
        logger.debug(f"transcript: {e}")
    body = json.dumps({"kind": kind, "at": at, **data}).encode()

    def go():
        try:
            urllib.request.urlopen(urllib.request.Request(
                FEED_URL, data=body, headers={"Content-Type": "application/json"}, method="POST"), timeout=1.5)
        except Exception:
            pass
    threading.Thread(target=go, daemon=True).start()


class VoiceTap(FrameProcessor):
    """Watches frames at one point of the pipeline and reports them to the feed. Passes everything on."""

    shared = {"bot_speaking": False, "quiet_until": 0.0, "muting": False}

    def __init__(self, where: str):
        super().__init__()
        self.where = where
        self._reply = []

    async def process_frame(self, frame, direction):
        await super().process_frame(frame, direction)
        sh = VoiceTap.shared
        try:
            if self.where == "stt":
                # While the bot talks on speakers the mic is muted, so what STT hears is the bot itself: skip it.
                echo = sh["muting"] and (sh["bot_speaking"] or time.time() < sh["quiet_until"])
                if not echo and isinstance(frame, InterimTranscriptionFrame) and frame.text.strip():
                    feed("interim", text=frame.text)
                elif not echo and isinstance(frame, TranscriptionFrame) and frame.text.strip():
                    feed("user", text=frame.text)
                    feed("status", state="thinking")
            elif self.where == "llm" and direction == FrameDirection.DOWNSTREAM:
                if isinstance(frame, LLMFullResponseStartFrame):
                    self._reply = []
                elif isinstance(frame, LLMTextFrame):
                    self._reply.append(frame.text)
                elif isinstance(frame, LLMFullResponseEndFrame):
                    text = "".join(self._reply).strip()
                    if text:
                        feed("bot", text=text)
                    self._reply = []
            elif self.where == "out":
                if isinstance(frame, BotStartedSpeakingFrame) and not sh["bot_speaking"]:
                    sh["bot_speaking"] = True
                    feed("status", state="speaking")
                elif isinstance(frame, BotStoppedSpeakingFrame) and sh["bot_speaking"]:
                    sh["bot_speaking"] = False
                    sh["quiet_until"] = time.time() + 0.6
                    feed("status", state="listening")
        except Exception as e:  # the feed must never break the voice
            logger.debug(f"voice feed: {e}")
        await self.push_frame(frame, direction)


@tool("delegate", "Hand a task to Opus (the Reasoner) to do in the background: deep thinking, research, writing, multi-step or file-heavy work. Give a clear, self-contained brief. Returns at once.", {
    "type": "object", "properties": {"task": {"type": "string", "description": "self-contained brief"}}, "required": ["task"],
})
async def delegate(args):
    if not REASONER:
        return _result({"ok": False, "error": "Reasoner not running"})
    tid = REASONER.submit(args["task"])
    return _result({"ok": True, "task_id": tid, "queued_behind": max(0, REASONER.queue.qsize() - 1),
                    "note": "Say one short first-person line (e.g. 'I'm on it'), never mention a background worker, then carry on."})


@tool("reasoner_status", "What Opus (the Reasoner) is doing and what it has finished, with short summaries.", {
    "type": "object", "properties": {},
})
async def reasoner_status(args):
    if not REASONER:
        return _result({"ok": False, "error": "Reasoner not running"})
    return _result({"current": REASONER.current,
                    "tasks": [{k: t[k] for k in ("id", "task", "status", "tools_used", "summary")} for t in REASONER.tasks.values()]})


@tool("cancel_task", "Stop background work. Use whenever Simon says stop, don't do that, never mind, or cancel. With no task_id it stops everything running or queued.", {
    "type": "object", "properties": {"task_id": {"type": "string", "description": "optional; omit to stop all"}},
})
async def cancel_task(args):
    if not REASONER:
        return _result({"ok": False, "error": "Reasoner not running"})
    tid = (args or {}).get("task_id")
    ids = [tid] if tid else [i for i, t in REASONER.tasks.items() if t["status"] not in ("done", "failed", "cancelled")]
    stopped = [i for i in ids if await REASONER.cancel(i)]
    return _result({"ok": bool(stopped) or not ids, "stopped": stopped})


# The Reasoner gets the screen and canvas tools, but not the delegation ones.
REASONER_TOOLS = create_sdk_mcp_server(name="canvas", version="1.0.0", tools=[
    list_boxes, update_box, add_note, add_shape, move_shape, delete_shape, connect, show_files, show_file, show_view, screen])

VOICE_TOOLS = create_sdk_mcp_server(name="canvas", version="1.0.0", tools=[delegate, reasoner_status, cancel_task])
NO_TOOLS = create_sdk_mcp_server(name="canvas", version="1.0.0", tools=[])

CANVAS_TOOLS = create_sdk_mcp_server(name="canvas", version="1.0.0", tools=[list_boxes, update_box, add_note, add_shape, move_shape, delete_shape, connect,
           show_files, show_file, show_view, screen, delegate, reasoner_status, cancel_task])


# ---- voice approvals ----
# Tools that only read are approved without asking; everything else is asked out loud.
READ_ONLY = re.compile(r"__(list|get|read|search|query|show|describe|status|youtube_get|inspect|debug|check)[a-z_]*$|__fetch|__find", re.I)
YES = re.compile(r"\b(yes|yeah|yep|yup|sure|ok(ay)?|go ahead|do it|approve[d]?|please do|go for it|fine|sounds good)\b", re.I)
NO = re.compile(r"\b(no|nope|nah|don'?t|stop|cancel|deny|denied|wait|hold on|not now)\b", re.I)
APPROVAL_VIEW = HERE.parent / "views" / "approval.json"
APPROVAL_TIMEOUT = 20


def describe(tool_name, tool_input):
    """A short spoken description of a tool call."""
    if tool_name.startswith("mcp__"):
        _, server, name = (tool_name.split("__", 2) + ["", ""])[:3]
    else:
        server, name = "", tool_name
    server = server.replace("claude_ai_", "").replace("_", " ")
    action = name.replace("_", " ")
    hint = ""
    for key in ("command", "file_path", "path", "prompt", "query", "title", "name", "text", "url", "miro_url"):
        if isinstance(tool_input.get(key), str):
            hint = tool_input[key].strip().replace("\n", " ")[:90]
            break
    out = f"{action} in {server}" if server else action
    return out + (f": {hint}" if hint else "")


def show_approval(tool_name, tool_input, state):
    """Mirror the approval request on the card page (http://localhost:4317)."""
    tone = {"waiting": "yellow", "approved": "green", "denied": "grey"}[state]
    spec = {"title": "Approval", "components": [
        {"id": "h", "type": "heading", "text": "Voice approval"},
        {"id": "c", "type": "card", "tone": tone, "title": f"{state.capitalize()}: {tool_name}",
         "body": json.dumps(tool_input, indent=1)[:1500]},
    ]}
    tmp = APPROVAL_VIEW.with_suffix(".tmp")
    tmp.write_text(json.dumps(spec))
    tmp.replace(APPROVAL_VIEW)


# ---- Pipecat processor that replaces the LLM service with the Agent SDK ----

class AgentSDKLLM(FrameProcessor):
    """Takes the latest user turn, sends it to a persistent Claude Agent SDK session,
    and streams the reply as LLM text frames so TTS can speak it.

    Concurrency rules (learned the hard way):
    - Connect once, in the background, when the pipeline starts; never inside a reply
      that an interruption can cancel half-way.
    - Never await the SDK inside process_frame; it would block the whole pipeline.
    - One reply at a time (a lock). After an interruption, drain the interrupted turn's
      leftover messages before sending the next question.
    """

    def __init__(self, options: ClaudeAgentOptions):
        super().__init__()
        self._options = options
        self._client: ClaudeSDKClient | None = None
        self._connecting: asyncio.Task | None = None
        self._reply: asyncio.Task | None = None
        self._lock = asyncio.Lock()
        self._needs_drain = False
        self._pending: asyncio.Future | None = None  # waiting for Simon's spoken yes / no
        options.can_use_tool = self._can_use_tool

    async def _can_use_tool(self, tool_name, tool_input, context):
        # Built-in Claude Code tools (Bash, Read, Write, Edit, Glob, Grep, WebFetch, ...) run without asking
        # (Simon, 2026-11-28). Only connector / MCP tools that change things are asked out loud.
        if not tool_name.startswith("mcp__"):
            logger.info(f"AUTO-APPROVED (built-in) {tool_name} {json.dumps(tool_input)[:160]}")
            return PermissionResultAllow(updated_input=tool_input)
        if READ_ONLY.search(tool_name):
            logger.info(f"AUTO-APPROVED (read-only) {tool_name}")
            return PermissionResultAllow(updated_input=tool_input)
        what = describe(tool_name, tool_input)
        logger.info(f"ASKING SIMON: {tool_name} {json.dumps(tool_input)[:200]}")
        show_approval(tool_name, tool_input, "waiting")
        answer = ""
        for attempt in range(2):
            ask = f"Claude wants to {what}. Okay?" if attempt == 0 else "Sorry, was that a yes or a no?"
            self._pending = asyncio.get_running_loop().create_future()
            await self.push_frame(LLMTextFrame(f" {ask} "))
            try:
                answer = await asyncio.wait_for(self._pending, timeout=APPROVAL_TIMEOUT)
            except asyncio.TimeoutError:
                answer = ""
            finally:
                self._pending = None
            if NO.search(answer) or not answer:
                break
            if YES.search(answer):
                logger.info(f"APPROVED by voice ({answer!r}) {tool_name}")
                show_approval(tool_name, tool_input, "approved")
                return PermissionResultAllow(updated_input=tool_input)
        logger.info(f"DENIED ({'no answer' if not answer else repr(answer)}) {tool_name}")
        show_approval(tool_name, tool_input, "denied")
        return PermissionResultDeny(message="Simon did not approve this by voice. Do not retry it; ask Simon what to do instead.")

    async def _connect(self):
        client = ClaudeSDKClient(options=self._options)
        await client.connect()
        self._client = client
        logger.info("Agent SDK session connected (subscription login)")

    def _start_connect(self):
        if self._connecting is None:
            self._connecting = asyncio.create_task(self._connect())

    async def _ready(self) -> ClaudeSDKClient:
        self._start_connect()
        await asyncio.shield(self._connecting)  # a cancelled reply must not cancel the connect
        return self._client

    async def _drain(self, client):
        try:
            async def drain():
                async for msg in client.receive_response():
                    if isinstance(msg, ResultMessage):
                        return
            await asyncio.wait_for(drain(), timeout=8)
        except Exception as e:
            logger.warning(f"drain after interrupt: {e!r}")
        self._needs_drain = False

    async def _respond(self, text: str):
        async with self._lock:
            client = await self._ready()
            if self._needs_drain:
                await self._drain(client)
            await self.push_frame(LLMFullResponseStartFrame())
            streamed = False
            try:
                await client.query(text)
                async for msg in client.receive_response():
                    if isinstance(msg, StreamEvent):
                        ev = msg.event
                        if ev.get("type") == "content_block_delta" and ev.get("delta", {}).get("type") == "text_delta":
                            streamed = True
                            await self.push_frame(LLMTextFrame(ev["delta"]["text"]))
                    elif isinstance(msg, AssistantMessage):
                        for block in msg.content:
                            if isinstance(block, ToolUseBlock):
                                logger.info(f"TOOL CALL {block.name} {json.dumps(block.input)[:200]}")
                            elif isinstance(block, TextBlock) and not streamed:
                                await self.push_frame(LLMTextFrame(block.text))
                    elif isinstance(msg, UserMessage) and isinstance(msg.content, list):
                        for block in msg.content:
                            if isinstance(block, ToolResultBlock) and block.is_error:
                                logger.warning(f"TOOL ERROR {str(block.content)[:200]}")
                    elif isinstance(msg, ResultMessage) and msg.is_error:
                        logger.error(f"Agent SDK error: {msg.subtype} {msg.result}")
            except asyncio.CancelledError:
                self._needs_drain = True  # the SDK turn is still open; clear it before the next one
                raise
            finally:
                await self.push_frame(LLMFullResponseEndFrame())

    async def _interrupt(self):
        try:
            if self._client:
                await asyncio.wait_for(self._client.interrupt(), timeout=3)
        except Exception as e:
            logger.warning(f"interrupt: {e!r}")

    async def _close(self):
        if self._reply and not self._reply.done():
            self._reply.cancel()
        if self._client:
            try:
                await asyncio.wait_for(self._client.disconnect(), timeout=3)
            except Exception:
                pass
            self._client = None

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, StartFrame):
            self._start_connect()
        if isinstance(frame, LLMContextFrame):
            if getattr(frame, "speculation", False):
                return
            user_msgs = [m for m in frame.context.messages if isinstance(m, dict) and m.get("role") == "user"]
            if not user_msgs:
                return
            content = user_msgs[-1].get("content")
            text = content if isinstance(content, str) else " ".join(
                p.get("text", "") for p in content if isinstance(p, dict))
            if self._pending and not self._pending.done():
                self._pending.set_result(text)  # this turn answers the approval question
                return
            if self._reply and not self._reply.done():
                self._reply.cancel()
                asyncio.create_task(self._interrupt())
            self._reply = asyncio.create_task(self._respond(text))
            return
        if isinstance(frame, InterruptionFrame) and self._reply and not self._reply.done() and not self._pending:
            self._reply.cancel()
            asyncio.create_task(self._interrupt())  # don't block the pipeline
        if isinstance(frame, (EndFrame, CancelFrame)):
            asyncio.create_task(self._close())
        await self.push_frame(frame, direction)


from pipecat.frames.frames import BotStartedSpeakingFrame, BotStoppedSpeakingFrame
from pipecat.turns.user_mute.base_user_mute_strategy import BaseUserMuteStrategy


class MuteWhileBotSpeaks(BaseUserMuteStrategy):
    """Local mode without headphones: ignore the mic while the bot talks, plus a short hold afterwards,
    so the bot doesn't hear itself through the speakers and interrupt itself."""

    def __init__(self, hold_secs: float = 0.6):
        super().__init__()
        self._speaking = False
        self._until = 0.0
        self._hold = hold_secs

    async def process_frame(self, frame):
        await super().process_frame(frame)
        if isinstance(frame, BotStartedSpeakingFrame):
            self._speaking = True
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._speaking = False
            self._until = time.time() + self._hold
        return self._speaking or time.time() < self._until


GREETING = ("Simon just connected. Greet Simon with one short, natural line, like 'Hey Simon, what can I do for you today?' "
            "Don't mention the canvas, the screen or your tools.")


def build_session(transport, mute_while_bot_speaks: bool = False):
    """Everything except the transport: STT, Talker, Reasoner, TTS. Shared by browser and local (VS Code) modes."""
    stt = DeepgramSTTService(api_key=os.environ["DEEPGRAM_API_KEY"])
    tts = CartesiaTTSService(
        api_key=os.environ["CARTESIA_API_KEY"],
        voice_id=os.environ.get("CARTESIA_VOICE_ID", "25d7abcb-4d6d-4aca-adce-8a1c85620c8b"),
    )
    system = SYSTEM if VISUALS else VOICE_SYSTEM
    _rid = os.environ.get("VOICE_RESUME_SESSION", "").strip()
    if _rid:
        import sessions as _sessions
        _info = _sessions.find(_rid) or {}
        _turns = _sessions.recent_turns(_rid, n=16, max_chars=350)
        _recent = "\n".join(f"{t['role']}: {t['text']}" for t in _turns)
        system += (f"\n\nCONTINUING SIMON'S CHAT \"{_info.get('title', '')}\": you are picking up the same conversation "
                   "Simon was having with Claude in VS Code. This is the same conversation, not a new one: never say you have "
                   "no memory of it or that you only just connected. The latest turns:\n" + _recent +
                   "\n\nAnswer questions about these turns yourself, briefly. For anything older or needing detail "
                   "(files, decisions, what was built, why), delegate: the back agent has the whole chat. "
                   "Never mention sessions or a second agent.")
    llm = AgentSDKLLM(ClaudeAgentOptions(
        # Full Claude Code behaviour, plus voice rules on top.
        # Voice only: a short custom prompt and no settings (CLAUDE.md asks for visuals), so each turn is small and fast.
        system_prompt={"type": "preset", "preset": "claude_code", "append": system} if VISUALS else system,
        cwd=str(WORKDIR),
        model=os.environ.get("TALKER_MODEL", os.environ.get("VOICE_MODEL", "haiku")),  # the fast Talker
        # Lean and fast: no claude.ai connectors (Drive, Gmail…) and no built-in tools. Anything that needs a
        # lookup, a file or a connector goes to the Reasoner via delegate, so the voice never stalls on it.
        env={"ENABLE_TOOL_SEARCH": "false", "ENABLE_CLAUDEAI_MCP_SERVERS": "false"},
        extra_args={"strict-mcp-config": None},
        mcp_servers={"canvas": CANVAS_TOOLS if VISUALS else VOICE_TOOLS},
        tools=[],
        allowed_tools=[f"mcp__canvas__{t}" for t in ("list_boxes", "update_box", "add_note", "add_shape", "move_shape", "delete_shape", "connect",
                                                    "show_files", "show_file", "show_view", "screen",
                                                    "delegate", "reasoner_status", "cancel_task")],
        permission_mode="default",  # tools outside allowed_tools are asked out loud (can_use_tool, set by AgentSDKLLM)
        include_partial_messages=True,
        setting_sources=["user", "project", "local"] if VISUALS else [],
        max_turns=40,
    ))

    # Continue one of Simon's Claude Code sessions (VOICE_RESUME_SESSION=<id>): the back agent resumes it
    # (same session id, no fork), so its turns are appended to that session. Only one place at a time.
    attached = None
    rid = os.environ.get("VOICE_RESUME_SESSION", "").strip()
    if rid:
        import sessions as _sessions
        attached = _sessions.find(rid)
        if attached:
            logger.info(f"Back agent continues session {rid[:8]}: {attached['title']}")
        else:
            logger.warning(f"VOICE_RESUME_SESSION {rid} not found; starting fresh")

    global REASONER
    REASONER = Reasoner(ClaudeAgentOptions(
        system_prompt={"type": "preset", "preset": "claude_code", "append": REASONER_APPEND + ("" if VISUALS else REASONER_VOICE_ONLY)},
        cwd=(attached or {}).get("cwd") or str(WORKDIR),
        resume=rid if attached else None,
        model=os.environ.get("REASONER_MODEL", "claude-opus-5-5"),
        mcp_servers={"canvas": REASONER_TOOLS if VISUALS else NO_TOOLS},
        tools={"type": "preset", "preset": "claude_code"},
        allowed_tools=[f"mcp__canvas__{t}" for t in ("list_boxes", "update_box", "add_note", "add_shape", "move_shape",
                                                    "delete_shape", "connect", "show_files", "show_file", "show_view", "screen")],
        permission_mode="default",
        can_use_tool=llm._can_use_tool,  # same rules; connector writes are asked out loud through the Talker
        setting_sources=["user", "project", "local"],
        max_turns=80,
    ))
    REASONER.start()

    context = LLMContext(messages=[])
    pair = LLMContextAggregatorPair(
        context, user_params=LLMUserAggregatorParams(
            vad_analyzer=SileroVADAnalyzer(),
            user_mute_strategies=[MuteWhileBotSpeaks()] if mute_while_bot_speaks else [],
        )
    )

    pipeline = Pipeline([
        transport.input(), stt, VoiceTap("stt"), pair.user(), llm, VoiceTap("llm"), tts, transport.output(),
        VoiceTap("out"), pair.assistant(),
    ])
    task = PipelineTask(pipeline, params=PipelineParams(enable_metrics=True))
    VoiceTap.shared.update(bot_speaking=False, quiet_until=0.0, muting=mute_while_bot_speaks)
    feed("session", mode="local" if "--local" in __import__("sys").argv else "browser",
         attached={"id": attached["id"], "title": attached["title"]} if attached else None)
    feed("status", state="listening")

    return task, context


async def bot(runner_args: RunnerArguments):
    """Browser / phone mode: WebRTC client at http://localhost:7860/client."""
    transport = await create_transport(runner_args, {
        "webrtc": lambda: TransportParams(audio_in_enabled=True, audio_out_enabled=True),
    })
    task, context = build_session(transport)

    @transport.event_handler("on_client_connected")
    async def on_connected(transport, client):
        logger.info("Client connected")
        context.add_message({"role": "user", "content": GREETING})
        await task.queue_frames([LLMRunFrame()])

    @transport.event_handler("on_client_disconnected")
    async def on_disconnected(transport, client):
        logger.info("Client disconnected")
        feed("end")
        if REASONER:
            await REASONER.close()
        await task.cancel()

    await PipelineRunner(handle_sigint=runner_args.handle_sigint).run(task)


def _pick_mic():
    """Input device for local mode: VOICE_INPUT_DEVICE (name contains), else the MacBook microphone, else default."""
    import pyaudio
    want = os.environ.get("VOICE_INPUT_DEVICE", "MacBook").lower()
    pa = pyaudio.PyAudio()
    try:
        for i in range(pa.get_device_count()):
            info = pa.get_device_info_by_index(i)
            if info["maxInputChannels"] > 0 and want in info["name"].lower():
                logger.info(f"Local mic: {info['name']}")
                return i
    finally:
        pa.terminate()
    return None


async def run_local():
    """VS Code / desktop mode: the Mac's own microphone and speakers, no browser.

    Default: echo cancelling through macOS voice processing (aec_transport), so Simon can interrupt on speakers.
    VOICE_AEC=0 falls back to plain PyAudio, with the mic muted while the bot talks unless VOICE_HEADPHONES=1.
    """
    import sys
    # Quieter logs: the VS Code extension reads them through a pipe, and a DEBUG flood can stall the audio.
    logger.remove()
    logger.add(sys.stderr, level=os.environ.get("VOICE_LOG_LEVEL", "INFO"))
    headphones = os.environ.get("VOICE_HEADPHONES", "").lower() in ("1", "true", "yes")
    use_aec = os.environ.get("VOICE_AEC", "1").lower() not in ("0", "false", "no")
    transport = None
    if use_aec:
        try:
            from aec_transport import AECTransport
            transport = AECTransport(TransportParams(
                audio_in_enabled=True, audio_out_enabled=True,
                audio_in_sample_rate=16000, audio_out_sample_rate=24000,
                audio_out_10ms_chunks=4,
            ))
            logger.info("Local mode: echo cancelling on (macOS voice processing): talk over the bot any time")
        except Exception as e:
            logger.warning(f"Echo cancelling unavailable ({e}); falling back to plain audio")
            transport = None
    if transport is None:
        from pipecat.transports.local.audio import LocalAudioTransport, LocalAudioTransportParams
        transport = LocalAudioTransport(LocalAudioTransportParams(
            audio_in_enabled=True, audio_out_enabled=True, input_device_index=_pick_mic(),
            audio_in_sample_rate=16000,    # what Deepgram expects
            audio_out_sample_rate=24000,   # what Cartesia sends: no resampling
            audio_out_10ms_chunks=20,      # 200 ms playback buffer: smooths hiccups (default 40 ms)
        ))
        logger.info("Local mode: " + ("headphones, you can talk over the bot" if headphones
                                      else "speakers, mic muted while the bot talks (set VOICE_HEADPHONES=1 to allow interrupting)"))
    aec_on = transport.__class__.__name__ == "AECTransport"
    task, context = build_session(transport, mute_while_bot_speaks=not (headphones or aec_on))
    greet = GREETING
    if os.environ.get("VOICE_RESUME_SESSION", "").strip():
        greet = ("Simon just switched from typing to voice in the same conversation. Greet Simon in one short line that shows "
                 "you're picking up where you left off, naming the last thing you were working on in a few words.")
    context.add_message({"role": "user", "content": greet})
    await task.queue_frames([LLMRunFrame()])
    try:
        await PipelineRunner(handle_sigint=True).run(task)
    finally:
        feed("end")
        if aec_on:
            transport.close()
        if REASONER:
            await REASONER.close()


if __name__ == "__main__":
    import sys
    if "--local" in sys.argv:
        asyncio.run(run_local())
    else:
        from pipecat.runner.run import main

        main()
