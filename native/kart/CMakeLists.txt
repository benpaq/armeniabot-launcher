cmake_minimum_required(VERSION 3.20)
project(mkdd C CXX)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE RelWithDebInfo)
endif()

# GCN_PAGE_HOST (armeniabot PC app, 2026-12-14): the Windows build whose online side is the
# bot's own Mario Kart page, as in the browser: room requests, the race relay and the page's
# hooks go over a local line to the app (runtime/web/page_host.cpp), which hands them to the
# page in its window. Everything else (threads, drawing, sound, the disc) is the PC build's own.
option(GCN_PAGE_HOST "Online through the armeniabot app's page (MKDD_BRIDGE)" OFF)
if(GCN_PAGE_HOST)
  add_compile_definitions(GCN_PAGE_HOST=1)
endif()
# Everything that is not specific to Mario Kart: Double Dash!! lives in gcn-recomp (a
# submodule): the recompiler, the GameCube runtime, the renderer and the frontends. See its
# README.
add_subdirectory(gcn-recomp)
include(cmake/EOS.cmake)

find_package(Python3 REQUIRED COMPONENTS Interpreter)
# Local ISO builds have different paths and PE timestamps. Compare their source
# and compiler policy, rather than rejecting friends because EXE bytes differ.
file(GLOB_RECURSE MKDD_ID_INPUTS CONFIGURE_DEPENDS
  src/*.cpp src/*.h src/*.inc services/*.py analysis/*.txt analysis/*.yml recomp/*.txt cmake/*.cmake
  gcn-recomp/runtime/*.cpp gcn-recomp/runtime/*.h gcn-recomp/runtime/*.c gcn-recomp/runtime/*.inc
  gcn-recomp/third_party/libco/*.c gcn-recomp/third_party/libco/*.h
  gcn-recomp/recomp/*.py gcn-recomp/openxr/*.cpp gcn-recomp/openxr/*.h)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS
  ${MKDD_ID_INPUTS} tools/build_identity.py gcn-recomp/CMakeLists.txt)
string(TOUPPER "${CMAKE_BUILD_TYPE}" MKDD_BUILD_TYPE_UPPER)
set(MKDD_POLICY "${CMAKE_BINARY_DIR}/compatibility-policy.json")
# Escape flags as JSON, including user-supplied backslashes and quotes.
set(MKDD_POLICY_FLAGS "${CMAKE_C_FLAGS}|${CMAKE_CXX_FLAGS}|${CMAKE_C_FLAGS_${MKDD_BUILD_TYPE_UPPER}}|${CMAKE_CXX_FLAGS_${MKDD_BUILD_TYPE_UPPER}}")
string(REPLACE "\\" "\\\\" MKDD_POLICY_FLAGS "${MKDD_POLICY_FLAGS}")
string(REPLACE "\"" "\\\"" MKDD_POLICY_FLAGS "${MKDD_POLICY_FLAGS}")
string(REPLACE "\n" "\\n" MKDD_POLICY_FLAGS "${MKDD_POLICY_FLAGS}")
file(WRITE "${MKDD_POLICY}" "{\"c\":\"${CMAKE_C_COMPILER_ID}-${CMAKE_C_COMPILER_VERSION}\",\"cxx\":\"${CMAKE_CXX_COMPILER_ID}-${CMAKE_CXX_COMPILER_VERSION}\",\"platform\":\"${CMAKE_SYSTEM_NAME}\",\"bits\":\"${CMAKE_SIZEOF_VOID_P}\",\"build_type\":\"${CMAKE_BUILD_TYPE}\",\"flags\":\"${MKDD_POLICY_FLAGS}\",\"openxr\":\"${GCN_OPENXR}\",\"gl_es\":\"${GCN_GL_ES}\",\"checks\":\"${GCN_GUEST_CHECKS}\",\"trace\":\"${GCN_TRACE_CALLS}\"}\n")
execute_process(COMMAND "${Python3_EXECUTABLE}" "${CMAKE_SOURCE_DIR}/tools/build_identity.py"
  --root "${CMAKE_SOURCE_DIR}" --policy "${MKDD_POLICY}" --output "${CMAKE_BINARY_DIR}/identity"
  RESULT_VARIABLE MKDD_ID_RESULT OUTPUT_VARIABLE MKDD_BUILD_ID OUTPUT_STRIP_TRAILING_WHITESPACE)
if(NOT MKDD_ID_RESULT EQUAL 0)
  message(FATAL_ERROR "Could not generate the local-build compatibility identity")
endif()
# MKDD_COMPAT_ID: the room/race id this build answers to, in place of its own. The app's PC
# build races browser players whose builds come from the same kit (its source plus only the
# PC host's line), so it takes their id: the kit's browser build id (engines/kart/pins.json).
set(MKDD_COMPAT_ID "" CACHE STRING "Race compatibility id to use instead of this build's own (16 hex)")
if(MKDD_COMPAT_ID)
  if(NOT MKDD_COMPAT_ID MATCHES "^[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]$")
    message(FATAL_ERROR "MKDD_COMPAT_ID must be 16 lowercase hex digits")
  endif()
  message(STATUS "Own build id ${MKDD_BUILD_ID}; races as ${MKDD_COMPAT_ID}")
  set(MKDD_BUILD_ID ${MKDD_COMPAT_ID})
  file(WRITE "${CMAKE_BINARY_DIR}/identity/build_identity.h" "#pragma once\n#define MKDD_BUILD_ID \"${MKDD_COMPAT_ID}\"\n")
endif()
message(STATUS "Online build compatibility: ${MKDD_BUILD_ID}")

gcn_add_game(
  NAME mkdd
  TITLE "Mario Kart: Double Dash!!"
  LABEL "Project Tandem"
  DISC_ID GM4E01
  DOL_SHA1 e389e50357d4a5076ab3d38672204658f411123d
  SYMBOLS ${CMAKE_SOURCE_DIR}/analysis/symbols.txt
  TABLES ${CMAKE_SOURCE_DIR}/recomp
  FPS 60
  DEFAULT_AUDIO_VOLUME 25
  # The game's half of the headset and the motion rig: when to be in stereo, the world's
  # scale, what the eyes leave out, and the kart's motion (docs/dev/vr.md); and where its
  # sticks respond, for controls.txt (docs/dev/controls.md).
  SOURCES ${CMAKE_SOURCE_DIR}/src/race.cpp ${CMAKE_SOURCE_DIR}/src/vr_mkdd.cpp ${CMAKE_SOURCE_DIR}/src/motion.cpp
          ${CMAKE_SOURCE_DIR}/src/controls.cpp ${CMAKE_SOURCE_DIR}/src/widescreen.cpp
          ${CMAKE_SOURCE_DIR}/src/online_sync.cpp
          ${CMAKE_SOURCE_DIR}/src/rollback_probe.cpp
          ${CMAKE_SOURCE_DIR}/src/full_frame_probe.cpp
          ${CMAKE_SOURCE_DIR}/src/native_checkpoint.cpp
          ${CMAKE_SOURCE_DIR}/src/online_menu.cpp
          ${CMAKE_SOURCE_DIR}/src/online_tags.cpp
          ${CMAKE_SOURCE_DIR}/src/online_room.cpp
          ${CMAKE_SOURCE_DIR}/src/race_names.cpp
  # The headset app and its harness, on an Android build.
  ANDROID_PACKAGE com.ethannicholas.mkdd)

if(TARGET mkdd)
  target_include_directories(mkdd PRIVATE "${CMAKE_BINARY_DIR}/identity")
  if(WIN32)
    enable_language(RC)
    configure_file(src/project_tandem.rc.in "${CMAKE_BINARY_DIR}/project_tandem.rc" @ONLY)
    target_sources(mkdd PRIVATE "${CMAKE_BINARY_DIR}/project_tandem.rc")
    target_compile_definitions(mkdd PRIVATE GCN_APP_ICON_RESOURCE=1)
  endif()
endif()
if(TARGET mkdd AND EMSCRIPTEN)
  # In the browser there is no assets folder beside the game, so the online menu's own
  # interface art (made by the project, see ASSET-PROVENANCE.json; no disc data) goes inside
  # mkdd.wasm, where MKDD_MENU_ART and MKDD_MENU_KART_ASSET point (the page sets them). The
  # 17 MB high-resolution font stays out: the menu falls back to the standard one.
  set(MKDD_WEB_ART ${CMAKE_SOURCE_DIR}/distribution/assets)
  set(MKDD_WEB_ART_FILES classic/background.gctex classic/battle.gctex classic/driver.gctex
      classic/engine.gctex classic/hostjoin.gctex classic/lobby.gctex classic/mode.gctex
      classic/racing-font.bin classic/RacingSansOne-Regular.ttf menu-kart.gctex)
  foreach(f ${MKDD_WEB_ART_FILES})
    if(EXISTS "${MKDD_WEB_ART}/${f}")
      target_link_options(mkdd PRIVATE "--embed-file=${MKDD_WEB_ART}/${f}@/menu/${f}")
      set_property(TARGET mkdd APPEND PROPERTY LINK_DEPENDS "${MKDD_WEB_ART}/${f}")
    endif()
  endforeach()
endif()
if(TARGET mkdd_bench)
  target_include_directories(mkdd_bench PRIVATE "${CMAKE_BINARY_DIR}/identity")
endif()

if(WIN32)
  add_executable(mkdd_lan src/lan_main.cpp src/lan_runtime.cpp src/unified_runtime.cpp src/eos_bridge.cpp src/eos_local_http.cpp)
  target_compile_features(mkdd_lan PRIVATE cxx_std_17)
  target_link_libraries(mkdd_lan PRIVATE ws2_32 winhttp bcrypt)
  if(TARGET mkdd)
    target_link_libraries(mkdd PRIVATE winhttp)
  endif()
  if(TARGET mkdd_bench)
    target_link_libraries(mkdd_bench PRIVATE winhttp)
  endif()
  option(MKDD_ONLINE_TESTS "Build native room-protocol fixture" OFF)
  if(MKDD_ONLINE_TESTS)
    add_executable(peer_pings_test tests/peer_pings.cpp)
    target_include_directories(peer_pings_test PRIVATE src)
    target_compile_features(peer_pings_test PRIVATE cxx_std_17)
    add_executable(diagnostic_log_test tests/diagnostic_log.cpp)
    target_include_directories(diagnostic_log_test PRIVATE gcn-recomp/runtime)
    target_compile_features(diagnostic_log_test PRIVATE cxx_std_17)
    add_executable(eos_send_queue_test tests/eos_send_queue.cpp)
    target_include_directories(eos_send_queue_test PRIVATE src)
    target_compile_features(eos_send_queue_test PRIVATE cxx_std_17)
    add_executable(adaptive_input_delay_test tests/adaptive_input_delay.cpp)
    target_include_directories(adaptive_input_delay_test PRIVATE src)
    target_compile_features(adaptive_input_delay_test PRIVATE cxx_std_17)
    add_executable(eos_protocol_test tests/eos_protocol.cpp)
    target_include_directories(eos_protocol_test PRIVATE src)
    target_compile_features(eos_protocol_test PRIVATE cxx_std_17)
    add_executable(online_room_test tests/online_room.cpp src/online_room.cpp)
    target_include_directories(online_room_test PRIVATE src gcn-recomp/runtime)
    target_compile_features(online_room_test PRIVATE cxx_std_17)
    target_link_libraries(online_room_test PRIVATE winhttp)
  endif()
endif()
