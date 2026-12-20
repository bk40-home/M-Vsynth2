// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Kris (bk40-home)
//
// M-Vsynth2 online simulator: the firmware itself (WebAssembly, built by sim/build.sh with sim/mv_websim.c as its
// platform) run in real time; the panel drives it, the AudioWorklet plays it. As M-vance's sim/sim.js.
//   Link FM-1 (an FM-1 running M-Vsynth2 on USB, Chrome or Edge): the sim and the FM-1 hold the same sound both
//   ways (link.js, vs_xfer.h LINK / EDIT / PLAY). The sim is muted (you hear the FM-1); its knobs and buttons still
//   drive the sim, whose edits go to the FM-1, and the FM-1's own edits show here. The keys (and a MIDI keyboard)
//   play the FM-1, OCT moves their octave, PRESETS sends the FM-1 a Program Change (its new sound then comes here).
//   clock   the app's clock runs with the audio it renders, so pump() pulls real time's worth of frames every 8 ms
//           whether or not they are heard (before Start audio they are dropped): its screen and timers keep time
//   SysEx   what the app sends comes to M.onSysEx, a moment later (never while the app is mid-pass)
//   Synth2 panel (oxo/panel.js, oxo/patch.js): the page links the sim itself (LINK, renewed), so every change to what
//           the sim plays comes back as an EDIT and the panel shows it. A panel edit goes out as the parameter's CC
//           (vs_cc_apply: nothing restarts, a sweep is smooth), to the sim, or linked to the FM-1 (whose report then
//           brings the sim along); a parameter with no CC (the routing words, POLY, LFO FADE) goes as a PLAY.
//   EXTENDED (P2): the strip under the panel (name, colour, star, LFO FADEs, HOME's knobs) edits the sound as a PLAY;
//           WRITE puts it in a slot (vs_xfer.h WRITE, the slot's name read first); the LCD's second line reads out a
//           value as the FM-1 shows it (wsim_param_text); the library's Edit / Keep come over a BroadcastChannel.
import { Link, frame, parse, CMD } from './link.js?v=20261219232300';
import { createPanel } from './oxo/panel.js?v=20261219232300';
import { makePatch, unpack7, COLOURS, HOME_DEF, NAME } from './oxo/patch.js?v=20261219232300';

let M, pull, ctx, node, fbPtr, pullBuf;
let apiKeys, apiBtn, apiEnc, apiMidi, apiSysex, sxBuf;
// ---- the FM-1 and the link ----
let fm1Out = null, fm1Name = '';         // an FM-1 running M-Vsynth2 (found by name, confirmed by IDENT), its version
let link = null;                         // linked: link.js (null: the sim plays on its own)
let webOct = 0, progSel = 0, linkNote = '';
const held = new Int16Array(27).fill(-1);          // linked: the MIDI note each key sounds on the FM-1 (-1 = up)
const ENC_PRESETS = 6;                             // platform.c, the FM-1 layout
let owed = 0, lastT = 0, noteMask = 0;
const PULL_FRAMES = 2048;                // the scratch buffer (frames): at most this much a pump
const FS = 44100;                        // the engine's fixed rate (mv_websim.c FS)
const KEY0_MIDI = 53;                    // key 0 = F3; 27 keys up to G5
const BLACK = [1, 3, 6, 8, 10];          // black-key pitch classes
const indOf = {}, knobAng = {};          // enc id -> its indicator and angle (cosmetic)
// ---- the Synth2 panel ----
let panel = null, codec = null, cur = null;        // cur: the sound the panel shows (patch.js decode), null until heard
let gain = null, vol = 100;
let simLinkAt = -1e9, simHeard = false, simEdits = 0;
// the page's link to the sim: first LINK a second in (a LINK in the app's first moments can be answered and then
// forgotten: its later edits never came), then renewed every 5 s (the link lapses at 30 s, vs_xfer.h; a renewal's
// dump also mends anything missed, and a control being edited here ignores it, panel.js HOLD_MS)
const SIM_FIRST_MS = 1000, SIM_RENEW_MS = 5000;
const MIDI_CH = 0;                                 // the panel's CCs on channel 1 (an FM-1 or sim set to OMNI or 1 takes them)
const XF = { WRITE: 0x01, READ: 0x04, DATA: 0x11 };   // vs_xfer.h (link.js has PLAY, LINK, EDIT, ACK)
const NBANK = 8, NSLOT = 128;
let readout = null, readoutTimer = 0;             // the LCD's second line while a control is touched
let paramTextFn = null;                            // wsim_param_text, when the wasm has it
const ext = {};                                    // the EXTENDED strip's controls
const waiters = [];                                // transfer answers awaited: { dev, match(p), resolve }
const editCh = 'BroadcastChannel' in self ? new BroadcastChannel('mvsynth2-editor') : null;   // the library
let editToken = null;                              // the library slot being edited (its Keep), or null
// a parameter's section (vs_params.h VS_SEC_*) as the HOME lists group it, and the short form shown when picked
const TAG_RGB = [null, '#FF6B6B', '#6BB8FF', '#6BDB7A', '#FFD95A'];   // the colour tags as dots: none, red, blue, green, yellow
const SEC_NAME = { OSC1: 'Oscillator 1', SUB: 'Sub oscillator', OSC2: 'Oscillator 2', OSCC: 'Oscillators', MENV: 'Mod envelope',
  FILT: 'Filter', FENV: 'Filter envelope', AENV: 'Amp envelope', AMP: 'Amplifier', LFO1: 'LFO 1', LFO2: 'LFO 2',
  FX: 'Effect', EQ: 'Equalizer', DELAY: 'Delay', CHORUS: 'Chorus', VOICE: 'Voice', UNISON: 'Unison', CTRL: 'Control', ARP: 'Arpeggiator' };
const SEC_SHORT = { OSC1: 'OSC1', SUB: 'SUB', OSC2: 'OSC2', OSCC: 'OSC', MENV: 'M.ENV', FILT: 'FILT', FENV: 'F.ENV', AENV: 'A.ENV',
  AMP: 'AMP', LFO1: 'LFO1', LFO2: 'LFO2', FX: 'FX', EQ: 'EQ', DELAY: 'DLY', CHORUS: 'CHO', VOICE: 'VOICE', UNISON: 'UNI', CTRL: 'CTRL', ARP: 'ARP' };

async function boot() {
  if (typeof MVsynth2 !== 'function') {
    document.getElementById('mode').textContent = 'Not built: run sh sim/build.sh';
    return;
  }
  M = await MVsynth2({ locateFile: (path) => path + '?v=20261219232300' });   // the .wasm with the build stamp too
  pull    = M.cwrap('wsim_pull', 'number', ['number', 'number']);
  apiKeys = M.cwrap('wsim_keys', null, ['number']);
  apiBtn  = M.cwrap('wsim_btn',  null, ['number', 'number']);
  apiEnc  = M.cwrap('wsim_enc',  null, ['number', 'number']);
  apiMidi = M.cwrap('wsim_midi', null, ['number', 'number', 'number']);
  apiSysex = M.cwrap('wsim_sysex_in', null, ['number', 'number']);
  fbPtr   = M.ccall('wsim_fb', 'number', [], []);
  pullBuf = M._malloc(PULL_FRAMES * 2 * 4);     // float32 stereo, in the WASM heap
  sxBuf   = M._malloc(256);                     // a SysEx into the sim (the longest: a PLAY, 144 B)
  M.onMidiOut = () => {};
  M.onSysEx = (bytes) => { const m = new Uint8Array(bytes); queueMicrotask(() => fromSim(m)); };
  try { await initPanel(); }                        // (a panel that can't load leaves the sim running)
  catch (e) { console.error('Synth2 panel:', e); document.getElementById('oxo').textContent = 'Synth2 panel did not load: ' + e.message; }
  if (typeof M._wsim_param_text === 'function' && typeof M.UTF8ToString === 'function')
    paramTextFn = M.cwrap('wsim_param_text', 'number', ['number', 'number', 'number', 'number']);
  if (editCh) { editCh.onmessage = (e) => libraryMsg(e.data); editCh.postMessage({ type: 'ready' }); }
  setInterval(pump, 8);
  setInterval(simLinkTick, 500);
  setInterval(() => link && link.tick(), 30);
  document.getElementById('link').onchange = (e) => setLink(e.target.checked);
  wireInput();
  requestAnimationFrame(draw);
  document.getElementById('start').onclick = startAudio;   // audio needs a user gesture
}

function startAudio() {
  if (ctx) { ctx.resume(); return; }
  // the engine's fixed 44.1 kHz (a context's default 48 kHz would play sharp and drift)
  ctx = new AudioContext({ sampleRate: FS, latencyHint: 'interactive' });
  ctx.audioWorklet.addModule('audio-worklet.js?v=20261219232300').then(() => {
    node = new AudioWorkletNode(ctx, 'mvsynth2', { outputChannelCount: [2] });
    gain = ctx.createGain();
    node.connect(gain).connect(ctx.destination);
    setVol(vol);
    const b = document.getElementById('start');
    b.textContent = '♪ Audio on';
    b.classList.remove('primary');
    setMode();
  });
}

function sysexIn(m) {                            // a whole F0..F7 message into the sim (wsim_sysex_in)
  if (m.length > 256) return;
  M.HEAPU8.set(m, sxBuf);
  apiSysex(sxBuf, m.length);
}

// ---- the Synth2 panel ----
async function initPanel() {
  const layout = await (await fetch('oxo/panel-layout.json?v=20261219232300')).json();
  codec = makePatch(layout.params);
  panel = createPanel(document.getElementById('oxo'), layout, {
    onChange: (id, v) => { panelEdit(id, v); showReadout(id); },
    onHover: showReadout,
    onProgram: (d) => turn(ENC_PRESETS, d),
    onWrite: openWrite,
    onMenu: toggleMenu,
    strip: { title: 'M-Vsynth2', h: 52 },
  });
  buildStrip();
  try { vol = Number(localStorage.getItem('mvs-vol')) || 100; } catch {}
  panel.set('vol', vol);
  const sel = document.getElementById('oxoTheme');
  loadUserThemes();
  fillThemeList();
  let saved = null;
  try { saved = localStorage.getItem('oxo-theme'); } catch {}
  sel.value = panel.setTheme(saved || layout.defaultTheme);
  sel.onchange = () => pickTheme(sel.value);
  panel.setLcd('---: (starting)', '');
  panel.setVoices(0, 8);
  window.mvsSim = { panel, codec, cur: () => cur, edits: () => simEdits, turn, sysexIn, midi: (a, b, c) => apiMidi(a, b, c) };   // for the page tests
}

// ---- Synth2's theme files: a flat map { "panel": "#B7B79B", ... } named after the file, or its themes.json
// ({ "current": map, "saved": [{ "name", "colors": map }] }; EditorCore/Themes.hpp). Loaded ones are kept in the
// browser (oxo-user-themes) and listed after Synth2's own; "Save theme file" writes the one in use back out.
const USER_THEMES = 'oxo-user-themes';
const isHexMap = (o) => o && typeof o === 'object' && !Array.isArray(o) && Object.values(o).some((v) => /^#[0-9A-Fa-f]{6}$/.test(v));
function loadUserThemes() {
  let list = [];
  try { list = JSON.parse(localStorage.getItem(USER_THEMES)) || []; } catch {}
  for (const t of list) if (t && t.name && isHexMap(t.colors)) panel.addTheme(t.name, t.colors);
}
function saveUserThemes() {
  const list = panel.themes.map((n) => panel.theme(n)).filter((t) => t.user).map((t) => ({ name: t.name, colors: t.colors }));
  try { localStorage.setItem(USER_THEMES, JSON.stringify(list)); } catch {}
}
function fillThemeList() {
  const sel = document.getElementById('oxoTheme'), was = sel.value;
  sel.length = 0;
  for (const n of panel.themes) sel.add(new Option(n, n));
  if (was) sel.value = was;
}
function themesFromFile(fileName, text) {         // -> [{ name, colors }] ([] when it isn't one)
  let j;
  try { j = JSON.parse(text); } catch { return []; }
  const stem = fileName.replace(/\.json$/i, '');
  const out = [];
  if (j && Array.isArray(j.saved)) for (const t of j.saved) if (t && t.name && isHexMap(t.colors)) out.push({ name: String(t.name), colors: t.colors });
  if (j && isHexMap(j.current) && !out.length) out.push({ name: stem, colors: j.current });
  if (isHexMap(j)) out.push({ name: stem, colors: j });
  return out;
}
function loadThemeFiles() {
  const inp = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json', multiple: true });
  inp.onchange = async () => {
    let n = 0, last = null;
    for (const f of inp.files) for (const t of themesFromFile(f.name, await f.text())) {
      const name = panel.themes.includes(t.name) && !panel.theme(t.name).user ? t.name + ' (file)' : t.name;   // Synth2's own stay
      panel.addTheme(name, t.colors); last = name; n++;
    }
    saveUserThemes(); fillThemeList();
    if (last) pickTheme(last);
    readout = n ? `${n} theme${n > 1 ? 's' : ''} loaded` : 'No Synth2 theme in that file'; lcdUpdate();
    if (menuPop && !menuPop.hidden) fillMenu();
  };
  inp.click();
}
function saveThemeFile() {                        // the theme in use, as Synth2 writes one (keys sorted, compact)
  const t = panel.theme(document.getElementById('oxoTheme').value);
  const sorted = Object.fromEntries(Object.keys(t.colors).sort().map((k) => [k, t.colors[k]]));
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([JSON.stringify(sorted)], { type: 'application/json' })),
    download: t.name.replace(/[^A-Za-z0-9 ._-]/g, '') + '.json' });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function pickTheme(name) {                       // the header's Panel list and the menu button's, kept together
  const n = panel.setTheme(name);
  document.getElementById('oxoTheme').value = n;
  try { localStorage.setItem('oxo-theme', n); } catch {}
  if (menuPop && !menuPop.hidden) fillMenu();
}

// the panel's menu button: Synth2's menu (its colour themes), and the FM-1 panel shown or folded
let menuPop = null;
const layout0Default = () => panel.themes[0];
function toggleMenu() {
  if (!menuPop) {
    menuPop = document.createElement('div');
    menuPop.className = 'oxo-menu-pop';
    menuPop.hidden = true;
    panel.root.appendChild(menuPop);
    document.addEventListener('pointerdown', (e) => {
      if (!menuPop.hidden && !menuPop.contains(e.target) && !e.target.closest('.oxo-pbtn.menu')) menuPop.hidden = true;
    });
  }
  menuPop.hidden = !menuPop.hidden;
  if (!menuPop.hidden) fillMenu();
}
function fillMenu() {
  const cur = document.getElementById('oxoTheme').value, fm1 = document.getElementById('fm1view');
  menuPop.innerHTML = '<b>PANEL COLOURS</b>';
  const item = (text, fn, on = false) => {
    const d = menuPop.appendChild(document.createElement('div'));
    d.textContent = text; d.classList.toggle('on', on); d.onclick = fn;
    return d;
  };
  const mine = panel.themes.filter((n) => panel.theme(n).user);
  for (const n of panel.themes.filter((n) => !panel.theme(n).user)) item(n, () => pickTheme(n), n === cur);
  if (mine.length) {
    menuPop.appendChild(Object.assign(document.createElement('b'), { textContent: 'LOADED' }));
    for (const n of mine) {
      const d = item(n, () => pickTheme(n), n === cur);
      const x = d.appendChild(Object.assign(document.createElement('span'), { className: 'x', textContent: '×', title: 'Remove this theme from the list' }));
      x.onclick = (e) => {
        e.stopPropagation();
        panel.removeTheme(n); saveUserThemes(); fillThemeList();
        if (n === cur) pickTheme(layout0Default()); else fillMenu();
      };
    }
  }
  menuPop.appendChild(document.createElement('hr'));
  item('Load theme file…', loadThemeFiles);
  item('Save theme file', saveThemeFile);
  menuPop.appendChild(document.createElement('hr'));
  const f = menuPop.appendChild(document.createElement('div'));
  f.textContent = 'FM-1 panel (screen, encoders)'; f.classList.toggle('on', fm1.open);
  f.onclick = () => { fm1.open = !fm1.open; fillMenu(); };
}

// the sim's SysEx: the FM-1 link's (link.js), and, unlinked, its EDITs to the panel (linked, the panel follows link.cur)
function fromSim(m) {
  xferIn('sim', m);
  if (link) link.fromSim(m);
  const p = parse(m);
  if (!p || p.cmd !== CMD.EDIT) return;
  simHeard = true; simEdits++;
  if (!link) showPatch(p.data);
}
function simLinkTick() {                         // the page's own link to the sim, renewed
  const t = performance.now();
  if (t < SIM_FIRST_MS || t - simLinkAt < SIM_RENEW_MS) return;
  simLinkAt = t;
  sysexIn(frame(CMD.LINK));
}
function showPatch(data) {
  if (!panel) return;
  cur = codec.decode(data);
  panel.setAll(cur.values, true);
  stripUpdate();
  panel.setVoices(Math.min(popcount(noteMask), cur.values[94]), cur.values[94]);
  lcdUpdate();
}
function lcdUpdate() {
  if (!panel) return;
  panel.setLcd(cur ? cur.name || '(no name)' : '---: (starting)', readout || document.getElementById('mode').textContent);
}

// ---- the readout: a value as the FM-1's screen shows it (Synth2's ParamFormat, through the wasm), else the choice name
function paramText(id, v) {
  const P = codec.params[id];
  if (!P) return String(v);
  if (paramTextFn && typeof id === 'number') {
    const vals = cur ? cur.values : panel.values;
    const sync = id === 43 ? vals[67] : id === 48 ? vals[69] : 0;             // an LFO SPEED reads as a note value with TEMPO
    return M.UTF8ToString(paramTextFn(id, v, sync ? 1 : 0, vals[78] | 0));    // EFFECT LEVEL reads by the effect type
  }
  return panel.choiceText(id, v);
}
function showReadout(id) {
  const P = id === 'vol' ? null : codec.params[id];
  readout = id === 'vol' ? `VOL      ${panel.values.vol}` : `${P.label.padEnd(8)} ${paramText(id, panel.values[id])}`;
  clearTimeout(readoutTimer);
  readoutTimer = setTimeout(() => { readout = null; lcdUpdate(); }, 1500);
  lcdUpdate();
}

// ---- the transfer: a device's answers (ACK, DATA) awaited, from the sim or the FM-1
function xferIn(dev, m) {
  const p = parse(m);
  if (!p) return;
  for (const w of waiters.slice()) if (w.dev === dev && w.match(p)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(p); }
}
function expect(dev, match, ms = 1500) {
  return new Promise((resolve) => {
    const w = { dev, match, resolve };
    waiters.push(w);
    setTimeout(() => { const i = waiters.indexOf(w); if (i >= 0) { waiters.splice(i, 1); resolve(null); } }, ms);
  });
}
const target = () => (link && fm1Out ? 'fm1' : 'sim');              // where WRITE goes: linked, the FM-1
const sendTo = (dev, m) => (dev === 'fm1' ? fm1Out.send(m) : sysexIn(m));

// the whole sound as a PLAY (a meta change, or a parameter with no CC): linked through the link, else to the sim
function playSound(data) {
  cur = codec.decode(data);
  if (link) link.local(data); else sysexIn(frame(CMD.PLAY, data));
  stripUpdate();
  lcdUpdate();
}

// ---- EXTENDED: what Synth1's panel has no place for
function buildStrip() {
  const s = panel.strip;
  const at = (e, x, y = 32) => { e.classList.add('oxo-x'); e.style.left = x + 'px'; e.style.top = y + 'px'; s.appendChild(e); return e; };
  const mk = (tag, props = {}) => Object.assign(document.createElement(tag), props);
  const lab = (t) => mk('span', { className: 'k', textContent: t });

  const nb = at(mk('div'), 8);
  nb.append(lab('name'));
  ext.name = nb.appendChild(mk('input', { type: 'text', maxLength: NAME, spellcheck: false, title: 'The sound\'s name (16 characters, as the FM-1 shows it)' }));
  ext.name.addEventListener('change', () => cur && playSound(codec.encode(cur, {}, { name: ext.name.value })));
  ext.name.addEventListener('keydown', (e) => e.stopPropagation());                     // (typing doesn't play notes)

  // the patch's colour TAG (a .sy1's color=: the library and Synth2's patch list show it), not the panel's colours
  // (those are under the menu button): shown as a coloured dot, the closed list in that colour
  ext.colour = at(mk('select', { title: "The patch's colour tag, as the library and Synth2's patch list show it.\nThe panel's colours are under the menu button." }), 172);
  ext.colour.style.width = '78px';
  COLOURS.forEach((c, i) => {
    const o = new Option(`● ${c === 'default' ? 'no tag' : c}`, i);
    if (TAG_RGB[i]) o.style.color = TAG_RGB[i];
    ext.colour.add(o);
  });
  ext.colour.addEventListener('change', () => cur && playSound(codec.encode(cur, {}, { color: +ext.colour.value })));

  ext.fav = at(mk('div', { className: 'oxo-btn', title: 'A favourite: the FM-1\'s SEQ lists the starred sounds (issue #12)' }), 258);
  ext.favLed = ext.fav.appendChild(mk('i', { className: 'led' }));
  ext.fav.append('★');
  ext.fav.addEventListener('click', () => cur && playSound(codec.encode(cur, {}, { fav: !cur.fav })));

  panel.widget('knob', s, { id: 99, label: 'fade 1', x: 322, y: 26, size: 20 });            // LFO1 / LFO2 FADE (no CC)
  panel.widget('knob', s, { id: 100, label: 'fade 2', x: 358, y: 26, size: 20 });

  const hb = at(mk('div', { title: 'HOME\'s four knobs for this sound (GLO > HOME KNOBS on the FM-1)' }), 384);
  hb.append(lab('HOME'));
  ext.home = [0, 1, 2, 3].map((k) => {
    const sel = hb.appendChild(mk('select'));
    sel.style.width = '78px';
    sel.add(new Option(`(${['FREQ', 'RES', 'AMOUNT', 'GAIN'][k]})`, HOME_DEF));   // vs_home_default: the knob's own
    const groups = {};
    for (const p of Object.values(codec.params)) {
      if (!codec.homeOk(p.id)) continue;
      const g = SEC_NAME[p.sec] || p.sec;
      if (!groups[g]) groups[g] = sel.appendChild(Object.assign(document.createElement('optgroup'), { label: g }));
      groups[g].appendChild(new Option(`${SEC_SHORT[p.sec] || p.sec} ${p.label}`, p.id));
    }
    sel.addEventListener('change', () => {
      if (!cur) return;
      const hk = cur.hk.slice(); hk[k] = +sel.value;
      playSound(codec.encode(cur, {}, { hk }));
    });
    return sel;
  });

  ext.keep = mk('div', { className: 'oxo-btn hidden', textContent: 'Keep in library', title: 'Put this sound back in the library slot it came from (Send there writes it)' });
  Object.assign(ext.keep.style, { position: 'absolute', right: '6px', top: '1px', height: '14px', fontSize: '9.5px' });
  s.appendChild(ext.keep);
  ext.keep.addEventListener('click', () => {
    if (!cur || !editToken || !editCh) return;
    editCh.postMessage({ type: 'keep', token: editToken, data: Array.from(codec.encode(cur)) });
    readout = 'Kept in the library (Send there to write it)'; lcdUpdate();
  });
}
function stripUpdate() {
  if (!cur || !ext.name) return;
  if (document.activeElement !== ext.name) ext.name.value = cur.name;
  ext.colour.value = cur.color;
  ext.colour.style.color = TAG_RGB[cur.color] || '';
  ext.favLed.classList.toggle('on', cur.fav);
  cur.hk.forEach((b, k) => { ext.home[k].value = codec.homeOk(b) ? b : HOME_DEF; });
  ext.keep.classList.toggle('hidden', !editToken);
}

// ---- WRITE: the sound into a user slot of the sim, or linked of the FM-1, its current name read first
let dlg = null;
function openWrite() {
  if (!cur) return;
  if (!dlg) {
    dlg = document.createElement('div');
    dlg.className = 'oxo-dlg';
    dlg.innerHTML = '<b>WRITE</b><span>to</span><span><select data-k="bank"></select> slot <input data-k="slot" type="number" min="1" max="128" style="width:56px"></span>' +
      '<span>now</span><span data-k="was">…</span><span>name</span><input data-k="name" maxlength="16" spellcheck="false">' +
      '<div class="row"><span data-k="msg"></span><div class="oxo-btn" data-k="cancel">cancel</div><div class="oxo-btn red" data-k="go">write</div></div>';
    panel.root.appendChild(dlg);
    const q = (k) => dlg.querySelector(`[data-k="${k}"]`);
    for (let b = 1; b <= NBANK; b++) q('bank').add(new Option('U' + b, b));
    dlg.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') dlg.hidden = true; });
    q('bank').onchange = q('slot').onchange = () => readSlot();
    q('cancel').onclick = () => { dlg.hidden = true; };
    q('go').onclick = doWrite;
  }
  const q = (k) => dlg.querySelector(`[data-k="${k}"]`);
  let last = { bank: 1, slot: 1 };
  try { last = JSON.parse(localStorage.getItem('mvs-write')) || last; } catch {}
  q('bank').value = last.bank; q('slot').value = last.slot;
  q('name').value = cur.name;
  q('msg').textContent = `to the ${target() === 'fm1' ? 'FM-1' : 'sim (gone when the page closes: keep it in the library)'}`;
  dlg.hidden = false;
  readSlot();
}
function dlgPick() {
  const q = (k) => dlg.querySelector(`[data-k="${k}"]`);
  const bank = +q('bank').value, slot = Math.max(1, Math.min(NSLOT, Math.round(+q('slot').value || 1)));
  q('slot').value = slot;
  return { bank, ss: slot - 1, slot };
}
async function readSlot() {
  const { bank, ss } = dlgPick(), dev = target(), was = dlg.querySelector('[data-k="was"]');
  was.textContent = '…';
  sendTo(dev, frame(XF.READ, [bank, ss, 1]));
  const p = await expect(dev, (p) => p.cmd === XF.DATA && p.data[0] === bank && p.data[1] === ss);
  if (!p) { was.textContent = '(no answer)'; return; }
  const rec = unpack7(Array.from(p.data.subarray(2, 2 + 138)));
  was.textContent = rec[NAME] === 0x7f ? '(empty)' : String.fromCharCode(...rec.slice(0, NAME)).trimEnd();
}
async function doWrite() {
  const q = (k) => dlg.querySelector(`[data-k="${k}"]`), msg = q('msg');
  const { bank, ss, slot } = dlgPick(), dev = target();
  const name = q('name').value;
  if (name !== cur.name) playSound(codec.encode(cur, {}, { name }));           // the new name plays too
  const data = codec.encode(cur);
  for (let tries = 0; tries < 6; tries++) {
    msg.textContent = tries ? `busy: again (${tries})…` : 'writing…';
    sendTo(dev, frame(XF.WRITE, [bank, ss, ...data]));
    const a = await expect(dev, (p) => p.cmd === CMD.ACK && p.data[0] === XF.WRITE);
    const st = a ? a.data[3] : -1;
    if (st === 3) { await new Promise((r) => setTimeout(r, 400)); continue; }    // something sounds: as the library does
    if (st === 0) {
      try { localStorage.setItem('mvs-write', JSON.stringify({ bank, slot })); } catch {}
      dlg.hidden = true;
      readout = `Written: U${bank}-${String(slot).padStart(3, '0')}`; clearTimeout(readoutTimer);
      readoutTimer = setTimeout(() => { readout = null; lcdUpdate(); }, 3000);
      lcdUpdate();
      return;
    }
    msg.textContent = st < 0 ? 'no answer' : st === 2 ? 'refused (bank or slot)' : 'a bad message';
    return;
  }
  msg.textContent = 'still busy: stop playing and try again';
}

// ---- the library (docs/library.html): Edit ▸ sends a slot here, Keep in library sends it back
function libraryMsg(m) {
  if (!m || m.type !== 'edit' || !Array.isArray(m.data)) return;
  if (!panel) return;
  const data = new Uint8Array(m.data);
  editToken = m.token;
  if (link) link.local(data); else sysexIn(frame(CMD.PLAY, data));
  showPatch(data);
  editCh.postMessage({ type: 'got', token: m.token });
  readout = 'From the library: Keep in library puts it back'; lcdUpdate();
}
const popcount = (x) => { let n = 0; for (; x; x &= x - 1) n++; return n; };

// a panel edit: its CC (to the FM-1 when linked, else the sim), or, with none, the whole sound as a PLAY
function panelEdit(id, v) {
  if (id === 'vol') { setVol(v); return; }
  if (!cur) return;                              // (nothing heard from the sim yet: the next EDIT puts it back)
  cur.values[id] = v;
  if (codec.hasCc(id)) {
    const msg = [0xb0 | MIDI_CH, codec.params[id].cc, codec.ccValue(id, v)];
    if (link && fm1Out) fm1Out.send(msg); else apiMidi(msg[0], msg[1], msg[2]);
    return;
  }
  playSound(codec.encode(cur));
}
function setVol(v) {
  vol = v;
  try { localStorage.setItem('mvs-vol', String(v)); } catch {}
  if (gain) gain.gain.value = 1.6 * (v / 127) ** 2;                // 100 (the default) = unity, near enough
}

// ---- the mode line, the switch ----
function setMode() {
  const el = document.getElementById('mode');
  const oct = `oct ${webOct >= 0 ? '+' : ''}${webOct}`;
  el.textContent = link ? (link.cur ? `● Linked to FM-1 · ${link.name || 'no name'} · ${oct}` : 'Linking to FM-1…')
    : linkNote || (fm1Out ? `${ctx ? 'Playing' : 'Emulator'} · FM-1 found (${fm1Name})` : ctx ? 'Playing' : 'Emulator');
  el.className = link && link.cur ? 'mode on' : 'mode';
  const sw = document.getElementById('link');
  sw.disabled = !fm1Out; sw.checked = !!link;
  document.getElementById('linkBox').className = fm1Out ? 'link' : 'link off';
  lcdUpdate();
}

// Link FM-1 on: the FM-1's sound comes into the sim, the sim is muted, the keys play the FM-1; off: the sim plays its
// own again (the FM-1 keeps what it has; its link lapses 30 s later)
function setLink(on) {
  if (on && !fm1Out) on = false;
  if (on === !!link) { setMode(); return; }
  for (let k = 0; k < 27; k++) noteSet(k, false);                  // no note left hanging, where it plays now
  noteMask = 0; apiKeys(0);
  linkNote = '';
  link = on ? new Link({ simSend: sysexIn, fm1Send: (m) => fm1Out.send(m), onChange: linkChanged }) : null;
  if (!on) held.fill(-1);
  setMode();
}
function linkChanged(why) {
  if (why === 'nolink') {                       // an FM-1 with an older M-Vsynth2 (no LINK): said so
    link = null;
    linkNote = "This FM-1's firmware has no link: update M-Vsynth2 on it";
  }
  if (link && link.cur) showPatch(link.cur);    // adopt / edit: the panel shows what both now have
  setMode();
}

// pull only as much audio as real time has advanced (never back up)
function pump() {
  const now = performance.now();
  if (lastT === 0) lastT = now;
  owed += (now - lastT) * FS / 1000;
  lastT = now;
  if (owed > PULL_FRAMES) owed = PULL_FRAMES;
  const want = Math.floor(owed);
  if (want <= 0) return;
  const n = pull(pullBuf, want);
  owed -= n;
  if (n > 0 && node && !link)                   // (linked: muted, you hear the FM-1)
    node.port.postMessage(new Float32Array(M.HEAPF32.subarray(pullBuf >> 2, (pullBuf >> 2) + n * 2)));
}

const canvas = document.getElementById('screen');
const c2d = canvas.getContext('2d');
const img = c2d.createImageData(240, 240);
function draw() {
  const px = M.HEAPU16.subarray(fbPtr >> 1, (fbPtr >> 1) + 240 * 240);
  const d = img.data;
  for (let i = 0; i < 240 * 240; i++) {
    const v = px[i];                            // RGB565
    d[i * 4]     = ((v >> 11) & 31) * 255 / 31;
    d[i * 4 + 1] = ((v >> 5) & 63) * 255 / 63;
    d[i * 4 + 2] = (v & 31) * 255 / 31;
    d[i * 4 + 3] = 255;
  }
  c2d.putImageData(img, 0, 0);
  requestAnimationFrame(draw);
}

// ---- the keys (bit 0 = F3), an encoder detent, a panel button ----
function noteSet(k, on) {
  if (k < 0 || k > 26) return;
  if (link && fm1Out) {                          // linked: the key plays the FM-1, in webOct's octave
    if (on) {
      const n = KEY0_MIDI + k + 12 * webOct;
      if (n >= 0 && n < 128) { held[k] = n; fm1Out.send([0x90, n, 100]); }
    } else if (held[k] >= 0) {
      fm1Out.send([0x80, held[k], 0]); held[k] = -1;               // off the exact note sent (the octave may have moved)
    }
    const el = document.querySelector(`.key[data-k="${k}"]`);
    if (el) el.classList.toggle('on', on);
    return;
  }
  noteMask = on ? (noteMask | (1 << k)) : (noteMask & ~(1 << k));
  apiKeys(noteMask);
  if (panel && cur) panel.setVoices(Math.min(popcount(noteMask), cur.values[94]), cur.values[94]);
  const el = document.querySelector(`.key[data-k="${k}"]`);
  if (el) el.classList.toggle('on', on);
}
function turn(id, dir) {
  if (link && fm1Out && id === ENC_PRESETS) {    // linked: PRESETS changes the FM-1's program (its sound then comes)
    progSel = (progSel + dir + 128) % 128;
    fm1Out.send([0xc0, progSel]);
  } else apiEnc(id, dir);
  const el = indOf[id];
  if (el) { knobAng[id] = (knobAng[id] || 0) + dir * 20; el.style.transform = `rotate(${knobAng[id]}deg)`; }
}

function buildKeyboard() {
  const host = document.getElementById('keys');
  host.innerHTML = '';
  const WW = 34, BW = 22, blacks = [];
  let x = 0;
  for (let k = 0; k < 27; k++) {
    const isBlack = BLACK.includes((KEY0_MIDI + k) % 12);
    const el = document.createElement('div');
    el.className = 'key ' + (isBlack ? 'black' : 'white');
    el.dataset.k = k;
    el.style.left = (isBlack ? x - BW / 2 : x) + 'px';
    if (!isBlack) x += WW; else blacks.push(el);
    el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.setPointerCapture?.(e.pointerId); noteSet(k, true); });
    const up = () => noteSet(k, false);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('pointerleave', (e) => { if (e.buttons) up(); });
    host.appendChild(el);
  }
  blacks.forEach((b) => host.appendChild(b));
  host.style.width = x + 'px';
}

// a rotary encoder: drag (up = clockwise), scroll, or focused: arrow keys
function wireKnob(el) {
  const id = +el.dataset.enc;
  indOf[id] = el.querySelector('.ind');
  let dragging = false, acc = 0;
  el.addEventListener('wheel', (e) => { turn(id, e.deltaY < 0 ? 1 : -1); e.preventDefault(); }, { passive: false });
  el.addEventListener('pointerdown', (e) => { dragging = true; acc = 0; el.setPointerCapture(e.pointerId); el.focus(); });
  el.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    acc += e.movementY;
    while (acc <= -6) { turn(id, 1); acc += 6; }
    while (acc >= 6)  { turn(id, -1); acc -= 6; }
  });
  const end = () => { dragging = false; };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('keydown', (e) => {
    const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (d) { turn(id, d); e.preventDefault(); e.stopPropagation(); }
  });
}

function wireInput() {
  const ROW = 'zsxdcvgbhnjm,l.;/';          // the computer keys (a piano row from Z = F3)
  addEventListener('keydown', (e) => {
    if (e.target.closest('input[type=text], input[type=search], select, textarea')) return;   // (a checkbox: keys still play)
    const i = ROW.indexOf(e.key.toLowerCase());
    if (i >= 0 && !e.repeat) { noteSet(i, true); return; }
    if (e.key === '[') { pressBtn(0, 1); pressBtn(0, 0); }        // OCT -
    if (e.key === ']') { pressBtn(1, 1); pressBtn(1, 0); }        // OCT +
  });
  addEventListener('keyup', (e) => { const i = ROW.indexOf(e.key.toLowerCase()); if (i >= 0) noteSet(i, false); });

  buildKeyboard();
  document.querySelectorAll('.knob[data-enc]').forEach(wireKnob);
  document.querySelectorAll('button[data-btn]').forEach((el) => {
    const id = +el.dataset.btn;
    let down = false;
    const up = () => { if (down) { down = false; pressBtn(id, 0); el.classList.remove('on'); } };
    el.addEventListener('pointerdown', () => { down = true; pressBtn(id, 1); el.classList.add('on'); });
    el.addEventListener('pointerup', up);
    el.addEventListener('pointerleave', up);
  });

  // WebMIDI with SysEx (for the link): an FM-1 found by name and confirmed by IDENT as running M-Vsynth2 (an FM-1
  // running M-vance or another firmware is not offered); re-scanned on hot-plug.
  //   from the FM-1     its SysEx -> the link (or its IDENT); its Program Changes -> the program shown
  //   another input     (a keyboard) plays the sim, or, linked, the FM-1
  if (navigator.requestMIDIAccess) {
    const FM1_NAME = /felucca|fm-?1|m-?vsynth|m-?vave|dinghy/i;
    navigator.requestMIDIAccess({ sysex: true }).then((access) => {
      const scan = () => {
        let cand = null;
        for (const o of access.outputs.values()) if (FM1_NAME.test(o.name || '')) cand = o;
        for (const inp of access.inputs.values()) {
          const fromFm1 = FM1_NAME.test(inp.name || '');
          inp.onmidimessage = (m) => {
            const d = m.data;
            if (fromFm1) {
              if (d[0] === 0xf0) {
                xferIn('fm1', d);
                const p = parse(d);
                if (p && p.cmd === CMD.IDREP) {                   // "M-VSYNTH2 <version>": this one can link
                  const id = String.fromCharCode(...p.data).split('\0')[0];
                  if (/^M-VSYNTH2/.test(id)) { fm1Out = cand; fm1Name = id.replace('M-VSYNTH2', '').trim() || 'M-Vsynth2'; setMode(); }
                } else if (link) link.fromFm1(new Uint8Array(d));
              } else if ((d[0] & 0xf0) === 0xc0) progSel = d[1];
              return;
            }
            if (d.length !== 3) return;
            if (link && fm1Out) fm1Out.send(d);                    // linked: a keyboard plays the FM-1
            else apiMidi(d[0], d[1], d[2]);
          };
        }
        if (!cand) { if (fm1Out) { fm1Out = null; if (link) setLink(false); setMode(); } return; }
        if (cand !== fm1Out) cand.send(frame(CMD.IDENT));          // which firmware? (the answer above)
      };
      scan();
      access.onstatechange = scan;
    }).catch(() => {});
  }
}

// a panel button: linked, OCT moves the octave the keys play the FM-1 in; every other button drives the sim (its
// pages: what the knobs edit, on the FM-1 too through the link)
function pressBtn(id, down) {
  if (link && (id === 0 || id === 1)) {
    if (down) { webOct = id === 0 ? Math.max(-3, webOct - 1) : Math.min(3, webOct + 1); setMode(); }
    return;
  }
  apiBtn(id, down);
}

boot();
