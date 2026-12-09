# Web: a small C++ stand-in for nod that reads plain GameCube images.
if (NOT TARGET nod::nod)
  get_filename_component(_nodweb "${CMAKE_CURRENT_LIST_DIR}/../../nod" ABSOLUTE)
  add_library(nod_web STATIC "${_nodweb}/nod_web.cpp")
  target_include_directories(nod_web PUBLIC "${_nodweb}")
  set_target_properties(nod_web PROPERTIES CXX_STANDARD 20)
  add_library(nod::nod ALIAS nod_web)
endif ()
set(nod_FOUND TRUE)
