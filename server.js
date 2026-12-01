// Live UI prototype server. No dependencies: Node built-ins only.
// Two live channels over Server-Sent Events:
//   views/*.json   -> /events         (the card page, http://localhost:4317)
//   canvas/*.json  -> /canvas-events  (the Excalidraw canvas, http://localhost:5173)
// The canvas page autosaves the whole board to canvas-state/<file> through POST /canvas-save,
// so the agent can read back what Simon changed by hand.
// Run: node server.js

const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = Number(process.env.PORT || 4317);
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const STATE = path.join(ROOT, "canvas-state");

const channels = {
  views: { dir: path.join(ROOT, "views"), url: "/events", ev: { item: "view", error: "view-error", removed: "removed" } },
  canvas: { dir: path.join(ROOT, "canvas"), url: "/canvas-events", ev: { item: "canvas", error: "canvas-error", removed: "canvas-removed" } },
  genui: { dir: path.join(ROOT, "genui"), url: "/genui-events", ev: { item: "genui", error: "genui-error", removed: "genui-removed" } },
};
for (const ch of Object.values(channels)) {
  ch.clients = new Set();
  ch.timers = new Map();
  fs.mkdirSync(ch.dir, { recursive: true });
}
fs.mkdirSync(STATE, { recursive: true });
const UI_STATE = path.join(ROOT, "ui-state");
fs.mkdirSync(UI_STATE, { recursive: true });

// Clicks and selections on the live screen, so the agent can read them back (screen()).
function saveUiEvent(req, res) {
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 1e6) req.destroy(); });
  req.on("end", () => {
    try {
      const ev = JSON.parse(body);
      fs.writeFileSync(path.join(UI_STATE, "last-event.json"), JSON.stringify(ev, null, 1));
      fs.appendFileSync(path.join(UI_STATE, "events.jsonl"), JSON.stringify(ev) + "\n");
      res.writeHead(204); res.end();
    } catch {
      res.writeHead(400); res.end("bad json");
    }
  });
}

function readItem(ch, file) {
  const full = path.join(ch.dir, file);
  const stat = fs.statSync(full);
  return { file, mtimeMs: stat.mtimeMs, spec: JSON.parse(fs.readFileSync(full, "utf8")) };
}

const listItems = (ch) => fs.readdirSync(ch.dir).filter((f) => f.endsWith(".json")).sort();
const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const broadcast = (ch, event, data) => { for (const res of ch.clients) send(res, event, data); };

function pushFile(name, ch, file) {
  if (!fs.existsSync(path.join(ch.dir, file))) {
    broadcast(ch, ch.ev.removed, { file });
    return;
  }
  try {
    const item = readItem(ch, file);
    item.sentAt = Date.now();
    broadcast(ch, ch.ev.item, item);
    console.log(`[${name}] pushed ${file} (${item.sentAt - Math.round(item.mtimeMs)} ms after write)`);
  } catch (err) {
    // A half-written file or bad JSON: tell the page, keep the last good version on screen.
    broadcast(ch, ch.ev.error, { file, message: err.message });
    console.log(`[${name}] error in ${file}: ${err.message}`);
  }
}

for (const [name, ch] of Object.entries(channels)) {
  fs.watch(ch.dir, (eventType, filename) => {
    if (!filename || !filename.endsWith(".json")) return;
    clearTimeout(ch.timers.get(filename));
    ch.timers.set(filename, setTimeout(() => pushFile(name, ch, filename), 40)); // debounce bursts
  });
}

function openStream(ch, req, res) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  ch.clients.add(res);
  for (const file of listItems(ch)) {
    try {
      const item = readItem(ch, file);
      item.sentAt = Date.now();
      item.initial = true;
      send(res, ch.ev.item, item);
    } catch (err) {
      send(res, ch.ev.error, { file, message: err.message });
    }
  }
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => { clearInterval(ping); ch.clients.delete(res); });
}

function saveCanvas(req, res) {
  const file = new URL(req.url, "http://x").searchParams.get("file") || "";
  if (!/^[\w.-]+\.json$/.test(file)) { res.writeHead(400); res.end("bad file name"); return; }
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 20e6) req.destroy(); });
  req.on("end", () => {
    try {
      JSON.parse(body);
      fs.writeFileSync(path.join(STATE, file), body);
      res.writeHead(204); res.end();
    } catch {
      res.writeHead(400); res.end("bad json");
    }
  });
}

// What Simon has open in VS Code (sent by the Live UI extension), so the bot can resolve "this file".
function saveEditor(req, res) {
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 200000) req.destroy(); });
  req.on("end", () => {
    try {
      JSON.parse(body);
      const tmp = path.join(UI_STATE, ".editor.tmp");
      fs.writeFileSync(tmp, body);
      fs.renameSync(tmp, path.join(UI_STATE, "editor.json"));
      res.writeHead(204); res.end();
    } catch {
      res.writeHead(400); res.end("bad json");
    }
  });
}

// Voice conversation feed (sent by voice/bot.py): what was said, what the bot is doing.
// A "session" event starts a new conversation and clears the history.
const voice = { clients: new Set(), history: [] };
const VOICE_LOG = path.join(UI_STATE, "voice-log.jsonl");
function saveVoiceEvent(req, res) {
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 200000) req.destroy(); });
  req.on("end", () => {
    try {
      const ev = JSON.parse(body);
      ev.at = ev.at || Date.now();
      if (ev.kind === "session") voice.history = [];
      // Interim words and status changes are live-only; the rest is kept for late joiners.
      if (ev.kind !== "interim") {
        voice.history.push(ev);
        if (voice.history.length > 400) voice.history.splice(0, voice.history.length - 400);
        fs.appendFileSync(VOICE_LOG, JSON.stringify(ev) + "\n");
      }
      for (const c of voice.clients) send(c, "voice", ev);
      res.writeHead(204); res.end();
    } catch {
      res.writeHead(400); res.end("bad json");
    }
  });
}
function openVoiceStream(req, res) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  voice.clients.add(res);
  send(res, "voice-history", voice.history);
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => { clearInterval(ping); voice.clients.delete(res); });
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };

http
  .createServer((req, res) => {
    const url = req.url.split("?")[0];
    if (url === channels.views.url) return openStream(channels.views, req, res);
    if (url === channels.canvas.url) return openStream(channels.canvas, req, res);
    if (url === channels.genui.url) return openStream(channels.genui, req, res);
    if (url === "/ui-event" && req.method === "POST") return saveUiEvent(req, res);
    if (url === "/editor" && req.method === "POST") return saveEditor(req, res);
    if (url === "/voice-event" && req.method === "POST") return saveVoiceEvent(req, res);
    if (url === "/voice-events") return openVoiceStream(req, res);
    if (url === "/canvas-save" && req.method === "POST") return saveCanvas(req, res);
    if (url === "/canvas-state" && req.method === "GET") {
      const file = new URL(req.url, "http://x").searchParams.get("file") || "";
      const full = path.join(STATE, file);
      if (!/^[\w.-]+\.json$/.test(file) || !fs.existsSync(full)) { res.writeHead(404); res.end("none"); return; }
      res.writeHead(200, { "Content-Type": "application/json" });
      fs.createReadStream(full).pipe(res);
      return;
    }
    const rel = url === "/" ? "index.html" : url.replace(/^\/+/, "");
    const full = path.join(PUBLIC, path.normalize(rel));
    if (!full.startsWith(PUBLIC) || !fs.existsSync(full)) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(full)] || "application/octet-stream" });
    fs.createReadStream(full).pipe(res);
  })
  .listen(PORT, "127.0.0.1", () => console.log(`Live UI on http://localhost:${PORT}  (views/ and canvas/ watched)`));
