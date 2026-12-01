import React, { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, Handle, Position,
  applyNodeChanges, useReactFlow, MarkerType,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

// Reads the same canvas/<name>.json the Excalidraw page reads (Excalidraw skeletons)
// and turns it into React Flow nodes and edges. One model, two views.

const SIDES = [
  ["t", Position.Top], ["r", Position.Right], ["b", Position.Bottom], ["l", Position.Left],
];

function Handles() {
  return SIDES.flatMap(([k, pos]) => [
    <Handle key={`${k}s`} id={`${k}s`} type="source" position={pos} style={{ opacity: 0 }} />,
    <Handle key={`${k}t`} id={`${k}t`} type="target" position={pos} style={{ opacity: 0 }} />,
  ]);
}

const box = (d, extra = {}) => ({
  width: d.width, height: d.height, background: d.bg, borderRadius: 10,
  display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center",
  padding: 8, boxSizing: "border-box", fontSize: d.fontSize || 15, color: "#1a1a1a",
  border: d.stroke ? `${d.strokeWidth || 1}px solid ${d.stroke}` : "none", ...extra,
});

function StepNode({ data }) { return <div style={box(data, { boxShadow: "0 1px 2px rgba(0,0,0,.08)" })}><Handles />{data.label}</div>; }
function HeaderNode({ data }) { return <div style={box(data, { fontWeight: 700, fontSize: 20 })}>{data.label}</div>; }
function TagNode({ data }) { return <div style={box(data, { borderRadius: 999, fontWeight: 700, fontSize: 12, color: "#2e2470", padding: "0 8px" })}>{data.label}</div>; }
function LaneNode({ data }) { return <div style={{ width: data.width, height: data.height, background: data.bg, borderRadius: 12 }} />; }
function TextNode({ data }) {
  return <div style={{ fontSize: data.fontSize || 16, color: data.color || "#1a1a1a", whiteSpace: "pre", fontWeight: (data.fontSize || 16) >= 28 ? 700 : 400 }}>{data.label}</div>;
}
function GateNode({ data }) {
  const s = Math.min(data.width, data.height) * 0.72;
  return (
    <div style={{ width: data.width, height: data.height, position: "relative", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <Handles />
      <div style={{ position: "absolute", width: s, height: s, background: data.bg, transform: "rotate(45deg)", borderRadius: 8,
        border: data.stroke ? `${data.strokeWidth || 1}px solid ${data.stroke}` : "none" }} />
      <div style={{ position: "relative", fontSize: 13, fontWeight: 700, textAlign: "center", maxWidth: s * 1.1 }}>{data.label}</div>
    </div>
  );
}
function GroupNode({ data }) {
  return <div style={{ width: data.width, height: data.height, borderRadius: 16, border: `2px dashed ${data.stroke || "#8f7fe8"}`, background: "rgba(222,218,255,0.18)" }} />;
}
const nodeTypes = { step: StepNode, header: HeaderNode, tag: TagNode, lane: LaneNode, text: TextNode, gate: GateNode, group: GroupNode };

function kindOf(el) {
  if (el.type === "text") return "text";
  if (el.id.startsWith("group-")) return "group";
  if (el.type === "diamond") return "gate";
  if (el.id.startsWith("lane")) return "lane";
  if (el.id.startsWith("tag-")) return "tag";
  if (/^ph\d/.test(el.id)) return "header";
  return "step";
}

function toNodes(spec) {
  const nodes = [];
  for (const el of spec.elements || []) {
    if (el.type === "arrow") continue;
    const kind = kindOf(el);
    const data = {
      label: el.type === "text" ? el.text : el.label?.text || "",
      width: el.width, height: el.height,
      bg: el.backgroundColor && el.backgroundColor !== "transparent" ? el.backgroundColor : "#ffffff",
      stroke: el.strokeColor && el.strokeColor !== "transparent" ? el.strokeColor : null,
      strokeWidth: el.strokeWidth, fontSize: el.type === "text" ? el.fontSize : el.label?.fontSize,
      color: el.strokeColor,
    };
    nodes.push({
      id: el.id, type: kind, position: { x: el.x, y: el.y }, data,
      draggable: kind !== "lane" && kind !== "group", selectable: kind !== "lane" && kind !== "group",
      zIndex: kind === "lane" ? -1 : kind === "group" ? 0 : kind === "tag" ? 2 : 1,
    });
  }
  return nodes;
}

function toEdges(spec, posOf) {
  const sizes = new Map((spec.elements || []).map((e) => [e.id, e]));
  return (spec.elements || []).filter((e) => e.type === "arrow" && e.start?.id && e.end?.id).map((e) => {
    const a = sizes.get(e.start.id), b = sizes.get(e.end.id);
    const pa = posOf(e.start.id) || a, pb = posOf(e.end.id) || b;
    let sh = "rs", th = "lt";
    if (a && b) {
      const dx = (pb.x + b.width / 2) - (pa.x + a.width / 2);
      const dy = (pb.y + b.height / 2) - (pa.y + a.height / 2);
      if (Math.abs(dx) < Math.max(a.width, b.width) * 0.6) { sh = dy > 0 ? "bs" : "ts"; th = dy > 0 ? "tt" : "bt"; }
      else if (dx < 0) { sh = "ls"; th = "rt"; }
    }
    // Optional hints in the file win: "startSide"/"endSide" = t | r | b | l.
    if (e.startSide) sh = `${e.startSide}s`;
    if (e.endSide) th = `${e.endSide}t`;
    return {
      id: e.id, source: e.start.id, target: e.end.id, sourceHandle: sh, targetHandle: th,
      type: "smoothstep", label: e.label?.text,
      style: { stroke: "#313131", strokeWidth: 1.5, strokeDasharray: e.strokeStyle === "dashed" ? "6 4" : undefined },
      markerEnd: { type: MarkerType.ArrowClosed, color: "#313131", width: 16, height: 16 },
      labelStyle: { fontSize: 12 }, labelBgStyle: { fill: "#ffffff" }, labelBgPadding: [4, 2],
    };
  });
}

function Board() {
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [files, setFiles] = useState([]);
  const [current, setCurrent] = useState(null);
  const [status, setStatus] = useState("connecting…");
  const specs = useRef(new Map());
  const currentRef = useRef(null);
  const userPos = useRef(new Map());   // file -> Map(id -> {x, y}) positions Simon dragged
  const agentPos = useRef(new Map());  // file -> Map(id -> {x, y}) positions in the agent's last version
  const fitted = useRef(new Set());
  const { fitView } = useReactFlow();

  const render = useCallback((file) => {
    const spec = specs.current.get(file);
    if (!spec) return;
    const mine = userPos.current.get(file) || new Map();
    const last = agentPos.current.get(file) || new Map();
    const fresh = toNodes(spec);
    const nextAgent = new Map();
    for (const n of fresh) {
      nextAgent.set(n.id, { ...n.position });
      const prev = last.get(n.id);
      const moved = prev && (prev.x !== n.position.x || prev.y !== n.position.y);
      // Keep Simon's drag unless the agent deliberately moved this node since.
      if (mine.has(n.id) && !moved) n.position = mine.get(n.id);
      else mine.delete(n.id);
    }
    agentPos.current.set(file, nextAgent);
    userPos.current.set(file, mine);
    const posMap = new Map(fresh.map((n) => [n.id, n.position]));
    setNodes(fresh);
    setEdges(toEdges(spec, (id) => posMap.get(id)));
    document.title = `${spec.title || file} · Live flow`;
    if (!fitted.current.has(file)) { fitted.current.add(file); setTimeout(() => fitView({ padding: 0.05 }), 50); }
  }, [fitView]);

  const switchTo = (file) => { currentRef.current = file; setCurrent(file); render(file); };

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
      else if (v.file === currentRef.current) render(v.file);
    });
    es.addEventListener("canvas-error", (e) => {
      const { file, message } = JSON.parse(e.data);
      setStatus(`${file}: ${message} (last good version still shown)`);
    });
    return () => es.close();
  }, [render]);

  const onNodesChange = useCallback((changes) => setNodes((ns) => applyNodeChanges(changes, ns)), []);

  // Remember Simon's drags and save them so Claude can read them back.
  const onNodeDragStop = useCallback((_, node, dragged) => {
    const file = currentRef.current;
    if (!file) return;
    const mine = userPos.current.get(file) || new Map();
    for (const n of dragged || [node]) mine.set(n.id, { ...n.position });
    userPos.current.set(file, mine);
    const spec = specs.current.get(file);
    if (spec) setEdges(toEdges(spec, (id) => mine.get(id) || agentPos.current.get(file)?.get(id)));
    fetch(`/canvas-save?file=${encodeURIComponent(file.replace(/\.json$/, ".flow.json"))}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ savedAt: new Date().toISOString(), moved: Object.fromEntries(mine) }),
    }).catch(() => {});
  }, []);

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 12px", borderBottom: "1px solid #e4e4e4", background: "#fff" }}>
        <b>Live flow</b>
        {files.map((f) => (
          <button key={f} onClick={() => switchTo(f)}
            style={{ border: "1px solid #ddd", borderRadius: 999, padding: "2px 10px", cursor: "pointer",
              background: f === current ? "#1a1a1a" : "#fff", color: f === current ? "#fff" : "#1a1a1a" }}>
            {specs.current.get(f)?.title || f}
          </button>
        ))}
        <span style={{ marginLeft: "auto", color: "#595959", fontSize: 12 }}>{status}</span>
      </div>
      <div style={{ flex: 1 }}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange}
          onNodeDragStop={onNodeDragStop} minZoom={0.05} maxZoom={3} fitView proOptions={{ hideAttribution: false }}>
          <Background color="#d9d9d9" gap={24} />
          <Controls />
          <MiniMap pannable zoomable nodeColor={(n) => n.data?.bg || "#ddd"} />
        </ReactFlow>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<ReactFlowProvider><Board /></ReactFlowProvider>);
