// offscreen.js — unified engine (src/lilin_w5.c, single file).
// Wasm and worklet are packaged files (lilin.wasm / processor.js)
// (MV3 CSP blocks Blob-URL worklets, so no Blob path).

let audioContext;
let dspNode;
let sourceNode;
let currentStream;
let currentSettings = { ...LILIN_DEFAULT_SETTINGS };

async function loadSettings() {
    try {
        const s = await chrome.storage.local.get('lilinSettings');
        if (s.lilinSettings) {
            currentSettings = normalizeSettings(s.lilinSettings);
        }
    } catch (e) {}
    return currentSettings;
}

// IMPORTANT: this listener must NOT be an async function and must ignore
// messages not addressed to the offscreen document. An async listener
// returns a Promise, which Chrome can treat as the response to
// runtime.sendMessage calls from other contexts (e.g. the popup's
// STATUS_QUERY) — resolving them to undefined and breaking the popup
// exactly while DSP is active.
chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.target !== 'offscreen') return false;
    if (message.type === 'INIT_DSP_STREAM') {
        (async () => {
            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    audio: {
                        mandatory: {
                            chromeMediaSource: 'tab',
                            chromeMediaSourceId: message.streamId
                        }
                    },
                    video: false
                });
                await startAudioProcessing(stream);
            } catch (err) {
                console.error('[Offscreen] Failed to capture tab audio:',
                              err.name, err.message);
                stopAudioProcessing();
                // Tell the background so it clears the capturing state;
                // otherwise the popup/icon keep showing ACTIVE with
                // no audio path behind them.
                chrome.runtime.sendMessage({
                    target: 'background', type: 'DSP_START_FAILED',
                }).catch(() => {});
            }
        })();
    }
    if (message.type === 'SETTINGS_UPDATE') {
        currentSettings = normalizeSettings(message.settings);
        if (dspNode) {
            dspNode.port.postMessage(
                { type: 'settings', ...currentSettings });
        }
    }
    if (message.type === 'STOP_DSP_STREAM') {
        stopAudioProcessing();
    }
    return false;
});

function stopAudioProcessing() {
    try {
        if (currentStream) currentStream.getTracks().forEach(t => t.stop());
        if (sourceNode) sourceNode.disconnect();
        if (dspNode) dspNode.disconnect();
        if (audioContext) audioContext.close();
    } catch (e) {}
    currentStream = undefined; sourceNode = undefined;
    dspNode = undefined; audioContext = undefined;
}

async function startAudioProcessing(stream) {
    if (audioContext) { stopAudioProcessing(); }
    currentStream = stream;
    await loadSettings();

    // sampleRate未指定 → OSのネイティブレートを使用
    audioContext = new AudioContext({ latencyHint: 'interactive' });
    console.log(`[Offscreen] AudioContext: ${audioContext.sampleRate}Hz, ` +
                `settings: ${JSON.stringify(currentSettings)}`);

    const wasmRes = await fetch(chrome.runtime.getURL('lilin.wasm'));
    const wasmModule = await WebAssembly.compile(await wasmRes.arrayBuffer());

    await audioContext.audioWorklet.addModule(chrome.runtime.getURL('processor.js'));

    sourceNode = audioContext.createMediaStreamSource(stream);
    dspNode = new AudioWorkletNode(audioContext, 'delta-sigma-processor', {
        processorOptions: { wasmModule, settings: currentSettings },
        outputChannelCount: [2]
    });
    sourceNode.connect(dspNode).connect(audioContext.destination);

    if (audioContext.state === 'suspended') {
        await audioContext.resume();
    }
    console.log('[Offscreen] Lilin DSP Engine ACTIVE.');
}

// Announce readiness: background waits for this before sending
// INIT_DSP_STREAM, so the stream message can no longer arrive before
// this listener exists.
chrome.runtime.sendMessage({ target: 'background', type: 'OFFSCREEN_READY' })
    .catch(() => {});

// Report color scheme to the background worker for the toolbar icon
// (Zero-G Ghost mechanism: matchMedia + change listener).
(() => {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const report = () => chrome.runtime.sendMessage(
    { type: 'THEME_UPDATE', isDark: mq.matches }).catch(() => {});
  mq.addEventListener('change', report);
  report();
})();
