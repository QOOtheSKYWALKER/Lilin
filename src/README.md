# Lilin DSP ソース

現行エンジン（プレイヤーv11／拡張機能v7.1.0）のCソースです。

- `lilin_w5.c` / `lilin_dsp.h` — DSP本体
  （5段ΔΣ、ハードクランプ±10、2段カスケード補間、AGC、エキサイター）
- `lilin_glue_v11.c` — プレイヤー用グルー
  （NTFゼロDC配置、W5=0.24、デシメーション条件を固定。
  低駆動0.5＋メイクアップ×1.8とNaN/Inf対策を含む）
- `lilin_glue_ext7.c` — 拡張機能用グルー
  （上記に加え、AGCモード切替とレベリングモード）

## ビルド

wasi-sdk（clang）でWasmを生成します。

```sh
./build.sh            # lilin_player.wasm と lilin_extension.wasm を生成
```

同等のコマンドは次の通りです。

```sh
clang --target=wasm32-wasi -O3 -msimd128 -ffp-contract=off \
  -mexec-model=reactor -Wl,--export-memory \
  -Wl,--initial-memory=2097152 -Wl,--max-memory=2097152 \
  -o lilin_player.wasm lilin_w5.c lilin_glue_v11.c -lm
```

`-ffp-contract=off` は必須です（mul+addをFMAに融合すると数値が
変わります）。

生成したWasmは、プレイヤーでは `index.html` に、拡張機能では
`offscreen.js` に、それぞれbase64で埋め込まれています。
埋め込みは現時点では手作業のため、ソースを変更した場合は
埋め込み側の差し替えも必要です。
