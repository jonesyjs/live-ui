# Live UI + Voice: VS Code extension (v0.3)

Use the live screen, canvas and voice bot from inside VS Code.

## Install (local, not the Marketplace)

```
ln -s ~/Desktop/small-apps/live-ui/vscode-extension ~/.vscode/extensions/simon-local.live-ui-0.1.0
```
Then **Developer: Reload Window**. (Or package it: `npx @vscode/vsce package --allow-missing-repository` and **Extensions: Install from VSIX…**.)

## Use

- **Status bar** (bottom right): **Live UI** opens the menu; **Voice** turns talking on and off.
- **Command Palette → "Live UI: …"**: Start, Stop everything, Open Screen, Open Canvas, Open Voice Tab, Voice On / Off, Open as Visual, Reload Docked Views, Show Log.
- **Right-click a `.md` / `.txt` file** (Explorer or editor) → **Open as Visual**: a headless Claude Code run (`claude -p`, your subscription) uses the `visualize-doc` skill and puts the view on the screen panel. Takes about a minute.
- **"This file"**: while the extension runs, it tells the voice bot which file is open and what's selected (`POST /editor` → `ui-state/editor.json`), so "summarise this", "what does this selection do?" work by voice.

## Voice tab (right sidebar)

- A **Voice** icon (microphone) sits in the right-hand sidebar, next to the Claude chat. Click it to open the tab.
- **Talk / Stop** turns the voice bot on and off (Mac mic and speakers). The dot shows Listening, Thinking or Speaking; "working on 1 thing" means a longer job is running in the background.
- Top half: the newest visual from this conversation, rendered with the same shadcn components as the screen; chips switch between earlier ones, **expand** gives the visual the whole tab.
- Bottom half: the conversation as you talk (your words in dark bubbles, live words dashed while you speak).
- How: `voice/bot.py` posts to `POST /voice-event` on the live server; the tab (`genui-app/voice.html`) listens on `/voice-events` and `/genui-events`. Any view changed during the conversation counts as one of its visuals.

## Docked screen (next to the Claude chat)

- The **Live UI** icon in the activity bar has two views: **Screen** (the live shadcn screen) and **Canvas**.
- To put the screen beside the Claude chat: drag the **Screen** view (its title) onto the right-hand sidebar where the Claude chat is. VS Code shows it there as a tab and remembers it.
- **Live UI: Reload Docked Views** reloads them (after a restart of the screen server).

## Adaptive menu inside the Claude chat

A Claude Code mod (`../claude-mods/live-menu`) opens a **Live UI** pane in the chat: buttons that fit what's open (Visualise this doc, Summarise, Explain the selection, Show this folder, What are we working on?) and the recent screen views (click one to bring it to the screen). Open it with `/live-menu`. It reads `ui-state/editor.json` and `genui/`, so the extension should be running.

## Notes

- Start reuses anything already running (ports 4317, 5175, 5173) and only stops what it started.
- Voice in VS Code runs `voice/bot.py --local`: the Mac's own microphone (MacBook mic by default; set `VOICE_INPUT_DEVICE` in `voice/.env` to change) and speakers. Local mode has no echo cancelling, so the mic is ignored while the bot talks (plus 0.6 s), which stops it interrupting itself. You can't talk over it in this mode; with headphones, set `VOICE_HEADPHONES=1` in `voice/.env` to allow that. The browser / phone bot (`bot.py` without `--local`) is separate; don't run both at once.
- Settings: `liveUi.root` (project folder), `liveUi.visualModel` (default `opus`), `liveUi.sendEditorContext`.
