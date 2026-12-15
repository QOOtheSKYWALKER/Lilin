// Shared settings validation (popup + offscreen). Worklet re-validates.
const LILIN_DEFAULT_SETTINGS = { oversample: 128, exciteAmount: 0.1, agcMode: 'standard' };
function normalizeSettings(raw) {
    const s = { ...LILIN_DEFAULT_SETTINGS, ...(raw || {}) };
    if (![64, 128, 256].includes(s.oversample)) s.oversample = 128;
    if (![0, 0.1, 0.2].includes(s.exciteAmount)) s.exciteAmount = 0.1;
    if (!['off', 'standard', 'leveling'].includes(s.agcMode)) {
        s.agcMode = raw && raw.agcEnabled === false ? 'off' : 'standard';
    }
    delete s.agcEnabled;
    return s;
}
