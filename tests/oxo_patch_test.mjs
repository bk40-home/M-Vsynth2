// SPDX-License-Identifier: GPL-3.0-only
// sim/oxo/patch.js (the Synth2 panel's side of a patch) and sim/link.js's local(): run node tests/oxo_patch_test.mjs
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { makePatch, pack7, unpack7, REC, REC7 } from "../sim/oxo/patch.js";
import { Link, parse, frame, CMD } from "../sim/link.js";

const L = JSON.parse(readFileSync(fileURLToPath(new URL("../sim/oxo/panel-layout.json", import.meta.url)), "utf8"));
const C = makePatch(L.params);
let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log("FAIL", msg); } };

// a record with every byte set the way vs_patch_pack would: name, values - min, routes, colour
function record(seed) {
  const r = new Array(REC).fill(0);
  "TEST PATCH".padEnd(16).split("").forEach((ch, i) => { r[i] = ch.charCodeAt(0); });
  C.recIds.forEach((id, i) => { const p = C.params[id]; r[16 + i] = (seed * 7 + i * 13) % (p.max - p.min + 1); });
  [0xb001, 19, 0xe000, 0xffff].forEach((w, i) => { r[111 + 2 * i] = w & 0xff; r[112 + 2 * i] = w >> 8; });
  r[119] = 0x42;
  return r;
}

// 1. packing: unpack7(pack7(x)) = x, 120 bytes -> 138
for (let s = 0; s < 4; s++) {
  const r = record(s), p = pack7(r);
  ok(p.length === REC7, `pack7 length ${p.length}`);
  ok(p.every((b) => b < 128), "pack7 not 7-bit");
  ok(unpack7(p).slice(0, REC).join() === r.join(), "unpack7(pack7) differs");
}
// 2. decode -> encode is byte for byte; one changed value lands at its byte only
{
  const r = record(3), data = new Uint8Array([...pack7(r), 0x7f, 19, 0x7f, 0x7f, 5, 0]);
  const d = C.decode(data);
  ok(d.name === "TEST PATCH", `name ${d.name}`);
  ok(d.values[87] === 19 && d.values[86] === 0xb001 && d.values[89] === -1, "routing words");
  ok(d.values[99] === 5 + C.params[99].min && d.values[100] === C.params[100].min, "own parameters");
  ok(C.encode(d).join() === data.join(), "encode(decode(x)) != x");
  const e = unpack7(C.encode(d, { 19: 0 }).slice(0, REC7));
  const diff = e.slice(0, REC).map((b, i) => (b !== r[i] ? i : -1)).filter((i) => i >= 0);
  ok(diff.length <= 1 && (diff.length === 0 || diff[0] === 16 + C.recIds.indexOf(19)), `FREQ edit touched bytes ${diff}`);
  ok(e[119] === 0x42, "colour / favourite byte kept");
  const k = C.decode(C.encode(d, { 9: -24 }));
  ok(k.values[9] === -24, "KEY SHIFT -24 round trip");
}
// 2b. meta: name (cleaned, padded), colour, favourite, HOME knobs land in their bytes; nothing else moves
{
  const r = record(2), data = new Uint8Array([...pack7(r), 0x7f, 0x7f, 0x7f, 0x7f, 0, 0]), d = C.decode(data);
  ok(d.color === 2 && d.fav === true, `decode colour ${d.color} fav ${d.fav}`);     // record(): r[119] = 0x42
  const e = C.decode(C.encode(d, {}, { name: "Ñew näme that is too long", color: 4, fav: false, hk: [5, 0x7f, 19, 0x7f] }));
  ok(e.name === "?ew n?me that is", `name ${JSON.stringify(e.name)}`);
  ok(e.rec.slice(0, 16).every((b) => b >= 32 && b < 127), "name bytes ASCII");
  ok(e.color === 4 && e.fav === false, "colour / favourite set");
  ok(e.hk.join() === "5,127,19,127", `hk ${e.hk}`);
  ok(e.rec.slice(16, 119).join() === d.rec.slice(16, 119).join(), "meta touched a parameter byte");
  ok(C.decode(C.encode(e, {}, { name: "AB" })).name === "AB", "short name, space padded and trimmed back");
  ok(!C.homeOk(86) && !C.homeOk(89) && C.homeOk(19) && C.homeOk(99), "HOME may take any parameter but the routing words");
}
// 3. ccValue is vs_cc_value: the CC that scales back to exactly v, for every value of every CC'd parameter
for (const p of L.params) {
  if (!C.hasCc(p.id)) continue;
  for (let v = p.min; v <= p.max; v++) {
    const c = C.ccValue(p.id, v);
    ok(c >= 0 && c <= 127, `cc ${p.id} ${v}`);
    if (p.max - p.min <= 127) ok(C.ccScaled(p.id, c) === v, `param ${p.id} value ${v}: CC ${c} scales to ${C.ccScaled(p.id, c)}`);
  }
}
ok(!C.hasCc(86) && !C.hasCc(94) && !C.hasCc(99), "routing / POLY / FADE have no CC (they go as PLAY)");
// 4. Link.local: the page's own sound goes to both devices as PLAY, once each
{
  const sent = { sim: [], fm1: [] };
  let t = 0;
  const link = new Link({ simSend: (m) => sent.sim.push(parse(m)), fm1Send: (m) => sent.fm1.push(parse(m)), now: () => t });
  const rec = C.encode(C.decode(new Uint8Array([...pack7(record(1)), 0x7f, 0x7f, 0x7f, 0x7f, 0, 0])));
  link.from(link.fm1, frame(CMD.EDIT, rec));                    // adopt
  link.tick(); link.from(link.sim, frame(CMD.ACK, [CMD.PLAY, 0, 0, 0]));
  link.tick();
  sent.sim.length = 0; sent.fm1.length = 0;
  const mine = C.encode(C.decode(rec), { 87: 23 });
  link.local(mine);
  t += 30; link.tick();
  const plays = (a) => a.filter((m) => m.cmd === CMD.PLAY);
  ok(plays(sent.sim).length === 1 && plays(sent.fm1).length === 1, `local: PLAYs sim ${plays(sent.sim).length} fm1 ${plays(sent.fm1).length}`);
  ok(plays(sent.fm1)[0] && Array.from(plays(sent.fm1)[0].data).join() === Array.from(mine).join(), "local: the FM-1 got the page's sound");
  link.from(link.sim, frame(CMD.ACK, [CMD.PLAY, 0, 0, 0])); link.from(link.fm1, frame(CMD.ACK, [CMD.PLAY, 0, 0, 0]));
  t += 30; link.tick();
  ok(plays(sent.sim).length === 1 && plays(sent.fm1).length === 1, "local: no second push after the ACKs");
}
console.log(`oxo_patch_test: ${checks - fails}/${checks} checks passed`);
process.exit(fails ? 1 : 0);
