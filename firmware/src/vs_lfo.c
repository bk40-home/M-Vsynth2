/* SPDX-License-Identifier: GPL-3.0-only */
/* M-Vsynth2 LFOs (vs_lfo.h). Built in vs_dsp.c at -O2. */
#include "vs_lfo.h"
#include "vs_tables.h"

#define ONE30 (1 << 30)
#define LFO_SEED 0x2545F491u                    /* Lfo::kSeed */

static int32_t draw(vs_lfo_t *l)                /* the next random value: state x 2 / 2^32 - 1, Q30 */
{
    uint32_t s = l->st;
    s ^= s << 13; s ^= s >> 17; s ^= s << 5;
    l->st = s;
    return (int32_t)(s >> 1) - ONE30;
}
static void next(vs_lfo_t *l) { l->prev = l->cur; l->cur = draw(l); }

void vs_lfo_reset(vs_lfo_t *l)
{
    l->ph = 0;
    l->st = LFO_SEED;
    l->prev = draw(l);
    l->cur = draw(l);
}
void vs_lfo_restart(vs_lfo_t *l) { l->ph = 0; next(l); }

uint32_t vs_lfo_inc(uint32_t speed, int tempo, uint32_t bpm_q8)
{
    speed &= 127u;
    if (!tempo) return VS_LFO_INC_Q32[speed];
    return (uint32_t)(((uint64_t)bpm_q8 * VS_LFO_BEAT_Q48[speed * 30u / 128u]) >> 24);
}

void vs_lfo_render(vs_lfo_t *l, uint32_t n, uint32_t wave, uint32_t inc, int32_t *out, int32_t *steps, int32_t nsteps,
                   int amp)
{
    uint32_t i, ph = l->ph;
    const int64_t sn = nsteps;
    for (i = 0; i < n; i++) {
        int32_t v;
        uint32_t np;
        switch (wave) {
        case 0: v = ONE30 - (int32_t)(ph >> 1); break;                              /* 1 - 2p */
        case 1: v = ph < 0x80000000u ? (int32_t)ph - ONE30 : (int32_t)(((int64_t)3 << 30) - ph); break;   /* -1 + 4p, 3 - 4p */
        case 2: v = ph < 0x80000000u ? ONE30 : -ONE30; break;
        case 3: v = l->cur; break;
        case 4: {
            int32_t r = (int32_t)(((int64_t)(amp ? l->prev - l->cur : l->cur - l->prev) * (ph >> 1)) >> 31);   /* (|diff| up to 2.0) */
            v = amp ? -(l->cur + r) : l->prev + r;
            break;
        }
        case 6: v = (int32_t)(ph >> 1) - ONE30; break;                              /* ramp (rising saw): 2p - 1 */
        default: {                              /* sin(2 pi p) */
            uint32_t j = ph >> 22, fr = (ph >> 6) & 65535u;
            v = VS_SIN_Q30[j] + (int32_t)(((int64_t)(VS_SIN_Q30[j + 1u] - VS_SIN_Q30[j]) * fr) >> 16);
            break;
        }
        }
        out[i] = v;
        if (steps) {
            int64_t x = sn * v, s;              /* N v, Q30 */
            switch (wave) {
            case 0:                             /* floor((1 - p) (2N + 1)) - N, held to N */
                s = (int64_t)((((uint64_t)1 << 32) - ph) * (uint64_t)(2 * sn + 1) >> 32) - sn;
                if (s > sn) s = sn;
                break;
            case 1: s = ph < 0x80000000u ? x >> 30 : -((-x) >> 30); break;          /* rising floor, falling ceil */
            case 2: s = v > 0 ? sn : -sn; break;
            case 6:                             /* ramp: floor(p (2N + 1)) - N, held to N (saw's mirror) */
                s = (int64_t)((uint64_t)ph * (uint64_t)(2 * sn + 1) >> 32) - sn;
                if (s > sn) s = sn;
                break;
            case 3:
            case 4: s = x >> 30; break;
            default: s = x >= 0 ? (x + (1 << 28)) >> 30 : -((-x + (1 << 28)) >> 30); break;   /* sign x floor(|N v| + 1/4) */
            }
            steps[i] = (int32_t)s;
        }
        np = ph + inc;
        if (np < ph) next(l);                   /* a cycle's end: the next random value */
        ph = np;
    }
    l->ph = ph;
}

/* ---- the AMP grid (Lfo.hpp LfoAmpShaper, 863ec1d: a ramp's step worked out once per target) */
void vs_lfo_amp_reset(vs_lfo_amp_t *a)
{
    a->cur = a->latch = a->target = a->step = a->from = a->to = a->left = 0;
    a->since = 0; a->len = 32u; a->snap = 1; a->type = 255u;
}
void vs_lfo_amp_snap(vs_lfo_amp_t *a) { a->snap = 1; }

void vs_lfo_amp(vs_lfo_amp_t *a, int32_t *v, uint32_t n, uint32_t wave, uint32_t inc, uint32_t pos)
{
    const uint32_t knot = inc > VS_LFO_FAST_INC ? 32u : 64u;
    uint32_t i;
    if (wave != a->type) { a->snap = 1; a->type = (uint8_t)wave; }
    if (wave == 4u) return;                     /* smooth random: per frame */
    if (wave == 2u || wave == 3u) {             /* square, S&H: a linear ramp to the target, ending at the next 256 boundary */
        for (i = 0; i < n; i++, pos++) {
            const uint32_t o = pos & 255u;
            int32_t target;
            if (o == 0u || a->snap) a->latch = v[i];
            target = o < knot ? a->latch : v[i];
            if (a->snap) { a->cur = a->target = target; a->left = 0; a->snap = 0; }
            if (target != a->target || o == 0u) {
                a->left = (int32_t)(256u - o);  /* (at least 1: o < 256) */
                /* (halves: the difference of two Q30 values fits 32 bits; the last frame lands exactly on the target) */
                a->step = (((target >> 1) - (a->cur >> 1)) / a->left) * 2;
                a->target = target;
            }
            if (a->left > 0) a->cur = --a->left ? a->cur + a->step : a->target;
            v[i] = a->cur;
        }
        return;
    }
    for (i = 0; i < n; i++, pos++) {            /* saw, triangle, sine, ramp: a knot's value reached at the next knot */
        const uint32_t sh = a->len == 32u ? 5u : 6u;   /* (the ramp's own length: K may have changed since it began) */
        if ((pos & (knot - 1u)) == 0u || a->snap) {
            a->from = a->snap ? v[i] : a->since < a->len
                    ? a->from + (int32_t)(((int64_t)(a->to - a->from) * (int32_t)a->since) >> sh) : a->to;
            a->to = v[i]; a->since = 0; a->len = knot; a->snap = 0;
            v[i] = a->from;                     /* (since 0: the ramp's start) */
            a->since = 1;
            continue;
        }
        if (a->since < a->len) { v[i] = a->from + (int32_t)(((int64_t)(a->to - a->from) * (int32_t)a->since) >> sh); a->since++; }
        else v[i] = a->to;
    }
}
