/* host/net/net.h in the PC app (armeniabot Activities): the same virtual local network the web page has, the bot's
 * KH room (/kh/net) switching it, reached through the app (app_line.h) instead of the page's WebSocket. This copy has
 * one virtual IPv4 address (KHDAYS_APP_IP, the bot's); each socket is a port on it. A datagram goes out as
 * [to ip 4][to port 2][from port 2][bytes] and comes in as [from ip 4][from port 2][to port 2][bytes] (big-endian),
 * exactly as the web page's (port/web/net_web.c), so PC and browser players are on one network. A datagram to this
 * copy's own address or the loopback stays here. */
#include "../host/net/net.h"
#include "app_line.h"

#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

BOOLEAN NTAPI SystemFunction036(PVOID buffer, ULONG length); /* RtlGenRandom (advapi32) */

typedef struct Datagram {
    struct Datagram *next;
    unsigned ip;
    unsigned short port; /* its sender's */
    size_t size;
    unsigned char data[1];
} Datagram;

#define PORTS 64
static struct {
    unsigned short port;
    int users;
    Datagram *head, *tail;
    int count;
} ports[PORTS];

struct KhdaysUdp {
    unsigned short port;
};

static SRWLOCK lock = SRWLOCK_INIT;
static CONDITION_VARIABLE arrived = CONDITION_VARIABLE_INIT;
static unsigned next_port;

static int find(unsigned short port)
{
    for (int i = 0; i < PORTS; ++i) {
        if (ports[i].users > 0 && ports[i].port == port) {
            return i;
        }
    }
    return -1;
}

/* (under the lock) a datagram into port `to`'s queue, if it is open */
static void queue(unsigned short to, unsigned ip, unsigned short from, const unsigned char *data, size_t size)
{
    const int at = find(to);
    Datagram *d;
    if (at < 0 || ports[at].count > 2048) {
        return; /* nobody listens, or nobody reads: lost, as a datagram may be */
    }
    d = (Datagram *)malloc(sizeof(Datagram) + size);
    if (d == NULL) {
        return;
    }
    d->next = NULL;
    d->ip = ip;
    d->port = from;
    d->size = size;
    memcpy(d->data, data, size);
    if (ports[at].tail != NULL) {
        ports[at].tail->next = d;
    } else {
        ports[at].head = d;
    }
    ports[at].tail = d;
    ++ports[at].count;
}

void khapp_net_inbound(const unsigned char *b, size_t size)
{
    unsigned ip;
    unsigned short from, to;
    if (size < 8) {
        return;
    }
    ip = (unsigned)b[0] << 24 | (unsigned)b[1] << 16 | (unsigned)b[2] << 8 | b[3];
    from = (unsigned short)(b[4] << 8 | b[5]);
    to = (unsigned short)(b[6] << 8 | b[7]);
    AcquireSRWLockExclusive(&lock);
    queue(to, ip, from, b + 8, size - 8);
    ReleaseSRWLockExclusive(&lock);
    WakeAllConditionVariable(&arrived);
}

static unsigned own(void)
{
    const unsigned ip = khapp_ip();
    return ip != 0 ? ip : 0x7f000001u;
}

int khdays_host_net_start(void)
{
    khapp_line_up();
    return 1;
}

KhdaysUdp *khdays_host_udp_open(unsigned short port, int shared)
{
    KhdaysUdp *udp;
    int at, free_at = -1;
    khapp_line_up();
    AcquireSRWLockExclusive(&lock);
    if (port == 0) {
        if (next_port == 0) {
            unsigned r = 0;
            SystemFunction036(&r, sizeof(r));
            next_port = 40000u + r % 20000u;
        }
        for (int tries = 0; tries < 25000; ++tries) {
            next_port = next_port + 1 > 65000u ? 40000u : next_port + 1;
            if (find((unsigned short)next_port) < 0) {
                port = (unsigned short)next_port;
                break;
            }
        }
    }
    at = find(port);
    if (at >= 0 && !shared) {
        ReleaseSRWLockExclusive(&lock);
        fprintf(stderr, "net-app: port %u is taken\n", port);
        return NULL;
    }
    if (at < 0) {
        for (int i = 0; i < PORTS; ++i) {
            if (ports[i].users == 0) {
                free_at = i;
                break;
            }
        }
        if (free_at < 0) {
            ReleaseSRWLockExclusive(&lock);
            return NULL;
        }
        at = free_at;
        ports[at].port = port;
        ports[at].head = ports[at].tail = NULL;
        ports[at].count = 0;
    }
    ++ports[at].users;
    ReleaseSRWLockExclusive(&lock);
    udp = (KhdaysUdp *)calloc(1, sizeof(*udp));
    if (udp != NULL) {
        udp->port = port;
    }
    return udp;
}

unsigned short khdays_host_udp_port(const KhdaysUdp *udp)
{
    return udp ? udp->port : 0;
}

int khdays_host_udp_join(KhdaysUdp *udp, unsigned int group)
{
    (void)udp;
    (void)group;
    return 1; /* the bot hands a datagram sent to the group to every other copy in the room */
}

int khdays_host_udp_send(KhdaysUdp *udp, const KhdaysNetAddress *to, const void *data, size_t size)
{
    unsigned char *out;
    if (udp == NULL || to == NULL || size > 65000) {
        return 0;
    }
    if (to->ip == 0x7f000001u || to->ip == own()) {
        AcquireSRWLockExclusive(&lock);
        queue(to->port, own(), udp->port, (const unsigned char *)data, size);
        ReleaseSRWLockExclusive(&lock);
        WakeAllConditionVariable(&arrived);
        return 1;
    }
    out = (unsigned char *)malloc(8 + size);
    if (out == NULL) {
        return 0;
    }
    out[0] = (unsigned char)(to->ip >> 24);
    out[1] = (unsigned char)(to->ip >> 16);
    out[2] = (unsigned char)(to->ip >> 8);
    out[3] = (unsigned char)to->ip;
    out[4] = (unsigned char)(to->port >> 8);
    out[5] = (unsigned char)to->port;
    out[6] = (unsigned char)(udp->port >> 8);
    out[7] = (unsigned char)udp->port;
    memcpy(out + 8, data, size);
    khapp_send('D', out, 8 + size); /* (no line: lost, as on the web before the room is up) */
    free(out);
    return 1;
}

long khdays_host_udp_receive(KhdaysUdp *udp, KhdaysNetAddress *from, void *data, size_t room)
{
    Datagram *d = NULL;
    int at;
    long got;
    if (udp == NULL) {
        return -1;
    }
    AcquireSRWLockExclusive(&lock);
    at = find(udp->port);
    if (at >= 0 && ports[at].head != NULL) {
        d = ports[at].head;
        ports[at].head = d->next;
        if (ports[at].head == NULL) {
            ports[at].tail = NULL;
        }
        --ports[at].count;
    }
    ReleaseSRWLockExclusive(&lock);
    if (d == NULL) {
        return -1;
    }
    got = (long)(d->size < room ? d->size : room);
    memcpy(data, d->data, (size_t)got);
    if (from != NULL) {
        from->ip = d->ip;
        from->port = d->port;
    }
    free(d);
    return got;
}

void khdays_host_udp_wait(KhdaysUdp *const *udps, int count, int ms)
{
    const ULONGLONG until = GetTickCount64() + (ULONGLONG)(ms > 0 ? ms : 0);
    AcquireSRWLockExclusive(&lock);
    for (;;) {
        ULONGLONG now;
        for (int i = 0; i < count; ++i) {
            const int at = udps[i] != NULL ? find(udps[i]->port) : -1;
            if (at >= 0 && ports[at].head != NULL) {
                ReleaseSRWLockExclusive(&lock);
                return;
            }
        }
        now = GetTickCount64();
        if (ms <= 0 || now >= until) {
            break;
        }
        SleepConditionVariableSRW(&arrived, &lock, (DWORD)(until - now), 0);
    }
    ReleaseSRWLockExclusive(&lock);
}

void khdays_host_udp_close(KhdaysUdp *udp)
{
    if (udp == NULL) {
        return;
    }
    AcquireSRWLockExclusive(&lock);
    {
        const int at = find(udp->port);
        if (at >= 0 && --ports[at].users == 0) {
            while (ports[at].head != NULL) {
                Datagram *d = ports[at].head;
                ports[at].head = d->next;
                free(d);
            }
            ports[at].tail = NULL;
            ports[at].count = 0;
        }
    }
    ReleaseSRWLockExclusive(&lock);
    free(udp);
}

int khdays_host_net_addresses(unsigned int *ips, int room)
{
    const unsigned me = own();
    int n = 0;
    if (me != 0x7f000001u) {
        if (ips != NULL && n < room) {
            ips[n] = me;
        }
        ++n;
    }
    if (ips != NULL && n < room) {
        ips[n] = 0x7f000001u;
    }
    return n + 1;
}

int khdays_host_net_resolve(const char *text, unsigned short port, KhdaysNetAddress *out)
{
    unsigned a, b, c, d, p = port;
    char tail;
    int got;
    if (text == NULL || out == NULL) {
        return 0;
    }
    got = sscanf(text, "%u.%u.%u.%u:%u%c", &a, &b, &c, &d, &p, &tail);
    if (got != 4 && got != 5) {
        return 0;
    }
    if (a > 255 || b > 255 || c > 255 || d > 255 || p > 65535) {
        return 0;
    }
    out->ip = (a << 24) | (b << 16) | (c << 8) | d;
    out->port = (unsigned short)p;
    return 1;
}

unsigned int khdays_host_build_identity(void)
{
    /* the web page's own (port/web/net_web.c): copies play together only when it matches, and the PC's copy is
     * the same game as the browser's */
    static const char text[] = "khdays-web 0.1.5";
    unsigned int h = 2166136261u;
    for (const char *c = text; *c != '\0'; ++c) {
        h = (h ^ (unsigned char)*c) * 16777619u;
    }
    return h;
}

void khdays_host_random(void *data, size_t size)
{
    SystemFunction036(data, (ULONG)size);
}

unsigned long long khdays_host_net_clock_ms(void)
{
    return GetTickCount64();
}

long khdays_host_tcp_exchange(const KhdaysNetAddress *to, const void *request, size_t size, void *reply, size_t room,
                              int ms, unsigned int *local)
{
    (void)to;
    (void)request;
    (void)size;
    (void)reply;
    (void)room;
    (void)ms;
    (void)local;
    return -1;
}

int khdays_host_net_gateway(unsigned int *ip)
{
    (void)ip;
    return 0;
}

unsigned long long khdays_host_physical_memory(void)
{
    MEMORYSTATUSEX m;
    m.dwLength = sizeof(m);
    return GlobalMemoryStatusEx(&m) ? m.ullTotalPhys : 0;
}
