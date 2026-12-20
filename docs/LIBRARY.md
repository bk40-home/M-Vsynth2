# M-Vsynth2: patches to and from a computer

[Back to the README](../README.md) · [Website](https://bk40-home.github.io/M-Vsynth2/)

**The patch library, `docs/library.html`** (Chrome or Edge, Web MIDI; one self-contained page, nothing loaded from
anywhere, so it works hosted or opened from disk). What you have opened sits above, the FM-1's banks below, each bank
shown whole with every name in full:

- **Open** `.sy1` files, a folder (a Synth1 bank folder), a zip bank, or an exported library; drop them on the page
  too. The Synth2 Factory bank is built in. What you open is kept in this browser.
- **Find**: search names and tags (`cat:pad tag:warm colour:blue src:factory bank:u1 dup`), or click a category.
- **Drag** one patch or many onto a slot: they fill from there (**Empty slots only** skips filled ones). Drag inside a
  bank to move, Alt to copy; drag up to keep device patches in the library. `S` sends the selection to the slot in
  focus; `Del` clears; `Ctrl+Z` undoes.
- **Send** writes only what changed, each write acknowledged and read back; **Restore** puts a bank back as it was
  before the session's first send. **Read**, **Download** (a zip of `NNN.sy1`: a Synth1 bank folder as it stands, which
  opens in Synth2 and in Synth1), **Export library** (your sources, categories and tags).
- **Audition** (double-click or `Enter`) plays a patch on the FM-1 without saving it. **Patch details** (`I`): rename,
  colour, category, tags, the filter and amp envelope drawn.
- **Sandbox**: a pretend FM-1 inside the page, to try all of it with nothing plugged in.
- The six themes of the FM-1's screen. The page refuses an FM-1 running another firmware.

Old `.sy1` versions are converted on the way in, exactly as Synth2 converts them. USB only. The page is built by
`tools/gen_library_page.py` from fm1-kit's library (`third_party/fm1-kit/`, shared with the other FM-1 firmwares) and
M-Vsynth2's adapter (`library/`). `docs/bank.html`, the old bank page, now opens it.

From a terminal (`pip install mido python-rtmidi`): `python3 tools/sy1_xfer.py send FOLDER --bank 2`, `read --bank 2 OUT/`,
`play FILE.sy1`, `select 2 12`, `clear --bank 2 12`, `ident`.
The protocol: `firmware/src/vs_xfer.h`.

The factory bank is a folder, `tools/bank/factory/`: `python3 tools/make_bank.py` turns its `.sy1` files into
`firmware/gen/vs_factory.h`; rebuild the firmware after.
