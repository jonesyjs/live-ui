import React, { useEffect, useRef, useState } from "react";
import mermaid from "mermaid";
import { motion, AnimatePresence } from "motion/react";
import { defineRegistry } from "@json-render/react";
import { shadcnComponents } from "@json-render/shadcn";
import { catalog } from "./catalog.js";

// Report a selection to the live-ui server, so Claude can read it with screen().
export function reportSelection(detail) {
  fetch("/ui-event", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "select", at: new Date().toISOString(), ...detail }),
  }).catch(() => {});
}

// ---- motion: every generated element animates in, in order, and glides when the layout changes ----
const EASE = [0.22, 1, 0.36, 1];
let order = 0;
export function resetStagger() { order = 0; }
function nextDelay() { return Math.min(order++, 14) * 0.045; }

// Overlays portal to the document body; wrapping them would break that, so they animate via tw-animate-css instead.
const NO_WRAP = new Set(["Dialog", "Drawer", "Popover", "Tooltip", "DropdownMenu"]);

function animated(Comp) {
  return function Animated(args) {
    const [delay] = useState(nextDelay);
    return (
      <motion.div
        layout="position"
        initial={{ opacity: 0, y: 10, filter: "blur(4px)" }}
        animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
        transition={{ duration: 0.35, ease: EASE, delay, layout: { duration: 0.3, ease: EASE } }}
      >
        <Comp {...args} />
      </motion.div>
    );
  };
}

function TreeNode({ node, depth, openDepth, selected, onSelect }) {
  const isFolder = node.kind === "folder";
  const [open, setOpen] = useState(depth < openDepth);
  const kids = node.children || [];
  const isSel = selected === node.path;
  return (
    <div>
      <button
        type="button"
        onClick={() => { if (isFolder) setOpen(!open); onSelect(node); }}
        className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm transition-colors hover:bg-accent ${isSel ? "bg-accent font-medium" : ""}`}
        style={{ paddingLeft: 8 + depth * 18 }}
      >
        <motion.span className="w-4 text-muted-foreground" animate={{ rotate: isFolder && open ? 90 : 0 }} transition={{ duration: 0.2 }}>
          {isFolder ? "▸" : ""}
        </motion.span>
        <span>{isFolder ? "📁" : "📄"}</span>
        <span className="flex-1 truncate">{node.name}</span>
        {isFolder && kids.length > 0 && <span className="text-xs text-muted-foreground">{kids.length}</span>}
        {!isFolder && node.size && <span className="text-xs text-muted-foreground">{node.size}</span>}
        {node.modified && <span className="hidden w-24 text-right text-xs text-muted-foreground md:inline">{node.modified}</span>}
      </button>
      <AnimatePresence initial={false}>
        {isFolder && open && kids.length > 0 && (
          <motion.div
            key="kids"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.25, ease: EASE }}
            style={{ overflow: "hidden" }}
          >
            {kids.map((k, i) => (
              <motion.div key={k.path} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.2, delay: Math.min(i, 12) * 0.02 }}>
                <TreeNode node={k} depth={depth + 1} openDepth={openDepth} selected={selected} onSelect={onSelect} />
              </motion.div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

mermaid.initialize({ startOnLoad: false, theme: "neutral", securityLevel: "strict", fontFamily: "inherit" });
let mermaidSeq = 0;

// Minimal, safe Markdown: escape first, then paragraphs, bullets, numbered lists, headings, bold, code, links.
function inline(t) {
  return t
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/`(.+?)`/g, '<code class="rounded bg-muted px-1 py-0.5 text-[0.9em]">$1</code>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a class="underline underline-offset-2" href="$2" target="_blank" rel="noreferrer">$1</a>');
}
function mdToHtml(md) {
  const out = []; let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of String(md || "").split("\n")) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim()) { close(); continue; }
    if ((m = line.match(/^#{1,4}\s+(.*)/))) { close(); out.push(`<p class="mt-3 font-semibold">${inline(m[1])}</p>`); continue; }
    if ((m = line.match(/^\s*[-*]\s+(.*)/))) { if (list !== "ul") { close(); out.push('<ul class="ml-5 list-disc space-y-1">'); list = "ul"; } out.push(`<li>${inline(m[1])}</li>`); continue; }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== "ol") { close(); out.push('<ol class="ml-5 list-decimal space-y-1">'); list = "ol"; } out.push(`<li>${inline(m[1])}</li>`); continue; }
    close(); out.push(`<p>${inline(line)}</p>`);
  }
  close();
  return out.join("");
}

const STATUS = {
  done: { dot: "bg-emerald-500 text-white", label: "Done" },
  current: { dot: "bg-primary text-primary-foreground", label: "Now" },
  todo: { dot: "bg-muted text-muted-foreground", label: "" },
  blocked: { dot: "bg-red-500 text-white", label: "Blocked" },
};
const TONE = { good: "text-emerald-600", warn: "text-amber-600", bad: "text-red-600", neutral: "text-foreground" };

function MermaidView({ source, caption }) {
  const ref = useRef(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    let alive = true;
    mermaid.render(`mmd-${++mermaidSeq}`, source)
      .then(({ svg }) => { if (alive && ref.current) { ref.current.innerHTML = svg; setErr(null); } })
      .catch((e) => alive && setErr(String(e.message || e)));
    return () => { alive = false; };
  }, [source]);
  return (
    <figure className="rounded-xl border bg-card p-4 shadow-sm">
      {err ? <div className="text-sm text-red-700">Diagram error: {err}</div> : <div ref={ref} className="flex justify-center overflow-x-auto [&_svg]:max-w-full" />}
      {caption && <figcaption className="mt-2 text-center text-xs text-muted-foreground">{caption}</figcaption>}
    </figure>
  );
}

const custom = {
  Steps: ({ props }) => (
    <ol className="relative space-y-4">
      {props.items.map((it, i) => {
        const st = STATUS[it.status || "todo"];
        return (
          <li key={i} className="relative flex gap-4">
            {i < props.items.length - 1 && <span className="absolute left-4 top-9 h-[calc(100%-1rem)] w-px bg-border" />}
            <span className={`z-[1] flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${st.dot}`}>
              {it.status === "done" ? "✓" : i + 1}
            </span>
            <div className="pt-1">
              <div className="flex items-center gap-2 font-medium">
                {it.title}
                {st.label && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-normal text-muted-foreground">{st.label}</span>}
              </div>
              {it.detail && <div className="mt-0.5 text-sm text-muted-foreground">{it.detail}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  ),
  Timeline: ({ props }) => (
    <div className="space-y-0">
      {props.items.map((it, i) => (
        <div key={i} className="grid grid-cols-[7.5rem_1rem_1fr] gap-3">
          <div className="pt-0.5 text-right text-xs font-medium text-muted-foreground">{it.date}</div>
          <div className="relative flex justify-center">
            <span className="mt-1.5 h-2.5 w-2.5 rounded-full bg-primary" />
            {i < props.items.length - 1 && <span className="absolute top-4 h-full w-px bg-border" />}
          </div>
          <div className="pb-5">
            <div className="font-medium">{it.title}</div>
            {it.detail && <div className="text-sm text-muted-foreground">{it.detail}</div>}
          </div>
        </div>
      ))}
    </div>
  ),
  Metric: ({ props }) => (
    <div className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{props.label}</div>
      <div className={`mt-1 text-2xl font-semibold ${TONE[props.tone || "neutral"]}`}>{props.value}</div>
      {props.hint && <div className="mt-1 text-xs text-muted-foreground">{props.hint}</div>}
    </div>
  ),
  Checklist: ({ props }) => (
    <div className="rounded-xl border bg-card p-4 shadow-sm">
      {props.title && <div className="mb-2 font-medium">{props.title}</div>}
      <ul className="space-y-1.5">
        {props.items.map((it, i) => (
          <li key={i} className="flex items-start gap-2 text-sm">
            <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${it.done ? "border-emerald-500 bg-emerald-500 text-white" : "border-input"}`}>{it.done ? "✓" : ""}</span>
            <span className={it.done ? "text-muted-foreground line-through decoration-muted-foreground/40" : ""}>{it.text}</span>
          </li>
        ))}
      </ul>
    </div>
  ),
  Diagram: ({ props }) => <MermaidView source={props.mermaid} caption={props.caption} />,
  Prose: ({ props }) => (
    <div className="max-w-prose space-y-2 text-[15px] leading-relaxed" dangerouslySetInnerHTML={{ __html: mdToHtml(props.markdown) }} />
  ),

  FileTree: ({ props }) => {
    const [selected, setSelected] = useState(null);
    const onSelect = (n) => { setSelected(n.path); reportSelection({ kind: n.kind, path: n.path, label: n.name }); };
    return (
      <div className="rounded-xl border bg-card p-3 shadow-sm">
        {props.title && <div className="mb-2 px-2 text-sm font-semibold">{props.title}</div>}
        <TreeNode node={props.root} depth={0} openDepth={props.expandedDepth ?? 1} selected={selected} onSelect={onSelect} />
      </div>
    );
  },
  FilePreview: ({ props }) => (
    <div className="rounded-xl border bg-card shadow-sm">
      <div className="flex items-center justify-between border-b px-4 py-2 text-xs text-muted-foreground">
        <span className="truncate">{props.path}</span>
        {props.truncated && <span>first part only</span>}
      </div>
      <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap p-4 text-sm leading-relaxed">{props.content}</pre>
    </div>
  ),
};

const all = { ...shadcnComponents, ...custom };
const wrapped = Object.fromEntries(
  Object.entries(all).map(([name, Comp]) => [name, NO_WRAP.has(name) ? Comp : animated(Comp)]),
);

export const { registry } = defineRegistry(catalog, {
  components: wrapped,
  actions: {
    select: async (params) => reportSelection(params || {}),
  },
});
