#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (C) 2026 Kris (bk40-home)
"""v1.9's link messages against a real FM-1 (firmware/src/vs_xfer.h: 08 LINK2, 09 SET, 18 STATE, 19 VALUE).

  py -m pip install mido python-rtmidi
  py tools/link_test.py [--port NAME] [--listen SECONDS]

Close everything that holds the FM-1's MIDI port first. It plays a chord for about 8 s, sweeps FREQ down and up in 200
steps over it, puts the patch back as it was, then prints what you turn on the FM-1 for --listen seconds (10)."""
import argparse, sys, time


def body(cmd, *data):
    b = [cmd, *data]
    return [0x7D, 0x4D, 0x56, *b, -sum(b) & 0x7F]


def value(i, v):
    v &= 0xFFFF
    return [i, v >> 14 & 3, v >> 7 & 0x7F, v & 0x7F]


class Link:
    def __init__(self, mido, inp, out):
        self.mido, self.i, self.o, self.seen = mido, inp, out, []

    def send(self, cmd, *data):
        self.o.send(self.mido.Message("sysex", data=body(cmd, *data)))

    def poll(self):
        for m in self.i.iter_pending():
            d = list(m.data) if m.type == "sysex" else []
            if d[:3] == [0x7D, 0x4D, 0x56] and sum(d[3:]) & 0x7F == 0:
                self.seen.append(d[3:-1])

    def wait(self, want, secs=1.0):
        end = time.time() + secs
        while time.time() < end:
            self.poll()
            for k, d in enumerate(self.seen):
                if want(d):
                    return self.seen.pop(k)
            time.sleep(0.0005)
        return None

    def set(self, *pairs):
        for _ in range(20):                      # (busy: a patch is landing, again)
            self.send(9, *(x for p in pairs for x in value(*p)))
            a = self.wait(lambda d: d[0] == 0x7F and d[1] == 9)
            if a is None or a[4] != 3:
                return a
            time.sleep(0.01)


def pick(names, want):
    hit = [n for n in names if want.lower() in n.lower()]
    return hit[0] if hit else None


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--port", default="vsynth2")
    ap.add_argument("--listen", type=float, default=10)
    a = ap.parse_args()
    try:
        import mido
        ins, outs = mido.get_input_names(), mido.get_output_names()
    except ImportError as e:
        sys.exit(f"{e}: py -m pip install mido python-rtmidi")
    i, o = pick(ins, a.port), pick(outs, a.port)
    if not i or not o:
        sys.exit(f"no port with '{a.port}' in its name. In: {ins}. Out: {outs}")
    bad = 0
    with mido.open_input(i) as inp, mido.open_output(o) as out:
        l = Link(mido, inp, out)
        l.send(5)
        d = l.wait(lambda d: d[0] == 0x15)
        print("firmware :", bytes(d[1:d.index(0)]).decode() if d else "no answer")
        l.send(8, 1)
        ack, st = l.wait(lambda d: d[0] == 0x7F and d[1] == 8), l.wait(lambda d: d[0] == 0x18)
        if not ack or ack[4] or not st:
            sys.exit("FAIL: LINK2 not taken: this firmware is older than v1.9")
        rec = st[7:]
        name = bytes((rec[g + 1 + k] for g in range(0, 24, 8) for k in range(7)))[:16].decode("ascii", "replace")
        raw = [b for g in range(0, 138, 8) for b in [x | (rec[g] >> k & 1) << 7 for k, x in enumerate(rec[g + 1:min(g + 8, 138)])]]
        was = raw[16 + 19]                       # FREQ (0..127), as stored
        print(f"plays    : {name.strip()}, bank {st[1]} slot {st[2] + 1}{', edited' if st[3] & 1 else ''}, tempo {st[4] << 7 | st[5]}, channel {st[6] or 'any'}")
        ch = max(st[6], 1) - 1
        chord = (48, 55, 60, 64)
        for n in chord:
            out.send(mido.Message("note_on", note=n, velocity=100, channel=ch))
        time.sleep(0.5)
        l.poll()
        l.seen.clear()
        t = [time.time()]
        for k in range(200):
            v = 127 - k if k < 100 else k - 72
            r = l.set((19, v))
            t.append(time.time())
            if r is None or r[4]:
                bad += 1
        gaps = sorted(1000 * (y - x) for x, y in zip(t, t[1:]))
        l.set((19, was))
        time.sleep(0.3)
        l.poll()
        echo = [d for d in l.seen if d[0] == 0x19 and d[1] == 19 or d[0] == 0x18]
        print(f"200 values: {200 - bad} taken, {bad} not. A value and its answer: {gaps[100]:.1f} ms, the slowest {gaps[-1]:.1f} ms")
        print(f"echoes   : {len(echo)} (should be 0)")
        time.sleep(1)
        for n in chord:
            out.send(mido.Message("note_off", note=n, velocity=0, channel=ch))
        r = l.set((19, 200))
        ok = r is not None and r[4] == 2 and r[3] == 19
        print("a bad value:", "refused, as it should be" if ok else f"FAIL {r}")
        print(f"now turn knobs and change patches on the FM-1 ({a.listen:.0f} s):")
        l.seen.clear()
        end = time.time() + a.listen
        while time.time() < end:
            l.poll()
            for d in l.seen:
                if d[0] == 0x19:
                    v = d[2] << 14 | d[3] << 7 | d[4]
                    print(f"  id {d[1]:3} = {v - 65536 if v >= 32768 else v}")
                elif d[0] == 0x18:
                    print(f"  another patch: bank {d[1]} slot {d[2] + 1}")
            l.seen.clear()
            time.sleep(0.005)
        l.send(8, 0)
    print("link_test:", "ok" if not bad and not echo and ok else "FAILED")
    return bool(bad or echo or not ok)


if __name__ == "__main__":
    sys.exit(main())
