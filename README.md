# Live UI + Voice

A voice-first work interface: talk to Claude, see the answers on a live screen and canvas.
Claude runs through the Claude Agent SDK on Simon's subscription (no API key).

Project notes, decisions and progress live in Google Drive: `My Drive/2 Workbench/Live UI + Voice/` (AGENTS.md, PROGRESS.md, decision-log.md).

## What's in here

| Folder | What it is | Port |
|---|---|---|
| `server.js` | Live server: watches `views/`, `canvas/`, `genui/` and pushes changes to pages (Server-Sent Events); receives canvas saves and screen clicks | 4317 |
| `genui-app/` | **Live screen**: json-render + shadcn/ui + motion; catalog in `src/catalog.js` | 5175 |
| `canvas-app/` | **Canvas**: Excalidraw, live from `canvas/*.json` | 5173 |
| `voice/` | **Voice bot**: Pipecat 1.16 (Deepgram → Claude via Agent SDK → Cartesia). Talk agent (Haiku) + back agent (Opus) | 7860 |
| `vscode-extension/` | **VS Code extension** (v0.1): screen and canvas panels, start/stop, voice via the Mac mic (`bot.py --local`), editor context, right-click "Open as Visual". See its README | |
| `skills/visualize-doc/` | Skill: turn a document into the easiest-to-consume view (copy of `~/.claude/skills/visualize-doc`) | |
| `public/`, `views/` | First card page (stand-in, superseded by genui) | 4317 |
| `flow-app/` | React Flow test (parked) | 5174 |

## Run

```
node server.js                                   # live server
(cd genui-app && npm install && npx vite)        # screen  → http://localhost:5175
(cd canvas-app && npm install && npx vite)       # canvas  → http://localhost:5173
(cd voice && uv venv --python 3.12 .venv && uv pip install --python .venv/bin/python "pipecat-ai[webrtc,silero,deepgram,cartesia,runner]==1.16.0" "claude-agent-sdk==0.2.182" pipecat-ai-small-webrtc-prebuilt python-dotenv \
   && cp .env.example .env && .venv/bin/python bot.py)   # voice → http://localhost:7860/client
```

Needs: Node 20+, uv, Claude Code logged in (subscription), Deepgram and Cartesia keys in `voice/.env`.

## Install on another Mac (with Claude Code)

Open Claude Code on the new Mac (any folder) and paste this prompt. It pauses for you to paste the keys into `voice/.env` yourself; Claude never sees them. The repo is public: no GitHub login needed.

```
Install my "Live UI + Voice" project and its VS Code extension on this Mac. Work through these steps in order, check each one worked before moving on, and stop and tell me if something fails.

1. Check prerequisites and install what's missing (Homebrew is fine): Node 20+, uv, Python 3.12 (via uv), git, and Xcode Command Line Tools (swiftc is needed: the voice bot compiles an echo-cancelling helper, voice/aec/vpio.swift, on first run). Confirm `claude -p "say ok"` works headless on my subscription; if not, tell me to log in.

2. Clone https://github.com/jonesyjs/live-ui.git to ~/Desktop/small-apps/live-ui (mkdir -p ~/Desktop/small-apps first; if it exists, git pull instead). Read README.md and vscode-extension/README.md before going further.

3. In ~/Desktop/small-apps/live-ui: run `npm install` in genui-app/ and canvas-app/.

4. Voice bot, in ~/Desktop/small-apps/live-ui/voice:
   uv venv --python 3.12 .venv
   uv pip install --python .venv/bin/python "pipecat-ai[webrtc,silero,deepgram,cartesia,runner]==1.16.0" "claude-agent-sdk==0.2.182" pipecat-ai-small-webrtc-prebuilt python-dotenv
   Then `cp .env.example .env` and STOP: ask me to paste my Deepgram and Cartesia keys into voice/.env myself. Never read, print or ask me for the keys in chat. Wait until I say done.

5. Install the extension locally:
   mkdir -p ~/.vscode/extensions
   ln -s ~/Desktop/small-apps/live-ui/vscode-extension ~/.vscode/extensions/simon-local.live-ui-0.1.0
   (If `code` CLI or VS Code isn't installed, tell me.)

6. Copy ~/Desktop/small-apps/live-ui/skills/visualize-doc to ~/.claude/skills/visualize-doc (don't overwrite an existing one without asking).

7. Smoke test: start `node server.js` and `npx vite` in genui-app/, confirm http://localhost:5175 returns 200, then stop them. Build the aec helper now: `swiftc -O voice/aec/vpio.swift -o voice/aec/vpio`.

8. Finish with a short checklist of what's installed and what I need to do by hand: reload the VS Code window, run "Live UI: Start" from the Command Palette, click "Voice" in the status bar, and allow microphone access for VS Code when macOS asks. Mention that the /live-menu chat pane is optional: `claude --plugin-dir ~/Desktop/small-apps/live-ui/claude-mods/live-menu`.
```

---

## History: live UI prototype

A page that redraws the moment the agent changes a view file. First step of the UI Interface Experiment (VD-28: the UI layer before voice).

## Run

```
cd ~/Desktop/small-apps/live-ui
node server.js
```

Open http://localhost:4317. No installs: the server uses Node built-ins only; the page loads Mermaid, Vega and Vega-Lite from jsDelivr at pinned versions.

## How it works

- Claude (or anyone) writes or edits `views/<name>.json`.
- `server.js` watches `views/` and pushes the file to the page over Server-Sent Events.
- `public/app.js` redraws only the components whose JSON changed (matched by `id`); changed parts flash orange.
- The status bar shows how many milliseconds the update took after the file was written (experiment E1).
- Bad JSON shows a red banner and keeps the last good version on screen.
- Each file in `views/` is a tab. The page follows the most recently changed view until you click a tab.

## View format

```json
{ "title": "Tab name", "components": [ { "id": "unique", "type": "card", ... } ] }
```

| type | fields |
|---|---|
| `heading`, `subheading`, `text` | `text` (supports `**bold**`, `` `code` ``, newlines) |
| `card` | `title`, `body`, `tone` (`yellow`, `blue`, `green`, `grey`), `chips` (`[{ "text", "style": "todo" \| "ref" }]`) |
| `row` | `children` (components side by side) |
| `diagram` | `mermaid` (Mermaid source) |
| `chart` | `spec` (a Vega-Lite spec) |
| `table` | `columns`, `rows` |

## Infinite canvas (Excalidraw)

```
cd ~/Desktop/small-apps/live-ui && node server.js            # live server, port 4317
cd ~/Desktop/small-apps/live-ui/canvas-app && npx vite       # canvas page, http://localhost:5173
```

- Claude writes `canvas/<name>.json`: `{ "title", "elements": [ skeletons ], "mermaid": [ { "x", "y", "source" } ] }`.
- Elements are Excalidraw skeletons: `rectangle` / `ellipse` / `diamond` / `text` / `arrow` with `id`, `x`, `y`, `width`, `height`, `backgroundColor`, `label: { text }`; arrows bind with `start: { id }`, `end: { id }`. Mermaid blocks become editable shapes.
- Clean look by default (roughness 0, Helvetica). Lane backgrounds use `locked: true`.
- Claude's elements are replaced on each update; anything Simon draws by hand stays.
- The whole board autosaves to `canvas-state/<name>.json` (0.8 s after a change), so Claude can read Simon's edits.
- Pinned: @excalidraw/excalidraw 0.18.0, mermaid-to-excalidraw 1.1.2, React 18.3.1, Vite 5.4.11.

Simon's moves stick: a box he drags keeps his position when Claude updates the file (unless Claude moves that same box), and the layout is restored from `canvas-state/` after a reload. Colour, size and text edits Simon makes to Claude's boxes are still replaced on the next update.

`flow-app/` (React Flow, port 5174) was a side-by-side test and is parked: each new look needed code and a page reload.

## Note on the card page

This is a stand-in shaped like A2UI (components with stable ids). The real A2UI renderer can replace it later without changing how the agent works (VD-07).

## Live screen (generative UI, json-render + shadcn/ui)

```
cd ~/Desktop/small-apps/live-ui/genui-app && npx vite     # http://localhost:5175
```

- Claude writes `genui/<view>.json` (a json-render spec: `{ title, root, elements, state }`); the page redraws it with shadcn/ui components. Each view is a tab; the page follows the newest unless you pick a tab.
- Catalog: `genui-app/src/catalog.js` (36 shadcn components + `FileTree` + `FilePreview`). After changing it, run `node scripts/make-catalog-prompt.mjs` to refresh `genui/CATALOG.md` (loaded into the voice bot's instructions) and `genui/components.txt`.
- Voice bot tools: `show_files` (folder tree), `show_file` (file contents), `show_view` (any catalog view, validated by `scripts/validate.mjs`), `screen` (what's on screen + Simon's last click).
- Clicks on the screen go to `POST /ui-event` → `ui-state/last-event.json`, so "that folder" resolves.
- Pinned: @json-render/* 0.22.0, React 19.2.3, Tailwind 4.1.17, zod 4.1.12.

## Talker-Reasoner (voice)

- **Talker** = Haiku (`TALKER_MODEL`), in the Pipecat loop. Does navigation and display itself (screen, canvas, files); delegates anything needing judgement with `delegate(task)`, says "Opus is on it" and keeps talking. Tool search is off for the Talker (all tools loaded up front) to save a round trip.
- **Reasoner** = Opus 5.5 (`REASONER_MODEL`), one background Agent SDK session per call, full Claude Code tools. Tasks run in order and share memory. It posts results to `opus-*` screen tabs and ends each task with a `SUMMARY:` line.
- **Shared state**: `ui-state/belief.json` (tasks, status, summaries) + the quiet "Opus" tab (`genui/opus-status.json`, `"follow": false`, so it never grabs the screen). The Talker reads it with `reasoner_status`; `cancel_task` stops a task.
- Measured (2026-11-28): Talker turns ~4 s warm (7 s first turn); delegation reply ~4 s; Opus analysis of the decision log 28 s in the background.
