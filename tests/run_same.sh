#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# The firmware's engine against itself, byte for byte (no Synth2, no FM-1): for a change that must not move the sound.
#   sh tests/run_same.sh --save        before the change: every compare case rendered into build/same/base
#   sh tests/run_same.sh [case ..]     after it: rendered again into build/same/now and compared with the baseline
# The cases are tools/compare/compare.py's; a case that differs shows where it starts and how loud the difference is.
set -e
cd "$(dirname "$0")/.."
OUT=${SAME_OUT:-build/same}                  # (SAME_OUT: somewhere faster, e.g. under WSL's own home)
mkdir -p "$OUT"
cc -std=c99 -O2 -Wall -Wextra -Werror -pedantic -Ifirmware/src -Ifirmware/gen -o "$OUT/vs_render" tests/vs_render.c
python3 tools/compare/same.py "$OUT/vs_render" "$OUT" "$@"
