// lilin_glue_v11.c — glue for the low-drive build (player v11).
// Same pinning as lilin_glue_v10.c (NTF zeros at DC: zf=10/10/10 Hz,
// W with W5=0.24, gain scale 1.0, decimation deci_setup(4096,
// beta=12, cutoff 23500/22050)), PLUS:
//   - Permanent modulator low-drive: post-AGC input scale 0.5 with
//     post-decimation makeup x1.8 (net -0.92 dB), mirroring
//     LilinMac v0.4.14. Root cause of the PCM click noise was
//     modulator overdrive, not decimation: at drive 1.0 the AGC
//     expansion pushes the modulator input past 1.0 and the 1-bit
//     loop saturates into clamp-engagement click pulses in the
//     bitstream itself (decimation_click_report.md, 2026-12-12).
//     Drive 0.5 cuts the HF click residue by ~29 dB. Makeup x2.0
//     was rejected (peaks worse than legacy); x1.8 keeps gated
//     peaks below 1.0.
//   - NaN/Inf hardening (mirrors LilinMac v0.4.14): non-finite
//     input samples are zeroed and any non-finite recursive AGC
//     state is reset to its power-on value instead of latching.
//     Finite samples/state pass through untouched.
#include "lilin_dsp.h"
#include <stdint.h>
#include <math.h>
void sweep_setup(const float *zf, const float *W, float gs);
void deci_setup(int32_t len, float beta, float cutoff_ratio);

#define PCM_DRIVE_SCALE 0.5f
#define PCM_MAKEUP_GAIN 1.8f

// State layout inside lilin_w5.c (STATE_ADDR and slot offsets).
#define V11_STATE_ADDR 16384
#define V11_CURPEAK_OFF 128
#define V11_LASTGAIN_OFF 144
#define V11_CURRMS_OFF 176

static float *state_f32(int off) {
    return (float *)(lilin_memory() + V11_STATE_ADDR + off);
}

static void sanitize_input(int32_t len) {
    float *inL = (float *)(lilin_memory() + LILIN_INPUT_L);
    float *inR = (float *)(lilin_memory() + LILIN_INPUT_R);
    for (int32_t i = 0; i < len; i++) {
        if (!isfinite(inL[i])) inL[i] = 0.0f;
        if (!isfinite(inR[i])) inR[i] = 0.0f;
    }
}

static void guard_recursive_state(void) {
    float *peak = state_f32(V11_CURPEAK_OFF);
    float *gain = state_f32(V11_LASTGAIN_OFF);
    float *rms = state_f32(V11_CURRMS_OFF);
    for (int c = 0; c < 2; c++) {
        if (!isfinite(peak[c])) peak[c] = 0.0f;
        if (!isfinite(gain[c])) gain[c] = 0.0f;
        if (!isfinite(rms[c])) rms[c] = 0.0f;
    }
}

__attribute__((export_name("init"))) void exp_init(int32_t t, int32_t o, float sr) {
    static const float zf[3] = {10.0f, 10.0f, 10.0f};
    static const float W[7] = {0.90f, 0.75f, 0.25f, 0.18f, 0.24f, 0.07f, 0.05f};
    sweep_setup(zf, W, 1.0f);
    deci_setup(4096, 12.0f, 23500.0f / 22050.0f);
    lilin_init(t, o, sr);
}
__attribute__((export_name("resetState"))) void exp_reset(void) { lilin_reset_state(); }
__attribute__((export_name("process_simd"))) void exp_process(int32_t len, float e, float x) {
    if (!isfinite(e)) e = 0.2f;
    if (!isfinite(x)) x = 0.10f;
    sanitize_input(len);
    guard_recursive_state();
    lilin_set_input_scale(PCM_DRIVE_SCALE);
    lilin_process_simd(len, e, x);
    lilin_set_input_scale(1.0f);
    float *outL = (float *)(lilin_memory() + LILIN_OUTPUT_L);
    float *outR = (float *)(lilin_memory() + LILIN_OUTPUT_R);
    for (int32_t i = 0; i < len; i++) {
        outL[i] *= PCM_MAKEUP_GAIN;
        outR[i] *= PCM_MAKEUP_GAIN;
    }
}
__attribute__((export_name("mem_base"))) int32_t exp_base(void) { return (int32_t)(uintptr_t)lilin_memory(); }
