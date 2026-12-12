// Lilin popup — extension v7 (icon; AGC: off / standard / leveling).
// Settings persist in chrome.storage.local under 'lilinSettings' and
// are pushed to the running DSP via the background worker
// (SETTINGS_UPDATE -> offscreen -> worklet port).
const DEFAULT_SETTINGS = { oversample: 128, exciteAmount: 0.1, agcMode: 'standard' };
const AGC_MODES = ['off', 'standard', 'leveling'];

// Migrate v4 boolean agcEnabled (true -> standard, false -> off).
function normalizeSettings(raw) {
    const s = { ...DEFAULT_SETTINGS, ...(raw || {}) };
    if (!raw || !AGC_MODES.includes(raw.agcMode)) {
        s.agcMode = raw && raw.agcEnabled === false ? 'off' : 'standard';
    }
    delete s.agcEnabled;
    return s;
}

document.addEventListener('DOMContentLoaded', async () => {
    const btnActivate = document.getElementById('btnActivate');
    const btnSwitch = document.getElementById('btnSwitch');
    const status = document.getElementById('status');
    const activeTabInfo = document.getElementById('activeTabInfo');
    const selOversample = document.getElementById('selOversample');
    const segExciter = document.getElementById('segExciter');
    const segAgc = document.getElementById('segAgc');
    const footer = document.getElementById('footer');

    const [currentTab] = await chrome.tabs.query(
        { active: true, currentWindow: true });
    const currentTabId = currentTab ? currentTab.id : null;

    // --- settings ---
    let settings = { ...DEFAULT_SETTINGS };
    try {
        const s = await chrome.storage.local.get('lilinSettings');
        if (s.lilinSettings) settings = normalizeSettings(s.lilinSettings);
    } catch (e) {}

    function renderSettings() {
        selOversample.value = String(settings.oversample);
        segExciter.querySelectorAll('button').forEach(b =>
            b.classList.toggle('selected',
                parseFloat(b.dataset.value) === settings.exciteAmount));
        segAgc.querySelectorAll('button').forEach(b =>
            b.classList.toggle('selected', b.dataset.value === settings.agcMode));
        footer.textContent =
            `5th-order ΔΣ · ${settings.oversample}x Oversampling · SIMD`;
    }

    async function applySettings() {
        renderSettings();
        try {
            await chrome.storage.local.set({ lilinSettings: settings });
        } catch (e) {}
        try {
            await chrome.runtime.sendMessage({
                target: 'background', type: 'SETTINGS_UPDATE', settings,
            });
        } catch (e) {}
    }

    selOversample.addEventListener('change', () => {
        settings.oversample = parseInt(selOversample.value, 10);
        applySettings();
    });
    segExciter.querySelectorAll('button').forEach(b =>
        b.addEventListener('click', () => {
            settings.exciteAmount = parseFloat(b.dataset.value);
            applySettings();
        }));
    segAgc.querySelectorAll('button').forEach(b =>
        b.addEventListener('click', () => {
            settings.agcMode = b.dataset.value;
            applySettings();
        }));
    renderSettings();

    // --- activation state ---
    async function queryStatus() {
        try {
            const r = await chrome.runtime.sendMessage(
                { target: 'background', type: 'STATUS_QUERY' });
            if (!r) return { active: false, tabId: null, error: true };
            return r;
        } catch (e) { return { active: false, tabId: null, error: true }; }
    }

    function updateUI(state) {
        const active = !!state.active;
        const mine = active && state.tabId === currentTabId;
        status.className = '';
        if (state.error) {
            status.textContent = '状態を取得できませんでした';
            status.classList.add('error');
        } else if (active) {
            status.textContent = 'DSP ACTIVE';
            status.classList.add('active');
        } else {
            status.textContent = 'Ready to Process';
        }
        btnActivate.textContent = active ? 'Deactivate Lilin' : 'Activate Lilin';
        btnSwitch.style.display = (active && !mine) ? '' : 'none';
        if (active && !mine) {
            activeTabInfo.style.display = '';
            activeTabInfo.textContent = `別のタブ（ID: ${state.tabId}）で有効です`;
        } else {
            activeTabInfo.style.display = 'none';
        }
        btnActivate.disabled = false;
        btnSwitch.disabled = false;
    }

    updateUI(await queryStatus());

    btnActivate.addEventListener('click', async () => {
        const state = await queryStatus();
        btnActivate.disabled = true;
        if (state.active) {
            const r = await chrome.runtime.sendMessage(
                { target: 'background', type: 'STOP_DSP' });
            updateUI(r || await queryStatus());
        } else {
            status.textContent = 'Injecting...';
            const r = await chrome.runtime.sendMessage(
                { target: 'background', type: 'START_DSP', tabId: currentTabId });
            updateUI(r || await queryStatus());
        }
    });

    btnSwitch.addEventListener('click', async () => {
        btnSwitch.disabled = true;
        status.textContent = 'Switching...';
        const r = await chrome.runtime.sendMessage(
            { target: 'background', type: 'START_DSP', tabId: currentTabId });
        updateUI(r || await queryStatus());
    });
});

// Report color scheme to the background worker for the toolbar icon
// (Zero-G Ghost mechanism: matchMedia + change listener).
(() => {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const report = () => chrome.runtime.sendMessage(
    { type: 'THEME_UPDATE', isDark: mq.matches }).catch(() => {});
  mq.addEventListener('change', report);
  report();
})();
