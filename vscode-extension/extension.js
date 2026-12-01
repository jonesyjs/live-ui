// Live UI + Voice for VS Code (v0.1).
// - Start / stop the live server, screen and canvas (reuses anything already running).
// - Screen and canvas as side panels.
// - Voice through the Mac's mic and speakers (voice/bot.py --local).
// - Editor context (open file + selection) sent to the server, so the bot can resolve "this file".
// - "Open as Visual": a headless Claude Code run with the visualize-doc skill writes a view to the screen.
const vscode = require("vscode");
const cp = require("child_process");
const os = require("os");
const path = require("path");
const fs = require("fs");

const PORTS = { server: 4317, screen: 5175, canvas: 5173 };
const procs = {}; // name -> ChildProcess started by this extension
let out, statusItem, voiceItem, editorTimer;
const panels = {};

const root = () => {
  const r = vscode.workspace.getConfiguration("liveUi").get("root") || "~/Desktop/small-apps/live-ui";
  return r.startsWith("~") ? path.join(os.homedir(), r.slice(1)) : r;
};
const log = (m) => out.appendLine(`[${new Date().toLocaleTimeString()}] ${m}`);

async function up(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(800) });
    return r.status < 500;
  } catch {
    return false;
  }
}

function spawn(name, cmd, args, cwd, extraEnv = {}) {
  if (procs[name] && procs[name].exitCode === null) return procs[name];
  log(`starting ${name}: ${cmd} ${args.join(" ")}  (in ${cwd})`);
  const p = cp.spawn(cmd, args, { cwd, env: { ...process.env, FORCE_COLOR: "0", ...extraEnv }, shell: false });
  p.stdout.on("data", (d) => out.append(`[${name}] ${d}`));
  p.stderr.on("data", (d) => out.append(`[${name}] ${d}`));
  p.on("exit", (code) => { log(`${name} exited (${code})`); delete procs[name]; refreshStatus(); });
  procs[name] = p;
  return p;
}

async function waitFor(port, ms = 20000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await up(port)) return true;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

async function start() {
  const r = root();
  if (!fs.existsSync(path.join(r, "server.js"))) {
    vscode.window.showErrorMessage(`Live UI: can't find server.js in ${r}. Set "liveUi.root" in settings.`);
    return false;
  }
  const npx = "npx";
  if (!(await up(PORTS.server))) spawn("server", "node", ["server.js"], r);
  if (!(await up(PORTS.screen))) spawn("screen", npx, ["vite", "--host", "127.0.0.1"], path.join(r, "genui-app"));
  if (!(await up(PORTS.canvas))) spawn("canvas", npx, ["vite", "--host", "127.0.0.1"], path.join(r, "canvas-app"));
  const ok = (await waitFor(PORTS.server)) && (await waitFor(PORTS.screen)) && (await waitFor(PORTS.canvas));
  refreshStatus();
  if (!ok) vscode.window.showWarningMessage("Live UI: something didn't start. See 'Live UI: Show Log'.");
  sendEditorContext();
  return ok;
}

function stop() {
  for (const [name, p] of Object.entries(procs)) {
    log(`stopping ${name}`);
    try { p.kill("SIGTERM"); } catch {}
  }
  refreshStatus();
}

// iframe page for a port (used by editor panels and docked views)
async function frameHtml(port) {
  const ext = await vscode.env.asExternalUri(vscode.Uri.parse(`http://127.0.0.1:${port}/`));
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${ext.scheme}://${ext.authority} http://127.0.0.1:* http://localhost:*; style-src 'unsafe-inline';">
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100vh;border:0;overflow:hidden;background:#fafafa}</style></head>
<body><iframe src="${ext.toString(true)}" allow="clipboard-read; clipboard-write"></iframe></body></html>`;
}

// ---- docked views: the screen / canvas as a sidebar view (drag it next to the Claude chat) ----
const docked = {};
function dockedProvider(kind) {
  const port = kind === "screen" ? PORTS.screen : PORTS.canvas;
  return {
    async resolveWebviewView(view) {
      docked[kind] = view;
      view.webview.options = { enableScripts: true };
      view.onDidDispose(() => delete docked[kind]);
      view.webview.html = `<body style="font-family:sans-serif;padding:12px;color:#888">Starting Live UI…</body>`;
      if (!(await up(port))) await start();
      view.webview.html = await frameHtml(port);
    },
  };
}
// ---- Voice tab (right sidebar): the voice conversation and its visuals, with a mic button ----
let voiceView;
function postVoiceState() {
  if (voiceView) voiceView.webview.postMessage({ source: "live-ui-ext", voiceRunning: !!procs.voice });
}
async function voiceHtml() {
  const ext = await vscode.env.asExternalUri(vscode.Uri.parse(`http://127.0.0.1:${PORTS.screen}/voice.html`));
  const origin = `${ext.scheme}://${ext.authority}`;
  const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin} http://127.0.0.1:* http://localhost:*; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>html,body,iframe{margin:0;padding:0;width:100%;height:100vh;border:0;overflow:hidden;background:#fafafa}</style></head>
<body><iframe id="f" src="${ext.toString(true)}"></iframe>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const f = document.getElementById("f");
  // page -> extension (mic on/off); extension -> page (is the voice running?)
  window.addEventListener("message", (e) => {
    const m = e.data || {};
    if (m.source === "live-ui-voice") vscode.postMessage(m);
    else if (m.source === "live-ui-ext") f.contentWindow.postMessage(m, "*");
  });
</script></body></html>`;
}
const voiceProvider = {
  async resolveWebviewView(view) {
    voiceView = view;
    view.webview.options = { enableScripts: true };
    view.onDidDispose(() => { voiceView = undefined; });
    view.webview.onDidReceiveMessage(async (m) => {
      if (m.cmd === "voiceOn") await voiceContinue();
      else if (m.cmd === "voiceOff") voiceOff();
      postVoiceState();
    });
    view.onDidChangeVisibility(() => view.visible && postVoiceState());
    view.webview.html = `<body style="font-family:sans-serif;padding:12px;color:#888">Starting Live UI…</body>`;
    if (!(await up(PORTS.screen))) await start();
    view.webview.html = await voiceHtml();
  },
};

async function reloadViews() {
  if (voiceView) { voiceView.webview.html = ""; voiceView.webview.html = await voiceHtml(); }
  for (const [kind, view] of Object.entries(docked)) {
    view.webview.html = "";
    view.webview.html = await frameHtml(kind === "screen" ? PORTS.screen : PORTS.canvas);
  }
}

async function openPanel(kind) {
  const port = kind === "screen" ? PORTS.screen : PORTS.canvas;
  if (!(await up(port))) await start();
  if (panels[kind]) { panels[kind].reveal(vscode.ViewColumn.Beside, true); return panels[kind]; }
  const panel = vscode.window.createWebviewPanel(
    `liveUi.${kind}`, kind === "screen" ? "Live Screen" : "Live Canvas",
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
    { enableScripts: true, retainContextWhenHidden: true },
  );
  panel.webview.html = await frameHtml(port);
  panel.onDidDispose(() => delete panels[kind]);
  panels[kind] = panel;
  return panel;
}

async function voiceOn(extraEnv = {}) {
  if (procs.voice) return;
  if (!(await up(PORTS.server))) await start();
  const r = root();
  const py = path.join(r, "voice", ".venv", "bin", "python");
  if (!fs.existsSync(py)) {
    vscode.window.showErrorMessage("Live UI: voice/.venv is missing. Set up the voice bot first (see README).");
    return;
  }
  spawn("voice", py, ["bot.py", "--local"], path.join(r, "voice"), extraEnv);
  if (!voiceView || !voiceView.visible)
    vscode.window.showInformationMessage("Live UI voice is on. The mic pauses while Claude talks (no echo). With headphones, set VOICE_HEADPHONES=1 in voice/.env to talk over it.");
  refreshStatus();
}

// Claude Code sessions of this workspace, newest first (voice/sessions.py skips the bot's own).
function listSessions(limit) {
  const r = root();
  const py = path.join(r, "voice", ".venv", "bin", "python");
  const ws = (vscode.workspace.workspaceFolders || [])[0]?.uri.fsPath;
  const res = cp.spawnSync(py, ["sessions.py", "list", ...(ws ? ["--cwd", ws] : []), "--limit", String(limit)], { cwd: path.join(r, "voice"), encoding: "utf8" });
  try { return JSON.parse(res.stdout || "[]"); } catch { return []; }
}

// The Voice button: continue the most recent chat session in this workspace (same session id, not a copy).
async function voiceContinue() {
  if (procs.voice) return;
  const [latest] = listSessions(1);
  if (!latest) return voiceOn();
  log(`voice continues session ${latest.id} (${latest.title})`);
  await voiceOn({ VOICE_RESUME_SESSION: latest.id });
  vscode.window.setStatusBarMessage(`Voice is continuing "${latest.title}". Don't type in that chat while voice is on.`, 8000);
}

// A fresh voice conversation (no session).
async function voiceNew() {
  if (procs.voice) { voiceOff(); await new Promise((r2) => setTimeout(r2, 1500)); }
  await voiceOn();
}

// Voice that continues a session you pick.
async function voiceWithSession() {
  const list = listSessions(15);
  if (!list.length) { vscode.window.showWarningMessage("Live UI: no Claude Code sessions found for this workspace."); return; }
  const pick = await vscode.window.showQuickPick(list.map((s) => ({
    label: s.title, description: new Date(s.modified * 1000).toLocaleString(), detail: `${s.id} · ${s.size_mb} MB`, id: s.id,
  })), { placeHolder: "Which session should the voice continue?" });
  if (!pick) return;
  const ok = await vscode.window.showWarningMessage(
    `Voice will continue "${pick.label}". Don't type in that chat while voice is on; afterwards reopen it from past conversations to see the voice turns.`,
    { modal: true }, "Continue by voice");
  if (ok !== "Continue by voice") return;
  if (procs.voice) { voiceOff(); await new Promise((r2) => setTimeout(r2, 1500)); }
  await voiceOn({ VOICE_RESUME_SESSION: pick.id });
}

function voiceOff() {
  if (procs.voice) { try { procs.voice.kill("SIGINT"); } catch {} }
  refreshStatus();
}

// ---- editor context: what's open and selected ----
function sendEditorContext() {
  if (!vscode.workspace.getConfiguration("liveUi").get("sendEditorContext")) return;
  clearTimeout(editorTimer);
  editorTimer = setTimeout(async () => {
    const ed = vscode.window.activeTextEditor;
    if (!ed || ed.document.uri.scheme !== "file") return;
    const sel = ed.selection;
    const text = sel && !sel.isEmpty ? ed.document.getText(sel).slice(0, 4000) : "";
    const body = {
      at: new Date().toISOString(),
      file: ed.document.uri.fsPath,
      relative: vscode.workspace.asRelativePath(ed.document.uri),
      language: ed.document.languageId,
      line: sel.active.line + 1,
      selection: text || null,
      selectionLines: text ? [sel.start.line + 1, sel.end.line + 1] : null,
      workspace: (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath),
    };
    try {
      await fetch(`http://127.0.0.1:${PORTS.server}/editor`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        signal: AbortSignal.timeout(1000),
      });
    } catch {} // server not running: fine
  }, 400);
}

// ---- Open as Visual: headless Claude Code + visualize-doc ----
async function openAsVisual(uri) {
  const target = uri && uri.fsPath ? uri : vscode.window.activeTextEditor?.document.uri;
  if (!target) { vscode.window.showWarningMessage("Live UI: open or select a document first."); return; }
  const file = target.fsPath;
  await openPanel("screen");
  const r = root();
  const slug = path.basename(file).replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "doc";
  const model = vscode.workspace.getConfiguration("liveUi").get("visualModel") || "opus";
  const prompt = [
    `Use the visualize-doc skill to turn this document into the easiest-to-consume view on the live screen:`,
    `"${file}"`,
    `There is no show_view tool in this session, so follow the skill's fallback: validate the spec with`,
    `node "${path.join(r, "genui-app", "scripts", "validate.mjs")}" and write it to "${path.join(r, "genui", `doc-${slug}.json`)}"`,
    `(write a .tmp file, then mv it into place). Reply with one sentence saying what's on screen.`,
  ].join(" ");
  log(`open as visual: ${file}`);
  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Building a visual of ${path.basename(file)}…`, cancellable: true },
    (progress, token) => new Promise((resolve) => {
      const p = cp.spawn("claude", [
        "-p", prompt, "--model", model,
        "--permission-mode", "acceptEdits",
        "--allowedTools", "Read,Grep,Glob,Write,Edit,Bash(node:*),Bash(mv:*),Bash(cat:*),Bash(ls:*),Bash(wc:*),Skill",
        "--add-dir", path.dirname(file), "--add-dir", r,
      ], { cwd: r, env: process.env, stdio: ["ignore", "pipe", "pipe"] });  // no stdin: avoids a 3 s wait
      let said = "";
      p.stdout.on("data", (d) => { said += d; out.append(`[visual] ${d}`); });
      p.stderr.on("data", (d) => out.append(`[visual] ${d}`));
      token.onCancellationRequested(() => { try { p.kill("SIGTERM"); } catch {} });
      p.on("exit", (code) => {
        if (code === 0) vscode.window.showInformationMessage(said.trim().split("\n").pop() || "Visual is on the screen.");
        else vscode.window.showWarningMessage(`Live UI: the visual run ended with code ${code}. See 'Live UI: Show Log'.`);
        resolve();
      });
    }),
  );
}

// ---- status bar ----
function refreshStatus() {
  const running = Object.keys(procs).filter((k) => k !== "voice");
  statusItem.text = running.length ? "$(broadcast) Live UI" : "$(circle-outline) Live UI";
  statusItem.tooltip = running.length ? `Live UI running here: ${running.join(", ")}` : "Live UI (click for menu)";
  voiceItem.text = procs.voice ? "$(mic-filled) Listening" : "$(mic) Voice";
  voiceItem.command = procs.voice ? "liveUi.voiceOff" : "liveUi.voiceOn";
  voiceItem.tooltip = procs.voice ? "Voice is on (click to turn off)" : "Talk to Claude: continues your latest chat in this workspace";
  postVoiceState();
}

async function menu() {
  const pick = await vscode.window.showQuickPick([
    { label: "$(play) Start", cmd: "liveUi.start" },
    { label: "$(window) Open Screen", cmd: "liveUi.openScreen" },
    { label: "$(paintcan) Open Canvas", cmd: "liveUi.openCanvas" },
    { label: procs.voice ? "$(mic-filled) Voice Off" : "$(mic) Voice On", cmd: procs.voice ? "liveUi.voiceOff" : "liveUi.voiceOn" },
    { label: "$(comment-discussion) Open Voice Tab", cmd: "liveUi.openVoiceTab" },
    { label: "$(add) Voice: New Session", cmd: "liveUi.voiceNew" },
    { label: "$(history) Voice with a Session…", cmd: "liveUi.voiceWithSession" },
    { label: "$(file-media) Open Current File as Visual", cmd: "liveUi.openAsVisual" },
    { label: "$(output) Show Log", cmd: "liveUi.showLog" },
    { label: "$(debug-stop) Stop Everything", cmd: "liveUi.stop" },
  ], { placeHolder: "Live UI + Voice" });
  if (pick) vscode.commands.executeCommand(pick.cmd);
}

function activate(context) {
  out = vscode.window.createOutputChannel("Live UI");
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusItem.command = "liveUi.menu";
  voiceItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
  refreshStatus();
  voiceItem.show();
  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  reg("liveUi.start", start);
  reg("liveUi.stop", stop);
  reg("liveUi.openScreen", () => openPanel("screen"));
  reg("liveUi.openCanvas", () => openPanel("canvas"));
  reg("liveUi.voiceOn", () => voiceContinue());
  reg("liveUi.voiceNew", () => voiceNew());
  reg("liveUi.voiceOff", voiceOff);
  reg("liveUi.voiceWithSession", voiceWithSession);
  reg("liveUi.openAsVisual", openAsVisual);
  reg("liveUi.menu", menu);
  reg("liveUi.showLog", () => out.show());
  reg("liveUi.reloadViews", reloadViews);
  reg("liveUi.openVoiceTab", () => vscode.commands.executeCommand("workbench.view.extension.liveUiVoice"));
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("liveUi.voiceView", voiceProvider, { webviewOptions: { retainContextWhenHidden: true } }),
  );
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(sendEditorContext),
    vscode.window.onDidChangeTextEditorSelection(sendEditorContext),
    out, statusItem, voiceItem,
  );
  sendEditorContext();
}

function deactivate() {
  stop();
}

module.exports = { activate, deactivate };
