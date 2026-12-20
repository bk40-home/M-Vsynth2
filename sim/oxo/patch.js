// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Kris (bk40-home)
//
// The Synth2 panel's side of M-Vsynth2's patch: what an EDIT carries, as values the panel shows, and back.
// No DOM, no engine: sim.js drives it, tests/oxo_patch_test.mjs tests it.
//   EDIT / PLAY data (vs_xfer.h): rec7 (the 120-byte record, 7-bit packed: 138 bytes), hk (HOME's 4 knobs), ow (the
//   own parameters, a byte each: value - min)
//   record (vs_patch.h): 0..15 name · 16..110 the 95 parameters that are not routing words, in index order, value -
//   min · 111..118 the routing words 86..89, uint16 little endian, 0xFFFF = -1 · 119 colour | favourite
//   CC (vs_patch.c cc_scaled / vs_cc_value): 0..127 onto min..max, linear, rounded; ccValue is the inverse


export const REC = 120, REC7 = 138, NAME = 16, REC_VAL = 16, REC_ROUTE = 111, HOME_N = 4;
export const ROUTE_ID = [86, 87, 88, 89];
export const NPARAM = 99;
export const FAV = 0x40, NCOLOR = 5, HOME_DEF = 0x7f;   // vs_patch.h VS_REC_FAV, VS_NCOLOR, VS_HOME_DEF
export const COLOURS = ['default', 'red', 'blue', 'green', 'yellow'];
// a name the FM-1 can show: ASCII 32..126, 16 characters (FONT_S has no others; vs_patch_sanitize does the same)
export const cleanName = (s) => String(s).replace(/[^\x20-\x7e]/g, '?').slice(0, NAME);

export function unpack7(p) {                        // vs_xfer_unpack7 (as link.js's: kept here so this module stands alone)
  const out = [];
  for (let i = 0; i < p.length; ) {
    const top = p[i++];
    for (let k = 0; k < 7 && i < p.length; k++) out.push((p[i++] & 0x7f) | (((top >> k) & 1) << 7));
  }
  return out;
}

export function pack7(bytes) {                       // vs_xfer_pack7: 7 bytes in 8, the first holds their top bits
  const out = [];
  for (let i = 0; i < bytes.length; i += 7) {
    const grp = bytes.slice(i, i + 7);
    let top = 0;
    grp.forEach((b, k) => { top |= ((b >> 7) & 1) << k; });
    out.push(top, ...grp.map((b) => b & 0x7f));
  }
  return out;
}

export function makePatch(params) {
  const P = Object.fromEntries(params.map((p) => [p.id, p]));
  const recIds = [];
  for (let id = 0; id < NPARAM; id++) if (!ROUTE_ID.includes(id)) recIds.push(id);   // VS_REC_ID: index order
  const ownIds = params.filter((p) => p.id >= NPARAM).map((p) => p.id).sort((a, b) => a - b);

  // EDIT data -> { values, name, rec, hk, ow } (rec: the unpacked record, kept for what the panel doesn't show)
  function decode(data) {
    const d = Array.from(data);
    const rec = unpack7(d.slice(0, REC7)).slice(0, REC);
    const hk = d.slice(REC7, REC7 + HOME_N);
    const ow = d.slice(REC7 + HOME_N, REC7 + HOME_N + ownIds.length);
    const values = {};
    recIds.forEach((id, i) => { values[id] = rec[REC_VAL + i] + P[id].min; });
    ROUTE_ID.forEach((id, i) => {
      const w = rec[REC_ROUTE + 2 * i] | (rec[REC_ROUTE + 2 * i + 1] << 8);
      values[id] = w === 0xffff ? -1 : w;
    });
    ownIds.forEach((id, i) => { values[id] = i < ow.length && ow[i] <= P[id].max - P[id].min ? ow[i] + P[id].min : P[id].init; });
    const name = String.fromCharCode(...rec.slice(0, NAME)).replace(/[\x00\s]+$/, '');
    return { values, name, rec, hk: hk.length === HOME_N ? hk : [0x7f, 0x7f, 0x7f, 0x7f], ow,
             color: rec[REC - 1] & (FAV - 1), fav: !!(rec[REC - 1] & FAV) };
  }

  // a decoded patch with some values changed -> PLAY data (rec7 hk ow). meta: { name, color, fav, hk } to change
  function encode(patch, changes = {}, meta = {}) {
    const rec = patch.rec.slice();
    const m = { name: patch.name, color: patch.color, fav: patch.fav, hk: patch.hk, ...meta };
    if (meta.name !== undefined) {
      const n = cleanName(m.name);
      for (let i = 0; i < NAME; i++) rec[i] = i < n.length ? n.charCodeAt(i) : 32;
    }
    rec[REC - 1] = (Math.max(0, Math.min(NCOLOR - 1, m.color | 0))) | (m.fav ? FAV : 0);
    const v = { ...patch.values, ...changes };
    recIds.forEach((id, i) => { rec[REC_VAL + i] = clamp(id, v[id]) - P[id].min; });
    ROUTE_ID.forEach((id, i) => {
      const w = v[id] < 0 ? 0xffff : v[id] & 0xffff;
      rec[REC_ROUTE + 2 * i] = w & 0xff;
      rec[REC_ROUTE + 2 * i + 1] = w >> 8;
    });
    const ow = ownIds.map((id) => clamp(id, v[id]) - P[id].min);
    return new Uint8Array([...pack7(rec), ...m.hk, ...ow]);
  }

  function clamp(id, v) {
    const p = P[id];
    if (ROUTE_ID.includes(id)) return v;
    return Math.max(p.min, Math.min(p.max, v));
  }
  function ccScaled(id, c) { const p = P[id]; return p.min + Math.floor((c * (p.max - p.min) + 63) / 127); }
  function ccValue(id, v) {                          // vs_cc_value: the CC value that comes back as exactly v
    const p = P[id], range = p.max - p.min;
    if (!range) return 0;
    v = clamp(id, v);
    let c = Math.min(127, Math.floor(((v - p.min) * 127 + Math.floor(range / 2)) / range));
    while (c > 0 && ccScaled(id, c - 1) >= v) c--;
    while (c < 127 && ccScaled(id, c) < v) c++;
    return c;
  }
  const hasCc = (id) => P[id] && P[id].cc !== undefined && P[id].cc !== 255;

  // HOME's knobs: any parameter but the routing words (vs_home_ok)
  const homeOk = (id) => id >= 0 && id < params.length && !ROUTE_ID.includes(id);
  return { decode, encode, ccValue, ccScaled, hasCc, homeOk, recIds, ownIds, params: P };
}
