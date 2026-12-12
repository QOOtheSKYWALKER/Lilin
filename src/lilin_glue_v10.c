// lilin_glue_v10.c — glue for the W5=0.24 build (player v10).
// Like lilin_glue_dc.c (NTF zeros pinned to DC: zf=10/10/10 Hz, W with W5=0.24,
// gain scale 1.0), PLUS the decimation parameter pin that defines V3:
// deci_setup(4096, beta=12, cutoff 23500/22050) before init.
// (lilin_prec3.c's built-in defaults are beta=10 / 23000 Hz; the precision
// battery measured V3 with the deci_harness passing 4096/12.0/23500, so the
// pin must be applied here for the Wasm to be the same engine.)
#include "lilin_dsp.h"
#include <stdint.h>
void sweep_setup(const float *zf, const float *W, float gs);
void deci_setup(int32_t len, float beta, float cutoff_ratio);
__attribute__((export_name("init"))) void exp_init(int32_t t, int32_t o, float sr) {
    static const float zf[3] = {10.0f, 10.0f, 10.0f};
    static const float W[7] = {0.90f, 0.75f, 0.25f, 0.18f, 0.24f, 0.07f, 0.05f};
    sweep_setup(zf, W, 1.0f);
    deci_setup(4096, 12.0f, 23500.0f / 22050.0f);
    lilin_init(t, o, sr);
}
__attribute__((export_name("resetState"))) void exp_reset(void) { lilin_reset_state(); }
__attribute__((export_name("process_simd"))) void exp_process(int32_t len, float e, float x) { lilin_process_simd(len, e, x); }
__attribute__((export_name("mem_base"))) int32_t exp_base(void) { return (int32_t)(uintptr_t)lilin_memory(); }
