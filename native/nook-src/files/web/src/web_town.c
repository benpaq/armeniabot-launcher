/* The shared town (browser build): every friend's game runs the same town, each as their own resident. This file
 * is the game's side of the page's link to the bot (nooknet.js on the bot, Module.nookTown in the page):
 *
 *  - presence: where this player is and what they are doing, a few times a second; the others are drawn here as
 *    "puppets" with the game's own player model, animations, face and clothes;
 *  - the town's ground: every change to the outdoor items (Save fg) and the buried-item flags (Save deposit) is sent,
 *    and the others' changes are set here, in the order the bot saw them (so every copy ends the same);
 *  - saves: when this game saves, the other residents' newest data (from the bot's copy of the town, which the page
 *    keeps at /nook/town/latest.gci) goes into the save first, so a save never undoes a friend's progress.
 */
#ifdef NOOK_LINK
#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif
#include <string.h>
#include <stdio.h>
#include <stddef.h>
#include <stdlib.h>

#include "main.h"
#include "m_play.h"
#include "m_event.h"
#include "m_collision_bg.h"
#include "m_scene_table.h"
#include "m_player.h"
#include "m_player_lib.h"
#include "m_common_data.h"
#include "m_field_info.h"
#include "m_actor_shadow.h"
#include "m_lights.h"
#include "m_rcp.h"
#include "m_lib.h"
#include "ac_npc.h"
#include "ac_insect_h.h"
#include "ac_gyoei.h"
#include "m_field_make.h"
#include "lb_rtc.h"
#include "m_land.h"
#include "sys_matrix.h"
#include "c_keyframe.h"
#include "jsyswrap.h"
#include "m_needlework.h"
#include "m_name_table.h"
#include "m_museum_display.h"
#include "libforest/gbi_extensions.h"
#include "pc_gci.h"
#include "pc_bswap.h"
#include "m_mail.h"
#include "m_private.h"
#include "m_font.h"
#include "m_house.h"
#include "m_submenu.h"
#include "m_room_type.h"
#include "m_field_assessment.h"
#include "m_soncho.h"
#include "m_mark_room.h"
#include "m_calendar.h"
#include "m_demo.h"
#include "m_shop.h"
#include "m_npc.h"

extern int nook_town_on(void);
extern int nook_town_seat(void);
extern void nook_town_send(const u8* p, int n);
extern int nook_town_recv(u8* p, int max);
extern void nook_town_labels(const f32* p, int n);
extern void nook_town_event(const char* json);
extern int nook_town_debug_save(void);
extern int nook_town_need_save(void);
extern void web_status(const char* text);
extern u32 mPlib_web_face_tex_rom(int sex, int face);
extern cKF_Skeleton_R_c cKF_bs_r_boy_1;
extern cKF_Skeleton_R_c cKF_bs_r_grl_1;

#define K_PRESENCE 1
#define K_FIELD 2
#define K_EVENT 3
#define SEATS 8
#define JOINTS (mPlayer_JOINT_NUM + 1)
#define FG_UNITS (FG_BLOCK_Z_NUM * FG_BLOCK_X_NUM * UT_TOTAL_NUM)
#define DEP_UNITS (FG_BLOCK_X_NUM * FG_BLOCK_Z_NUM * UT_Z_NUM)
#ifdef __EMSCRIPTEN__
#define LATEST_PATH "/nook/town/latest.gci"
#else
/* the app's own folder for the game (native_link.cpp): <user dir>/town/latest.gci */
extern const char* nook_latest_path(void);
#define LATEST_PATH nook_latest_path()
#endif

/* ---- little-endian packing ---- */
static void put16(u8* p, u16 v) { p[0] = (u8)v; p[1] = (u8)(v >> 8); }
static void putf(u8* p, f32 v) { u32 u; memcpy(&u, &v, 4); p[0] = (u8)u; p[1] = (u8)(u >> 8); p[2] = (u8)(u >> 16); p[3] = (u8)(u >> 24); }
static u16 get16(const u8* p) { return (u16)(p[0] | (p[1] << 8)); }
static f32 getf(const u8* p) { u32 u = p[0] | (p[1] << 8) | (p[2] << 16) | ((u32)p[3] << 24); f32 v; memcpy(&v, &u, 4); return v; }

/* ---- puppets: the other players ---- */
typedef struct {
    int used;
    int last_seen;            /* frame of the last presence */
    int visible;              /* in the same place as this player */
    u8 gender, face, eye, mouth;
    u16 cloth;
    s8 part_idx;
    s16 scene;
    u16 field;
    xyz_t target, pos;
    xyz_t vel;                /* units per frame, from the last positions (dead reckoning) */
    int target_frame;         /* this game's frame when target came */
    s16 rot_target, rot;
    s16 rot_vel;
    int anim0, anim1;
    f32 frame0, frame1, speed;
    int got_new;
    /* what is set up */
    int cur_gender, cur_anim0, cur_anim1, cur_part, cur_face, cur_cloth;
    cKF_SkeletonInfo_R_c kf0, kf1;
    s_xyz joint[JOINTS], morph[JOINTS];
    s8 part_table[JOINTS];
    ATTRIBUTE_ALIGN(32) u8 face_tex[0xE00];
    ATTRIBUTE_ALIGN(32) u16 face_pal[16];
    ATTRIBUTE_ALIGN(32) u8 cloth_tex[mNW_DESIGN_TEX_SIZE];
    ATTRIBUTE_ALIGN(32) u16 cloth_pal[16];
    /* an original design worn (it is the other player's own: they send it) */
    int have_org;
    u16 org_cloth;
    u8 org_tex[mNW_DESIGN_TEX_SIZE];
    u8 org_pal;
    ACTOR shadow;             /* only for the game's shadow drawing */
    u8 name[PLAYER_NAME_LEN];
} Puppet;

static Puppet s_pup[SEATS];
static int s_frame;
static int s_active;          /* the town link is on and this game is in its town */
static int s_ready_sent;
static int s_my_slot = -1;
static int s_seat = -1;
static u16 s_land_id;          /* the town the ground snapshot is of */
static int s_have_land;
static int s_mode;             /* 1 = in this game's own town, 2 = visiting another town (rode the train there) */

/* ---- the town's data: the whole save, but for what is each game's own ----
 * Every 8 frames this game's copy of the town (Save_t, as 16-bit words) is compared with what was last sent or
 * set; the words that changed go to the bot, which sends them to everyone (this game too) in one order. A word is
 * "pending" until its own change comes back: a friend's older change to it is not set over this game's newer one.
 * So the ground (items, buried things), the shop's stock, the houses and their mailboxes, the villagers' data, the
 * board, the weather, the turnip prices, the post office, Able Sisters, the museum, the town's events... are the
 * same in every game. Not shared: each player's own data (the save's private_data: pockets, money, catalog...),
 * kept by their own game and merged at saves; and what belongs to one game only (the save's check, scene, clock
 * offset, sound settings). */
#define SAVE_WORDS ((int)(sizeof(Save_t) / 2))
#define W_FG_LO ((int)(offsetof(Save_t, fg) / 2))
#define W_FG_HI ((int)((offsetof(Save_t, fg) + sizeof(((Save_t*)0)->fg)) / 2))
#define W_DEP ((int)(offsetof(Save_t, deposit) / 2))
/* past the save: a few words of the town's own that only these games know (which insects and fish are gone, ...),
 * shared the same way (on the wire: words 0x20000 + n) */
#define VIRT_N 256
#define V_SPAWN 0                                   /* 2 kinds x the acres: (generation << 10) | gone mask */
#define V_WIRE 0x20000
#define ALL_WORDS (SAVE_WORDS + VIRT_N)
static u16 s_virt[VIRT_N];
static u16 s_snap[ALL_WORDS];
static u8 s_pend[ALL_WORDS];
static u8 s_deny[ALL_WORDS];
static int s_snap_ok;
static int s_deny_ok;

static u16* save_words(void) { return (u16*)&common_data.save.save; }
static u16* live_word(int i) { return i < SAVE_WORDS ? &save_words()[i] : &s_virt[i - SAVE_WORDS]; }

static void deny(size_t off, size_t len) {
    size_t w;
    for (w = off / 2; w < (off + len + 1) / 2 && w < (size_t)SAVE_WORDS; w++) s_deny[w] = 1;
}
#define DENY(f) deny(offsetof(Save_t, f), sizeof(((Save_t*)0)->f))
static void deny_init(void) {
    if (s_deny_ok) return;
    s_deny_ok = TRUE;
    deny(0, offsetof(Save_t, now_npc_max));   /* the save's check, the scene */
    DENY(private_data);                        /* each player's own */
    DENY(mother_mail);
    DENY(config);                              /* sound mode etc.: this game's */
    DENY(save_exist);
    DENY(npc_force_go_home);
    DENY(time_delta);                          /* this game's clock */
    DENY(travel_hard_time);
}

/* the parts of the save, by name (for the log) */
typedef struct { const char* name; int lo, hi; } SyncPart;
#define PART(n, f) { n, (int)(offsetof(Save_t, f) / 2), (int)((offsetof(Save_t, f) + sizeof(((Save_t*)0)->f) + 1) / 2) }
static const SyncPart s_parts[] = {
    PART("board", noticeboard), PART("houses", homes), PART("ground", fg), PART("acres", combi_table),
    PART("villagers", animals), PART("shop", shop), PART("turnips", kabu_price_schedule), PART("events", event_save_data),
    PART("events", event_save_common), PART("post office", post_office), PART("police", police_box), PART("snowmen", snowmen),
    PART("weather", weather), PART("buried", deposit), PART("museum", museum_display), PART("Able Sisters", needlework),
    PART("island", island), PART("fish records", fishRecord), PART("lighthouse", LightHouse),
};
#define N_PARTS ((int)(sizeof(s_parts) / sizeof(s_parts[0])))
static int s_part_n[N_PARTS + 1];
static int s_sent_total, s_got_total;
static int part_of(int w) {
    int k;
    if (w >= SAVE_WORDS) return N_PARTS;   /* (insects and fish: "other") */
    for (k = 0; k < N_PARTS; k++) if (w >= s_parts[k].lo && w < s_parts[k].hi) return k;
    return N_PARTS;
}

static void snap_take(void) {
    deny_init();
    memcpy(s_snap, save_words(), SAVE_WORDS * 2);
    memcpy(s_snap + SAVE_WORDS, s_virt, sizeof(s_virt));
    memset(s_pend, 0, sizeof(s_pend));
    s_snap_ok = TRUE;
}

/* the town's changes the bot had kept before this game loaded the town (they come with the room, before the game
 * is in it): set into the save as soon as it is loaded, before the game makes the new day from it */
static u8* s_pre;
static int s_pre_len, s_pre_cap;
static void pre_keep(const u8* m, int len) {
    if (s_pre_len + len + 2 > s_pre_cap) {
        int cap = s_pre_cap ? s_pre_cap * 2 : 65536;
        u8* n;
        while (cap < s_pre_len + len + 2) cap *= 2;
        n = (u8*)realloc(s_pre, cap);
        if (n == NULL) return;
        s_pre = n;
        s_pre_cap = cap;
    }
    put16(s_pre + s_pre_len, (u16)len);
    memcpy(s_pre + s_pre_len + 2, m, len);
    s_pre_len += len + 2;
}

/* ---- the game's own place-holders on the ground ----
 * A house, shop, sign, mailbox or gyroid near the player is an actor, and while it is, the game marks its ground unit
 * with a place-holder (RSV_NO, or a DUMMY_ name for houses, mailboxes and gyroids) and puts the real name back when
 * the actor goes (restore_fgdata in m_actor.c; a save does the same first). Those marks are only this game's: shared,
 * they took the place of the real buildings in the bot's copy of the town, and a game that loaded it had no houses
 * (benpaq, 2026-11-29: "no houses on other towns"). So: changes go out with the real names (fg_overlay), a mark that
 * comes in is not set, and a town that loads with marks where buildings belong gets them back (fg_repair). */
static int fg_word(int w) { return w >= W_FG_LO && w < W_FG_HI; }
/* the house/mailbox/gyroid marks: only ever an actor's (RSV_NO is also a building's own edge units, which are real) */
/* (2026-12-18) every structure actor's mark, not only houses/mailboxes/gyroids: the dump's DUMMY_DUMP went to the bot
 * and the next game that loaded the town had no dump (Windows crashed on it). The three a clean save keeps for good
 * (the station, the orange box, the statue) stay real. RSV_POLICE_ITEM_* (0xF128 on) are real too. */
static int fg_dummy(u16 v) {
    if (v == DUMMY_STATION || v == DUMMY_MIKANBOX || v == DUMMY_DOUZOU) return FALSE;
    return v >= DUMMY_MAILBOX0 && v < RSV_POLICE_ITEM_0;
}
/* a building, mailbox or gyroid's own name: it never turns into RSV_NO for real (removed, it is EMPTY_NO or a sign) */
static int fg_building(u16 v) {
    return ITEM_NAME_GET_TYPE(v) == NAME_TYPE_STRUCT || (v >= ACTOR_PROP_MAILBOX0 && v <= ACTOR_PROP_HANIWA3);
}
static int ovr_has(int w);
static int fg_mark(u16 v) {
    return v == RSV_NO || fg_dummy(v);   /* (mailboxes, houses, shops, gyroids, the dump, the museum...) */
}
#define OVR_MAX 512
static int s_ovr_w[OVR_MAX];
static u16 s_ovr_keep[OVR_MAX];
static int s_ovr_n;
static GAME_PLAY* s_play_now;
/* for a moment (while the changes are read): every actor's real name back on its unit, as a save would */
static void fg_overlay(void) {
    GAME_PLAY* play = s_play_now;
    u16* sw = save_words();
    int part;
    s_ovr_n = 0;
    if (play == NULL || mFI_GET_TYPE(mFI_GetFieldId()) != mFI_FIELD_FG) return;
    for (part = 0; part < ACTOR_PART_NUM; part++) {
        ACTOR* a;
        for (a = play->actor_info.list[part].actor; a != NULL; a = a->next_actor) {
            mActor_name_t name = a->npc_id;
            int bx, bz, ux, uz, w;
            if (!(part == ACTOR_PART_FG || part == ACTOR_PART_ITEM || a->restore_fg == TRUE)) continue;
            if (name == EMPTY_NO || a->move_actor_list_idx != -1 || a->block_x < 0 || a->block_z < 0) continue;
            if (ITEM_NAME_GET_TYPE(name) == NAME_TYPE_ITEM2) continue;
            if (!mFI_Wpos2BkandUtNuminBlock(&bx, &bz, &ux, &uz, a->home.position)) continue;
            if (bx < 1 || bx > FG_BLOCK_X_NUM || bz < 1 || bz > FG_BLOCK_Z_NUM) continue;
            w = W_FG_LO + ((bz - 1) * FG_BLOCK_X_NUM + (bx - 1)) * UT_TOTAL_NUM + uz * UT_X_NUM + ux;
            if (sw[w] == name || !fg_mark(sw[w]) || s_ovr_n >= OVR_MAX) continue;
            s_ovr_w[s_ovr_n] = w;
            s_ovr_keep[s_ovr_n] = sw[w];
            s_ovr_n++;
            sw[w] = name;
        }
    }
}
static int ovr_has(int w) {
    int k;
    for (k = 0; k < s_ovr_n; k++) if (s_ovr_w[k] == w) return TRUE;
    return FALSE;
}
static void fg_overlay_end(void) {
    u16* sw = save_words();
    while (s_ovr_n > 0) {
        s_ovr_n--;
        sw[s_ovr_w[s_ovr_n]] = s_ovr_keep[s_ovr_n];
    }
}

/* one change's save word (old logs: what 0 = a ground unit, 1 = a buried-flags word; now 0x10 | high bits) */
static int entry_word(int what, int idx) {
    if (what == 0) return W_FG_LO + idx < W_FG_HI ? W_FG_LO + idx : -1;
    if (what == 1) return idx < FG_BLOCK_X_NUM * FG_BLOCK_Z_NUM * UT_Z_NUM ? W_DEP + idx : -1;
    if ((what & 0xF0) == 0x10) {
        int w = ((what & 0x0F) << 16) | idx;
        if (w >= V_WIRE) return w - V_WIRE < VIRT_N ? SAVE_WORDS + (w - V_WIRE) : -1;
        return w < SAVE_WORDS ? w : -1;
    }
    return -1;
}

/* [2][seat][count u16] + count x [what u8][index u16][value u16]; returns TRUE when the ground changed */
static int apply_entries(const u8* m, int len, int mine, int raw) {
    int n = get16(m + 2), i, fg_changed = FALSE;
    if (len < 4 + n * 5) return FALSE;
    if (!raw) fg_overlay();   /* (the real names of this game's buildings, for the checks below) */
    for (i = 0; i < n; i++) {
        const u8* e = m + 4 + i * 5;
        int w = entry_word(e[0], get16(e + 1));
        u16 val = get16(e + 3);
        if (w < 0 || s_deny[w]) continue;
        if (fg_word(w)) {
            /* a friend's building marks (older games sent them): not set */
            if (fg_dummy(val) || (val == RSV_NO && fg_building(*live_word(w)))) continue;
        }
        if (!raw) {
            if (mine) { if (s_pend[w]) s_pend[w]--; continue; }
            if (s_pend[w]) continue;   /* this game's own newer change comes after it */
        }
        if (fg_word(w) && ovr_has(w)) {   /* a building of this game's own stands there now (its actor puts its name back) */
            s_snap[w] = val;
            continue;
        }
        if (*live_word(w) != val) {
            *live_word(w) = val;
            if (w >= W_FG_LO && w < W_FG_HI) fg_changed = TRUE;
            s_got_total++;
        }
        s_snap[w] = val;
    }
    if (!raw) fg_overlay_end();
    return fg_changed;
}

/* a town loaded with building place-holders where its buildings belong (shared by older games): put them back.
 * Villagers' houses from where each one lives; the rest from the acre's first layout (mFM_web_template_fg). */
static mActor_name_t s_tpl[FG_BLOCK_TOTAL_NUM * UT_TOTAL_NUM];
static void fg_repair(void) {
    extern int mFM_web_template_fg(mActor_name_t * out);
    extern void mFM_SetBlockKindLoadCombi(void* unused);
    mActor_name_t* fg = Save_Get(fg[0][0]).items[0];
    Animal_c* an = Save_Get(animals);
    int i, b, u, villagers = 0, others = 0, signs = 0, home_ok = 0, home_n = 0;
    char t[160];
    for (i = 0; i < ANIMAL_NUM_MAX; i++, an++) {
        Anmhome_c* h = &an->home_info;
        int idx;
        if (mNpc_CheckFreeAnimalPersonalID(&an->id)) continue;
        /* (home_info is the unit in front of the door; the house's own unit is the one behind it) */
        if (h->block_x < 1 || h->block_x > FG_BLOCK_X_NUM || h->block_z < 1 || h->block_z > FG_BLOCK_Z_NUM ||
            h->ut_x >= UT_X_NUM || h->ut_z < 1 || h->ut_z >= UT_Z_NUM)
            continue;
        idx = ((h->block_z - 1) * FG_BLOCK_X_NUM + (h->block_x - 1)) * UT_TOTAL_NUM + (h->ut_z - 1) * UT_X_NUM + h->ut_x;
        home_n++;
        if (fg[idx] == NPC_ID_TO_NPC_HOUSE_ID(an->id.npc_id)) home_ok++;
        else if (fg_mark(fg[idx])) {
            fg[idx] = NPC_ID_TO_NPC_HOUSE_ID(an->id.npc_id);
            villagers++;
        }
    }
    if (!mFM_web_template_fg(s_tpl)) {
        web_status("town: the first layout of the acres did not read (buildings not checked)");
        return;
    }
    mFM_SetBlockKindLoadCombi(NULL);
    for (b = 0; b < FG_BLOCK_TOTAL_NUM; b++) {
        for (u = 0; u < UT_TOTAL_NUM; u++) {
            mActor_name_t* p = fg + b * UT_TOTAL_NUM + u;
            mActor_name_t v = *p, tp = s_tpl[b * UT_TOTAL_NUM + u];
            if (!fg_mark(v) || v == tp) continue;
            if (v >= DUMMY_HOUSE0 && v <= DUMMY_HOUSE3) *p = HOUSE0 + (v - DUMMY_HOUSE0);
            else if (v >= DUMMY_MAILBOX0 && v <= DUMMY_MAILBOX3) *p = ACTOR_PROP_MAILBOX0 + (v - DUMMY_MAILBOX0);
            else if (v >= DUMMY_HANIWA0 && v <= DUMMY_HANIWA3) *p = ACTOR_PROP_HANIWA0 + (v - DUMMY_HANIWA0);
            else if (v >= DUMMY_SHOP0 && v <= DUMMY_SHOP3) *p = SHOP0 + (v - DUMMY_SHOP0);
            else if (v >= DUMMY_NPC_HOUSE_START && v <= DUMMY_NPC_HOUSE_END) *p = NPC_HOUSE_START + (v - DUMMY_NPC_HOUSE_START);
            else if (v != RSV_NO) {
                /* any other actor's mark (the dump, the museum, the post office...): the acre's own building back */
                if (ITEM_NAME_GET_TYPE(tp) == NAME_TYPE_STRUCT && tp != TRAIN_STATION && tp != TRAIN0 && tp != TRAIN1) *p = tp;
                else continue;
            }
            else if (mNT_IS_RESERVE(tp)) { *p = mFM_GetReseveName(b % FG_BLOCK_X_NUM + 1, b / FG_BLOCK_X_NUM + 1); signs++; continue; }
            else if (tp >= SHOP0 && tp <= SHOP3) *p = SHOP0 + (mSP_GetShopLevel() & 3);
            else if ((ITEM_NAME_GET_TYPE(tp) == NAME_TYPE_STRUCT && tp != TRAIN_STATION && tp != TRAIN0 && tp != TRAIN1) ||
                     (tp >= ACTOR_PROP_MAILBOX0 && tp <= ACTOR_PROP_HANIWA3))
                *p = tp;
            else continue;
            others++;
        }
    }
    snprintf(t, sizeof(t), "town: buildings put back: %d villager houses, %d signs, %d others (villagers at home %d of %d)",
             villagers, signs, others, home_ok, home_n);
    web_status(t);
}

/* A save was loaded (pc_m_card.c): the bot's newer changes go in first, then the snapshot, so the changes the game
 * makes from here on (the new day's weeds and fruit too) go to the others. */
void web_town_save_loaded(void) {
    static u8 m[8192];
    int len, guard = 0, n = 0;
    deny_init();
    s_land_id = Save_Get(land_info.id);
    s_have_land = TRUE;
    memset(s_virt, 0, sizeof(s_virt));   /* (the town's own words come with the kept changes) */
    while (guard++ < 4096 && (len = nook_town_recv(m, sizeof(m))) > 0) {
        if (len >= 4 && m[0] == K_FIELD && m[1] == 255) pre_keep(m, len);
    }
    if (s_pre_len) {
        int at = 0;
        while (at + 2 <= s_pre_len) {
            int l = get16(s_pre + at);
            if (at + 2 + l > s_pre_len) break;
            if (s_pre[at + 2] == K_FIELD) {
                apply_entries(s_pre + at + 2, l, FALSE, TRUE);
                n += get16(s_pre + at + 4);
            }
            at += 2 + l;
        }
        {
            char t[96];
            snprintf(t, sizeof(t), "town: %d newer changes from the bot set into the save", n);
            web_status(t);
        }
        s_pre_len = 0;
    }
    snap_take();
    fg_repair();   /* (after the snapshot, so what it puts back goes to the bot and to friends too) */
}

/* the game's text (letters, digits, space) as plain text; anything else as _ */
static void game_text(char* out, const u8* in, int len) {
    int k;
    for (k = 0; k < len; k++) {
        u8 c = in[k];
        /* the game's letters: ASCII for these (town names like "TITS!!!!!" keep their marks); the rest is '_' */
        int ascii = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == ' ' ||
                    (c != 0 && strchr("!%&'(),-.:<=>?@_", c) != NULL);
        out[k] = ascii ? (char)c : c == CHAR_TILDE ? '~' : '_';
    }
    out[len] = '\0';
    for (k = len - 1; k >= 0 && (out[k] == ' ' || out[k] == '_'); k--) out[k] = '\0';
}

extern int pc_web_game_started(void);

/* 0: not in a town yet (title, the train), 1: in this game's own town, 2: visiting another town by train */
static int town_mode(GAME_PLAY* play) {
    int no = Common_Get(player_no);
    if (!pc_web_game_started() || Now_Private == NULL) return 0;
    if (play->scene_id == SCENE_TITLE_DEMO || Save_Get(scene_no) == SCENE_TITLE_DEMO) return 0;
    /* the train (a new resident has no name yet there; a visitor is between towns) */
    if (play->scene_id == SCENE_START_DEMO || play->scene_id == SCENE_START_DEMO2 || play->scene_id == SCENE_START_DEMO3) return 0;
    if (mLd_PlayerManKindCheck()) return 2;          /* a visitor from another town: this game's player, in someone else's */
    if (no < 0 || no >= PLAYER_NUM || !Now_Private->exists) return 0;
    return 1;
}

static void send_town_changes(void) {
    static u8 buf[4096];
    u16* sw = save_words();
    int n = 0, i;
    const int max = (int)((sizeof(buf) - 3) / 5);
    fg_overlay();
    for (i = 0; i < ALL_WORDS; i++) {
        u8* e;
        u16 v = i < SAVE_WORDS ? sw[i] : s_virt[i - SAVE_WORDS];
        int wire = i < SAVE_WORDS ? i : V_WIRE + (i - SAVE_WORDS);
        if (v == s_snap[i]) continue;
        if (fg_word(i) && fg_dummy(v)) continue;   /* a mark no actor of this game puts back: not news */
        s_snap[i] = v;
        if (s_deny[i]) continue;
        if (s_pend[i] < 255) s_pend[i]++;
        e = buf + 3 + n * 5;
        e[0] = (u8)(0x10 | (wire >> 16));
        put16(e + 1, (u16)(wire & 0xFFFF));
        put16(e + 3, v);
        s_part_n[part_of(i)]++;
        s_sent_total++;
        if (++n == max) {
            buf[0] = K_FIELD;
            put16(buf + 1, (u16)n);
            nook_town_send(buf, 3 + n * 5);
            n = 0;
        }
    }
    if (n) {
        buf[0] = K_FIELD;
        put16(buf + 1, (u16)n);
        nook_town_send(buf, 3 + n * 5);
    }
    fg_overlay_end();
}

/* now and then, what was shared (into the page's log) */
static void sync_report(void) {
    static int last_sent, last_got;
    char t[480];
    int k, at;
    if (s_sent_total == last_sent && s_got_total == last_got) return;
    at = snprintf(t, sizeof(t), "town: sent %d changes, set %d from friends (sent: ", s_sent_total - last_sent, s_got_total - last_got);
    for (k = 0; k <= N_PARTS && at < (int)sizeof(t) - 40; k++) {
        if (s_part_n[k]) at += snprintf(t + at, sizeof(t) - at, "%s %d, ", k < N_PARTS ? s_parts[k].name : "other", s_part_n[k]);
        s_part_n[k] = 0;
    }
    if (at >= 2 && t[at - 2] == ',') at -= 2;
    {
        /* a fingerprint of the shared town (the same in every friend's game once all changes are through) */
        u32 h = 2166136261u;
        int i;
        for (i = 0; i < ALL_WORDS; i++) if (!s_deny[i]) h = (h ^ *live_word(i)) * 16777619u;
        snprintf(t + at, sizeof(t) - at, "); town print %08x", (unsigned)h);
    }
    web_status(t);
    last_sent = s_sent_total;
    last_got = s_got_total;
}

static void got_field(const u8* m, int len) {
    if (len >= 4 && apply_entries(m, len, m[1] == s_seat, FALSE)) mFI_SetFGUpData();
}

/* ---- insects and fish: the same ones in every friend's game ----
 * When the game puts insects or a fish into an acre (ac_set_ovl_insect.c / ac_set_ovl_gyoei.c, as the player walks
 * in), the choice is made from the town's random numbers for that acre and hour, so every game in the town makes the
 * same ones in the same places. Each acre has a shared word: which of them are gone (caught, or flew or swam off)
 * and a generation. A game sees one go and sets its bit; the others take theirs away; when all are gone the next
 * generation is a new choice. */
#define SP_ACRES (BLOCK_X_NUM * BLOCK_Z_NUM)
#define SP_POOL 8
extern u32 qrand_state(void);
extern void sqrand(u32 seed);
extern ACTOR* web_ins_at(int i, int* held);
extern void web_ins_remove(int i);
extern ACTOR* web_gyo_at(int i, int* held);
extern void web_gyo_remove(int i);

typedef struct {
    u8 used, kind, acre, idx, gen;
    xyz_t pos;
} SpTag;
static SpTag s_tag[2][SP_POOL];
static u8 s_sp_count[2][SP_ACRES];     /* how many the last choice in an acre made (this game's own count) */
static u8 s_sp_count_gen[2][SP_ACRES];
static int s_sp_on, s_sp_kind, s_sp_acre, s_sp_k;
static u32 s_sp_saved;
static u8 s_sp_before[SP_POOL];
static int s_spawned_n, s_gone_n, s_taken_n;

static int pool_n(int kind) { return kind == 0 ? 8 : 2; }
static ACTOR* pool_at(int kind, int i, int* held) { return kind == 0 ? web_ins_at(i, held) : web_gyo_at(i, held); }
static void pool_remove(int kind, int i) { if (kind == 0) web_ins_remove(i); else web_gyo_remove(i); }
static u16* sp_word(int kind, int acre) { return &s_virt[V_SPAWN + kind * SP_ACRES + acre]; }

static void spawn_reset(void) {
    memset(s_tag, 0, sizeof(s_tag));
    s_sp_on = FALSE;
}

static u32 mix(u32 h, u32 v) {
    h ^= v + 0x9E3779B9u + (h << 6) + (h >> 2);
    h ^= h >> 15;
    h *= 0x2C1B3C6Du;
    h ^= h >> 12;
    return h;
}

void web_spawn_begin(int kind, int bx, int bz) {
    lbRTC_time_c* t = Common_GetPointer(time.rtc_time);
    int acre = bz * BLOCK_X_NUM + bx, i;
    u32 h;
    u16 word;
    s_sp_on = FALSE;
    if (!s_active || !s_snap_ok || kind < 0 || kind > 1 || bx < 0 || bx >= BLOCK_X_NUM || bz < 0 || bz >= BLOCK_Z_NUM) return;
    word = *sp_word(kind, acre);
    h = mix(0x41435753u, Save_Get(land_info.id));
    h = mix(h, (u32)kind);
    h = mix(h, (u32)acre);
    h = mix(h, ((u32)t->year << 16) | ((u32)t->month << 8) | t->day);
    h = mix(h, t->hour);
    h = mix(h, word >> 10);
    s_sp_saved = qrand_state();
    sqrand(h | 1);
    s_sp_on = TRUE;
    s_sp_kind = kind;
    s_sp_acre = acre;
    s_sp_k = 0;
    for (i = 0; i < pool_n(kind); i++) s_sp_before[i] = pool_at(kind, i, NULL) != NULL;
}

/* before each one the choice makes: TRUE = a friend already caught it (not made here) */
int web_spawn_skip(void) {
    int k;
    if (!s_sp_on) return FALSE;
    k = s_sp_k++;
    return k < 10 && (*sp_word(s_sp_kind, s_sp_acre) & (1 << k)) != 0;
}

/* it was made: which one in the pool it is */
void web_spawn_made(void) {
    int i;
    if (!s_sp_on) return;
    for (i = 0; i < pool_n(s_sp_kind); i++) {
        ACTOR* a = pool_at(s_sp_kind, i, NULL);
        if (a != NULL && !s_sp_before[i]) {
            SpTag* g = &s_tag[s_sp_kind][i];
            s_sp_before[i] = TRUE;
            g->used = TRUE;
            g->kind = (u8)s_sp_kind;
            g->acre = (u8)s_sp_acre;
            g->idx = (u8)(s_sp_k - 1);
            g->gen = (u8)(*sp_word(s_sp_kind, s_sp_acre) >> 10);
            g->pos = a->world.position;
            s_spawned_n++;
            if (s_spawned_n <= 40) {
                char t[120];
                snprintf(t, sizeof(t), "town: %s %d at %d,%d (acre %d gen %d, #%d)", s_sp_kind ? "fish" : "insect",
                         s_sp_kind ? ((aGYO_CTRL_ACTOR*)a)->gyo_type : ((aINS_INSECT_ACTOR*)a)->type, (int)a->world.position.x,
                         (int)a->world.position.z, s_sp_acre, g->gen, g->idx);
                web_status(t);
            }
            break;
        }
    }
}

void web_spawn_end(void) {
    if (!s_sp_on) return;
    sqrand(s_sp_saved);
    s_sp_count[s_sp_kind][s_sp_acre] = (u8)s_sp_k;
    s_sp_count_gen[s_sp_kind][s_sp_acre] = (u8)(*sp_word(s_sp_kind, s_sp_acre) >> 10);
    s_sp_on = FALSE;
}

/* one of them is gone in this game: its bit, and a new generation once they all are */
static void sp_gone(SpTag* g) {
    u16* w = sp_word(g->kind, g->acre);
    int gen = *w >> 10, mask = *w & 0x3FF, n;
    if (gen != g->gen || g->idx >= 10) return;
    mask |= 1 << g->idx;
    n = s_sp_count_gen[g->kind][g->acre] == gen ? s_sp_count[g->kind][g->acre] : 0;
    if (n > 0 && n <= 10 && mask == (1 << n) - 1) { gen = (gen + 1) & 0x3F; mask = 0; }
    *w = (u16)((gen << 10) | mask);
    s_gone_n++;
}

/* every frame in the town (outdoors) */
static void spawn_watch(GAME_PLAY* play, PLAYER_ACTOR* pl) {
    int kind, i;
    for (kind = 0; kind < 2; kind++) {
        for (i = 0; i < pool_n(kind); i++) {
            SpTag* g = &s_tag[kind][i];
            int held = FALSE;
            ACTOR* a;
            u16 w;
            if (!g->used) continue;
            a = pool_at(kind, i, &held);
            if (a == NULL) {
                /* gone from this game: far away (the game lets go of them out of sight), or really gone */
                int away = TRUE;
                if (pl != NULL) {
                    f32 dx = pl->actor_class.world.position.x - g->pos.x, dz = pl->actor_class.world.position.z - g->pos.z;
                    away = dx * dx + dz * dz > 560.0f * 560.0f;
                }
                if (!away) sp_gone(g);
                g->used = FALSE;
                continue;
            }
            g->pos = a->world.position;
            w = *sp_word(kind, g->acre);
            if (held) { sp_gone(g); g->used = FALSE; continue; }   /* in this player's net: caught */
            if ((w >> 10) != g->gen || (g->idx < 10 && (w & (1 << g->idx)) != 0)) {
                pool_remove(kind, i);   /* a friend caught it */
                g->used = FALSE;
                s_taken_n++;
            }
        }
    }
    (void)play;
}

/* ---- villagers: one friend's game drives each villager, the others follow it ----
 * Each game says, ten times a second, which villagers it has out (outdoors) and what they are doing; a game that
 * drives one says so (a "claim"). The first game to have a villager out drives it, the others only follow (ac_npc
 * move: web_npc_drive); a game whose player talks to a villager takes it over until the talk ends. */
#define NPC_V (ANIMAL_NUM_MAX + 1)   /* the villagers (Common npclist) */
#define NPC_X 8                       /* the others out today: Joan, Wendell, Saharah, Jack, event hosts, shopkeepers... */
#define NPC_N (NPC_V + NPC_X)
#define NPC_STALE 24
#define NPC_E 20                      /* one entry in a message */
typedef struct {
    int frame;
    u8 claim, talking, seq, tf;
    u16 field;
    xyz_t pos;
    s16 rot;
} NpcRemote;
typedef struct {
    int seen;
    int claim;
    int following;      /* -1 = this game drives it, else the seat it follows */
    int talking, seq, tf;
    xyz_t pos, fpos;
    s16 rot, frot;
} NpcLocal;
static NpcRemote s_npc_rem[SEATS][NPC_N];
static NpcLocal s_npc[NPC_N];
static int s_npc_followed_n;

/* the special characters have no place in the villager list: each game keeps them by name, in its own slots */
static mActor_name_t s_npc_xname[NPC_X];
static int s_npc_xused[NPC_X];
static int npc_xslot(mActor_name_t name, int make) {
    int k, old = -1;
    if (name == EMPTY_NO) return -1;
    for (k = 0; k < NPC_X; k++) if (s_npc_xname[k] == name) { s_npc_xused[k] = s_frame; return NPC_V + k; }
    if (!make) return -1;
    for (k = 0; k < NPC_X; k++) if (old < 0 || s_npc_xused[k] < s_npc_xused[old]) old = k;
    if (s_npc_xname[old] != EMPTY_NO && s_frame - s_npc_xused[old] < 90) return -1;   /* all in use */
    s_npc_xname[old] = name;
    s_npc_xused[old] = s_frame;
    memset(&s_npc[NPC_V + old], 0, sizeof(s_npc[0]));
    { int t; for (t = 0; t < SEATS; t++) memset(&s_npc_rem[t][NPC_V + old], 0, sizeof(s_npc_rem[0][0])); }
    return NPC_V + old;
}
static int npc_index(ACTOR* a) {
    NPC_ACTOR* n = (NPC_ACTOR*)a;
    int i;
    if (n->npc_info.list == NULL) return npc_xslot(n->npc_info.npc_name, TRUE);
    i = (int)(n->npc_info.list - &Common_Get(npclist)[0]);
    return i >= 0 && i < NPC_V ? i : -1;
}
static mActor_name_t npc_name_of(int i) { return i >= NPC_V && i < NPC_N ? s_npc_xname[i - NPC_V] : EMPTY_NO; }

static void npc_reset(void) {
    int k;
    memset(s_npc, 0, sizeof(s_npc));
    for (k = 0; k < NPC_X; k++) { s_npc_xname[k] = EMPTY_NO; s_npc_xused[k] = 0; }
}

int web_npc_drive(ACTOR* actorx, int talking, int seq, int talk_flag, xyz_t* pos, s16* rot, int* seq_out, int* talk_flag_out) {
    NpcLocal* L;
    int i, s, best = -1, best_rank = 1 << 20, my_rank;
    u16 field;
    if (!s_active || s_seat < 0 || s_seat >= SEATS) return FALSE;
    i = npc_index(actorx);
    if (i < 0) return FALSE;
    L = &s_npc[i];
    if (L->seen < s_frame - 2) { L->claim = FALSE; L->following = -1; }   /* (just out again) */
    L->seen = s_frame;
    L->talking = talking;
    L->seq = seq;
    L->tf = talk_flag;
    L->pos = actorx->world.position;
    L->rot = actorx->shape_info.rotation.y;
    field = (u16)mFI_GetFieldId();
    for (s = 0; s < SEATS; s++) {
        NpcRemote* r = &s_npc_rem[s][i];
        int rank;
        if (s == s_seat || !s_pup[s].used || !r->claim || s_frame - r->frame > NPC_STALE || r->field != field) continue;
        rank = (r->talking ? 0 : 1) * 16 + s;
        if (rank < best_rank) { best_rank = rank; best = s; }
    }
    my_rank = (talking ? 0 : 1) * 16 + s_seat;
    if (best < 0 || ((L->claim || talking) && my_rank < best_rank)) {
        /* this game drives it */
        if (!L->claim) {
            char t[64];
            snprintf(t, sizeof(t), "town: villager %d is driven here%s", i, talking ? " (talking)" : "");
            web_status(t);
        }
        L->claim = TRUE;
        L->following = -1;
        return FALSE;
    }
    /* a friend's game drives it: follow */
    {
        NpcRemote* r = &s_npc_rem[best][i];
        f32 dx, dy, dz;
        if (L->following != best) {
            char t[96];
            L->fpos = actorx->world.position;
            L->frot = actorx->shape_info.rotation.y;
            snprintf(t, sizeof(t), "town: villager %d follows the game in seat %d", i, best);
            web_status(t);
        }
        L->claim = FALSE;
        L->following = best;
        dx = r->pos.x - L->fpos.x;
        dy = r->pos.y - L->fpos.y;
        dz = r->pos.z - L->fpos.z;
        if (dx * dx + dz * dz > 200.0f * 200.0f) L->fpos = r->pos;
        else {
            L->fpos.x += dx * 0.25f;
            L->fpos.y += dy * 0.25f;
            L->fpos.z += dz * 0.25f;
        }
        L->frot += (s16)((s16)(r->rot - L->frot) * 0.3f);
        *pos = L->fpos;
        *rot = L->frot;
        *seq_out = r->seq;
        *talk_flag_out = r->tf;
        s_npc_followed_n++;
        return TRUE;
    }
}

/* [3][2][field u16][n] + n x [index][flags: 1 claim, 2 talking][x][y][z f32][rot u16][seq][talk flag][name u16]
 * (name: the special characters', who are found by it; EMPTY_NO for villagers) */
static void send_npcs(void) {
    u8 b[6 + NPC_N * NPC_E];
    int i, n = 0;
    b[0] = K_EVENT;
    b[1] = 2;
    put16(b + 2, (u16)mFI_GetFieldId());
    for (i = 0; i < NPC_N; i++) {
        NpcLocal* L = &s_npc[i];
        u8* e;
        if (L->seen < s_frame - 3 || !L->claim) continue;
        e = b + 5 + n * NPC_E;
        e[0] = (u8)i;
        e[1] = (u8)((L->claim ? 1 : 0) | (L->talking ? 2 : 0));
        putf(e + 2, L->pos.x);
        putf(e + 6, L->pos.y);
        putf(e + 10, L->pos.z);
        put16(e + 14, (u16)L->rot);
        e[16] = (u8)L->seq;
        e[17] = (u8)L->tf;
        put16(e + 18, (u16)npc_name_of(i));
        n++;
    }
    b[4] = (u8)n;
    if (n) nook_town_send(b, 5 + n * NPC_E);
}

/* [3][seat][2][field u16][n] + n x NPC_E */
static void got_npcs(const u8* m, int len) {
    int seat = m[1], n, k;
    u16 field;
    if (len < 6 || seat >= SEATS) return;
    field = get16(m + 3);
    n = m[5];
    if (len < 6 + n * NPC_E) return;
    for (k = 0; k < n; k++) {
        const u8* e = m + 6 + k * NPC_E;
        NpcRemote* r;
        int i = e[0];
        if (i >= NPC_N) continue;
        if (i >= NPC_V && (i = npc_xslot((mActor_name_t)get16(e + 18), TRUE)) < 0) continue;   /* by name */
        r = &s_npc_rem[seat][i];
        r->frame = s_frame;
        r->field = field;
        r->claim = (e[1] & 1) != 0;
        r->talking = (e[1] & 2) != 0;
        r->pos.x = getf(e + 2);
        r->pos.y = getf(e + 6);
        r->pos.z = getf(e + 10);
        r->rot = (s16)get16(e + 14);
        r->seq = e[16];
        r->tf = e[17];
        /* not out in this game: it is where the friend's game has it (so it shows up there when this player comes) */
        if (i < NPC_V && r->claim && s_active && s_npc[i].seen < s_frame - 30 && field == (u16)mFI_GetFieldId() &&
            mFI_GET_TYPE(field) == mFI_FIELD_FG && Common_Get(npclist)[i].name != EMPTY_NO) {
            Common_Get(npclist)[i].position = r->pos;
        }
    }
}

/* now and then, into the page's log: the shared insects and fish, and the villagers followed */
static void play_report(void) {
    static int last;
    char t[200];
    int sum = s_spawned_n + s_gone_n + s_taken_n + s_npc_followed_n;
    if (sum == last) return;
    last = sum;
    snprintf(t, sizeof(t), "town: insects and fish made %d, gone here %d, taken by friends %d; villager frames following a friend %d",
             s_spawned_n, s_gone_n, s_taken_n, s_npc_followed_n);
    web_status(t);
}


/* ---- achievements (library v3): this player's progress, sent to the bot now and then as {t:'ach', ...}; the bot
 * (nooknet.js) decides what it earns. State is read from the save; four things are only seen as they happen. ---- */
static int s_ach_ev[5];          /* 1 planted another town's fruit, 2 sold turnips for more than Joan's price,
                                    3 mailed a villager, 4 dug up a gyroid */
static int s_ach_hra;            /* the best Happy Room Academy score seen this session */
static int s_ach_due;
static char s_ach_last[512];

void web_ach_event(int kind) { if (kind > 0 && kind < 5) { s_ach_ev[kind]++; s_ach_due = TRUE; } }
void web_ach_hra(int points) { if (points > s_ach_hra) s_ach_hra = points; s_ach_due = TRUE; }

static int ach_bits(const u32* v, int n) {
    int i, c = 0;
    for (i = 0; i < n; i++) {
        u32 x = v[i];
        while (x) { x &= x - 1; c++; }   /* (MSVC has no __builtin_popcount) */
    }
    return c;
}
static int ach_ftr_have(mActor_name_t ftr) {
    int idx = mRmTp_FtrItemNo2FtrIdx(ftr);
    return idx >= 0 && idx < FTR_NUM && (Now_Private->furniture_collected_bitfield[idx >> 5] >> (idx & 31)) & 1;
}

static void ach_poll(int mode) {
    Private_c* p = Now_Private;
    int i, fish = 0, bugs = 0, fos = 0, fosAll = 0, mus = 0, nes = 0, gyro = 0, job = 0, debt = 0, perfect = 0;
    int hra = s_ach_hra, home = mode == 1, me = Common_Get(player_no) + 1;
    u32 bells;
    char json[512];
    if (p == NULL || !p->exists) return;
    for (i = 0; i < FISH_NUM; i++) fish += mSM_COLLECT_FISH_GET(i) != FALSE;
    for (i = 0; i < INSECT_ONLY_NUM; i++) bugs += mSM_COLLECT_INSECT_GET(i) != FALSE;
    for (i = 0; i <= FTR_FAMICOM_COMMON18 - FTR_FAMICOM_COMMON00; i++) nes |= ach_ftr_have(FTR_START(FTR_FAMICOM_COMMON00) + i * 4);
    for (i = HANIWA_START; i <= HANIWA_END; i += 4) gyro += ach_ftr_have((mActor_name_t)i);
    bells = p->inventory.wallet + p->bank_account;
    if (home) {
        /* the museum: what this resident gave (the town's museum keeps who gave each thing) */
        mMmd_info_c* m = Save_GetPointer(museum_display);
        int all = 0, hs;
        for (i = 0; i < mMmd_FOSSIL_NUM; i++) {
            int d = mMmd_FOSSIL_BIT(*m, i);
            if (mMmd_IS_DONATED(d)) all++;
            if (d == me) { fos++; mus++; }
        }
        fosAll = all == mMmd_FOSSIL_NUM && fos > 0;
        for (i = 0; i < mMmd_ART_NUM; i++) mus += mMmd_ART_BIT(*m, i) == me;
        for (i = 0; i < mMmd_INSECT_NUM; i++) mus += mMmd_INSECT_BIT(*m, i) == me;
        for (i = 0; i < mMmd_FISH_NUM; i++) mus += mMmd_FISH_BIT(*m, i) == me;
        job = !mEv_CheckFirstJob() && !mEv_CheckFirstIntro();
        debt = job && p->inventory.loan == 0;
        perfect = mFAs_GetFieldRank() == mFAs_FIELDRANK_SIX || Save_Get(good_field.perfect_day_streak) > 0;
        hs = mHS_get_arrange_idx(Common_Get(player_no)) & 3;
        if (Save_Get(homes[hs]).flags.hra_reward0 && hra < mMkRm_REWARD0_POINTS) hra = mMkRm_REWARD0_POINTS;
        if (Save_Get(homes[hs]).flags.hra_reward1 && hra < mMkRm_REWARD1_POINTS) hra = mMkRm_REWARD1_POINTS;
    }
    snprintf(json, sizeof(json),
             "{\"t\":\"ach\",\"home\":%d,\"job\":%d,\"debt\":%d,\"fish\":%d,\"fishN\":%d,\"bugs\":%d,\"bugsN\":%d,"
             "\"fos\":%d,\"fosAll\":%d,\"mus\":%d,\"bells\":%u,\"nes\":%d,\"kk\":%d,\"gold\":%d,\"event\":%d,"
             "\"perfect\":%d,\"hra\":%d,\"days\":%d,\"gyro\":%d,\"plant\":%d,\"turnip\":%d,\"vletter\":%d,\"dig\":%d}",
             home, job, debt, fish, FISH_NUM, bugs, INSECT_ONLY_NUM, fos, fosAll, mus, (unsigned)bells, nes,
             ach_bits(p->music_collected_bitfield, 2) > 0, p->golden_items_collected != 0,
             (p->soncho_trophy_field0 & ((1u << mSC_EVENT_NUM) - 1)) != 0, perfect, hra,
             ach_bits(p->calendar.played_days, lbRTC_MONTHS_MAX), gyro, s_ach_ev[1], s_ach_ev[2], s_ach_ev[3], s_ach_ev[4]);
    if (strcmp(json, s_ach_last) == 0) return;
    nook_town_event(json);
    memset(s_ach_ev, 0, sizeof(s_ach_ev));
    /* what was sent is the base: the same numbers with no new events are not sent again */
    snprintf(s_ach_last, sizeof(s_ach_last), "%s", json);
    {
        char* e = strstr(s_ach_last, ",\"plant\":");
        if (e) snprintf(e, sizeof(s_ach_last) - (e - s_ach_last), ",\"plant\":0,\"turnip\":0,\"vletter\":0,\"dig\":0}");
    }
}

/* ---- presence ---- */
static void send_presence(GAME_PLAY* play, PLAYER_ACTOR* pl) {
    u8 b[56];
    Private_c* pr = Now_Private;
    memset(b, 0, sizeof(b));
    b[0] = K_PRESENCE;
    b[1] = 1;
    b[2] = pl != NULL ? 1 : 0;
    b[3] = (u8)pr->gender;
    put16(b + 4, (u16)play->scene_id);
    put16(b + 6, (u16)mFI_GetFieldId());
    if (pl != NULL) {
        ACTOR* a = &pl->actor_class;
        putf(b + 8, a->world.position.x);
        putf(b + 12, a->world.position.y);
        putf(b + 16, a->world.position.z);
        put16(b + 20, (u16)a->shape_info.rotation.y);
        put16(b + 22, (u16)pl->animation0_idx);
        put16(b + 24, (u16)pl->animation1_idx);
        b[26] = (u8)pl->part_table_idx;
        b[27] = (u8)pl->eye_tex_idx;
        b[28] = (u8)pl->mouth_tex_idx;
        putf(b + 32, pl->keyframe0.frame_control.current_frame);
        putf(b + 36, pl->keyframe1.frame_control.current_frame);
        putf(b + 40, pl->keyframe0.frame_control.speed);
    }
    b[29] = (u8)pr->face;
    put16(b + 30, pr->cloth.idx);
    memcpy(b + 44, pr->player_ID.player_name, PLAYER_NAME_LEN);
    b[52] = (u8)Common_Get(player_no);
    put16(b + 54, (u16)s_frame);
    nook_town_send(b, sizeof(b));
}

/* [3] [1 = look] [cloth u16] [palette u8] [texture]: the original design this player wears */
static void send_look(void) {
    static u8 b[5 + mNW_DESIGN_TEX_SIZE];
    Private_c* pr = Now_Private;
    int org = pr->cloth.idx - (CLOTH_NUM + 1);
    if (org < 0 || org >= mPr_ORIGINAL_DESIGN_COUNT) return;
    b[0] = K_EVENT;
    b[1] = 1;
    put16(b + 2, pr->cloth.idx);
    b[4] = pr->my_org[org].palette;
    memcpy(b + 5, pr->my_org[org].design.data, mNW_DESIGN_TEX_SIZE);
    nook_town_send(b, sizeof(b));
}

static void got_presence(const u8* m, int len) {
    /* the bot puts the seat at [1]; the sender's bytes [1..] follow at [2..] */
    int seat = m[1];
    const u8* b = m + 1;
    Puppet* p;
    if (len < 57 || seat >= SEATS || seat == s_seat) return;
    p = &s_pup[seat];
    if (!p->used) {
        memset(p, 0, sizeof(*p));
        p->used = TRUE;
        p->cur_gender = p->cur_anim0 = p->cur_anim1 = p->cur_part = p->cur_face = p->cur_cloth = -1;
        p->got_new = 2;
    }
    p->last_seen = s_frame;
    p->gender = b[3] ? 1 : 0;
    p->scene = (s16)get16(b + 4);
    p->field = get16(b + 6);
    p->visible = b[2] != 0;
    {
        /* how fast they move, from where they were the last time (to run them on between messages) */
        xyz_t was = p->target;
        s16 rot_was = p->rot_target;
        int dt = s_frame - p->target_frame;
        p->target.x = getf(b + 8);
        p->target.y = getf(b + 12);
        p->target.z = getf(b + 16);
        p->rot_target = (s16)get16(b + 20);
        if (p->got_new || dt <= 0 || dt > 20) {
            p->vel.x = p->vel.y = p->vel.z = 0.0f;
            p->rot_vel = 0;
        } else {
            f32 vx = (p->target.x - was.x) / dt, vy = (p->target.y - was.y) / dt, vz = (p->target.z - was.z) / dt;
            if (vx * vx + vz * vz > 40.0f * 40.0f) vx = vy = vz = 0.0f;   /* a jump (a door, a warp): no run-on */
            p->vel.x = p->vel.x * 0.4f + vx * 0.6f;
            p->vel.y = p->vel.y * 0.4f + vy * 0.6f;
            p->vel.z = p->vel.z * 0.4f + vz * 0.6f;
            p->rot_vel = (s16)((s16)(p->rot_target - rot_was) / dt);
        }
        p->target_frame = s_frame;
    }
    p->anim0 = (s16)get16(b + 22);
    p->anim1 = (s16)get16(b + 24);
    p->part_idx = (s8)b[26];
    p->eye = b[27];
    p->mouth = b[28];
    p->face = b[29];
    p->cloth = get16(b + 30);
    p->frame0 = getf(b + 32);
    p->frame1 = getf(b + 36);
    p->speed = getf(b + 40);
    memcpy(p->name, b + 44, PLAYER_NAME_LEN);
    if (p->got_new) { p->pos = p->target; p->rot = p->rot_target; }
    p->got_new = p->got_new > 1 ? 1 : TRUE;
}

static void got_event(const u8* m, int len) {
    int seat = m[1];
    Puppet* p;
    if (len < 3 || seat >= SEATS) return;
    p = &s_pup[seat];
    if (m[2] == 0) {   /* gone */
        p->used = FALSE;
        memset(s_npc_rem[seat], 0, sizeof(s_npc_rem[seat]));
        return;
    }
    if (m[2] == 2) { got_npcs(m, len); return; }
    if (m[2] == 1 && len >= 6 + mNW_DESIGN_TEX_SIZE) {
        p->have_org = TRUE;
        p->org_cloth = get16(m + 3);
        p->org_pal = m[5];
        memcpy(p->org_tex, m + 6, mNW_DESIGN_TEX_SIZE);
        p->cur_cloth = -1;
    }
}

/* ---- letters to friends who live in the other towns ----
 * Each game at home tells the bot who lives in its town (their personal IDs); the bot sends every game the people of
 * all the towns. The address book (m_address_ovl.c) lists the ones of other towns too, and a letter for one of them,
 * given to the post office (ac_npc_post_girl.c_inc), goes to the bot instead of the town's post office. The bot keeps
 * it for that town and hands it to a game playing there, which puts it in the friend's mailbox (the town's data then
 * shares it, as any change). */
#define K_MAIL 4      /* game -> bot: [4][land u16] + Mail_c;   bot -> game: [4][seat][id u32] + Mail_c */
#define K_PEOPLE 5    /* game -> bot: [5][land u16][n] + n x PersonalID;   bot -> game: [5][seat][n] + n x PersonalID */
#define K_MAIL_ACK 6  /* game -> bot: [6][id u32][result: 1 put in the mailbox, 0 mailbox full, 2 nobody of that name] */
#define MAIL_PEOPLE_MAX 16
static PersonalID_c s_people[MAIL_PEOPLE_MAX];
static int s_people_n;
static int s_mail_out_n, s_mail_in_n;

static void send_people(void) {
    u8 b[4 + PLAYER_NUM * sizeof(PersonalID_c)];
    int i, n = 0;
    for (i = 0; i < PLAYER_NUM; i++) {
        PersonalID_c* pid = &Save_Get(private_data[i]).player_ID;
        if (mPr_NullCheckPersonalID(pid)) continue;
        memcpy(b + 4 + n * sizeof(PersonalID_c), pid, sizeof(PersonalID_c));
        n++;
    }
    b[0] = K_PEOPLE;
    put16(b + 1, Save_Get(land_info.id));
    b[3] = (u8)n;
    nook_town_send(b, 4 + n * (int)sizeof(PersonalID_c));
}

static void got_people(const u8* m, int len) {
    int n = len >= 3 ? m[2] : 0, i;
    if (len < 3 + n * (int)sizeof(PersonalID_c)) return;
    if (n > MAIL_PEOPLE_MAX) n = MAIL_PEOPLE_MAX;
    for (i = 0; i < n; i++) memcpy(&s_people[i], m + 3 + i * sizeof(PersonalID_c), sizeof(PersonalID_c));
    s_people_n = n;
}

/* the address book: the friends of the other towns (not this town's, which the game lists itself) */
int web_mail_people(Mail_nm_c* out, int max) {
    int i, j, n = 0;
    u16 land = Save_Get(land_info.id);
    for (i = 0; i < s_people_n && n < max; i++) {
        PersonalID_c* pid = &s_people[i];
        int here = pid->land_id == land;
        if (mPr_NullCheckPersonalID(pid)) continue;
        for (j = 0; !here && j < PLAYER_NUM; j++) here = mPr_CheckCmpPersonalID(pid, &Save_Get(private_data[j]).player_ID);
        if (here || mPr_CheckCmpPersonalID(pid, &Now_Private->player_ID)) continue;
        mPr_CopyPersonalID(&out[n].personalID, pid);
        out[n].type = mMl_NAME_TYPE_PLAYER;
        n++;
    }
    return n;
}

/* the post office took a letter: TRUE = it is for a friend of another town, and went to the bot */
int web_mail_out(Mail_c* mail) {
    u8 b[3 + sizeof(Mail_c)];
    PersonalID_c* to = &mail->header.recipient.personalID;
    int j;
    if (mail->header.recipient.type != mMl_NAME_TYPE_PLAYER || mPr_NullCheckPersonalID(to)) return FALSE;
    if (mMl_hunt_for_send_address(mail) != -1) return FALSE;   /* lives here: the town's own post office */
    for (j = 0; j < s_people_n; j++) if (mPr_CheckCmpPersonalID(to, &s_people[j])) break;
    if (j == s_people_n || !nook_town_on()) return FALSE;
    b[0] = K_MAIL;
    put16(b + 1, to->land_id);
    memcpy(b + 3, mail, sizeof(Mail_c));
    nook_town_send(b, sizeof(b));
    s_mail_out_n++;
    {
        char t[96];
        snprintf(t, sizeof(t), "town: a letter went to the bot for another town (land %u)", (unsigned)to->land_id);
        web_status(t);
    }
    return TRUE;
}

/* a friend's letter for someone of this town: into their mailbox */
static void got_mail(const u8* m, int len) {
    Mail_c mail;
    u8 ack[6];
    u32 id;
    int house, slot, res;
    if (len < 6 + (int)sizeof(Mail_c)) return;
    id = (u32)m[2] | ((u32)m[3] << 8) | ((u32)m[4] << 16) | ((u32)m[5] << 24);
    memcpy(&mail, m + 6, sizeof(Mail_c));
    if (mail.content.font == mMl_FONT_SEND) mail.content.font = mail.present != EMPTY_NO ? mMl_FONT_RECV_PLAYER_PRESENT : mMl_FONT_RECV;
    house = mMl_hunt_for_send_address(&mail);
    if (house < 0) {
        /* no house has that owner on it: the resident's own house, by who they are */
        int pr = mPr_GetPrivateIdx(&mail.header.recipient.personalID);
        if (pr >= 0 && pr < PLAYER_NUM) house = mHS_get_arrange_idx(pr);
        {
            char t[160];
            PersonalID_c* r = &mail.header.recipient.personalID;
            PersonalID_c* o = house >= 0 ? &Save_Get(homes[house]).ownerID : NULL;
            snprintf(t, sizeof(t), "town: letter for player %u of land %u: resident %d, house %d (owner %u/%u)", (unsigned)r->player_id,
                     (unsigned)r->land_id, pr, house, o ? (unsigned)o->player_id : 0, o ? (unsigned)o->land_id : 0);
            web_status(t);
        }
    }
    if (house < 0) res = 2;
    else if ((slot = mMl_chk_mail_free_space(Save_Get(homes[house]).mailbox, HOME_MAILBOX_SIZE)) < 0) res = 0;
    else {
        mMl_copy_mail(Save_Get(homes[house]).mailbox + slot, &mail);
        res = 1;
        s_mail_in_n++;
    }
    ack[0] = K_MAIL_ACK;
    ack[1] = (u8)id; ack[2] = (u8)(id >> 8); ack[3] = (u8)(id >> 16); ack[4] = (u8)(id >> 24);
    ack[5] = (u8)res;
    nook_town_send(ack, sizeof(ack));
    {
        char t[96];
        snprintf(t, sizeof(t), "town: a friend's letter from another town %s (house %d)",
                 res == 1 ? "is in the mailbox" : res == 0 ? "waits: the mailbox is full" : "has nobody here to go to", house);
        web_status(t);
    }
}

static void pull_messages(void) {
    static u8 m[8192];
    int len, guard = 0;
    while (guard++ < 512 && (len = nook_town_recv(m, sizeof(m))) != 0) {
        if (len < 2) continue;
        switch (m[0]) {
            case K_PRESENCE: got_presence(m, len); break;
            case K_FIELD:
                if (s_active && s_snap_ok) got_field(m, len);
                else if (m[1] == 255 && len >= 4) pre_keep(m, len);   /* the town's kept changes, before the save loads */
                break;
            case K_EVENT: got_event(m, len); break;
            case K_MAIL: if (s_active && s_snap_ok && s_mode == 1) got_mail(m, len); break;
            case K_PEOPLE: got_people(m, len); break;
        }
    }
}

/* ---- the puppet's model ---- */
static void pup_textures(Puppet* p) {
    if (p->cur_face != p->face + p->gender * 16) {
        u32 rom = mPlib_web_face_tex_rom(p->gender, p->face);
        _JW_GetResourceAram(rom, p->face_tex, 0xE00);
        _JW_GetResourceAram(rom + 0xE00, (u8*)p->face_pal, mNW_PALETTE_SIZE);
        pc_bswap16_array(p->face_pal, 16);
        p->cur_face = p->face + p->gender * 16;
    }
    if (p->cur_cloth != p->cloth) {
        if (mPlib_Check_PlayerClothInAram(p->cloth)) {
            _JW_GetResourceAram(JW_GetAramAddress(RESOURCE_TEX_BOY) + p->cloth * mNW_DESIGN_TEX_SIZE, p->cloth_tex, mNW_DESIGN_TEX_SIZE);
            _JW_GetResourceAram(JW_GetAramAddress(RESOURCE_PALLET_BOY) + p->cloth * mNW_PALETTE_SIZE, (u8*)p->cloth_pal, mNW_PALETTE_SIZE);
            pc_bswap16_array(p->cloth_pal, 16);
        } else if (p->have_org && p->org_cloth == p->cloth) {
            memcpy(p->cloth_tex, p->org_tex, mNW_DESIGN_TEX_SIZE);
            memcpy(p->cloth_pal, mNW_PaletteIdx2Palette(p->org_pal), mNW_PALETTE_SIZE);
        } else {
            /* their own design, not here yet: the first shirt for now */
            _JW_GetResourceAram(JW_GetAramAddress(RESOURCE_TEX_BOY), p->cloth_tex, mNW_DESIGN_TEX_SIZE);
            _JW_GetResourceAram(JW_GetAramAddress(RESOURCE_PALLET_BOY), (u8*)p->cloth_pal, mNW_PALETTE_SIZE);
            pc_bswap16_array(p->cloth_pal, 16);
            if (!p->have_org) { p->cur_cloth = -2; return; }
        }
        p->cur_cloth = p->cloth;
    }
}

static void pup_animate(Puppet* p) {
    int a0 = p->anim0 >= 0 && p->anim0 < mPlayer_ANIM_NUM ? p->anim0 : 0;
    int a1 = p->anim1 >= 0 && p->anim1 < mPlayer_ANIM_NUM ? p->anim1 : a0;
    int part = p->part_idx >= 0 && p->part_idx < mPlayer_PART_TABLE_NUM ? p->part_idx : 0;
    if (p->cur_gender != p->gender) {
        cKF_SkeletonInfo_R_ct(&p->kf0, p->gender == mPr_SEX_MALE ? &cKF_bs_r_boy_1 : &cKF_bs_r_grl_1, NULL, p->joint, p->morph);
        p->kf1 = p->kf0;
        p->cur_gender = p->gender;
        p->cur_anim0 = p->cur_anim1 = -1;
    }
    if (p->cur_part != part) {
        mPlib_DMA_player_Part_Table(p->part_table, part);
        p->cur_part = part;
    }
    if (p->cur_anim0 != a0) {
        cKF_SkeletonInfo_R_init_standard_repeat_setframeandspeedandmorph(&p->kf0, mPlib_Get_Pointer_Animation(a0), NULL,
                                                                         p->frame0, p->speed, p->cur_anim0 < 0 ? 0.0f : 4.0f);
        p->cur_anim0 = a0;
    }
    if (p->cur_anim1 != a1) {
        cKF_SkeletonInfo_R_init_standard_repeat_setframeandspeedandmorph(&p->kf1, mPlib_Get_Pointer_Animation(a1), NULL,
                                                                         p->frame1, p->speed, p->cur_anim1 < 0 ? 0.0f : 4.0f);
        p->cur_anim1 = a1;
    }
    if (p->got_new) {
        /* keep the animation on the sender's frame (it runs on by itself in between) */
        f32 d = p->kf0.frame_control.current_frame - p->frame0;
        if (d > 3.0f || d < -3.0f) p->kf0.frame_control.current_frame = p->frame0;
        d = p->kf1.frame_control.current_frame - p->frame1;
        if (d > 3.0f || d < -3.0f) p->kf1.frame_control.current_frame = p->frame1;
        p->kf0.frame_control.speed = p->speed;
        p->kf1.frame_control.speed = p->speed;
        p->got_new = FALSE;
    }
    cKF_SkeletonInfo_R_combine_play(&p->kf0, &p->kf1, p->part_table);
}

/* Dead reckoning: between their messages a friend runs on at the speed they last had (for up to 10 frames), and
 * this game's copy eases toward that guess, so it moves smoothly and keeps up instead of trailing a message behind. */
static void pup_move(Puppet* p) {
    int ahead = s_frame - p->target_frame;
    xyz_t guess = p->target;
    s16 rot_guess = p->rot_target;
    f32 dx, dy, dz;
    if (ahead > 10) ahead = 10;
    if (ahead > 0) {
        guess.x += p->vel.x * ahead;
        guess.y += p->vel.y * ahead;
        guess.z += p->vel.z * ahead;
        rot_guess += (s16)(p->rot_vel * ahead);
    }
    dx = guess.x - p->pos.x; dy = guess.y - p->pos.y; dz = guess.z - p->pos.z;
    if (dx * dx + dy * dy + dz * dz > 160.0f * 160.0f) p->pos = guess;
    else {
        /* the run-on speed itself, plus a part of what is left to catch up */
        p->pos.x += dx * 0.35f;
        p->pos.y += dy * 0.35f;
        p->pos.z += dz * 0.35f;
    }
    p->rot += (s16)((s16)(rot_guess - p->rot) * 0.4f);
}

/* Called every frame of the town's play (m_play.c Game_play_move) */
void web_town_move(GAME_PLAY* play) {
    s_play_now = play;
    static f32 labels[SEATS * 4];
    ACTOR* pa;
    PLAYER_ACTOR* pl = NULL;
    int i, nl = 0, on = nook_town_on();
    s_frame++;
    if (!on) { s_active = FALSE; return; }
    s_seat = nook_town_seat();
    pa = play->actor_info.list[ACTOR_PART_PLAYER].actor;
    if (pa != NULL && pa->id == mAc_PROFILE_PLAYER) pl = (PLAYER_ACTOR*)pa;

    {
        int mode = town_mode(play);
        s_active = mode != 0;
        if (s_active) {
            int slot = mode == 1 ? Common_Get(player_no) : -1;
            u16 land = Save_Get(land_info.id);
            static char last_name[PLAYER_NAME_LEN + 1];
            static char last_town[LAND_NAME_SIZE + 1];
            char name[PLAYER_NAME_LEN + 1];
            char town[LAND_NAME_SIZE + 1];
            /* another town than the one the ground snapshot is of (rode the train there, or back home): a new
             * snapshot, and the players of the old town are not here */
            static u16 ready_land;
            if (!s_snap_ok || !s_have_land || land != s_land_id) {
                if (s_have_land && land != s_land_id) memset(s_virt, 0, sizeof(s_virt));   /* another town's */
                s_land_id = land;
                s_have_land = TRUE;
                spawn_reset();
                snap_take();
            }
            game_text(name, Now_Private->player_ID.player_name, PLAYER_NAME_LEN);
            game_text(town, Save_Get(land_info.name), LAND_NAME_SIZE);
            if (!s_ready_sent || mode != s_mode || land != ready_land || slot != s_my_slot || strcmp(name, last_name) != 0 ||
                strcmp(town, last_town) != 0) {
                char json[200];
                if (s_ready_sent && (mode != s_mode || land != ready_land)) {
                    for (i = 0; i < SEATS; i++) s_pup[i].used = FALSE;   /* the players of the old town are not here */
                }
                ready_land = land;
                strcpy(last_name, name);
                strcpy(last_town, town);
                snprintf(json, sizeof(json), "{\"t\":\"ready\",\"slot\":%d,\"name\":\"%s\",\"land\":%u,\"visit\":%d,\"town\":\"%s\"}",
                         slot, name, (unsigned)land, mode == 2 ? 1 : 0, town);
                nook_town_event(json);
                if (mode == 1) send_people();   /* who lives here, for the other towns' address books */
                s_ready_sent = TRUE;
                s_my_slot = slot;
                s_mode = mode;
            }
        }
    }
    pull_messages();
    {
        /* the headless test kit only (Module.nookTown.debugSave): 1 = save now, 2 = Nook's first job done (the
         * station's porter lets a resident travel only after it) */
        int dbg = nook_town_debug_save();
        if (dbg == 1) {
            extern int web_debug_save(void);
            char json[64];
            int r;
            fg_overlay();
            r = web_debug_save();
            fg_overlay_end();
            snprintf(json, sizeof(json), "{\"t\":\"debugsave\",\"r\":%d}", r);
            nook_town_event(json);
        } else if (dbg == 2 && Common_Get(player_no) < PLAYER_NUM) {
            mEv_EventOFF(mEv_SAVED_FIRSTJOB_PLR0 + Common_Get(player_no));
            mEv_EventOFF(mEv_SAVED_FJOPENQUEST_PLR0 + Common_Get(player_no));
            mEv_UnSetFirstIntro();
            nook_town_event("{\"t\":\"debugjob\"}");
        } else if (dbg == 3 && pl != NULL) {
            /* 3 = put the player at a spot (the test kit's way to the station) */
            extern void nook_town_debug_pos(f32* out);
            f32 xz[2];
            ACTOR* a = &pl->actor_class;
            char json[96];
            nook_town_debug_pos(xz);
            a->world.position.x = xz[0];
            a->world.position.z = xz[1];
            a->world.position.y = mCoBG_GetBgY_OnlyCenter_FromWpos(a->world.position, 0.0f);
            a->last_world_position = a->world.position;
            snprintf(json, sizeof(json), "{\"t\":\"debugpos\",\"x\":%d,\"y\":%d,\"z\":%d}", (int)a->world.position.x,
                     (int)a->world.position.y, (int)a->world.position.z);
            nook_town_event(json);
        } else if (dbg == 4) {
            /* 4 = a test letter to the first friend of another town in the address book */
            Mail_nm_c who[MAIL_PEOPLE_MAX];
            int n = web_mail_people(who, MAIL_PEOPLE_MAX);
            static Mail_c mail;
            static const char text[] = "Hello from the other town! This letter came by train.";
            char json[64];
            int r = 0;
            if (n > 0) {
                mMl_init_mail(&mail, &Now_Private->player_ID);
                mMl_set_to_plname(&mail, &who[0].personalID);
                memset(mail.content.body, CHAR_SPACE, MAIL_BODY_LEN);
                memcpy(mail.content.body, text, sizeof(text) - 1);
                mail.content.font = mMl_FONT_RECV;
                mail.content.paper_type = 1;
                r = web_mail_out(&mail);
            }
            snprintf(json, sizeof(json), "{\"t\":\"debugmail\",\"people\":%d,\"r\":%d}", n, r);
            nook_town_event(json);
        } else if (dbg == 5 && Now_Private != NULL) {
            /* 5 = achievements test: 20 fish in the catalog, 150,000 Bells in the bank, a gyroid dug up */
            for (i = 0; i < 20; i++) mSM_COLLECT_FISH_SET(i);
            Now_Private->bank_account += 150000;
            web_ach_event(4);
            nook_town_event("{\"t\":\"debugach\"}");
        } else if (dbg == 6 && pl != NULL) {
            /* 6 = put the player just south of a friend's house (the test kit's house-visit test) */
            int h, mine = mHS_get_arrange_idx(Common_Get(player_no) & 3), pick = -1, bx, bz, ux, uz;
            char json[240];
            int n = snprintf(json, sizeof(json), "{\"t\":\"debughouse\",\"mine\":%d,\"houses\":[", mine);
            f32 hx[PLAYER_NUM], hz[PLAYER_NUM];
            for (h = 0; h < PLAYER_NUM; h++) hx[h] = hz[h] = -1.0f;
            fg_overlay();
            for (bz = 0; bz < FG_BLOCK_Z_NUM; bz++)
                for (bx = 0; bx < FG_BLOCK_X_NUM; bx++)
                    for (uz = 0; uz < UT_Z_NUM; uz++)
                        for (ux = 0; ux < UT_X_NUM; ux++) {
                            mActor_name_t it = Save_Get(fg[bz][bx]).items[uz][ux];
                            if (it >= HOUSE0 && it < HOUSE0 + PLAYER_NUM) {
                                hx[it - HOUSE0] = (bx + 1) * 640.0f + ux * 40.0f + 20.0f;
                                hz[it - HOUSE0] = (bz + 1) * 640.0f + uz * 40.0f + 20.0f;
                            }
                        }
            fg_overlay_end();
            for (h = 0; h < PLAYER_NUM; h++) {
                int owned = mPr_NullCheckPersonalID(&Save_Get(homes[h]).ownerID) == FALSE;
                n += snprintf(json + n, sizeof(json) - n, "%s[%d,%d,%d]", h ? "," : "", (int)hx[h], (int)hz[h], owned);
                if (hx[h] >= 0.0f && owned && h != mine && pick < 0) pick = h;
            }
            if (pick < 0 && Now_Private != NULL && hx[(mine + 1) & 3] >= 0.0f) {
                /* (a test town with no friend's house yet: lend the next house an owner) */
                pick = (mine + 1) & 3;
                Save_Get(homes[pick]).ownerID = Now_Private->player_ID;
                Save_Get(homes[pick]).ownerID.player_id ^= 0x1;
            }
            snprintf(json + n, sizeof(json) - n, "],\"pick\":%d}", pick);
            if (pick >= 0) {
                ACTOR* a = &pl->actor_class;
                a->world.position.x = hx[pick] + ((pick & 1) ? -51.0f : 50.0f);   /* (the door, from ac_haniwa_move) */
                a->world.position.z = hz[pick] + 95.0f;
                a->world.position.y = mCoBG_GetBgY_OnlyCenter_FromWpos(a->world.position, 0.0f);
                a->last_world_position = a->world.position;
            }
            nook_town_event(json);
        }
    }
    if (!s_active) return;

    if (mFI_GET_TYPE(mFI_GetFieldId()) == mFI_FIELD_FG) spawn_watch(play, pl);
    if (s_frame % 3 == 0) send_npcs();
    if ((s_frame & 1) == 0) send_presence(play, pl);
    if (s_frame % 150 == 1) send_look();
    if (s_frame % 8 == 0 && s_snap_ok) send_town_changes();
    if (s_frame % 600 == 300) { sync_report(); play_report(); }
    if (s_frame % 1800 == 900 && s_active && s_mode == 1) send_people();
    if (s_frame % 120 == 60 || (s_ach_due && s_frame % 15 == 0)) { s_ach_due = FALSE; ach_poll(s_mode); }
    /* the bot has no copy of this player's home town yet (nobody has saved it): save once, outdoors and idle, after
     * Rover's train and Tom Nook's welcome, so the town shows up on the train and on the town cards */
    if (s_frame % 600 == 30 && nook_town_need_save()) {
        char t[128];
        snprintf(t, sizeof(t), "town: first save waiting (mode %d intro %d field %d talk %d pose %d)", s_mode,
                 mEv_CheckFirstIntro(), mFI_GET_TYPE(mFI_GetFieldId()) == mFI_FIELD_FG, mDemo_Get_talk_actor() != NULL,
                 pl != NULL ? mPlib_get_player_actor_main_index((GAME*)play) : -1);
        web_status(t);
    }
    if (s_frame % 60 == 30 && s_mode == 1 && pl != NULL && nook_town_need_save() && !mEv_CheckFirstIntro() &&
        mFI_GET_TYPE(mFI_GetFieldId()) == mFI_FIELD_FG && mDemo_Get_talk_actor() == NULL &&
        (mPlib_get_player_actor_main_index((GAME*)play) == mPlayer_INDEX_WAIT ||
         mPlib_get_player_actor_main_index((GAME*)play) == mPlayer_INDEX_WALK)) {
        extern int web_debug_save(void);
        char json[48];
        int r;
        fg_overlay();   /* (the buildings' real names in the save, as the game's own save does) */
        r = web_debug_save();
        fg_overlay_end();
        snprintf(json, sizeof(json), "{\"t\":\"autosave\",\"r\":%d}", r);
        nook_town_event(json);
    }

    for (i = 0; i < SEATS; i++) {
        Puppet* p = &s_pup[i];
        if (!p->used) continue;
        if (s_frame - p->last_seen > 150) { p->used = FALSE; continue; }   /* five seconds without word */
        p->visible = p->visible && p->scene == play->scene_id && p->field == (u16)mFI_GetFieldId();
        if (!p->visible) continue;
        pup_move(p);
        pup_textures(p);
        pup_animate(p);
        {
            xyz_t head = p->pos, scr;
            head.y += 58.0f;
            Game_play_Projection_Trans(play, &head, &scr);
            labels[nl * 4 + 0] = (f32)i;
            labels[nl * 4 + 1] = scr.x / (SCREEN_WIDTH_F / 2.0f) - 1.0f;
            labels[nl * 4 + 2] = 1.0f - scr.y / (SCREEN_HEIGHT_F / 2.0f);
            labels[nl * 4 + 3] = scr.z;   /* behind the camera when < 0 */
            nl++;
        }
    }
    nook_town_labels(labels, nl * 4);
}

/* Called after the player is drawn (m_player_call.c): the others, with the same model */
void web_town_draw(GAME* game) {
    GAME_PLAY* play = (GAME_PLAY*)game;
    GRAPH* graph = game->graph;
    int i;
    if (!s_active) return;
    for (i = 0; i < SEATS; i++) {
        Puppet* p = &s_pup[i];
        cKF_SkeletonInfo_R_c* kf = &p->kf0;
        N64Mtx* mtx;
        LightsN* lights;
        s_xyz rot = { 0, 0, 0 };
        if (!p->used || !p->visible || p->cur_gender < 0 || p->cur_cloth == -1) continue;
        mtx = (N64Mtx*)GRAPH_ALLOC_TYPE(graph, N64Mtx, kf->skeleton->num_shown_joints);
        if (mtx == NULL) continue;

        lights = Global_light_read(&play->global_light, graph);
        LightsN_list_check(lights, play->global_light.list, &p->pos);
        LightsN_disp(lights, graph);

        rot.y = p->rot;
        Matrix_softcv3_load(&rot, p->pos.x, p->pos.y, p->pos.z);
        Matrix_scale(0.01f, 0.01f, 0.01f, MTX_MULT);

        _texture_z_light_fog_prim(graph);
        OPEN_POLY_OPA_DISP(graph);
        gSPSegment(POLY_OPA_DISP++, ANIME_1_TXT_SEG, p->face_tex + (p->eye < mPlayer_EYE_TEX_NUM ? p->eye : 0) * 0x100);
        gSPSegment(POLY_OPA_DISP++, ANIME_2_TXT_SEG, p->face_tex + (mPlayer_EYE_TEX_NUM + (p->mouth < mPlayer_MOUTH_TEX_NUM ? p->mouth : 0)) * 0x100);
        gSPSegment(POLY_OPA_DISP++, ANIME_3_TXT_SEG, p->cloth_tex);
        gSPSegment(POLY_OPA_DISP++, ANIME_4_TXT_SEG, p->cloth_pal);
        gSPSegment(POLY_OPA_DISP++, ANIME_5_TXT_SEG, p->face_pal);
        CLOSE_POLY_OPA_DISP(graph);

        cKF_Si3_draw_R_SV(game, kf, mtx, NULL, NULL, NULL);

        if (p->shadow.shape_info.shadow_proc == NULL) {
            Shape_Info_init(&p->shadow, 0.0f, &mAc_ActorShadowCircle, 18.0f, 18.0f);
            p->shadow.scale.x = p->shadow.scale.y = p->shadow.scale.z = 0.01f;
        }
        p->shadow.world.position = p->pos;
        p->shadow.shape_info.shadow_position = &p->shadow.world.position;
        mAc_ActorShadowCircle(&p->shadow, lights, play);
    }
}

/* The play scene ends (a new scene loads, or back to the title): the puppets' looks are kept, their models set again */
void web_town_scene_end(void) {
    int i;
    spawn_reset();
    npc_reset();
    for (i = 0; i < SEATS; i++) s_pup[i].cur_gender = -1, s_pup[i].cur_anim0 = s_pup[i].cur_anim1 = -1;
}

/* ---- saves ---- */
static void merge_museum(mMmd_info_c* dst, const mMmd_info_c* src) {
    u8* d = (u8*)dst;
    const u8* s = (const u8*)src;
    size_t i;
    for (i = 0; i < sizeof(*dst); i++) {
        u8 lo = d[i] & 0x0F, hi = d[i] & 0xF0;
        if (!lo) lo = s[i] & 0x0F;
        if (!hi) hi = s[i] & 0xF0;
        d[i] = lo | hi;
    }
}

/* The other residents' data from the bot's town into `dst` (this resident's own save). Returns FALSE when the bot's
 * town has someone else in this resident's place (two friends made a resident in the same place at once). */
static int merge_into(Save_t* dst, mCD_keep_diary_c* dst_diary, const Save_t* src, const mCD_keep_diary_c* src_diary, int me) {
    int p;
    if (src->land_info.id != dst->land_info.id) return TRUE;   /* another town: nothing to take */
    if (me >= 0 && me < PLAYER_NUM && src->private_data[me].exists && dst->private_data[me].exists &&
        src->private_data[me].player_ID.player_id != dst->private_data[me].player_ID.player_id) {
        return FALSE;
    }
    for (p = 0; p < PLAYER_NUM; p++) {
        if (p == me) continue;
        /* (the houses, and everything else of the town, are already the same in every game: see send_town_changes) */
        dst->private_data[p] = src->private_data[p];
        dst->mother_mail[p] = src->mother_mail[p];
        if (dst_diary && src_diary) memcpy(dst_diary->entries[p], src_diary->entries[p], sizeof(dst_diary->entries[p]));
    }
    merge_museum(&dst->museum_display, &src->museum_display);
    return TRUE;
}

static int s_town_conflict;

/* pc_m_card.c, just before a save is written: the other residents' newest data into the game (and so the save).
 * The game's own copy changes too, so later saves keep it. */
void web_town_before_write(void* diary) {
    pc_gci_image img;
    int me = Common_Get(player_no);
    FILE* f;
    if (!nook_town_on()) return;
    f = fopen(LATEST_PATH, "rb");
    if (f == NULL) return;
    fclose(f);
    if (pc_gci_read(LATEST_PATH, &img) != PC_SAVE_LOADED) { web_status("town: the bot's copy of the town did not read"); return; }
    if (!merge_into(&common_data.save.save, (mCD_keep_diary_c*)diary, img.save, img.diary, me)) {
        s_town_conflict = TRUE;
        nook_town_event("{\"t\":\"conflict\"}");
    } else {
        s_town_conflict = FALSE;
    }
    pc_gci_free(&img);
}

int web_town_conflict(void) { return s_town_conflict; }

/* The page: the bot took a newer town in the meantime (409). The save file this game wrote gets the others' newest
 * data from LATEST_PATH, and the game's copy too. */
EMSCRIPTEN_KEEPALIVE int web_town_remerge(const char* save_path) {
    pc_gci_image mine, latest;
    int me = Common_Get(player_no), ok;
    if (pc_gci_read(save_path, &mine) != PC_SAVE_LOADED) return -1;
    if (pc_gci_read(LATEST_PATH, &latest) != PC_SAVE_LOADED) { pc_gci_free(&mine); return -2; }
    ok = merge_into(mine.save, mine.diary, latest.save, latest.diary, me);
    if (ok) {
        merge_into(&common_data.save.save, NULL, latest.save, latest.diary, me);
        ok = pc_gci_write(save_path, mine.save, mine.mail, mine.original, mine.diary) ? 1 : -3;
    } else {
        ok = 0;
    }
    pc_gci_free(&latest);
    pc_gci_free(&mine);
    return ok;
}
#endif
