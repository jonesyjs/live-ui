import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { motion, AnimatePresence, MotionConfig, LayoutGroup } from "motion/react";
import { View, EASE, MOTION_OFF } from "./view.jsx";
import "./index.css";

function App() {
  const [views, setViews] = useState({});
  const [current, setCurrent] = useState(null);
  const [status, setStatus] = useState("connecting…");
  const [error, setError] = useState(null);
  const follow = useRef(true);

  useEffect(() => {
    const es = new EventSource("/genui-events");
    es.onopen = () => setStatus("live");
    es.onerror = () => setStatus("reconnecting…");
    es.addEventListener("genui", (e) => {
      const v = JSON.parse(e.data);
      setViews((prev) => ({ ...prev, [v.file]: v }));
      setError(null);
      if (!v.initial) {
        setStatus(`live · ${v.file} updated ${Date.now() - Math.round(v.mtimeMs)} ms after write`);
        // Views can opt out of grabbing the screen (e.g. Opus's background status): "follow": false
        if (follow.current && v.spec?.follow !== false) setCurrent(v.file);
      } else {
        setCurrent((c) => c || v.file);
      }
    });
    es.addEventListener("genui-error", (e) => {
      const { file, message } = JSON.parse(e.data);
      setError(`${file}: ${message} (last good version still shown)`);
    });
    es.addEventListener("genui-removed", (e) => {
      const { file } = JSON.parse(e.data);
      setViews((prev) => { const n = { ...prev }; delete n[file]; return n; });
    });
    return () => es.close();
  }, []);

  const files = Object.keys(views).sort((a, b) => (views[b].mtimeMs || 0) - (views[a].mtimeMs || 0));
  const view = current && views[current];

  return (
    <MotionConfig reducedMotion="user" {...(MOTION_OFF ? { transition: { duration: 0, delay: 0 } } : {})}>
      <div className="min-h-screen">
        <header className="sticky top-0 z-10 flex flex-wrap items-center gap-1 border-b bg-card/80 px-5 py-2 backdrop-blur">
          <span className="mr-3 font-semibold">Live screen</span>
          <LayoutGroup id="tabs">
            <AnimatePresence initial={false}>
              {files.map((f) => (
                <motion.button key={f} layout
                  initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }}
                  transition={{ duration: 0.25, ease: EASE }}
                  onClick={() => { follow.current = false; setCurrent(f); }}
                  className={`relative rounded-full px-3 py-0.5 text-sm ${f === current ? "text-primary-foreground" : "hover:bg-accent"}`}>
                  {f === current && (
                    <motion.span layoutId="active-tab" className="absolute inset-0 rounded-full bg-primary"
                      transition={{ type: "spring", stiffness: 420, damping: 34 }} />
                  )}
                  <span className="relative">{views[f].spec?.title || f.replace(/\.json$/, "")}</span>
                </motion.button>
              ))}
            </AnimatePresence>
          </LayoutGroup>
          {!follow.current && (
            <button onClick={() => { follow.current = true; files[0] && setCurrent(files[0]); }} className="ml-2 text-xs underline">follow Claude</button>
          )}
          <span className="ml-auto text-xs text-muted-foreground">{status}</span>
        </header>
        <AnimatePresence>
          {error && (
            <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
              className="mx-5 mt-3 rounded-lg bg-red-50 px-4 py-2 text-sm text-red-800">{error}</motion.div>
          )}
        </AnimatePresence>
        <main className="mx-auto max-w-6xl p-5">
          <AnimatePresence mode="wait">
            {view ? (
              <motion.div key={current}
                initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.3, ease: EASE }}>
                <View view={view} />
              </motion.div>
            ) : (
              <motion.div key="empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                className="p-16 text-center text-muted-foreground">
                Nothing on screen yet. Ask Claude to show you something.
              </motion.div>
            )}
          </AnimatePresence>
        </main>
      </div>
    </MotionConfig>
  );
}

createRoot(document.getElementById("root")).render(<App />);
