#pragma once
union SDL_Event;
struct SDL_Window;
bool desktop_settings_init(SDL_Window* window,void* gl_context);
// Returns true for settings-owned input events. Window/device events still pass.
bool desktop_settings_event(const SDL_Event& event);
void desktop_settings_update();
bool desktop_settings_open();
void desktop_settings_show();
void desktop_settings_toggle_fullscreen();
void desktop_settings_draw();
void desktop_settings_shutdown();
// A game's own marks over the picture (names over karts, say), drawn with ImGui's
// foreground list every frame the hook says it has something: `active` is asked before
// the frame starts (it may load fonts then), `draw` inside it, with the window's size.
void desktop_settings_set_overlay(bool (*active)(), void (*draw)(float width, float height));
