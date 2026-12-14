#pragma once
#include "recomp.h"

void orig_OSSaveContext(CPU* c);
void hle_OSSaveContext(CPU* c);
void orig_OSLoadContext(CPU* c);
void hle_OSLoadContext(CPU* c);
void orig_OSReport(CPU* c);
void hle_OSReport(CPU* c);
void orig_OSPanic(CPU* c);
void hle_OSPanic(CPU* c);
void orig_getPerspAspect__6SystemFv(CPU* c);
void hle_getPerspAspect__6SystemFv(CPU* c);
void orig_getPerspAspectDiv2__6SystemFv(CPU* c);
void hle_getPerspAspectDiv2__6SystemFv(CPU* c);
void orig_getPerspAspectDiv4__6SystemFv(CPU* c);
void hle_getPerspAspectDiv4__6SystemFv(CPU* c);
void orig_processKartPad__6PadMgrFv(CPU* c);
void hle_processKartPad__6PadMgrFv(CPU* c);
void orig_fn_801DC2AC(CPU* c);
void hle_fn_801DC2AC(CPU* c);
void orig_call__7RaceAppFv(CPU* c);
void hle_call__7RaceAppFv(CPU* c);
void orig_loadCourseData__6ResMgrF9ECourseIDQ26ResMgr11CourseOrder(CPU* c);
void hle_loadCourseData__6ResMgrF9ECourseIDQ26ResMgr11CourseOrder(CPU* c);
void orig_fn_801781D8(CPU* c);
void hle_fn_801781D8(CPU* c);
void orig_calc__7LogoAppFv(CPU* c);
void hle_calc__7LogoAppFv(CPU* c);
void orig_calc__8MovieAppFv(CPU* c);
void hle_calc__8MovieAppFv(CPU* c);
void orig_fn_8015394C(CPU* c);
void hle_fn_8015394C(CPU* c);
void orig_fn_8012D88C(CPU* c);
void hle_fn_8012D88C(CPU* c);
void orig_fn_8012DCC4(CPU* c);
void hle_fn_8012DCC4(CPU* c);
void orig_calc__11SequenceAppFv(CPU* c);
void hle_calc__11SequenceAppFv(CPU* c);
void orig_draw__11SequenceAppFv(CPU* c);
void hle_draw__11SequenceAppFv(CPU* c);
void orig_fn_80162AE4(CPU* c);
void hle_fn_80162AE4(CPU* c);
void orig_fn_801CF5E4(CPU* c);
void hle_fn_801CF5E4(CPU* c);
void orig_fn_8013FCE4(CPU* c);
void hle_fn_8013FCE4(CPU* c);
void orig_fn_801400CC(CPU* c);
void hle_fn_801400CC(CPU* c);
void orig_fn_801401C8(CPU* c);
void hle_fn_801401C8(CPU* c);
void orig_fn_8019FE64(CPU* c);
void hle_fn_8019FE64(CPU* c);
void orig_call__11SequenceAppFQ25Scene9SceneType(CPU* c);
void hle_call__11SequenceAppFQ25Scene9SceneType(CPU* c);
void orig_loadSlotData__14ItemShuffleMgrFv(CPU* c);
void hle_loadSlotData__14ItemShuffleMgrFv(CPU* c);
void orig_setAllDynamicRate__14ItemShuffleMgrFv(CPU* c);
void hle_setAllDynamicRate__14ItemShuffleMgrFv(CPU* c);
void orig_fn_80225F20(CPU* c);
void hle_fn_80225F20(CPU* c);
void orig_fn_801CD92C(CPU* c);
void hle_fn_801CD92C(CPU* c);
void orig_draw__7RaceAppFv(CPU* c);
void hle_draw__7RaceAppFv(CPU* c);
void orig_fn_80126804(CPU* c);
void hle_fn_80126804(CPU* c);
void orig_fn_80015F40(CPU* c);
void hle_fn_80015F40(CPU* c);
void orig_fn_80162CC0(CPU* c);
void hle_fn_80162CC0(CPU* c);
void orig___ct__7GameAppFUlPCcPv(CPU* c);
void hle___ct__7GameAppFUlPCcPv(CPU* c);
void fn_800155A8(CPU* c);
void fn_800157A8(CPU* c);
void fn_8002E484(CPU* c);
void fn_8002EB74(CPU* c);
void fn_80030F4C(CPU* c);
void fn_80036AA0(CPU* c);
void fn_800BC100(CPU* c);
void fn_800BCA18(CPU* c);
void fn_800BCA50(CPU* c);
void fn_800BD5D8(CPU* c);
void fn_800BDEC4(CPU* c);
void fn_800BE0E4(CPU* c);
void fn_800BF040(CPU* c);
void fn_800BF07C(CPU* c);
void fn_800C0658(CPU* c);
void fn_800C0BF8(CPU* c);
void fn_800C0D94(CPU* c);
void fn_800C1104(CPU* c);
void fn_800C11B0(CPU* c);
void fn_800EB1B8(CPU* c);
void fn_800EB1F8(CPU* c);
void fn_80114AA8(CPU* c);
void fn_80115E74(CPU* c);
void fn_8012E304(CPU* c);
void fn_8013FB04(CPU* c);
void fn_80164E0C(CPU* c);
void fn_80186A84(CPU* c);
void fn_8018706C(CPU* c);
void fn_8018C408(CPU* c);
void fn_8018C904(CPU* c);
void fn_801B0C10(CPU* c);
void fn_801CEBFC(CPU* c);
void fn_801CEE1C(CPU* c);
void fn_801CF5E4(CPU* c);
void fn_801D1410(CPU* c);
void fn_801D9378(CPU* c);
void fn_801D9494(CPU* c);
void fn_801E7154(CPU* c);
void fn_801E71D8(CPU* c);
void fn_801E7240(CPU* c);
void fn_801E73D0(CPU* c);
void fn_801E74BC(CPU* c);
void fn_80209120(CPU* c);
void fn_80004000(CPU* c); /* guest_boot */
void fn_80005000(CPU* c); /* guest_resched */
void fn_80006000(CPU* c); /* guest_main */
void fn_80007000(CPU* c); /* guest_worker */
void fn_80008000(CPU* c); /* guest_work */
void fn_80009000(CPU* c); /* guest_audio */
void fn_8000A000(CPU* c); /* guest_exit */
void fn_80010000(CPU* c); /* guest_dec */
void fn_800E7998(CPU* c); /* OSSaveContext */
void fn_800E8000(CPU* c); /* OSLoadContext */
