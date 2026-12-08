'use strict';

/**
 * Load English (already in axis-i18n.js) plus the active language only.
 * Runs while the document is still parsing so the pack is ready before the UI.
 */
(function axisLocaleBoot() {
    const I = typeof window !== 'undefined' ? window.AxisI18n : null;
    if (!I || typeof I.ensureLocale !== 'function') return;
    let loc = '';
    try {
        if (window.electronAPI && typeof window.electronAPI.getUiLanguageSync === 'function') {
            loc = window.electronAPI.getUiLanguageSync() || '';
        }
    } catch (_) {}
    if (!loc && typeof I.detectSystemLocale === 'function') loc = I.detectSystemLocale();
    const want = loc || 'en';
    try {
        void Promise.resolve(I.ensureLocale(want)).then(() => {
            try {
                I.setLocale(want);
                if (typeof document !== 'undefined') I.applyToDom?.(document);
            } catch (_) {}
        });
    } catch (_) {}
})();
