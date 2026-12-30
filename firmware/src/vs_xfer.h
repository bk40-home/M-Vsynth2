/* SPDX-License-Identifier: GPL-3.0-only */
/* M-Vsynth2 patch transfer (proposal 6.2, decision 11): our own SysEx, under the non-commercial id 7D with an "MV"
 * signature (Synth1 never had hardware, so there is nothing to borrow). Main loop only.
 *
 * A message: F0 7D 4D 56 cmd data.. sum F7. sum = (128 - (cmd + data bytes) mod 128) mod 128. A record (vs_rec_t, 120
 * bytes, 8 of them not 7-bit: the routing words) travels 7-bit packed, 7 bytes in 8 (the first holds their top bits,
 * byte k's in bit k): 138 bytes. bb: a bank (0 FACTORY, 1..8 U1..U8), ss: a slot 0..127.
 * hk: HOME's four knobs (vs_patch.h), four 7-bit bytes after a record: a parameter id, or 7F (that knob's default).
 * The FM-1 sends them after every record; it takes a record with them or without (without: the defaults), so a
 * sender from before them still works, and a reader from before them sees one 7-byte group too many at the end of
 * the packed record (its unpack gives 3 bytes past the 120, which it does not read).
 * ow: the own parameters (vs_patch.h vs_own_get: LFO1 FADE, LFO2 FADE), VS_NOWN 7-bit bytes after hk, the same way:
 * sent after every hk, taken with or without (without: INIT). A reader from before them reads hk by place and
 * leaves what follows; a sender from before them sends none.
 *
 * To the FM-1:
 *   01 bb ss rec [hk [ow]]  WRITE  the patch into the slot (bank 1..8). The bank comes into RAM if it was not; flash at
 *                          the next silence (vs_prog.h). Acknowledged
 *   02 bb ss       CLEAR   the slot emptied. Acknowledged
 *   03 rec [hk [ow]]  PLAY    an audition: the patch plays now, nothing is saved. Acknowledged
 *   04 bb ss nn    READ    nn slots from ss (nn 0: to the bank's end): one DATA each, one a main-loop pass
 *   05             IDENT   answered with IDENT
 *   06 bb ss       SELECT  the bank and the slot, as the panel would (an empty slot: the bank only). Acknowledged
 *   07             LINK    answered with EDIT (what plays now), and from then on every change to what plays is
 *                          reported as an EDIT (at most one each VS_XF_LINK_GAP ms) until VS_XF_LINK_HOLD ms after
 *                          the last LINK: a page renews it. A PLAY while linked is taken as what the page has, so
 *                          it is not reported back (the simulator's Link FM-1, sim/link.js)
 *   08 on          LINK2   (v1.9) on 1: as LINK, but one value at a time: answered with STATE, then each change to
 *                          what plays comes as a VALUE (more than VS_XL_FEW at once, another patch or place: a
 *                          STATE). Renewed the same way. Of 07 and 08 the last one asked for is the one that runs.
 *                          on 0: ends either link. Acknowledged. Older firmware answers 08 with "a bad message"
 *   09 (id v v v)..  SET   (v1.9) 1 to VS_XL_SETS values into what plays, by VS_XL_* id: nothing is cut, no note ends.
 *                          Not reported back. Acknowledged: bb how many were set, ss the first id refused (st 2;
 *                          the others are set). st 3: a patch is still landing, none was set, send it again.
 *                          Linked or not
 * From the FM-1:
 *   11 bb ss rec hk ow  DATA  a slot as stored (empty: the record's empty mark, rec[16] = 7F; hk all 7F)
 *   15 text..      IDENT   "M-VSYNTH2 " the version, then 00, VS_NV, VS_NBANK
 *   17 rec hk ow   EDIT    what plays now (the edit buffer), linked only (07)
 *   18 bb ss fl th tl ch rec hk ow  STATE  (v1.9) what plays and from where: bank, slot, flags (VS_XL_FL_*), GLOBAL's
 *                          tempo (14 bits, the high 7 first), its MIDI channel (0 any, 1..16), then as EDIT. LINK2 only
 *   19 id v v v    VALUE   (v1.9) one thing changed on the FM-1. LINK2 only
 *                          v v v: 16 bits, the high 2, then 7, then 7; negative as two's complement (FFFF: -1)
 *   7F cmd bb ss st  ACK   st: 0 done, 1 a bad message (sum, length), 2 refused (FACTORY, a bank or slot out of
 *                          range), 3 busy (the bank in RAM has unsaved changes and something sounds: send it again)
 * A sender waits for each ACK (docs/bank.html, tools/sy1_xfer.py): nothing is lost, nothing waits longer than it
 * must. */
#pragma once
#include <stdint.h>
#include "vs_prog.h"
#include "vs_voice.h"

#define VS_XF_REC7 138u                         /* a record, 7-bit packed */
#define VS_XF_EXTRA (VS_HOME_N + VS_NOWN)      /* after a record: hk, ow */
#define VS_XF_MSG_MAX (13u + VS_XF_REC7 + VS_XF_EXTRA)  /* the longest, F0 .. F7: a STATE (F0 7D 4D 56 18, 6 bytes, rec hk ow sum F7) */

enum { VS_XF_WRITE = 1, VS_XF_CLEAR, VS_XF_PLAY, VS_XF_READ, VS_XF_IDENT, VS_XF_SELECT, VS_XF_LINK,
       VS_XF_LINK2, VS_XF_SET,
       VS_XF_DATA = 0x11, VS_XF_IDREP = 0x15, VS_XF_EDIT = 0x17, VS_XF_STATE, VS_XF_VALUE, VS_XF_ACK = 0x7F };
#define VS_XF_LINK_HOLD 30000u                 /* ms: a link lapses this long after the last LINK (a page renews at 20 s) */
#define VS_XF_LINK_GAP 50u                     /* ms: at most one EDIT report this often (the newest sound) */
/* SET's and VALUE's ids: a parameter (0..98 Synth1's, then our own: vs_params.h), or one of these. Fixed for good: a
 * plugin's saved projects hold them */
enum { VS_XL_HOME = 0x70,                       /* .. 0x73: HOME's KNOB 1..4: the id each turns, 7F its default */
       VS_XL_TEMPO = 0x74,                      /* GLOBAL TEMPO, 40..240 */
       VS_XL_EDITED = 0x75,                     /* 1: what plays is not what its slot holds (said only) */
       VS_XL_N };
_Static_assert(VS_NALL <= VS_XL_HOME, "a parameter's id is below the link's own");
#define VS_XL_FL_EDITED 1u                     /* STATE's flags */
#define VS_XL_FL_CLOCK 2u                      /* a MIDI clock sets the tempo now, not GLOBAL's */
#define VS_XL_SETS 30u                         /* values in one SET, at most */
#define VS_XL_FEW 8u                           /* more changes than this at once: a STATE */
enum { VS_XF_OK, VS_XF_BADMSG, VS_XF_REFUSED, VS_XF_BUSY };

typedef struct {
    uint16_t rx_n, tx_n;                        /* messages taken / sent (the screen counts them) */
    uint8_t ack[5], ack_due;                    /* the ACK to send (cmd bb ss st), and whether one is due */
    uint8_t ident_due;
    uint8_t rd_bank, rd_slot, rd_n;             /* a READ in progress: from where, how many left */
    int16_t select_bank, select_slot;           /* a SELECT for the app to carry out (-1: none) */
    uint8_t play_due;                           /* an audition waiting in play */
    vs_patch_t play;
    uint8_t link_req;                           /* a LINK came: the dump is due */
    uint32_t link_t, link_tx;                   /* the last LINK's ms, made odd: up to 1 ms ahead (0: not linked), the last report's */
    vs_rec_t link_has;                          /* what the page has (the last EDIT sent, or the PLAY it sent) */
    uint8_t link_home[VS_HOME_N];               /* .. and its HOME knobs (vs_home_get's bytes) */
    uint8_t link_own[VS_NOWN];                  /* .. and its own parameters (vs_own_get's bytes) */
    uint8_t link_two;                           /* the link is LINK2's: VALUE and STATE, not EDIT */
    uint8_t two_adopt;                          /* .. a PLAY came: the name that lands is the page's own */
    uint16_t two_v[VS_XL_N];                    /* .. what the page knows, by id */
    uint32_t two_place, two_name;               /* .. and the bank, slot and channel; the name, colour and star (a hash) */
    uint8_t set_n, set_id[VS_XL_SETS];          /* a SET for the app to carry out (vs_xfer_sets_done answers it) */
    int32_t set_v[VS_XL_SETS];
} vs_xfer_t;

/* what plays, for LINK2 */
typedef struct {
    const vs_patch_t *p;
    uint32_t bank, slot;
    uint8_t ch, tempo, edited, clock;
} vs_now_t;

void vs_xfer_init(vs_xfer_t *x);
/* one received SysEx (body: the bytes between F0 and F7, the 7D first). silent: nothing sounds (a bank change may
 * write the old one to flash). Returns 1 if it was ours */
int vs_xfer_rx(vs_xfer_t *x, vs_prog_t *g, const uint8_t *body, uint32_t n, int silent);
/* the next message to send into out (F0 .. F7): its length, 0 when none is due */
uint32_t vs_xfer_next(vs_xfer_t *x, vs_prog_t *g, uint8_t *out, uint32_t cap);
/* the link (07): an EDIT into out when one is due, its length, else 0. now: what plays; busy: a new sound is still
 * landing (nothing is reported then, so an old sound never goes back to the page); ms: the clock. Call it when
 * vs_xfer_next had nothing to send */
uint32_t vs_xfer_link(vs_xfer_t *x, const vs_patch_t *now, int busy, uint32_t ms, uint8_t *out, uint32_t cap);
/* LINK2 (08): a STATE or a VALUE into out when one is due, as vs_xfer_link; for the link that runs, one of the two
 * always gives 0 */
uint32_t vs_xfer_link2(vs_xfer_t *x, const vs_now_t *now, int busy, uint32_t ms, uint8_t *out, uint32_t cap);
/* a SET's value for a patch: 2 changed, 1 already so, 0 refused. The tempo is the app's */
int vs_xfer_set(vs_patch_t *p, uint32_t id, int32_t v);
/* the app carried out set_id / set_v (set_n of them): done how many, bad the first refused (< 0 none), busy: none was,
 * a patch is landing */
void vs_xfer_sets_done(vs_xfer_t *x, uint32_t done, int32_t bad, int busy);
/* the record packing, for the tests and the tools' mirror */
void vs_xfer_pack7(const uint8_t *in, uint32_t n, uint8_t *out);     /* n bytes -> n + ceil(n / 7) */
void vs_xfer_unpack7(const uint8_t *in, uint32_t n, uint8_t *out);   /* the inverse (n: the packed length) */
