#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
# Copyright (C) 2026 Kris Bishop (bk40-home)
# Build M-Vsynth2 on fm1-base: app/build/mvsynth2.fwsc (build.sh still builds the Dinghy one)
#   sh build-base.sh [--release X.Y]
#   FM1B_TOOLCHAIN   open (default): tidelands/pi32v2-llvm, fetched once, pinned, into ~/.pi32v2-llvm
#                    jieli: JieLi's, from JIELI_TOOLCHAIN (default ~/.jieli/toolchain)
#   MV_DEFS          "-DNAME=value .." for this build only (the README's "Build settings")
#   AC79_SDK         JieLi's AC79 SDK, for the package's boot files (default ~/fw-AC79_AIoT_SDK;
#                    without one: tools/get_sdk.sh)
set -e
cd "$(dirname "$0")"
TAG=pi32v2-23.1.8-6
SHA=18573c12d80b9c94d69b5a977e6a1f971d8c79729eec958a7bf882fe6d35a983
[ -f base/bsp/chip/fm1_sys.h ] || { echo "build-base.sh: base/ is empty or incomplete: git submodule update --init --recursive"; exit 1; }
[ -f third_party/fm1-kit/firmware/fk_base/fk_base.h ] || { echo "build-base.sh: third_party/fm1-kit is older than 0.5.0: git submodule update --init third_party/fm1-kit"; exit 1; }
PY="${PYTHON:-python3}"
"$PY" -c 'import PIL' 2>/dev/null || { echo "build-base.sh: $PY has no Pillow (pip3 install Pillow)"; exit 1; }
export AC79_SDK="${AC79_SDK:-$HOME/fw-AC79_AIoT_SDK}"
export FM1B_TOOLCHAIN="${FM1B_TOOLCHAIN:-open}"
if [ "$FM1B_TOOLCHAIN" = open ]; then
    if [ -z "$FM1B_OPEN_TC" ]; then
        D="$HOME/.pi32v2-llvm/$TAG"
        if [ ! -x "$D/bin/clang" ]; then
            F="pi32v2-llvm-${TAG#pi32v2-}-linux-x64.tar.xz"
            echo "build-base.sh: fetching $F (67 MB, once) into $D"
            mkdir -p "$D.new"
            curl --proto '=https' -fL --retry 3 -o "$D.tar.xz" "https://github.com/tidelands/pi32v2-llvm/releases/download/$TAG/$F"
            echo "$SHA  $D.tar.xz" | sha256sum -c - || { echo "build-base.sh: wrong checksum, not unpacked"; exit 1; }
            tar -xJf "$D.tar.xz" -C "$D.new" --strip-components=1
            [ -x "$D.new/bin/clang" ] || { echo "build-base.sh: no bin/clang in the package"; exit 1; }
            mv "$D.new" "$D"
        fi
        export FM1B_OPEN_TC="$D/bin"
    fi
else
    export JIELI_TOOLCHAIN="${JIELI_TOOLCHAIN:-$HOME/.jieli/toolchain}"
fi
echo "toolchain: $FM1B_TOOLCHAIN"
rm -f app/build_defs.h                          # (app.c and dsp.c take it where it is: this build only)
if [ -n "$MV_DEFS" ]; then
    trap 'rm -f app/build_defs.h' EXIT
    trap 'exit 1' HUP INT TERM
    for d in $MV_DEFS; do
        case "$d" in -D[A-Za-z_]*) ;; *) echo "build-base.sh: MV_DEFS: -DNAME or -DNAME=value, not '$d'"; exit 1;; esac
        d="${d#-D}"
        case "$d" in *=*) echo "#define ${d%%=*} ${d#*=}";; *) echo "#define $d 1";; esac
    done > app/build_defs.h
    echo "with $MV_DEFS"
fi
"$PY" base/tools/build.py app "$@"
