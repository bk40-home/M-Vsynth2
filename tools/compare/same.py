#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (C) 2026 Kris (bk40-home)
"""The firmware's engine against itself, byte for byte (tests/run_same.sh): every case of compare.py rendered by
tests/vs_render, then compared with a saved baseline. For a change that must not move the sound (a CPU saving): save
the baseline before it, check after it.

  python3 tools/compare/same.py VS_RENDER DIR --save      render into DIR/base
  python3 tools/compare/same.py VS_RENDER DIR [case ..]   render into DIR/now, compare with DIR/base

A case that differs prints its first differing frame and the difference's peak (dB under full scale); exit 1 if any."""
import subprocess, sys
from pathlib import Path
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import compare


def main():
    vs_bin, root = sys.argv[1], Path(sys.argv[2])
    save = "--save" in sys.argv[3:]
    names = [a for a in sys.argv[3:] if a != "--save"] or list(compare.CASES)
    out = root / ("base" if save else "now")
    out.mkdir(parents=True, exist_ok=True)
    differ = missing = 0
    for name in names:
        patch, events, seconds, _ = compare.CASES[name]
        s = out / f"{name}.txt"
        s.write_text(compare.script(patch, events, seconds))
        subprocess.run([vs_bin, str(s), str(out / f"{name}.f32")], check=True)
        if save:
            continue
        b = root / "base" / f"{name}.f32"
        if not b.exists():
            print(f"{name:<24} no baseline"); missing += 1; continue
        x, y = b.read_bytes(), (out / f"{name}.f32").read_bytes()
        if x == y:
            continue
        a, c = np.frombuffer(x, "<f4"), np.frombuffer(y, "<f4")
        n = min(len(a), len(c))
        d = np.nonzero(a[:n] != c[:n])[0]
        first = int(d[0]) // 2 if len(d) else n // 2
        peak = float(np.max(np.abs(a[:n] - c[:n]))) if n else 0.0
        print(f"{name:<24} DIFFERS from frame {first} (peak {20 * np.log10(max(peak, 1e-12)):.1f} dBFS)"
              + (f", length {len(a)} -> {len(c)}" if len(a) != len(c) else ""))
        differ += 1
    if save:
        print(f"same: {len(names)} cases saved in {out}")
        sys.exit(0)
    print(f"same: {len(names)} cases, {differ} differ, {missing} without a baseline")
    sys.exit(1 if differ or missing else 0)


if __name__ == "__main__":
    main()
