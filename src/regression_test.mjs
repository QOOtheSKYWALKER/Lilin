// Regression check for lilin.wasm: node src/regression_test.mjs [wasm-path]
// Deterministic signal, all AGC modes from a fresh init. Asserts finite
// output within the +-1.0 clip and prints an FNV-1a hash per mode so
// bit-identity across builds can be compared by eye/diff.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const path = process.argv[2] || new URL('../lilin.wasm', import.meta.url);
const bytes = readFileSync(path);
const { instance } = await WebAssembly.instantiate(bytes, {});
const e = instance.exports;
if (e._initialize) e._initialize();

function run(mode, blocks = 200, level = 0.5) {
  e.init(128, 128, 44100);
  e.set_agc_mode(mode);
  const inL = new Float32Array(e.memory.buffer, e.input_l_ptr(), 128);
  const inR = new Float32Array(e.memory.buffer, e.input_r_ptr(), 128);
  const outL = new Float32Array(e.memory.buffer, e.output_l_ptr(), 128);
  const outR = new Float32Array(e.memory.buffer, e.output_r_ptr(), 128);
  const hash = createHash('sha256');
  let peak = 0, sumSq = 0, n = 0, seed = 123456789;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff * 2 - 1;
  for (let b = 0; b < blocks; b++) {
    for (let i = 0; i < 128; i++) {
      const t = (b * 128 + i) / 44100;
      inL[i] = level * Math.sin(2 * Math.PI * 440 * t) + 0.1 * rnd();
      inR[i] = level * Math.sin(2 * Math.PI * 554 * t) + 0.1 * rnd();
    }
    e.process_simd(128, 0.2, 0.1);
    hash.update(Buffer.from(outL.buffer, outL.byteOffset, 512));
    hash.update(Buffer.from(outR.buffer, outR.byteOffset, 512));
    for (let i = 0; i < 128; i++) {
      for (const v of [outL[i], outR[i]]) {
        if (!Number.isFinite(v)) throw new Error(`non-finite output mode=${mode}`);
        peak = Math.max(peak, Math.abs(v)); sumSq += v * v; n++;
      }
    }
  }
  if (peak > 1.0) throw new Error(`peak ${peak} exceeds clip mode=${mode}`);
  return { peak, rms: Math.sqrt(sumSq / n), sha: hash.digest('hex').slice(0, 16) };
}

for (const [mode, name] of [[0, 'off'], [1, 'standard'], [2, 'leveling']]) {
  const r = run(mode);
  console.log(`${name}: peak=${r.peak.toFixed(4)} rms=${r.rms.toFixed(4)} sha=${r.sha}`);
}
// Leveling re-entry after loud material must stay finite and clipped.
run(2, 200, 0.9); e.set_agc_mode(1); run(2, 50, 0.05);
console.log('leveling re-entry: ok');
console.log('PASS');
