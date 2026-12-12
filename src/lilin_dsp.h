// lilin_dsp.h — Lilin DSP core, ported from processor.ts (AssemblyScript)
// Same memory layout and entry points as the Wasm module:
//   init(taps, oversample, sampleRate), resetState(),
//   process_simd(len, expansionDepth, exciteAmount)
// Input/output buffers live at the same fixed offsets in lilin_memory().
#ifndef LILIN_DSP_H
#define LILIN_DSP_H

#include <stdint.h>
#include <stddef.h>

#define LILIN_INPUT_L   8192
#define LILIN_INPUT_R   8704
#define LILIN_OUTPUT_L  9216
#define LILIN_OUTPUT_R  9728
#define LILIN_MEM_SIZE  (256 * 1024)

uint8_t *lilin_memory(void);
void lilin_init(int32_t taps, int32_t oversample, float sampleRate);
void lilin_reset_state(void);
void lilin_process_simd(int32_t len, float expansionDepth, float exciteAmount);
// Post-AGC modulator input scale (1.0 = identity). Low-drive
// builds set 0.5 and apply makeup gain after decimation.
void lilin_set_input_scale(float scale);

#endif
