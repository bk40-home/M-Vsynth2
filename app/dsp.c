/* SPDX-License-Identifier: GPL-3.0-only */
/* M-Vsynth2's engine on fm1-base: a unit of its own at -O2 (fm1.toml o2) */
#if defined(__has_include)
#if __has_include("build_defs.h")
#include "build_defs.h"                         /* build-base.sh's MV_DEFS */
#endif
#endif
#include "../firmware/src/vs_dsp.c"
