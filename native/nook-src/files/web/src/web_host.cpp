// Browser (Emscripten) host for Nookery: the Dolphin OS thread API on cooperative
// threads (each OSThread runs on its own JSPI stack), alarms on the page's clock, and the
// per-frame hand-off to the browser.
//
// The browser gives one JS thread and no SharedArrayBuffer inside Discord, so the game's
// few threads take turns: a thread runs until it would wait (a message queue, a mutex, a
// sleep, the next frame), then the next runnable one goes.
#ifdef __EMSCRIPTEN__
#include <dolphin/os.h>
#include <emscripten.h>
#include <emscripten/stack.h>

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <vector>

#include "web_host.h"

#include <SDL3/SDL.h>

extern "C" {
// Laid out for web_host.js: keep the fields and their order.
struct WebCoro {
    int32_t started;
    uint32_t sp;
    uint32_t base;
    uint32_t limit;
    void (*fn)(void*);
    void* arg;
};
void nook_coro_switch_js(WebCoro* from, WebCoro* to);
void nook_coro_exit_js(WebCoro* to);
void nook_frame_wait_js(double interval_ms);
void nook_sleep_js(double ms);
void nook_saves_dirty_js();
void nook_status_js(const char* text);

// Entered from JS on a fresh stack (a JSPI export).
EMSCRIPTEN_KEEPALIVE void web_coro_entry(WebCoro* c) { c->fn(c->arg); }
}

namespace {

constexpr size_t kShadowStackBytes = 1u << 20;  // C stack for each game thread

enum class St { New, Ready, Running, Blocked, Done };

struct WThread {
    OSThread* os = nullptr;
    WebCoro coro{};
    void* shadow = nullptr;
    void* (*entry)(void*) = nullptr;
    void* arg = nullptr;
    St st = St::New;
    std::function<bool()> wait;
};

WThread g_main;
WThread* g_cur = nullptr;
std::vector<WThread*> g_threads;  // all but main
OSThread g_main_os{};
bool g_interrupts = true;

struct Alarm {
    OSAlarm* alarm;
    OSAlarmHandler handler;
    double due_ms;
    double period_ms;
};
std::vector<Alarm> g_alarms;

struct QueueGen {
    OSThreadQueue* q;
    uint64_t gen;
};
std::vector<QueueGen> g_queue_gens;

uint64_t& queue_gen(OSThreadQueue* q) {
    for (auto& g : g_queue_gens)
        if (g.q == q) return g.gen;
    g_queue_gens.push_back({q, 0});
    return g_queue_gens.back().gen;
}

void init_main() {
    if (g_cur) return;
    std::memset(&g_main_os, 0, sizeof g_main_os);
    g_main_os.state = OS_THREAD_STATE_RUNNING;
    g_main_os.priority = 16;
    g_main_os.base = 16;
    g_main.os = &g_main_os;
    g_main.st = St::Running;
    g_main.coro.started = 1;
    g_main.coro.base = (uint32_t)emscripten_stack_get_base();
    g_main.coro.limit = (uint32_t)emscripten_stack_get_end();
    g_cur = &g_main;
}

WThread* find(OSThread* t) {
    if (t == &g_main_os) return &g_main;
    for (auto* w : g_threads)
        if (w->os == t) return w;
    return nullptr;
}

bool runnable(WThread* t) {
    if (t->st == St::Ready) return t->os->suspend <= 0;
    if (t->st == St::Blocked) return t->wait && t->wait();
    return false;
}

void fire_alarms() {
    if (g_alarms.empty()) return;
    const double now = emscripten_get_now();
    for (size_t i = 0; i < g_alarms.size();) {
        if (g_alarms[i].due_ms <= now) {
            Alarm a = g_alarms[i];
            if (a.period_ms > 0) {
                g_alarms[i].due_ms = std::max(a.due_ms + a.period_ms, now);
                ++i;
            } else {
                g_alarms.erase(g_alarms.begin() + (long)i);
            }
            if (a.handler) a.handler(a.alarm, nullptr);
        } else {
            ++i;
        }
    }
}

// The best other thread that could run now (lowest priority number), or null.
WThread* pick_next() {
    WThread* best = nullptr;
    auto consider = [&](WThread* t) {
        if (t == g_cur || !runnable(t)) return;
        if (!best || t->os->priority < best->os->priority) best = t;
    };
    consider(&g_main);
    for (auto* t : g_threads) consider(t);
    return best;
}

void thread_main(void* p);

void switch_to(WThread* to) {
    WThread* from = g_cur;
    if (to->st == St::New) {
        to->shadow = std::aligned_alloc(16, kShadowStackBytes);
        to->coro.started = 0;
        to->coro.limit = (uint32_t)(uintptr_t)to->shadow;
        to->coro.base = (uint32_t)(((uintptr_t)to->shadow + kShadowStackBytes) & ~(uintptr_t)15);
        to->coro.sp = to->coro.base;
        to->coro.fn = thread_main;
        to->coro.arg = to;
    }
    if (from->st == St::Running) from->st = St::Ready;
    to->st = St::Running;
    to->os->state = OS_THREAD_STATE_RUNNING;
    to->wait = nullptr;
    g_cur = to;
    nook_coro_switch_js(&from->coro, &to->coro);
    // back on `from`
    g_cur = from;
    from->st = St::Running;
    from->wait = nullptr;
}

void thread_main(void* p) {
    auto* t = static_cast<WThread*>(p);
    t->os->val = t->entry(t->arg);
    t->st = St::Done;
    t->os->state = OS_THREAD_STATE_MORIBUND;
    // Hand over for good. Someone must take the turn: the best runnable thread, else main
    // (whose own wait loop then keeps the page ticking until something can run).
    WThread* next = pick_next();
    if (!next) next = &g_main;
    next->st = St::Running;
    next->wait = nullptr;
    g_cur = next;
    nook_coro_exit_js(&next->coro);
}

// Waits on the current thread until `ready()` holds, letting other threads run meanwhile.
void block_until(const std::function<bool()>& ready) {
    init_main();
    while (!ready()) {
        fire_alarms();
        if (ready()) break;
        g_cur->st = St::Blocked;
        g_cur->wait = ready;
        if (WThread* next = pick_next()) {
            switch_to(next);
        } else {
            // Nothing can run: let the page run (timers, sound, input), then look again.
            g_cur->st = St::Running;
            g_cur->wait = nullptr;
            nook_sleep_js(1);
        }
    }
    g_cur->st = St::Running;
    g_cur->wait = nullptr;
}

// Something became runnable: give it the turn now when it outranks the current thread.
void maybe_preempt() {
    init_main();
    if (WThread* next = pick_next()) {
        if (next->os->priority <= g_cur->os->priority || next->st == St::New) switch_to(next);
    }
}

}  // namespace

// ---- called by the frame loop (aurora_main.cpp) ----
void web_run_ready_threads() {
    init_main();
    fire_alarms();
    for (int guard = 0; guard < 64; ++guard) {
        WThread* next = pick_next();
        if (!next) break;
        switch_to(next);
    }
}

void web_frame_wait(int fps) {
    web_run_ready_threads();
    nook_frame_wait_js(fps > 0 ? 1000.0 / fps : 0.0);
    fire_alarms();
}

void web_sleep_ms(double ms) {
    nook_sleep_js(ms);
    fire_alarms();
}

void web_saves_dirty() { nook_saves_dirty_js(); }

// The page's game area changed size (CSS pixels): the window follows, and the game renders at that size.
extern "C" EMSCRIPTEN_KEEPALIVE void web_resize(int w, int h) {
    int count = 0;
    SDL_Window** windows = SDL_GetWindows(&count);
    if (windows && count > 0 && w > 0 && h > 0) SDL_SetWindowSize(windows[0], w, h);
    SDL_free(windows);
}
void web_status(const char* text) { nook_status_js(text); }

extern "C" {

void OSInitThreadQueue(OSThreadQueue* queue) {
    queue->head = nullptr;
    queue->tail = nullptr;
    queue_gen(queue);
}

OSThread* OSGetCurrentThread() {
    init_main();
    return g_cur->os;
}

BOOL OSCreateThread(OSThread* thread, void* (*entry)(void*), void* argument, void* stack, u32 stack_size,
                    OSPriority priority, u16 attributes) {
    init_main();
    if (!thread || !entry || priority < OS_PRIORITY_MIN || priority > OS_PRIORITY_MAX) return FALSE;
    std::memset(thread, 0, sizeof *thread);
    thread->state = OS_THREAD_STATE_READY;
    thread->attr = attributes & OS_THREAD_ATTR_DETACH;
    thread->suspend = 1;
    thread->priority = priority;
    thread->base = priority;
    thread->stackBase = static_cast<u8*>(stack);
    thread->stackEnd = static_cast<u8*>(stack) - stack_size;
    OSInitThreadQueue(&thread->queueJoin);
    WThread* w = find(thread);
    if (!w) {
        w = new WThread;
        g_threads.push_back(w);
    }
    w->os = thread;
    w->entry = entry;
    w->arg = argument;
    w->st = St::New;
    w->wait = nullptr;
    return TRUE;
}

s32 OSResumeThread(OSThread* thread) {
    if (!thread) return 0;
    const s32 previous = thread->suspend;
    if (thread->suspend > 0) --thread->suspend;
    WThread* w = find(thread);
    if (w && thread->suspend == 0 && w != g_cur) {
        if (w->st == St::New) {
            switch_to(w);  // starts it now; it runs until it waits
        } else {
            maybe_preempt();
        }
    }
    return previous;
}

s32 OSSuspendThread(OSThread* thread) {
    if (!thread) return 0;
    const s32 previous = thread->suspend;
    ++thread->suspend;
    if (thread == OSGetCurrentThread()) {
        block_until([thread] { return thread->suspend <= 0; });
    }
    return previous;
}

void OSCancelThread(OSThread* thread) {
    if (!thread) return;
    if (WThread* w = find(thread)) {
        if (w != g_cur && w != &g_main) w->st = St::Done;  // never resumed again
    }
    thread->state = OS_THREAD_STATE_MORIBUND;
}

void OSDetachThread(OSThread* thread) {
    if (thread) thread->attr |= OS_THREAD_ATTR_DETACH;
}

BOOL OSJoinThread(OSThread* thread, void** value) {
    if (!thread) return FALSE;
    if (WThread* w = find(thread)) {
        if (w != g_cur) block_until([w] { return w->st == St::Done || w->st == St::New; });
    }
    if (value) *value = thread->val;
    return TRUE;
}

BOOL OSIsThreadTerminated(OSThread* thread) {
    return thread == nullptr || thread->state == OS_THREAD_STATE_MORIBUND || thread->state == 0;
}

void OSYieldThread() {
    init_main();
    if (WThread* next = pick_next()) switch_to(next);
}

s32 OSCheckActiveThreads() {
    s32 n = 1;
    for (auto* t : g_threads)
        if (t->st != St::Done) ++n;
    return n;
}
s32 OSEnableScheduler() { return 0; }
s32 OSDisableScheduler() { return 0; }

void OSSleepThread(OSThreadQueue* queue) {
    const uint64_t start = queue_gen(queue);
    block_until([queue, start] { return queue_gen(queue) != start; });
}

void OSWakeupThread(OSThreadQueue* queue) {
    ++queue_gen(queue);
    maybe_preempt();
}

void OSInitMutex(OSMutex* mutex) {
    OSInitThreadQueue(&mutex->queue);
    mutex->thread = nullptr;
    mutex->count = 0;
}

void OSLockMutex(OSMutex* mutex) {
    OSThread* self = OSGetCurrentThread();
    if (mutex->thread != nullptr && mutex->thread != self) {
        block_until([mutex] { return mutex->thread == nullptr || mutex->count == 0; });
    }
    mutex->thread = self;
    ++mutex->count;
}

BOOL OSTryLockMutex(OSMutex* mutex) {
    OSThread* self = OSGetCurrentThread();
    if (mutex->thread != nullptr && mutex->thread != self && mutex->count > 0) return FALSE;
    mutex->thread = self;
    ++mutex->count;
    return TRUE;
}

void OSUnlockMutex(OSMutex* mutex) {
    if (!mutex || mutex->count == 0) return;
    if (--mutex->count == 0) {
        mutex->thread = nullptr;
        maybe_preempt();
    }
}

void OSInitMessageQueue(OSMessageQueue* queue, OSMessage* messages, s32 count) {
    queue->msgArray = messages;
    queue->msgCount = count;
    queue->firstIndex = 0;
    queue->usedCount = 0;
    OSInitThreadQueue(&queue->queueSend);
    OSInitThreadQueue(&queue->queueReceive);
}

BOOL OSSendMessage(OSMessageQueue* queue, OSMessage message, s32 flags) {
    if (!queue || queue->msgCount <= 0) return FALSE;
    if (queue->usedCount >= queue->msgCount) {
        if (flags != OS_MESSAGE_BLOCK) return FALSE;
        block_until([queue] { return queue->usedCount < queue->msgCount; });
    }
    const s32 index = (queue->firstIndex + queue->usedCount) % queue->msgCount;
    queue->msgArray[index] = message;
    ++queue->usedCount;
    maybe_preempt();
    return TRUE;
}

BOOL OSReceiveMessage(OSMessageQueue* queue, OSMessage* message, s32 flags) {
    if (!queue || queue->msgCount <= 0) return FALSE;
    if (queue->usedCount == 0) {
        if (flags != OS_MESSAGE_BLOCK) return FALSE;
        block_until([queue] { return queue->usedCount > 0; });
    }
    if (message) *message = queue->msgArray[queue->firstIndex];
    queue->firstIndex = (queue->firstIndex + 1) % queue->msgCount;
    --queue->usedCount;
    return TRUE;
}

BOOL OSJamMessage(OSMessageQueue* queue, OSMessage message, s32 flags) {
    if (!queue || queue->msgCount <= 0) return FALSE;
    if (queue->usedCount >= queue->msgCount) {
        if (flags != OS_MESSAGE_BLOCK) return FALSE;
        block_until([queue] { return queue->usedCount < queue->msgCount; });
    }
    queue->firstIndex = (queue->firstIndex - 1 + queue->msgCount) % queue->msgCount;
    queue->msgArray[queue->firstIndex] = message;
    ++queue->usedCount;
    maybe_preempt();
    return TRUE;
}

BOOL OSDisableInterrupts() {
    const BOOL was = g_interrupts ? TRUE : FALSE;
    g_interrupts = false;
    return was;
}
BOOL OSEnableInterrupts() {
    const BOOL was = g_interrupts ? TRUE : FALSE;
    g_interrupts = true;
    return was;
}
BOOL OSRestoreInterrupts(BOOL enabled) {
    const BOOL was = g_interrupts ? TRUE : FALSE;
    g_interrupts = enabled != FALSE;
    return was;
}

void OSInitAlarm() {}

void OSCreateAlarm(OSAlarm* alarm) { std::memset(alarm, 0, sizeof *alarm); }

static void remove_alarm(OSAlarm* alarm) {
    g_alarms.erase(std::remove_if(g_alarms.begin(), g_alarms.end(), [alarm](const Alarm& a) { return a.alarm == alarm; }),
                   g_alarms.end());
}

void OSSetAlarm(OSAlarm* alarm, OSTime ticks, OSAlarmHandler handler) {
    alarm->handler = handler;
    remove_alarm(alarm);
    const double ms = (double)ticks * 1000.0 / (double)OS_TIMER_CLOCK;
    g_alarms.push_back({alarm, handler, emscripten_get_now() + ms, 0});
}

void OSCancelAlarm(OSAlarm* alarm) { remove_alarm(alarm); }

void msleep(int milliseconds) { web_sleep_ms(milliseconds); }

}  // extern "C"
#endif  // __EMSCRIPTEN__
