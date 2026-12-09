# Changes to third-party sources for the web build

- imgui v1.91.9b-docking, backends/imgui_impl_wgpu.cpp: allow IMGUI_IMPL_WEBGPU_BACKEND_DAWN under
  Emscripten (emdawnwebgpu is Dawn's API), i.e. the emscripten `#error` only rejects the WGPU backend.
