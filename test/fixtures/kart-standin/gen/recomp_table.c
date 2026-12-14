#include "recomp_funcs.h"

const RecompFunc g_recomp_funcs[] = {
	{0x80004000u, fn_80004000, "guest_boot"},
	{0x80005000u, fn_80005000, "guest_resched"},
	{0x80006000u, fn_80006000, "guest_main"},
	{0x80007000u, fn_80007000, "guest_worker"},
	{0x80008000u, fn_80008000, "guest_work"},
	{0x80009000u, fn_80009000, "guest_audio"},
	{0x8000A000u, fn_8000A000, "guest_exit"},
	{0x80010000u, fn_80010000, "guest_dec"},
	{0x800E7998u, fn_800E7998, "OSSaveContext"},
	{0x800E8000u, fn_800E8000, "OSLoadContext"},
};
const uint32_t g_recomp_func_count = 10;
const uint32_t g_recomp_code_base = 0x80003100u;
const uint32_t g_recomp_code_end = 0x80100000u;
const RecompModule g_recomp_modules[] = {{0, 0, 0, 0, 0, 0}};
const uint32_t g_recomp_module_count = 0;
const RecompRel g_recomp_rels[] = {{0, 0, 0, {{0, 0, 0, 0}}}};
const uint32_t g_recomp_rel_count = 0;
