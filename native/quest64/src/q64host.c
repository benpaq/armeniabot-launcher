/* q64host: a small libretro frontend for the Quest 64 native port of the armeniabot Activities PC app.
 *
 * The Quest 64 page (the bot's own page: lobby, HUD, spells, netcode, rollback) runs in a window of the app and drives
 * the N64 one frame at a time, exactly as it drives EmulatorJS's WebAssembly build of the same core on the web. This
 * library is what that page talks to instead (through koffi, from src/native/q64-preload.js):
 *   - it loads the core (mupen64plus-next, the same source and patches as the web build, compiled for the PC)
 *   - it answers the core's questions (options, folders, an OpenGL ES 3 context: EGL, Electron's own ANGLE on Windows)
 *   - the core runs inside a block of memory the page owns (q64_load's mem: rb_use_mem), so the page's scripts read
 *     and write the N64's memory directly, as they do the web build's HEAPU8
 *   - each frame's picture is read back into a buffer for the page's canvas, the sound is kept for the page's
 *     Web Audio, and the pad is what the page says it is
 * Nothing here calls back into JavaScript: the page calls in, everything else stays in C.
 *
 * GNU GPL v2 or later, like the core. */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdarg.h>
#include <stdbool.h>

#ifdef _WIN32
#include <windows.h>
#define Q64_API __declspec(dllexport)
typedef HMODULE lib_t;
static lib_t lib_open(const char* p) { return LoadLibraryA(p); }
static void* lib_sym(lib_t l, const char* n) { return (void*)GetProcAddress(l, n); }
#else
#include <dlfcn.h>
#define Q64_API __attribute__((visibility("default")))
typedef void* lib_t;
static lib_t lib_open(const char* p) { return dlopen(p, RTLD_NOW | RTLD_LOCAL); }
static void* lib_sym(lib_t l, const char* n) { return dlsym(l, n); }
#endif

#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES3/gl3.h>
#include "libretro.h"

/* ---- the log ------------------------------------------------------------------------------------------------- */
static FILE* logf_ = NULL;
/* the log stops at 1 MB a run (a core stuck on a bad cartridge can repeat one line forever) */
#define LOG_CAP (1024L * 1024L)
static long log_n = 0, log_start = 0;
static int log_room(FILE* f)
{
    if (f != logf_) return 1;
    if (log_n > LOG_CAP) return 0;
    if ((log_n = ftell(f) - log_start) > LOG_CAP) { fputs("[q64host] the log is full: nothing more is written this run\n", f); fflush(f); log_n = LOG_CAP + 1; return 0; }
    return 1;
}
static void say(const char* fmt, ...)
{
    va_list ap;
    FILE* f = logf_ ? logf_ : stderr;
    if (!log_room(f)) return;
    va_start(ap, fmt); vfprintf(f, fmt, ap); va_end(ap);
    fflush(f);
}
static void RETRO_CALLCONV core_log(enum retro_log_level level, const char* fmt, ...)
{
    va_list ap;
    FILE* f = logf_ ? logf_ : stderr;
    if (level < RETRO_LOG_INFO || !log_room(f)) return;
    fputs(level >= RETRO_LOG_ERROR ? "[core error] " : level >= RETRO_LOG_WARN ? "[core warn] " : "[core] ", f);
    va_start(ap, fmt); vfprintf(f, fmt, ap); va_end(ap);
    fflush(f);
}

/* ---- the core ------------------------------------------------------------------------------------------------ */
static lib_t core = NULL;
static struct {
    void (*init)(void); void (*deinit)(void);
    void (*set_environment)(retro_environment_t); void (*set_video_refresh)(retro_video_refresh_t);
    void (*set_audio_sample)(retro_audio_sample_t); void (*set_audio_sample_batch)(retro_audio_sample_batch_t);
    void (*set_input_poll)(retro_input_poll_t); void (*set_input_state)(retro_input_state_t);
    void (*set_controller_port_device)(unsigned, unsigned);
    bool (*load_game)(const struct retro_game_info*); void (*unload_game)(void);
    void (*get_system_av_info)(struct retro_system_av_info*);
    void (*run)(void);
    size_t (*serialize_size)(void); bool (*serialize)(void*, size_t); bool (*unserialize)(const void*, size_t);
    void* (*get_memory_data)(unsigned); size_t (*get_memory_size)(unsigned);
    int (*rb_init)(int); int (*rb_save)(int); int (*rb_load)(int); void (*rb_set_resim)(int); int (*rb_valid)(int);
    void (*rb_forget)(void); uint32_t (*rb_hash)(int); int (*rb_set_size)(int, int);
    unsigned (*rb_mem_need)(void); void (*rb_use_mem)(void*, unsigned); unsigned (*rb_mem_offset)(unsigned);
} R;

/* ---- options: the core's own defaults, and the page's picks over them ----------------------------------------- */
#define MAX_OPTS 512
static struct { char* key; char* def; char* set; } opts[MAX_OPTS];
static int nopts = 0;
static char sysdir[1024] = ".", savedir[1024] = ".";

static int opt_find(const char* key)
{
    int i;
    for (i = 0; i < nopts; i++) if (strcmp(opts[i].key, key) == 0) return i;
    return -1;
}
static int opt_add(const char* key)
{
    int i = opt_find(key);
    if (i >= 0 || nopts >= MAX_OPTS) return i;
    opts[nopts].key = strdup(key); opts[nopts].def = NULL; opts[nopts].set = NULL;
    return nopts++;
}
static void opt_default(const char* key, const char* def)
{
    int i = opt_add(key);
    if (i < 0) return;
    free(opts[i].def); opts[i].def = def ? strdup(def) : NULL;
}
static void opts_v1(const struct retro_core_option_definition* d)
{
    for (; d && d->key; d++) opt_default(d->key, d->default_value ? d->default_value : d->values[0].value);
}
static void opts_v2(const struct retro_core_option_v2_definition* d)
{
    for (; d && d->key; d++) opt_default(d->key, d->default_value ? d->default_value : d->values[0].value);
}
static void opts_v0(const struct retro_variable* v)
{
    for (; v && v->key; v++) {
        /* "Description; first|second|..." : the first is the default */
        const char* p = v->value ? strchr(v->value, ';') : NULL;
        char buf[256];
        size_t n;
        if (!p) continue;
        p++; while (*p == ' ') p++;
        n = strcspn(p, "|");
        if (n >= sizeof(buf)) n = sizeof(buf) - 1;
        memcpy(buf, p, n); buf[n] = 0;
        opt_default(v->key, buf);
    }
}

/* ---- the picture: an OpenGL ES 3 context of our own (a pbuffer, no window) and the frame buffer the core draws to */
static EGLDisplay dpy = EGL_NO_DISPLAY;
static EGLContext ctx = EGL_NO_CONTEXT;
static EGLSurface surf = EGL_NO_SURFACE;
static struct retro_hw_render_callback hw;
static bool hw_on = false;
static GLuint fbo = 0, fbo_tex = 0, fbo_depth = 0;
static unsigned fbo_w = 0, fbo_h = 0;
static uint8_t* pic = NULL;      /* the last picture, RGBA, top row first */
static size_t pic_cap = 0;
static unsigned pic_w = 0, pic_h = 0;
static unsigned draw_w = 0, draw_h = 0;   /* (dynamic resolution) the size the core draws at now: 0 = what it reports */
static int pic_new = 0;
static char gl_info[512] = "";

static uintptr_t RETRO_CALLCONV hw_fbo(void) { return fbo; }
static retro_proc_address_t RETRO_CALLCONV hw_proc(const char* sym) { return (retro_proc_address_t)eglGetProcAddress(sym); }

static int egl_up(void)
{
    EGLint major = 0, minor = 0, n = 0;
    EGLConfig cfg;
    const EGLint want[] = { EGL_SURFACE_TYPE, EGL_PBUFFER_BIT, EGL_RENDERABLE_TYPE, 0x40 /* EGL_OPENGL_ES3_BIT */,
        EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 8, EGL_DEPTH_SIZE, 24, EGL_STENCIL_SIZE, 8, EGL_NONE };
    const EGLint pb[] = { EGL_WIDTH, 16, EGL_HEIGHT, 16, EGL_NONE };
    const EGLint ca[] = { EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE };
    int attempt;
    if (ctx != EGL_NO_CONTEXT) return 1;
    /* the GPU (on Windows: ANGLE on Direct3D 11, as Chromium uses it); then, on Windows, Direct3D's own software
     * renderer (WARP) for a PC whose graphics driver can't */
    for (attempt = 0; attempt < 2; attempt++) {
        if (attempt == 0) dpy = eglGetDisplay(EGL_DEFAULT_DISPLAY);
        else {
#ifdef _WIN32
            typedef EGLDisplay (EGLAPIENTRY *get_platform_display_t)(EGLenum, void*, const EGLint*);
            get_platform_display_t gpd = (get_platform_display_t)eglGetProcAddress("eglGetPlatformDisplayEXT");
            const EGLint warp[] = { 0x3203 /* PLATFORM_ANGLE_TYPE */, 0x3208 /* D3D11 */, 0x3209 /* DEVICE_TYPE */, 0x320B /* WARP */, EGL_NONE };
            if (!gpd) break;
            dpy = gpd(0x3202 /* EGL_PLATFORM_ANGLE_ANGLE */, (void*)EGL_DEFAULT_DISPLAY, warp);
            say("[q64host] EGL: trying Direct3D's software renderer (WARP)\n");
#else
            break;
#endif
        }
        if (dpy == EGL_NO_DISPLAY || !eglInitialize(dpy, &major, &minor)) { say("[q64host] EGL: no display (0x%x)\n", eglGetError()); continue; }
        eglBindAPI(EGL_OPENGL_ES_API);
        if (!eglChooseConfig(dpy, want, &cfg, 1, &n) || n < 1) { say("[q64host] EGL: no ES 3 config (0x%x)\n", eglGetError()); continue; }
        surf = eglCreatePbufferSurface(dpy, cfg, pb);
        if (surf == EGL_NO_SURFACE) { say("[q64host] EGL: no pbuffer (0x%x)\n", eglGetError()); continue; }
        ctx = eglCreateContext(dpy, cfg, EGL_NO_CONTEXT, ca);
        if (ctx == EGL_NO_CONTEXT) { say("[q64host] EGL: no ES 3 context (0x%x)\n", eglGetError()); continue; }
        if (!eglMakeCurrent(dpy, surf, surf, ctx)) { say("[q64host] EGL: make current failed (0x%x)\n", eglGetError()); ctx = EGL_NO_CONTEXT; continue; }
        break;
    }
    if (ctx == EGL_NO_CONTEXT) return 0;
    snprintf(gl_info, sizeof(gl_info), "EGL %d.%d %s | %s | %s | %s", major, minor, eglQueryString(dpy, EGL_VENDOR),
        (const char*)glGetString(GL_VENDOR), (const char*)glGetString(GL_RENDERER), (const char*)glGetString(GL_VERSION));
    say("[q64host] %s\n", gl_info);
    return 1;
}

static int fbo_make(unsigned w, unsigned h)
{
    if (fbo && w <= fbo_w && h <= fbo_h) return 1;
    if (fbo) { glDeleteFramebuffers(1, &fbo); glDeleteTextures(1, &fbo_tex); if (fbo_depth) glDeleteRenderbuffers(1, &fbo_depth); fbo = fbo_tex = fbo_depth = 0; }
    fbo_w = w; fbo_h = h;
    glGenFramebuffers(1, &fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glGenTextures(1, &fbo_tex);
    glBindTexture(GL_TEXTURE_2D, fbo_tex);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, fbo_tex, 0);
    if (hw.depth) {
        glGenRenderbuffers(1, &fbo_depth);
        glBindRenderbuffer(GL_RENDERBUFFER, fbo_depth);
        glRenderbufferStorage(GL_RENDERBUFFER, hw.stencil ? GL_DEPTH24_STENCIL8 : GL_DEPTH_COMPONENT24, w, h);
        glFramebufferRenderbuffer(GL_FRAMEBUFFER, hw.stencil ? GL_DEPTH_STENCIL_ATTACHMENT : GL_DEPTH_ATTACHMENT, GL_RENDERBUFFER, fbo_depth);
    }
    if (glCheckFramebufferStatus(GL_FRAMEBUFFER) != GL_FRAMEBUFFER_COMPLETE) { say("[q64host] frame buffer %ux%u incomplete\n", w, h); return 0; }
    glClearColor(0, 0, 0, 1); glClear(GL_COLOR_BUFFER_BIT);
    glBindTexture(GL_TEXTURE_2D, 0);
    say("[q64host] frame buffer %ux%u\n", w, h);
    return 1;
}

static void RETRO_CALLCONV on_video(const void* data, unsigned w, unsigned h, size_t pitch)
{
    size_t need = (size_t)w * h * 4, row = (size_t)w * 4;
    unsigned y;
    (void)pitch;
    if (!data || !w || !h) return;                 /* a repeated frame: the last picture stays */
    if (data != RETRO_HW_FRAME_BUFFER_VALID) return;   /* (the core always draws with the GPU) */
    /* after rb_set_size the core still reports its first size but draws into the bottom left w x h of the frame
       buffer: take only that part */
    if (draw_w && draw_w < w) w = draw_w;
    if (draw_h && draw_h < h) h = draw_h;
    need = (size_t)w * h * 4; row = (size_t)w * 4;
    if (need > pic_cap) { free(pic); pic = malloc(need); pic_cap = pic ? need : 0; if (!pic) return; }
    glBindFramebuffer(GL_FRAMEBUFFER, fbo);
    glPixelStorei(GL_PACK_ALIGNMENT, 4);
    glReadPixels(0, 0, w, h, GL_RGBA, GL_UNSIGNED_BYTE, pic);
    /* GL's rows go bottom up */
    {
        uint8_t* tmp = malloc(row);
        if (tmp) {
            for (y = 0; y < h / 2; y++) {
                uint8_t* a = pic + y * row; uint8_t* b = pic + (h - 1 - y) * row;
                memcpy(tmp, a, row); memcpy(a, b, row); memcpy(b, tmp, row);
            }
            free(tmp);
        }
    }
    pic_w = w; pic_h = h; pic_new = 1;
}

/* ---- the sound: kept until the page takes it (stereo 16-bit) --------------------------------------------------- */
#define SND_CAP (48000 * 2)
static int16_t snd[SND_CAP * 2];
static size_t snd_n = 0;      /* frames kept */
static void RETRO_CALLCONV on_sample(int16_t l, int16_t r)
{
    if (snd_n >= SND_CAP) return;
    snd[snd_n * 2] = l; snd[snd_n * 2 + 1] = r; snd_n++;
}
static size_t RETRO_CALLCONV on_samples(const int16_t* d, size_t frames)
{
    size_t room = SND_CAP - snd_n, n = frames < room ? frames : room;
    memcpy(snd + snd_n * 2, d, n * 4);
    snd_n += n;
    return frames;
}

/* ---- the pad: EmulatorJS's simulate_input numbering (0-15 the RetroPad's buttons, 16-23 the sticks' halves, each
 * 0..0x7fff), answered the way its input driver (emulatorjs_input.c) answers, so the game reads the same values --- */
static int32_t held[4][24];
static void RETRO_CALLCONV on_poll(void) {}
static int16_t RETRO_CALLCONV on_input(unsigned port, unsigned device, unsigned index, unsigned id)
{
    if (port >= 4) return 0;
    switch (device) {
    case RETRO_DEVICE_JOYPAD:
        if (id == RETRO_DEVICE_ID_JOYPAD_MASK) {
            int16_t m = 0; unsigned i;
            for (i = 0; i < 16; i++) if (held[port][i]) m |= (int16_t)(1 << i);
            return m;
        }
        return id < 16 && held[port][id] ? 1 : 0;
    case RETRO_DEVICE_ANALOG: {
        /* (input_conv_analog_id_to_bind_id) left stick X: + 16, - 17; Y: + 18 (down), - 19 (up); right stick 20-23 */
        unsigned plus, minus;
        int16_t r = 0;
        if (index > 1 || id > 1) return 0;
        plus = 16 + index * 4 + id * 2; minus = plus + 1;
        if (held[port][plus]) r = (int16_t)held[port][plus];
        if (held[port][minus]) r = (int16_t)(r - held[port][minus]);
        return r;
    }
    default:
        return 0;
    }
}

/* ---- the core's questions ---------------------------------------------------------------------------------- */
static bool RETRO_CALLCONV rumble_set(unsigned port, enum retro_rumble_effect e, uint16_t s) { (void)port; (void)e; (void)s; return false; }
static uint64_t RETRO_CALLCONV cpu_features(void) { return 0; }
static retro_time_t RETRO_CALLCONV no_time(void) { return 0; }
static retro_perf_tick_t RETRO_CALLCONV no_counter(void) { return 0; }
static void RETRO_CALLCONV perf_nop(struct retro_perf_counter* c) { (void)c; }
static void RETRO_CALLCONV perf_log(void) {}

static bool RETRO_CALLCONV on_env(unsigned cmd, void* data)
{
    switch (cmd) {
    case RETRO_ENVIRONMENT_GET_LOG_INTERFACE: ((struct retro_log_callback*)data)->log = core_log; return true;
    case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY: *(const char**)data = sysdir; return true;
    case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY: *(const char**)data = savedir; return true;
    case RETRO_ENVIRONMENT_GET_CORE_OPTIONS_VERSION: *(unsigned*)data = 2; return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2: if (data) opts_v2(((const struct retro_core_options_v2*)data)->definitions); return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2_INTL: if (data) opts_v2(((const struct retro_core_options_v2_intl*)data)->us->definitions); return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS: opts_v1((const struct retro_core_option_definition*)data); return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_INTL: if (data) opts_v1(((const struct retro_core_options_intl*)data)->us); return true;
    case RETRO_ENVIRONMENT_SET_VARIABLES: opts_v0((const struct retro_variable*)data); return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_DISPLAY: return true;
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_UPDATE_DISPLAY_CALLBACK: return true;
    case RETRO_ENVIRONMENT_GET_VARIABLE: {
        struct retro_variable* v = (struct retro_variable*)data;
        int i = v && v->key ? opt_find(v->key) : -1;
        if (i < 0) { if (v) v->value = NULL; return false; }
        v->value = opts[i].set ? opts[i].set : opts[i].def;
        return v->value != NULL;
    }
    case RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE: *(bool*)data = false; return true;
    case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT: return *(const enum retro_pixel_format*)data == RETRO_PIXEL_FORMAT_XRGB8888
        || *(const enum retro_pixel_format*)data == RETRO_PIXEL_FORMAT_RGB565;
    case RETRO_ENVIRONMENT_SET_HW_RENDER: {
        struct retro_hw_render_callback* cb = (struct retro_hw_render_callback*)data;
        if (cb->context_type != RETRO_HW_CONTEXT_OPENGLES3 && cb->context_type != RETRO_HW_CONTEXT_OPENGLES_VERSION) {
            say("[q64host] the core wants GL context type %d (only GLES 3 here)\n", (int)cb->context_type);
            return false;
        }
        if (!egl_up()) return false;
        cb->get_current_framebuffer = hw_fbo;
        cb->get_proc_address = hw_proc;
        hw = *cb; hw_on = true;
        return true;
    }
    case RETRO_ENVIRONMENT_GET_RUMBLE_INTERFACE: ((struct retro_rumble_interface*)data)->set_rumble_state = rumble_set; return true;
    case RETRO_ENVIRONMENT_GET_PERF_INTERFACE: {
        struct retro_perf_callback* p = (struct retro_perf_callback*)data;
        p->get_time_usec = no_time; p->get_cpu_features = cpu_features; p->get_perf_counter = no_counter;
        p->perf_register = perf_nop; p->perf_start = perf_nop; p->perf_stop = perf_nop; p->perf_log = perf_log;
        return true;
    }
    case RETRO_ENVIRONMENT_GET_INPUT_BITMASKS: return true;
    case RETRO_ENVIRONMENT_GET_CAN_DUPE: *(bool*)data = true; return true;
    case RETRO_ENVIRONMENT_GET_AUDIO_VIDEO_ENABLE: if (data) *(int*)data = 3; return true;
    case RETRO_ENVIRONMENT_GET_LANGUAGE: *(unsigned*)data = RETRO_LANGUAGE_ENGLISH; return true;
    case RETRO_ENVIRONMENT_GET_JIT_CAPABLE: *(bool*)data = true; return true;
    case RETRO_ENVIRONMENT_SET_MESSAGE: say("[core message] %s\n", ((const struct retro_message*)data)->msg); return true;
    case RETRO_ENVIRONMENT_SET_PERFORMANCE_LEVEL:
    case RETRO_ENVIRONMENT_SET_INPUT_DESCRIPTORS:
    case RETRO_ENVIRONMENT_SET_CONTROLLER_INFO:
    case RETRO_ENVIRONMENT_SET_SUBSYSTEM_INFO:
    case RETRO_ENVIRONMENT_SET_MEMORY_MAPS:
    case RETRO_ENVIRONMENT_SET_SERIALIZATION_QUIRKS:
    case RETRO_ENVIRONMENT_SET_GEOMETRY:
    case RETRO_ENVIRONMENT_SET_SYSTEM_AV_INFO:
    case RETRO_ENVIRONMENT_SET_SUPPORT_NO_GAME:
        return true;
    default:
        return false;
    }
}

/* ---- what the page calls ------------------------------------------------------------------------------------ */
#define SYM(f, n) do { *(void**)&R.f = lib_sym(core, n); if (!R.f) { say("[q64host] the core has no %s\n", n); return -2; } } while (0)

/* load the core library and start it (dirs: the core's system folder and save folder; log: a file or NULL) */
static int running = 0;
Q64_API void q64_close(void);
Q64_API int q64_open(const char* core_path, const char* system_dir, const char* save_dir, const char* log_path)
{
    int i;
    if (log_path && *log_path && !logf_) { logf_ = fopen(log_path, "a"); if (logf_) { fseek(logf_, 0, SEEK_END); log_start = ftell(logf_); log_n = 0; } }
    /* a page that reloads in the same process opens again: the old core is stopped, and the page gives a fresh copy of
     * the core's file (a new instance: mupen64plus keeps its state in globals and can't start twice) */
    if (core) { q64_close(); core = NULL; }
    memset(&R, 0, sizeof(R));
    for (i = 0; i < nopts; i++) { free(opts[i].set); opts[i].set = NULL; }
    memset(&hw, 0, sizeof(hw)); hw_on = false;
    pic_w = pic_h = 0; draw_w = draw_h = 0; pic_new = 0; snd_n = 0;
    memset(held, 0, sizeof(held));
    if (system_dir) snprintf(sysdir, sizeof(sysdir), "%s", system_dir);
    if (save_dir) snprintf(savedir, sizeof(savedir), "%s", save_dir);
    core = lib_open(core_path);
    if (!core) {
#ifdef _WIN32
        say("[q64host] could not load %s (error %lu)\n", core_path, (unsigned long)GetLastError());
#else
        say("[q64host] could not load %s (%s)\n", core_path, dlerror());
#endif
        return -1;
    }
    SYM(init, "retro_init"); SYM(deinit, "retro_deinit"); SYM(set_environment, "retro_set_environment");
    SYM(set_video_refresh, "retro_set_video_refresh"); SYM(set_audio_sample, "retro_set_audio_sample");
    SYM(set_audio_sample_batch, "retro_set_audio_sample_batch"); SYM(set_input_poll, "retro_set_input_poll");
    SYM(set_input_state, "retro_set_input_state"); SYM(set_controller_port_device, "retro_set_controller_port_device");
    SYM(load_game, "retro_load_game"); SYM(unload_game, "retro_unload_game"); SYM(get_system_av_info, "retro_get_system_av_info");
    SYM(run, "retro_run"); SYM(serialize_size, "retro_serialize_size"); SYM(serialize, "retro_serialize");
    SYM(unserialize, "retro_unserialize"); SYM(get_memory_data, "retro_get_memory_data"); SYM(get_memory_size, "retro_get_memory_size");
    SYM(rb_init, "rb_init"); SYM(rb_save, "rb_save"); SYM(rb_load, "rb_load"); SYM(rb_set_resim, "rb_set_resim");
    SYM(rb_valid, "rb_valid"); SYM(rb_forget, "rb_forget"); SYM(rb_hash, "rb_hash"); SYM(rb_set_size, "rb_set_size");
    SYM(rb_mem_need, "rb_mem_need"); SYM(rb_use_mem, "rb_use_mem"); SYM(rb_mem_offset, "rb_mem_offset");
    R.set_environment(on_env);
    R.set_video_refresh(on_video);
    R.set_audio_sample(on_sample);
    R.set_audio_sample_batch(on_samples);
    R.set_input_poll(on_poll);
    R.set_input_state(on_input);
    /* retro_init (q64_load) comes once the page's memory block is there: the core takes its memory at init */
    say("[q64host] core loaded, %d options\n", nopts);
    return 1;
}

/* a core option for this run (before q64_load) */
Q64_API int q64_option(const char* key, const char* value)
{
    int i = opt_add(key);
    if (i < 0) return 0;
    free(opts[i].set); opts[i].set = value ? strdup(value) : NULL;
    return 1;
}

/* how big the block the core runs in must be */
Q64_API unsigned q64_mem_need(void) { return R.rb_mem_need ? R.rb_mem_need() : 0; }
/* where in that block RDRAM (0) and the cartridge (1) are */
Q64_API unsigned q64_mem_offset(unsigned region) { return R.rb_mem_offset ? R.rb_mem_offset(region) : 0; }

/* start the game: rom (a .z64), the page's memory block for the core, the save file (or NULL) */
Q64_API int q64_load(const char* name, const void* rom, unsigned rom_len, void* mem, unsigned mem_len, const void* srm, unsigned srm_len)
{
    struct retro_game_info gi;
    struct retro_system_av_info av;
    unsigned i;
    if (!core) return -1;
    R.rb_use_mem(mem, mem_len);
    R.init();
    memset(&gi, 0, sizeof(gi));
    gi.path = name; gi.data = rom; gi.size = rom_len; gi.meta = NULL;
    if (!R.load_game(&gi)) {
        const unsigned char* b = (const unsigned char*)rom;
        say("[q64host] the core could not load the game (%u bytes, %02x%02x%02x%02x)\n", rom_len,
            rom_len > 3 ? b[0] : 0, rom_len > 3 ? b[1] : 0, rom_len > 3 ? b[2] : 0, rom_len > 3 ? b[3] : 0);
        return -2;
    }
    running = 1;
    for (i = 0; i < 4; i++) R.set_controller_port_device(i, RETRO_DEVICE_JOYPAD);
    memset(&av, 0, sizeof(av));
    R.get_system_av_info(&av);
    say("[q64host] game in: %ux%u (max %ux%u), %.3f fps, sound %.0f Hz\n", av.geometry.base_width, av.geometry.base_height,
        av.geometry.max_width, av.geometry.max_height, av.timing.fps, av.timing.sample_rate);
    if (!hw_on) { say("[q64host] the core asked for no GPU context\n"); return -3; }
    if (!fbo_make(av.geometry.max_width ? av.geometry.max_width : 1920, av.geometry.max_height ? av.geometry.max_height : 1440)) return -4;
    if (hw.context_reset) hw.context_reset();
    if (srm && srm_len) {
        void* d = R.get_memory_data(RETRO_MEMORY_SAVE_RAM);
        size_t n = R.get_memory_size(RETRO_MEMORY_SAVE_RAM);
        if (d && n) memcpy(d, srm, srm_len < n ? srm_len : n);
    }
    return (int)(av.timing.sample_rate + 0.5);
}

Q64_API const char* q64_gl_info(void) { return gl_info; }
/* (tests) the GPU context alone, without a game: its description, or "" */
Q64_API const char* q64_gl_test(void) { return egl_up() ? gl_info : ""; }
/* the last picture's size: width << 16 | height (0 = none yet) */
Q64_API unsigned q64_picture_size(void) { return pic ? (pic_w << 16) | pic_h : 0; }

/* the pad for the next frames (EmulatorJS's numbering) */
Q64_API void q64_input(unsigned port, unsigned key, int value) { if (port < 4 && key < 24) held[port][key] = value; }

/* one frame; 1 = a new picture is ready */
Q64_API int q64_run(void)
{
    pic_new = 0;
    eglMakeCurrent(dpy, surf, surf, ctx);
    R.run();
    return pic_new;
}

/* the last picture into out (RGBA, cap bytes): returns width << 16 | height, or 0 */
Q64_API unsigned q64_picture(void* out, unsigned cap)
{
    size_t n = (size_t)pic_w * pic_h * 4;
    if (!pic || !n || n > cap) return 0;
    memcpy(out, pic, n);
    return (pic_w << 16) | pic_h;
}

/* the sound since the last call into out (stereo 16-bit, at most max frames): frames given */
Q64_API unsigned q64_sound(void* out, unsigned max)
{
    size_t n = snd_n < max ? snd_n : max;
    memcpy(out, snd, n * 4);
    if (n < snd_n) memmove(snd, snd + n * 2, (snd_n - n) * 4);
    snd_n -= n;
    return (unsigned)n;
}
Q64_API void q64_sound_drop(void) { snd_n = 0; }

/* snapshots in RetroArch's own format ("RASTATE", a MEM block, END), so the web's and the PC's are the same thing */
#define ALIGN8(x) (((x) + 7) & ~(size_t)7)
Q64_API unsigned q64_state_size(void) { size_t n = R.serialize_size ? R.serialize_size() : 0; return n ? (unsigned)(8 + 8 + ALIGN8(n) + 8) : 0; }
static void blk(uint8_t* o, const char* tag, size_t len) { memcpy(o, tag, 4); o[4] = len & 0xff; o[5] = (len >> 8) & 0xff; o[6] = (len >> 16) & 0xff; o[7] = (len >> 24) & 0xff; }
Q64_API unsigned q64_state_save(void* out, unsigned cap)
{
    size_t n = R.serialize_size(), total = 8 + 8 + ALIGN8(n) + 8;
    uint8_t* o = (uint8_t*)out;
    if (!n || total > cap) return 0;
    memset(o, 0, total);
    memcpy(o, "RASTATE", 7); o[7] = 1;
    blk(o + 8, "MEM ", n);
    if (!R.serialize(o + 16, n)) return 0;
    blk(o + 16 + ALIGN8(n), "END ", 0);
    return (unsigned)total;
}
Q64_API int q64_state_load(const void* in, unsigned len)
{
    const uint8_t* p = (const uint8_t*)in;
    const uint8_t* stop = p + len;
    if (len >= 8 && memcmp(p, "RASTATE", 7) == 0) {
        p += 8;
        while (p + 8 <= stop) {
            size_t bs = (size_t)p[4] | ((size_t)p[5] << 8) | ((size_t)p[6] << 16) | ((size_t)p[7] << 24);
            const uint8_t* m = p;
            p += 8;
            if (memcmp(m, "MEM ", 4) == 0) return R.unserialize(p, bs) ? 1 : 0;
            if (memcmp(m, "END ", 4) == 0) break;
            p += ALIGN8(bs);
        }
        return 0;
    }
    return R.unserialize(in, len) ? 1 : 0;   /* a core state without RetroArch's wrapper */
}

/* the save file (Controller Pak etc.) */
Q64_API unsigned q64_srm_size(void) { return R.get_memory_size ? (unsigned)R.get_memory_size(RETRO_MEMORY_SAVE_RAM) : 0; }
Q64_API unsigned q64_srm_read(void* out, unsigned cap)
{
    void* d = R.get_memory_data(RETRO_MEMORY_SAVE_RAM);
    size_t n = R.get_memory_size(RETRO_MEMORY_SAVE_RAM);
    if (!d || !n || n > cap) return 0;
    memcpy(out, d, n);
    return (unsigned)n;
}
Q64_API int q64_srm_write(const void* in, unsigned len)
{
    void* d = R.get_memory_data(RETRO_MEMORY_SAVE_RAM);
    size_t n = R.get_memory_size(RETRO_MEMORY_SAVE_RAM);
    if (!d || !n) return 0;
    memset(d, 0, n);
    memcpy(d, in, len < n ? len : n);
    return 1;
}

/* rollback: the core's own snapshots between two frames (rb.c) */
Q64_API int q64_rb_init(int n) { return R.rb_init(n); }
Q64_API int q64_rb_save(int k) { return R.rb_save(k); }
Q64_API int q64_rb_load(int k) { return R.rb_load(k); }
Q64_API void q64_rb_resim(int on) { R.rb_set_resim(on); }
Q64_API void q64_rb_forget(void) { R.rb_forget(); }
Q64_API uint32_t q64_rb_hash(int which) { return R.rb_hash(which); }
/* (dynamic resolution) draw at w x h from now on */
Q64_API int q64_set_size(int w, int h)
{
    eglMakeCurrent(dpy, surf, surf, ctx);
    if (!fbo_make((unsigned)w, (unsigned)h)) return 0;
    if (R.rb_set_size(w, h) != 1) return 0;
    draw_w = (unsigned)w; draw_h = (unsigned)h;
    return 1;
}

/* stop the game (before the page's memory block goes away: the page calls this when it unloads) */
Q64_API void q64_close(void)
{
    if (!core || !running) return;
    running = 0;
    if (ctx != EGL_NO_CONTEXT) eglMakeCurrent(dpy, surf, surf, ctx);
    if (hw_on && hw.context_destroy) hw.context_destroy();
    hw_on = false;
    R.unload_game();
    R.deinit();
    say("[q64host] stopped\n");
    if (logf_) { fclose(logf_); logf_ = NULL; }
}
