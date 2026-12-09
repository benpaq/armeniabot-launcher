# Browser build (Discord Activity). See web/README.md.
target_sources(acgc PRIVATE ${CMAKE_CURRENT_LIST_DIR}/src/web_host.cpp ${CMAKE_CURRENT_LIST_DIR}/src/web_town.c)
set_source_files_properties(${CMAKE_CURRENT_LIST_DIR}/src/web_town.c PROPERTIES COMPILE_OPTIONS "${DECOMP_WARN_FLAGS}")
target_include_directories(acgc PRIVATE ${CMAKE_CURRENT_LIST_DIR}/src)
set_target_properties(acgc PROPERTIES OUTPUT_NAME "nookery" SUFFIX ".js")
target_link_options(acgc PRIVATE
    -sJSPI
    --profiling-funcs
    -sEMULATE_FUNCTION_POINTER_CASTS=1
    "-sBINARYEN_EXTRA_PASSES=--pass-arg=max-func-params@40"
    # Binaryen's post-emscripten pass mis-rewrites calls once fpcast-emu has run, so the
    # link stops at -O1 (fpcast-emu only) and the optimizer runs below without it.
    -O1
    -sJSPI_EXPORTS=['main','web_coro_entry']
    -sALLOW_MEMORY_GROWTH=1
    -sINITIAL_MEMORY=512MB
    -sMAXIMUM_MEMORY=2GB
    -sSTACK_SIZE=4MB
    -sEXIT_RUNTIME=0
    -sMODULARIZE=1
    -sEXPORT_NAME=createNookery
    -sENVIRONMENT=web
    -sFORCE_FILESYSTEM=1
    -sEXPORTED_RUNTIME_METHODS=['FS','callMain','HEAPU8','UTF8ToString','stringToNewUTF8']
    -sEXPORTED_FUNCTIONS=['_main','_malloc','_free','_web_resize','_web_town_remerge','_web_set_volume','_web_get_volume','_web_set_clock']
    -lidbfs.js
    --js-library=${CMAKE_CURRENT_LIST_DIR}/src/web_host.js
    "--preload-file=${PC_ROOT}/res@/res"
)

# The decomp casts function pointers freely (none_proc1 as every kind of proc), which wasm
# traps on; EMULATE_FUNCTION_POINTER_CASTS above makes those calls work.
find_program(NOOK_WASM_OPT wasm-opt HINTS "$ENV{EMSDK}/upstream/bin" REQUIRED)
add_custom_command(TARGET acgc POST_BUILD
    COMMAND ${NOOK_WASM_OPT} -O3 -g --low-memory-unused --zero-filled-memory
            --enable-bulk-memory --enable-bulk-memory-opt --enable-call-indirect-overlong
            --enable-multivalue --enable-mutable-globals --enable-nontrapping-float-to-int
            --enable-reference-types --enable-sign-ext
            $<TARGET_FILE_DIR:acgc>/nookery.wasm -o $<TARGET_FILE_DIR:acgc>/nookery.wasm
    COMMENT "Optimizing nookery.wasm"
    VERBATIM)
