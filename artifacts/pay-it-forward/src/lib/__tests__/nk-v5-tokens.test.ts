import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "../../components/community/nk-v5.css"), "utf8");
const shell = readFileSync(join(here, "../../components/community/NkV5Shell.tsx"), "utf8");

test("nk-v5 tokens match Claude review exact values", () => {
  for (const token of [
    "--nk5-page: #08182b", "--nk5-card: #0f243b", "--nk5-text: #ffffff",
    "--nk5-muted: #8ea6c0", "--nk5-divider: #1a334e", "--nk5-field-border: #64809e",
    "--nk5-cyan: #00cfff", "--nk5-amber: #ffb703", "--nk5-coral: #ff5a5f",
    "--nk5-card-radius: 12px",
  ]) assert.ok(css.includes(token), `missing ${token}`);
  assert.ok(!css.toLowerCase().includes("#13263e"), "drift card color present");
});

test("nk-v5 type scale is only 30/24/20/17/16/14/12, Fraunces 700", () => {
  const sizes = [...css.matchAll(/font-size:\s*(\d+)px/g)].map((m) => Number(m[1]));
  assert.ok(sizes.length > 0);
  for (const s of sizes) assert.ok([30, 24, 20, 17, 16, 14, 12].includes(s), `off-scale ${s}px`);
  assert.ok(css.includes('"Fraunces"') && css.includes("font-weight: 700"));
  assert.ok(css.includes('"Figtree"'));
});

test("nk-v5 shell is Lucide-only with shared states, no router/API", () => {
  assert.ok(shell.includes('from "lucide-react"'));
  assert.ok(!/material-symbols|MaterialSymbols/.test(shell + css));
  for (const kind of ["loading", "empty", "error", "offline"]) assert.ok(shell.includes(kind));
  assert.ok(!/useLocation|useNavigate|fetch\(/.test(shell));
});

test("nk-v5 shell gaps fixed: padding, spin, input, focus, light, states", () => {
  assert.ok(css.includes("max-width: 1279px"));
  assert.ok(css.includes("nk5-spin") && shell.includes("nk5-spin"));
  assert.ok(css.includes("border-radius: 8px"));
  assert.ok(css.includes("outline: 3px"));
  assert.ok(css.includes("prefers-color-scheme: light"));
  for (const kind of ["permission", "success"]) assert.ok(shell.includes(kind));
  assert.ok(shell.includes("NkV5Confirm"));
});

test("nk-v5 navigation shell primitives behind flag", () => {
  for (const name of ["NkV5Header", "NkV5Tabs", "NkV5Rail"]) assert.ok(shell.includes(name), name);
  assert.ok(css.includes("safe-area-inset-top") && css.includes("safe-area-inset-bottom"));
  assert.ok(css.includes("nk5-rail") && css.includes('aria-current="page"'));
  const flags = readFileSync(join(here, "../feature-flags.ts"), "utf8");
  assert.ok(flags.includes("nkV5Shell: false"));
});
