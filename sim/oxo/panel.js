// SPDX-License-Identifier: GPL-3.0-only
// The Synth2 panel for the web: draws sim/oxo/panel-layout.json (made by tools/oxo_panel_extract.py from Oxo Synth2's
// SwiftUI panel) at its 770 x 560 design size, scaled to fit. The look follows Synth2's widgets (Shared/SynthControls
// .swift: KnobFace, ToggleButton, CycleButton, ValueDisplay, LedRadio, WaveRadio, Badge, SectionBox; BottomBar in
// SynthLibraryViews.swift): Oxo Synth2, MIT, (c) 2026 Francois Chabloz. No engine here: the page hands values in with
// set() / setAll() and hears edits through onChange(id, value), so the same panel drives the sim or an FM-1.
//
//   const panel = createPanel(el, layout, { onChange, onProgram, onWrite, onMenu })
//   panel.setAll(values) · panel.set(id, v) · panel.setTheme(name) · panel.setLcd(line1, line2) · panel.setVoices(n)

const SVGNS = "http://www.w3.org/2000/svg";
const KNOB_TRAVEL = 160; // px of drag for a full turn (Shift: x5 finer)
const DISPLAY_STEP = 6;  // px of drag per step on a value display
const HOLD_MS = 400;     // a control just edited here ignores the device's reports this long (its echo lags a drag)

export function createPanel(host, layout, cb = {}) {
  const P = Object.fromEntries(layout.params.map((p) => [p.id, p]));
  // the bottom bar's vol: the page's output level, not a patch parameter (Synth2's is the host's, id 99 there)
  P.vol = { id: "vol", min: 0, max: 127, init: 100, label: "VOL", name: "output volume", kind: "num" };
  const values = Object.fromEntries(Object.values(P).map((p) => [p.id, p.init]));
  const touched = {};      // id -> when it was last edited here
  const views = new Map(); // id -> [update(v)]
  // cb.strip: { title, h } adds a section of that height under Synth2's panel (M-Vsynth2's EXTENDED), as panel.strip
  const W = layout.design.w, H = layout.design.h + (cb.strip ? cb.strip.h + 6 : 0);

  const root = el("div", "oxo");
  root.style.width = W + "px";
  root.style.height = H + "px";
  const frame = el("div", "oxo-frame");
  frame.appendChild(root);
  host.appendChild(frame);

  // ---- helpers ------------------------------------------------------------------------------------------------
  function el(tag, cls, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  }
  function svg(tag, attrs, parent) {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function at(e, x, y) { e.style.left = x + "px"; e.style.top = y + "px"; return e; }
  function bind(id, update) {
    if (!views.has(id)) views.set(id, []);
    views.get(id).push(update);
    update(values[id]);
  }
  const clamp = (id, v) => Math.max(P[id].min, Math.min(P[id].max, v));
  function change(id, v) {
    v = clamp(id, Math.round(v));
    if (v === values[id]) return;
    touched[id] = performance.now();
    set(id, v);
    cb.onChange?.(id, v);
  }
  function set(id, v) {
    values[id] = v;
    for (const u of views.get(id) || []) u(v);
  }
  function tip(e, id) {
    const p = P[id];
    e.title = `${p.label} · ${p.name} (${p.id})`;
    e.addEventListener("pointerenter", () => cb.onHover?.(id));
  }
  function choiceText(id, v) {
    const p = P[id];
    if (id === 64) return `${v} ph`;          // Synth2's chorus type text
    if (p.choices) return p.choices[v - p.min] ?? String(v);
    return String(v);
  }

  // ---- wave icons (Synth2's WaveIcon paths, in a 0..1 box) ------------------------------------------------------
  function wavePath(icon, x0, y0, w, h) {
    const x1 = x0 + w, y1 = y0 + h, my = y0 + h / 2;
    const L = (pts) => "M" + pts.map((p) => p.map((n) => n.toFixed(2)).join(" ")).join(" L");
    switch (icon) {
      case "sine": {
        const pts = [[x0, my]];
        for (let i = 1; i <= 24; i++) pts.push([x0 + (w * i) / 24, my - (h / 2) * Math.sin((2 * Math.PI * i) / 24)]);
        return L(pts);
      }
      case "saw": case "sawDown": return L([[x0, y1], [x0, y0], [x1, y1]]);
      case "ramp": return L([[x0, y1], [x1, y0], [x1, y1]]); // M-Vsynth2's LFO RAMP (rising saw)
      case "pulse": case "square": {
        const d = icon === "pulse" ? 0.3 : 0.5;
        return L([[x0, y1], [x0, y0], [x0 + w * d, y0], [x0 + w * d, y1], [x1, y1], [x1, y0]]);
      }
      case "tri": return L([[x0, y1], [x0 + w / 2, y0], [x1, y1]]);
      case "noise": {
        const ys = [0.5, 0.1, 0.8, 0.3, 0.95, 0.2, 0.6, 0.0, 0.7, 0.4, 0.9, 0.25, 0.55];
        return L(ys.map((y, i) => [x0 + (w * i) / (ys.length - 1), y0 + h * y]));
      }
      case "sampleHold": case "smooth": {
        const ys = [0.6, 0.1, 0.8, 0.35, 0.95], step = w / ys.length, r = icon === "smooth" ? step * 0.35 : 0;
        let d = `M${x0} ${y0 + h * ys[0]}`;
        ys.forEach((y, i) => {
          const edge = x0 + step * i, lv = y0 + h * y;
          if (i > 0) {
            const prev = y0 + h * ys[i - 1];
            d += r > 0 ? ` C${edge} ${prev} ${edge} ${lv} ${edge + r} ${lv}` : ` L${edge} ${lv}`;
          }
          d += ` L${x0 + step * (i + 1) - (i < ys.length - 1 ? r : 0)} ${lv}`;
        });
        return d;
      }
    }
    return "";
  }
  function waveCell(parent, icon, w = 22, h = 14) {
    const s = svg("svg", { width: w, height: h, viewBox: `0 0 ${w} ${h}`, class: "oxo-wave" }, parent);
    svg("rect", { x: 0.5, y: 0.5, width: w - 1, height: h - 1, rx: 2, class: "face" }, s);
    const p = svg("path", { d: wavePath(icon, 4, 3.5, w - 8, h - 7), class: "icon" }, s);
    return { s, p };
  }

  // ---- widgets ------------------------------------------------------------------------------------------------
  function knob(parent, it) {
    const box = at(el("div", "oxo-knob", parent), it.x, it.y);
    const size = it.size, side = Math.ceil((size * 0.65 + 3) * 2), c = side / 2;
    box.style.setProperty("--size", size + "px");
    const s = svg("svg", { width: side, height: side, viewBox: `0 0 ${side} ${side}` }, box);
    const tick = size * 0.65 - 1.5;
    for (let i = 0; i < 11; i++) {
      const a = ((-140 + 28 * i) * Math.PI) / 180;
      svg("circle", { cx: c + tick * Math.sin(a), cy: c - tick * Math.cos(a), r: 0.8, class: "tick" }, s);
    }
    const g = svg("g", { class: "body" }, s);
    svg("circle", { cx: c, cy: c, r: size / 2, fill: "url(#oxo-knob-grad)" }, g);
    svg("circle", { cx: c, cy: c, r: size / 2 - 0.8, class: "rim" }, g);
    const h = size * 0.36;
    const dial = svg("rect", { x: c - 1, y: c - size * 0.24 - h / 2, width: 2, height: h, rx: 1, class: "dial" }, g);
    if (it.label) el("div", "oxo-klabel", box).textContent = it.label;
    const id = it.id;
    if (id == null) return box; // the volume knob until it has a target
    tip(box, id);
    const p = P[id];
    bind(id, (v) => {
      const f = (v - p.min) / Math.max(1, p.max - p.min);
      dial.setAttribute("transform", `rotate(${-140 + 280 * f} ${c} ${c})`);
    });
    drag(s, id, (dy, start, ev) => start + (dy / (KNOB_TRAVEL * (ev.shiftKey ? 5 : 1))) * (p.max - p.min));
    s.addEventListener("wheel", (e) => { e.preventDefault(); change(id, values[id] + (e.deltaY < 0 ? 1 : -1) * (e.shiftKey ? 1 : Math.max(1, Math.round((p.max - p.min) / 64)))); }, { passive: false });
    s.addEventListener("dblclick", () => change(id, p.init));
    return box;
  }

  function drag(target, id, map) {
    target.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      target.setPointerCapture(e.pointerId);
      const y0 = e.clientY, start = values[id], k = scale;
      const move = (m) => change(id, map((y0 - m.clientY) / k, start, m));
      const up = () => { target.removeEventListener("pointermove", move); target.removeEventListener("pointerup", up); };
      target.addEventListener("pointermove", move);
      target.addEventListener("pointerup", up);
    });
  }

  function button(parent, it, led) {
    const b = at(el("div", "oxo-btn", parent), it.x, it.y);
    b.style.width = it.w + "px";
    let l;
    if (led) l = el("i", "led", b);
    el("span", "", b).textContent = it.label;
    tip(b, it.id);
    if (led) {
      bind(it.id, (v) => l.classList.toggle("on", v !== 0));
      b.addEventListener("click", () => change(it.id, values[it.id] ? 0 : 1));
    } else {
      b.addEventListener("click", (e) => cycle(it.id, e.shiftKey ? -1 : 1));
    }
  }
  function cycle(id, d) {
    const p = P[id], n = p.max - p.min + 1;
    change(id, p.min + ((((values[id] - p.min + d) % n) + n) % n));
  }

  function display(parent, it) {
    const d = at(el("div", "oxo-disp", parent), it.x, it.y);
    d.style.width = it.w + "px";
    const t = el("span", "", d);
    tip(d, it.id);
    const id = it.id;
    bind(id, (v) => {
      t.textContent = it.fmt === "02" ? (v < 0 ? "-" : "") + String(Math.abs(v)).padStart(2, "0") : choiceText(id, v);
      // Synth2 squeezes long text to fit (down to 60 %)
      t.style.transform = "";
      const k = Math.min(1, Math.max(0.6, (it.w - 4) / Math.max(1, t.scrollWidth)));
      if (k < 1) t.style.transform = `scaleX(${k})`;
    });
    let moved = false;
    drag(d, id, (dy, start) => { const s = Math.round(dy / DISPLAY_STEP); if (s) moved = true; return start + s; });
    d.addEventListener("pointerdown", () => { moved = false; });
    d.addEventListener("click", (e) => { if (!moved && it.cycles) cycle(id, e.shiftKey ? -1 : 1); });
    d.addEventListener("dblclick", () => { if (!it.cycles) change(id, P[id].init); });
    d.addEventListener("wheel", (e) => { e.preventDefault(); change(id, values[id] + (e.deltaY < 0 ? 1 : -1)); }, { passive: false });
  }

  function ledradio(parent, it) {
    const box = at(el("div", "oxo-radio" + (it.horizontal ? " h" : "") + (it.trailing ? " t" : ""), parent), it.x, it.y);
    const rows = it.options.map((o) => {
      const r = el("div", "row", box);
      r.style.height = it.row + "px";
      const l = el("i", "led", r);
      if (it.labels) el("span", "", r).textContent = o.label;
      r.addEventListener("click", () => change(it.id, o.v));
      return [o.v, l];
    });
    tip(box, it.id);
    bind(it.id, (v) => rows.forEach(([ov, l]) => l.classList.toggle("on", ov === v)));
  }

  function labels(parent, it) {
    const box = at(el("div", "oxo-labels", parent), it.x, it.y);
    for (const o of it.options) { const r = el("div", "", box); r.style.height = it.row + "px"; r.textContent = o.label; }
  }

  function waveradio(parent, it) {
    const box = at(el("div", "oxo-waveradio", parent), it.x, it.y);
    const cells = it.shapes.map((sh) => {
      const { s } = waveCell(box, sh.icon);
      s.addEventListener("click", () => change(it.id, sh.v));
      return [sh.v, s];
    });
    tip(box, it.id);
    bind(it.id, (v) => cells.forEach(([sv, s]) => s.classList.toggle("on", sv === v)));
    box.addEventListener("wheel", (e) => { e.preventDefault(); const vs = it.shapes.map((x) => x.v); const i = vs.indexOf(values[it.id]); change(it.id, vs[Math.max(0, Math.min(vs.length - 1, i + (e.deltaY < 0 ? 1 : -1)))]); }, { passive: false });
  }

  function wavedisplay(parent, it) {
    const box = at(el("div", "oxo-wavedisp", parent), it.x, it.y);
    const { s, p } = waveCell(box, layout.lfoIcons[0], 26, 17);
    s.classList.add("on");
    tip(box, it.id);
    bind(it.id, (v) => p.setAttribute("d", wavePath(layout.lfoIcons[v - P[it.id].min] || "sine", 4, 3.5, 18, 10)));
    box.addEventListener("click", (e) => cycle(it.id, e.shiftKey ? -1 : 1));
    box.addEventListener("wheel", (e) => { e.preventDefault(); change(it.id, values[it.id] + (e.deltaY < 0 ? 1 : -1)); }, { passive: false });
  }

  function badge(parent, it) {
    const b = at(el("div", "oxo-badge", parent), it.x, it.y);
    b.textContent = it.text;
    if (it.id == null) return;
    b.classList.add("sw");
    tip(b, it.id);
    bind(it.id, (v) => b.classList.toggle("off", v === 0));
    b.addEventListener("click", () => change(it.id, values[it.id] ? 0 : 1));
  }

  // MIDI ctrl routing: Synth1's src word (0xB0cc = a CC, 0xE000 bend, 0xD000 pressure) and assign target
  function srcLabel(v) {
    switch (v >> 8) {
      case 0xb0: return `#${v & 0xff}:${layout.ccNames[v & 0xff] ?? "cc"}`;
      case 0xe0: return "pitch bend";
      case 0xd0: return "ch pressure";
      default: return v <= 0 ? "none" : "0x" + v.toString(16).toUpperCase().padStart(4, "0");
    }
  }
  function menu(parent, it) {
    const d = at(el("div", "oxo-menu", parent), it.x, it.y);
    d.style.width = it.w + "px";
    const t = el("span", "", d);
    const sel = el("select", "", d);
    const opts = it.k === "src"
      ? [[0xe000, "pitch bend"], [0xd000, "ch pressure"], ...Array.from({ length: 128 }, (_, cc) => [0xb000 | cc, srcLabel(0xb000 | cc)])]
      : [[-1, "none"], ...layout.assignTargets.map((id) => [id, P[id]?.name ?? String(id)])];
    for (const [v, label] of opts) { const o = el("option", "", sel); o.value = v; o.textContent = label; }
    tip(d, it.id);
    const name = (v) => (it.k === "src" ? srcLabel(v) : v < 0 ? "none" : P[v]?.name ?? String(v));
    bind(it.id, (v) => { t.textContent = name(v); sel.value = v; });
    sel.addEventListener("change", () => change(it.id, Number(sel.value)));
  }

  function divider(parent, it) {
    const d = el("div", "oxo-div", parent);
    Object.assign(d.style, { left: it.x1 + "px", top: it.y1 + "px", width: Math.max(1, it.x2 - it.x1) + "px", height: Math.max(1, it.y2 - it.y1) + "px" });
  }

  function label(parent, it) { at(el("div", "oxo-label", parent), it.x, it.y).textContent = it.text; }

  const DRAW = { knob, toggle: (p, it) => button(p, it, true), cycler: (p, it) => button(p, it, false), display,
    ledradio, labels, waveradio, wavedisplay, badge, src: menu, dst: menu, divider, label };

  // ---- the canvas ---------------------------------------------------------------------------------------------
  const defs = svg("svg", { width: 0, height: 0, style: "position:absolute" }, root);
  const grad = svg("radialGradient", { id: "oxo-knob-grad", cx: "0.35", cy: "0.3", r: "0.6", fx: "0.35", fy: "0.3" }, svg("defs", {}, defs));
  svg("stop", { offset: "0", class: "g0" }, grad);
  svg("stop", { offset: "1", class: "g1" }, grad);

  const title = el("div", "oxo-title", root);
  el("b", "", title).textContent = layout.title.name;
  el("i", "", title).textContent = layout.title.sub;
  el("span", "sp", title);
  el("span", "ver", title).textContent = layout.title.badge;

  for (const s of layout.sections) {
    const box = el("section", "oxo-sec", root);
    Object.assign(box.style, { left: s.x + "px", top: s.y + "px", width: s.w + "px", height: s.h + "px" });
    box.dataset.sec = s.key;
    el("h3", "", box).textContent = s.title;
    for (const it of s.items) DRAW[it.k](box, it);
  }

  let strip = null;
  if (cb.strip) {
    strip = el("section", "oxo-sec oxo-strip", root);
    Object.assign(strip.style, { left: "6px", top: layout.design.h + "px", width: W - 12 + "px", height: cb.strip.h + "px" });
    el("h3", "", strip).textContent = cb.strip.title;
  }

  // the bottom bar (Synth2's BottomBar: vol, the LCD with ◀ ▶, write, menu, the voice grid)
  const bb = layout.bottom;
  const bar = el("div", "oxo-bottom", root);
  Object.assign(bar.style, { left: bb.x + "px", top: bb.y + "px", width: bb.w + "px", height: bb.h + "px" });
  knob(bar, { id: "vol", label: "vol", x: 19, y: 31, size: 26 });
  const lcd = el("div", "oxo-lcd", bar);
  const l1 = el("div", "l1", lcd), l2 = el("div", "l2", lcd);
  const nav = el("div", "nav", lcd);
  for (const [t, d] of [["◀", -1], ["▶", 1]]) {
    const b = el("div", "oxo-pbtn", nav); b.textContent = t;
    b.addEventListener("click", () => cb.onProgram?.(d));
  }
  const wr = el("div", "oxo-pbtn red write", bar); wr.textContent = "write";
  wr.addEventListener("click", () => cb.onWrite?.());
  const mn = el("div", "oxo-pbtn menu", bar); mn.textContent = "menu";
  mn.addEventListener("click", () => cb.onMenu?.());
  const grid = el("div", "oxo-voices", bar);
  const cells = Array.from({ length: 32 }, () => el("i", "", grid));

  // ---- scale to the host width (never stretched) ---------------------------------------------------------------
  let scale = 1;
  function fit() {
    const avail = host.clientWidth || W;
    scale = Math.min(avail / W, 3);
    root.style.transform = `scale(${scale})`;
    frame.style.width = W * scale + "px";
    frame.style.height = H * scale + "px";
  }
  let pending = 0; // fit on the next frame: resizing the frame inside the observer would loop
  new ResizeObserver(() => { cancelAnimationFrame(pending); pending = requestAnimationFrame(fit); }).observe(host);
  fit();

  // ---- themes (Synth2's 13-colour palettes; the derived colours as Theme in SynthControls.swift) ------------------
  function hex(c) { return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)); }
  function rgb(a, k = 1, al = 1) { const [r, g, b] = a.map((n) => Math.round(n * k)); return al === 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${al})`; }
  function setTheme(name) {
    const t = layout.themes.find((x) => x.name === name) || layout.themes[0];
    const c = Object.fromEntries(Object.entries(t.colors).map(([k, v]) => [k, hex(v)]));
    const v = {
      panel: rgb(c.panel), header: rgb(c.header), "header-text": rgb(c.headerText), ink: rgb(c.label),
      "dim-ink": rgb(c.label, 1, 0.7), edge: rgb(c.panel, 0.36), "knob-body": rgb(c.knobBody),
      "knob-grad": rgb(c.knobGradient), "knob-dial": rgb(c.knobDial), "knob-rim": rgb(c.panel, 0.5, 0.45),
      ticks: rgb(c.label, 1, 0.3), button: rgb(c.button), "button-top": rgb(c.button, 1, 0.85), "led-on": rgb(c.led),
      "led-off": rgb(c.led, 0.3), "radio-on": rgb(c.radio), "radio-off": rgb(c.radio, 0.42),
      "disp-text": rgb(c.displayText), "disp-glow": rgb(c.displayText, 1, 0.5), "lcd-top": rgb(c.displayTop),
      "lcd-bottom": rgb(c.displayBottom), "divider": rgb(c.header, 1, 0.55),
    };
    for (const k in v) host.style.setProperty("--" + k, v[k]);   // (on the host: strips added beside the panel share them)
    host.style.background = v.panel;
    return t.name;
  }
  setTheme(layout.defaultTheme);

  return {
    root, values, strip,
    set,
    // vs: { id: value }. device: from the sim / FM-1, so a control edited here in the last HOLD_MS keeps its value
    setAll(vs, device = false) {
      const t = performance.now();
      for (const k in vs) {
        const id = isNaN(k) ? k : Number(k);
        if (!P[id] || vs[k] === values[id]) continue;
        if (device && t - (touched[id] || -1e9) < HOLD_MS) continue;
        set(id, vs[k]);
      }
    },
    setTheme,
    get themes() { return layout.themes.map((t) => t.name); },
    // themes beyond the layout's (Synth2's theme files, loaded by the page): { name, colors: { key: "#RRGGBB" } }.
    // A missing colour comes from the default theme, as Synth2's FromHexMap does; the same name is replaced.
    addTheme(name, colors) {
      const base = layout.themes.find((x) => x.name === layout.defaultTheme).colors, c = {};
      for (const k of layout.themeKeys) c[k] = /^#[0-9A-Fa-f]{6}$/.test(colors[k] || "") ? colors[k].toUpperCase() : base[k];
      const t = { name, colors: c, user: true }, i = layout.themes.findIndex((x) => x.name === name);
      if (i >= 0) layout.themes[i] = t; else layout.themes.push(t);
      return t;
    },
    removeTheme(name) { const i = layout.themes.findIndex((x) => x.name === name && x.user); if (i >= 0) layout.themes.splice(i, 1); },
    theme(name) { return layout.themes.find((x) => x.name === name); },
    themeKeys: layout.themeKeys,
    // one of the panel's widgets outside the layout (the EXTENDED strip): kind as the layout's, item with x, y
    widget(kind, parent, item) { return DRAW[kind](parent, item); },
    choiceText,
    setLcd(a, b) { l1.textContent = a; l2.textContent = b ?? ""; },
    setVoices(active, poly = 8) { cells.forEach((e, i) => { e.classList.toggle("on", i < active); e.classList.toggle("dim", i >= poly); }); },
    params: P,
  };
}
