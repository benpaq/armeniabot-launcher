// Host hooks of the town link builds: the browser (web_host.cpp, Emscripten) and the armeniabot Activities app on
// Windows (native_link.cpp, NOOK_NATIVE_LINK).
#pragma once
#if defined(__EMSCRIPTEN__) || defined(NOOK_LINK)
#ifdef __cplusplus
extern "C" {
#endif
#ifdef __EMSCRIPTEN__
void web_run_ready_threads(void);  // give waiting game threads their turn
void web_frame_wait(int fps);      // until the browser's next animation frame (at most fps a second; 0 = every frame)
void web_sleep_ms(double ms);      // let the page run for about `ms`
#endif
void web_saves_dirty(void);        // a save file changed: the page persists it
void web_status(const char* text);
#ifdef __cplusplus
}
#endif
#endif
