// A stand-in for the game's recompiled code (no game in it): the symbols the runtime library takes from the
// recompiler's output, so CI can prove on a Windows machine that the app's compiler and the library link into a
// program that starts (scripts/sims2-smoke.js; Sims2.exe --version)
#include "cpu/x86_ops.h"

const uint32_t X86CodeBase = 0x11000u;
const uint32_t X86CodeEnd = 0x11000u;
const uint32_t X86EntryPoint = 0x11000u;
const X86FuncMapping X86FuncMappings[] = {{0, nullptr}};
const uint32_t X86Continuations[] = {0};
