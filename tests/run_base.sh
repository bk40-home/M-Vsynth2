#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (C) 2026 Kris (bk40-home)
# M-Vsynth2 on fm1-base (app/), on this computer: fm1-kit's fk_base tests, then both simulators built and every script
# of tests/scripts played on both (tests/base_same.py), and the USB host's (app/tests/usb.txt). Needs the submodules base/ and third_party/fm1-kit.
#   sh tests/run_base.sh [script ..]
set -e
cd "$(dirname "$0")/.."
OUT=build/base_same
mkdir -p "$OUT" build/host
[ -n "$1" ] || sh third_party/fm1-kit/firmware/fk_base/tests/run.sh
python3 base/tools/build.py app --host > "$OUT/build.log" 2>&1 || { tail -20 "$OUT/build.log"; exit 1; }
[ -n "$1" ] || { app/build/host/mvsynth2_host app/tests/usb.txt "$OUT" > "$OUT/usb.log" && echo "app/tests/usb.txt: ok"; } || { grep FAIL "$OUT/usb.log"; exit 1; }
cc -O2 -Wall -Wno-unused-function -DDINGHY_HOST -DAPP_VER='"dev"' -Ifirmware/hal -Ifirmware/src -Ifirmware/gen -o "$OUT/dinghy" firmware/src/mvsynth2.c firmware/src/vs_dsp.c
python3 tests/base_same.py "$PWD/$OUT/dinghy" "$PWD/app/build/host/mvsynth2_host" "$OUT" "$@"
