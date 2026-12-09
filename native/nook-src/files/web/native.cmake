# armeniabot Activities app build (Windows): the game with armeniabot's shared town, its link going to the app over
# a local line (native_link.cpp) instead of the browser page (web_host.js). See web/README-native.md.
target_sources(acgc PRIVATE ${CMAKE_CURRENT_LIST_DIR}/src/native_link.cpp ${CMAKE_CURRENT_LIST_DIR}/src/web_town.c)
set_source_files_properties(${CMAKE_CURRENT_LIST_DIR}/src/web_town.c PROPERTIES COMPILE_OPTIONS "${DECOMP_WARN_FLAGS}")
target_include_directories(acgc PRIVATE ${CMAKE_CURRENT_LIST_DIR}/src)
if (WIN32)
    target_link_libraries(acgc PRIVATE ws2_32)
endif ()
