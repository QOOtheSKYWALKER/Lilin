# Lilin DSP ソース

プレイヤー・拡張機能共通の統一エンジンです（2026-12-14統合）。

- `lilin_w5.c` / `lilin_dsp.h` — DSP本体（単一ファイル）
  （5段ΔΣ、ハードクランプ±10、2段カスケード補間、AGC 3モード、
  エキサイター、カットオフ比1.0、定数固定、低駆動0.5＋
  メイクアップ×1.8、NaN/Inf対策、Wasm ABI）

プレイヤーはAGC/エキサイター標準・x128固定、拡張機能は設定可能です。
差はJS側のパラメータだけです。

## ビルド

```sh
./build.sh   # lilin.wasm を生成（wasi-sdk clang）
```

`-ffp-contract=off` は必須です。生成したWasmはルートの `lilin.wasm` として置かれ、
`index.html` と `offscreen.js` が外部ファイルとして読み込みます。
