// Discord names and profile pictures over the other players' karts in an online race
// (browser build only; elsewhere these do nothing). See race_names.cpp.
#pragma once
#include "gx/render.h"
#include <cstdint>
#include <string>
#include <vector>

namespace mkdd {
// Each published race frame, on the guest thread: where the other karts' heads are.
void race_names_guest_tick();
// From the renderer's frame hook: the frame's main projection and the picture's aspect.
void race_names_frame(const gx::Batch& b, float picture_aspect);
// An animated Discord picture the page wrote (/avatars/<id>.anim, "RGA2"): 64x64 RGBA
// frames and each one's time in ms. False when there is none (a still picture).
bool avatar_frames(const std::string& id, std::vector<std::vector<uint32_t>>& frames, std::vector<uint32_t>& ms);
// Which of those frames shows now.
size_t avatar_frame_now(const std::vector<uint32_t>& ms);
// The race loaded a 2D picture (online_tags.cpp's loader hook, Race2D archive): when it
// is the face of a character a player rides with (timg/mario.bti ...), that player's
// Discord picture is drawn instead, on the minimap and in the standings. Drawing only:
// the game's own memory stays the same on every computer.
void race_face_loaded(const std::string& path, uint32_t resource);
// The map's marker for a player's kart (online_tags.cpp composes it, RGBA8 pixels at
// `data`): that player's Discord picture is drawn there too.
void race_marker_composed(unsigned kart, uint32_t data, unsigned width, unsigned height);
}  // namespace mkdd
