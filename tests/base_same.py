#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (C) 2026 Kris (bk40-home)
"""M-Vsynth2 on fm1-base against M-Vsynth2 on Dinghy, on this computer: each script of tests/scripts played on both
simulators, every screen it asks for (shot) compared pixel for pixel, and the notes sent. tests/run_base.sh builds both.

  python3 tests/base_same.py DINGHY_SIM FM1BASE_SIM OUTDIR [script ..]

A script is Dinghy's (tests/host.c); it is put into fm1-base's words here (base/host/plat_host.c). fm1-base's start is
a second longer (the splash), so its events come BOOT ms later. The oscillators and LFOs run from power-on, so what the
screen draws live (HOME's scope; the LFO's dot and the pulse width in a page's picture) is at another point: a
difference inside that picture is said, not failed, and so is GLOBAL 2/4's USB knob, which Dinghy has not. Everything else has to be the same pixel for pixel.

The sound was compared by hand on 30 Dec 2026: with each event moved to the same audio block since power-on it is the
same sample for sample (INIT, PAD PWM Chorus: attack, release and tail)."""
import subprocess, sys
from pathlib import Path
import numpy as np
from PIL import Image

BOOT = 1000
BTN = "OCT- OCT+ FX SEL ENV LFO EDIT GLO HOME SAVE ARP SEQ PLAY REC".split()
ENC = "SELECT ALGO K1 K2 K3 K4 PRESET".split()
SKIP = {"smk37", "speak"}                        # the SMK-37 stays on Dinghy; the reader has run_speak.sh


def events(text):
    ev, end, held = [], None, 0
    for line in text.splitlines():
        w = line.split("#")[0].split()
        if len(w) < 2 or not w[0].isdigit():
            continue
        t, k, a = int(w[0]), w[1], w[2:]
        n = [int(x, 0) for x in a] if k not in ("sx", "syx") else a
        if k == "end":
            end = t
        elif k == "keys":
            ev.append((t, "keys", n[0]))
        elif k == "btn":
            ev.append((t, "press", BTN[n[0]])), ev.append((t + 1, "release", BTN[n[0]]))
        elif k in ("btndown", "btnup"):
            ev.append((t, "press" if k == "btndown" else "release", BTN[n[0]]))
        elif k == "clock":
            ev += [(t + i * 2500 // n[0], "cmd", "midi F8 00 00") for i in range(n[1])]
        elif k == "enc":
            ev.append((t, "cmd", f"spin {ENC[n[0]]} {n[1]}"))
        elif k in ("midi", "trs"):
            ev.append((t, "cmd", f"midi {'TRS ' if k == 'trs' else ''}{n[0]:02X} {n[1]:02X} {n[2]:02X}"))
        elif k == "touch":
            ev.append((t, "cmd", f"key {n[0]} down {n[1]} {n[2]}" if n[1] else f"key {n[0]} up"))
        elif k == "sx":
            ev.append((t, "cmd", "sysex " + " ".join(n)))
        elif k == "shot":
            ev.append((t, "shot", t))
        else:
            sys.exit(f"base_same: no words for: {line}")
    ev.sort(key=lambda e: e[0])
    return ev, end or ev[-1][0] + 500


def base_script(text):
    ev, end = events(text)
    out, now, held = ["wav n.wav"], 0, 0

    def to(t):
        nonlocal now
        if t > now:
            out.append(f"wait {t - now}")
            now = t
    for t, k, a in ev:
        to(t + BOOT - (4 if k == "shot" else 0))
        if k == "cmd":
            out.append(a)
            now += 2 if a.startswith("midi") else 1 if a.startswith("sysex") else 0
        elif k == "keys":
            for i in range(27):
                if (held ^ a) >> i & 1:
                    out.append(f"key {i} {'down' if a >> i & 1 else 'up'}")
            held = a
        elif k == "shot":
            for i in range(3):
                out.append(f"shot n-{a}-{i}.png")
                to(now + 4)
        else:
            out.append(f"{k} {a}")
            now += 2
    to(end + BOOT)
    return "\n".join(out + ["wavstop", "out"]) + "\n"


def rgb565(path):
    a = np.asarray(Image.open(path).convert("RGB")).astype(float)
    return np.rint(a * np.array([31, 63, 31]) / 255).astype(int)


def is_home(a):                                  # by its tag, top left: HOME's box ends at x 46, the pages' before it
    row = np.nonzero((a[4, :50] != a[0, 0]).any(-1))[0]
    return len(row) > 0 and row.max() == 46


def main():
    old, new, out = sys.argv[1], sys.argv[2], Path(sys.argv[3])
    here = Path(__file__).resolve().parent / "scripts"
    names = sys.argv[4:] or sorted(p.stem for p in here.glob("*.txt") if p.stem not in SKIP)
    bad = shots = 0
    for name in names:
        d = out / name
        d.mkdir(parents=True, exist_ok=True)
        for p in d.iterdir():
            p.unlink()
        text = (here / f"{name}.txt").read_text()
        (d / "base.txt").write_text(base_script(text))
        o = subprocess.run([old, str(d / "o"), str(here / f"{name}.txt")], capture_output=True, text=True)
        n = subprocess.run([new, "base.txt", "."], capture_output=True, text=True, cwd=d)
        (d / "old.log").write_text(o.stdout + o.stderr), (d / "new.log").write_text(n.stdout + n.stderr)
        want = sorted(t for t, k, _ in events(text)[0] if k == "shot")
        diff, live, usb = [], [], []
        for t in want:
            a = rgb565(d / f"o-{t}.ppm")
            m = min((np.abs(a - rgb565(d / f"n-{t}-{i}.png")).max(-1) > 0 for i in range(3)), key=lambda x: x.sum())
            if m.any():
                ys, xs = np.nonzero(m)
                top = 65 if is_home(a) else 24
                if xs.min() > 180 and ys.min() > 129 and (a[134:214, 184:238] != a[134, 184]).any(-1).sum() < 40:
                    usb.append(t)                # GLOBAL 2/4's KNOB 4: USB, on fm1-base only (an empty cell, a dot, on Dinghy)
                    continue
                (live if ys.min() >= top and ys.max() < 128 else diff).append((t, int(m.sum())))
        shots += len(want)
        bad += len(diff)
        print(f"{name:<12} {len(want):3} screens  " + ("ok" if not diff else "DIFFER at " + ", ".join(f"{t} ms ({px} px)" for t, px in diff))
              + (f"  (live picture: {', '.join(str(t) for t, _ in live)})" if live else "")
              + (f"  (the USB knob: {', '.join(map(str, usb))})" if usb else ""))
    print(f"base_same: {shots} screens, {bad} differ")
    return bad != 0


if __name__ == "__main__":
    sys.exit(main())
