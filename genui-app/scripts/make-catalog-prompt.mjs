// Writes the catalog's instructions for Claude to ../../genui/CATALOG.md.
// The voice bot loads this file into its system prompt so it knows what it can put on screen.
// Run after changing src/catalog.js:  node scripts/make-catalog-prompt.mjs
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { catalog } from "../src/catalog.js";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "..", "genui", "CATALOG.md");
const header = `# Screen catalog (generated)

How Claude builds views for the live screen (http://localhost:5175).
IMPORTANT, overrides the format below: pass the spec to the show_view tool as ONE JSON object
{ "title": "...", "root": "...", "elements": { ... }, "state": { ... } }, not as JSONL patches.

`;
writeFileSync(out, header + catalog.prompt());
writeFileSync(join(here, "..", "..", "genui", "components.txt"), catalog.componentNames.join("\n"));
console.log(`wrote ${out} (${catalog.componentNames.length} components)`);
