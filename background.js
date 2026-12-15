let isCapturing = false;
let activeTabId = null;
let pendingStreamId = null;
let offscreenReady = false;
let readyWaiters = [];
let lastError = null;

// Service workers are killed and restarted by Chrome; keep the capture
// state in chrome.storage.session so STATUS_QUERY stays truthful.
async function restoreState() {
    try {
        const s = await chrome.storage.session.get(
            ['lilinCapturing', 'lilinTabId', 'lilinLastError']);
        isCapturing = !!s.lilinCapturing;
        activeTabId = s.lilinTabId ?? null;
        lastError = s.lilinLastError ?? null;
    } catch (e) {}
}
async function saveState() {
    try { await chrome.storage.session.set({ lilinCapturing: isCapturing, lilinTabId: activeTabId, lilinLastError: lastError }); } catch (e) {}
}
restoreState();

function waitForOffscreenReady(timeoutMs) {
    if (offscreenReady) return Promise.resolve(true);
    return new Promise((resolve) => {
        const t = setTimeout(() => resolve(false), timeoutMs);
        readyWaiters.push(() => { clearTimeout(t); resolve(true); });
    });
}
function notifyReady() {
    offscreenReady = true;
    const w = readyWaiters; readyWaiters = [];
    w.forEach(fn => fn());
    if (pendingStreamId) {
        const sid = pendingStreamId; pendingStreamId = null;
        chrome.runtime.sendMessage({ target: 'offscreen', type: 'INIT_DSP_STREAM', streamId: sid });
    }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.target === 'offscreen') return false; // not for us

  if (message.type === 'OFFSCREEN_READY') { notifyReady(); return false; }

  if (message.type === 'DSP_START_FAILED') {
    (async () => {
        const prevTabId = activeTabId;
        isCapturing = false; activeTabId = null;
        lastError = '起動に失敗しました。もう一度お試しください';
        await saveState();
        if (prevTabId != null) updateIcon(prevTabId, false);
        refreshIcons();
    })();
    return false;
  }

  if (message.type === 'SETTINGS_UPDATE') {
    // Popup already persisted to chrome.storage.local; forward to the
    // offscreen document if DSP is running (it no-ops otherwise).
    chrome.runtime.sendMessage({
        target: 'offscreen', type: 'SETTINGS_UPDATE',
        settings: message.settings,
    }).catch(() => {});
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'THEME_UPDATE') {
    if (typeof message.isDark === 'boolean' && message.isDark !== iconIsDark) {
      iconIsDark = message.isDark;
      chrome.storage.local.set({ lilinIsDark: iconIsDark }).catch(() => {});
      refreshIcons();
    }
    return false;
  }

  if (message.type === 'STATUS_QUERY') {
    restoreState().then(() => sendResponse({ active: isCapturing, tabId: activeTabId, error: isCapturing ? null : lastError }));
    return true;
  }

  if (message.type === 'START_DSP') {
    (async () => {
        activeTabId = message.tabId;
        isCapturing = true;
        lastError = null;
        await saveState();
        const ok = await startDspProcess(message.tabId);
        if (!ok) {
            isCapturing = false; activeTabId = null;
            lastError = '起動に失敗しました。もう一度お試しください';
            await saveState();
        }
        refreshIcons();
        sendResponse({ ok, active: isCapturing, tabId: activeTabId });
    })();
    return true;
  }

  if (message.type === 'STOP_DSP') {
    (async () => {
        const prevTabId = activeTabId;
        await stopDspProcess();
        isCapturing = false; activeTabId = null;
        await saveState();
        if (prevTabId != null) updateIcon(prevTabId, false);
        refreshIcons();
        sendResponse({ ok: true, active: false, tabId: null });
    })();
    return true;
  }
  return false;
});

function getStreamId(tabId) {
    return new Promise((resolve) => {
        chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
            if (chrome.runtime.lastError || !streamId) {
                console.error(chrome.runtime.lastError);
                resolve(null);
            } else resolve(streamId);
        });
    });
}

async function startDspProcess(tabId) {
  try {
    await setupOffscreen();
    const streamId = await getStreamId(tabId);
    if (!streamId) return false;
    const ready = await waitForOffscreenReady(3000);
    if (ready) {
        chrome.runtime.sendMessage({ target: 'offscreen', type: 'INIT_DSP_STREAM', streamId });
    } else {
        // Offscreen did not announce readiness in time; queue it — the
        // OFFSCREEN_READY handler will hand it over when it arrives.
        pendingStreamId = streamId;
    }
    return true;
  } catch (e) {
    console.error(e);
    return false;
  }
}

async function stopDspProcess() {
  offscreenReady = false;
  pendingStreamId = null;
  try { await chrome.offscreen.closeDocument(); } catch (e) {}
}

async function setupOffscreen() {
  const offscreenUrl = chrome.runtime.getURL('offscreen.html');
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl]
  });
  if (existingContexts.length > 0) {
    offscreenReady = false;
    await chrome.offscreen.closeDocument();
  }
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['AUDIO_PLAYBACK'],
    justification: 'Lilin Audio Processing'
  });
}

// ---------------------------------------------------------------------------
// Toolbar icon (v7) — mechanism mirrors Zero-G Ghost (QOO's past project):
// the service worker draws the icon with OffscreenCanvas + Path2D and applies
// it via chrome.action.setIcon({imageData, tabId}); dark-mode state is
// reported by extension pages via matchMedia('(prefers-color-scheme: dark)')
// (Zero-G Ghost used its content script; Lilin has none, so popup/offscreen
// report it instead, persisted in chrome.storage.local).
// Design: beamed sixteenth notes knocked out (transparent) of a rounded
// square. Purple #8a7cf5 while DSP is active on that tab; gray otherwise
// (idle grays from Zero-G Ghost: light mode #3a3a3a, dark mode #dedede).
// Geometry source: public/icon.svg (16-unit grid).
// ---------------------------------------------------------------------------
const ICON_COLORS = {
  active: '#8a7cf5',
  idleDark: '#dedede',
  idleLight: '#3a3a3a',
};
let iconIsDark = false;

function createIconImageData(active, isDark, size) {
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d');
  const color = active ? ICON_COLORS.active
    : (isDark ? ICON_COLORS.idleDark : ICON_COLORS.idleLight);
  const s = size / 16;
  ctx.scale(s, s);
  // Rounded-square background.
  ctx.beginPath();
  ctx.roundRect(0.6, 0.6, 14.8, 14.8, 3.4);
  ctx.fillStyle = color;
  ctx.fill();
  // Glyph knockout (transparent foreground).
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000';
  ctx.fillRect(5.98, 3.55, 1.12, 8.5);   // left stem
  ctx.fillRect(12.48, 2.55, 1.12, 8.5);  // right stem
  const beams = new Path2D(
    'M5.98,3.55 L13.60,2.55 L13.60,4.05 L5.98,5.05 Z ' +
    'M5.98,6.10 L13.60,5.10 L13.60,6.60 L5.98,7.60 Z');
  ctx.fill(beams);
  // Note heads: right edge of each rotated ellipse touches the right
  // edge of its stem (7.10 / 13.60), as in notation.
  for (const [cx, cy] of [[5.185, 12.05], [11.685, 11.05]]) {
    ctx.beginPath();
    ctx.ellipse(cx, cy, 1.95, 1.42, -16 * Math.PI / 180, 0, Math.PI * 2);
    ctx.fill();
  }
  return ctx.getImageData(0, 0, size, size);
}

function updateIcon(tabId, active) {
  const params = {
    imageData: {
      '16': createIconImageData(active, iconIsDark, 16),
      '32': createIconImageData(active, iconIsDark, 32),
    },
  };
  if (tabId != null) params.tabId = tabId;
  chrome.action.setIcon(params).catch(() => {});
}

// Global default = idle gray; the capturing tab (if any) = purple.
async function refreshIcons() {
  await restoreState();
  try {
    const t = await chrome.storage.local.get('lilinIsDark');
    if (typeof t.lilinIsDark === 'boolean') iconIsDark = t.lilinIsDark;
  } catch (e) {}
  updateIcon(null, false);
  if (isCapturing && activeTabId != null) updateIcon(activeTabId, true);
}

chrome.runtime.onInstalled.addListener(() => refreshIcons());
chrome.runtime.onStartup.addListener(() => refreshIcons());
refreshIcons();

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === activeTabId) {
    // Captured tab closed: DSP stream ends with it; reset to idle.
    isCapturing = false;
    activeTabId = null;
    saveState();
    stopDspProcess();
    refreshIcons();
  }
});
