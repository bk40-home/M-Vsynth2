// SPDX-License-Identifier: GPL-3.0-only
// Checks sim/oxo/panel-layout.json (tools/oxo_panel_extract.py's output) against M-Vsynth2's parameters.
// Run: node tests/oxo_panel_test.mjs   (exit 1 on a failure)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const L = JSON.parse(readFileSync(fileURLToPath(new URL("../sim/oxo/panel-layout.json", import.meta.url)), "utf8"));
const P = Object.fromEntries(L.params.map((p) => [p.id, p]));
let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };

const items = L.sections.flatMap((s) => s.items.map((it) => ({ ...it, sec: s })));
const placed = new Set(items.filter((it) => "id" in it).map((it) => it.id));

// 1. every Synth1 parameter (0..98) is on the panel; the rest are listed for EXTENDED; nothing unknown is placed
for (let id = 0; id < 99; id++) ok(placed.has(id), `param ${id} ${P[id]?.name} not on the panel`);
for (const id of placed) ok(P[id], `panel control for unknown param ${id}`);
for (const p of L.params) ok(placed.has(p.id) !== L.extended.includes(p.id), `param ${p.id} both/neither placed and extended`);

// 2. widget kinds fit the parameter kinds
for (const it of items.filter((x) => "id" in x)) {
  const p = P[it.id];
  if (it.k === "toggle" || (it.k === "badge")) ok(p.kind === "switch", `${it.k} on non-switch ${it.id}`);
  if (it.k === "ledradio" || it.k === "waveradio") {
    const vs = (it.options || it.shapes).map((o) => o.v);
    ok(vs.every((v) => v >= p.min && v <= p.max), `${it.k} ${it.id}: value outside ${p.min}..${p.max}`);
    ok(new Set(vs).size === vs.length, `${it.k} ${it.id}: repeated value`);
  }
  if (it.k === "src") ok(p.kind === "src", `src menu on ${it.id}`);
  if (it.k === "dst") ok(p.kind === "dst", `dst menu on ${it.id}`);
}
// 3. M-Vsynth2's own choices are offered: filter type has all six (SH101 = 5), LFO shapes have an icon each
const ft = items.find((it) => it.k === "ledradio" && it.id === 14);
ok(ft && ft.options.length === P[14].max - P[14].min + 1 && ft.options.at(-1).label === "SH101", "filter type list lacks SH101");
for (const id of [42, 47]) ok(L.lfoIcons.length === P[id].max - P[id].min + 1, `LFO ${id}: ${L.lfoIcons.length} icons for ${P[id].max + 1} shapes`);
// 4. positions inside their section, sections inside the canvas
for (const s of L.sections) {
  ok(s.x >= 0 && s.y >= 0 && s.x + s.w <= L.design.w && s.y + s.h <= L.design.h, `section ${s.key} off the canvas`);
  for (const it of s.items) {
    const x = it.x ?? it.x1, y = it.y ?? it.y1;
    ok(x >= 0 && x <= s.w && y >= 0 && y <= s.h, `${s.key}: ${it.k} ${it.id ?? it.text ?? ""} at ${x},${y} outside ${s.w}x${s.h}`);
  }
}
// 5. themes complete; assign targets are real parameters
ok(L.themes.length > 0 && L.themes.every((t) => L.themeKeys.every((k) => /^#[0-9A-F]{6}$/.test(t.colors[k]))), "a theme lacks a colour");
ok(L.themes.some((t) => t.name === L.defaultTheme), "default theme missing");
ok(L.assignTargets.every((id) => P[id]), "assign target not a parameter");

console.log(`oxo_panel_test: ${checks - fails}/${checks} checks passed`);
process.exit(fails ? 1 : 0);
