/* armeniabot Activities (the PC app): the game's line to the app that started it.
 *
 * The app starts khdays-native.exe with KHDAYS_APP_LINE=<port> and connects nothing itself: the game connects to
 * 127.0.0.1:<port> once, on its first use. Each message both ways is [u32 little-endian: 1 + its size][type][bytes]:
 *   game -> app  'D' a datagram for the room: [to ip 4][to port 2][from port 2][bytes] (big-endian, as the web page's)
 *                'L' a line for the app's log
 *                'E' an event, a JSON object ({"t":"pilot",...}, {"t":"mend",...})
 *   app -> game  'D' a datagram from the room: [from ip 4][from port 2][to port 2][bytes]
 *                'M' the room's next mission (decimal text): the host starts it from the camp
 * Without KHDAYS_APP_LINE (the program run by itself) nothing is sent and nothing comes. */
#ifndef KHDAYS_APP_LINE_H
#define KHDAYS_APP_LINE_H

#include <stddef.h>

int khapp_line_up(void);
void khapp_send(char type, const void *data, size_t size);
void khapp_log(const char *fmt, ...);
void khapp_event(const char *json);
/* the room's virtual address for this player (KHDAYS_APP_IP), 0 none */
unsigned khapp_ip(void);
/* the next mission the room asked for (0 none): taken once */
int khapp_take_mission(void);

/* net_app.c: a datagram from the room */
void khapp_net_inbound(const unsigned char *data, size_t size);

#endif
