#pragma once
// Threads, waits and sleeps the runtime uses, in one place so the browser build can run them
// cooperatively. Native builds: real threads and std waits, unchanged. Browser build (no
// SharedArrayBuffer in a Discord activity): every thread is a coroutine on one wasm thread,
// switched with JSPI (web/coop_web.cpp, web/coop.js). A coroutine only gives up the CPU at a
// wait, a sleep or a yield; mutexes are no-ops there because nothing runs in between.
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <mutex>
#include <thread>
#ifdef Yield
#undef Yield  // winbase.h (mingw) defines Yield() as a no-op macro
#endif

namespace coop {

inline int64_t RealNs() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
inline int64_t RealSystemNs() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}
#ifdef __EMSCRIPTEN__
// The guest's clocks. Normally the real ones. In lockstep (every player runs their own copy and only
// controllers cross the internet) every copy must do exactly the same thing, so the guest's time is a
// virtual clock that only the frame loop moves (web/coop_web.cpp): nothing the guest sees depends on
// how fast this computer is.
bool Det();
int64_t NowNs();      // the guest's steady clock (also every wait's and sleep's deadline)
int64_t ReadNs();     // a guest's own reading of a clock: in lockstep each one moves time on 100 ns, so a title spinning on a clock still sees it pass
int64_t SystemNs();   // the guest's wall clock, ns since 1970
#else
inline bool Det() { return false; }
inline int64_t NowNs() { return RealNs(); }
inline int64_t ReadNs() { return RealNs(); }
inline int64_t SystemNs() { return RealSystemNs(); }
#endif
template <class R, class P>
inline int64_t Ns(const std::chrono::duration<R, P>& d) {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(d).count();
}

#ifdef __EMSCRIPTEN__

void Spawn(const char* name, std::function<void()> fn);
void Yield();                       // still has work: run the others, come back soon
void WaitEpoch(const uint64_t* counter, uint64_t epoch, int64_t deadline_ns);  // blocked until *counter moves past `epoch` or the deadline
void SleepUntilNs(int64_t deadline_ns);
inline void SleepForNs(int64_t ns) { SleepUntilNs(NowNs() + (ns > 0 ? ns : 0)); }
template <class R, class P> inline void SleepFor(const std::chrono::duration<R, P>& d) { SleepForNs(Ns(d)); }
[[noreturn]] void Exit();           // ends the current coroutine
bool OnCoroutine();
void* Local();                      // one pointer per coroutine (the guest thread it runs)
void SetLocal(void* p);
const char* Name();

// main loop side (web/coop_web.cpp): run coroutines for up to budget_ms; returns when the
// budget is spent, `stop()` turns true, or nothing can run. Then: the earliest wake time.
void RunSlice(double budget_ms, bool (*stop)());
// lockstep: StartDet before boot; then RunDet instead of RunSlice. It runs the current frame's
// 1/60 s of guest time for up to budget_ms of real time: true once the frame is done (nothing can run
// before the frame's end), when the main loop starts the next one with NextFrame.
void StartDet(int64_t system_ns);
bool RunDet(double budget_ms);
uint64_t Frame();
void NextFrame();
int64_t NextWakeNs();               // INT64_MAX when everything waits on a notify
void Dump();

class CondVar {
public:
    void notify_one() { ++epoch_; }
    void notify_all() { ++epoch_; }
    template <class L> void wait(L& l) { WaitUntilNs(l, INT64_MAX); }
    template <class L, class Pr> void wait(L& l, Pr p) { while (!p()) wait(l); }
    template <class L, class R, class P> std::cv_status wait_for(L& l, const std::chrono::duration<R, P>& d) {
        return WaitUntilNs(l, NowNs() + Ns(d));
    }
    template <class L, class R, class P, class Pr> bool wait_for(L& l, const std::chrono::duration<R, P>& d, Pr p) {
        int64_t dl = NowNs() + Ns(d);
        while (!p())
            if (WaitUntilNs(l, dl) == std::cv_status::timeout) return p();
        return true;
    }
    template <class L> std::cv_status WaitUntilNs(L& l, int64_t dl) {
        uint64_t e = epoch_;
        l.unlock();
        WaitEpoch(&epoch_, e, dl);
        l.lock();
        return epoch_ == e ? std::cv_status::timeout : std::cv_status::no_timeout;
    }
private:
    uint64_t epoch_ = 1;  // bumped by every notify; waiters watch it
};
using CondVarAny = CondVar;

#else

inline void Spawn(const char*, std::function<void()> fn) { std::thread(std::move(fn)).detach(); }
inline void Yield() { std::this_thread::yield(); }
inline void SleepForNs(int64_t ns) { std::this_thread::sleep_for(std::chrono::nanoseconds(ns)); }
inline void SleepUntilNs(int64_t t) { SleepForNs(t - NowNs()); }
template <class R, class P> inline void SleepFor(const std::chrono::duration<R, P>& d) { std::this_thread::sleep_for(d); }
inline bool OnCoroutine() { return false; }
using CondVar = std::condition_variable;
using CondVarAny = std::condition_variable_any;

#endif

}  // namespace coop
