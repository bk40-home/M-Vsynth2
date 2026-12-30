/* SPDX-License-Identifier: GPL-3.0-only */
/* Copyright (C) 2026 Kris Bishop (bk40-home) */
/* M-Vsynth2 on fm1-base: the app is firmware/src/mvsynth2.c, unchanged but for MV_FM1BASE, on fm1-kit's fk_base.
 * The engine is dsp.c, built apart at -O2. */
#if defined(__has_include)
#if __has_include("build_defs.h")
#include "build_defs.h"                         /* build-base.sh's MV_DEFS */
#endif
#endif
#define MV_FM1BASE 1
#define APP_VER APP_VERSION
#include "../third_party/fm1-kit/firmware/fk_base/fk_base_names.h"
#include "../firmware/src/mvsynth2.c"

int vs_core1_start(uint32_t power_ok, uint32_t early);   /* dsp.c; no second core: vs_engine_render does all voices */
#define FK_BASE_START() (app_started = 0, usb_host = 0, usb_bad = 0, (void)vs_core1_start(1u, 0u))
#define FK_BASE_REDRAW() (need_full = 1)
#define FK_BASE_PANIC() vs_engine_all_off(&eng)
#define FK_BASE_SYSEX_OURS(p, n) ((n) >= 3u && (p)[0] == 0x7Du && (p)[1] == 0x4Du && (p)[2] == 0x56u)
#include "../third_party/fm1-kit/firmware/fk_base/fk_base_app.c"
