---
name: visualize-doc
description: Turn a document (usually a Markdown file in Simon's Google Drive) into the easiest-to-consume view on the live screen (http://localhost:5175), built from the shadcn/json-render catalog with show_view. Use whenever Simon asks to open, show, see, read or walk through a document or file that is mostly text, or asks "what's in this file" for a .md, .txt or similar doc. Not for code files, data the screen can't show, or diagrams that belong on the Excalidraw canvas.
---

# Visualize a document

Goal: the **easiest to consume** view of the document, not the prettiest. Simon should get the point in five seconds and find any detail in thirty.

The method comes from information design and from tools that do this well (visual-explainer, Napkin): **let the shape of the content pick the visual**, put the answer first, and keep detail one click away.

## Steps

1. **Read the whole file** (Read tool). Note its path and size. For files over ~400 lines, read the headings first, then the parts you need.
2. **Find its purpose.** In one sentence: what is this document for, and what would Simon want from it right now? (Status? A decision? The steps? What's open?) This becomes the subtitle.
3. **Pull out the top line.** 1-3 takeaways or key facts. These go at the top, as Metrics (if they are numbers or states) or one Alert (if one thing matters most, e.g. a blocker or deadline).
4. **Classify each section by its shape** and map it with `references/patterns.md`:
   sequence → Steps · events over time → Timeline · records with the same fields → Table (+ status) · 2-4 options → Grid of Cards · key numbers → Metrics · tasks/criteria → Checklist · flow with branches or dependencies → Diagram · nested structure → Diagram (mindmap) or Collapsible · definitions → Accordion · argument or nuance → Prose (short).
5. **Order the page**: header → takeaways → the sections Simon most likely needs → everything else in Collapsibles. Keep the document's own order inside each group.
6. **Write the spec** and call `show_view` with name `doc-<short-slug>` and `title` = the document name. Fix and retry if validation fails.
   **No `show_view` tool** (e.g. a headless `claude -p` run from the VS Code extension): give every element `"children": []` if it has none, save the spec to a temp file, validate it with `node ~/Desktop/small-apps/live-ui/genui-app/scripts/validate.mjs < /tmp/spec.json` (prints `{"ok":true}` or the issues), fix until ok, then write it to `~/Desktop/small-apps/live-ui/genui/doc-<short-slug>.json` (write a `.tmp` file and `mv` it into place, so the screen never reads half a file). The live screen picks it up within a second.
7. **Check coverage before you finish**: every section of the source appears somewhere (top, body or a Collapsible); counts match (e.g. 26 decisions in the file → 26 rows); nothing is invented.
8. **Say one line** about what's on screen ("It's up: 30 decisions, 13 still open, the Breakdown ones first.").

## Rules (what makes it easy to consume)

- **Answer first.** The first screen answers "what is this and what matters?" without scrolling.
- **One idea per block.** Short titles (≤ 8 words), one-line details. Rewrite long sentences into short ones; keep names, numbers, dates and IDs exact.
- **Never drop or invent content.** Shorten wording, not facts. If something doesn't fit a pattern, put it in a Collapsible as Prose.
- **≤ 7 items per visible group.** Longer lists go in a Table or behind a Collapsible.
- **Status is a Badge, consistently**: done/decided = `default`, open/in progress = `secondary`, blocked/risk = `destructive`, parked/n.a. = `outline`.
- **Tables for comparison, cards for a few, steps for order.** Don't put a sequence in a table or a 20-row record set in cards.
- **Collapse, don't delete.** Detail, history and long explanations go in `Collapsible` (closed by default).
- **No decoration**: no colours for their own sake, no images, no emoji in headings. Colour only carries status.
- **Plain English**, the document's own terms. Keep IDs (D-12, DQ-04) because Simon uses them.
- Link back: last element is a muted Text with the file path.

## Spec skeleton

```json
{
  "title": "decision-log.md",
  "root": "page",
  "elements": {
    "page": { "type": "Stack", "props": { "direction": "vertical", "gap": "lg" }, "children": ["h", "sub", "kpis", "s1", "more", "src"] },
    "h":    { "type": "Heading", "props": { "text": "Decision log", "level": "h1" }, "children": [] },
    "sub":  { "type": "Text", "props": { "text": "Every decision and open question for the content playbook.", "variant": "lead" }, "children": [] },
    "kpis": { "type": "Grid", "props": { "columns": 3, "gap": "md" }, "children": ["m1", "m2", "m3"] },
    "m1":   { "type": "Metric", "props": { "label": "Decisions", "value": "30", "hint": "D-01 to D-30", "tone": null }, "children": [] },
    "...":  "sections from references/patterns.md",
    "more": { "type": "Collapsible", "props": { "title": "Parked items", "defaultOpen": false }, "children": ["..."] },
    "src":  { "type": "Text", "props": { "text": "Source: 2 Workbench/Content Playbook/decision-log.md", "variant": "muted" }, "children": [] }
  }
}
```

Every element needs `"children": []` even when empty (`show_view` adds it if missing). Exact props for every component are in the SCREEN CATALOG in your instructions and in `references/patterns.md`.
