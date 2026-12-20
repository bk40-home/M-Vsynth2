#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Generate the web editor's panel layout from Oxo Synth2's own SwiftUI panel.

Oxo Synth2 (chab/oxo_synth2, MIT, Copyright (c) 2026 Francois Chabloz) draws Synth1's panel as code: a fixed 770 x 560
canvas, ten SectionBoxes, and one placement call per control (`knob(76, "det", 100, 36)` = Synth1 parameter id,
label, x, y in section coordinates). This script reads those calls instead of us copying them by hand, so the web
panel stays where Synth2's is (and where a Synth1 user's hands expect it) and can be regenerated when upstream moves.

  in   third_party/oxo_synth2/Shared/SynthPanelView.swift   the layout (never edited: third_party rule)
       third_party/oxo_synth2/Shared/SynthControls.swift    the bipolar knobs' centres (double-click reset aside)
       third_party/oxo_synth2/EditorCore/Themes.hpp         the factory colour themes
       firmware/gen/vs_params.h                             M-Vsynth2's ranges, INIT values, kinds, choice names
       tools/oxo_panel_overrides.json                       M-Vsynth2's changes on top (SH101, RAMP, title, ...)
  out  sim/oxo/panel-layout.json

Every recognised call becomes one item; a line that looks like a placement but matches no rule stops the script
(so an upstream change can't silently drop a control). Usage: python3 tools/oxo_panel_extract.py [--src DIR]
"""
import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NUM = r"-?\d+(?:\.\d+)?"


def num(s):
    f = float(s)
    return int(f) if f.is_integer() else f


def block(text, start):
    """The text of the brace block opening at or after `start`."""
    i = text.index("{", start)
    depth = 0
    for j in range(i, len(text)):
        if text[j] == "{":
            depth += 1
        elif text[j] == "}":
            depth -= 1
            if depth == 0:
                return text[i + 1:j]
    raise ValueError("unbalanced braces")


def balanced(s, i):
    """The call starting at s[i] (a name and its parenthesised arguments)."""
    depth = 0
    for j in range(i, len(s)):
        if s[j] == "(":
            depth += 1
        elif s[j] == ")":
            depth -= 1
            if depth == 0:
                return s[i:j + 1]
    raise ValueError("unbalanced: " + s)


def pos(line):
    m = re.search(r"\.(?:ui)?[pP]osition\(x: (" + NUM + r"), y: (" + NUM + r")\)", line)
    return (num(m.group(1)), num(m.group(2))) if m else None


def strings(s):
    return re.findall(r'"([^"]*)"', s)


def radio_opts(arg, vars_):
    """`radio(41, ["a", "b"], from: 1)` or a `let` name -> [{v, label}]."""
    arg = arg.strip()
    if arg in vars_:
        return vars_[arg]
    mv = re.match(r"radio\(\d+, (\w+)\.map\(\\\.label\)(?:, from: \d+)?\)", arg)
    if mv and mv.group(1) in vars_:
        return [dict(o) for o in vars_[mv.group(1)]]
    m = re.match(r"radio\((\d+), \[(.*?)\](?:, from: (\d+))?\)", arg)
    if not m:
        raise ValueError("radio options not understood: " + arg)
    base = int(m.group(3) or 0)
    return [{"v": base + i, "label": t} for i, t in enumerate(strings(m.group(2)))]


def kwarg(line, name, default=None, cast=num):
    m = re.search(name + r": (" + NUM + r"|true|false)", line)
    if not m:
        return default
    v = m.group(1)
    return v == "true" if v in ("true", "false") else cast(v)


WAVE = {"sine", "saw", "sawDown", "pulse", "square", "tri", "noise", "sampleHold", "smooth"}


def parse_section(body, vars_):
    items = []
    for raw in body.splitlines():
        line = raw.strip()
        if not line or line.startswith("//") or line in ("ZStack {", "}") or line.startswith("ForEach(dests"):
            continue
        m = re.match(r'knob\((\d+), "([^"]*)", (' + NUM + r"), (" + NUM + r")(?:, size: (" + NUM + r"))?\)$", line)
        if m:
            items.append({"k": "knob", "id": int(m.group(1)), "label": m.group(2), "x": num(m.group(3)),
                          "y": num(m.group(4)), "size": num(m.group(5) or 24)})
            continue
        m = re.match(r'(toggle|cycler)\((\d+), "([^"]*)", (' + NUM + r"), (" + NUM + r")(?:, w: (" + NUM + r"))?\)$", line)
        if m:
            items.append({"k": m.group(1), "id": int(m.group(2)), "label": m.group(3), "x": num(m.group(4)),
                          "y": num(m.group(5)), "w": num(m.group(6) or 40)})
            continue
        m = re.match(r"display\((\d+), (" + NUM + r"), (" + NUM + r")(.*)\)$", line)
        if m:
            rest = m.group(4)
            it = {"k": "display", "id": int(m.group(1)), "x": num(m.group(2)), "y": num(m.group(3)),
                  "w": kwarg(rest, "w", 30)}
            if kwarg(rest, "cycles", False):
                it["cycles"] = True
            if "typeMenu" in rest or "showEffectMenu" in rest:
                it["menu"] = True
            if "twoDigits" in rest:
                it["fmt"] = "02"
            items.append(it)
            continue
        m = re.match(r'label\("([^"]*)", (' + NUM + r"), (" + NUM + r")\)$", line)
        if m:
            items.append({"k": "label", "text": m.group(1), "x": num(m.group(2)), "y": num(m.group(3))})
            continue
        m = re.match(r"divider\((" + NUM + r"), (" + NUM + r"), (" + NUM + r"), (" + NUM + r")\)$", line)
        if m:
            items.append({"k": "divider", "x1": num(m.group(1)), "y1": num(m.group(2)),
                          "x2": num(m.group(3)), "y2": num(m.group(4))})
            continue
        p = pos(line)
        if line.startswith("Badge(") and p:
            it = {"k": "badge", "text": strings(line)[0], "x": p[0], "y": p[1]}
            idm = re.search(r"id: (\d+)\)", line)
            if idm:
                it["id"] = int(idm.group(1))
            items.append(it)
            continue
        if line.startswith("WaveRadio(") and p:
            shapes = [{"v": int(v), "icon": ic} for v, ic in re.findall(r"\((\d+), \.(\w+)\)", line)]
            assert all(s["icon"] in WAVE for s in shapes), line
            items.append({"k": "waveradio", "id": int(re.search(r"id: (\d+)", line).group(1)), "shapes": shapes,
                          "x": p[0], "y": p[1]})
            continue
        if line.startswith(("WaveDisplay(", "WaveCycle(")) and p:
            items.append({"k": "wavedisplay", "id": int(re.search(r"id: (\d+)", line).group(1)), "x": p[0], "y": p[1]})
            continue
        if line.startswith("LedRadio("):
            # options may be followed by modifiers on the next line (filter, arp): position read below
            m = re.search(r"id: (\d+), options: ", line)
            opt = balanced(line, m.end()) if line[m.end():].startswith("radio(") else re.match(r"\w+", line[m.end():]).group(0)
            it = {"k": "ledradio", "id": int(m.group(1)), "options": radio_opts(opt, vars_),
                  "horizontal": kwarg(line, "horizontal", False), "trailing": kwarg(line, "ledTrailing", False),
                  "labels": kwarg(line, "showLabels", True), "row": kwarg(line, "rowHeight", 13)}
            if p:
                it["x"], it["y"] = p
            items.append(it)
            continue
        if line.startswith(".position(") or line.startswith(".uiPosition("):
            # the previous LedRadio / VStack's position, on its own line
            assert items and "x" not in items[-1], "stray position: " + line
            items[-1]["x"], items[-1]["y"] = p
            continue
        if line.startswith("VStack(spacing: 0) {"):
            items.append({"k": "labels", "options": vars_["dests"], "row": 13})
            continue
        m = re.match(r"(ctrlSrc|ctrlAssign)\((\d+)\)", line)
        if m and p:
            items.append({"k": "src" if m.group(1) == "ctrlSrc" else "dst", "id": int(m.group(2)), "x": p[0],
                          "y": p[1], "w": 120})
            continue
        if line.startswith(("let ", "return SectionBox", "SectionBox")):
            continue
        sys.exit("oxo_panel_extract: line not understood (upstream changed?): " + line)
    for it in items:
        if it["k"] not in ("divider",) and "x" not in it:
            sys.exit("oxo_panel_extract: no position for " + json.dumps(it))
    return items


def parse_panel(swift):
    canvas = block(swift, swift.index("private var canvas: some View"))
    places = re.findall(r"(\w+)\.place\((\d+), (\d+), (\d+), (\d+)\)", canvas)
    sections = []
    for name, x, y, w, h in places:
        start = swift.index("private var " + name + ": some View")
        head = swift[start:swift.index("ZStack {", start)]
        vars_ = {}
        for vm in re.finditer(r"let (\w+) = radio\(", head):
            vars_[vm.group(1)] = radio_opts(balanced(head, vm.end() - 6), {})
        sb = re.search(r'SectionBox\(title: "([^"]+)", width: (\d+), height: (\d+)\)', head)
        body = block(swift, swift.index("ZStack {", start))
        sections.append({"key": name, "title": sb.group(1), "x": int(x), "y": int(y), "w": int(w), "h": int(h),
                         "items": parse_section(body, vars_)})
    m = re.search(r"BottomBar\(model: model\)\.place\((\d+), (\d+), (\d+), (\d+)\)", swift)
    bottom = dict(zip("xywh", map(int, m.groups())))
    targets = [int(t) for t in re.search(r"assignTargets = \[(.*?)\]", swift, re.S).group(1).replace("\n", " ").split(",") if t.strip()]
    ccnames = {int(k): v for k, v in re.findall(r'(\d+): "([^"]+)"', re.search(r"ccNames: \[Int: String\] = \[(.*?)\]", swift, re.S).group(1))}
    return sections, bottom, targets, ccnames


def parse_themes(hpp):
    keys = strings(re.search(r"kKeys = \{(.*?)\};", hpp, re.S).group(1))
    assert len(keys) == 13, keys
    themes = []
    for name, cols in re.findall(r'\{"([^"]+)", \{(0x[0-9A-Fa-f]{6}(?:, 0x[0-9A-Fa-f]{6}){12})\}\}', hpp):
        themes.append({"name": name, "colors": {k: "#" + c[2:].upper() for k, c in zip(keys, cols.split(", "))}})
    return keys, themes


def parse_params(h):
    params = []
    for m in re.finditer(r"\{(-?\d+), (-?\d+), (-?\d+), (-?\d+), VS_SEC_(\w+), VS_K_(\w+), (\d+), (\d+), \"([^\"]*)\"\},\s*/\* (\d+) ([^*]*)\*/", h):
        params.append({"id": int(m.group(10)), "min": int(m.group(1)), "max": int(m.group(2)), "def": int(m.group(3)),
                       "init": int(m.group(4)), "sec": m.group(5), "kind": m.group(6).lower(), "cc": int(m.group(7)),
                       "choice": int(m.group(8)), "label": m.group(9), "name": m.group(11).strip()})
    choice = strings(re.search(r"VS_CHOICE\[\d+\]\[8\] = \{(.*?)\};", h, re.S).group(1))
    for p in params:
        if p["kind"] == "enum":
            p["choices"] = choice[p["choice"]:p["choice"] + p["max"] - p["min"] + 1]
        del p["choice"]
    return params


def apply_overrides(sections, ov):
    by_key = {s["key"]: s for s in sections}
    for ch in ov.get("changes", []):
        sec = by_key[ch["section"]]
        hits = [it for it in sec["items"] if it["k"] == ch["k"] and it.get("id") == ch.get("id")]
        if ch["op"] == "append_option":
            assert len(hits) == 1, ch
            if all(o["label"] != ch["option"]["label"] for o in hits[0]["options"]):
                hits[0]["options"].append(ch["option"])
        elif ch["op"] == "add_if_missing":
            if not hits:
                sec["items"].append(ch["item"])
        else:
            raise ValueError("unknown override op " + ch["op"])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=str(ROOT / "third_party" / "oxo_synth2"))
    ap.add_argument("--params", default=str(ROOT / "firmware" / "gen" / "vs_params.h"))
    ap.add_argument("--out", default=str(ROOT / "sim" / "oxo" / "panel-layout.json"))
    a = ap.parse_args()
    src = Path(a.src)
    swift = (src / "Shared" / "SynthPanelView.swift").read_text(encoding="utf-8").replace("\r\n", "\n")
    hpp = (src / "EditorCore" / "Themes.hpp").read_text(encoding="utf-8").replace("\r\n", "\n")
    sections, bottom, targets, ccnames = parse_panel(swift)
    controls = (src / "Shared" / "SynthControls.swift").read_text(encoding="utf-8")
    centres = {int(k): int(v) for k, v in re.findall(r"(\d+): (\d+)", re.search(r"static let centres: \[Int: Int\] = \[(.*?)\]", controls, re.S).group(1))}

    # every placement call in the file must have become an item (count check, before overrides)
    calls = len(re.findall(r"^\s*(?:knob|toggle|cycler|display|label|divider)\(\d|^\s*(?:knob|toggle|cycler|display|label|divider)\(\"|^\s*(?:Badge|WaveRadio|WaveDisplay|WaveCycle|LedRadio)\(|^\s*ctrl(?:Src|Assign)\(\d", swift, re.M))
    calls += len(re.findall(r"^\s*VStack\(spacing: 0\) \{\s*\n\s*ForEach\(dests", swift, re.M))
    got = sum(len(s["items"]) for s in sections)
    if calls != got:
        sys.exit(f"oxo_panel_extract: {calls} placement calls in the Swift file, {got} items extracted")

    ov = json.loads((ROOT / "tools" / "oxo_panel_overrides.json").read_text(encoding="utf-8"))
    apply_overrides(sections, ov)
    keys, themes = parse_themes(hpp)
    params = parse_params(Path(a.params).read_text(encoding="utf-8"))

    placed = sorted({it["id"] for s in sections for it in s["items"] if "id" in it})
    extended = [p["id"] for p in params if p["id"] not in placed]
    out = {
        "generated": "tools/oxo_panel_extract.py: do not edit by hand",
        "credit": "Layout and themes from Oxo Synth2 (github.com/chab/oxo_synth2), MIT, (c) 2026 Francois Chabloz",
        "design": {"w": 770, "h": 560},
        "title": ov["title"],
        "sections": sections,
        "bottom": bottom,
        "assignTargets": targets,
        "ccNames": ccnames,
        "lfoIcons": ov["lfoIcons"],
        "centres": centres,
        "themeKeys": keys,
        "themes": themes,
        "defaultTheme": ov["defaultTheme"],
        "params": params,
        "extended": extended,
    }
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(f"oxo_panel_extract: {len(sections)} sections, {got} items from {calls} calls, {len(themes)} themes, "
          f"{len(placed)} params on the panel, extended: {extended} -> {a.out}")


if __name__ == "__main__":
    main()
