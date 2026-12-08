/**
 * First-run setup overlay - shown once until the user finishes or skips setup.
 */
(function (global) {
    const AXIS_ONBOARDING_FORCE_EVERY_LAUNCH = false;

    const FLOW_STEPS = [
        { id: 'license', labelKey: 'onboarding.license.label', titleId: 'ob-license-title' },
        { id: 'data', labelKey: 'onboarding.data.label', titleId: 'ob-data-title' },
        {
            id: 'personalize',
            labelKey: 'onboarding.personalize.label',
            titleId: 'ob-personalize-title'
        },
        { id: 'tabs', labelKey: 'onboarding.tabLayout.title', titleId: 'ob-tabs-title' },
        { id: 'ready', labelKey: 'onboarding.ready.label', titleId: 'ob-ready-title' }
    ];

    function tr(key, vars) {
        try {
            if (global.AxisI18n && typeof global.AxisI18n.t === 'function') {
                return global.AxisI18n.t(key, vars);
            }
        } catch (_) {}
        return key;
    }

    const UNPINNED_CLEAR_PRESET_MINUTES = {
        '30m': 30,
        '1h': 60,
        '6h': 360,
        '12h': 720,
        '24h': 1440,
        '7d': 10080
    };

    const IMPORT_OPTION_DEFS = [
        { key: 'importFavorites', labelKey: 'onboarding.import.opt.favorites', descKey: 'onboarding.import.opt.favoritesDesc' },
        { key: 'importBookmarks', labelKey: 'onboarding.import.opt.bookmarks', descKey: 'onboarding.import.opt.bookmarksDesc' },
        { key: 'importFolders', labelKey: 'onboarding.import.opt.folders', descKey: 'onboarding.import.opt.foldersDesc' },
        { key: 'importOpenTabs', labelKey: 'onboarding.import.opt.tabs', descKey: 'onboarding.import.opt.tabsDesc' },
        { key: 'importHistory', labelKey: 'onboarding.import.opt.history', descKey: 'onboarding.import.opt.historyDesc' },
        { key: 'importPasswords', labelKey: 'onboarding.import.opt.passwords', descKey: 'onboarding.import.opt.passwordsDesc' },
        { key: 'importCards', labelKey: 'onboarding.import.opt.cards', descKey: 'onboarding.import.opt.cardsDesc' },
        { key: 'importAddresses', labelKey: 'onboarding.import.opt.addresses', descKey: 'onboarding.import.opt.addressesDesc' },
        { key: 'importSitePermissions', labelKey: 'onboarding.import.opt.permissions', descKey: 'onboarding.import.opt.permissionsDesc' },
        { key: 'importExtensions', labelKey: 'onboarding.import.opt.extensions', descKey: 'onboarding.import.opt.extensionsDesc' }
    ];

    /** Real app logos in `src/assets/brands/`. */
    const BROWSER_LOGO_FILES = {
        chrome: 'chrome.png',
        'chrome-beta': 'chrome.png',
        'chrome-dev': 'chrome.png',
        'chrome-canary': 'chrome.png',
        chromium: 'chromium.png',
        edge: 'edge.png',
        'edge-beta': 'edge.png',
        'edge-dev': 'edge.png',
        'edge-canary': 'edge.png',
        firefox: 'firefox.png',
        'firefox-dev': 'firefox.png',
        'firefox-nightly': 'firefox.png',
        librewolf: 'librewolf.png',
        waterfox: 'waterfox.png',
        opera: 'opera.png',
        'opera-gx': 'opera-gx.png',
        yandex: 'yandex-browser.png',
        brave: 'brave.png',
        'brave-beta': 'brave.png',
        'brave-nightly': 'brave.png',
        vivaldi: 'vivaldi.png',
        arc: 'arc.png',
        dia: 'dia.png',
        zen: 'zen.png',
        whale: 'whale.png',
        thorium: 'thorium.png',
        sidekick: 'sidekick.png'
    };

    function escapeHtml(str) {
        if (str == null) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function brandLogoSrc(file) {
        return `assets/brands/${file}`;
    }

    function browserIconHtml(id) {
        const key = String(id || '').toLowerCase();
        const file =
            BROWSER_LOGO_FILES[key] ||
            BROWSER_LOGO_FILES[key.split('-')[0]] ||
            'chrome.png';
        const src = brandLogoSrc(file);
        return `<span class="ob-browser-icon" aria-hidden="true"><img class="ob-brand-logo" src="${src}" alt="" draggable="false" /></span>`;
    }

    function normalizeHexColor(value, fallback = '#1a1a1a') {
        let raw = String(value || '').trim();
        if (!raw) return fallback;
        if (raw[0] !== '#') raw = `#${raw}`;
        if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
            raw = `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
        }
        if (!/^#[0-9a-fA-F]{6}$/.test(raw)) return fallback;
        return raw.toLowerCase();
    }

    function createController(host) {
        if (!host) return null;
        const root = document.getElementById('axis-onboarding');
        if (!root) return null;

        const welcome = root.querySelector('[data-ob-screen="welcome"]');
        const flowScreen = root.querySelector('[data-ob-screen="flow"]');
        const licenseDeclineOverlay = document.getElementById('ob-license-decline-overlay');
        const licenseDeclineCancel = document.getElementById('ob-license-decline-cancel');
        const licenseDeclineConfirm = document.getElementById('ob-license-decline-confirm');
        const licenseAcceptBtn = document.getElementById('ob-license-accept');
        const licenseDeclineBtn = document.getElementById('ob-license-decline');
        const licenseText = document.getElementById('ob-license-text');
        const importInline = document.getElementById('ob-import-inline');
        const importPicker = document.getElementById('ob-import-picker');
        const importSetup = document.getElementById('ob-import-setup');
        const importPreview = document.getElementById('ob-import-preview');
        const importRunBtn = document.getElementById('ob-import-run-btn');
        const importRunStatus = document.getElementById('ob-import-run-status');
        const sidebarSideRow = document.getElementById('ob-sidebar-side-row');
        const stepper = document.getElementById('ob-stepper');
        const browserList = document.getElementById('ob-browser-list');
        const browserSelected = document.getElementById('ob-browser-selected');
        const profileList = document.getElementById('ob-profile-list');
        const importOptionsList = document.getElementById('ob-import-options');
        let importPreviewTimer = 0;
        const readySummary = document.getElementById('ob-ready-summary');
        const readyStatus = document.getElementById('ob-ready-status');
        const themeColorInput = document.getElementById('ob-theme-color');
        const themeHexInput = document.getElementById('ob-theme-hex');
        const progressFill = document.getElementById('ob-progress-fill');
        const stepCaption = document.getElementById('ob-step-caption');
        const startBtn = document.getElementById('ob-start-btn');
        const skipBtn = document.getElementById('ob-skip-btn');
        const skipOverlay = document.getElementById('ob-skip-overlay');
        const skipConfirmBtn = document.getElementById('ob-skip-confirm-btn');
        const skipContinueBtn = document.getElementById('ob-skip-continue-btn');
        const backBtn = document.getElementById('ob-back-btn');
        const nextBtn = document.getElementById('ob-next-btn');
        const nextLabel = document.getElementById('ob-next-label');
        let visible = false;
        let step = 'welcome';
        let flowIndex = 0;
        let busy = false;
        let skipConfirmOpen = false;
        let skipConfirmCloseTimer = 0;
        let licenseAcceptedSession = false;
        let licenseDeclineOpen = false;
        let licenseDeclineCloseTimer = 0;
        let licenseLoaded = false;
        let profilesLoading = false;
        let browsersLoading = false;
        let browsersFetchPromise = null;
        let browsersKnownLoaded = false;
        let browsersDiscoverDone = false;
        let browsersCache = [];
        let profilesCache = [];
        const FEATURE_KEYS = ['adBlockerEnabled', 'aiFeaturesEnabled'];

        const state = {
            searchEngine: 'google',
            dataMode: null,
            browserId: null,
            customProfilePath: null,
            importComposerOpen: false,
            importFinished: false,
            profileMode: 'all',
            selectedProfileIds: [],
            themeColor: '#1a1a1a',
            uiTheme: 'dark',
            sidebarPosition: 'left',
            tabBarLayout: 'side',
            urlBarStyle: 'standard',
            greetingName: '',
            uiLanguage: 'en',
            universalBrowserLanguage: false,
            universalUiLanguage: 'en',
            adBlockerEnabled: true,
            aiFeaturesEnabled: true,
            unpinnedClearMode: 'never',
            unpinnedClearCustomMinutes: 60,
            importOpts: {
                importFavorites: true,
                importBookmarks: true,
                importFolders: true,
                importOpenTabs: false,
                importHistory: true,
                importPasswords: true,
                importExtensions: true,
                importCards: true,
                importAddresses: true,
                importSitePermissions: true
            }
        };

        function setThemeColor(color, { syncInputs = true } = {}) {
            state.themeColor = normalizeHexColor(color);
            /* Do not tint the setup backdrop with the chosen theme - that color
             * bled through the frosted glass while onboarding was open. */
            if (syncInputs) {
                if (themeColorInput) themeColorInput.value = state.themeColor;
                if (themeHexInput && document.activeElement !== themeHexInput) {
                    themeHexInput.value = state.themeColor.toUpperCase();
                }
            }
        }

        function activeSteps() {
            return FLOW_STEPS.filter((s) => !s.when || s.when(state));
        }

        function resolveOnboardingLight() {
            if (state.uiTheme === 'light') return true;
            if (state.uiTheme === 'dark') return false;
            if (state.uiTheme === 'system') {
                try {
                    return !!window.matchMedia?.('(prefers-color-scheme: light)')?.matches;
                } catch (_) {
                    return false;
                }
            }
            return !!host.isLightUiTheme?.();
        }

        function syncTheme() {
            const light = resolveOnboardingLight();
            root.setAttribute('data-ob-theme', light ? 'light' : 'dark');
            root.style.removeProperty('--ob-theme-wash');
        }

        function setPressed(selector, value, attr) {
            root.querySelectorAll(selector).forEach((el) => {
                const on = String(el.getAttribute(attr) || '') === String(value);
                el.classList.toggle('is-selected', on);
                el.setAttribute('aria-pressed', on ? 'true' : 'false');
            });
        }

        function clampUnpinnedCustomMinutes(raw) {
            const n = Number(raw);
            if (!Number.isFinite(n)) return state.unpinnedClearCustomMinutes || 60;
            return Math.min(10080, Math.max(1, Math.round(n)));
        }

        function syncFeatureChecks() {
            root.querySelectorAll('[data-ob-feature]').forEach((el) => {
                const key = el.getAttribute('data-ob-feature');
                if (!FEATURE_KEYS.includes(key)) return;
                const on = !!state[key];
                el.classList.toggle('is-on', on);
                el.setAttribute('aria-pressed', on ? 'true' : 'false');
                const stateEl = el.querySelector('.ob-feature-state');
                if (stateEl) stateEl.textContent = on ? tr('common.on') : tr('common.off');
            });
        }

        function renderImportOptions() {
            if (!importOptionsList) return;
            importOptionsList.innerHTML = IMPORT_OPTION_DEFS.map((opt) => {
                const on = state.importOpts[opt.key] !== false;
                return `<button type="button" class="ob-import-opt ${on ? 'is-selected' : ''}" data-ob-import-opt="${opt.key}" aria-pressed="${on ? 'true' : 'false'}">
  <span class="ob-import-opt-title">${escapeHtml(tr(opt.labelKey))}</span>
  <span class="ob-import-opt-desc">${escapeHtml(tr(opt.descKey))}</span>
</button>`;
            }).join('');
        }

        function renderProfileList() {
            if (!profileList) return;
            if (!profilesCache.length) {
                profileList.innerHTML = '';
                profileList.hidden = true;
                return;
            }
            if (profilesCache.length === 1) {
                profileList.innerHTML = '';
                profileList.hidden = true;
                state.selectedProfileIds = [profilesCache[0].id];
                return;
            }
            profileList.hidden = false;
            profileList.innerHTML = profilesCache
                .map((p) => {
                    const id = escapeHtml(p.id);
                    const name = escapeHtml(p.name || p.id);
                    const on = state.selectedProfileIds.includes(p.id);
                    return `<button type="button" class="ob-profile-chip ${on ? 'is-selected' : ''}" data-ob-profile="${id}" aria-pressed="${on ? 'true' : 'false'}">${name}</button>`;
                })
                .join('');
        }

        function showImportComposer(open) {
            state.importComposerOpen = !!open;
            if (importPicker) importPicker.hidden = !!open;
            if (importSetup) importSetup.hidden = !open;
        }

        function markImportNeedsRerun() {
            if (!state.importFinished) return;
            state.importFinished = false;
            setImportRunStatus('');
            updateNextEnabled();
        }

        function resetImportSelection() {
            state.browserId = null;
            state.customProfilePath = null;
            state.importComposerOpen = false;
            state.importFinished = false;
            profilesCache = [];
            state.selectedProfileIds = [];
            if (importPreview) importPreview.textContent = '';
            setImportRunStatus('');
            showImportComposer(false);
            updateBrowserSelectionUi();
        }

        function buildOnboardingImportPayload(profile) {
            const opts = state.importOpts || {};
            const payload = {
                profileName: profile?.name || profile?.id || 'Imported',
                importFavorites: opts.importFavorites !== false,
                importBookmarks: opts.importBookmarks !== false,
                importFolders: opts.importFolders !== false,
                importOpenTabs: opts.importOpenTabs === true,
                importHistory: opts.importHistory !== false,
                importPasswords: opts.importPasswords !== false,
                importCards: opts.importCards !== false,
                importAddresses: opts.importAddresses !== false,
                importSitePermissions: opts.importSitePermissions !== false,
                importExtensions: opts.importExtensions !== false
            };
            if (state.customProfilePath) {
                payload.customProfilePath = state.customProfilePath;
            } else {
                payload.browserId = state.browserId;
                payload.sourceProfileId = profile?.id;
            }
            return payload;
        }

        const IMPORT_PREVIEW_NUMERIC_KEYS = [
            'favorites',
            'pinnedTabs',
            'tabGroups',
            'openTabs',
            'history',
            'passwords',
            'cards',
            'addresses',
            'extensions',
            'sitePermissions'
        ];

        function mergeImportPreviewTotals(base, add) {
            const out = Object.assign({}, base || {});
            if (!add) return out;
            for (const key of IMPORT_PREVIEW_NUMERIC_KEYS) {
                out[key] = (Number(out[key]) || 0) + (Number(add[key]) || 0);
            }
            return out;
        }

        function formatOnboardingImportPreview(p) {
            if (!p) return '';
            const opts = state.importOpts || {};
            const rows = [];
            const add = (labelKey, count, optKey) => {
                if (optKey && opts[optKey] === false) return;
                const n = Number(count) || 0;
                if (n <= 0) return;
                rows.push(tr(labelKey, { count: n, n }));
            };
            add('onboarding.import.preview.favorites', p.favorites, 'importFavorites');
            add('onboarding.import.preview.pinned', p.pinnedTabs, 'importBookmarks');
            add('onboarding.import.preview.groups', p.tabGroups, 'importFolders');
            add('onboarding.import.preview.tabs', p.openTabs, 'importOpenTabs');
            add('onboarding.import.preview.history', p.history, 'importHistory');
            add('onboarding.import.preview.passwords', p.passwords, 'importPasswords');
            add('onboarding.import.preview.cards', p.cards, 'importCards');
            add('onboarding.import.preview.addresses', p.addresses, 'importAddresses');
            add('onboarding.import.preview.extensions', p.extensions, 'importExtensions');
            add('onboarding.import.preview.permissions', p.sitePermissions, 'importSitePermissions');
            if (!rows.length) return tr('onboarding.import.preview.none');
            return tr('onboarding.import.previewFound', { summary: rows.join(' · ') });
        }

        function scheduleImportPreview() {
            if (!state.importComposerOpen || !importPreview) return;
            if (importPreviewTimer) window.clearTimeout(importPreviewTimer);
            importPreviewTimer = window.setTimeout(() => void refreshImportPreview(), 280);
        }

        async function refreshImportPreview() {
            if (!importPreview || !state.importComposerOpen) return;
            const profiles = profilesToImport();
            if (!profiles.length) {
                importPreview.textContent = '';
                return;
            }
            importPreview.textContent = tr('onboarding.import.scanning');
            try {
                let merged = null;
                let lastError = '';
                for (const profile of profiles) {
                    const payload = buildOnboardingImportPayload(profile);
                    if (!payload.customProfilePath && (!payload.browserId || !payload.sourceProfileId)) {
                        continue;
                    }
                    const preview = await window.electronAPI?.previewBrowserImport?.(payload);
                    if (preview?.ok && preview.preview) {
                        merged = mergeImportPreviewTotals(merged, preview.preview);
                    } else if (preview?.error) {
                        lastError = String(preview.error);
                    }
                }
                if (merged) {
                    const n = profiles.length;
                    const summary = formatOnboardingImportPreview(merged);
                    importPreview.textContent =
                        n > 1
                            ? `${tr('onboarding.import.previewAcrossProfiles', { count: n, n })} ${summary}`
                            : summary;
                } else {
                    importPreview.textContent = lastError || tr('onboarding.import.previewEmpty');
                }
            } catch (_) {
                importPreview.textContent = tr('onboarding.import.previewFail');
            }
        }

        async function pickOtherBrowser() {
            if (busy) return;
            busy = true;
            updateNextEnabled();
            try {
                const picked = await window.electronAPI?.pickBrowserApplication?.();
                if (picked?.cancelled) return;
                if (!picked?.ok || !picked.browserId) {
                    if (importPreview && picked?.error) {
                        importPreview.textContent =
                            picked.error || tr('onboarding.import.otherAppFail');
                    }
                    return;
                }
                state.customProfilePath = null;
                state.browserId = picked.browserId;
                browsersCache = mergeBrowserLists(browsersCache, [
                    {
                        id: picked.browserId,
                        name: picked.name || picked.browserId,
                        profileCount: Number(picked.profileCount) || 0
                    }
                ]);
                await loadProfiles(picked.browserId);
            } finally {
                busy = false;
                updateNextEnabled();
            }
        }

        function openImportComposerAfterProfiles() {
            renderProfileList();
            renderImportOptions();
            showImportComposer(true);
            updateBrowserSelectionUi();
            scheduleImportPreview();
            updateNextEnabled();
        }

        function updateBrowserSelectionUi() {
            if (browserList) {
                browserList.hidden = false;
                browserList.querySelectorAll('[data-ob-browser]').forEach((el) => {
                    const on = el.getAttribute('data-ob-browser') === state.browserId;
                    el.classList.toggle('is-selected', on);
                    el.setAttribute('aria-pressed', on ? 'true' : 'false');
                });
            }
            if (browserSelected) {
                if (state.browserId && state.dataMode === 'import' && state.importComposerOpen) {
                    const meta = browsersCache.find((b) => b.id === state.browserId);
                    const name = escapeHtml(
                        meta?.name ||
                            (state.browserId === 'custom' ? tr('onboarding.import.otherTitle') : state.browserId)
                    );
                    let statusKey = 'onboarding.import.pickBrowser';
                    if (profilesLoading) statusKey = 'onboarding.import.loadingProfiles';
                    else if (profilesCache.length > 0) statusKey = 'onboarding.import.profilesReady';
                    else if (!profilesLoading && profilesCache.length === 0) {
                        statusKey = 'onboarding.import.noProfiles';
                    }
                    const count = profilesToImport().length || profilesCache.length;
                    const status =
                        statusKey === 'onboarding.import.profilesReady'
                            ? tr(statusKey, { count, n: count })
                            : tr(statusKey);
                    browserSelected.hidden = false;
                    browserSelected.innerHTML = `<div class="ob-browser-selected-card" role="status">
  <span class="ob-browser-selected-name">${name}</span>
  <span class="ob-browser-selected-meta">${escapeHtml(status)}</span>
</div>`;
                } else {
                    browserSelected.hidden = true;
                    browserSelected.innerHTML = '';
                }
            }
        }

        function syncChoiceUi() {
            setPressed('[data-ob-data]', state.dataMode || '', 'data-ob-data');
            setPressed('[data-ob-profile-mode]', state.profileMode || 'all', 'data-ob-profile-mode');
            setPressed('[data-ob-ui-theme]', state.uiTheme || 'dark', 'data-ob-ui-theme');
            setPressed('[data-ob-sidebar]', state.sidebarPosition || 'left', 'data-ob-sidebar');
            setPressed('[data-ob-tab-layout]', state.tabBarLayout || 'side', 'data-ob-tab-layout');
            setPressed('[data-ob-url-bar]', state.urlBarStyle || 'standard', 'data-ob-url-bar');
            root.querySelectorAll('.ob-layout-opt').forEach((el) => {
                const tab = el.getAttribute('data-ob-tab-layout');
                const url = el.getAttribute('data-ob-url-bar');
                const on =
                    (tab && tab === state.tabBarLayout) || (url && url === state.urlBarStyle);
                el.classList.toggle('is-selected', !!on);
                el.setAttribute('aria-pressed', on ? 'true' : 'false');
            });
            if (sidebarSideRow) {
                sidebarSideRow.hidden = state.tabBarLayout !== 'side';
            }
            syncFeatureChecks();
            setThemeColor(state.themeColor);
            syncTheme();
            updateBrowserSelectionUi();

            root.querySelectorAll('[data-ob-browser]').forEach((el) => {
                const on = el.getAttribute('data-ob-browser') === state.browserId;
                el.classList.toggle('is-selected', on);
            });

            if (profileList && state.importComposerOpen) {
                profileList.querySelectorAll('[data-ob-profile]').forEach((el) => {
                    const id = el.getAttribute('data-ob-profile');
                    const on = state.selectedProfileIds.includes(id);
                    el.classList.toggle('is-selected', on);
                    el.setAttribute('aria-pressed', on ? 'true' : 'false');
                });
            }

            if (importOptionsList) {
                importOptionsList.querySelectorAll('[data-ob-import-opt]').forEach((el) => {
                    const key = el.getAttribute('data-ob-import-opt');
                    const on = state.importOpts[key] !== false;
                    el.classList.toggle('is-selected', on);
                    el.setAttribute('aria-pressed', on ? 'true' : 'false');
                });
            }
            syncDataImportUi();
        }

        function mergeBrowserLists(base, extra) {
            const out = Array.isArray(base) ? base.slice() : [];
            const indexById = new Map();
            for (const row of out) {
                if (row?.id) indexById.set(row.id, row);
            }
            for (const item of Array.isArray(extra) ? extra : []) {
                if (!item || !item.id) continue;
                const prev = indexById.get(item.id);
                if (prev) {
                    const nextCount = Number(item.profileCount) || 0;
                    const prevCount = Number(prev.profileCount) || 0;
                    if (nextCount > prevCount) prev.profileCount = nextCount;
                    if (item.name && !prev.name) prev.name = item.name;
                    if (item.userDataPath && !prev.userDataPath) prev.userDataPath = item.userDataPath;
                    continue;
                }
                out.push(item);
                indexById.set(item.id, item);
            }
            return out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
        }

        function renderBrowserListFromCache() {
            if (!browserList) return;
            if (!browsersCache.length) return;
            browserList.innerHTML = browsersCache
                .map((b) => {
                    const id = escapeHtml(b.id);
                    const name = escapeHtml(b.name || id);
                    const count =
                        Number(b.profileCount) > 0
                            ? ` <span class="ob-browser-pick-meta">${escapeHtml(
                                  tr(
                                      b.profileCount === 1
                                          ? 'onboarding.import.profileCount'
                                          : 'onboarding.import.profileCountPlural',
                                      { count: b.profileCount, n: b.profileCount }
                                  )
                              )}</span>`
                            : '';
                    return `<button type="button" class="ob-browser-pick" data-ob-browser="${id}" aria-pressed="false"><span class="ob-browser-pick-name">${name}</span>${count}</button>`;
                })
                .join('');
            browserList.innerHTML += `<button type="button" class="ob-browser-pick ob-browser-pick--other" data-ob-browser="other" aria-pressed="false">
  <span class="ob-browser-pick-name">${escapeHtml(tr('onboarding.import.otherTitle'))}</span>
  <span class="ob-browser-pick-meta">${escapeHtml(tr('onboarding.import.otherMeta'))}</span>
</button>`;
            updateBrowserSelectionUi();
        }

        function syncDataImportUi() {
            if (importInline) importInline.hidden = state.dataMode !== 'import';
        }

        function pulseEnter(el) {
            if (!el) return;
            el.classList.remove('ob-enter');
            void el.offsetWidth;
            el.classList.add('ob-enter');
            const done = () => {
                el.classList.remove('ob-enter');
                el.removeEventListener('animationend', done);
            };
            el.addEventListener('animationend', done);
        }

        function renderStepper() {
            const steps = activeSteps();
            const total = Math.max(steps.length, 1);
            const pct = Math.round(((flowIndex + 1) / total) * 100);
            if (progressFill) progressFill.style.width = `${pct}%`;
            if (stepCaption) {
                const cur = steps[flowIndex];
                stepCaption.textContent = cur
                    ? tr('onboarding.stepProgress', { current: flowIndex + 1, total })
                    : '';
            }
            if (!stepper) return;
            stepper.innerHTML = steps
                .map((s, i) => {
                    const st = i < flowIndex ? 'is-done' : i === flowIndex ? 'is-active' : '';
                    return `<button type="button" class="ob-step ${st}" data-ob-step-jump="${i}" ${i > flowIndex ? 'disabled' : ''} aria-current="${i === flowIndex ? 'step' : 'false'}">
  <span class="ob-step-num">${i < flowIndex ? '✓' : i + 1}</span>
  <span class="ob-step-label">${escapeHtml(tr(s.labelKey))}</span>
</button>`;
                })
                .join('<span class="ob-step-rule" aria-hidden="true"></span>');
        }

        function showPanel(id, { animate = false } = {}) {
            root.querySelectorAll('[data-ob-panel]').forEach((el) => {
                const on = el.getAttribute('data-ob-panel') === id;
                el.hidden = !on;
                el.classList.toggle('hidden', !on);
                if (on && animate) pulseEnter(el);
            });
        }

        function canContinue() {
            const cur = activeSteps()[flowIndex];
            if (!cur) return false;
            if (cur.id === 'license') return hasLicenseAccepted();
            if (cur.id === 'data') {
                if (state.dataMode === 'fresh') return true;
                if (state.dataMode !== 'import') return false;
                return state.importFinished === true;
            }
            if (cur.id === 'personalize') {
                return !!state.uiLanguage && !!state.themeColor && !!state.uiTheme && !!state.urlBarStyle;
            }
            if (cur.id === 'tabs') return !!state.tabBarLayout && !!state.sidebarPosition;
            return true;
        }

        function setSkipConfirmOpen(open) {
            const next = !!open;
            if (next === skipConfirmOpen) return;
            if (next && !hasLicenseAccepted()) return;
            if (next && licenseDeclineOpen) setLicenseDeclineOpen(false);
            skipConfirmOpen = next;
            if (skipConfirmCloseTimer) {
                window.clearTimeout(skipConfirmCloseTimer);
                skipConfirmCloseTimer = 0;
            }
            if (skipBtn) {
                skipBtn.setAttribute('aria-expanded', skipConfirmOpen ? 'true' : 'false');
            }

            const shell = root.querySelector('.ob-shell');
            if (!skipOverlay) {
                root.classList.toggle('is-skip-confirm', skipConfirmOpen);
                return;
            }

            if (skipConfirmOpen) {
                skipOverlay.classList.remove('is-leaving');
                skipOverlay.hidden = false;
                skipOverlay.setAttribute('aria-hidden', 'false');
                root.classList.add('is-skip-confirm');
                if (shell) {
                    shell.setAttribute('inert', '');
                    shell.setAttribute('aria-hidden', 'true');
                }
                /* Double rAF so the closed styles paint before the open transition runs. */
                requestAnimationFrame(() => {
                    requestAnimationFrame(() => {
                        if (!skipConfirmOpen || !skipOverlay) return;
                        skipOverlay.classList.add('is-open');
                    });
                });
                root.setAttribute('aria-labelledby', 'ob-skip-overlay-title');
                window.setTimeout(() => {
                    if (skipConfirmOpen) skipContinueBtn?.focus?.({ preventScroll: true });
                }, 120);
            } else {
                skipOverlay.classList.add('is-leaving');
                skipOverlay.setAttribute('aria-hidden', 'true');
                skipConfirmCloseTimer = window.setTimeout(() => {
                    skipConfirmCloseTimer = 0;
                    skipOverlay.classList.remove('is-open', 'is-leaving');
                    if (!skipConfirmOpen) skipOverlay.hidden = true;
                    root.classList.remove('is-skip-confirm');
                    if (shell) {
                        shell.removeAttribute('inert');
                        shell.removeAttribute('aria-hidden');
                    }
                    if (visible) {
                        const current =
                            step === 'welcome'
                                ? 'ob-welcome-title'
                                : step === 'license'
                                  ? 'ob-license-title'
                                  : activeSteps()[flowIndex]?.titleId || 'ob-welcome-title';
                        root.setAttribute('aria-labelledby', current);
                        skipBtn?.focus?.();
                    }
                }, 320);
            }
        }

        /** Tear down skip confirm without flashing setup - used when leaving to the app. */
        function clearSkipConfirmSilent() {
            if (skipConfirmCloseTimer) {
                window.clearTimeout(skipConfirmCloseTimer);
                skipConfirmCloseTimer = 0;
            }
            skipConfirmOpen = false;
            if (skipBtn) skipBtn.setAttribute('aria-expanded', 'false');
            // Keep covering setup until the whole overlay is gone; cleaned in finishHide.
        }

        function hasLicenseAccepted() {
            return licenseAcceptedSession === true;
        }

        function syncSkipVisibility() {
            const ok = hasLicenseAccepted();
            if (skipBtn) {
                skipBtn.hidden = false;
                skipBtn.disabled = busy || !ok;
                skipBtn.setAttribute('aria-disabled', !ok ? 'true' : 'false');
                skipBtn.title = ok ? '' : tr('onboarding.license.skipBlocked');
            }
        }

        function updateNextEnabled() {
            if (nextBtn) nextBtn.disabled = busy || !canContinue();
            if (backBtn) backBtn.disabled = busy;
            if (licenseAcceptBtn) licenseAcceptBtn.disabled = busy;
            if (licenseDeclineBtn) licenseDeclineBtn.disabled = busy;
            const onLicense = activeSteps()[flowIndex]?.id === 'license';
            const onData = activeSteps()[flowIndex]?.id === 'data';
            if (onLicense && nextBtn && !hasLicenseAccepted()) {
                nextBtn.title = tr('onboarding.license.skipBlocked');
            } else if (
                onData &&
                nextBtn &&
                state.dataMode === 'import' &&
                !state.importFinished
            ) {
                nextBtn.title = tr('onboarding.import.continueBlocked');
            } else if (nextBtn) {
                nextBtn.title = '';
            }
            syncSkipVisibility();
            if (skipConfirmBtn) skipConfirmBtn.disabled = busy;
            if (skipContinueBtn) skipContinueBtn.disabled = busy;
        }

        function syncLicenseActionUi() {
            const ok = hasLicenseAccepted();
            if (licenseAcceptBtn) {
                licenseAcceptBtn.classList.toggle('is-selected', ok);
                licenseAcceptBtn.setAttribute('aria-pressed', ok ? 'true' : 'false');
                licenseAcceptBtn.textContent = tr('onboarding.license.accept');
            }
            if (licenseDeclineBtn) {
                licenseDeclineBtn.classList.remove('is-selected');
                licenseDeclineBtn.setAttribute('aria-pressed', 'false');
            }
        }

        function revokeLicenseSession() {
            licenseAcceptedSession = false;
            syncLicenseActionUi();
            syncSkipVisibility();
        }

        async function loadLicenseText() {
            if (!licenseText || licenseLoaded) return;
            try {
                const fromMain = await window.electronAPI?.readLicenseMarkdown?.();
                const text = String(fromMain || '').trim();
                if (text) {
                    licenseText.textContent = text;
                    licenseLoaded = true;
                    return;
                }
            } catch (_) {}
            try {
                const url = new URL('../LICENSE.md', window.location.href).href;
                const res = await fetch(url, { cache: 'force-cache' });
                if (!res.ok) throw new Error(String(res.status));
                licenseText.textContent = String(await res.text()).trim();
                licenseLoaded = true;
            } catch (_) {
                licenseText.textContent = tr('onboarding.license.loadError');
            }
        }

        async function ensureBrowsersCache() {
            if (browsersKnownLoaded && browsersDiscoverDone) return browsersCache;
            if (browsersFetchPromise) return browsersFetchPromise;
            browsersLoading = true;
            browsersFetchPromise = (async () => {
                try {
                    if (!browsersKnownLoaded) {
                        const known =
                            (await window.electronAPI?.listImportableBrowsers?.()) || [];
                        browsersCache = mergeBrowserLists(browsersCache, known);
                        browsersKnownLoaded = true;
                        renderBrowserListFromCache();
                    }
                    if (!browsersDiscoverDone) {
                        const discovered =
                            (await window.electronAPI?.listImportableBrowsersDiscovered?.()) ||
                            [];
                        browsersCache = mergeBrowserLists(browsersCache, discovered);
                        browsersDiscoverDone = true;
                        renderBrowserListFromCache();
                    }
                } catch (_) {
                    if (!browsersKnownLoaded) browsersCache = [];
                } finally {
                    browsersLoading = false;
                    browsersFetchPromise = null;
                }
                return browsersCache;
            })();
            return browsersFetchPromise;
        }

        function prefetchBrowsers() {
            void ensureBrowsersCache();
        }

        function setLicenseDeclineOpen(open) {
            const next = !!open;
            if (next === licenseDeclineOpen) return;
            if (!licenseDeclineOverlay) {
                if (next) void window.electronAPI?.quitApplication?.();
                return;
            }
            if (next && skipConfirmOpen) setSkipConfirmOpen(false);
            licenseDeclineOpen = next;
            if (licenseDeclineCloseTimer) {
                window.clearTimeout(licenseDeclineCloseTimer);
                licenseDeclineCloseTimer = 0;
            }
            const shell = root.querySelector('.ob-shell');

            if (licenseDeclineOpen) {
                licenseDeclineOverlay.classList.remove('is-leaving');
                licenseDeclineOverlay.hidden = false;
                licenseDeclineOverlay.setAttribute('aria-hidden', 'false');
                root.classList.add('is-license-decline');
                if (shell) {
                    shell.setAttribute('inert', '');
                    shell.setAttribute('aria-hidden', 'true');
                }
                requestAnimationFrame(() => {
                    requestAnimationFrame(() => {
                        if (!licenseDeclineOpen || !licenseDeclineOverlay) return;
                        licenseDeclineOverlay.classList.add('is-open');
                    });
                });
                root.setAttribute('aria-labelledby', 'ob-license-decline-title');
                window.setTimeout(() => {
                    if (licenseDeclineOpen) licenseDeclineCancel?.focus?.({ preventScroll: true });
                }, 120);
            } else {
                licenseDeclineOverlay.classList.add('is-leaving');
                licenseDeclineOverlay.setAttribute('aria-hidden', 'true');
                licenseDeclineCloseTimer = window.setTimeout(() => {
                    licenseDeclineCloseTimer = 0;
                    licenseDeclineOverlay.classList.remove('is-open', 'is-leaving');
                    if (!licenseDeclineOpen) licenseDeclineOverlay.hidden = true;
                    root.classList.remove('is-license-decline');
                    if (shell) {
                        shell.removeAttribute('inert');
                        shell.removeAttribute('aria-hidden');
                    }
                    if (visible) {
                        const steps = activeSteps();
                        const current =
                            step === 'welcome'
                                ? 'ob-welcome-title'
                                : steps[flowIndex]?.titleId || 'ob-welcome-title';
                        root.setAttribute('aria-labelledby', current);
                        licenseAcceptBtn?.focus?.({ preventScroll: true });
                    }
                }, 320);
            }
        }

        async function recordLicenseAcceptance() {
            try {
                const at = Date.now();
                await host.saveSetting?.('licenseAccepted', true);
                await host.saveSetting?.('licenseAcceptedAt', at);
                if (host.settings) {
                    host.settings.licenseAccepted = true;
                    host.settings.licenseAcceptedAt = at;
                }
                licenseAcceptedSession = true;
                syncLicenseActionUi();
                syncSkipVisibility();
            } catch (_) {}
        }

        function showScreen(name, { animate = true } = {}) {
            setSkipConfirmOpen(false);
            setLicenseDeclineOpen(false);
            const prev = step;
            step = name;
            const isWelcome = name === 'welcome';
            const isFlow = name === 'flow';
            welcome?.classList.toggle('hidden', !isWelcome);
            flowScreen?.classList.toggle('hidden', !isFlow);
            if (welcome) welcome.hidden = !isWelcome;
            if (flowScreen) flowScreen.hidden = !isFlow;

            if (isWelcome) {
                root.setAttribute('aria-labelledby', 'ob-welcome-title');
                if (animate) pulseEnter(welcome);
                void refreshOnboardingI18n();
                return;
            }

            const steps = activeSteps();
            if (flowIndex >= steps.length) flowIndex = steps.length - 1;
            const current = steps[flowIndex] || steps[0];
            renderStepper();
            showPanel(current.id, { animate: animate && prev !== 'flow' });
            syncChoiceUi();
            updateNextEnabled();

            if (nextLabel) {
                nextLabel.textContent = current.id === 'ready' ? tr('onboarding.openAxis') : tr('onboarding.continue');
            }
            root.setAttribute('aria-labelledby', current.titleId);

            if (current.id === 'license') {
                void loadLicenseText();
                window.setTimeout(() => licenseAcceptBtn?.focus?.({ preventScroll: true }), 80);
            }
            if (current.id === 'data' && state.dataMode === 'import') {
                void loadBrowsers();
            }
            if (current.id === 'personalize') {
                bindLanguageControls();
                void refreshOnboardingI18n();
            }
            if (current.id === 'ready') {
                void refreshOnboardingI18n().then(() => prepareReady());
            } else {
                void refreshOnboardingI18n();
            }
            if (animate && prev === 'welcome') pulseEnter(flowScreen);
        }

        function goFlow(index) {
            const steps = activeSteps();
            const licenseIdx = steps.findIndex((s) => s.id === 'license');
            if (licenseIdx >= 0 && !hasLicenseAccepted() && index > licenseIdx) {
                index = licenseIdx;
            }
            flowIndex = Math.max(0, Math.min(steps.length - 1, index));
            showScreen('flow');
        }

        async function loadBrowsers() {
            if (!browserList) return;
            browserList.hidden = false;
            if (!browsersCache.length) {
                browserList.innerHTML = `<div class="ob-empty">${escapeHtml(tr('onboarding.import.looking'))}</div>`;
            }
            await ensureBrowsersCache();
            if (!browsersCache.length) {
                if (!state.browserId) {
                    browserList.innerHTML = `<div class="ob-empty">${escapeHtml(tr('onboarding.import.none'))}</div>`;
                    if (browserSelected) {
                        browserSelected.hidden = true;
                        browserSelected.innerHTML = '';
                    }
                }
                updateNextEnabled();
                return;
            }
            renderBrowserListFromCache();
            if (state.browserId && !browsersCache.some((b) => b.id === state.browserId)) {
                state.browserId = null;
                profilesCache = [];
            }
            if (state.browserId) void loadProfiles(state.browserId);
            updateNextEnabled();
        }

        async function loadProfiles(browserId) {
            profilesCache = [];
            state.selectedProfileIds = [];
            profilesLoading = !!browserId;
            updateBrowserSelectionUi();
            updateNextEnabled();
            if (!browserId) {
                profilesLoading = false;
                updateNextEnabled();
                return;
            }
            let list = [];
            try {
                list = (await window.electronAPI?.listBrowserImportProfiles?.(browserId)) || [];
            } catch (_) {
                list = [];
            }
            profilesCache = Array.isArray(list) ? list : [];
            profilesLoading = false;
            if (!profilesCache.length) {
                updateBrowserSelectionUi();
                updateNextEnabled();
                return;
            }
            state.profileMode = profilesCache.length > 1 ? 'pick' : 'all';
            state.selectedProfileIds = profilesCache.map((p) => p.id);
            openImportComposerAfterProfiles();
        }

        function layoutSummaryLabel() {
            const tab =
                state.tabBarLayout === 'top'
                    ? tr('onboarding.tabLayout.top')
                    : state.tabBarLayout === 'bottom'
                      ? tr('onboarding.tabLayout.bottom')
                      : tr('onboarding.tabLayout.side');
            const url =
                state.urlBarStyle === 'float' ? tr('onboarding.urlBar.float') : tr('onboarding.urlBar.standard');
            const side =
                state.tabBarLayout === 'side'
                    ? tr(state.sidebarPosition === 'right' ? 'common.right' : 'common.left')
                    : '';
            return side ? `${tab} · ${side} · ${url}` : `${tab} · ${url}`;
        }

        function prepareReady() {
            const rows = [];
            const langName =
                (global.AxisI18n && typeof global.AxisI18n.languageLabel === 'function'
                    ? global.AxisI18n.languageLabel(state.uiLanguage)
                    : '') || state.uiLanguage || 'English';
            rows.push({ label: tr('onboarding.ready.language'), value: langName });
            if (state.universalBrowserLanguage) {
                rows.push({ label: tr('onboarding.language.universalTitle'), value: tr('common.on') });
            }
            if (state.dataMode === 'import' && state.browserId) {
                const browser = browsersCache.find((b) => b.id === state.browserId);
                const n = profilesToImport().length || state.selectedProfileIds.length;
                let importVal = `${browser?.name || state.browserId}${
                    n > 0
                        ? ` (${tr(n === 1 ? 'onboarding.import.profileCount' : 'onboarding.import.profileCountPlural', { count: n, n })})`
                        : ''
                }`;
                if (state.importFinished) {
                    importVal += ` — ${tr('onboarding.ready.importDone')}`;
                }
                rows.push({
                    label: tr('onboarding.ready.import'),
                    value: importVal
                });
            } else {
                rows.push({ label: tr('onboarding.ready.data'), value: tr('onboarding.ready.fresh') });
            }
            const look =
                state.uiTheme === 'system'
                    ? tr('onboarding.ready.matchSystem')
                    : state.uiTheme === 'light'
                      ? tr('common.light')
                      : tr('common.dark');
            rows.push({ label: tr('onboarding.ready.theme'), value: look });
            const hex = String(state.themeColor || '#1a1a1a').toUpperCase();
            rows.push({
                label: tr('onboarding.look.themeColor'),
                value: hex,
                swatch: normalizeHexColor(state.themeColor)
            });
            rows.push({
                label: tr('onboarding.urlBar.title'),
                value:
                    state.urlBarStyle === 'float'
                        ? tr('onboarding.urlBar.float')
                        : tr('onboarding.urlBar.standard')
            });
            const tab =
                state.tabBarLayout === 'top'
                    ? tr('onboarding.tabLayout.top')
                    : state.tabBarLayout === 'bottom'
                      ? tr('onboarding.tabLayout.bottom')
                      : tr('onboarding.tabLayout.side');
            rows.push({ label: tr('onboarding.tabLayout.title'), value: tab });
            if (state.tabBarLayout === 'side') {
                rows.push({
                    label: tr('onboarding.look.sidebar'),
                    value:
                        state.sidebarPosition === 'right' ? tr('common.right') : tr('common.left')
                });
            }

            if (readySummary) {
                readySummary.innerHTML = rows
                    .map((r) => {
                        const valueHtml = r.swatch
                            ? `<span class="ob-summary-value ob-summary-value--swatch"><span class="ob-ready-swatch" style="background:${escapeHtml(r.swatch)}" aria-hidden="true"></span>${escapeHtml(r.value)}</span>`
                            : `<span class="ob-summary-value">${escapeHtml(r.value)}</span>`;
                        return `<div class="ob-summary-row">
  <span class="ob-summary-label">${escapeHtml(r.label)}</span>
  ${valueHtml}
</div>`;
                    })
                    .join('');
            }
            if (readyStatus) {
                readyStatus.hidden = true;
                readyStatus.textContent = '';
            }
        }

        function profilesToImport() {
            if (state.profileMode === 'all') return profilesCache.slice();
            const set = new Set(state.selectedProfileIds);
            return profilesCache.filter((p) => set.has(p.id));
        }

        function setImportRunStatus(text, { ok = false, err = false } = {}) {
            if (!importRunStatus) return;
            if (!text) {
                importRunStatus.hidden = true;
                importRunStatus.textContent = '';
                importRunStatus.classList.remove('is-ok', 'is-err');
                return;
            }
            importRunStatus.hidden = false;
            importRunStatus.textContent = text;
            importRunStatus.classList.toggle('is-ok', !!ok);
            importRunStatus.classList.toggle('is-err', !!err);
        }

        async function runImports(statusEl) {
            if (state.dataMode !== 'import' || !state.browserId) return { ok: true, count: 0 };
            const list = profilesToImport();
            if (!list.length) return { ok: false, error: tr('onboarding.import.errorNoProfiles') };
            let okCount = 0;
            const errors = [];
            const importWarnings = [];
            for (let i = 0; i < list.length; i++) {
                const p = list[i];
                const progress = tr('onboarding.import.running', {
                    name: p.name || p.id,
                    current: i + 1,
                    total: list.length
                });
                if (statusEl) {
                    statusEl.hidden = false;
                    statusEl.textContent = progress;
                } else if (readyStatus) {
                    readyStatus.hidden = false;
                    readyStatus.textContent = progress;
                }
                const payload = {
                    ...buildOnboardingImportPayload(p),
                    themeColor: state.themeColor,
                    searchEngine: state.searchEngine
                };
                try {
                    const result = await window.electronAPI?.importBrowserProfile?.(payload);
                    if (result?.ok) {
                        okCount += 1;
                        if (Array.isArray(result.warnings)) {
                            for (const warn of result.warnings) {
                                if (warn && !importWarnings.includes(warn)) importWarnings.push(warn);
                            }
                        }
                    } else {
                        errors.push(
                            result?.error ||
                                tr('onboarding.import.errorProfileFailed', { name: p.name || p.id })
                        );
                    }
                } catch (e) {
                    errors.push(String(e?.message || e));
                }
            }
            return { ok: okCount > 0, count: okCount, errors, warnings: importWarnings };
        }

        async function runImportOnDataStep() {
            if (busy || state.dataMode !== 'import' || !state.importComposerOpen) return;
            busy = true;
            if (importRunBtn) importRunBtn.disabled = true;
            setImportRunStatus(tr('onboarding.import.runningShort'), { ok: false, err: false });
            updateNextEnabled();
            try {
                const result = await runImports(importRunStatus);
                if (result.ok) {
                    state.importFinished = true;
                    let text =
                        result.count > 0
                            ? tr(
                                  result.count === 1
                                      ? 'onboarding.import.complete'
                                      : 'onboarding.import.completePlural',
                                  { count: result.count }
                              )
                            : tr('onboarding.import.completeGeneric');
                    if (Array.isArray(result.warnings) && result.warnings.length > 0) {
                        text += ` ${result.warnings[0]}`;
                    }
                    setImportRunStatus(text, { ok: true, err: false });
                } else {
                    setImportRunStatus(
                        result.errors?.[0] || result.error || tr('onboarding.import.failed'),
                        { ok: false, err: true }
                    );
                }
            } finally {
                busy = false;
                if (importRunBtn) importRunBtn.disabled = false;
                updateNextEnabled();
            }
        }

        async function persistSettings() {
            const name = String(state.greetingName || '').trim() || 'User';
            const pairs = [
                ['uiLanguage', state.uiLanguage || 'en'],
                [
                    'universalBrowserLanguage',
                    {
                        enabled: !!state.universalBrowserLanguage,
                        universalUiLanguage: state.universalUiLanguage || state.uiLanguage || 'en'
                    }
                ],
                ['universalUiLanguage', state.universalUiLanguage || state.uiLanguage || 'en'],
                ['searchEngine', state.searchEngine],
                ['themeColor', state.themeColor],
                ['uiTheme', state.uiTheme],
                ['sidebarPosition', state.sidebarPosition],
                ['tabBarLayout', state.tabBarLayout],
                ['urlBarStyle', state.urlBarStyle],
                ['ntpGreetingName', name],
                ['unpinnedClearMode', state.unpinnedClearMode || 'never'],
                ['unpinnedClearCustomMinutes', state.unpinnedClearCustomMinutes || 60],
                ...FEATURE_KEYS.map((key) => [key, !!state[key]])
            ];
            for (const [key, value] of pairs) {
                try {
                    await host.saveSetting?.(key, value);
                    if (host.settings) {
                        if (key === 'universalBrowserLanguage' && value && typeof value === 'object') {
                            host.settings.universalBrowserLanguage = !!value.enabled;
                            if (value.universalUiLanguage) {
                                host.settings.universalUiLanguage = value.universalUiLanguage;
                            }
                        } else {
                            host.settings[key] = value;
                        }
                    }
                } catch (_) {}
            }
        }

        function flushShellAfterOnboarding() {
            try {
                host.applyTabBarLayout?.();
            } catch (_) {}
            try {
                if (host.settings) host.settings.urlBarStyle = state.urlBarStyle || 'standard';
                document.body?.classList.toggle('url-bar-float', state.urlBarStyle === 'float');
            } catch (_) {}
            try {
                host.applySidebarPosition?.();
            } catch (_) {}
            try {
                host.applySidebarZoom?.();
            } catch (_) {}
            try {
                host.applyUiThemeSurfaces?.();
            } catch (_) {}
            try {
                host.applyCustomThemeFromSettings?.();
            } catch (_) {}
            try {
                host.syncAdBlockerUrlBarState?.();
            } catch (_) {}
            try {
                host.applyAiFeaturesVisibility?.();
            } catch (_) {}
            try {
                host.updateNewTabHero?.();
            } catch (_) {}
            try {
                host._setupUnpinnedClearTimer?.();
            } catch (_) {}
        }

        async function finishAndClose() {
            if (busy) return;
            busy = true;
            updateNextEnabled();
            try {
                await persistSettings();
                if (state.dataMode === 'import' && !state.importFinished) {
                    const result = await runImports();
                    if (readyStatus) {
                        readyStatus.hidden = false;
                        if (result.ok) {
                            let text =
                                result.count > 0
                                    ? tr(result.count === 1 ? 'onboarding.ready.imported' : 'onboarding.ready.importedPlural', { count: result.count })
                                    : tr('onboarding.ready.importFinished');
                            if (Array.isArray(result.warnings) && result.warnings.length > 0) {
                                text += ` ${result.warnings[0]}`;
                            }
                            readyStatus.textContent = text;
                        } else {
                            readyStatus.textContent =
                                result.error ||
                                (result.errors && result.errors[0]) ||
                                tr('onboarding.ready.importProblems');
                        }
                    }
                }
                try {
                    await host.saveSetting?.('onboardingCompleted', true);
                    await host.saveSetting?.('onboardingCompletedAt', Date.now());
                } catch (_) {}
            } finally {
                busy = false;
                hide();
            }
        }

        function finishSkip() {
            if (!hasLicenseAccepted()) return;
            void (async () => {
                try {
                    await host.saveSetting?.('onboardingCompleted', true);
                    await host.saveSetting?.('onboardingCompletedAt', Date.now());
                } catch (_) {}
                hide();
            })();
        }

        let langSelectBound = false;
        let onboardingI18nRefresh = 0;

        async function commitOnboardingLanguage(code) {
            const I = global.AxisI18n;
            if (!I) return;
            const next = I.sanitizeLocale(code) || 'en';
            const resolvedNow = I.getResolvedLocale?.() || 'en';
            const resolvedWant = I.resolveLocale?.(next) || next;
            const sameStored = state.universalBrowserLanguage
                ? next === state.universalUiLanguage
                : next === state.uiLanguage;
            if (sameStored && resolvedNow === resolvedWant && (next === 'en' || I.hasPack?.(next))) {
                return;
            }
            if (state.universalBrowserLanguage) {
                state.universalUiLanguage = next;
                state.uiLanguage = next;
            } else {
                state.uiLanguage = next;
                state.universalUiLanguage = next;
            }
            const wasBusy = busy;
            busy = true;
            try {
                await refreshOnboardingI18n({ locale: next, persist: true });
                try {
                    host.applyUiLanguage?.(next, { skipNtpWidgets: true });
                } catch (_) {}
                try {
                    host.refreshTranslatedTabTitles?.();
                    host.updateNewTabHero?.();
                } catch (_) {}
            } finally {
                busy = wasBusy;
                updateNextEnabled();
            }
        }

        async function refreshOnboardingI18n(opts = {}) {
            if (!visible) return;
            const I = global.AxisI18n;
            if (!I) return;
            const gen = ++onboardingI18nRefresh;
            const effective =
                I.sanitizeLocale(opts.locale) ||
                (state.universalBrowserLanguage
                    ? state.universalUiLanguage || state.uiLanguage || 'en'
                    : state.uiLanguage || 'en');
            state.uiLanguage = effective;
            if (state.universalBrowserLanguage) state.universalUiLanguage = effective;
            if (typeof I.ensureLocale === 'function') await I.ensureLocale(effective);
            if (gen !== onboardingI18nRefresh) return;
            I.setLocale(effective);
            if (host.settings) host.settings.uiLanguage = effective;
            I.applyToDom(document);
            if (opts.persist) {
                await host.saveSetting?.('uiLanguage', effective);
            }
            if (gen !== onboardingI18nRefresh) return;
            const langSelect = document.getElementById('ob-ui-language-select');
            if (langSelect && typeof I.fillSelect === 'function') {
                const pick = state.universalBrowserLanguage
                    ? state.universalUiLanguage || state.uiLanguage
                    : state.uiLanguage;
                I.fillSelect(langSelect, pick);
            }
            renderImportOptions();
            renderProfileList();
            renderStepper();
            syncFeatureChecks();
            syncLicenseActionUi();
            updateBrowserSelectionUi();
            if (browsersCache.length) renderBrowserListFromCache();
            if (nextLabel) {
                const cur = activeSteps()[flowIndex];
                if (cur) {
                    nextLabel.textContent =
                        cur.id === 'ready' ? tr('onboarding.openAxis') : tr('onboarding.continue');
                }
            }
            if (activeSteps()[flowIndex]?.id === 'ready') prepareReady();
            if (state.importComposerOpen) {
                scheduleImportPreview();
                if (importPreview) {
                    void refreshImportPreview();
                }
            }
        }

        function bindLanguageControls() {
            if (!visible) return;
            const langSelect = document.getElementById('ob-ui-language-select');
            if (langSelect && !langSelectBound) {
                langSelectBound = true;
                langSelect.addEventListener('change', () => {
                    if (langSelect._axisI18nFilling) return;
                    void commitOnboardingLanguage(langSelect.value);
                });
            }
            const uni = document.getElementById('ob-universal-language');
            if (uni) {
                uni.checked = !!state.universalBrowserLanguage;
                if (!uni._axisBound) {
                    uni._axisBound = true;
                    uni.addEventListener('change', () => {
                        state.universalBrowserLanguage = !!uni.checked;
                        if (state.universalBrowserLanguage) {
                            state.universalUiLanguage = state.uiLanguage || 'en';
                        }
                        void host.saveSetting?.('universalBrowserLanguage', {
                            enabled: state.universalBrowserLanguage,
                            universalUiLanguage: state.universalUiLanguage || state.uiLanguage || 'en'
                        });
                        if (host.settings) {
                            host.settings.universalBrowserLanguage = state.universalBrowserLanguage;
                            host.settings.universalUiLanguage =
                                state.universalUiLanguage || state.uiLanguage || 'en';
                            if (state.universalBrowserLanguage) {
                                host.settings.uiLanguage = host.settings.universalUiLanguage;
                            } else {
                                host.settings.uiLanguage = state.uiLanguage || 'en';
                            }
                            host.applyUiLanguage?.(host.settings.uiLanguage);
                        }
                        void refreshOnboardingI18n();
                    });
                }
            }
        }

        function applyLanguage() {
            bindLanguageControls();
            void refreshOnboardingI18n();
        }

        function show() {
            if (visible) return;
            try {
                visible = true;
                flowIndex = 0;
                busy = false;
                browsersCache = [];
                profilesCache = [];
                {
                    const I = global.AxisI18n;
                    const stored = I?.sanitizeLocale?.(host.settings?.uiLanguage) || '';
                    state.uiLanguage = stored || I?.detectSystemLocale?.() || 'en';
                }
                state.universalBrowserLanguage = host.settings?.universalBrowserLanguage === true;
                state.universalUiLanguage =
                    (global.AxisI18n?.sanitizeLocale?.(host.settings?.universalUiLanguage) ||
                        state.uiLanguage ||
                        'en');
                state.searchEngine = host.settings?.searchEngine || 'google';
                state.dataMode = null;
                state.browserId = null;
                state.customProfilePath = null;
                state.importComposerOpen = false;
                state.profileMode = 'all';
                state.selectedProfileIds = [];
                state.uiTheme =
                    host.settings?.uiTheme === 'light' || host.settings?.uiTheme === 'system'
                        ? host.settings.uiTheme
                        : 'dark';
                state.sidebarPosition = host.settings?.sidebarPosition === 'right' ? 'right' : 'left';
                {
                    const rawLayout = host.settings?.tabBarLayout;
                    state.tabBarLayout =
                        rawLayout === 'top' || rawLayout === 'bottom' ? rawLayout : 'side';
                }
                state.urlBarStyle = host.settings?.urlBarStyle === 'float' ? 'float' : 'standard';
                {
                    const raw = String(host.settings?.ntpGreetingName ?? '').trim();
                    state.greetingName = !raw || raw === 'User' ? '' : raw;
                }
                state.adBlockerEnabled = host.settings?.adBlockerEnabled !== false;
                state.aiFeaturesEnabled = host.settings?.aiFeaturesEnabled !== false;
                {
                    const rawMode = host.settings?.unpinnedClearMode || 'never';
                    const rawCustomMins = Number(host.settings?.unpinnedClearCustomMinutes);
                    state.unpinnedClearCustomMinutes = clampUnpinnedCustomMinutes(
                        Number.isFinite(rawCustomMins) ? rawCustomMins : 60
                    );
                    if (rawMode === 'app-close' || rawMode === '24h' || rawMode === 'never') {
                        state.unpinnedClearMode = rawMode;
                    } else if (rawMode === 'custom' || rawMode === 'profile-switch') {
                        state.unpinnedClearMode = 'custom';
                    } else if (UNPINNED_CLEAR_PRESET_MINUTES[rawMode]) {
                        state.unpinnedClearMode = 'custom';
                        state.unpinnedClearCustomMinutes = UNPINNED_CLEAR_PRESET_MINUTES[rawMode];
                    } else {
                        state.unpinnedClearMode = 'never';
                    }
                }
                state.importOpts = {
                    importFavorites: true,
                    importBookmarks: true,
                    importFolders: true,
                    importOpenTabs: false,
                    importHistory: true,
                    importPasswords: true,
                    importExtensions: true,
                    importCards: true,
                    importAddresses: true,
                    importSitePermissions: true
                };
                setThemeColor(host.settings?.themeColor || '#1a1a1a');
                renderImportOptions();
                syncTheme();
                syncChoiceUi();
                void refreshOnboardingI18n().then(() => applyLanguage());
                licenseAcceptedSession = false;
                browsersCache = [];
                browsersKnownLoaded = false;
                browsersDiscoverDone = false;
                browsersFetchPromise = null;
                syncLicenseActionUi();
                syncSkipVisibility();
                void loadLicenseText();
                void prefetchBrowsers();
                showScreen('welcome', { animate: true });
                root.classList.remove('hidden');
                root.hidden = false;
                root.classList.add('is-visible');
                document.body.classList.add('axis-onboarding-active');
                setAppShellSuppressed(true);
            } catch (err) {
                console.error('Onboarding show failed:', err);
                visible = false;
                document.body.classList.remove(
                    'axis-onboarding-active',
                    'axis-onboarding-leaving',
                    'axis-onboarding-revealing'
                );
                setAppShellSuppressed(false);
                root.classList.remove('is-visible');
                root.classList.add('hidden');
                root.hidden = true;
            }
        }

        function setAppShellSuppressed(on) {
            const app = document.getElementById('app');
            if (!app) return;
            if (on) {
                app.setAttribute('aria-hidden', 'true');
                app.setAttribute('inert', '');
            } else {
                app.removeAttribute('aria-hidden');
                app.removeAttribute('inert');
            }
        }

        function hide({ animate = true } = {}) {
            if (!visible) return;
            visible = false;
            const exitingFromSkip = skipConfirmOpen || root.classList.contains('is-skip-confirm');
            if (exitingFromSkip) {
                /* Keep the confirm screen covering setup so we fade straight to the app. */
                clearSkipConfirmSilent();
            } else {
                setSkipConfirmOpen(false);
            }
            const revealApp = () => {
                // Two-step opacity: hold at 0 for one frame, then fade to 1.
                document.body.classList.add('axis-onboarding-leaving');
                document.body.classList.remove('axis-onboarding-active', 'axis-onboarding-revealing');
                setAppShellSuppressed(false);
                flushShellAfterOnboarding();
                requestAnimationFrame(() => {
                    document.body.classList.add('axis-onboarding-revealing');
                    window.setTimeout(() => {
                        document.body.classList.remove(
                            'axis-onboarding-leaving',
                            'axis-onboarding-revealing'
                        );
                    }, 480);
                });
            };
            const finishHide = () => {
                root.classList.remove('is-visible', 'is-leaving', 'is-skip-confirm');
                skipOverlay?.classList.remove('is-open', 'is-leaving');
                if (skipOverlay) {
                    skipOverlay.hidden = true;
                    skipOverlay.setAttribute('aria-hidden', 'true');
                }
                const shell = root.querySelector('.ob-shell');
                if (shell) {
                    shell.removeAttribute('inert');
                    shell.removeAttribute('aria-hidden');
                }
                root.classList.add('hidden');
                root.hidden = true;
                revealApp();
            };
            if (!animate) {
                finishHide();
                return;
            }
            // Keep axis-onboarding-active until fade ends - otherwise the shell
            // pops under a translucent overlay and the leave looks glitchy.
            root.classList.add('is-leaving');
            if (exitingFromSkip) root.classList.add('is-skip-confirm');
            root.classList.remove('is-visible');
            window.setTimeout(finishHide, 460);
        }

        function shouldShow() {
            if (host.isIncognitoWindow) return false;
            if (AXIS_ONBOARDING_FORCE_EVERY_LAUNCH) return true;
            return host.settings?.onboardingCompleted !== true;
        }

        importRunBtn?.addEventListener('click', () => void runImportOnDataStep());
        startBtn?.addEventListener('click', () => goFlow(0));
        licenseAcceptBtn?.addEventListener('click', () => {
            if (busy || hasLicenseAccepted()) return;
            void (async () => {
                busy = true;
                try {
                    await recordLicenseAcceptance();
                    updateNextEnabled();
                    nextBtn?.focus?.({ preventScroll: true });
                } finally {
                    busy = false;
                    updateNextEnabled();
                }
            })();
        });
        licenseDeclineBtn?.addEventListener('click', () => {
            if (busy) return;
            if (!hasLicenseAccepted()) return;
            revokeLicenseSession();
            updateNextEnabled();
            licenseAcceptBtn?.focus?.({ preventScroll: true });
        });
        licenseDeclineCancel?.addEventListener('click', () => setLicenseDeclineOpen(false));
        licenseDeclineConfirm?.addEventListener('click', () => {
            void window.electronAPI?.quitApplication?.();
        });
        backBtn?.addEventListener('click', () => {
            if (busy) return;
            if (flowIndex <= 0) {
                showScreen('welcome');
                return;
            }
            goFlow(flowIndex - 1);
        });
        skipBtn?.addEventListener('click', () => {
            if (busy || !hasLicenseAccepted()) return;
            setSkipConfirmOpen(true);
        });
        skipConfirmBtn?.addEventListener('click', () => {
            if (busy) return;
            finishSkip();
        });
        skipContinueBtn?.addEventListener('click', () => {
            if (busy) return;
            setSkipConfirmOpen(false);
        });
        nextBtn?.addEventListener('click', () => {
            if (busy || !canContinue()) return;
            const steps = activeSteps();
            const cur = steps[flowIndex];
            void (async () => {
                if (flowIndex >= steps.length - 1) {
                    void finishAndClose();
                    return;
                }
                goFlow(flowIndex + 1);
            })();
        });

        root.addEventListener('click', (e) => {
            if (busy) return;
            const jump = e.target.closest('[data-ob-step-jump]');
            if (jump && !jump.disabled) {
                const idx = Number(jump.getAttribute('data-ob-step-jump'));
                if (Number.isFinite(idx) && idx <= flowIndex) goFlow(idx);
                return;
            }
            const dataBtn = e.target.closest('[data-ob-data]');
            if (dataBtn) {
                const mode = dataBtn.getAttribute('data-ob-data') === 'import' ? 'import' : 'fresh';
                state.dataMode = mode;
                if (mode === 'fresh') {
                    resetImportSelection();
                    state.importFinished = false;
                } else {
                    resetImportSelection();
                    state.importFinished = false;
                    void loadBrowsers();
                }
                syncChoiceUi();
                updateNextEnabled();
                return;
            }
            const browserBtn = e.target.closest('[data-ob-browser]');
            if (browserBtn) {
                const nextId = browserBtn.getAttribute('data-ob-browser');
                if (!nextId) return;
                if (nextId === 'other') {
                    void pickOtherBrowser();
                    return;
                }
                state.customProfilePath = null;
                state.browserId = nextId;
                updateBrowserSelectionUi();
                void loadProfiles(state.browserId);
                return;
            }
            const changeBrowser =
                e.target.closest('[data-ob-change-browser]') ||
                e.target.closest('#ob-import-change-browser');
            if (changeBrowser) {
                resetImportSelection();
                updateNextEnabled();
                return;
            }
            const modeBtn = e.target.closest('[data-ob-profile-mode]');
            if (modeBtn) {
                state.profileMode = modeBtn.getAttribute('data-ob-profile-mode') === 'pick' ? 'pick' : 'all';
                if (state.profileMode === 'all') {
                    state.selectedProfileIds = profilesCache.map((p) => p.id);
                }
                markImportNeedsRerun();
                syncChoiceUi();
                scheduleImportPreview();
                updateNextEnabled();
                return;
            }
            const uiBtn = e.target.closest('[data-ob-ui-theme]');
            if (uiBtn) {
                const v = uiBtn.getAttribute('data-ob-ui-theme');
                state.uiTheme = v === 'light' || v === 'system' ? v : 'dark';
                syncChoiceUi();
                updateNextEnabled();
                return;
            }
            const tabLayoutBtn = e.target.closest('[data-ob-tab-layout]');
            if (tabLayoutBtn) {
                const layout = tabLayoutBtn.getAttribute('data-ob-tab-layout');
                state.tabBarLayout =
                    layout === 'top' || layout === 'bottom' ? layout : 'side';
                syncChoiceUi();
                updateNextEnabled();
                return;
            }
            const urlBarBtn = e.target.closest('[data-ob-url-bar]');
            if (urlBarBtn) {
                state.urlBarStyle =
                    urlBarBtn.getAttribute('data-ob-url-bar') === 'float' ? 'float' : 'standard';
                syncChoiceUi();
                updateNextEnabled();
                return;
            }
            const sideBtn = e.target.closest('[data-ob-sidebar]');
            if (sideBtn) {
                state.sidebarPosition =
                    sideBtn.getAttribute('data-ob-sidebar') === 'right' ? 'right' : 'left';
                syncChoiceUi();
                updateNextEnabled();
                return;
            }
            const featureBtn = e.target.closest('[data-ob-feature]');
            if (featureBtn) {
                const key = featureBtn.getAttribute('data-ob-feature');
                if (FEATURE_KEYS.includes(key)) {
                    state[key] = !state[key];
                    syncChoiceUi();
                    updateNextEnabled();
                }
                return;
            }
            const profileChip = e.target.closest('[data-ob-profile]');
            if (profileChip) {
                const id = profileChip.getAttribute('data-ob-profile');
                if (!id) return;
                if (state.selectedProfileIds.includes(id)) {
                    if (state.selectedProfileIds.length <= 1) return;
                    state.selectedProfileIds = state.selectedProfileIds.filter((x) => x !== id);
                } else {
                    state.selectedProfileIds.push(id);
                }
                state.profileMode = 'pick';
                markImportNeedsRerun();
                renderProfileList();
                scheduleImportPreview();
                updateNextEnabled();
                return;
            }
            const importChip = e.target.closest('[data-ob-import-opt]');
            if (importChip) {
                const key = importChip.getAttribute('data-ob-import-opt');
                if (!key || !(key in state.importOpts)) return;
                state.importOpts[key] = state.importOpts[key] === false;
                markImportNeedsRerun();
                renderImportOptions();
                scheduleImportPreview();
                updateNextEnabled();
            }
        });

        themeColorInput?.addEventListener('input', () => {
            if (busy) return;
            setThemeColor(themeColorInput.value);
            updateNextEnabled();
        });
        themeHexInput?.addEventListener('input', () => {
            if (busy) return;
            const raw = String(themeHexInput.value || '').trim();
            if (!/^#?[0-9a-fA-F]{6}$/.test(raw) && !/^#?[0-9a-fA-F]{3}$/.test(raw)) return;
            setThemeColor(raw, { syncInputs: false });
            if (themeColorInput) themeColorInput.value = state.themeColor;
            updateNextEnabled();
        });
        themeHexInput?.addEventListener('blur', () => {
            setThemeColor(themeHexInput.value || state.themeColor);
            updateNextEnabled();
        });

        document.addEventListener('keydown', (e) => {
            if (!visible || busy) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                if (licenseDeclineOpen) {
                    setLicenseDeclineOpen(false);
                    return;
                }
                if (skipConfirmOpen) {
                    setSkipConfirmOpen(false);
                    return;
                }
                if (hasLicenseAccepted()) setSkipConfirmOpen(true);
                return;
            }
            if (licenseDeclineOpen && licenseDeclineOverlay) {
                if (e.key === 'Tab') {
                    const focusables = [licenseDeclineCancel, licenseDeclineConfirm].filter(Boolean);
                    if (focusables.length < 2) return;
                    const first = focusables[0];
                    const last = focusables[focusables.length - 1];
                    if (e.shiftKey && document.activeElement === first) {
                        e.preventDefault();
                        last.focus();
                    } else if (!e.shiftKey && document.activeElement === last) {
                        e.preventDefault();
                        first.focus();
                    }
                }
                return;
            }
            if (!skipConfirmOpen) return;
            if (e.key === 'Tab' && skipOverlay) {
                const focusables = [skipConfirmBtn, skipContinueBtn].filter(Boolean);
                if (focusables.length < 2) return;
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first.focus();
                }
            }
        });

        return {
            shouldShow,
            show,
            hide,
            finish: finishSkip,
            syncTheme,
            applyLanguage,
            bindLanguageControls,
            refreshOnboardingI18n,
            syncUiLanguage: (code) => {
                const I = global.AxisI18n;
                const next = I?.sanitizeLocale?.(code) || code || 'en';
                state.uiLanguage = next;
            },
            isVisible: () => visible
        };
    }

    global.AxisOnboarding = {
        FORCE_EVERY_LAUNCH: AXIS_ONBOARDING_FORCE_EVERY_LAUNCH,
        createController
    };
})(typeof window !== 'undefined' ? window : globalThis);
