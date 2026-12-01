// Validate a json-render spec (stdin) against the catalog. Prints {"ok":true} or {"ok":false,"issues":[...]}.
import { catalog } from "../src/catalog.js";
let raw = "";
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", () => {
  try {
    const r = catalog.validate(JSON.parse(raw));
    const issues = (r.error?.issues || []).slice(0, 8).map((i) => `${(i.path || []).join(".")}: ${i.message}`);
    console.log(JSON.stringify(r.success ? { ok: true } : { ok: false, issues }));
  } catch (e) {
    console.log(JSON.stringify({ ok: false, issues: [String(e.message || e)] }));
  }
});
