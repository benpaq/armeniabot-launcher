/* Stand-in guest for the browser rollback test: a tiny "game" in the style of the
   recompiler's output (all guest state in c->r / guest memory, nothing in C locals across
   calls), with four threads, a decrementer-driven scheduler and OSSaveContext/OSLoadContext
   switches, so the runtime's thread, memory and device checkpoints get real work. */
#include "recomp_funcs.h"
#include <setjmp.h>
void rb_boundary(CPU* c);
uint32_t rb_input(void);
void hle_mtspr(CPU* c, uint32_t spr, uint32_t v);

#define S 0x80101000u
#define READY (S + 4u)
#define CTX(i) (0x80100000u + (uint32_t)(i) * 0x400u)
#define PERIOD 168750u   /* TB/240: four ticks a field */
#define PROLOGUE() do { uint32_t sp_ = c->r[1]; ST32(sp_ + 4u, c->lr); ST32(sp_ - 48u, sp_); c->r[1] = sp_ - 48u; \
    ST32(c->r[1] + 8u, c->r[28]); ST32(c->r[1] + 12u, c->r[29]); ST32(c->r[1] + 16u, c->r[30]); ST32(c->r[1] + 20u, c->r[31]); } while (0)
#define EPILOGUE() do { c->r[28] = LD32(c->r[1] + 8u); c->r[29] = LD32(c->r[1] + 12u); c->r[30] = LD32(c->r[1] + 16u); \
    c->r[31] = LD32(c->r[1] + 20u); c->r[1] = LD32(c->r[1]); c->lr = LD32(c->r[1] + 4u); } while (0)

static uint32_t pick(uint32_t r) { return (r & 8u) ? 3u : (r & 2u) ? 1u : (r & 4u) ? 2u : 0u; }

void orig_OSSaveContext(CPU* c) {
    const uint32_t x = c->r[3];
    for (int i = 0; i < 32; i++) ST32(x + 4u * i, c->r[i]);
    ST32(x + 0x84u, c->lr); ST32(x + 0x88u, c->ctr); ST32(x + 0x198u, c->lr); ST32(x + 0x19Cu, c->msr);
    c->r[3] = 0;
}
void orig_OSLoadContext(CPU* c) { (void)c; }
void fn_800E7998(CPU* c) { hle_OSSaveContext(c); }
void fn_800E8000(CPU* c) { hle_OSLoadContext(c); }

/* reschedule: run the most urgent ready thread (the caller has said whether it can go on) */
void fn_80005000(CPU* c) {
    ENTER(0x80005000u);
    PROLOGUE();
    ST32(c->r[1] + 24u, c->msr); c->msr &= ~MSR_EE;
    {
        uint32_t cur = LD32(S), n = pick(LD32(READY));
        if (n != cur) {
            ST32(S + 28u, n);
            c->r[3] = CTX(cur);
            c->lr = 0x80005044u; if (GCN_SETJMP(*hle_context_jmpbuf(c)) == 0) fn_800E7998(c);
            if (c->r[3] == 0) {
                n = LD32(S + 28u); ST32(S, n); ST32(0x800000D4u, CTX(n));
                c->r[3] = CTX(n); c->lr = 0x80005060u; fn_800E8000(c);
            }
        }
    }
    c->msr = LD32(c->r[1] + 24u);
    EPILOGUE();
    RET();
}

/* decrementer: wake AUDIO every tick and MAIN every fourth (the field), then switch */
void fn_80010000(CPU* c) {
    ENTER(0x80010000u);
    hle_mtspr(c, 22, PERIOD);
    {
        const uint32_t t = LD32(S + 8u) + 1u;
        uint32_t r = LD32(READY) | 8u;
        ST32(S + 8u, t);
        if ((t & 3u) == 0) r |= 2u;
        ST32(READY, r);
        const uint32_t n = pick(r);
        ST32(S, n); ST32(0x800000D4u, CTX(n));
        c->r[3] = CTX(n);
    }
    c->lr = 0x80010040u; fn_800E8000(c);
    unimpl(c, 0x80010044u, 0);
}

/* MAIN: once a field: boundary (input), simulate, post jobs to WORKER */
void fn_80006000(CPU* c) {
    ENTER(0x80006000u);
    PROLOGUE();
    for (;;) {
        ST32(READY, LD32(READY) & ~2u); c->lr = 0x80006010u; fn_80005000(c);
        ST32(S + 12u, LD32(S + 12u) + 1u);
        c->lr = 0x80006020u; rb_boundary(c);
        c->r[31] = rb_input();
        c->r[30] = 2000u + (c->r[31] & 0xFFu) * 40u;
        for (c->r[29] = 0; c->r[29] < c->r[30]; c->r[29]++) {
            const uint32_t a = 0x80200000u + ((c->r[29] * 4u + c->r[31] * 16u) & 0xFFFCu);
            ST32(a, LD32(a) * 1664525u + c->r[31] + c->r[29]);
            IRQ_CHECK();
        }
        for (c->r[29] = 0; c->r[29] < 8u; c->r[29]++) {
            const uint32_t pg = (c->r[31] * 37u + c->r[29] * 13u + LD32(S + 12u)) & 255u;
            const uint32_t a = 0x80300000u + pg * 4096u + ((c->r[29] * 52u) & 4092u);
            ST32(a, LD32(a) + c->r[31] + 1u);
            IRQ_CHECK();
        }
        ST32(S + 16u, LD32(S + 16u) + 1u + (c->r[31] & 3u));
        ST32(READY, LD32(READY) | 4u);
    }
}

/* one job: two loops around two recursive calls, so a preempted WORKER can be stopped at
   different back-edges of the same frame */
void fn_80008000(CPU* c) {
    ENTER(0x80008000u);
    PROLOGUE();
    c->r[31] = c->r[3]; c->r[30] = c->r[4];
    for (c->r[29] = 0; c->r[29] < LD32(S + 60u) * 10u; c->r[29]++) {
        const uint32_t a = 0x80280000u + ((c->r[30] * 8u + c->r[29] * 4u) & 0xFFFCu);
        ST32(a, LD32(a) ^ (c->r[29] * 2654435761u + c->r[31]));
        IRQ_CHECK();
    }
    if (c->r[31] > 0) {
        c->r[3] = c->r[31] - 1u; c->r[4] = c->r[30] * 3u + 1u; c->lr = 0x80008040u; fn_80008000(c);
        c->r[3] = c->r[31] - 1u; c->r[4] = c->r[30] * 5u + 2u; c->lr = 0x80008050u; fn_80008000(c);
    }
    for (c->r[29] = 0; c->r[29] < LD32(S + 60u) * 6u; c->r[29]++) {
        const uint32_t a = 0x80290000u + ((c->r[30] * 12u + c->r[29] * 4u) & 0xFFFCu);
        ST32(a, LD32(a) + (c->r[29] ^ c->r[30]));
        IRQ_CHECK();
    }
    EPILOGUE();
    RET();
}

/* WORKER: runs the jobs MAIN posts, sleeps when there are none */
void fn_80007000(CPU* c) {
    ENTER(0x80007000u);
    PROLOGUE();
    for (;;) {
        while (LD32(S + 20u) >= LD32(S + 16u)) { ST32(READY, LD32(READY) & ~4u); c->lr = 0x80007010u; fn_80005000(c); }
        c->r[31] = LD32(S + 20u);
        c->r[3] = 3u + (c->r[31] & 3u); c->r[4] = c->r[31];
        c->lr = 0x80007030u; fn_80008000(c);
        ST32(S + 20u, LD32(S + 20u) + 1u);
    }
}

/* AUDIO: a little work every tick */
void fn_80009000(CPU* c) {
    ENTER(0x80009000u);
    PROLOGUE();
    for (;;) {
        ST32(READY, LD32(READY) & ~8u); c->lr = 0x80009010u; fn_80005000(c);
        ST32(S + 24u, LD32(S + 24u) + 1u);
        for (c->r[29] = 0; c->r[29] < 200u; c->r[29]++) {
            const uint32_t a = 0x802A0000u + c->r[29] * 4u;
            ST32(a, LD32(a) + LD32(S + 24u));
            IRQ_CHECK();
        }
    }
}

void fn_8000A000(CPU* c) { unimpl(c, 0x8000A000u, 0); }   /* a thread function returned */

static const uint32_t entries[4] = {0, 0x80006000u, 0x80007000u, 0x80009000u};
void fn_80004000(CPU* c) {
    ENTER(0x80004000u);
    c->r[1] = 0x80480000u - 64u; ST32(c->r[1], 0); ST32(c->r[1] + 4u, 0);
    for (uint32_t i = 0; i < 64u; i++) ST32(S + 4u * i, 0);
    ST32(0x80003000u + 8u * 4u, 0x80010000u);
    for (uint32_t i = 1; i < 4u; i++) {
        for (uint32_t k = 0; k < 0x2C8u; k += 4u) ST32(CTX(i) + k, 0);
        const uint32_t top = 0x80400000u + i * 0x10000u + 0xFF00u;
        ST32(top, 0); ST32(top + 4u, 0);
        ST32(CTX(i) + 4u, top); ST32(CTX(i) + 0x198u, entries[i]); ST32(CTX(i) + 0x19Cu, 0xA032u);
        ST32(CTX(i) + 0x84u, 0x8000A000u);
    }
    ST32(0x800000D4u, CTX(0));
    ST32(READY, 2u | 8u);
    hle_mtspr(c, 22, PERIOD);
    c->msr |= MSR_EE;
    for (;;) {
        if (LD32(READY)) { c->lr = 0x80004104u; fn_80005000(c); }
        else IDLE_CHECK();
    }
}
