#!/bin/sh
# Build Lilin DSP Wasm modules (player / extension).
# Requires wasi-sdk clang on PATH (or set CLANG=/path/to/clang).
set -e
CLANG="${CLANG:-clang}"
cd "$(dirname "$0")"
FLAGS="--target=wasm32-wasi -O3 -msimd128 -ffp-contract=off \
  -mexec-model=reactor -Wl,--export-memory \
  -Wl,--initial-memory=2097152 -Wl,--max-memory=2097152"
$CLANG $FLAGS -o lilin_player.wasm lilin_w5.c lilin_glue_v10.c -lm
$CLANG $FLAGS -o lilin_extension.wasm lilin_w5.c lilin_glue_ext6.c -lm
echo "built: lilin_player.wasm lilin_extension.wasm"
