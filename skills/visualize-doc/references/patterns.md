# Patterns: content shape → view

Pick by the **shape** of the content, never by what looks nice. Exact props for each component follow the pattern list.

| Content shape (how to spot it) | Use | Notes |
|---|---|---|
| **Purpose / summary** (intro paragraph, "aim", TL;DR) | `Heading` h1 + `Text` lead | One sentence. Rewrite, don't paste. |
| **Key numbers or states** (counts, totals, %, "6 done, 2 open", deadlines) | 2-4 `Metric` in a `Grid` (columns 2-4) | `tone`: good / warn / bad only when it means something. |
| **The one thing that matters most** (blocker, deadline, decision needed) | `Alert` type warning/error/info | Max one per page. |
| **Sequence the reader follows** (numbered steps, phases, pipeline, how-to) | `Steps` | `status` per step if the doc tracks progress. |
| **Events over time** (log, history, dated entries, sessions) | `Timeline` | Newest first if it's a log; oldest first if it's a story. |
| **Records with the same fields** (decision log, question list, inventory, people, tasks with owner) | `Table` | Put a status column first or last; keep IDs. > 25 rows: split by status into Collapsibles. |
| **2-4 options or items to compare** | `Grid` of `Card` (title + description, Badge child) | 5+ items → `Table`. |
| **Tasks / criteria / definition of done** | `Checklist` | `done` from the doc (✅, [x], "Done"). |
| **Flow with branches, loops or dependencies** | `Diagram` (`flowchart LR`) | ≤ 15 nodes. Labels ≤ 4 words. |
| **Hierarchy / folder-like structure** | `Diagram` (`mindmap`) or nested `Collapsible` | Use FileTree only for real files. |
| **Definitions, FAQ, glossary** | `Accordion` | One item per term. |
| **Argument, nuance, rationale** (prose that loses meaning as bullets) | `Prose`, short | Usually inside a `Collapsible`. |
| **Long detail, history, appendices** | `Collapsible` (defaultOpen false) | Never delete it. |
| **Links / sources** | `Prose` with a bullet list of links | At the bottom. |

## Page order

1. `Heading` h1 (document name in plain words) + `Text` lead (purpose, one sentence)
2. Top line: `Grid` of `Metric`s and/or one `Alert`
3. What Simon most likely needs (status, open items, next steps)
4. The rest in document order
5. `Collapsible`s for detail and history
6. `Text` muted: `Source: <path>`

Use `Heading` h2 for each section, and `Separator` sparingly between big groups.

## Component props (exact)

- `Stack` { direction: "vertical"|"horizontal", gap: "none"|"sm"|"md"|"lg"|"xl", align?, justify? }: children
- `Grid` { columns: number, gap: "sm"|"md"|"lg"|"xl" }: children
- `Heading` { text, level: "h1"|"h2"|"h3"|"h4" }
- `Text` { text, variant: "body"|"caption"|"muted"|"lead"|"code" }
- `Card` { title?, description?, maxWidth?, centered? }: children (e.g. a Badge)
- `Badge` { text, variant: "default"|"secondary"|"destructive"|"outline" }
- `Alert` { title, message?, type: "info"|"success"|"warning"|"error" }
- `Table` { columns: string[], rows: string[][], caption? } (cells are plain strings)
- `Accordion` { items: [{ title, content }], type: "single"|"multiple" }
- `Collapsible` { title, defaultOpen: boolean }: children
- `Separator` { orientation: "horizontal" }
- `Metric` { label, value, hint, tone: "neutral"|"good"|"warn"|"bad"|null }
- `Steps` { items: [{ title, detail, status: "done"|"current"|"todo"|"blocked"|null }] }
- `Timeline` { items: [{ date, title, detail }] }
- `Checklist` { title, items: [{ text, done }] }
- `Diagram` { mermaid, caption }
- `Prose` { markdown } (paragraphs, bullets, numbered lists, **bold**, `code`, [links](https://…))

Nullable props (`detail`, `hint`, `caption`, `tone`, `status`) can be `null`.

## Worked example: a decision log

Source shape: intro paragraph · table of 30 decisions (ID, date, decision) · table of 29 open questions (ID, question, phase, status) · a parked list.

View:
- h1 "Decision log" + lead "Every decision and open question for the content playbook."
- Grid: Metric "Decisions" 30 · Metric "Open questions" 13 (tone warn) · Metric "Answered" 16 (tone good)
- Alert warning: the time-sensitive open question, if any
- h2 "Open questions" → Table [ID, Question, Phase, Status], open ones only, blocking first
- h2 "Recent decisions" → Timeline of the last 8 decisions (date, ID + short title)
- Collapsible "All 30 decisions" → Table [ID, Date, Decision (short)]
- Collapsible "Answered and parked questions" → Table
- Text muted "Source: 2 Workbench/Content Playbook/decision-log.md"

## Worked example: a process / playbook doc

Source shape: aim · phases with steps · rules · folders table.

View: h1 + lead (aim) → Steps (phases, one line each, with status if known) → Diagram flowchart LR if phases branch → Grid of Cards for 3-4 key rules → Table for the folders → Collapsible "Full rules" (Prose).

## Worked example: research notes

Source shape: question · findings with sources · open questions.

View: h1 + lead (the question) → Alert info with the main finding → Grid of Cards (one per finding: title = finding, description = evidence, Badge = confidence) → Checklist "Still open" → Prose links at the bottom.
