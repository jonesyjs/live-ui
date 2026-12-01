import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Excalidraw, convertToExcalidrawElements } from "@excalidraw/excalidraw";
import { parseMermaidToExcalidraw } from "@excalidraw/mermaid-to-excalidraw";
import "@excalidraw/excalidraw/index.css";

// Defaults that give a clean, Miro-like look instead of the hand-drawn one.
const CLEAN = { roughness: 0, fontFamily: 2, strokeWidth: 1, fillStyle: "solid" };

function withDefaults(skel) {
  const out = { ...CLEAN, ...skel };
  if (out.type === "rectangle" && out.roundness === undefined) out.roundness = { type: 3 };
  if (out.label) out.label = { fontFamily: 2, fontSize: 16, ...out.label };
  return out;
}

// Turn a canvas file ({ title, elements, mermaid }) into full Excalidraw elements,
// all tagged as agent-owned so the next update can replace them.
async function buildScene(file, spec, elementsIn) {
  const skeletons = (elementsIn || spec.elements || []).map(withDefaults);
  for (const block of spec.mermaid || []) {
    try {
      const { elements } = await parseMermaidToExcalidraw(block.source, { themeVariables: { fontSize: "16px" } });
      for (const el of elements) {
        skeletons.push(withDefaults({ ...el, x: (el.x || 0) + (block.x || 0), y: (el.y || 0) + (block.y || 0) }));
      }
    } catch (err) {
      skeletons.push(withDefaults({ type: "text", x: block.x || 0, y: block.y || 0, text: `Mermaid error: ${err.message}`, strokeColor: "#b00020" }));
    }
  }
  const elements = convertToExcalidrawElements(skeletons, { regenerateIds: false });
  return elements.map((el) => ({ ...el, customData: { ...(el.customData || {}), agent: true, file } }));
}

function App() {
  const [api, setApi] = useState(null);
  const [files, setFiles] = useState([]);
  const [current, setCurrent] = useState(null);
  const [status, setStatus] = useState("connecting…");
  const specs = useRef(new Map());
  const currentRef = useRef(null);
  const firstPaint = useRef(new Set());
  const saveTimer = useRef(null);
  const applying = useRef(false);
  const lastAgent = useRef(new Map()); // file -> Map(id -> {x, y}) as the agent last wrote them
  const saved = useRef(new Map());     // file -> Map(id -> {x, y}) from canvas-state (survives reloads)

  async function loadSaved(file) {
    if (saved.current.has(file)) return;
    let map = new Map();
    try {
      const r = await fetch(`/canvas-state?file=${encodeURIComponent(file)}`);
      if (r.ok) map = new Map((await r.json()).elements.map((e) => [e.id, { x: e.x, y: e.y }]));
    } catch {}
    saved.current.set(file, map);
  }

  // Keep Simon's moves: a box he dragged stays where he put it, unless the agent moved it too.
  function mergePositions(file, spec) {
    const onCanvas = currentRef.current === file
      ? new Map(api.getSceneElements().map((e) => [e.id, e]))
      : new Map();
    const prev = lastAgent.current.get(file);
    const savedPos = saved.current.get(file) || new Map();
    const next = new Map();
    const elements = (spec.elements || []).map((s) => {
      if (!s.id || s.type === "arrow") return s;
      next.set(s.id, { x: s.x, y: s.y });
      if (!prev) {
        const sp = savedPos.get(s.id);
        return sp ? { ...s, x: sp.x, y: sp.y } : s;
      }
      const base = prev.get(s.id), cur = onCanvas.get(s.id);
      const simonMoved = cur && base && (Math.abs(cur.x - base.x) > 0.5 || Math.abs(cur.y - base.y) > 0.5);
      const agentMoved = base && (s.x !== base.x || s.y !== base.y);
      return simonMoved && !agentMoved ? { ...s, x: cur.x, y: cur.y } : s;
    });
    lastAgent.current.set(file, next);
    return elements;
  }

  async function apply(file) {
    if (!api || !specs.current.has(file)) return;
    const spec = specs.current.get(file);
    await loadSaved(file);
    const agent = await buildScene(file, spec, mergePositions(file, spec));
    // Keep anything Simon drew by hand on this canvas; replace only the agent's elements.
    const mine = currentRef.current === file
      ? api.getSceneElements().filter((el) => !el.customData?.agent)
      : [];
    applying.current = true;
    api.updateScene({ elements: [...mine, ...agent] });
    applying.current = false;
    if (!firstPaint.current.has(file)) {
      firstPaint.current.add(file);
      api.scrollToContent(agent, { fitToContent: true });
    }
    document.title = `${spec.title || file} · Live canvas`;
  }

  function switchTo(file) {
    currentRef.current = file;
    setCurrent(file);
  }

  useEffect(() => { if (current) apply(current); }, [current, api]);

  useEffect(() => {
    const es = new EventSource("/canvas-events");
    es.onopen = () => setStatus("live");
    es.onerror = () => setStatus("reconnecting…");
    es.addEventListener("canvas", (e) => {
      const v = JSON.parse(e.data);
      specs.current.set(v.file, v.spec);
      setFiles([...specs.current.keys()].sort());
      if (!v.initial) setStatus(`live · ${v.file} updated ${Date.now() - Math.round(v.mtimeMs)} ms after write`);
      if (!currentRef.current) switchTo(v.file);
      else if (v.file === currentRef.current) apply(v.file);
      else if (!v.initial) switchTo(v.file);
    });
    es.addEventListener("canvas-error", (e) => {
      const { file, message } = JSON.parse(e.data);
      setStatus(`${file}: ${message} (last good version still shown)`);
    });
    es.addEventListener("canvas-removed", (e) => {
      const { file } = JSON.parse(e.data);
      specs.current.delete(file);
      setFiles([...specs.current.keys()].sort());
    });
    return () => es.close();
  }, [api]);

  // Autosave the whole canvas (Simon's edits included) so Claude can read it back.
  function onChange(elements) {
    if (applying.current || !currentRef.current) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      fetch(`/canvas-save?file=${encodeURIComponent(currentRef.current)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ savedAt: new Date().toISOString(), elements: elements.filter((el) => !el.isDeleted) }),
      }).catch(() => {});
    }, 800);
  }

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 12px", borderBottom: "1px solid #e4e4e4", background: "#fff" }}>
        <b>Live canvas</b>
        {files.map((f) => (
          <button key={f} onClick={() => switchTo(f)}
            style={{ border: "1px solid #ddd", borderRadius: 999, padding: "2px 10px", cursor: "pointer",
              background: f === current ? "#1a1a1a" : "#fff", color: f === current ? "#fff" : "#1a1a1a" }}>
            {(specs.current.get(f)?.title) || f}
          </button>
        ))}
        <span style={{ marginLeft: "auto", color: "#595959", fontSize: 12 }}>{status}</span>
      </div>
      <div style={{ flex: 1 }}>
        <Excalidraw excalidrawAPI={setApi} onChange={onChange}
          initialData={{ appState: { viewBackgroundColor: "#f7f7f7", currentItemRoughness: 0, currentItemFontFamily: 2 } }} />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
