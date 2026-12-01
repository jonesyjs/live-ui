// Voice tab: the voice conversation and the visuals it makes, for a narrow dock (VS Code right sidebar).
// Feeds: /voice-events (bot.py: what was said, status, background work) and /genui-events (the views).
// Mic on/off goes to the VS Code extension through the parent webview (postMessage).
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { motion, AnimatePresence, MotionConfig } from "motion/react";
import { View, EASE, MOTION_OFF } from "./view.jsx";
import "./index.css";

const IN_VSCODE = window.parent !== window;
const toExt = (cmd) => window.parent.postMessage({ source: "live-ui-voice", cmd }, "*");
const QUIET = new Set(["opus-status.json"]);

const STATES = {
  off: { label: "Voice off", dot: "bg-muted-foreground/40" },
  starting: { label: "Starting…", dot: "bg-amber-500 animate-pulse" },
  listening: { label: "Listening", dot: "bg-emerald-500 animate-pulse" },
  thinking: { label: "Thinking", dot: "bg-sky-500 animate-pulse" },
  speaking: { label: "Speaking", dot: "bg-violet-500 animate-pulse" },
};

function App() {
  const [items, setItems] = useState([]);          // user / bot / visual entries of this conversation
  const [interim, setInterim] = useState("");
  const [state, setState] = useState("off");
  const [sessionAt, setSessionAt] = useState(null);
  const [ended, setEnded] = useState(true);
  const [tasks, setTasks] = useState([]);
  const [views, setViews] = useState({});
  const [picked, setPicked] = useState(null);       // a visual Simon chose; null = follow the newest
  const [running, setRunning] = useState(null);     // from the extension: is the voice process on?
  const [big, setBig] = useState(false);
  const [attached, setAttached] = useState(null);  // a Claude Code session the voice is continuing
  const live = useRef({ sessionAt: null, ended: true });
  const bottom = useRef(null);

  // Voice feed
  useEffect(() => {
    const es = new EventSource("/voice-events");
    const apply = (ev) => {
      if (ev.kind === "session") {
        live.current = { sessionAt: ev.at, ended: false };
        setSessionAt(ev.at); setEnded(false); setItems([]); setTasks([]); setPicked(null); setInterim("");
        setAttached(ev.attached || null);
        setState("listening");
      } else if (ev.kind === "end") {
        live.current.ended = true; setEnded(true); setState("off"); setInterim("");
      } else if (ev.kind === "status") {
        setState(ev.state);
      } else if (ev.kind === "interim") {
        setInterim(ev.text);
      } else if (ev.kind === "user" || ev.kind === "bot") {
        if (ev.kind === "user") setInterim("");
        setItems((xs) => [...xs, { kind: ev.kind, text: ev.text, at: ev.at }]);
      } else if (ev.kind === "background") {
        setTasks(ev.tasks || []);
      }
    };
    es.addEventListener("voice-history", (e) => {
      const hist = JSON.parse(e.data);
      setItems([]);
      for (const ev of hist) apply(ev);
    });
    es.addEventListener("voice", (e) => apply(JSON.parse(e.data)));
    return () => es.close();
  }, []);

  // Views: anything changed during the conversation counts as one of its visuals
  useEffect(() => {
    const es = new EventSource("/genui-events");
    es.addEventListener("genui", (e) => {
      const v = JSON.parse(e.data);
      setViews((prev) => ({ ...prev, [v.file]: v }));
      const { sessionAt: s, ended: done } = live.current;
      if (!v.initial && s && !done && !QUIET.has(v.file)) {
        setItems((xs) => {
          const last = [...xs].reverse().find((x) => x.kind === "visual");
          const lastIsThis = xs.length && xs[xs.length - 1].kind === "visual" && xs[xs.length - 1].file === v.file;
          if (lastIsThis || (last && last.file === v.file && Date.now() - last.at < 4000)) return xs;
          return [...xs, { kind: "visual", file: v.file, at: Date.now() }];
        });
      }
    });
    es.addEventListener("genui-removed", (e) => {
      const { file } = JSON.parse(e.data);
      setViews((prev) => { const n = { ...prev }; delete n[file]; return n; });
    });
    return () => es.close();
  }, []);

  // Mic state from the extension
  useEffect(() => {
    if (!IN_VSCODE) return;
    const on = (e) => {
      const m = e.data;
      if (m && m.source === "live-ui-ext" && typeof m.voiceRunning === "boolean") setRunning(m.voiceRunning);
    };
    window.addEventListener("message", on);
    toExt("state");
    return () => window.removeEventListener("message", on);
  }, []);

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: MOTION_OFF ? "auto" : "smooth", block: "end" }); }, [items.length, interim]);

  // Every view changed since the conversation started (also ones made before this tab opened), newest first
  const visuals = useMemo(() => {
    if (!sessionAt) return [];
    return Object.values(views)
      .filter((v) => !QUIET.has(v.file) && v.mtimeMs >= sessionAt - 500)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .map((v) => v.file);
  }, [views, sessionAt]);
  const shown = picked && views[picked] ? picked : visuals[0];
  const view = shown && views[shown];
  const title = (f) => views[f]?.spec?.title || f.replace(/\.json$/, "");

  const micOn = running ?? !ended;
  const st = STATES[!micOn ? "off" : running && ended ? "starting" : state] || STATES.listening;
  const busy = tasks.filter((t) => t.status === "running" || t.status === "queued");

  return (
    <MotionConfig reducedMotion="user" {...(MOTION_OFF ? { transition: { duration: 0, delay: 0 } } : {})}>
      <div className="flex h-screen flex-col bg-background text-sm">
        {/* top bar */}
        <header className="flex items-center gap-2 border-b bg-card/80 px-3 py-2 backdrop-blur">
          {IN_VSCODE ? (
            <button onClick={() => toExt(micOn ? "voiceOff" : "voiceOn")}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${micOn ? "bg-primary text-primary-foreground" : "border hover:bg-accent"}`}>
              {micOn ? "■ Stop" : "● Talk"}
            </button>
          ) : null}
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={`inline-block size-2 rounded-full ${st.dot}`} />
            {st.label}
          </span>
          <AnimatePresence>
            {busy.length > 0 && (
              <motion.span initial={{ opacity: 0, x: 6 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }}
                title={busy.map((t) => t.task).join("\n")}
                className="ml-auto truncate rounded-full bg-sky-500/10 px-2 py-0.5 text-xs text-sky-700 dark:text-sky-300">
                working on {busy.length === 1 ? "1 thing" : `${busy.length} things`}
              </motion.span>
            )}
          </AnimatePresence>
        </header>

        {attached && (
          <div className="truncate border-b bg-violet-500/10 px-3 py-1 text-xs text-violet-800 dark:text-violet-200" title={attached.id}>
            Continuing: {attached.title}
          </div>
        )}

        {/* the visual */}
        <section className={`${big ? "flex-1" : "max-h-[55vh]"} flex flex-col border-b`}>
          <div className="flex items-center gap-1 overflow-x-auto px-3 pt-2 pb-1">
            {visuals.length === 0 && <span className="text-xs text-muted-foreground">Visuals from this conversation appear here.</span>}
            {visuals.map((f) => (
              <button key={f} onClick={() => setPicked(f === visuals[0] ? null : f)}
                className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs ${f === shown ? "bg-primary text-primary-foreground" : "hover:bg-accent text-muted-foreground"}`}>
                {title(f)}
              </button>
            ))}
            {visuals.length > 0 && (
              <button onClick={() => setBig((b) => !b)} className="ml-auto shrink-0 text-xs text-muted-foreground underline">
                {big ? "show talk" : "expand"}
              </button>
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
            <AnimatePresence mode="wait">
              {view && (
                <motion.div key={shown} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.25, ease: EASE }} className="origin-top">
                  <View view={view} />
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </section>

        {/* the conversation */}
        {!big && (
          <section className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
            {items.length === 0 && !interim && (
              <div className="mt-6 text-center text-xs text-muted-foreground">
                {micOn ? "Say something. The conversation shows here." : IN_VSCODE ? "Press Talk to start." : "Start the voice bot to see the conversation here."}
              </div>
            )}
            <div className="flex flex-col gap-2">
              <AnimatePresence initial={false}>
                {items.map((x, i) => x.kind === "visual" ? (
                  <motion.button key={`v${i}`} layout initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }}
                    onClick={() => setPicked(x.file === visuals[0] ? null : x.file)}
                    className="self-start rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground hover:bg-accent">
                    ▣ {views[x.file] ? title(x.file) : x.file} on screen
                  </motion.button>
                ) : (
                  <motion.div key={`m${i}`} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.22, ease: EASE }}
                    className={`max-w-[88%] rounded-2xl px-3 py-1.5 leading-snug ${x.kind === "user" ? "self-end bg-primary text-primary-foreground" : "self-start bg-muted"}`}>
                    {x.text}
                  </motion.div>
                ))}
              </AnimatePresence>
              {interim && (
                <div className="max-w-[88%] self-end rounded-2xl border border-dashed px-3 py-1.5 italic text-muted-foreground">{interim}…</div>
              )}
              <div ref={bottom} />
            </div>
          </section>
        )}
      </div>
    </MotionConfig>
  );
}

createRoot(document.getElementById("root")).render(<App />);
