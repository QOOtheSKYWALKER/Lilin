#!/bin/sh
# Build the unified Lilin DSP Wasm (player + extension share it).
set -e
CLANG="${CLANG:-clang}"
cd "$(dirname "$0")"
FLAGS="--target=wasm32-wasi -O3 -msimd128 -ffp-contract=off \
  -mexec-model=reactor -Wl,--export-memory \
  -Wl,--initial-memory=2097152 -Wl,--max-memory=2097152 -Wl,--strip-all"
$CLANG $FLAGS -o ../lilin.wasm lilin_w5.c -lm
echo "built: ../lilin.wasm"
