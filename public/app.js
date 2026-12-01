// Live UI client: renders a JSON view spec and updates it in place.
// Components keep stable ids; only components whose JSON changed are rebuilt (and flash).

const views = new Map();      // file -> { spec, mtimeMs }
const nodeCache = new Map();  // file -> Map(id -> { key, node })
let current = null;           // file on screen
let followLatest = true;

const $ = (sel) => document.querySelector(sel);
if (window.mermaid) mermaid.initialize({ startOnLoad: false, theme: "neutral", securityLevel: "strict" });

// Agent text is escaped, then a tiny Markdown subset is applied.
function rich(s) {
  const esc = String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`(.+?)`/g, "<code>$1</code>").replace(/\n/g, "<br>");
}

function ownKey(comp) {
  const { children, ...rest } = comp;
  return JSON.stringify(rest);
}

let mermaidSeq = 0;
function build(comp) {
  const el = document.createElement("div");
  switch (comp.type) {
    case "heading": el.className = "c-heading"; el.innerHTML = rich(comp.text); break;
    case "subheading": el.className = "c-subheading"; el.innerHTML = rich(comp.text); break;
    case "text": el.className = "c-text"; el.innerHTML = rich(comp.text); break;
    case "card": {
      el.className = `c-card ${comp.tone || ""}`;
      el.innerHTML = (comp.title ? `<div class="title">${rich(comp.title)}</div>` : "") +
        (comp.body ? `<div class="body">${rich(comp.body)}</div>` : "");
      if (comp.chips?.length) {
        const chips = document.createElement("div");
        chips.className = "chips";
        for (const c of comp.chips) {
          const chip = document.createElement("span");
          chip.className = `chip ${c.style || ""}`;
          chip.textContent = c.text;
          chips.appendChild(chip);
        }
        el.appendChild(chips);
      }
      break;
    }
    case "diagram": {
      el.className = "c-diagram";
      const id = `m${++mermaidSeq}`;
      mermaid.render(id, comp.mermaid).then(({ svg }) => { el.innerHTML = svg; })
        .catch((e) => { el.textContent = `Diagram error: ${e.message || e}`; });
      break;
    }
    case "chart": {
      el.className = "c-chart";
      vegaEmbed(el, comp.spec, { actions: false }).catch((e) => { el.textContent = `Chart error: ${e.message}`; });
      break;
    }
    case "table": {
      el.className = "c-table";
      const head = (comp.columns || []).map((c) => `<th>${rich(c)}</th>`).join("");
      const body = (comp.rows || []).map((r) => `<tr>${r.map((v) => `<td>${rich(v)}</td>`).join("")}</tr>`).join("");
      el.innerHTML = `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
      break;
    }
    case "row": el.className = "c-row"; break;
    default: el.className = "c-card"; el.textContent = `Unknown component type: ${comp.type}`;
  }
  return el;
}

// Render a list of components, reusing cached nodes whose JSON hasn't changed.
function renderList(list, cache, used, firstPaint) {
  const out = [];
  for (const comp of list || []) {
    const id = comp.id || `${comp.type}-${out.length}`;
    used.add(id);
    const key = ownKey(comp);
    let entry = cache.get(id);
    if (comp.type === "row") {
      if (!entry || entry.key !== key) { entry = { key, node: build(comp) }; cache.set(id, entry); }
      entry.node.replaceChildren(...renderList(comp.children, cache, used, firstPaint));
    } else if (!entry || entry.key !== key) {
      entry = { key, node: build(comp) };
      cache.set(id, entry);
      if (!firstPaint) entry.node.classList.add("flash");
    }
    out.push(entry.node);
  }
  return out;
}

function show(file) {
  current = file;
  const v = views.get(file);
  const main = $("#view");
  if (!v) { main.innerHTML = `<div class="empty">No views yet. Write a JSON file into views/.</div>`; return; }
  const cache = nodeCache.get(file) || new Map();
  const firstPaint = !nodeCache.has(file);
  nodeCache.set(file, cache);
  const used = new Set();
  main.replaceChildren(...renderList(v.spec.components, cache, used, firstPaint));
  for (const id of [...cache.keys()]) if (!used.has(id)) cache.delete(id);
  document.title = `${v.spec.title || file} · Live UI`;
  renderTabs();
}

function renderTabs() {
  const tabs = $("#tabs");
  tabs.replaceChildren(...[...views.keys()].map((file) => {
    const b = document.createElement("button");
    b.textContent = views.get(file).spec.title || file.replace(/\.json$/, "");
    if (file === current) b.className = "active";
    b.onclick = () => { followLatest = false; show(file); };
    return b;
  }));
}

const es = new EventSource("/events");
es.onopen = () => { $("#status").textContent = "live"; };
es.onerror = () => { $("#status").textContent = "reconnecting…"; };
es.addEventListener("view", (e) => {
  const v = JSON.parse(e.data);
  views.set(v.file, v);
  $("#error").hidden = true;
  const lag = Date.now() - Math.round(v.mtimeMs);
  if (!v.initial) $("#status").textContent = `live · ${v.file} updated ${lag} ms after write`;
  if (!current || (!v.initial && followLatest) || v.file === current) show(v.file);
  else renderTabs();
});
es.addEventListener("removed", (e) => {
  const { file } = JSON.parse(e.data);
  views.delete(file); nodeCache.delete(file);
  if (current === file) show([...views.keys()][0] || null); else renderTabs();
});
es.addEventListener("view-error", (e) => {
  if (!e.data) return;
  const { file, message } = JSON.parse(e.data);
  const box = $("#error");
  box.textContent = `${file}: ${message} (last good version still shown)`;
  box.hidden = false;
});
show(null);
