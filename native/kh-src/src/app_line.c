/* armeniabot Activities: the game's line to the app (app_line.h). Winsock, a thread that reads what comes. */
#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include "app_line.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static SOCKET line = INVALID_SOCKET;
static SRWLOCK send_lock = SRWLOCK_INIT;
static INIT_ONCE once = INIT_ONCE_STATIC_INIT;
static volatile LONG mission_asked;
static unsigned own_ip;

static int read_all(unsigned char *to, int size)
{
    while (size > 0) {
        const int got = recv(line, (char *)to, size, 0);
        if (got <= 0) {
            return 0;
        }
        to += got;
        size -= got;
    }
    return 1;
}

static DWORD WINAPI reader(LPVOID unused)
{
    static unsigned char buffer[1 << 17];
    (void)unused;
    for (;;) {
        unsigned char head[4];
        unsigned size;
        if (!read_all(head, 4)) {
            break;
        }
        size = (unsigned)head[0] | (unsigned)head[1] << 8 | (unsigned)head[2] << 16 | (unsigned)head[3] << 24;
        if (size == 0 || size > sizeof(buffer)) {
            break;
        }
        if (!read_all(buffer, (int)size)) {
            break;
        }
        if (buffer[0] == 'D') {
            khapp_net_inbound(buffer + 1, size - 1);
        } else if (buffer[0] == 'M') {
            char text[16];
            const unsigned n = size - 1 < sizeof(text) - 1 ? size - 1 : (unsigned)sizeof(text) - 1;
            memcpy(text, buffer + 1, n);
            text[n] = '\0';
            InterlockedExchange(&mission_asked, atoi(text));
        }
    }
    fprintf(stderr, "app: the line to the app closed\n");
    return 0;
}

static BOOL CALLBACK connect_once(PINIT_ONCE o, PVOID p, PVOID *c)
{
    const char *port = getenv("KHDAYS_APP_LINE");
    const char *ip = getenv("KHDAYS_APP_IP");
    WSADATA wsa;
    struct sockaddr_in to;
    (void)o;
    (void)p;
    (void)c;
    if (ip != NULL) {
        own_ip = (unsigned)strtoul(ip, NULL, 10);
    }
    if (port == NULL || atoi(port) <= 0) {
        return TRUE;
    }
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
        fprintf(stderr, "app: no Winsock\n");
        return TRUE;
    }
    line = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (line == INVALID_SOCKET) {
        return TRUE;
    }
    memset(&to, 0, sizeof(to));
    to.sin_family = AF_INET;
    to.sin_port = htons((unsigned short)atoi(port));
    to.sin_addr.s_addr = htonl(0x7f000001u);
    if (connect(line, (struct sockaddr *)&to, sizeof(to)) != 0) {
        fprintf(stderr, "app: cannot reach the app on port %s\n", port);
        closesocket(line);
        line = INVALID_SOCKET;
        return TRUE;
    }
    {
        const BOOL on = TRUE;
        setsockopt(line, IPPROTO_TCP, TCP_NODELAY, (const char *)&on, sizeof(on));
    }
    CloseHandle(CreateThread(NULL, 0, reader, NULL, 0, NULL));
    fprintf(stderr, "app: connected to the app (port %s), room address %u\n", port, own_ip);
    return TRUE;
}

int khapp_line_up(void)
{
    InitOnceExecuteOnce(&once, connect_once, NULL, NULL);
    return line != INVALID_SOCKET;
}

unsigned khapp_ip(void)
{
    khapp_line_up();
    return own_ip;
}

int khapp_take_mission(void)
{
    return (int)InterlockedExchange(&mission_asked, 0);
}

void khapp_send(char type, const void *data, size_t size)
{
    unsigned char head[5];
    const unsigned n = (unsigned)size + 1;
    if (!khapp_line_up()) {
        return;
    }
    head[0] = (unsigned char)n;
    head[1] = (unsigned char)(n >> 8);
    head[2] = (unsigned char)(n >> 16);
    head[3] = (unsigned char)(n >> 24);
    head[4] = (unsigned char)type;
    AcquireSRWLockExclusive(&send_lock);
    if (send(line, (const char *)head, 5, 0) == 5 && size > 0) {
        const char *at = (const char *)data;
        size_t left = size;
        while (left > 0) {
            const int sent = send(line, at, (int)left, 0);
            if (sent <= 0) {
                break;
            }
            at += sent;
            left -= (size_t)sent;
        }
    }
    ReleaseSRWLockExclusive(&send_lock);
}

void khapp_log(const char *fmt, ...)
{
    char text[512];
    va_list a;
    int n;
    va_start(a, fmt);
    n = vsnprintf(text, sizeof(text), fmt, a);
    va_end(a);
    if (n < 0) {
        return;
    }
    if (n >= (int)sizeof(text)) {
        n = (int)sizeof(text) - 1;
    }
    fprintf(stderr, "%s\n", text);
    khapp_send('L', text, (size_t)n);
}

void khapp_event(const char *json)
{
    khapp_send('E', json, strlen(json));
}
