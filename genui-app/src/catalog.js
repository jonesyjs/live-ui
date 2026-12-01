// The component catalog: everything Claude is allowed to put on the screen.
// shadcn/ui standard components + two custom ones for files.
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { shadcnComponentDefinitions as shadcn } from "@json-render/shadcn/catalog";
import { z } from "zod";

const fileNode = z.object({
  name: z.string(),
  path: z.string(),
  kind: z.enum(["folder", "file"]),
  size: z.string().nullable(),
  modified: z.string().nullable(),
  children: z.array(z.any()).nullable(),
});

export const catalog = defineCatalog(schema, {
  components: {
    ...shadcn,
    FileTree: {
      props: z.object({
        title: z.string().nullable(),
        root: fileNode,
        expandedDepth: z.number().nullable(),
      }),
      description:
        "Interactive folder and file hierarchy. Folders expand and collapse on click; clicking a file or folder selects it, and Claude sees the selection. Use for any 'show me the files / what's in this folder' request.",
    },
    Steps: {
      props: z.object({
        items: z.array(z.object({
          title: z.string(),
          detail: z.string().nullable(),
          status: z.enum(["done", "current", "todo", "blocked"]).nullable(),
        })),
      }),
      description: "Numbered steps for a sequence or process the reader follows in order (how-to, phases, pipeline). Optional status per step.",
    },
    Timeline: {
      props: z.object({
        items: z.array(z.object({ date: z.string(), title: z.string(), detail: z.string().nullable() })),
      }),
      description: "Events in time order (what happened when, history, log of sessions, roadmap with dates).",
    },
    Metric: {
      props: z.object({
        label: z.string(),
        value: z.string(),
        hint: z.string().nullable(),
        tone: z.enum(["neutral", "good", "warn", "bad"]).nullable(),
      }),
      description: "One key number or fact, big and scannable (counts, totals, status at a glance). Put 2-4 in a Grid.",
    },
    Checklist: {
      props: z.object({
        title: z.string().nullable(),
        items: z.array(z.object({ text: z.string(), done: z.boolean() })),
      }),
      description: "Tasks or criteria with done / not done (definition of done, next steps, to-dos).",
    },
    Diagram: {
      props: z.object({ mermaid: z.string(), caption: z.string().nullable() }),
      description: "A Mermaid diagram (flowchart LR/TD, mindmap, sequence) for flows with branches, dependencies or structure that a list can't show.",
    },
    Prose: {
      props: z.object({ markdown: z.string() }),
      description: "Readable text that must stay as text: short paragraphs, bullet lists, **bold**, `code`, links. Use sparingly, for argument or nuance.",
    },
    FilePreview: {
      props: z.object({
        path: z.string(),
        content: z.string(),
        language: z.string().nullable(),
        truncated: z.boolean().nullable(),
      }),
      description: "Shows the text content of one file with its path. Use after reading a file.",
    },
  },
  actions: {
    select: { description: "Tell Claude the user selected something. Params: { kind, path, label }." },
  },
});
