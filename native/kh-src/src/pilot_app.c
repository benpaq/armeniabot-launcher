/* armeniabot Activities (the PC app): the pilot of the web page's rooms (port/web/pilot_web.c), the same file but for
 * what only a browser has: what it says goes to the app's log too, the room's next mission comes from the app, and
 * its state and each mission's end go to the app as events (the page's room hears them as it hears the browser
 * game's). The pictures over the players' heads are the web page's own drawing, so they are not here. */
/* The browser's rooms: the menus between the title and the mission, gone through for the players. The room (the bot's
 * lobby) has already chosen who plays, which mission and which characters, and every page starts its game together;
 * the title's steps are a script (KHDAYS_INPUT, the same for everyone: Mission Mode, Multiplayer, Guest Play), then
 * this takes each copy through the group (runtime/net/roomlist.c's KHDAYS_AUTO_ROOM creates or joins it), the
 * character select and the camp, pressing what a player would press, and leaves the field to the players.
 *
 *   KHDAYS_AUTO_ROOM=host|join   this copy hosts the group (the room's first player) or joins it
 *   KHDAYS_AUTO_PLAYERS=<n>      the group's players: the host goes on once all of them are in
 *   KHDAYS_AUTO_MISSION=<n>      the mission (the list's number, Mission Mode's 7-94) the host starts
 *   KHDAYS_AUTO_CHARACTER=<c>    this copy's character (the game's 0-18), -1 or unset: the game's
 *   KHDAYS_ALL_MISSIONS=1        every mission, world and character open (runtime/missions/missions.c lists the
 *                                rows; here the game state's progress and the characters bought)
 *
 * The page asks khdays_web_pilot_state() (it keeps the player's buttons from the game while the pilot presses) and
 * khdays_web_pilot_mission(n) has the host start another mission from the camp. */
#include "../runtime/core/window.h"
#include "../runtime/menus/camp.h"
#include "../runtime/menus/charselect.h"
#include "../runtime/net/roomlist.h"
#include "../runtime/input/controls_hooks.h"

#include "khdays_ds_symbols.h"

#include "app_line.h"

#define EMSCRIPTEN_KEEPALIVE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

extern int GameState_GetField(int field, int bits);
extern void GameState_SetField(unsigned int field, unsigned int bits, unsigned int value);
extern int GameState_SetFlag(int flag);
extern int GameState_IsFlagSet(unsigned int flag);
extern uint32_t Ov008_GetNextMissionEntry_5(int mission); /* the camp's list's row of a mission, 0 none */
extern int Ov008_GetCurrentListId(void);                     /* its rows */

int khdays_charselect_running(void);
void khdays_charselect_want(int c);

#define KEY_A 0x0001u
#define KEY_B 0x0002u
#define KEY_START 0x0008u
#define KEY_LEFT 0x0020u
#define KEY_UP 0x0040u

#define SCENE_CURRENT 0x8u
#define SCENE_FIELD 2u
#define SCENE_SELECT 7u /* the group and the character select (ov006) */
#define SCENE_CAMP 19u  /* Mission Mode's camp (ov008) */

#define GAME_STATE 0x0204be18u       /* gGameState */
#define STATE_BOUGHT_A 0x9d8u        /* the king's and Sora's (Ov006_MissionBuildOptionRows) */
#define FIELD_PROGRESS 0x44e         /* 3 bits: 2-5 the other bought characters; 6 every day's missions */
#define FLAG_WORLD 0x3bc9            /* + a world: open on the camp's map */
#define WORLDS 10
#define CAMP_CONTEXT 0x02090f08u     /* data_ov008_02090f04[1] */
#define CAMP_MISSION 0x967cu         /* its mission chosen (Ov008_GetCtxField967c) */
#define CAMP_CLEARED 0x9758u         /* a word a player: they cleared the tutorial (Ov008_AnyEntryFlagged: every
                                      * mission listed, else the tutorial alone) */

/* the line over Mission Mode's camp menu (camp.h `notice`: root_&.s records) */
#define NOTICE_JOIN 0x16    /* a guest: "Press START to join." */
#define NOTICE_JOINED 0x18  /* "Press B to withdraw." */
#define NOTICE_WAITING 0x19 /* the host: "Waiting for other players..." */
#define NOTICE_BEGIN 0x1a   /* "Press START to begin." */

#define TAP 3       /* game frames a press is held */
#define SETTLE 45   /* game frames a page is given after a press */
#define AGAIN 120   /* game frames before a press not answered is made again */
#define WAIT_ALL 2400 /* game frames the host waits for every player before it goes on with those there */

enum { P_OFF, P_TITLE, P_GROUP, P_SELECT, P_CAMP, P_FIELD };
enum { C_IDLE, C_TOP, C_LIST, C_DETAILS, C_ASK, C_YES, C_ACCEPTED, C_BEGIN, C_LEAVING };

static struct {
    int role;        /* 1 host, 2 guest, 0 off */
    int players, mission, character;
    int all;
    int phase;
    unsigned clock;  /* game frames */
    unsigned at;     /* no press before */
    unsigned since;  /* the step began */
    uint16_t tap;
    int hold;
    int camp;        /* the host's camp steps */
    int wanted;      /* the mission the host's camp steps start (0 none) */
    int picked;      /* the character asked of the select (it is there, or given up) */
    int joined;      /* a guest's START for the mission confirmed now */
    int fielded;     /* a mission was reached (before it, a guest's camp is the pilot's too) */
    int briefing;    /* in the field, the mission's opening talk not over yet (the pilot skips it) */
    unsigned live;   /* game frames in a row the player has had field control */
    unsigned field_at; /* the field was reached */
    unsigned select_at;
} p;

static int tracing = -1;

static void say(const char *what)
{
    if (tracing < 0) {
        tracing = getenv("KHDAYS_TRACE_PILOT") != NULL;
    }
    if (tracing) {
        khapp_log("pilot: frame %u: %s", p.clock, what);
    }
}

static uint32_t rd32(uint32_t ds)
{
    return *(const volatile uint32_t *)KHDAYS_W(ds);
}

static int in_ram(uint32_t ds)
{
    return khdays_game_ram(ds); /* main RAM or the game's heaps */
}

static unsigned scene(void)
{
    return rd32(KHDAYS_DS_gSceneCtl + SCENE_CURRENT);
}

static int env_int(const char *name, int otherwise)
{
    const char *v = getenv(name);
    return v != NULL && v[0] != '\0' ? atoi(v) : otherwise;
}

static void start(void)
{
    static int read;
    const char *role;
    if (read) {
        return;
    }
    read = 1;
    role = getenv("KHDAYS_AUTO_ROOM");
    p.role = role == NULL ? 0 : strcmp(role, "host") == 0 ? 1 : strcmp(role, "join") == 0 ? 2 : 0;
    p.players = env_int("KHDAYS_AUTO_PLAYERS", 2);
    p.mission = env_int("KHDAYS_AUTO_MISSION", 0);
    p.character = env_int("KHDAYS_AUTO_CHARACTER", -1);
    p.all = env_int("KHDAYS_ALL_MISSIONS", 0) == 1;
    p.phase = p.role ? P_TITLE : P_OFF;
    p.wanted = p.role == 1 ? p.mission : 0;
    p.picked = p.character < 0;
}

static void press(uint16_t key, unsigned settle)
{
    p.tap = key;
    p.hold = TAP;
    p.at = p.clock + TAP + settle;
}

static void step_to(int step)
{
    p.camp = step;
    p.since = p.clock;
}

/* Everything open: the game state's progress past the story (every day's missions, the characters bought with it),
 * the king and Sora, every world of the camp's map. The list's rows themselves: KHDAYS_ALL_MISSIONS in
 * missions.c. */
static void open_all(void)
{
    const uint32_t state = rd32(GAME_STATE);
    if (!p.all || !in_ram(state)) {
        return;
    }
    if (GameState_GetField(FIELD_PROGRESS, 3) < 6) {
        GameState_SetField(FIELD_PROGRESS, 3, 6);
    }
    *(volatile uint8_t *)KHDAYS_W(state + STATE_BOUGHT_A) = 1;
    *(volatile uint8_t *)KHDAYS_W(state + STATE_BOUGHT_A + 1u) = 1;
    for (int w = 0; w < WORLDS; ++w) {
        if (!GameState_IsFlagSet((unsigned)(FLAG_WORLD + w))) {
            GameState_SetFlag(FLAG_WORLD + w);
        }
    }
}

/* --- the deck each player picked in the room (KHDAYS_DECK=<open cells>:<panel>[*<copies>],...; unset: the game's) --- */

extern int khdays_link_player_hp(int *hp, int *max);
extern void khdays_link_entity_hp(const void *entity, int *hp, int *max);
extern int khdays_deck_fill(const unsigned short *ids, int n, int open, int *skipped);
extern int khdays_deck_panel_info(int id);

static struct {
    int read, n, open, placed, skipped, said;
    unsigned short ids[400];
} deck;

static void deck_read(void)
{
    const char *v = getenv("KHDAYS_DECK");
    deck.read = 1;
    if (v == NULL || *v == '\0') {
        return;
    }
    deck.open = (int)strtol(v, (char **)&v, 10);
    if (*v == ':') {
        ++v;
    }
    while (*v != '\0' && deck.n < (int)(sizeof(deck.ids) / sizeof(deck.ids[0]))) {
        char *end;
        const long id = strtol(v, &end, 10);
        long copies = 1;
        if (end == v) {
            break;
        }
        v = end;
        if (*v == '*') {
            copies = strtol(v + 1, &end, 10);
            v = end;
        }
        for (long k = 0; k < copies && deck.n < (int)(sizeof(deck.ids) / sizeof(deck.ids[0])); ++k) {
            deck.ids[deck.n++] = (unsigned short)id;
        }
        if (*v == ',') {
            ++v;
        }
    }
}

/* the picked deck laid in (each time the camp or the select is up: it writes only what changed) */
static void deck_fill(void)
{
    int skipped = 0, placed;
    if (!deck.read) {
        deck_read();
    }
    if (deck.n == 0) {
        return;
    }
    placed = khdays_deck_fill(deck.ids, deck.n, deck.open, &skipped);
    {
        const int on_others = skipped >> 16;
        skipped &= 0xffff;
        if (placed >= 0 && !deck.said) {
            fprintf(stderr, "pilot: the deck: %d of its panels on other panels' cells\n", on_others);
        }
    }
    if (placed >= 0 && (!deck.said || placed != deck.placed || skipped != deck.skipped)) {
        fprintf(stderr, "pilot: the deck picked in the room: %d panels set, %d without a place\n", placed, skipped);
        deck.said = 1;
        deck.placed = placed;
        deck.skipped = skipped;
    }
}

/* the room's deck: how it went (panels set | without a place << 16; -1 not yet) */
EMSCRIPTEN_KEEPALIVE int khdays_web_deck_result(void)
{
    return deck.said ? deck.placed | deck.skipped << 16 : -1;
}

EMSCRIPTEN_KEEPALIVE int khdays_web_deck_info(int id)
{
    return khdays_deck_panel_info(id);
}

/* The group's members' screen: the players in it, whether this copy hosts it; 0 when it is not shown. */
static int members(int *count)
{
    const KhdaysRoomView *v = khdays_roomlist_hold();
    int shown = 0, host = 0;
    *count = 0;
    if (v != NULL && v->screen == KHDAYS_ROOMS_MEMBERS) {
        shown = 1;
        host = v->host;
        for (int i = 0; i < v->row_count; ++i) {
            if (v->rows[i].kind == KHDAYS_ROOMROW_MEMBER && v->rows[i].room.players) {
                ++*count;
            }
        }
    }
    khdays_roomlist_release();
    return shown ? 1 + host : 0;
}

static void group(void)
{
    int count = 0;
    const int on = members(&count);
    if (on == 2 && p.clock >= p.at) {
        /* the host: on once everyone is in (or, after a long wait, with whoever is) */
        if (p.since == 0) {
            p.since = p.clock;
        }
        if (count >= p.players || (count >= 2 && p.clock - p.since > WAIT_ALL)) {
            say(count >= p.players ? "everyone is in: proceed" : "not everyone came: proceed with those here");
            press(KEY_A, AGAIN);
        }
    }
    if (khdays_charselect_running()) {
        say("the character select");
        p.phase = P_SELECT;
        p.since = p.clock;
        p.select_at = p.clock;
        p.at = p.clock + SETTLE;
    }
}

static void select_character(void)
{
    KhdaysSelectView v;
    int all_ready = 1, present = 0;
    khdays_charselect_view(&v);
    if (!khdays_charselect_running()) {
        if (scene() == SCENE_CAMP) {
            say("the camp");
            p.phase = P_CAMP;
            p.camp = C_IDLE;
            p.at = p.clock + 90;
        }
        return;
    }
    if (p.clock < p.at) {
        return;
    }
    if (!p.picked) {
        if (v.places[v.self].character == p.character || p.clock - p.select_at > 300) {
            p.picked = 1;
        } else {
            khdays_charselect_want(p.character);
            p.at = p.clock + 10;
            return;
        }
    }
    if (!v.places[v.self].ready) {
        say("chosen: A");
        press(KEY_A, AGAIN);
        return;
    }
    for (int i = 0; i < KHDAYS_SELECT_PLACES; ++i) {
        if (v.places[i].present) {
            ++present;
            all_ready &= v.places[i].ready;
        }
    }
    if (p.role == 1 && all_ready && present >= 2) {
        say("everyone chose: START");
        press(KEY_START, AGAIN);
    }
}

static int guests_ready(const KhdaysCampView *v)
{
    for (int i = 0; i < KHDAYS_CAMP_PLACES; ++i) {
        if (i != v->self && v->member[i].present && v->member[i].page != KHDAYS_CAMP_READY) {
            return 0;
        }
    }
    return 1;
}

static void camp_host(const KhdaysCampView *v, int screen)
{
    switch (p.camp) {
    case C_IDLE:
        if (p.wanted > 0) {
            step_to(C_TOP);
        }
        break;
    case C_TOP:
        if (screen >= 2 && screen <= 6) {
            /* a player's page (panels, shop, ...) is open over the menu: back out of it */
            say("a page is open: B");
            press(KEY_B, 30);
            break;
        }
        if (screen != 0 || !v->shown) {
            break;
        }
        if (v->notice == NOTICE_WAITING || v->notice == NOTICE_BEGIN) {
            say("a mission confirmed already: waiting for everyone");
            step_to(C_BEGIN);
        } else if (v->selected > 0) {
            press(KEY_UP, 8);
        } else if (v->selected == 0) {
            say("Holo-Missions");
            press(KEY_A, SETTLE);
            step_to(C_LIST);
        }
        break;
    case C_LIST: {
        /* the map is being made: it opens on the world of the context's mission, with it chosen
         * (Ov008_WorldMap_StateTick, Ov008_MissionListSelectCurrent) -- the room's, as the menu's A cleared it -- and
         * lists every mission since a player cleared the tutorial */
        if (screen == 1) {
            say("the list: the mission's details");
            press(KEY_A, SETTLE);
            step_to(C_DETAILS);
        } else if (screen == 0 && p.clock - p.since > AGAIN) {
            step_to(C_TOP);
        }
        break;
    }
    case C_DETAILS: {
        /* the details of the list's mission: the room's in the context's place, which Embark starts (the confirmation
         * and the field take it: Ov008_StartSelectedMission), when the list has it */
        const uint32_t context = rd32(CAMP_CONTEXT);
        char line[96];
        if (in_ram(context) && Ov008_GetNextMissionEntry_5(p.wanted) != 0) {
            *(volatile uint32_t *)KHDAYS_W(context + CAMP_MISSION) = (uint32_t)p.wanted;
            snprintf(line, sizeof(line), "mission %d (of %d rows): Embark", p.wanted, Ov008_GetCurrentListId());
        } else {
            snprintf(line, sizeof(line), "mission %d is not in the list (%d rows): the list's own", p.wanted,
                     in_ram(context) ? Ov008_GetCurrentListId() : -1);
        }
        say(line);
        press(KEY_A, SETTLE);
        step_to(C_ASK);
        break;
    }
    case C_ASK:
        /* "Embark on this mission?", on No */
        press(KEY_LEFT, 12);
        step_to(C_YES);
        break;
    case C_YES:
        say("yes");
        press(KEY_A, SETTLE);
        step_to(C_ACCEPTED);
        break;
    case C_ACCEPTED:
        if (screen == 0 && (v->notice == NOTICE_WAITING || v->notice == NOTICE_BEGIN)) {
            say("confirmed: waiting for everyone");
            step_to(C_BEGIN);
        } else if (p.clock - p.since > AGAIN * 2) {
            say("not confirmed: from the top");
            step_to(C_TOP);
        }
        break;
    case C_BEGIN:
        if (screen == 0 && v->notice == NOTICE_BEGIN) {
            say("everyone is in: START");
            press(KEY_START, SETTLE);
            step_to(C_LEAVING);
        }
        break;
    case C_LEAVING:
        if (p.clock - p.since > AGAIN * 2) {
            step_to(C_BEGIN);
        }
        break;
    default: break;
    }
}

static void camp(void)
{
    KhdaysCampView v;
    int story = 0, screen;
    if (scene() == SCENE_FIELD) {
        say("the field: the opening talk");
        p.phase = P_FIELD;
        p.fielded = 1;
        p.briefing = 1;
        p.live = 0;
        p.field_at = p.clock;
        p.at = p.clock + 30;
        p.wanted = 0;
        p.camp = C_IDLE;
        return;
    }
    if (scene() != SCENE_CAMP || p.clock < p.at) {
        return;
    }
    screen = khdays_camp_screen(&story);
    if (screen == KHDAYS_CAMP_NONE || story) {
        return;
    }
    khdays_camp_view(&v);
    if (p.role == 1) {
        camp_host(&v, screen);
        return;
    }
    /* a guest: START to join each mission the host confirms (once: a B that withdraws stays, until the host picks
     * again) */
    if (v.notice != NOTICE_JOIN && v.notice != NOTICE_JOINED) {
        p.joined = 0;
    } else if (!p.joined && screen == 0 && v.notice == NOTICE_JOIN) {
        say("the host confirmed a mission: START");
        press(KEY_START, AGAIN);
        p.joined = 1;
    }
}

static uint16_t pilot_buttons(uint16_t buttons)
{
    start();
    if (p.phase == P_OFF) {
        return buttons;
    }
    ++p.clock;
    if ((p.clock & 31u) == 0 && (scene() == SCENE_SELECT || scene() == SCENE_CAMP)) {
        open_all();
        deck_fill();
    }
    if (p.phase == P_CAMP && scene() == SCENE_CAMP) {
        /* every frame, the press's too: the map is made right after the menu's A (see C_LIST) */
        int story = 0;
        const uint32_t context = rd32(CAMP_CONTEXT);
        const int screen = khdays_camp_screen(&story);
        if (screen != KHDAYS_CAMP_NONE && !story && in_ram(context)) {
            for (uint32_t i = 0; p.all && i < 4u; ++i) {
                *(volatile uint32_t *)KHDAYS_W(context + CAMP_CLEARED + 4u * i) = 1;
            }
            if (p.role == 1 && p.camp == C_LIST && screen != 1) {
                *(volatile uint32_t *)KHDAYS_W(context + CAMP_MISSION) = (uint32_t)p.wanted;
            }
        }
    }
    if (p.hold > 0) {
        --p.hold;
        return p.tap;
    }
    switch (p.phase) {
    case P_TITLE:
        if (scene() == SCENE_SELECT) {
            say("the group");
            p.phase = P_GROUP;
            p.since = 0;
            p.at = p.clock + 60;
        }
        return buttons; /* the title's script */
    case P_GROUP: group(); break;
    case P_SELECT: select_character(); break;
    case P_CAMP: camp(); break;
    case P_FIELD:
        if (scene() == SCENE_CAMP) {
            say("back in the camp");
            p.phase = P_CAMP;
            p.briefing = 0;
            p.at = p.clock + 90;
        }
        if (p.phase == P_FIELD && p.briefing) {
            /* the mission's opening talk: START skips it, until the player has field control (the command menu
             * takes input) for a third of a second; never a START then, which would open the pause menu */
            extern u32 khdays_input_game_frames(void);
            const int control = khdays_input_game_frames() - khdays_controls_state()->command_input_frame <= 2u;
            if (control) {
                if (++p.live >= 20) {
                    say("the field: the players'");
                    p.briefing = 0;
                }
            } else {
                p.live = 0;
                if (p.clock >= p.at) {
                    say("the opening talk: START");
                    press(KEY_START, 40);
                }
            }
            if (p.clock - p.field_at > 3600) {
                say("the field: the players' (the talk did not end)");
                p.briefing = 0;
            }
            return p.hold > 0 ? p.tap : 0;
        }
        if (p.phase == P_CAMP && p.role == 2) {
            camp();
        }
        return buttons;
    default: break;
    }
    if (p.phase == P_CAMP && p.camp == C_IDLE && p.role == 1 && p.fielded) {
        return buttons; /* the host's own camp, between the missions it is asked to start */
    }
    if (p.phase == P_CAMP && p.role == 2 && p.fielded) {
        /* a guest's camp is the player's after the first mission, but for the START that joins (before it the
         * pilot keeps the buttons, so a press can't take the guest off the menu the join is pressed on) */
        return p.hold > 0 ? p.tap : buttons;
    }
    return p.hold > 0 ? p.tap : 0;
}

/* 0 off, 1 the pilot has the game's buttons (the page keeps the player's), 2 the players' (in a mission), 3 the
 * players' in the camp, between missions (the host's page can start the room's next one: khdays_web_pilot_mission). */
EMSCRIPTEN_KEEPALIVE int khdays_web_pilot_state(void)
{
    start();
    if (p.phase == P_OFF || (p.phase == P_FIELD && !p.briefing)) {
        return p.phase == P_OFF ? 0 : 2;
    }
    if (p.phase == P_CAMP && ((p.role == 2 && p.fielded) || (p.role == 1 && p.camp == C_IDLE && p.fielded))) {
        return 3; /* the players', in the camp between missions */
    }
    return 1;
}

/* The host starts mission `n` from the camp (the room's next pick). */
EMSCRIPTEN_KEEPALIVE void khdays_web_pilot_mission(int n)
{
    start();
    if (p.role == 1 && n > 0) {
        p.wanted = n;
        if (p.phase == P_CAMP && p.camp == C_IDLE) {
            step_to(C_TOP);
        }
    }
}

extern int khdays_overlay_loaded(int id);
extern int func_ov022_020882f8(void);          /* the players in the mission */
extern int GetEntryField20ByIndex(int player); /* a player's actor */

/* ---- the achievements (the page asks khdays_web_mission_result after each mission's results) ---- */
static int mission_ko;             /* a player knocked out in this run */
static unsigned mission_from;      /* the VBlank the run began */
static int mission_out[6], mission_said;
extern unsigned khdays_events_vblank_count(void);

/* scripts.c: a run of a mission began (again after Retry) */
void khdays_web_mission_start(void)
{
    mission_ko = 0;
    mission_from = khdays_events_vblank_count();
}

/* scripts.c: its results were recorded. ending: 1 cleared, 2 lost, 3 abandoned */
void khdays_web_mission_end(int mission, int rank, const char *ending)
{
    mission_out[0] = mission;
    mission_out[1] = rank;
    mission_out[2] = ending[0] == 'c' ? 1 : ending[0] == 'a' ? 3 : 2;
    mission_out[3] = (int)((double)(khdays_events_vblank_count() - mission_from) * 1000.0 / 59.8261); /* ms, the pause too */
    mission_out[4] = mission_ko;
    mission_out[5] = func_ov022_020882f8();
    ++mission_said;
    khapp_log("pilot: mission %d ended: %s, rank %d, %d ms, %s knocked out", mission, ending, rank, mission_out[3],
              mission_ko ? "someone" : "nobody");
    {
        char json[200];
        snprintf(json, sizeof(json), "{\"t\":\"mend\",\"r\":[%d,%d,%d,%d,%d,%d],\"n\":%d}", mission_out[0],
                 mission_out[1], mission_out[2], mission_out[3], mission_out[4], mission_out[5], mission_said);
        khapp_event(json);
    }
}

/* Fills out[6] (mission, the results' rank (0 first in Mission Mode, -1 none), 1 cleared / 2 lost / 3 abandoned,
 * the run's ms, someone knocked out, players) and gives how many missions have ended: the page compares. */
EMSCRIPTEN_KEEPALIVE int khdays_web_mission_result(int *out)
{
    memcpy(out, mission_out, sizeof(mission_out));
    return mission_said;
}


/* (each game frame in the field) a player of the mission knocked out: HP 0 of a known most, for the achievements */
static void ko_check(void)
{
    int count;
    if (p.phase != P_FIELD || scene() != SCENE_FIELD || !khdays_overlay_loaded(22) || !khdays_overlay_loaded(2) ||
        p.clock - p.field_at <= 240) {
        return;
    }
    count = func_ov022_020882f8();
    if (count < 1 || count > 4) {
        return;
    }
    for (int i = 0; i < count; ++i) {
        const uint32_t actor = (uint32_t)GetEntryField20ByIndex(i);
        int h = 0, m = 0;
        if (in_ram(actor)) {
            khdays_link_entity_hp(KHDAYS_W(actor), &h, &m);
        }
        if (m > 0 && h <= 0) {
            mission_ko = 1;
        }
    }
}

/* input.c: the buttons of each game frame, the pilot's while it takes the game through the room's menus */
uint16_t khdays_web_pilot_buttons(uint16_t buttons)
{
    static int last_state = -1;
    uint16_t out;
    int state;
    {
        const int asked = khapp_take_mission();
        if (asked > 0) {
            khapp_log("pilot: the room asks for mission %d", asked);
            khdays_web_pilot_mission(asked);
        }
    }
    out = pilot_buttons(buttons);
    if ((p.clock & 7u) == 0) {
        ko_check();
    }
    state = khdays_web_pilot_state();
    if (state != last_state) {
        char json[64];
        last_state = state;
        snprintf(json, sizeof(json), "{\"t\":\"pilot\",\"state\":%d}", state);
        khapp_event(json);
    }
    return out;
}
