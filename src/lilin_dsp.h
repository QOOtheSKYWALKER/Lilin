// lilin_dsp.h — Lilin DSP core (unified player/extension, 2026-12-14)
#ifndef LILIN_DSP_H
#define LILIN_DSP_H
#include <stdint.h>
#include <stddef.h>
#define LILIN_INPUT_L   8192
#define LILIN_INPUT_R   8704
#define LILIN_OUTPUT_L  9216
#define LILIN_OUTPUT_R  9728
#define LILIN_BLOCK     128
uint8_t *lilin_memory(void);
float *lilin_input_l_ptr(void);
float *lilin_input_r_ptr(void);
float *lilin_output_l_ptr(void);
float *lilin_output_r_ptr(void);
void lilin_init(int32_t taps, int32_t oversample, float sampleRate);
void lilin_reset_state(void);
void lilin_process_simd(int32_t len, float expansionDepth, float exciteAmount);
void lilin_set_input_scale(float scale);
// AGC modes: 0=off, 1=standard, 2=leveling (core-owned since unification)
void lilin_set_agc_mode(int32_t mode);
void lilin_agc_reset(void);
void lilin_agc_guard(void);
void lilin_agc_set_sample_rate(float sr);
float lilin_agc_gain(void);
void sweep_setup(const float *zf, const float *W, float gs);
void deci_setup(int32_t len, float beta, float cutoff_ratio);
#endif
