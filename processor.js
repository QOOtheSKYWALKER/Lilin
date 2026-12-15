// Lilin AudioWorklet processor — unified player/extension.
// Engine: current player build (5-stage ΔΣ, hard clamp, W5=0.24),
// packaged as Wasm bytes passed in processorOptions (MV3 CSP blocks
// Blob-URL worklets, so this file itself is packaged).
// Settings arrive via processorOptions.settings at construction and
// via port messages afterwards:
//   { type: 'settings', oversample, exciteAmount, agcMode }
//   agcMode: 'off' (true bypass) | 'standard' (current AGC) |
//            'leveling' (compressor-style leveling, target -14 dBFS)
// Exciter/AGC apply live; oversample re-initializes the engine.
class DeltaSigmaProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
        return [{ name: 'bypass', defaultValue: 0, minValue: 0, maxValue: 1 }];
    }

    constructor(options) {
        super();
        this.silenceThreshold = 0.0001;
        this.silenceFrames = 0;
        this.silenceLimit = Math.ceil(sampleRate / 128 * 3); // 3秒分
        this.sleeping = false;

        const s = (options.processorOptions && options.processorOptions.settings) || {};
        this.params = {
            taps: 128,
            // 44.1kHz(48kHz)を基準とした倍率（プレイヤー版と同じ意味）
            oversample: [64, 128, 256].includes(s.oversample) ? s.oversample : 128,
            expansionDepth: 0.2,
            exciteAmount: [0, 0.1, 0.2].includes(s.exciteAmount) ? s.exciteAmount : 0.10,
            agcMode: ['off', 'standard', 'leveling'].includes(s.agcMode)
                ? s.agcMode
                : (s.agcEnabled === false ? 'off' : 'standard'),
        };

        this.initialized = false;

        this.port.onmessage = (e) => {
            const m = e.data || {};
            if (m.type !== 'settings') return;
            if ([0, 0.1, 0.2].includes(m.exciteAmount)) {
                this.params.exciteAmount = m.exciteAmount;
            }
            const newMode = ['off', 'standard', 'leveling'].includes(m.agcMode)
                ? m.agcMode
                : (typeof m.agcEnabled === 'boolean'
                    ? (m.agcEnabled ? 'standard' : 'off') : null);
            if (newMode && newMode !== this.params.agcMode) {
                this.params.agcMode = newMode;
                if (this.initialized) this.applyAgcMode();
            }
            if ([64, 128, 256].includes(m.oversample) &&
                m.oversample !== this.params.oversample) {
                this.params.oversample = m.oversample;
                if (this.initialized) this.reinitEngine();
            }
        };

        const wasmModule = options.processorOptions.wasmModule;
        if (wasmModule) this.initWasm(wasmModule);
    }

    async initWasm(module) {
        try {
            this.instance = await WebAssembly.instantiate(module, {});
            this.exports = this.instance.exports;
            if (this.exports._initialize) this.exports._initialize();
            this.memory = this.exports.memory;
            this.reinitEngine();
            this.initialized = true;
        } catch (e) { console.error("Lilin Init Error:", e); }
    }

    applyAgcMode() {
        const num = { off: 0, standard: 1, leveling: 2 }[this.params.agcMode];
        if (this.exports.set_agc_mode) this.exports.set_agc_mode(num);
        else if (this.exports.set_agc_enabled) {
            this.exports.set_agc_enabled(num === 0 ? 0 : 1);
        }
    }

    // (Re)initialize the DSP at the current oversample setting and
    // refresh the I/O buffer views (offsets are mem_base()-relative).
    reinitEngine() {
        this.exports.init(this.params.taps, this.params.oversample,
                          sampleRate || 44100);
        this.applyAgcMode();
        this.wasmInputL = new Float32Array(this.memory.buffer, this.exports.input_l_ptr(), 128);
        this.wasmInputR = new Float32Array(this.memory.buffer, this.exports.input_r_ptr(), 128);
        this.wasmOutputL = new Float32Array(this.memory.buffer, this.exports.output_l_ptr(), 128);
        this.wasmOutputR = new Float32Array(this.memory.buffer, this.exports.output_r_ptr(), 128);
        this.sleeping = false;
        this.silenceFrames = 0;
    }

    process(inputs, outputs, parameters) {
        const input = inputs[0];
        const output = outputs[0];
        if (!this.initialized || !input || !input[0] ||
            parameters.bypass[0] > 0.5) {
            if (input && input[0]) {
                for (let c = 0; c < output.length; c++) {
                    if (output[c]) output[c].set(input[c] || input[0]);
                }
            }
            return true;
        }

        const bufferLen = input[0].length;
        let inputPeak = 0;
        for (let c = 0; c < input.length; c++) {
            for (let i = 0; i < bufferLen; i++) {
                const a = Math.abs(input[c][i]);
                if (a > inputPeak) inputPeak = a;
            }
        }

        if (inputPeak < this.silenceThreshold) {
            this.silenceFrames++;
            if (this.silenceFrames >= this.silenceLimit) {
                if (!this.sleeping) {
                    this.sleeping = true;
                    console.log("Lilin: Sleeping (silence detected)");
                }
                for (let c = 0; c < output.length; c++) {
                    if (output[c]) output[c].set(input[c] || input[0]);
                }
                return true;
            }
        } else {
            if (this.sleeping) {
                this.sleeping = false;
                console.log("Lilin: Waking up");
                this.exports.resetState();
                this.applyAgcMode();
            }
            this.silenceFrames = 0;
        }

        this.wasmInputL.set(input[0]);
        this.wasmInputR.set(input[1] || input[0]);
        this.exports.process_simd(bufferLen, this.params.expansionDepth,
                                  this.params.exciteAmount);
        output[0].set(this.wasmOutputL);
        if (output[1]) output[1].set(this.wasmOutputR);

        this.blocks++;
        for (let i = 0; i < bufferLen; i++) {
            const l = this.wasmOutputL[i], r = this.wasmOutputR[i];
            this.statAcc += l * l + r * r;
            const p = Math.max(Math.abs(l), Math.abs(r));
            if (p > this.statPeak) this.statPeak = p;
        }
        this.statCount += bufferLen * 2;
        if (this.blocks % Math.max(1, Math.round(sampleRate / 128)) === 0) {
        }
        return true;
    }
}
registerProcessor('delta-sigma-processor', DeltaSigmaProcessor);
