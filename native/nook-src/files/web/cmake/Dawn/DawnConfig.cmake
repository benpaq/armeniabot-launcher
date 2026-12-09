# Web: Dawn's webgpu.h on the browser's WebGPU (emdawnwebgpu port).
if (NOT TARGET dawn::webgpu_dawn)
  set(_emd "${EMDAWNWEBGPU_PORT}")
  add_library(dawn::webgpu_dawn INTERFACE IMPORTED GLOBAL)
  set_target_properties(dawn::webgpu_dawn PROPERTIES
    INTERFACE_COMPILE_OPTIONS "--use-port=${_emd}"
    INTERFACE_LINK_OPTIONS "--use-port=${_emd}"
    INTERFACE_INCLUDE_DIRECTORIES "${CMAKE_CURRENT_LIST_DIR}/../../compat")
  add_library(dawn::dawncpp_headers INTERFACE IMPORTED GLOBAL)
  set_target_properties(dawn::dawncpp_headers PROPERTIES INTERFACE_COMPILE_OPTIONS "--use-port=${_emd}")
endif ()
set(Dawn_FOUND TRUE)
