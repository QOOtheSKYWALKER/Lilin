// lilin_glue_ext7.c — glue for the Chrome extension build v7.1.0.
// Same pinning as lilin_glue_v11.c (player v11): NTF zeros at DC
// (zf=10/10/10 Hz), W with W5=0.24, gain scale 1.0, decimation
// deci_setup(4096, beta=12, cutoff 23500/22050). DSP source is
// lilin_w5.c (5-stage, hard clamp, post-AGC input scale).
//
// Low-drive (v7.1.0, mirroring LilinMac v0.4.14 / player v11):
// permanent modulator drive 0.5 (post-AGC input scale) with
// post-decimation makeup x1.8 (net -0.92 dB). The PCM click
// noise was modulator overdrive, not decimation: at drive 1.0
// the AGC expansion pushes the modulator input past 1.0 and the
// 1-bit loop saturates into clamp-engagement click pulses in
// the bitstream itself (decimation_click_report.md). Drive 0.5
// cuts the HF click residue by ~29 dB. Applied around every AGC
// mode; detectors still see the unscaled input, so AGC /
// leveling character is unchanged.
//
// NaN/Inf hardening (v7.1.0, mirrors LilinMac v0.4.14):
// non-finite input samples are zeroed; any non-finite recursive
// state (standard-AGC trackers, shadow trackers, glue gain,
// leveling detector) resets to its power-on value instead of
// latching. Finite samples/state pass through untouched.
//
// AGC mode setter set_agc_mode(mode) (added in extension v5):
//   0 = off       true bypass of the AGC (gain exactly 1.0)
//   1 = standard  current AGC (expansionDepth passed by caller, 0.2)
//   2 = leveling  compressor-style leveling law (target RMS
//                 -14 dBFS, correction 0.85, gain -12..+8 dB,
//                 peak ceiling 0.89, silence gate -60 dBFS;
//                 see agc_curve_report.md /
//                 leveling_variants_report.md)
// set_agc_enabled(e) is kept as a wrapper (1 -> standard, 0 -> off).
//
// Implementation without touching the DSP source (beyond the
// input-scale hook):
//   - Standard mode calls lilin_process_simd directly
//     (bit-identical to player v11).
//   - Off / leveling scale the input block in the glue with a
//     per-sample smoothed gain, then preset the DSP state so its
//     internal gain is exactly 1. Shadow copies of the standard
//     AGC trackers are maintained from the UNSCALED input while
//     in off/leveling and written back on entering standard, so
//     mode switches are click-free and resume with the tracker
//     state standard mode would have had. (Details: git history
//     of lilin_glue_ext6.c.)
#include "lilin_dsp.h"
#include <stdint.h>
#include <string.h>
#include <math.h>

void sweep_setup(const float *zf, const float *W, float gs);
void deci_setup(int32_t len, float beta, float cutoff_ratio);

// State layout inside lilin_w5.c (STATE_ADDR and slot offsets).
#define EXT_STATE_ADDR 16384
#define EXT_CURPEAK_OFF 128
#define EXT_LASTGAIN_OFF 144
#define EXT_CURRMS_OFF 176

#define AGC_OFF 0
#define AGC_STANDARD 1
#define AGC_LEVELING 2

// Leveling parameters (agc_curve_report.md, leveling v1).
#define LEV_TARGET_DB (-14.0)
#define LEV_CORRECTION 0.85
#define LEV_GAIN_MIN_DB (-12.0)
#define LEV_GAIN_MAX_DB 8.0
#define LEV_CEILING 0.89
#define LEV_TAU_ATTACK 1.5
#define LEV_TAU_RELEASE 4.0
#define LEV_TAU_PEAK_RELEASE 2.0
#define LEV_GATE_DB (-60.0)

#define PCM_DRIVE_SCALE 0.5f
#define PCM_MAKEUP_GAIN 1.8f

static int g_mode = AGC_STANDARD;
static float g_sample_rate = 44100.0f;

// Glue applied gain (off glide / leveling), stereo-linked.
static double g_gain = 1.0;
// Leveling detector state.
static int g_lev_acquired = 0;
static double g_lev_level_db = 0.0;
static double g_lev_peak = 0.0;
static double g_lev_target = 1.0;
// Shadow standard-AGC trackers, maintained while not in standard.
static int g_shadow_valid = 0;
static float g_shadow_peak[2];
static float g_shadow_rms[2];

static float *state_f32(int off) {
    return (float *)(lilin_memory() + EXT_STATE_ADDR + off);
}

static void snapshot_shadow(void) {
    float *peak = state_f32(EXT_CURPEAK_OFF);
    float *rms = state_f32(EXT_CURRMS_OFF);
    g_shadow_peak[0] = peak[0]; g_shadow_peak[1] = peak[1];
    g_shadow_rms[0] = rms[0]; g_shadow_rms[1] = rms[1];
    g_shadow_valid = 1;
}

static void restore_shadow(void) {
    if (!g_shadow_valid) return;
    float *peak = state_f32(EXT_CURPEAK_OFF);
    float *rms = state_f32(EXT_CURRMS_OFF);
    peak[0] = g_shadow_peak[0]; peak[1] = g_shadow_peak[1];
    rms[0] = g_shadow_rms[0]; rms[1] = g_shadow_rms[1];
}

// Current applied gain, for click-free mode transitions.
static double current_applied_gain(void) {
    if (g_mode == AGC_STANDARD) {
        float *gain = state_f32(EXT_LASTGAIN_OFF);
        return 0.5 * ((double)gain[0] + (double)gain[1]);
    }
    return g_gain;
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
    float *peak = state_f32(EXT_CURPEAK_OFF);
    float *gain = state_f32(EXT_LASTGAIN_OFF);
    float *rms = state_f32(EXT_CURRMS_OFF);
    for (int c = 0; c < 2; c++) {
        if (!isfinite(peak[c])) peak[c] = 0.0f;
        if (!isfinite(gain[c])) gain[c] = 0.0f;
        if (!isfinite(rms[c])) rms[c] = 0.0f;
        if (!isfinite(g_shadow_peak[c])) g_shadow_peak[c] = 0.0f;
        if (!isfinite(g_shadow_rms[c])) g_shadow_rms[c] = 0.0f;
    }
    if (!isfinite(g_gain)) g_gain = 1.0;
    if (!isfinite(g_lev_level_db) || !isfinite(g_lev_peak) ||
        !isfinite(g_lev_target)) {
        g_lev_acquired = 0;
        g_lev_level_db = 0.0;
        g_lev_peak = 0.0;
        g_lev_target = 1.0;
    }
}

__attribute__((export_name("init")))
void exp_init(int32_t t, int32_t o, float sr) {
    static const float zf[3] = {10.0f, 10.0f, 10.0f};
    static const float W[7] = {0.90f, 0.75f, 0.25f, 0.18f, 0.24f, 0.07f, 0.05f};
    sweep_setup(zf, W, 1.0f);
    deci_setup(4096, 12.0f, 23500.0f / 22050.0f);
    lilin_init(t, o, sr);
    if (sr > 0.0f) g_sample_rate = sr;
    g_shadow_valid = 0;
    g_lev_acquired = 0;
    g_lev_peak = 0.0;
    g_lev_target = 1.0;
    g_gain = 1.0;
}

__attribute__((export_name("resetState")))
void exp_reset(void) {
    lilin_reset_state();
    g_shadow_valid = 0;
    g_lev_acquired = 0;
    g_lev_peak = 0.0;
    g_lev_target = 1.0;
    g_gain = 1.0;
}

__attribute__((export_name("set_agc_mode")))
void exp_set_agc_mode(int32_t mode) {
    if (mode < AGC_OFF) mode = AGC_OFF;
    if (mode > AGC_LEVELING) mode = AGC_LEVELING;
    if (mode == g_mode) return;
    double applied = current_applied_gain();
    if (g_mode == AGC_STANDARD) snapshot_shadow();
    if (mode == AGC_STANDARD) {
        restore_shadow();
        float *gain = state_f32(EXT_LASTGAIN_OFF);
        gain[0] = (float)applied; gain[1] = (float)applied;
        gain[2] = 0.0f; gain[3] = 0.0f;
    } else {
        // Continue the applied gain from where it is; the 0.005
        // smoothing glides it to the new mode's target.
        g_gain = applied;
    }
    g_mode = mode;
}

__attribute__((export_name("set_agc_enabled")))
void exp_set_agc(int32_t enabled) {
    exp_set_agc_mode(enabled ? AGC_STANDARD : AGC_OFF);
}

// Telemetry helper: current glue/standard applied gain (linear).
__attribute__((export_name("agc_gain")))
float exp_agc_gain(void) {
    return (float)current_applied_gain();
}

static void process_internal(int32_t len, float expansionDepth, float exciteAmount) {
    if (g_mode == AGC_STANDARD) {
        lilin_process_simd(len, expansionDepth, exciteAmount);
        return;
    }

    float *inL = (float *)(lilin_memory() + LILIN_INPUT_L);
    float *inR = (float *)(lilin_memory() + LILIN_INPUT_R);

    // Block statistics from the UNSCALED input.
    double accL = 0.0, accR = 0.0;
    float peakL = 0.0f, peakR = 0.0f;
    for (int32_t i = 0; i < len; i++) {
        float l = inL[i], r = inR[i];
        accL += (double)l * (double)l;
        accR += (double)r * (double)r;
        float al = fabsf(l), ar = fabsf(r);
        if (al > peakL) peakL = al;
        if (ar > peakR) peakR = ar;
    }
    float blockPeak[2] = {peakL, peakR};
    float blockRms[2] = {
        (float)sqrt(accL / (double)len),
        (float)sqrt(accR / (double)len)
    };

    // Maintain shadow standard trackers (exact DSP update rules).
    if (!g_shadow_valid) snapshot_shadow();
    for (int c = 0; c < 2; c++) {
        float prel = g_shadow_peak[c] +
            (blockPeak[c] - g_shadow_peak[c]) * 0.0001f;
        g_shadow_peak[c] = blockPeak[c] > prel ? blockPeak[c] : prel;
        float rrel = g_shadow_rms[c] +
            (blockRms[c] - g_shadow_rms[c]) * 0.00005f;
        g_shadow_rms[c] = blockRms[c] > rrel ? blockRms[c] : rrel;
    }

    // Target gain for this block.
    double target;
    if (g_mode == AGC_OFF) {
        target = 1.0;
    } else {
        // Stereo-linked leveling detector (harness law, verbatim).
        double linkedRms = sqrt((accL + accR) / (2.0 * (double)len));
        double linkedPeak = peakL > peakR ? (double)peakL : (double)peakR;
        double levelDb = 20.0 * log10(linkedRms > 1e-30 ? linkedRms : 1e-30);
        if (levelDb >= LEV_GATE_DB) {
            double dt = (double)len / (double)g_sample_rate;
            if (!g_lev_acquired) {
                g_lev_level_db = levelDb;
                g_lev_acquired = 1;
            } else {
                double tau = levelDb > g_lev_level_db
                    ? LEV_TAU_ATTACK : LEV_TAU_RELEASE;
                double alpha = 1.0 - exp(-dt / tau);
                g_lev_level_db += (levelDb - g_lev_level_db) * alpha;
            }
            if (linkedPeak >= g_lev_peak) {
                g_lev_peak = linkedPeak;
            } else {
                double alpha = 1.0 - exp(-dt / LEV_TAU_PEAK_RELEASE);
                g_lev_peak += (linkedPeak - g_lev_peak) * alpha;
            }
            double gainDb = LEV_CORRECTION * (LEV_TARGET_DB - g_lev_level_db);
            if (gainDb > LEV_GAIN_MAX_DB) gainDb = LEV_GAIN_MAX_DB;
            if (gainDb < LEV_GAIN_MIN_DB) gainDb = LEV_GAIN_MIN_DB;
            double peakRef = g_lev_peak > 1e-30 ? g_lev_peak : 1e-30;
            double ceilingDb = 20.0 * log10(LEV_CEILING / peakRef);
            if (ceilingDb < gainDb) gainDb = ceilingDb;
            g_lev_target = pow(10.0, gainDb / 20.0);
        }
        // Below the silence gate: hold prior target (unity pre-acquire).
        target = g_lev_target;
    }

    // Per-sample smoothed input scaling (0.005 one-pole, same
    // sequence as the DSP's applied-gain smoothing). In off mode,
    // once the glide reaches unity, scaling stops entirely and the
    // bypass is exact.
    if (!(g_mode == AGC_OFF && g_gain == 1.0)) {
        for (int32_t i = 0; i < len; i++) {
            g_gain += (target - g_gain) * 0.005;
            float g = (float)g_gain;
            inL[i] *= g;
            inR[i] *= g;
        }
        if (g_mode == AGC_OFF && fabs(g_gain - 1.0) < 1e-6) g_gain = 1.0;
    }

    // Preset DSP state so its internal gain is exactly 1.
    float *rms = state_f32(EXT_CURRMS_OFF);
    float *gain = state_f32(EXT_LASTGAIN_OFF);
    rms[0] = 10.0f; rms[1] = 10.0f; rms[2] = 0.0f; rms[3] = 0.0f;
    gain[0] = 1.0f; gain[1] = 1.0f; gain[2] = 0.0f; gain[3] = 0.0f;
    lilin_process_simd(len, 0.0f, exciteAmount);
}

__attribute__((export_name("process_simd")))
void exp_process(int32_t len, float expansionDepth, float exciteAmount) {
    if (!isfinite(expansionDepth)) expansionDepth = 0.2f;
    if (!isfinite(exciteAmount)) exciteAmount = 0.10f;
    sanitize_input(len);
    guard_recursive_state();
    lilin_set_input_scale(PCM_DRIVE_SCALE);
    process_internal(len, expansionDepth, exciteAmount);
    lilin_set_input_scale(1.0f);
    float *outL = (float *)(lilin_memory() + LILIN_OUTPUT_L);
    float *outR = (float *)(lilin_memory() + LILIN_OUTPUT_R);
    for (int32_t i = 0; i < len; i++) {
        outL[i] *= PCM_MAKEUP_GAIN;
        outR[i] *= PCM_MAKEUP_GAIN;
    }
}

__attribute__((export_name("mem_base")))
int32_t exp_base(void) { return (int32_t)(uintptr_t)lilin_memory(); }
