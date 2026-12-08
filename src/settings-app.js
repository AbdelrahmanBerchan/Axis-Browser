        (async function() {
            async function waitForElectronAPI(timeoutMs = 5000) {
                if (typeof window.electronAPI !== 'undefined') return true;
                const start = Date.now();
                while (typeof window.electronAPI === 'undefined') {
                    if (Date.now() - start > timeoutMs) return false;
                    await new Promise((resolve) => setTimeout(resolve, 0));
                }
                return typeof window.electronAPI !== 'undefined';
            }

            if (!(await waitForElectronAPI())) {
                const mainInner = document.querySelector('.main-inner');
                if (mainInner) {
                    const msg = window.AxisI18n?.t?.('app.settingsCouldNotConnect') ||
                        'Settings could not connect to Axis. Close this tab and open Settings again.';
                    mainInner.innerHTML =
                        '<div class="empty-state" style="padding:24px;text-align:center;">' + msg + '</div>';
                }
                return;
            }

            let settingsEditingProfileId = 'personal';
            let settingsProfileMenuOpen = false;

            function escapeHtml(str) {
                if (!str) return '';
                const div = document.createElement('div');
                div.textContent = str;
                return div.innerHTML;
            }

            function axisScreenTimeBarHeightPx(totalSeconds, trackPx = 72, capSeconds = 24 * 3600) {
                const ext = window.AXIS_GESTURE_PHYSICS?.screenTimeBarHeightPx;
                if (typeof ext === 'function') return ext(totalSeconds, trackPx, capSeconds);
                if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return 1;
                const cap = Math.max(1, capSeconds);
                const t = Math.min(Math.max(0, totalSeconds), cap);
                const curved = Math.pow(t / cap, 0.52);
                return Math.max(2, Math.round(curved * trackPx));
            }

            function settingsProfileAvatarMarkup(iconId) {
                return window.AXIS_PROFILE_ICONS?.profileIconSvgMarkup?.(iconId) || '';
            }

            function closeSettingsProfileMenu() {
                const menu = document.getElementById('settings-profile-menu');
                const trigger = document.getElementById('settings-profile-trigger');
                menu?.classList.add('hidden');
                trigger?.setAttribute('aria-expanded', 'false');
                settingsProfileMenuOpen = false;
                profileMenuOutsideArmed = false;
            }

            function openSettingsProfileMenu() {
                const menu = document.getElementById('settings-profile-menu');
                const trigger = document.getElementById('settings-profile-trigger');
                menu?.classList.remove('hidden');
                trigger?.setAttribute('aria-expanded', 'true');
                settingsProfileMenuOpen = true;
                profileMenuOutsideArmed = false;
                setTimeout(() => {
                    profileMenuOutsideArmed = settingsProfileMenuOpen;
                }, 0);
            }

            function toggleSettingsProfileMenu() {
                if (settingsProfileMenuOpen) closeSettingsProfileMenu();
                else openSettingsProfileMenu();
            }

            function updateSettingsProfileTrigger(profiles, activeId, incognitoProfile) {
                const wrap = document.getElementById('settings-profile-switch');
                const rows = Array.isArray(profiles) ? profiles : [];
                const incog =
                    incognitoProfile && incognitoProfile.id
                        ? incognitoProfile
                        : { id: 'incognito', name: 'Incognito', icon: 'mask' };
                if (!wrap) return;
                const totalChoices = rows.length + 1;
                if (totalChoices < 2) {
                    wrap.classList.add('is-hidden');
                    closeSettingsProfileMenu();
                    return;
                }
                wrap.classList.remove('is-hidden');
                const active =
                    activeId === 'incognito'
                        ? incog
                        : rows.find((p) => p.id === activeId) || rows[0];
                const nameEl = document.getElementById('settings-profile-trigger-name');
                const avatarEl = document.getElementById('settings-profile-trigger-avatar');
                if (nameEl) nameEl.textContent = active?.name || active?.id || 'Profile';
                if (avatarEl) avatarEl.innerHTML = settingsProfileAvatarMarkup(active?.icon);
            }

            function wireSettingsProfileListHandlers() {
                const list = document.getElementById('settings-profile-list');
                if (!list) return;
                list.querySelectorAll('.settings-profile-row').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const id = btn.dataset.profileId;
                        if (id === settingsEditingProfileId) {
                            closeSettingsProfileMenu();
                            return;
                        }
                        if (id) void reloadSettingsForEditingProfile(id);
                    });
                });
            }

            function renderSettingsProfileList(profiles, activeId, incognitoProfile) {
                const list = document.getElementById('settings-profile-list');
                if (!list) return;
                const incog =
                    incognitoProfile && incognitoProfile.id
                        ? incognitoProfile
                        : { id: 'incognito', name: 'Incognito', icon: 'mask' };
                updateSettingsProfileTrigger(profiles, activeId, incognitoProfile);
                const rows = Array.isArray(profiles) ? profiles : [];
                const regularHtml = rows
                    .map((p) => {
                        const active = p.id === activeId;
                        const avatarMarkup = settingsProfileAvatarMarkup(p.icon);
                        return `<button type="button" class="settings-profile-row${
                            active ? ' is-active' : ''
                        }" data-profile-id="${escapeHtml(p.id)}" role="option" aria-selected="${
                            active ? 'true' : 'false'
                        }">
                            <span class="settings-profile-avatar" aria-hidden="true">${avatarMarkup}</span>
                            <span class="settings-profile-name">${escapeHtml(p.name || p.id)}</span>
                            ${active ? '<span class="settings-profile-check" aria-hidden="true">✓</span>' : ''}
                        </button>`;
                    })
                    .join('');
                const incogActive = activeId === 'incognito';
                const incogHtml = `<div class="settings-profile-divider" role="presentation">Private browsing</div>
                    <button type="button" class="settings-profile-row settings-profile-row--incognito${
                        incogActive ? ' is-active' : ''
                    }" data-profile-id="incognito" role="option" aria-selected="${incogActive ? 'true' : 'false'}">
                        <span class="settings-profile-avatar" aria-hidden="true">${settingsProfileAvatarMarkup('mask')}</span>
                        <span class="settings-profile-name">${escapeHtml(incog.name || 'Incognito')}</span>
                        ${incogActive ? '<span class="settings-profile-check" aria-hidden="true">✓</span>' : ''}
                    </button>`;
                list.innerHTML = (regularHtml || '') + incogHtml;
                wireSettingsProfileListHandlers();
            }

            const INCOG_SETTINGS_SECTIONS = new Set(['customization', 'tabbar', 'ai', 'shortcuts', 'about']);

            function isSettingsSectionAllowed(section) {
                if (settingsEditingProfileId === 'incognito') {
                    return INCOG_SETTINGS_SECTIONS.has(section);
                }
                return section !== 'incognito';
            }

            function syncSettingsNavForProfile(profileId) {
                const isIncog = profileId === 'incognito';
                document.documentElement.classList.toggle('settings-editing-incognito', isIncog);
                document.querySelectorAll('.sidebar-item[data-section]').forEach((item) => {
                    const section = item.dataset.section;
                    const hide = isIncog ? !INCOG_SETTINGS_SECTIONS.has(section) : section === 'incognito';
                    item.classList.toggle('settings-nav-hidden', hide);
                });
                const divider = document.getElementById('settings-incognito-divider');
                if (divider) divider.classList.add('settings-nav-hidden');
                const wrap = document.getElementById('settings-profile-switch');
                if (wrap) wrap.classList.remove('is-hidden');
            }

            function ensureSettingsEditingProfileContext() {
                const urlProfile = new URLSearchParams(location.search).get('profile');
                let ctx = { profileId: urlProfile || 'personal', profiles: [], incognitoProfile: null };
                try {
                    ctx = window.electronAPI?.getSettingsProfileBootstrap?.() || ctx;
                } catch (_) {}
                settingsEditingProfileId = ctx.profileId || urlProfile || 'personal';
                // Always re-render so row click handlers are attached (early mid.js paint has none).
                renderSettingsProfileList(
                    ctx.profiles || [],
                    settingsEditingProfileId,
                    ctx.incognitoProfile
                );
                syncSettingsNavForProfile(settingsEditingProfileId);
                try {
                    void window.electronAPI?.setSettingsEditingProfile?.(settingsEditingProfileId);
                    void window.electronAPI?.setSettingsUiActive?.(true);
                } catch (_) {}
            }

            ensureSettingsEditingProfileContext();

            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible') {
                    try {
                        void window.electronAPI?.setSettingsUiActive?.(true);
                    } catch (_) {}
                }
            });
            window.addEventListener('focus', () => {
                try {
                    void window.electronAPI?.setSettingsUiActive?.(true);
                } catch (_) {}
            });

            document.getElementById('settings-profile-trigger')?.addEventListener('click', (e) => {
                e.stopPropagation();
                toggleSettingsProfileMenu();
            });
            let profileMenuOutsideArmed = false;
            document.addEventListener('click', (e) => {
                if (!settingsProfileMenuOpen) return;
                if (e.target.closest('#settings-profile-switch')) return;
                if (!profileMenuOutsideArmed) return;
                closeSettingsProfileMenu();
            });
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && settingsProfileMenuOpen) closeSettingsProfileMenu();
            });

            function t(key, vars) {
                try {
                    if (window.AxisI18n) return window.AxisI18n.t(key, vars);
                } catch (_) {}
                return key;
            }

            const THEME_KEYS = ['themeColor', 'gradientColor', 'gradientEnabled', 'gradientDirection', 'transparentSites', 'siteThemeColor', 'windowChromeLight', 'uiTheme'];
            const SHORTCUT_ACTIONS = [
                { action: 'spotlight-search', labelKey: 'shortcut.newTabSpotlight' },
                { action: 'close-tab', labelKey: 'shortcut.closeTab' },
                { action: 'new-tab', labelKey: 'shortcut.newWindow' },
                { action: 'next-tab', labelKey: 'shortcut.nextTab' },
                { action: 'previous-tab', labelKey: 'shortcut.prevTab' },
                { action: 'next-profile', labelKey: 'shortcut.nextProfile' },
                { action: 'previous-profile', labelKey: 'shortcut.prevProfile' },
                { action: 'recover-tab', labelKey: 'shortcut.undo' },
                { action: 'go-back', labelKey: 'shortcut.goBack' },
                { action: 'go-forward', labelKey: 'shortcut.goForward' },
                { action: 'refresh', labelKey: 'shortcut.refresh' },
                { action: 'hard-reload', labelKey: 'shortcut.hardReload' },
                { action: 'focus-url', labelKey: 'shortcut.focusUrl' },
                { action: 'duplicate-tab', labelKey: 'shortcut.duplicateTab' },
                { action: 'add-to-favorites', labelKey: 'shortcut.addFavorite' },
                { action: 'find', labelKey: 'shortcut.find' },
                { action: 'select-all', labelKey: 'shortcut.selectAll' },
                { action: 'paste-match-style', labelKey: 'shortcut.pasteMatch' },
                { action: 'print', labelKey: 'shortcut.print' },
                { action: 'copy-url', labelKey: 'shortcut.copyUrl' },
                { action: 'copy-url-markdown', labelKey: 'shortcut.copyMd' },
                { action: 'pin-tab', labelKey: 'shortcut.pinUnpin' },
                { action: 'toggle-mute-tab', labelKey: 'shortcut.muteUnmute' },
                { action: 'zoom-in', labelKey: 'shortcut.zoomIn' },
                { action: 'zoom-out', labelKey: 'shortcut.zoomOut' },
                { action: 'reset-zoom', labelKey: 'shortcut.resetZoom' },
                { action: 'toggle-sidebar', labelKey: 'shortcut.toggleSidebar' },
                { action: 'history', labelKey: 'shortcut.openHistory' },
                { action: 'downloads', labelKey: 'shortcut.openDownloads' },
                { action: 'toggle-chat', labelKey: 'shortcut.openChat' },
                { action: 'settings', labelKey: 'shortcut.openSettings' },
                { action: 'clear-history', labelKey: 'shortcut.clearHistory' },
                { action: 'stop-loading', labelKey: 'shortcut.stopLoading' },
                { action: 'toggle-notes', labelKey: 'shortcut.toggleNotes' },
                { action: 'toggle-extensions', labelKey: 'shortcut.toggleExtensions' },
                { action: 'toggle-adblock', labelKey: 'shortcut.toggleAdblock' },
                { action: 'open-incognito-window', labelKey: 'shortcut.newIncognitoWindow' },
                { action: 'copy-title', labelKey: 'shortcut.copyTitle' },
                { action: 'open-settings-vault', labelKey: 'shortcut.openSettingsVault' },
                { action: 'open-settings-extensions', labelKey: 'shortcut.openSettingsExtensions' },
                { action: 'open-settings-permissions', labelKey: 'shortcut.openSettingsPermissions' },
                { action: 'open-settings-profiles', labelKey: 'shortcut.openSettingsProfiles' },
                { action: 'tab-volume-up', labelKey: 'shortcut.tabVolumeUp' },
                { action: 'tab-volume-down', labelKey: 'shortcut.tabVolumeDown' },
                { action: 'toggle-tab-mono', labelKey: 'shortcut.toggleTabMono' },
                { action: 'split-view-new-pane', labelKey: 'shortcut.splitNewPane' },
                { action: 'split-view-with-previous', labelKey: 'shortcut.splitWithPrevious' },
                { action: 'split-view-unsplit', labelKey: 'shortcut.splitUnsplit' },
                { action: 'split-view-close', labelKey: 'shortcut.splitClose' },
                { action: 'split-view-next-pane', labelKey: 'shortcut.splitNextPane' },
                { action: 'split-view-prev-pane', labelKey: 'shortcut.splitPrevPane' },
                ...Array.from({ length: 9 }, (_, i) => ({
                    action: 'switch-tab-' + (i + 1),
                    labelKey: 'shortcut.switchTab',
                    labelN: i + 1
                }))
            ];
            let settingsDynamicI18nReady = false;
            let _settingsReadyAt = 0;
            function applySettingsLanguage(code) {
                const I = window.AxisI18n;
                if (!I) return;
                const next = I.sanitizeLocale(code || settings.uiLanguage) || I.detectSystemLocale() || 'en';
                if (
                    next !== 'en' &&
                    typeof I.hasPack === 'function' &&
                    !I.hasPack(next) &&
                    typeof I.ensureLocale === 'function' &&
                    !applySettingsLanguage._tried?.[next]
                ) {
                    if (!applySettingsLanguage._tried) applySettingsLanguage._tried = {};
                    applySettingsLanguage._tried[next] = true;
                    void Promise.resolve(I.ensureLocale(next)).then(() => applySettingsLanguage(code));
                    return;
                }
                settings.uiLanguage = next;
                I.setLocale(next);
                I.applyToDom(document);
                I.observeDom?.(document);
                syncLanguageControls();
                syncFontControls();
                const langSel = document.getElementById('ui-language');
                if (langSel) langSel.setAttribute('aria-label', t('settings.language.title'));
                const uniSel = document.getElementById('universal-ui-language');
                if (uniSel) {
                    uniSel.setAttribute('aria-label', t('settings.language.universalPickerTitle'));
                }
                const fontSel = document.getElementById('ui-font');
                if (fontSel) fontSel.setAttribute('aria-label', t('settings.font.title'));
                const uniFontSel = document.getElementById('universal-ui-font');
                if (uniFontSel) {
                    uniFontSel.setAttribute('aria-label', t('settings.font.universalPickerTitle'));
                }
                try { renderShortcuts(); } catch (_) {}
                try { renderAiProvidersList(); } catch (_) {}
                try { renderNtpWidgetSettingsList(); } catch (_) {}
                try { populateSpeechVoices(); } catch (_) {}
                document.querySelectorAll('.sidebar-item').forEach((item) => {
                    const label = item.querySelector('span')?.textContent?.trim();
                    if (label) item.title = label;
                });
                try { renderThemeScheduleList(); } catch (_) {}
                try { void refreshAboutPane(); } catch (_) {}
                if (settingsDynamicI18nReady) {
                    try { renderSitePermissionTable(); } catch (_) {}
                    try { void loadExtensions(); } catch (_) {}
                    try { void populateHistory(); } catch (_) {}
                    try { void loadCookieSites(); } catch (_) {}
                    // Never wipe an open view/edit panel (Touch ID focus refresh used to
                    // re-render these lists and close the panel a moment after opening).
                    const vaultUiBusy =
                        !!vaultEditorMode ||
                        (typeof vaultAuthInProgress === 'number' && vaultAuthInProgress > 0) ||
                        !!document.querySelector(
                            '.vault-table-row--open, .vault-row-detail:not(.hidden), #vault-editor:not(.hidden)'
                        );
                    if (!vaultUiBusy) {
                        try { void renderVaultLogins(); } catch (_) {}
                        try { void renderVaultCards(); } catch (_) {}
                        try { void renderVaultAddresses(); } catch (_) {}
                    }
                }
            }

            function sanitizeUiFontId(raw) {
                const F = window.AxisUiFonts;
                if (F?.sanitizeId) return F.sanitizeId(raw);
                const id = String(raw || '')
                    .trim()
                    .toLowerCase();
                return id || 'default';
            }

            function applySettingsFont(code) {
                const F = window.AxisUiFonts;
                const next = sanitizeUiFontId(code || settings.uiFont);
                settings.uiFont = next;
                const stack = F?.getStack?.(next) || "'Nunito', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
                settings.uiFontStack = stack;
                try {
                    if (F?.applyToDocument) {
                        F.applyToDocument(document, next);
                    } else {
                        document.documentElement.style.setProperty('--axis-ui-font', stack);
                        document.documentElement.setAttribute('data-ui-font', next);
                    }
                } catch (_) {}
                syncFontControls();
            }

            function syncFontControls() {
                const F = window.AxisUiFonts;
                const uniOn = settings.universalBrowserFont === true;
                const profileSel = document.getElementById('ui-font');
                const universalSel = document.getElementById('universal-ui-font');
                const uniToggle = document.getElementById('universal-browser-font');
                const profileRow = profileSel?.closest?.('.axis-lang-row');
                const universalRow = document.getElementById('universal-ui-font-row');
                const tFn = (key) => {
                    try {
                        return window.AxisI18n?.t?.(key) || key;
                    } catch (_) {
                        return key;
                    }
                };

                let profileFont = sanitizeUiFontId(settings.profileUiFont || '');
                if (!settings.profileUiFont && !uniOn) {
                    profileFont = sanitizeUiFontId(settings.uiFont || 'default');
                }
                if (!profileFont) profileFont = 'default';

                const universalFont = sanitizeUiFontId(
                    settings.universalUiFont ||
                        (uniOn ? settings.uiFont : '') ||
                        universalSel?.value ||
                        profileFont ||
                        'default'
                );

                if (uniToggle) uniToggle.checked = uniOn;
                if (F?.fillSelect) {
                    if (profileSel && document.activeElement !== profileSel) {
                        F.fillSelect(profileSel, profileFont, tFn);
                    }
                    if (universalSel && document.activeElement !== universalSel) {
                        F.fillSelect(universalSel, universalFont, tFn);
                    }
                } else {
                    if (profileSel) profileSel.value = profileFont;
                    if (universalSel) universalSel.value = universalFont;
                }
                if (profileSel) {
                    profileSel.disabled = uniOn;
                    profileRow?.classList.toggle('is-disabled', uniOn);
                }
                if (universalSel) {
                    universalSel.disabled = !uniOn;
                    universalRow?.classList.toggle('is-disabled', !uniOn);
                }
            }

            function snapshotProfileUiFont() {
                if (settings.profileUiFont) return sanitizeUiFontId(settings.profileUiFont);
                const sel = document.getElementById('ui-font');
                if (sel?.value) return sanitizeUiFontId(sel.value);
                if (!settings.universalBrowserFont) {
                    return sanitizeUiFontId(settings.uiFont || 'default');
                }
                return 'default';
            }

            function syncLanguageControls() {
                const I = window.AxisI18n;
                const uniOn = settings.universalBrowserLanguage === true;
                const profileSel = document.getElementById('ui-language');
                const universalSel = document.getElementById('universal-ui-language');
                const uniToggle = document.getElementById('universal-browser-language');
                const profileRow = profileSel?.closest?.('.axis-lang-row');
                const universalRow = document.getElementById('universal-ui-language-row');

                // Prefer an explicit profile snapshot. Never fall back to the effective
                // (universal) uiLanguage while Universal is on - that is what made
                // disable rewrite the profile picker.
                let profileLang =
                    I?.sanitizeLocale?.(settings.profileUiLanguage) ||
                    '';
                if (!profileLang && profileSel && !profileSel._axisI18nFilling) {
                    profileLang = I?.sanitizeLocale?.(profileSel.value) || '';
                }
                if (!profileLang && !uniOn) {
                    profileLang = I?.sanitizeLocale?.(settings.uiLanguage) || 'en';
                }
                if (!profileLang) profileLang = 'en';

                const universalLang =
                    I?.sanitizeLocale?.(
                        settings.universalUiLanguage ||
                            (uniOn ? settings.uiLanguage : '') ||
                            settings.universalUiLanguage
                    ) ||
                    I?.sanitizeLocale?.(universalSel?.value) ||
                    profileLang ||
                    'en';

                if (uniToggle) uniToggle.checked = uniOn;

                if (I && profileSel && document.activeElement !== profileSel) {
                    I.fillSelect(profileSel, profileLang);
                }
                if (I && universalSel && document.activeElement !== universalSel) {
                    I.fillSelect(universalSel, universalLang);
                }
                if (profileSel) {
                    profileSel.disabled = uniOn;
                    profileRow?.classList.toggle('is-disabled', uniOn);
                }
                if (universalSel) {
                    universalSel.disabled = !uniOn;
                    universalRow?.classList.toggle('is-disabled', !uniOn);
                }
            }

            function snapshotProfileUiLanguage() {
                const I = window.AxisI18n;
                const fromSettings = I?.sanitizeLocale?.(settings.profileUiLanguage) || '';
                if (fromSettings) return fromSettings;
                const sel = document.getElementById('ui-language');
                const fromSel = I?.sanitizeLocale?.(sel?.value) || '';
                if (fromSel) return fromSel;
                // Only use uiLanguage when Universal is off (it is the profile language).
                if (!settings.universalBrowserLanguage) {
                    return I?.sanitizeLocale?.(settings.uiLanguage) || 'en';
                }
                return 'en';
            }
            
            const VAULT_EYE_SVG =
                '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';

            function mountVaultEyeButton(btn) {
                if (!btn) return;
                btn.innerHTML = VAULT_EYE_SVG;
            }
            
            function formatTimeAgo(timestamp) {
                const now = new Date();
                const time = new Date(timestamp);
                const diffMs = now - time;
                const diffMins = Math.floor(diffMs / 60000);
                const diffHours = Math.floor(diffMs / 3600000);
                const diffDays = Math.floor(diffMs / 86400000);
                if (diffMins < 1) return t('common.justNow');
                if (diffMins < 60) return t('common.minutesAgo', { n: diffMins });
                if (diffHours < 24) return t('common.hoursAgo', { n: diffHours });
                if (diffDays < 7) return t('common.daysAgo', { n: diffDays });
                return time.toLocaleDateString();
            }
            
            const SHORTCUT_MOD_ORDER = ['Ctrl', 'Alt', 'Shift', 'Cmd'];
            const SHORTCUT_MOD_ALIASES = {
                Control: 'Ctrl', Ctrl: 'Ctrl',
                Option: 'Alt', Alt: 'Alt', AltGr: 'Alt',
                Shift: 'Shift',
                Command: 'Cmd', Cmd: 'Cmd', Meta: 'Cmd', Super: 'Cmd',
                CommandOrControl: 'Cmd', CmdOrCtrl: 'Cmd'
            };
            const SHORTCUT_MAC_SYMBOLS = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Cmd: '⌘' };
            const SHORTCUT_KEY_SYMBOLS = {
                Up: '↑', Down: '↓', Left: '←', Right: '→',
                Enter: '↩', Return: '↩', Backspace: '⌫', Delete: '⌦',
                Escape: '⎋', Esc: '⎋', Tab: '⇥', Space: 'Space', Plus: '+',
                PageUp: '⇞', PageDown: '⇟', Home: '↖', End: '↘'
            };
            function formatShortcut(s) {
                if (!s) return '';
                const parts = String(s).split('+');
                const keys = [];
                const mods = new Set();
                for (let i = 0; i < parts.length; i++) {
                    const raw = parts[i];
                    if (raw === '' && i === parts.length - 1) {
                        keys.push('+');
                        continue;
                    }
                    if (!raw) continue;
                    const mod = SHORTCUT_MOD_ALIASES[raw];
                    if (mod) mods.add(mod);
                    else keys.push(raw);
                }
                const orderedMods = SHORTCUT_MOD_ORDER.filter((m) => mods.has(m));
                if (window.electronAPI?.platform === 'darwin') {
                    const keyText = keys.map((k) => SHORTCUT_KEY_SYMBOLS[k] || (k.length === 1 ? k.toUpperCase() : k)).join('');
                    return orderedMods.map((m) => SHORTCUT_MAC_SYMBOLS[m]).join('') + keyText;
                }
                return [...orderedMods.map((m) => (m === 'Cmd' ? 'Win' : m)), ...keys].join('+');
            }
            
            function mergeAiProvidersPreservingKeys(prevList, nextList) {
                const prev = Array.isArray(prevList) ? prevList : [];
                const next = Array.isArray(nextList) ? nextList : [];
                const prevById = new Map(
                    prev.map((p) => [String(p?.id || '').trim(), p]).filter(([id]) => id)
                );
                const out = [];
                for (const raw of next) {
                    if (!raw || typeof raw !== 'object') continue;
                    const id = String(raw.id || '').trim();
                    const prevEntry = id ? prevById.get(id) : null;
                    let apiKey = AxisAiProviders.unwrapApiKey(raw.apiKey);
                    if (!apiKey && prevEntry) apiKey = AxisAiProviders.unwrapApiKey(prevEntry.apiKey);
                    const merged = {
                        ...(prevEntry && typeof prevEntry === 'object' ? prevEntry : {}),
                        ...raw,
                        apiKey
                    };
                    const entry = AxisAiProviders.sanitizeEntry(merged);
                    if (entry) {
                        out.push(entry);
                        continue;
                    }
                    if (id && apiKey) {
                        const provider = String(merged.provider || prevEntry?.provider || '').trim();
                        const def = AxisAiProviders.getProviderDef?.(provider);
                        if (def) {
                            out.push({
                                id,
                                provider: def.id,
                                label: String(merged.label || prevEntry?.label || '').trim().slice(0, 64),
                                apiKey,
                                model: String(merged.model || prevEntry?.model || '').trim().slice(0, 120)
                            });
                        }
                    }
                }
                return out;
            }

            async function saveSetting(key, value, _notifyTheme) {
                if (typeof window.electronAPI === 'undefined') return;
                // setSetting persists and broadcasts settings-updated with the new value -
                // no second notify (that forced a slower full reload).
                await window.electronAPI.setSetting(key, value);
                if (key === 'aiProviders') {
                    const prev = Array.isArray(settings.aiProviders) ? settings.aiProviders : [];
                    settings.aiProviders = mergeAiProvidersPreservingKeys(
                        prev,
                        Array.isArray(value) ? value : []
                    );
                    return;
                }
                settings[key] = value;
            }
            
            // Load settings
            let settings = {};
            let shortcutDefaults = {};
            let shortcutOverrides = {};
            let customShortcuts = [];
            let customShortcutDraft = null;
            let customGestures = [];
            let customGestureDraft = null;
            let screenTimeSelectedDate = '';
            function gestureLabel(id) {
                const key = {
                    'swipe-left': 'settings.gestures.label.swipeLeft',
                    'swipe-right': 'settings.gestures.label.swipeRight',
                    'swipe-up': 'settings.gestures.label.swipeUp',
                    'swipe-down': 'settings.gestures.label.swipeDown',
                    'pinch-in': 'settings.gestures.label.pinchIn',
                    'pinch-out': 'settings.gestures.label.pinchOut',
                    tap: 'settings.gestures.label.tap',
                    'double-tap': 'settings.gestures.label.doubleTap',
                    'triple-tap': 'settings.gestures.label.tripleTap',
                    'long-press': 'settings.gestures.label.longPress',
                    'two-finger-tap': 'settings.gestures.label.twoFingerTap'
                }[id];
                return key ? t(key) : id;
            }
            try {
                const [loadedSettings, loadedDefaults, loadedOverrides] = await Promise.all([
                    window.electronAPI.getSettings(),
                    window.electronAPI.getDefaultShortcuts(),
                    window.electronAPI.getShortcutOverrides()
                ]);
                settings = loadedSettings || {};
                shortcutDefaults = loadedDefaults || {};
                shortcutOverrides = loadedOverrides || {};
            } catch (e) { console.error(e); }

            const bootLang = settings.uiLanguage;
            const Iboot = window.AxisI18n;
            if (Iboot?.ensureLocale && bootLang) {
                try {
                    await Iboot.ensureLocale(bootLang);
                } catch (_) {}
            }

            // Populate form
            applySettingsLanguage(settings.uiLanguage);
            applySettingsFont(settings.uiFont);
            document.getElementById('ui-theme').value =
                settings.uiTheme === 'light' || settings.uiTheme === 'system' ? settings.uiTheme : 'dark';
            function activeScheduleUiTheme() {
                if (!settings?.themeScheduleEnabled || !Array.isArray(settings.themeSchedule)) return '';
                const now = new Date();
                const mins = now.getHours() * 60 + now.getMinutes();
                let best = '';
                let bestStart = -1;
                let latest = '';
                let latestStart = -1;
                let earliest = Infinity;
                let count = 0;
                const uiOf = (row) =>
                    row?.uiTheme === 'light' || row?.uiTheme === 'dark' || row?.uiTheme === 'system'
                        ? row.uiTheme
                        : '';
                for (const row of settings.themeSchedule) {
                    const m = /^(\d{1,2})[:：](\d{2})/.exec(String(row?.start || '').trim());
                    if (!m) continue;
                    const start = Math.min(23, Number(m[1])) * 60 + Math.min(59, Number(m[2]));
                    count += 1;
                    if (start <= mins && start >= bestStart) {
                        bestStart = start;
                        best = uiOf(row);
                    }
                    if (start >= latestStart) {
                        latestStart = start;
                        latest = uiOf(row);
                    }
                    if (start < earliest) earliest = start;
                }
                if (bestStart >= 0) return best;
                if (count >= 2 && mins < earliest) return latest;
                return '';
            }
            async function resolveEffectiveUiTheme() {
                /* The Appearance control is what Settings shows. A schedule still changes the browser. */
                const chosen = settings?.uiTheme;
                if (chosen === 'light' || chosen === 'dark') return chosen;
                const pref = activeScheduleUiTheme() || chosen;
                if (pref === 'light') return 'light';
                if (pref === 'dark') return 'dark';
                if (pref === 'system') {
                    try {
                        const t = await window.electronAPI?.getSystemUiTheme?.();
                        return t === 'light' ? 'light' : 'dark';
                    } catch (_) {}
                }
                return 'dark';
            }
            function applyBootstrapLightTint() {
                const boot = window.electronAPI?.getSettingsWindowBootstrap?.();
                let isLight = boot?.effectiveUiTheme === 'light';
                if (settings.uiTheme === 'light') isLight = true;
                else if (settings.uiTheme === 'dark') isLight = false;
                const root = document.documentElement;
                root.classList.toggle('axis-dark', !isLight);
                root.classList.toggle('settings-light-tint', isLight);
                root.style.colorScheme = isLight ? 'light' : 'dark';
                const meta = document.getElementById('axis-settings-color-scheme');
                if (meta) meta.setAttribute('content', isLight ? 'light' : 'dark');
                syncNativeWindowChromeTransparency();
            }
            async function syncSettingsLightTint() {
                const isLight = (await resolveEffectiveUiTheme()) === 'light';
                const root = document.documentElement;
                root.classList.toggle('axis-dark', !isLight);
                root.classList.toggle('settings-light-tint', isLight);
                root.style.colorScheme = isLight ? 'light' : 'dark';
                const meta = document.getElementById('axis-settings-color-scheme');
                if (meta) meta.setAttribute('content', isLight ? 'light' : 'dark');
                syncNativeWindowChromeTransparency();
                paintSettingsChrome();
                root.classList.remove('axis-theme-live', 'axis-settings-tinted');
                if (activeSection === 'screentime') void renderScreenTimePane();
            }
            function syncNativeWindowChromeTransparency() {
                if (!document.documentElement.classList.contains('settings-native-window')) return;
                const raw = Number(settings?.windowChromeLight);
                const isLight = document.documentElement.classList.contains('settings-light-tint');
                axisApplyNativeWindowChromeTransparency(raw, isLight);
            }
            applyBootstrapLightTint();
            window.electronAPI?.onSystemUiThemeChanged?.(() => {
                if (settings?.uiTheme === 'system') void syncSettingsLightTint();
            });
            function normalizeTabBarLayout(raw) {
                const v = String(raw || '').trim();
                if (v === 'top' || v === 'bottom' || v === 'side') return v;
                return 'side';
            }
            function syncTabBarLayoutControls() {
                const layout = normalizeTabBarLayout(settings.tabBarLayout);
                const layoutEl = document.getElementById('tab-bar-layout');
                const sideRow = document.getElementById('sidebar-side-row');
                const zoomRow = document.getElementById('sidebar-zoom-row');
                const zoomInput = document.getElementById('sidebar-zoom');
                const zoomDesc = document.getElementById('sidebar-zoom-desc');
                const horizontal = layout === 'top' || layout === 'bottom';
                if (layoutEl) layoutEl.value = layout;
                if (sideRow) sideRow.classList.toggle('settings-subrow-hidden', horizontal);
                if (zoomRow) zoomRow.classList.toggle('settings-row-disabled', horizontal);
                if (zoomInput) zoomInput.disabled = horizontal;
                if (zoomDesc) {
                    zoomDesc.textContent = horizontal
                        ? t('settings.sidebarZoom.topDisabled')
                        : t('settings.sidebarZoom.desc');
                }
                settings.tabBarLayout = layout;
            }
            syncTabBarLayoutControls();
            document.getElementById('sidebar-position').value = settings.sidebarPosition || 'left';
            syncLanguageControls();
            syncFontControls();
            function normalizeSidebarZoom(raw) {
                const n = Number(raw);
                const v = Number.isFinite(n) ? n : 100;
                return Math.max(75, Math.min(150, Math.round(v)));
            }
            function syncSidebarZoomControl(raw) {
                const zoom = normalizeSidebarZoom(raw);
                const input = document.getElementById('sidebar-zoom');
                const label = document.getElementById('sidebar-zoom-label');
                if (input) input.value = String(zoom);
                if (label) label.textContent = zoom + '%';
                settings.sidebarZoom = zoom;
            }
            syncSidebarZoomControl(settings.sidebarZoom);
            document.getElementById('search-engine').value = settings.searchEngine || 'google';
            document.getElementById('always-show-full-url').checked = !!settings.alwaysShowFullUrl;
            const urlBarStyleSel = document.getElementById('url-bar-style');
            if (urlBarStyleSel) urlBarStyleSel.value = settings.urlBarStyle === 'float' ? 'float' : 'standard';
            const pageFillEl = document.getElementById('page-fill');
            if (pageFillEl) pageFillEl.checked = settings.pageFill === true;
            const showTidyEl = document.getElementById('show-tab-bar-tidy');
            if (showTidyEl) showTidyEl.checked = settings.showTabBarTidy !== false;
            const showClearEl = document.getElementById('show-tab-bar-clear');
            if (showClearEl) showClearEl.checked = settings.showTabBarClear !== false;
            const sleepEnabledEl = document.getElementById('sleep-tabs-enabled');
            if (sleepEnabledEl) sleepEnabledEl.checked = settings.sleepTabsEnabled !== false;
            window.__axisSyncSleepTabsAvailability?.();
            const sleepMinutesEl = document.getElementById('sleep-tabs-minutes');
            if (sleepMinutesEl) {
                const mins = Math.min(10080, Math.max(1, Number(settings.sleepTabsMinutes) || 10));
                sleepMinutesEl.value = String(mins);
            }
            const sleepUnitEl = document.getElementById('sleep-tabs-unit');
            if (sleepUnitEl) {
                const unit = settings.sleepTabsUnit;
                sleepUnitEl.value = unit === 'seconds' || unit === 'hours' ? unit : 'minutes';
            }
            const sleepExEl = document.getElementById('sleep-tabs-exceptions');
            if (sleepExEl) {
                const list = Array.isArray(settings.sleepTabsExceptions) ? settings.sleepTabsExceptions : [];
                sleepExEl.value = list.join(', ');
            }
            document.getElementById('https-only-mode').checked = !!settings.httpsOnlyMode;
            document.getElementById('ad-blocker-enabled').checked = settings.adBlockerEnabled !== false;
            document.getElementById('javascript-enabled').checked = settings.javascriptEnabled !== false;
            const unpinnedClearMode = settings.unpinnedClearMode || 'app-close';
            document.getElementById('unpinned-clear-mode').value = unpinnedClearMode;
            const unpinnedCustomMins = Math.min(10080, Math.max(1, Number(settings.unpinnedClearCustomMinutes) || 60));
            document.getElementById('unpinned-clear-custom-minutes').value = String(unpinnedCustomMins);
            function syncUnpinnedClearCustomRow() {
                const row = document.getElementById('unpinned-clear-custom-row');
                const modeEl = document.getElementById('unpinned-clear-mode');
                if (!row || !modeEl) return;
                row.classList.toggle('visible', modeEl.value === 'custom');
                row.style.removeProperty('display');
            }
            function syncGradientRowsVisibility() {
                const enabled = document.getElementById('gradient-enabled')?.checked === true;
                document.querySelectorAll('.gradient-rows').forEach((row) => {
                    row.classList.toggle('visible', enabled);
                    row.style.removeProperty('display');
                });
            }
            function formatGestureLabel(gesture) {
                return gestureLabel(gesture) || t('settings.gestures.customTitle');
            }
            function syncGesturesSettingsUi() {
                const navOn = settings.navGestureEnabled !== false;
                const sensRow = document.getElementById('nav-gesture-sensitivity')?.closest('.row');
                if (sensRow) sensRow.classList.toggle('gestures-row-disabled', !navOn);
                if (window.AxisCustomGesturesUI?.refresh) {
                    void window.AxisCustomGesturesUI.refresh();
                } else if (typeof renderCustomGesturesSection === 'function' && typeof reloadGestureState === 'function') {
                    void reloadGestureState().then(() => renderCustomGesturesSection());
                }
            }

            function syncConditionalSettingsRows() {
                syncGradientRowsVisibility();
                syncUnpinnedClearCustomRow();
                syncNtpSettingsNestedState();
                syncGesturesSettingsUi();
            }
            syncUnpinnedClearCustomRow();
            const speechEnabledEl = document.getElementById('speech-enabled');
            if (speechEnabledEl) speechEnabledEl.checked = settings.speechEnabled !== false;
            const speechRateEl = document.getElementById('speech-rate');
            if (speechRateEl) speechRateEl.value = String(settings.speechRate || 1);
            const speechPitchEl = document.getElementById('speech-pitch');
            if (speechPitchEl) speechPitchEl.value = String(settings.speechPitch || 1);

            let speechVoicePersist = settings.speechVoiceURI || '';
            async function populateSpeechVoices() {
                const sel = document.getElementById('speech-voice');
                if (!sel) return;
                let voices = [];
                try {
                    const listed = await window.electronAPI?.listSpeechVoices?.();
                    if (Array.isArray(listed) && listed.length) voices = listed;
                } catch (_) {}
                if (!voices.length && typeof window.speechSynthesis !== 'undefined') {
                    voices = window.speechSynthesis.getVoices().slice();
                }
                if (!voices.length && typeof window.speechSynthesis === 'undefined') return;
                const wasUserPick = sel.value;
                voices = voices.slice().sort((a, b) => {
                    const la = (a.lang || '').toLowerCase();
                    const lb = (b.lang || '').toLowerCase();
                    if (la !== lb) return la.localeCompare(lb);
                    return (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' });
                });
                sel.innerHTML = '';
                const defOpt = document.createElement('option');
                defOpt.value = '';
                defOpt.textContent = t('common.default');
                sel.appendChild(defOpt);
                voices.forEach((v) => {
                    const opt = document.createElement('option');
                    opt.value = v.voiceURI;
                    const tag = v.lang ? ' - ' + v.lang : '';
                    const remote = v.localService === false ? t('settings.speech.cloud') : '';
                    opt.textContent = (v.name || t('settings.speech.voice')) + tag + remote;
                    sel.appendChild(opt);
                });
                const candidates = [wasUserPick, speechVoicePersist, settings.speechVoiceURI || ''].filter(Boolean);
                let pick = '';
                for (const c of candidates) {
                    if (voices.some((v) => v.voiceURI === c)) {
                        pick = c;
                        break;
                    }
                }
                sel.value = pick;
                speechVoicePersist = pick;
            }
            populateSpeechVoices();
            if (window.speechSynthesis) {
                window.speechSynthesis.onvoiceschanged = populateSpeechVoices;
                window.speechSynthesis.getVoices();
                setTimeout(populateSpeechVoices, 250);
            }
            let themeScheduleItems = [];
            let themeScheduleEditUntil = 0;
            document.getElementById('theme-color').value = settings.themeColor || '#1a1a1a';
            document.getElementById('gradient-color').value = settings.gradientColor || '#2a2a2a';
            document.getElementById('gradient-enabled').checked = settings.gradientEnabled || false;
            document.getElementById('gradient-direction').value = settings.gradientDirection || '135deg';
            fillThemeScheduleForm();
            document.getElementById('transparent-sites').checked = !!settings.transparentSites;
            const siteThemeEl = document.getElementById('site-theme-color');
            if (siteThemeEl) siteThemeEl.checked = false;
            document.getElementById('link-preview').checked = settings.linkPreview !== false;
            const navGestureEnabledEl = document.getElementById('nav-gesture-enabled');
            const navGestureSensitivityEl = document.getElementById('nav-gesture-sensitivity');
            const navGestureSensitivityLabelEl = document.getElementById('nav-gesture-sensitivity-label');
            const profileSwipeEnabledEl = document.getElementById('profile-swipe-enabled');
            if (navGestureEnabledEl) navGestureEnabledEl.checked = settings.navGestureEnabled !== false;
            if (profileSwipeEnabledEl) profileSwipeEnabledEl.checked = settings.profileSwipeEnabled !== false;
            if (navGestureSensitivityEl) {
                const sens = Math.max(50, Math.min(150, Number(settings.navGestureSensitivity) || 100));
                navGestureSensitivityEl.value = String(sens);
                if (navGestureSensitivityLabelEl) navGestureSensitivityLabelEl.textContent = `${sens}%`;
            }

            function ensureAiProvidersFromSettings() {
                const norm = AxisAiProviders.normalizeSettings(settings);
                settings.aiProviders = norm.aiProviders;
                settings.activeAiProviderId = norm.activeAiProviderId;
            }

            async function persistAiProviders() {
                const payload = Array.isArray(settings.aiProviders)
                    ? settings.aiProviders
                          .map((p) => {
                              if (!p || typeof p !== 'object') return null;
                              const id = String(p.id || '').trim();
                              const provider = String(p.provider || '').trim();
                              const apiKey = AxisAiProviders.unwrapApiKey(p.apiKey);
                              if (!id || !provider || !apiKey) return null;
                              return {
                                  id,
                                  provider,
                                  label: String(p.label || '').trim().slice(0, 64),
                                  apiKey,
                                  model: String(p.model || '').trim().slice(0, 120)
                              };
                          })
                          .filter(Boolean)
                    : [];
                settings.aiProviders = payload;
                window.__axisAiProvidersTouchedAt = Date.now();
                await saveSetting('aiProviders', payload, false);
                window.__axisAiProvidersTouchedAt = Date.now();
                await saveSetting('activeAiProviderId', settings.activeAiProviderId || '', false);
            }

            async function migrateLegacyGroqKeyIfNeeded() {
                if (Array.isArray(settings.aiProviders) && settings.aiProviders.length) return;
                ensureAiProvidersFromSettings();
                if (!settings.aiProviders.length) return;
                await persistAiProviders();
            }
            void migrateLegacyGroqKeyIfNeeded();

            const aiProvidersList = document.getElementById('ai-providers-list');
            const aiProvidersEmpty = document.getElementById('ai-providers-empty');
            const aiProvidersToast = document.getElementById('ai-providers-toast');
            const aiProviderType = document.getElementById('ai-provider-type');
            const aiProviderLabel = document.getElementById('ai-provider-label');
            const aiProviderKey = document.getElementById('ai-provider-key');
            const aiProviderAddBtn = document.getElementById('ai-provider-add-btn');
            const aiProviderCancelBtn = document.getElementById('ai-provider-cancel-btn');
            const aiProviderOpenAddBtn = document.getElementById('ai-provider-open-add-btn');
            const aiProviderGetKeyBtn = document.getElementById('ai-provider-get-key-btn');
            const aiKeyAddBlock = document.getElementById('ai-key-add-block');
            const aiKeyToolbar = document.getElementById('ai-key-toolbar');
            const aiKeyFormTitle = document.getElementById('ai-key-form-title');
            const aiKeyFormDesc = document.getElementById('ai-key-form-desc');
            const aiProviderRevealState = new Map();
            let aiProviderEditingId = null;

            function syncAiProviderFormCopy() {
                const editing = !!aiProviderEditingId;
                if (aiKeyFormTitle) {
                    aiKeyFormTitle.textContent = editing
                        ? t('settings.ai.editKey')
                        : t('settings.aiKey.title');
                }
                if (aiKeyFormDesc) {
                    aiKeyFormDesc.textContent = editing
                        ? t('settings.ai.editKeyDesc')
                        : t('settings.aiKey.desc');
                }
                if (aiProviderAddBtn) {
                    aiProviderAddBtn.textContent = editing
                        ? t('settings.ai.saveChanges')
                        : t('settings.aiSaveKey');
                }
            }

            function aiProvidersToastMsg(message, isError) {
                if (!aiProvidersToast) return;
                aiProvidersToast.textContent = message || '';
                aiProvidersToast.classList.toggle('error', !!isError);
            }

            function populateAiProviderTypeSelect() {
                if (!aiProviderType) return;
                aiProviderType.innerHTML = '';
                AxisAiProviders.listProviderDefs().forEach((def) => {
                    const opt = document.createElement('option');
                    opt.value = def.id;
                    opt.textContent = def.freeTier ? `${def.name} (Free)` : def.name;
                    aiProviderType.appendChild(opt);
                });
            }
            populateAiProviderTypeSelect();

            function syncAiProviderAddForm() {
                const def = AxisAiProviders.getProviderDef(aiProviderType?.value || 'groq');
                if (aiProviderKey && def?.keyPlaceholder) {
                    aiProviderKey.placeholder = `Paste key (${def.keyPlaceholder})`;
                }
            }
            syncAiProviderAddForm();
            aiProviderType?.addEventListener('change', syncAiProviderAddForm);

            function syncAiProviderKeyInputType() {
                if (!aiProviderKey) return;
                aiProviderKey.type = aiProviderEditingId ? 'text' : 'password';
            }

            function setAiProviderFormOpen(open) {
                aiKeyAddBlock?.classList.toggle('hidden', !open);
                aiProviderOpenAddBtn?.classList.toggle('hidden', !!open);
                if (aiProvidersToast) {
                    if (open) {
                        aiKeyAddBlock?.appendChild(aiProvidersToast);
                    } else {
                        aiKeyToolbar?.appendChild(aiProvidersToast);
                    }
                }
            }

            function resetAiProviderForm({ closeForm = true } = {}) {
                aiProviderEditingId = null;
                aiKeyAddBlock?.classList.remove('is-editing');
                syncAiProviderFormCopy();
                aiProviderCancelBtn?.classList.add('hidden');
                if (aiProviderType) aiProviderType.value = 'groq';
                if (aiProviderLabel) aiProviderLabel.value = '';
                if (aiProviderKey) aiProviderKey.value = '';
                syncAiProviderKeyInputType();
                syncAiProviderAddForm();
                aiProvidersToastMsg('');
                if (closeForm) setAiProviderFormOpen(false);
            }

            function openAiProviderAddForm() {
                resetAiProviderForm({ closeForm: false });
                aiProviderCancelBtn?.classList.remove('hidden');
                setAiProviderFormOpen(true);
                aiProviderKey?.focus();
            }

            aiProviderOpenAddBtn?.addEventListener('click', () => openAiProviderAddForm());

            async function startEditAiProvider(entry) {
                if (!entry) return;
                aiProvidersToastMsg(t('settings.ai.waitingAuth'));
                try {
                    const ok = await window.electronAPI.vaultVerifyDevice(t('settings.ai.editKey'));
                    if (!ok) {
                        aiProvidersToastMsg(t('settings.ai.authCancelled'), true);
                        return;
                    }
                    aiProviderEditingId = entry.id;
                    aiKeyAddBlock?.classList.add('is-editing');
                    syncAiProviderFormCopy();
                    aiProviderCancelBtn?.classList.remove('hidden');
                    setAiProviderFormOpen(true);
                    if (aiProviderType) aiProviderType.value = entry.provider || 'groq';
                    if (aiProviderLabel) aiProviderLabel.value = entry.label || '';
                    if (aiProviderKey) {
                        aiProviderKey.value = AxisAiProviders.unwrapApiKey(entry.apiKey) || '';
                    }
                    syncAiProviderKeyInputType();
                    syncAiProviderAddForm();
                    renderAiProvidersList();
                    aiProvidersToastMsg('');
                    aiKeyAddBlock?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    aiProviderKey?.focus();
                } catch (e) {
                    aiProvidersToastMsg(e?.message || t('settings.ai.verifyFail'), true);
                }
            }

            aiProviderCancelBtn?.addEventListener('click', () => {
                resetAiProviderForm();
                renderAiProvidersList();
            });

            async function revealProviderKey(entry) {
                if (!entry?.apiKey) return;
                const state = aiProviderRevealState.get(entry.id);
                if (state?.revealed) {
                    aiProviderRevealState.set(entry.id, { revealed: false });
                    renderAiProvidersList();
                    return;
                }
                aiProvidersToastMsg(t('settings.ai.waitingAuth'));
                try {
                    const ok = await window.electronAPI.vaultVerifyDevice(t('settings.ai.showKey'));
                    if (!ok) {
                        aiProvidersToastMsg(t('settings.ai.authCancelled'), true);
                        return;
                    }
                    aiProviderRevealState.set(entry.id, { revealed: true });
                    aiProvidersToastMsg('');
                    renderAiProvidersList();
                } catch (e) {
                    aiProvidersToastMsg(e?.message || t('settings.ai.verifyFail'), true);
                }
            }

            function renderAiProvidersList() {
                if (!aiProvidersList) return;
                aiProvidersList.innerHTML = '';
                const list = settings.aiProviders || [];
                aiProvidersEmpty?.classList.toggle('hidden', list.length > 0);

                list.forEach((entry) => {
                    const isActive = entry.id === settings.activeAiProviderId;
                    const isEditing = entry.id === aiProviderEditingId;

                    const entryEl = document.createElement('div');
                    entryEl.className =
                        'ai-key-entry' +
                        (isActive ? ' is-active' : '') +
                        (isEditing ? ' is-editing' : '');
                    entryEl.dataset.providerId = entry.id;

                    const main = document.createElement('div');
                    main.className = 'ai-key-entry-main';

                    const labelWrap = document.createElement('div');
                    labelWrap.className = 'ai-key-entry-label';

                    const title = document.createElement('div');
                    title.className = 'row-title';
                    title.textContent = AxisAiProviders.displayName(entry);
                    labelWrap.appendChild(title);

                    if (isActive) {
                        const status = document.createElement('div');
                        status.className = 'row-desc ai-key-active-status';
                        status.textContent = t('settings.ai.active');
                        labelWrap.appendChild(status);
                    }

                    const actions = document.createElement('div');
                    actions.className = 'ai-key-entry-actions';

                    if (!isActive) {
                        const useBtn = document.createElement('button');
                        useBtn.type = 'button';
                        useBtn.className = 'secondary';
                        useBtn.textContent = t('common.use');
                        useBtn.addEventListener('click', async () => {
                            settings.activeAiProviderId = entry.id;
                            await persistAiProviders();
                            renderAiProvidersList();
                        });
                        actions.appendChild(useBtn);
                    }

                    if (!isEditing) {
                        const editBtn = document.createElement('button');
                        editBtn.type = 'button';
                        editBtn.className = 'secondary';
                        editBtn.textContent = t('common.edit');
                        editBtn.addEventListener('click', () => void startEditAiProvider(entry));
                        actions.appendChild(editBtn);
                    }

                    const removeBtn = document.createElement('button');
                    removeBtn.type = 'button';
                    removeBtn.className = 'destructive';
                    removeBtn.textContent = t('common.remove');
                    removeBtn.addEventListener('click', async () => {
                        aiProvidersToastMsg(t('settings.ai.waitingAuth'));
                        try {
                            const ok = await window.electronAPI.vaultVerifyDevice(t('settings.ai.removeKey'));
                            if (!ok) {
                                aiProvidersToastMsg(t('settings.ai.authCancelled'), true);
                                return;
                            }
                        } catch (e) {
                            aiProvidersToastMsg(e?.message || t('settings.ai.verifyFail'), true);
                            return;
                        }
                        aiProvidersToastMsg('');
                        settings.aiProviders = (settings.aiProviders || []).filter((p) => p.id !== entry.id);
                        if (settings.activeAiProviderId === entry.id) {
                            settings.activeAiProviderId = settings.aiProviders[0]?.id || null;
                        }
                        if (aiProviderEditingId === entry.id) {
                            resetAiProviderForm();
                        }
                        aiProviderRevealState.delete(entry.id);
                        await persistAiProviders();
                        renderAiProvidersList();
                    });
                    actions.appendChild(removeBtn);

                    main.appendChild(labelWrap);
                    main.appendChild(actions);

                    const maskRow = document.createElement('div');
                    maskRow.className = 'ai-key-mask-row';
                    const isRevealed = !!aiProviderRevealState.get(entry.id)?.revealed;
                    let keyDisplayEl;
                    if (isRevealed) {
                        keyDisplayEl = document.createElement('input');
                        keyDisplayEl.type = 'text';
                        keyDisplayEl.readOnly = true;
                        keyDisplayEl.className = 'ai-key-mask-display';
                        keyDisplayEl.value = AxisAiProviders.unwrapApiKey(entry.apiKey);
                        keyDisplayEl.setAttribute('aria-label', 'Saved API key (visible)');
                    } else {
                        keyDisplayEl = document.createElement('div');
                        keyDisplayEl.className = 'ai-key-mask-display';
                        keyDisplayEl.textContent = AxisAiProviders.maskApiKey(entry.apiKey, entry.provider);
                        keyDisplayEl.setAttribute('aria-label', 'Saved API key (hidden)');
                    }
                    const eyeBtn = document.createElement('button');
                    eyeBtn.type = 'button';
                    eyeBtn.className = 'vault-icon-btn';
                    eyeBtn.title = isRevealed ? t('settings.ai.hideKey') : t('settings.ai.showKey');
                    eyeBtn.setAttribute('aria-label', isRevealed ? t('settings.ai.hideKey') : t('settings.ai.showKey'));
                    eyeBtn.setAttribute('aria-pressed', isRevealed ? 'true' : 'false');
                    mountVaultEyeButton(eyeBtn);
                    eyeBtn.addEventListener('click', () => void revealProviderKey(entry));
                    maskRow.appendChild(keyDisplayEl);
                    maskRow.appendChild(eyeBtn);

                    entryEl.appendChild(main);
                    entryEl.appendChild(maskRow);
                    aiProvidersList.appendChild(entryEl);
                });
            }
            renderAiProvidersList();

            aiProviderAddBtn?.addEventListener('click', async () => {
                const provider = aiProviderType?.value || 'groq';
                let apiKey = String(aiProviderKey?.value || '').trim();
                const label = String(aiProviderLabel?.value || '').trim();

                if (aiProviderEditingId) {
                    const idx = (settings.aiProviders || []).findIndex((p) => p.id === aiProviderEditingId);
                    if (idx === -1) {
                        resetAiProviderForm();
                        renderAiProvidersList();
                        return;
                    }
                    const existing = settings.aiProviders[idx];
                    if (!apiKey) {
                        apiKey = String(existing?.apiKey || '').trim();
                    }
                    if (!apiKey) {
                        aiProvidersToastMsg(t('settings.ai.pasteKeyFirst'), true);
                        return;
                    }
                    const entry = AxisAiProviders.sanitizeEntry({
                        id: aiProviderEditingId,
                        provider,
                        label,
                        apiKey,
                        model: existing?.model || ''
                    });
                    if (!entry) {
                        aiProvidersToastMsg(t('settings.ai.saveChangesFail'), true);
                        return;
                    }
                    settings.aiProviders[idx] = entry;
                    await persistAiProviders();
                    resetAiProviderForm();
                    renderAiProvidersList();
                    aiProvidersToastMsg('API key updated');
                    return;
                }

                if (!apiKey) {
                    aiProvidersToastMsg(t('settings.ai.pasteKeyFirst'), true);
                    return;
                }

                const entry = AxisAiProviders.sanitizeEntry({
                    id: AxisAiProviders.createProviderId(),
                    provider,
                    label,
                    apiKey
                });
                if (!entry) {
                    aiProvidersToastMsg(t('settings.ai.saveKeyFail'), true);
                    return;
                }
                if (!Array.isArray(settings.aiProviders)) settings.aiProviders = [];
                settings.aiProviders.push(entry);
                settings.activeAiProviderId = entry.id;
                if (aiProviderKey) aiProviderKey.value = '';
                if (aiProviderLabel) aiProviderLabel.value = '';
                await persistAiProviders();
                renderAiProvidersList();
                aiProvidersToastMsg('API key saved');
            });

            aiProviderGetKeyBtn?.addEventListener('click', () => {
                const def = AxisAiProviders.getProviderDef(aiProviderType?.value || 'groq');
                const url = def?.signupUrl || 'https://console.groq.com/keys';
                if (window.electronAPI?.openExternalUrl) {
                    window.electronAPI.openExternalUrl(url);
                } else if (window.electronAPI?.openUrlInBrowser) {
                    window.electronAPI.openUrlInBrowser(url);
                }
            });

            const wclRaw = Number(settings.windowChromeLight);
            const wclVal = Math.max(0, Math.min(100, Number.isFinite(wclRaw) ? wclRaw : 50));
            const wclInput = document.getElementById('window-chrome-light');
            const wclLabel = document.getElementById('window-chrome-light-label');
            wclInput.value = String(wclVal);
            function formatWindowChromeLightLabel(v) {
                return `${v}%`;
            }
            wclLabel.textContent = formatWindowChromeLightLabel(wclVal);
            syncNativeWindowChromeTransparency();

            const AMBIENT_PRESET_IDS = ['rain', 'warm', 'focus', 'ocean', 'wind', 'still'];
            const screenTimeEnabledEl = document.getElementById('screen-time-enabled');
            if (screenTimeEnabledEl) screenTimeEnabledEl.checked = !!settings.screenTimeEnabled;
            document.getElementById('ambient-audio-enabled').checked = !!settings.ambientAudioEnabled;
            document.getElementById('ambient-mute-when-tab-audio').checked = !!settings.ambientMuteWhenTabAudio;
            const ambientPreset = settings.ambientAudioPreset || 'rain';
            document.getElementById('ambient-audio-preset').value = AMBIENT_PRESET_IDS.includes(ambientPreset) ? ambientPreset : 'rain';
            const ambientVolRaw = Number(settings.ambientAudioVolume);
            const ambientVol = Math.max(0, Math.min(100, Number.isFinite(ambientVolRaw) ? ambientVolRaw : 48));
            const ambientVolInput = document.getElementById('ambient-audio-volume');
            const ambientVolLabel = document.getElementById('ambient-audio-volume-label');
            ambientVolInput.value = String(ambientVol);
            ambientVolLabel.textContent = ambientVol + '%';
            function syncAmbientControlsDisabled() {
                const aOn = document.getElementById('ambient-audio-enabled').checked;
                document.getElementById('ambient-audio-preset').disabled = !aOn;
                ambientVolInput.disabled = !aOn;
                document.getElementById('ambient-mute-when-tab-audio').disabled = !aOn;
            }
            syncAmbientControlsDisabled();
            
            const setNtpCheck = (id, val) => {
                const el = document.getElementById(id);
                if (el) el.checked = !!val;
            };
            setNtpCheck('ntp-welcome-enabled', settings.ntpWelcomeEnabled !== false);
            setNtpCheck('ntp-welcome-greeting', settings.ntpWelcomeGreeting !== false);
            setNtpCheck('ntp-ai-search', settings.ntpAiSearchEnabled !== false);
            setNtpCheck('ntp-show-settings-shortcut', settings.ntpShowSettingsShortcut !== false);
            setNtpCheck('ntp-widgets-enabled', settings.ntpWidgetsEnabled === true);
            setNtpCheck('ntp-widget-backgrounds', settings.ntpWidgetBackgrounds !== false);
            setNtpCheck('ntp-show-widgets-edit-button', settings.ntpShowWidgetsEditButton !== false);
            const ntpModeSel = document.getElementById('new-tab-mode-select');
            if (ntpModeSel) {
                ntpModeSel.value = settings.newTabMode === 'spotlight' ? 'spotlight' : 'page';
            }

            const shopKeyUi = new Map();

            function renderNtpWidgetSettingsList() {
                const api = window.AxisNtpWidgets;
                const list = document.getElementById('ntp-widgets-active-list');
                if (!list) return;
                const layout = api
                    ? api.normalizeLayout(settings.ntpWidgetLayout)
                    : Array.isArray(settings.ntpWidgetLayout)
                      ? settings.ntpWidgetLayout
                      : [];
                const esc = (s) => escapeHtml(s);
                const field = (label, controlHtml) =>
                    `<div class="ntp-widget-settings-field">
  <div class="ntp-widget-settings-field-label">${esc(label)}</div>
  ${controlHtml}
</div>`;
                const card = (title, fieldsHtml) =>
                    `<div class="ntp-widget-settings-card">
  <div class="ntp-widget-settings-card-head">${esc(title)}</div>
  <div class="ntp-widget-settings-fields">${fieldsHtml}</div>
</div>`;

                const cards = [];
                const typeCounts = new Map();
                for (const w of layout) {
                    const type = api?.resolveType ? api.resolveType(w.type) : w.type;
                    if (!api?.widgetHasConfig?.(type)) continue;
                    typeCounts.set(type, (typeCounts.get(type) || 0) + 1);
                }
                const typeSeen = new Map();

                for (const w of layout) {
                    const type = api?.resolveType ? api.resolveType(w.type) : w.type;
                    if (
                        type !== 'weather' &&
                        type !== 'worldclock' &&
                        type !== 'clock' &&
                        type !== 'airquality' &&
                        type !== 'markets' &&
                        type !== 'calendar' &&
                        type !== 'shopping'
                    ) {
                        continue;
                    }
                    const baseTitle = api?.widgetLabel?.(w) || type;
                    const seen = (typeSeen.get(type) || 0) + 1;
                    typeSeen.set(type, seen);
                    const title =
                        (typeCounts.get(type) || 0) > 1 ? `${baseTitle} ${seen}` : baseTitle;
                    const wid = esc(String(w.id ?? ''));

                    if (type === 'clock') {
                        const hour12 = w.config?.hour12 !== false && w.config?.format !== '24';
                        cards.push(
                            card(
                                title,
                                field(
                                t('ntp.widget.timeFormat'),
                                `<select data-ntp-field="hour12" data-widget-id="${wid}">
      <option value="true"${hour12 ? ' selected' : ''}>${esc(t('ntp.widget.hour12'))}</option>
      <option value="false"${!hour12 ? ' selected' : ''}>${esc(t('ntp.widget.hour24'))}</option>
    </select>`
                                )
                            )
                        );
                        continue;
                    }

                    if (type === 'calendar') {
                        const weekStartsOn = Number(w.config?.weekStartsOn) === 1 ? 1 : 0;
                        const calendarSystem = api?.normalizeCalendarSystem
                            ? api.normalizeCalendarSystem(w.config?.calendarSystem)
                            : w.config?.calendarSystem || 'gregory';
                        const viewMode = api?.normalizeCalendarViewMode
                            ? api.normalizeCalendarViewMode(w.config?.viewMode)
                            : w.config?.viewMode || 'auto';
                        const calLabel = (id, fallback) => {
                            const keyMap = {
                                gregory: 'ntp.widget.gregorian',
                                'islamic-umalqura': 'ntp.widget.islamic',
                                hebrew: 'ntp.widget.hebrew',
                                persian: 'ntp.widget.persian',
                                chinese: 'ntp.widget.chinese'
                            };
                            return keyMap[id] ? t(keyMap[id]) : fallback;
                        };
                        const systems = Array.isArray(api?.calendarSystems)
                            ? api.calendarSystems.map((s) => ({
                                  ...s,
                                  label: calLabel(s.id, s.label)
                              }))
                            : [
                                  { id: 'gregory', label: t('ntp.widget.gregorian') },
                                  { id: 'islamic-umalqura', label: t('ntp.widget.islamic') },
                                  { id: 'hebrew', label: t('ntp.widget.hebrew') },
                                  { id: 'persian', label: t('ntp.widget.persian') },
                                  { id: 'chinese', label: t('ntp.widget.chinese') }
                              ];
                        const systemOpts = systems
                            .map(
                                (s) =>
                                    `<option value="${esc(s.id)}"${s.id === calendarSystem ? ' selected' : ''}>${esc(s.label)}</option>`
                            )
                            .join('');
                        cards.push(
                            card(
                                title,
                                field(
                                    t('ntp.widget.calendarType'),
                                    `<select data-ntp-field="calendarSystem" data-widget-id="${wid}">
      ${systemOpts}
    </select>`
                                ) +
                                    field(
                                        t('ntp.widget.layout'),
                                        `<select data-ntp-field="viewMode" data-widget-id="${wid}">
      <option value="auto"${viewMode === 'auto' ? ' selected' : ''}>${esc(t('ntp.widget.auto'))}</option>
      <option value="day"${viewMode === 'day' ? ' selected' : ''}>${esc(t('ntp.widget.day'))}</option>
      <option value="week"${viewMode === 'week' ? ' selected' : ''}>${esc(t('ntp.widget.week'))}</option>
      <option value="month"${viewMode === 'month' ? ' selected' : ''}>${esc(t('ntp.widget.month'))}</option>
    </select>`
                                    ) +
                                    field(
                                        t('ntp.widget.weekStarts'),
                                        `<select data-ntp-field="weekStartsOn" data-widget-id="${wid}">
      <option value="0"${weekStartsOn === 0 ? ' selected' : ''}>${esc(t('ntp.widget.sunday'))}</option>
      <option value="1"${weekStartsOn === 1 ? ' selected' : ''}>${esc(t('ntp.widget.monday'))}</option>
    </select>`
                                    )
                            )
                        );
                        continue;
                    }

                    if (type === 'shopping') {
                        const freq = window.AxisNtpWidgets?.normalizeShopFrequency
                            ? window.AxisNtpWidgets.normalizeShopFrequency(w.config?.frequency)
                            : w.config?.frequency || 'startup';
                        const freqLabel = (id, fallback) => {
                            const key = {
                                startup: 'ntp.widget.shopFreqStartup',
                                '1d': 'ntp.widget.shopFreqDay',
                                '3d': 'ntp.widget.shopFreq3Days',
                                '7d': 'ntp.widget.shopFreqWeek',
                                '14d': 'ntp.widget.shopFreq2Weeks'
                            }[id];
                            return key ? t(key) : fallback;
                        };
                        const freqOpts = [
                            ['startup', 'On Axis startup'],
                            ['1d', 'Once a day, on startup'],
                            ['3d', 'Once every 3 days, on startup'],
                            ['7d', 'Once a week, on startup'],
                            ['14d', 'Once every 2 weeks, on startup']
                        ]
                            .map(
                                ([id, fallback]) =>
                                    `<option value="${id}"${freq === id ? ' selected' : ''}>${esc(freqLabel(id, fallback))}</option>`
                            )
                            .join('');
                        const stores = api?.normalizeShopStores
                            ? api.normalizeShopStores(w.config?.stores)
                            : [];
                        const storeRows = stores
                            .map((name, idx) => {
                                const label = esc(name);
                                const upDisabled = idx === 0 ? ' disabled' : '';
                                const downDisabled = idx === stores.length - 1 ? ' disabled' : '';
                                return `<li class="ntp-ticker-row" data-ntp-shop-row data-widget-id="${wid}" data-store="${label}" data-index="${idx}">
  <div class="ntp-ticker-row-sym">${label}</div>
  <div class="ntp-ticker-row-actions">
    <button type="button" class="ntp-ticker-move" data-ntp-shop-move="up" data-widget-id="${wid}" data-store="${label}"${upDisabled} aria-label="Move ${label} up">↑</button>
    <button type="button" class="ntp-ticker-move" data-ntp-shop-move="down" data-widget-id="${wid}" data-store="${label}"${downDisabled} aria-label="Move ${label} down">↓</button>
  </div>
  <button type="button" class="ntp-ticker-remove" data-ntp-shop-remove data-widget-id="${wid}" data-store="${label}" aria-label="Remove ${label}">×</button>
</li>`;
                            })
                            .join('');
                        const entry = api?.normalizeShopKey
                            ? api.normalizeShopKey(w.config?.aiKey)
                            : w.config?.aiKey || null;
                        const keyUi = shopKeyUi.get(wid) || {};
                        const providers = window.AxisAiProviders?.listProviderDefs
                            ? window.AxisAiProviders.listProviderDefs()
                            : [];
                        const pickedProvider =
                            keyUi.editing && entry?.provider
                                ? entry.provider
                                : providers[0]?.id || 'groq';
                        const providerOpts = providers
                            .map((def) => {
                                const name = def.freeTier ? `${def.name} (Free)` : def.name;
                                return `<option value="${esc(def.id)}"${def.id === pickedProvider ? ' selected' : ''}>${esc(name)}</option>`;
                            })
                            .join('');
                        const keyPlaceholder = window.AxisAiProviders?.getProviderDef?.(pickedProvider)?.keyPlaceholder;
                        const formOpen = !!keyUi.open;
                        const revealed = !!keyUi.revealed && !!entry?.apiKey;
                        const displayName = entry
                            ? window.AxisAiProviders?.displayName
                                ? window.AxisAiProviders.displayName(entry)
                                : entry.provider
                            : '';
                        const masked = entry
                            ? window.AxisAiProviders?.maskApiKey
                                ? window.AxisAiProviders.maskApiKey(entry.apiKey, entry.provider)
                                : '••••'
                            : '';
                        const savedRow = entry
                            ? `<div class="ai-key-entry is-active${keyUi.editing ? ' is-editing' : ''}">
  <div class="ai-key-entry-main">
    <div class="ai-key-entry-label">
      <div class="row-title">${esc(displayName)}</div>
      <div class="row-desc ai-key-active-status">${esc(t('settings.ai.active'))}</div>
    </div>
    <div class="ai-key-entry-actions">
      ${keyUi.editing ? '' : `<button type="button" class="secondary" data-ntp-shop-key-edit data-widget-id="${wid}">${esc(t('common.edit'))}</button>`}
      <button type="button" class="destructive" data-ntp-shop-key-remove data-widget-id="${wid}">${esc(t('common.remove'))}</button>
    </div>
  </div>
  <div class="ai-key-mask-row">
    ${revealed
        ? `<input type="text" class="ai-key-mask-display" readonly value="${esc(entry.apiKey)}" aria-label="Saved API key (visible)">`
        : `<div class="ai-key-mask-display" aria-label="Saved API key (hidden)">${esc(masked)}</div>`}
    <button type="button" class="vault-icon-btn" data-ntp-shop-eye data-widget-id="${wid}" aria-pressed="${revealed ? 'true' : 'false'}" aria-label="${esc(revealed ? t('settings.ai.hideKey') : t('settings.ai.showKey'))}" title="${esc(revealed ? t('settings.ai.hideKey') : t('settings.ai.showKey'))}"></button>
  </div>
</div>`
                            : '';
                        const form = `<div class="ai-key-add-block${formOpen ? '' : ' hidden'}${keyUi.editing ? ' is-editing' : ''}">
  <div class="ai-key-form-head">
    <div class="row-title">${esc(keyUi.editing ? t('settings.ai.editKey') : t('settings.aiKey.title'))}</div>
  </div>
  <div class="ai-key-form-fields">
    <label class="ai-key-field">
      <span class="ai-key-field-label">${esc(t('settings.ai.provider'))}</span>
      <select class="ai-provider-type-select" data-ntp-shop-provider data-widget-id="${wid}" aria-label="${esc(t('settings.ai.provider'))}">${providerOpts}</select>
    </label>
    <label class="ai-key-field">
      <span class="ai-key-field-label">${esc(t('settings.aiLabel'))}</span>
      <input type="text" class="ai-provider-label-input" data-ntp-shop-label data-widget-id="${wid}" value="${esc(keyUi.editing ? entry?.label || '' : '')}" placeholder="${esc(t('settings.ai.labelPlaceholder'))}" autocomplete="off" spellcheck="false">
    </label>
    <label class="ai-key-field">
      <span class="ai-key-field-label">${esc(t('settings.aiApiKey'))}</span>
      <input type="${keyUi.editing ? 'text' : 'password'}" class="ai-provider-key-input" data-ntp-shop-secret data-widget-id="${wid}" value="${esc(keyUi.editing ? entry?.apiKey || '' : '')}" placeholder="${esc(keyPlaceholder ? `Paste key (${keyPlaceholder})` : t('settings.aiPasteKey'))}" autocomplete="off" spellcheck="false">
    </label>
  </div>
  <div class="ai-key-actions">
    <button type="button" data-ntp-shop-key-save data-widget-id="${wid}">${esc(keyUi.editing ? t('settings.ai.saveChanges') : t('settings.aiSaveKey'))}</button>
    <button type="button" class="secondary" data-ntp-shop-key-cancel data-widget-id="${wid}">${esc(t('common.cancel'))}</button>
    <button type="button" class="ai-key-link-btn" data-ntp-shop-key-get data-widget-id="${wid}">${esc(t('settings.ai.getKey'))}</button>
  </div>
</div>`;
                        const toast = keyUi.toast
                            ? `<p class="ai-key-toast${keyUi.error ? ' error' : ''}">${esc(keyUi.toast)}</p>`
                            : '<p class="ai-key-toast"></p>';
                        cards.push(
                            card(
                                title,
                                field(
                                    t('ntp.widget.shopProduct'),
                                    `<input type="text" data-ntp-field="product" data-widget-id="${wid}" value="${esc(w.config?.product || '')}" placeholder="${esc(t('ntp.widget.shopProductPh'))}" maxlength="160">`
                                ) +
                                    `<div class="ntp-widget-settings-field ntp-ticker-picker" data-widget-id="${wid}">
  <div class="ntp-widget-settings-field-label">${esc(t('ntp.widget.shopStores'))}</div>
  <ul class="ntp-ticker-list" data-ntp-shop-list data-widget-id="${wid}">${storeRows}</ul>
  <input type="text" class="ntp-weather-city-search" data-ntp-shop-add data-widget-id="${wid}" placeholder="${esc(t('ntp.widget.shopStorePh'))}" spellcheck="false" maxlength="40" autocomplete="off">
</div>` +
                                    field(
                                        t('ntp.widget.shopNotes'),
                                        `<textarea data-ntp-field="notes" data-widget-id="${wid}" rows="2" maxlength="500" placeholder="${esc(t('ntp.widget.shopNotesPh'))}">${esc(w.config?.notes || '')}</textarea>`
                                    ) +
                                    field(
                                        t('ntp.widget.shopPlace'),
                                        `<input type="text" data-ntp-field="place" data-widget-id="${wid}" value="${esc(w.config?.place || '')}" placeholder="${esc(t('ntp.widget.shopPlacePh'))}" maxlength="80">`
                                    ) +
                                    field(
                                        t('ntp.widget.shopWhen'),
                                        `<select data-ntp-field="frequency" data-widget-id="${wid}">${freqOpts}</select>`
                                    ) +
                                    `<div class="ntp-shop-key" data-widget-id="${wid}">
  <div class="ntp-shop-key-label">${esc(t('settings.aiApiKey'))}</div>
  ${savedRow}
  ${entry ? '' : `<div class="ai-key-toolbar${formOpen ? ' hidden' : ''}"><button type="button" class="ai-key-add-btn" data-ntp-shop-key-open data-widget-id="${wid}">${esc(t('settings.aiKey.title'))}</button></div>`}
  ${form}
  ${toast}
</div>`
                            )
                        );
                        continue;
                    }

                    if (type === 'markets') {
                        const symbols = Array.isArray(w.config?.symbols)
                            ? w.config.symbols
                            : String(w.config?.symbols || '')
                                  .split(/[\s,;]+/)
                                  .filter(Boolean);
                        const norm = api?.normalizeMarketSymbols
                            ? api.normalizeMarketSymbols(symbols)
                            : symbols.map((s) => String(s).toUpperCase()).slice(0, 8);
                        const displaySym = (s) =>
                            api?.displayMarketSymbol ? api.displayMarketSymbol(s) : s;
                        const rows = norm.length
                            ? norm
                                  .map((sym, idx) => {
                                      const label = esc(displaySym(sym));
                                      const upDisabled = idx === 0 ? ' disabled' : '';
                                      const downDisabled = idx === norm.length - 1 ? ' disabled' : '';
                                      return `<li class="ntp-ticker-row" data-ntp-ticker-row data-widget-id="${wid}" data-symbol="${esc(sym)}" data-index="${idx}">
  <div class="ntp-ticker-row-sym">${label}</div>
  <div class="ntp-ticker-row-actions">
    <button type="button" class="ntp-ticker-move" data-ntp-ticker-move="up" data-widget-id="${wid}" data-symbol="${esc(sym)}"${upDisabled} aria-label="Move ${label} up">↑</button>
    <button type="button" class="ntp-ticker-move" data-ntp-ticker-move="down" data-widget-id="${wid}" data-symbol="${esc(sym)}"${downDisabled} aria-label="Move ${label} down">↓</button>
  </div>
  <button type="button" class="ntp-ticker-remove" data-ntp-ticker-remove data-widget-id="${wid}" data-symbol="${esc(sym)}" aria-label="Remove ${label}">×</button>
</li>`;
                                  })
                                  .join('')
                            : '';
                        const empty = norm.length
                            ? ''
                            : '<div class="ntp-ticker-empty">No tickers yet - search below</div>';
                        cards.push(
                            card(
                                title,
                                `<div class="ntp-widget-settings-field ntp-ticker-picker" data-widget-id="${wid}">
  <div class="ntp-widget-settings-field-label">${esc(t('ntp.widget.tickers'))}</div>
  ${empty}
  <ul class="ntp-ticker-list" data-ntp-ticker-list data-widget-id="${wid}">${rows}</ul>
  <div class="ntp-ticker-search-wrap">
    <input type="text" class="ntp-weather-city-search" data-ntp-ticker-search data-widget-id="${wid}" placeholder="${escapeHtml(t('ntp.widget.searchTickers'))}" spellcheck="false" maxlength="40" autocomplete="off">
    <div class="ntp-ticker-results hidden" data-ntp-ticker-results role="listbox"></div>
  </div>
  <div class="ntp-widget-settings-field-hint">${esc(t('ntp.widget.tickersHint'))}</div>
</div>`
                            )
                        );
                        continue;
                    }

                    if (type === 'worldclock') {
                        const hour12 = w.config?.hour12 !== false && w.config?.format !== '24';
                        const selectedLabel = esc(
                            w.config?.placeLabel ||
                                w.config?.city ||
                                'None - search and pick a city below'
                        );
                        const fieldsHtml =
                            field(
                                t('ntp.widget.timeFormat'),
                                `<select data-ntp-field="hour12" data-widget-id="${wid}">
      <option value="true"${hour12 ? ' selected' : ''}>${esc(t('ntp.widget.hour12'))}</option>
      <option value="false"${!hour12 ? ' selected' : ''}>${esc(t('ntp.widget.hour24'))}</option>
    </select>`
                            ) +
                            `<div class="ntp-widget-settings-field ntp-city-picker" data-widget-id="${wid}">
  <div class="ntp-widget-settings-field-label">${esc(t('ntp.widget.city'))}</div>
  <div class="ntp-weather-city-selected" data-ntp-city-selected>${selectedLabel}</div>
  <input type="text" class="ntp-weather-city-search" data-ntp-city-search data-widget-id="${wid}" placeholder="${escapeHtml(t('ntp.widget.searchCities'))}" spellcheck="false" maxlength="80" autocomplete="off">
  <div class="ntp-weather-city-results hidden" data-ntp-city-results role="listbox"></div>
  <div class="ntp-widget-settings-field-hint">Type at least 2 letters, then choose a city. Time zone is set automatically.</div>
</div>`;
                        cards.push(card(title, fieldsHtml));
                        continue;
                    }

                    if (type === 'airquality') {
                        const scale = w.config?.scale === 'eu' ? 'eu' : 'us';
                        const selectedLabel = esc(
                            w.config?.placeLabel ||
                                w.config?.city ||
                                'None - search and pick a city below'
                        );
                        const fieldsHtml =
                            field(
                                'AQI scale',
                                `<select data-ntp-field="scale" data-widget-id="${wid}">
      <option value="us"${scale === 'us' ? ' selected' : ''}>US AQI</option>
      <option value="eu"${scale === 'eu' ? ' selected' : ''}>European AQI</option>
    </select>`
                            ) +
                            `<div class="ntp-widget-settings-field ntp-city-picker" data-widget-id="${wid}">
  <div class="ntp-widget-settings-field-label">${esc(t('ntp.widget.city'))}</div>
  <div class="ntp-weather-city-selected" data-ntp-city-selected>${selectedLabel}</div>
  <input type="text" class="ntp-weather-city-search" data-ntp-city-search data-widget-id="${wid}" placeholder="${escapeHtml(t('ntp.widget.searchCities'))}" spellcheck="false" maxlength="80" autocomplete="off">
  <div class="ntp-weather-city-results hidden" data-ntp-city-results role="listbox"></div>
  <div class="ntp-widget-settings-field-hint">Type at least 2 letters, then choose a city. Air quality updates automatically.</div>
</div>`;
                        cards.push(card(title, fieldsHtml));
                        continue;
                    }

                    const unit = String(w.config?.unit || 'C').toUpperCase() === 'F' ? 'F' : 'C';
                    const selectedLabel = esc(
                        w.config?.placeLabel || w.config?.city || 'None - search and pick a city below'
                    );
                    const fieldsHtml =
                        field(
                            t('ntp.widget.tempUnit'),
                            `<select data-ntp-field="unit" data-widget-id="${wid}">
      <option value="C"${unit === 'C' ? ' selected' : ''}>°C</option>
      <option value="F"${unit === 'F' ? ' selected' : ''}>°F</option>
    </select>`
                        ) +
                        `<div class="ntp-widget-settings-field ntp-city-picker" data-widget-id="${wid}">
  <div class="ntp-widget-settings-field-label">${esc(t('ntp.widget.city'))}</div>
  <div class="ntp-weather-city-selected" data-ntp-city-selected>${selectedLabel}</div>
  <input type="text" class="ntp-weather-city-search" data-ntp-city-search data-widget-id="${wid}" placeholder="${escapeHtml(t('ntp.widget.searchCities'))}" spellcheck="false" maxlength="80" autocomplete="off">
  <div class="ntp-weather-city-results hidden" data-ntp-city-results role="listbox"></div>
  <div class="ntp-widget-settings-field-hint">Type at least 2 letters, then choose a city from the list. Weather updates automatically.</div>
</div>`;
                    cards.push(card(title, fieldsHtml));
                }

                list.replaceChildren();
                const combined = cards.join('');
                if (!combined) {
                    const empty = document.createElement('div');
                    empty.className = 'ntp-widgets-settings-empty';
                    empty.textContent = t('ntp.widget.settingsEmpty');
                    list.appendChild(empty);
                } else {
                    const tpl = document.createElement('template');
                    tpl.innerHTML = combined;
                    list.appendChild(tpl.content);
                }
                list.querySelectorAll('[data-ntp-shop-eye]').forEach((btn) => mountVaultEyeButton(btn));
            }

            function syncNtpWidgetSettingsFields() {
                const widgetsOn = document.getElementById('ntp-widgets-enabled')?.checked === true;
                document.getElementById('ntp-widgets-subgroup')?.classList.toggle('visible', widgetsOn);
                renderNtpWidgetSettingsList();
            }
            syncNtpWidgetSettingsFields();

            async function patchNtpWidgetConfigById(widgetId, patch) {
                const api = window.AxisNtpWidgets;
                let layout = api
                    ? api.normalizeLayout(settings.ntpWidgetLayout)
                    : Array.isArray(settings.ntpWidgetLayout)
                      ? settings.ntpWidgetLayout
                      : [];
                const w = layout.find((x) => x.id === widgetId);
                if (!w) return;
                w.config = { ...(w.config || {}), ...patch };
                for (const k of Object.keys(w.config)) {
                    if (w.config[k] === undefined) delete w.config[k];
                }
                if (patch.url != null) {
                    const url = String(patch.url || '').trim();
                    w.config.urlLabel = url.replace(/^https?:\/\//, '').split('/')[0];
                }
                settings.ntpWidgetLayout = layout.map((item) => ({
                    id: item.id,
                    type: item.type,
                    col: item.col,
                    row: item.row,
                    colSpan: item.colSpan,
                    rowSpan: item.rowSpan,
                    config: item.config ? { ...item.config } : {}
                }));
                await saveSetting('ntpWidgetLayout', settings.ntpWidgetLayout, false);
            }

            function getNtpTickerSymbols(widgetId) {
                const api = window.AxisNtpWidgets;
                const layout = api
                    ? api.normalizeLayout(settings.ntpWidgetLayout)
                    : Array.isArray(settings.ntpWidgetLayout)
                      ? settings.ntpWidgetLayout
                      : [];
                const w = layout.find((x) => x.id === widgetId);
                if (!w) return [];
                return api?.normalizeMarketSymbols
                    ? api.normalizeMarketSymbols(w.config?.symbols)
                    : [];
            }

            async function setNtpTickerSymbols(widgetId, symbols) {
                const api = window.AxisNtpWidgets;
                const next = api?.normalizeMarketSymbols
                    ? api.normalizeMarketSymbols(symbols)
                    : (Array.isArray(symbols) ? symbols : []).slice(0, 8);
                await patchNtpWidgetConfigById(widgetId, { symbols: next });
                renderNtpWidgetSettingsList();
            }

            function getNtpShopStores(widgetId) {
                const api = window.AxisNtpWidgets;
                const layout = api
                    ? api.normalizeLayout(settings.ntpWidgetLayout)
                    : Array.isArray(settings.ntpWidgetLayout)
                      ? settings.ntpWidgetLayout
                      : [];
                const w = layout.find((x) => x.id === widgetId);
                if (!w) return [];
                return api?.normalizeShopStores ? api.normalizeShopStores(w.config?.stores) : [];
            }

            async function setNtpShopStores(widgetId, stores) {
                const api = window.AxisNtpWidgets;
                const next = api?.normalizeShopStores
                    ? api.normalizeShopStores(stores)
                    : (Array.isArray(stores) ? stores : []).slice(0, 8);
                await patchNtpWidgetConfigById(widgetId, {
                    stores: next,
                    lastResult: undefined,
                    lastScanAt: undefined,
                    lastAttemptAt: undefined,
                    lastAttemptSig: undefined
                });
                renderNtpWidgetSettingsList();
            }

            async function moveNtpShopStore(widgetId, name, delta) {
                const list = getNtpShopStores(widgetId);
                const from = list.findIndex((item) => item.toLowerCase() === String(name || '').toLowerCase());
                if (from < 0) return;
                const to = from + delta;
                if (to < 0 || to >= list.length) return;
                const next = list.slice();
                const [item] = next.splice(from, 1);
                next.splice(to, 0, item);
                await setNtpShopStores(widgetId, next);
            }

            async function moveNtpTicker(widgetId, symbol, delta) {
                const list = getNtpTickerSymbols(widgetId);
                const from = list.indexOf(symbol);
                if (from < 0) return;
                const to = from + delta;
                if (to < 0 || to >= list.length) return;
                const next = list.slice();
                const [item] = next.splice(from, 1);
                next.splice(to, 0, item);
                await setNtpTickerSymbols(widgetId, next);
            }

            async function removeNtpWidgetById(widgetId) {
                const api = window.AxisNtpWidgets;
                let layout = api
                    ? api.normalizeLayout(settings.ntpWidgetLayout)
                    : Array.isArray(settings.ntpWidgetLayout)
                      ? settings.ntpWidgetLayout
                      : [];
                layout = layout.filter((w) => w.id !== widgetId);
                settings.ntpWidgetLayout = layout;
                await saveSetting('ntpWidgetLayout', settings.ntpWidgetLayout, false);
                renderNtpWidgetSettingsList();
            }

            function syncAiFeaturesSettingsUi() {
                const on = settings.aiFeaturesEnabled !== false;
                const toggle = document.getElementById('ai-features-enabled');
                if (toggle) toggle.checked = on;
                document.getElementById('ai-features-details')?.classList.toggle('hidden', !on);
            }
            syncAiFeaturesSettingsUi();
            const ntpGreetingNameInput = document.getElementById('ntp-greeting-name');
            if (ntpGreetingNameInput) {
                const storedName = String(settings.ntpGreetingName ?? '').trim();
                ntpGreetingNameInput.value = storedName === 'User' ? '' : storedName;
            }

            function syncNtpSettingsNestedState() {
                const welcomeOn = document.getElementById('ntp-welcome-enabled')?.checked !== false;
                document.getElementById('ntp-welcome-subgroup')?.classList.toggle('visible', welcomeOn);
            }
            syncNtpSettingsNestedState();
            syncUnpinnedClearCustomRow();
            syncGradientRowsVisibility();
            
            function themeGradientDirs() {
                return [
                    ['to right', t('common.right')],
                    ['to left', t('common.left')],
                    ['to bottom', t('settings.gradient.bottom')],
                    ['to top', t('settings.gradient.top')],
                    ['135deg', t('settings.gradient.diagonal')]
                ];
            }
            function themeHexOk(value, fallback) {
                return /^#[0-9a-fA-F]{6}$/.test(String(value || '')) ? String(value) : fallback;
            }
            function themeGradientDirection(value) {
                const v = String(value || '');
                return themeGradientDirs().some(([dir]) => dir === v) ? v : '135deg';
            }
            function nextScheduleClock() {
                const d = new Date(Date.now() + 60 * 60 * 1000);
                return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
            }
            function scheduleClockParts(value) {
                const m = /^(\d{1,2})[:：](\d{2})/.exec(String(value || '').trim());
                if (!m) {
                    const fallback = nextScheduleClock();
                    const parts = fallback.split(':');
                    return { h: Number(parts[0]), m: Number(parts[1]) };
                }
                return {
                    h: Math.min(23, Math.max(0, Number(m[1]))),
                    m: Math.min(59, Math.max(0, Number(m[2])))
                };
            }
            function scheduleClockString(h, m) {
                const hour = Math.min(23, Math.max(0, Math.floor(Number(h) || 0)));
                const minute = Math.min(59, Math.max(0, Math.floor(Number(m) || 0)));
                return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
            }
            function normalizeScheduleClock(value) {
                const m = /^(\d{1,2})[:：](\d{2})(?::\d{2})?$/.exec(String(value || '').trim());
                if (!m) return '';
                const h = Math.min(23, Math.max(0, Number(m[1])));
                const min = Math.min(59, Math.max(0, Number(m[2])));
                return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
            }
            function readThemeScheduleFromSettings() {
                const raw = settings.themeSchedule;
                const list = Array.isArray(raw) ? raw : [];
                return list.slice(0, 10).map((row, index) => ({
                    id: String(row?.id || `ts${index}`),
                    start: normalizeScheduleClock(row?.start) || nextScheduleClock(),
                    themeColor: themeHexOk(row?.themeColor, settings.themeColor || '#1a1a1a'),
                    gradientColor: themeHexOk(row?.gradientColor, settings.gradientColor || '#2a2a2a'),
                    gradientEnabled: row?.gradientEnabled === true,
                    gradientDirection: themeGradientDirection(row?.gradientDirection || settings.gradientDirection),
                    uiTheme: row?.uiTheme === 'light' || row?.uiTheme === 'system' ? row.uiTheme : 'dark'
                }));
            }
            function themeScheduleBusy() {
                const el = document.activeElement;
                if (el && el.closest && el.closest('#theme-schedule-block')) return true;
                return Date.now() < themeScheduleEditUntil;
            }
            function holdThemeScheduleEdit() {
                themeScheduleEditUntil = Date.now() + 1200;
            }
            function syncThemeScheduleRows() {
                const on = document.getElementById('theme-schedule-enabled')?.checked === true;
                document.getElementById('theme-schedule-block')?.classList.toggle('visible', on);
            }
            function renderThemeScheduleList() {
                const list = document.getElementById('theme-schedule-list');
                const add = document.getElementById('theme-schedule-add');
                if (!list) return;
                list.replaceChildren();
                if (!themeScheduleItems.length) {
                    const empty = document.createElement('div');
                    empty.className = 'theme-schedule-empty';
                    empty.textContent = t('settings.themeSchedule.empty');
                    list.appendChild(empty);
                }
                themeScheduleItems.forEach((item, index) => {
                    const row = document.createElement('div');
                    row.className = 'theme-schedule-item';
                    const parts = scheduleClockParts(item.start);
                    const clock = document.createElement('span');
                    clock.className = 'theme-schedule-clock';
                    const hour = document.createElement('input');
                    hour.type = 'number';
                    hour.min = '0';
                    hour.max = '23';
                    hour.step = '1';
                    hour.className = 'theme-schedule-hour';
                    hour.setAttribute('aria-label', t('settings.themeSchedule.hour'));
                    hour.value = String(parts.h).padStart(2, '0');
                    const colon = document.createElement('span');
                    colon.className = 'theme-schedule-colon';
                    colon.textContent = ':';
                    const minute = document.createElement('input');
                    minute.type = 'number';
                    minute.min = '0';
                    minute.max = '59';
                    minute.step = '1';
                    minute.className = 'theme-schedule-minute';
                    minute.setAttribute('aria-label', t('settings.themeSchedule.minute'));
                    minute.value = String(parts.m).padStart(2, '0');
                    clock.append(hour, colon, minute);
                    const color = document.createElement('input');
                    color.type = 'color';
                    color.value = item.themeColor;
                    color.title = t('settings.themeSchedule.themeColor');
                    const gradToggle = document.createElement('label');
                    gradToggle.className = 'theme-schedule-gradient';
                    const gradOn = document.createElement('input');
                    gradOn.type = 'checkbox';
                    gradOn.checked = item.gradientEnabled === true;
                    const gradText = document.createElement('span');
                    gradText.textContent = t('settings.themeSchedule.gradient');
                    gradToggle.append(gradOn, gradText);
                    const grad = document.createElement('input');
                    grad.type = 'color';
                    grad.value = item.gradientColor;
                    grad.title = t('settings.themeSchedule.secondColor');
                    grad.hidden = item.gradientEnabled !== true;
                    const dir = document.createElement('select');
                    dir.className = 'theme-schedule-dir';
                    dir.title = t('settings.themeSchedule.gradientDir');
                    themeGradientDirs().forEach(([value, label]) => {
                        const opt = document.createElement('option');
                        opt.value = value;
                        opt.textContent = label;
                        dir.appendChild(opt);
                    });
                    dir.value = themeGradientDirection(item.gradientDirection);
                    dir.hidden = item.gradientEnabled !== true;
                    const look = document.createElement('select');
                    ['light', 'dark', 'system'].forEach((value) => {
                        const opt = document.createElement('option');
                        opt.value = value;
                        opt.textContent =
                            value === 'system'
                                ? t('common.system')
                                : value === 'light'
                                  ? t('common.light')
                                  : t('common.dark');
                        look.appendChild(opt);
                    });
                    look.value = item.uiTheme === 'light' || item.uiTheme === 'system' ? item.uiTheme : 'dark';
                    const remove = document.createElement('button');
                    remove.type = 'button';
                    remove.className = 'theme-schedule-remove';
                    remove.textContent = t('settings.themeSchedule.remove');
                    const write = () => {
                        const start = scheduleClockString(hour.value, minute.value);
                        themeScheduleItems[index] = {
                            ...themeScheduleItems[index],
                            start,
                            themeColor: themeHexOk(color.value, item.themeColor),
                            gradientColor: themeHexOk(grad.value, item.gradientColor),
                            gradientEnabled: gradOn.checked === true,
                            gradientDirection: themeGradientDirection(dir.value),
                            uiTheme: look.value === 'light' || look.value === 'system' ? look.value : 'dark'
                        };
                        persistThemeSchedule();
                    };
                    const padClock = () => {
                        const parsed = scheduleClockParts(scheduleClockString(hour.value, minute.value));
                        hour.value = String(parsed.h).padStart(2, '0');
                        minute.value = String(parsed.m).padStart(2, '0');
                    };
                    hour.addEventListener('change', () => {
                        padClock();
                        write();
                    });
                    minute.addEventListener('change', () => {
                        padClock();
                        write();
                    });
                    color.addEventListener('pointerdown', holdThemeScheduleEdit);
                    grad.addEventListener('pointerdown', holdThemeScheduleEdit);
                    color.addEventListener('input', () => {
                        holdThemeScheduleEdit();
                        write();
                    });
                    grad.addEventListener('input', () => {
                        holdThemeScheduleEdit();
                        write();
                    });
                    color.addEventListener('change', () => {
                        holdThemeScheduleEdit();
                        write();
                    });
                    grad.addEventListener('change', () => {
                        holdThemeScheduleEdit();
                        write();
                    });
                    gradOn.addEventListener('change', () => {
                        grad.hidden = !gradOn.checked;
                        dir.hidden = !gradOn.checked;
                        write();
                    });
                    dir.addEventListener('change', write);
                    look.addEventListener('change', write);
                    remove.addEventListener('click', () => {
                        themeScheduleItems.splice(index, 1);
                        renderThemeScheduleList();
                        persistThemeSchedule();
                    });
                    row.append(clock, color, gradToggle, grad, dir, look, remove);
                    list.appendChild(row);
                });
                if (add) add.disabled = themeScheduleItems.length >= 10;
                syncThemeScheduleRows();
            }
            function fillThemeScheduleForm() {
                if (themeScheduleBusy()) return;
                themeScheduleItems = readThemeScheduleFromSettings();
                const enabled = document.getElementById('theme-schedule-enabled');
                if (enabled && document.activeElement !== enabled) enabled.checked = !!settings.themeScheduleEnabled;
                renderThemeScheduleList();
            }
            function persistThemeSchedule() {
                settings.themeScheduleEnabled = document.getElementById('theme-schedule-enabled')?.checked === true;
                settings.themeSchedule = themeScheduleItems.map((item) => ({
                    id: item.id,
                    start: item.start,
                    themeColor: item.themeColor,
                    gradientColor: item.gradientColor,
                    gradientEnabled: item.gradientEnabled === true,
                    gradientDirection: themeGradientDirection(item.gradientDirection),
                    uiTheme: item.uiTheme
                }));
                saveSetting('themeScheduleEnabled', settings.themeScheduleEnabled, true);
                saveSetting('themeSchedule', settings.themeSchedule, true);
            }
            function paintSettingsChrome() {
                if (!settings) return;
                const root = document.documentElement;
                root.classList.remove('axis-theme-live', 'axis-settings-tinted');
                [
                    '--settings-bg',
                    '--settings-sidebar-bg',
                    '--settings-card-bg',
                    '--settings-control-bg',
                    '--settings-hover-bg',
                    '--settings-bg-image'
                ].forEach((name) => root.style.removeProperty(name));
            }
            function updateThemePreview() {
                paintSettingsChrome();
            }
            updateThemePreview();

            async function applyLoadedSettingsToForm() {
                applySettingsLanguage(settings.uiLanguage);
                document.getElementById('ui-theme').value =
                    settings.uiTheme === 'light' || settings.uiTheme === 'system' ? settings.uiTheme : 'dark';
                await syncSettingsLightTint();
                function normalizeTabBarLayout(raw) {
                const v = String(raw || '').trim();
                if (v === 'top' || v === 'bottom' || v === 'side') return v;
                return 'side';
            }
            function syncTabBarLayoutControls() {
                const layout = normalizeTabBarLayout(settings.tabBarLayout);
                const layoutEl = document.getElementById('tab-bar-layout');
                const sideRow = document.getElementById('sidebar-side-row');
                const zoomRow = document.getElementById('sidebar-zoom-row');
                const zoomInput = document.getElementById('sidebar-zoom');
                const zoomDesc = document.getElementById('sidebar-zoom-desc');
                const horizontal = layout === 'top' || layout === 'bottom';
                if (layoutEl) layoutEl.value = layout;
                if (sideRow) sideRow.classList.toggle('settings-subrow-hidden', horizontal);
                if (zoomRow) zoomRow.classList.toggle('settings-row-disabled', horizontal);
                if (zoomInput) zoomInput.disabled = horizontal;
                if (zoomDesc) {
                    zoomDesc.textContent = horizontal
                        ? t('settings.sidebarZoom.topDisabled')
                        : t('settings.sidebarZoom.desc');
                }
                settings.tabBarLayout = layout;
            }
            syncTabBarLayoutControls();
            document.getElementById('sidebar-position').value = settings.sidebarPosition || 'left';
                syncLanguageControls();
                syncSidebarZoomControl(settings.sidebarZoom);
                document.getElementById('search-engine').value = settings.searchEngine || 'google';
                document.getElementById('always-show-full-url').checked = !!settings.alwaysShowFullUrl;
                const urlBarStyleSel = document.getElementById('url-bar-style');
                if (urlBarStyleSel) urlBarStyleSel.value = settings.urlBarStyle === 'float' ? 'float' : 'standard';
                const pageFillEl = document.getElementById('page-fill');
                if (pageFillEl) pageFillEl.checked = settings.pageFill === true;
                const showTidyEl = document.getElementById('show-tab-bar-tidy');
                if (showTidyEl) showTidyEl.checked = settings.showTabBarTidy !== false;
                const showClearEl = document.getElementById('show-tab-bar-clear');
                if (showClearEl) showClearEl.checked = settings.showTabBarClear !== false;
                const sleepEnabledEl = document.getElementById('sleep-tabs-enabled');
                if (sleepEnabledEl) sleepEnabledEl.checked = settings.sleepTabsEnabled !== false;
            window.__axisSyncSleepTabsAvailability?.();
                const sleepMinutesEl = document.getElementById('sleep-tabs-minutes');
                if (sleepMinutesEl) {
                    const mins = Math.min(10080, Math.max(1, Number(settings.sleepTabsMinutes) || 10));
                    sleepMinutesEl.value = String(mins);
                }
                const sleepUnitEl = document.getElementById('sleep-tabs-unit');
                if (sleepUnitEl) {
                    const unit = settings.sleepTabsUnit;
                    sleepUnitEl.value = unit === 'seconds' || unit === 'hours' ? unit : 'minutes';
                }
                const sleepExEl = document.getElementById('sleep-tabs-exceptions');
                if (sleepExEl) {
                    const list = Array.isArray(settings.sleepTabsExceptions) ? settings.sleepTabsExceptions : [];
                    sleepExEl.value = list.join(', ');
                }
                document.getElementById('https-only-mode').checked = !!settings.httpsOnlyMode;
                document.getElementById('ad-blocker-enabled').checked = settings.adBlockerEnabled !== false;
                document.getElementById('javascript-enabled').checked = settings.javascriptEnabled !== false;
                document.getElementById('unpinned-clear-mode').value = settings.unpinnedClearMode || 'app-close';
                const unpinnedCustomMins = Math.min(
                    10080,
                    Math.max(1, Number(settings.unpinnedClearCustomMinutes) || 60)
                );
                document.getElementById('unpinned-clear-custom-minutes').value = String(unpinnedCustomMins);
                syncUnpinnedClearCustomRow();
                const speechEnabledApply = document.getElementById('speech-enabled');
                if (speechEnabledApply) speechEnabledApply.checked = settings.speechEnabled !== false;
                const speechRateApply = document.getElementById('speech-rate');
                if (speechRateApply) speechRateApply.value = String(settings.speechRate || 1);
                const speechPitchApply = document.getElementById('speech-pitch');
                if (speechPitchApply) speechPitchApply.value = String(settings.speechPitch || 1);
                populateSpeechVoices();
                document.getElementById('theme-color').value = settings.themeColor || '#1a1a1a';
                document.getElementById('gradient-color').value = settings.gradientColor || '#2a2a2a';
                document.getElementById('gradient-enabled').checked = settings.gradientEnabled || false;
                document.getElementById('gradient-direction').value = settings.gradientDirection || '135deg';
                fillThemeScheduleForm();
                document.getElementById('transparent-sites').checked = !!settings.transparentSites;
                const siteThemeApply = document.getElementById('site-theme-color');
                if (siteThemeApply) siteThemeApply.checked = false;
                document.getElementById('link-preview').checked = settings.linkPreview !== false;
                const navGestureEnabledApply = document.getElementById('nav-gesture-enabled');
                const navGestureSensitivityApply = document.getElementById('nav-gesture-sensitivity');
                const navGestureSensitivityLabelApply = document.getElementById('nav-gesture-sensitivity-label');
                const profileSwipeEnabledApply = document.getElementById('profile-swipe-enabled');
                if (navGestureEnabledApply) navGestureEnabledApply.checked = settings.navGestureEnabled !== false;
                if (profileSwipeEnabledApply) profileSwipeEnabledApply.checked = settings.profileSwipeEnabled !== false;
                if (navGestureSensitivityApply) {
                    const sensApply = Math.max(50, Math.min(150, Number(settings.navGestureSensitivity) || 100));
                    navGestureSensitivityApply.value = String(sensApply);
                    if (navGestureSensitivityLabelApply) navGestureSensitivityLabelApply.textContent = `${sensApply}%`;
                }
                resetAiProviderForm();
                renderAiProvidersList();
                const wclRawApply = Number(settings.windowChromeLight);
                const wclValApply = Math.max(
                    0,
                    Math.min(100, Number.isFinite(wclRawApply) ? wclRawApply : 50)
                );
                if (wclInput) wclInput.value = String(wclValApply);
                if (wclLabel) wclLabel.textContent = formatWindowChromeLightLabel(wclValApply);
                syncNativeWindowChromeTransparency();
                const screenTimeEnabledApply = document.getElementById('screen-time-enabled');
                if (screenTimeEnabledApply) screenTimeEnabledApply.checked = !!settings.screenTimeEnabled;
                document.getElementById('ambient-audio-enabled').checked = !!settings.ambientAudioEnabled;
                document.getElementById('ambient-mute-when-tab-audio').checked = !!settings.ambientMuteWhenTabAudio;
                const ambientPresetApply = settings.ambientAudioPreset || 'rain';
                document.getElementById('ambient-audio-preset').value = AMBIENT_PRESET_IDS.includes(
                    ambientPresetApply
                )
                    ? ambientPresetApply
                    : 'rain';
                const ambientVolRawApply = Number(settings.ambientAudioVolume);
                const ambientVolApply = Math.max(
                    0,
                    Math.min(100, Number.isFinite(ambientVolRawApply) ? ambientVolRawApply : 48)
                );
                if (ambientVolInput) ambientVolInput.value = String(ambientVolApply);
                if (ambientVolLabel) ambientVolLabel.textContent = ambientVolApply + '%';
                syncAmbientControlsDisabled();
                setNtpCheck('ntp-welcome-enabled', settings.ntpWelcomeEnabled !== false);
                setNtpCheck('ntp-welcome-greeting', settings.ntpWelcomeGreeting !== false);
                setNtpCheck('ntp-ai-search', settings.ntpAiSearchEnabled !== false);
                setNtpCheck('ntp-show-settings-shortcut', settings.ntpShowSettingsShortcut !== false);
                setNtpCheck('ntp-widgets-enabled', settings.ntpWidgetsEnabled === true);
                setNtpCheck('ntp-widget-backgrounds', settings.ntpWidgetBackgrounds !== false);
                setNtpCheck('ntp-show-widgets-edit-button', settings.ntpShowWidgetsEditButton !== false);
                syncNtpWidgetSettingsFields();
                syncAiFeaturesSettingsUi();
                if (ntpGreetingNameInput) {
                    const storedName = String(settings.ntpGreetingName ?? '').trim();
                    ntpGreetingNameInput.value = storedName === 'User' ? '' : storedName;
                }
                syncNtpSettingsNestedState();
                syncGradientRowsVisibility();
                updateThemePreview();
                const incSearch = document.getElementById('incognito-search-engine');
                if (incSearch) incSearch.value = settings.searchEngine || 'google';
                const incHttps = document.getElementById('incognito-https-only-mode');
                if (incHttps) incHttps.checked = !!settings.httpsOnlyMode;
                const incLink = document.getElementById('incognito-link-preview');
                if (incLink) incLink.checked = settings.linkPreview !== false;
                const incAdblock = document.getElementById('incognito-ad-blocker-enabled');
                if (incAdblock) incAdblock.checked = settings.adBlockerEnabled !== false;
                const incJs = document.getElementById('incognito-javascript-enabled');
                if (incJs) incJs.checked = settings.javascriptEnabled !== false;
                syncIncognitoAiSettingsUi();
            }

            function incognitoAiToast(message, isError) {
                const el = document.getElementById('incognito-ai-toast');
                if (!el) return;
                el.textContent = message || '';
                el.classList.toggle('error', !!isError);
            }

            function populateIncognitoAiProviderTypes() {
                const sel = document.getElementById('incognito-ai-provider-type');
                if (!sel || !window.AxisAiProviders?.listProviderDefs) return;
                sel.innerHTML = '';
                for (const def of AxisAiProviders.listProviderDefs()) {
                    const opt = document.createElement('option');
                    opt.value = def.id;
                    opt.textContent = def.name || def.id;
                    sel.appendChild(opt);
                }
            }
            populateIncognitoAiProviderTypes();

            async function persistIncognitoAiProviders() {
                await saveSetting('aiProviders', settings.aiProviders || [], false);
                await saveSetting('activeAiProviderId', settings.activeAiProviderId || null, false);
            }

            function renderIncognitoAiProvidersList() {
                const listEl = document.getElementById('incognito-ai-providers-list');
                const emptyEl = document.getElementById('incognito-ai-providers-empty');
                const activeSel = document.getElementById('incognito-active-ai-provider');
                if (!listEl) return;
                const list = Array.isArray(settings.aiProviders) ? settings.aiProviders : [];
                listEl.innerHTML = '';
                emptyEl?.classList.toggle('hidden', list.length > 0);
                if (activeSel) {
                    activeSel.innerHTML = list.length
                        ? ''
                        : '<option value="">Add a key below</option>';
                    list.forEach((entry) => {
                        const opt = document.createElement('option');
                        opt.value = entry.id;
                        opt.textContent = AxisAiProviders.displayName(entry);
                        activeSel.appendChild(opt);
                    });
                    activeSel.value =
                        settings.activeAiProviderId || list[0]?.id || '';
                    activeSel.disabled = !list.length;
                }
                list.forEach((entry) => {
                    const row = document.createElement('div');
                    row.className = 'ai-key-entry' + (entry.id === settings.activeAiProviderId ? ' is-active' : '');
                    const title = document.createElement('div');
                    title.className = 'row-title';
                    title.textContent = AxisAiProviders.displayName(entry);
                    const actions = document.createElement('div');
                    actions.className = 'ai-key-entry-actions';
                    const removeBtn = document.createElement('button');
                    removeBtn.type = 'button';
                    removeBtn.className = 'destructive';
                    removeBtn.textContent = t('common.remove');
                    removeBtn.addEventListener('click', async () => {
                        settings.aiProviders = list.filter((p) => p.id !== entry.id);
                        if (settings.activeAiProviderId === entry.id) {
                            settings.activeAiProviderId = settings.aiProviders[0]?.id || null;
                        }
                        await persistIncognitoAiProviders();
                        renderIncognitoAiProvidersList();
                    });
                    actions.appendChild(removeBtn);
                    row.appendChild(title);
                    row.appendChild(actions);
                    listEl.appendChild(row);
                });
            }

            function syncIncognitoAiSettingsUi() {
                const on = settings.aiFeaturesEnabled === true;
                const toggle = document.getElementById('incognito-ai-features-enabled');
                if (toggle) toggle.checked = on;
                document.getElementById('incognito-ai-details')?.classList.toggle('hidden', !on);
                renderIncognitoAiProvidersList();
            }
            window.__axisSyncIncognitoAiSettingsUi = syncIncognitoAiSettingsUi;
            window.__axisApplyLoadedSettingsToForm = applyLoadedSettingsToForm;
            
            // Sidebar nav
            let activeSection = 'customization';
            let suppressSectionRefresh = false;
            const isNativeSettingsWindow =
                document.documentElement.classList.contains('settings-native-window');

            if (isNativeSettingsWindow) {
                document.getElementById('settings-native-close')?.addEventListener('click', () => {
                    window.electronAPI?.closeSettingsWindow?.();
                });
            }

            function formatMemorySize(kb) {
                const mb = (Number(kb) || 0) / 1024;
                if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
                if (mb >= 100) return Math.round(mb) + ' MB';
                return (Math.round(mb * 10) / 10).toFixed(1) + ' MB';
            }

            let memoryStatsTimer = null;
            let memoryTabsExpanded = false;
            const MEMORY_TAB_PREVIEW = 5;
            function escapeMemoryText(value) {
                return String(value || '').replace(/[&<>"]/g, (ch) => (
                    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : '&quot;'
                ));
            }
            async function refreshMemoryStats() {
                const appEl = document.getElementById('memory-stat-app');
                if (!appEl || !window.electronAPI?.getMemoryStats) return;
                let stats = null;
                try { stats = await window.electronAPI.getMemoryStats(); } catch (_) { stats = null; }
                if (!stats) return;
                const totalKB = Number(stats.totalKB) || 0;
                appEl.textContent = formatMemorySize(totalKB);
                const tabsEl = document.getElementById('memory-stat-tabs');
                const asleepEl = document.getElementById('memory-stat-asleep');
                const tabCount = Number(stats.tabCount) || 0;
                const asleep = Number(stats.asleep) || 0;
                if (tabsEl) {
                    tabsEl.textContent =
                        tabCount === 1
                            ? t('settings.memory.tabCountOne')
                            : t('settings.memory.tabCountMany', { n: tabCount });
                }
                if (asleepEl) {
                    asleepEl.textContent =
                        asleep === 0
                            ? t('settings.memory.sleepNone')
                            : asleep === 1
                              ? t('settings.memory.sleepOne')
                              : t('settings.memory.sleepMany', { n: asleep });
                }
                const parts = stats.parts || {};
                const setPart = (id, kb) => {
                    const el = document.getElementById(id);
                    if (el) el.textContent = formatMemorySize(kb);
                };
                setPart('memory-part-app', parts.browser);
                setPart('memory-part-gpu', parts.gpu);
                setPart('memory-part-tabs', parts.tabs);
                setPart('memory-part-other', parts.other);
                const panel = document.getElementById('memory-tab-panel');
                const list = document.getElementById('memory-tab-list');
                const moreBtn = document.getElementById('memory-tab-more');
                const empty = document.getElementById('memory-tab-empty');
                const rows = Array.isArray(stats.tabs) ? stats.tabs : [];
                if (empty) empty.hidden = rows.length > 0;
                if (panel) panel.classList.toggle('is-expanded', memoryTabsExpanded);
                if (!list) return;
                const shown = memoryTabsExpanded ? rows : rows.slice(0, MEMORY_TAB_PREVIEW);
                const hiddenCount = Math.max(0, rows.length - MEMORY_TAB_PREVIEW);
                const maxKB = rows.reduce((max, tab) => Math.max(max, Number(tab.kb) || 0), 1);
                const markup = shown.map((tab) => {
                    const title = escapeMemoryText(tab.title || tab.host || 'Tab');
                    const host = escapeMemoryText(tab.host || '');
                    const asleepMark = tab.asleep
                        ? `<span class="memory-asleep">${escapeMemoryText(t('settings.memory.asleepBadge'))}</span>`
                        : '';
                    const pct = Math.max(6, Math.round(((Number(tab.kb) || 0) / maxKB) * 100));
                    const rowClass = tab.asleep ? 'memory-tab-row memory-tab-row--asleep' : 'memory-tab-row';
                    const share =
                        tab.sharedRenderer && tab.pidKb
                            ? ` <span class="memory-tab-host">(${escapeMemoryText(
                                  t('settings.memory.sharedRenderer', {
                                      size: formatMemorySize(tab.pidKb)
                                  })
                              )})</span>`
                            : '';
                    return `<div class="${rowClass}"><div class="memory-tab-copy"><span class="memory-tab-title">${title}${asleepMark}</span>${host ? `<span class="memory-tab-host">${host}</span>` : ''}${share}</div><span class="memory-tab-bar" aria-hidden="true"><span style="width:${pct}%"></span></span><span class="memory-tab-meta">${formatMemorySize(tab.kb)}</span></div>`;
                }).join('');
                list.innerHTML = markup;
                if (moreBtn) {
                    const needsMore = rows.length > MEMORY_TAB_PREVIEW;
                    moreBtn.toggleAttribute('hidden', !needsMore);
                    moreBtn.setAttribute('aria-expanded', memoryTabsExpanded ? 'true' : 'false');
                    if (needsMore) {
                        moreBtn.textContent = memoryTabsExpanded
                            ? t('settings.memory.showLess')
                            : t('settings.memory.showMore', { n: rows.length - MEMORY_TAB_PREVIEW });
                    }
                }
            }

            const memoryMoreBtn = document.getElementById('memory-tab-more');
            if (memoryMoreBtn && !memoryMoreBtn.dataset.bound) {
                memoryMoreBtn.dataset.bound = '1';
                memoryMoreBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    memoryTabsExpanded = !memoryTabsExpanded;
                    void refreshMemoryStats();
                });
            }

            function startMemoryStats() {
                if (memoryStatsTimer) return;
                void refreshMemoryStats();
                memoryStatsTimer = setInterval(() => { void refreshMemoryStats(); }, 1000);
            }

            function syncMemoryStatsPolling() {
                startMemoryStats();
            }

            function showActiveSectionOnly(section) {
                const target = section || activeSection || 'customization';
                document.querySelectorAll('.sidebar-item').forEach(n => n.classList.remove('active'));
                document.querySelectorAll('.pane').forEach(p => {
                    p.classList.remove('active');
                    p.style.display = 'none';
                });
                const item = document.querySelector(`.sidebar-item[data-section="${target}"]`);
                const pane = document.getElementById(target + '-pane');
                if (item) item.classList.add('active');
                if (pane) {
                    pane.classList.add('active');
                    pane.style.display = 'block';
                }
                activeSection = target;
                if (item) {
                    try { window.electronAPI?.reportSettingsSection?.(target); } catch (_) {}
                }
                try { window.AxisI18n?.applyToDom?.(pane || document); } catch (_) {}
                startMemoryStats();
            }

            let switchSection = function(section) {
                const prevSection = activeSection;
                showActiveSectionOnly(section);
                const mainEl = document.querySelector('.main');
                if (mainEl && section !== prevSection) mainEl.scrollTop = 0;
            };
            window.__axisSwitchSettingsSection = switchSection;
            document.querySelectorAll('.sidebar-item').forEach(item => {
                item.addEventListener('click', () => switchSection(item.dataset.section));
                /* Narrow windows show the sidebar as icons only. */
                const label = item.querySelector('span')?.textContent?.trim();
                if (label && !item.title) item.title = label;
            });

            document.getElementById('settings-main')?.addEventListener('click', (e) => {
                const addGesture = e.target.closest('[data-add-custom-gesture]');
                if (addGesture) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (typeof window.__axisBeginCustomGestureDraft === 'function') {
                        window.__axisBeginCustomGestureDraft();
                    }
                    return;
                }
                const row = e.target.closest('.row');
                if (!row || row.tagName === 'LABEL') return;
                if (e.target.closest('input, select, button, a, label, textarea, .switch')) return;
                const toggles = row.querySelectorAll(
                    ':scope > input[type="checkbox"], :scope > .row-controls > input[type="checkbox"], :scope > .switch > input[type="checkbox"]'
                );
                if (toggles.length !== 1 || toggles[0].disabled) return;
                toggles[0].click();
            });
            const hash = (location.hash || '').replace(/^#/, '');
            if (settingsEditingProfileId === 'incognito') {
                switchSection(isSettingsSectionAllowed(hash) ? hash : 'customization');
            } else if (hash) {
                switchSection(hash);
            }
            window.electronAPI?.onSwitchSettingsTab?.((tab) => {
                if (settingsEditingProfileId === 'incognito' && tab && !isSettingsSectionAllowed(tab)) {
                    switchSection('customization');
                    return;
                }
                switchSection(tab);
            });

            const SITE_PERM_KEYS = [
                'camera',
                'microphone',
                'notifications',
                'geolocation',
                'display-capture',
                'clipboard-read',
                'clipboard-sanitized-write',
                'openExternal',
                'fileSystem',
                'fullscreen',
                'pointerLock',
                'midi',
                'midiSysex',
                'window-management',
                'speaker-selection',
                'idle-detection',
                'storage-access',
                'mediaKeySystem'
            ];
            const SITE_PERM_LABELS = {
                camera: 'Camera',
                microphone: 'Microphone',
                notifications: 'Notifications',
                geolocation: 'Location',
                'display-capture': 'Screen share',
                'clipboard-read': 'Clipboard read',
                'clipboard-sanitized-write': 'Clipboard write',
                openExternal: 'Open outside apps',
                fileSystem: 'Files',
                fullscreen: 'Full screen',
                pointerLock: 'Pointer lock',
                midi: 'MIDI',
                midiSysex: 'MIDI (system)',
                'window-management': 'Window management',
                'speaker-selection': 'Speakers',
                'idle-detection': 'Idle detection',
                'storage-access': 'Storage access',
                mediaKeySystem: 'Protected media',
                keyboardLock: 'Keyboard lock',
                'top-level-storage-access': 'Top-level storage',
                usb: 'USB',
                hid: 'HID',
                serial: 'Serial',
                bluetooth: 'Bluetooth',
                sensors: 'Sensors',
                unknown: 'Other'
            };
            function normalizeSiteOriginInput(raw) {
                if (!raw || typeof raw !== 'string') return null;
                const s = raw.trim();
                if (!s) return null;
                try {
                    return new URL(s.includes('://') ? s : `https://${s}`).origin;
                } catch {
                    return null;
                }
            }
            function cleanPermOverridesLocal(obj) {
                const out = {};
                if (!obj || typeof obj !== 'object') return out;
                for (const [origin, perms] of Object.entries(obj)) {
                    if (!origin || typeof perms !== 'object' || !perms) continue;
                    const row = {};
                    for (const [k, v] of Object.entries(perms)) {
                        if (!/^[a-zA-Z0-9._-]{1,64}$/.test(k)) continue;
                        if (v === 'allow' || v === 'deny') row[k] = v;
                    }
                    out[origin] = row;
                }
                return out;
            }
            function permKeysForSite(perms) {
                const keys = new Set(SITE_PERM_KEYS);
                if (perms && typeof perms === 'object') {
                    for (const k of Object.keys(perms)) keys.add(k);
                }
                return [...keys];
            }
            let sitePermissionOverrides = {};
            function permSelectHtml(current) {
                const v = current === 'allow' || current === 'deny' ? current : '';
                return (
                    '<option value=""' + (v === '' ? ' selected' : '') + '>' + escapeHtml(t('common.default')) + '</option>' +
                    '<option value="allow"' + (v === 'allow' ? ' selected' : '') + '>' + escapeHtml(t('common.allow')) + '</option>' +
                    '<option value="deny"' + (v === 'deny' ? ' selected' : '') + '>' + escapeHtml(t('common.block')) + '</option>'
                );
            }
            function formatPermOriginLabel(origin) {
                try {
                    const u = new URL(origin);
                    const path = u.pathname && u.pathname !== '/' ? u.pathname : '';
                    return `${u.hostname}${path}`;
                } catch (_) {
                    return origin;
                }
            }
            async function loadSitePermissionOverrides() {
                try {
                    sitePermissionOverrides = (await window.electronAPI.getSitePermissionOverrides()) || {};
                } catch (e) {
                    sitePermissionOverrides = {};
                }
                renderSitePermissionTable();
            }
            async function persistSitePermissionOverrides() {
                sitePermissionOverrides = (
                    (await window.electronAPI.setSitePermissionOverrides(
                        cleanPermOverridesLocal(sitePermissionOverrides)
                    )) || {}
                );
                renderSitePermissionTable();
            }
            const SITE_PERM_PRIMARY = [
                'camera',
                'microphone',
                'geolocation',
                'notifications',
                'display-capture',
                'clipboard-read'
            ];
            function applyPermChoice(origin, key, val) {
                if (!sitePermissionOverrides[origin]) sitePermissionOverrides[origin] = {};
                if (!val) delete sitePermissionOverrides[origin][key];
                else sitePermissionOverrides[origin][key] = val;
                persistSitePermissionOverrides();
            }
            function makePermRow(origin, key, perms) {
                const row = document.createElement('div');
                row.className = 'row perm-site-row';
                const labelWrap = document.createElement('div');
                labelWrap.className = 'row-label';
                const title = document.createElement('div');
                title.className = 'row-title';
                title.textContent = SITE_PERM_LABELS[key] || key;
                labelWrap.appendChild(title);
                const sel = document.createElement('select');
                sel.className = 'perm-native-select';
                sel.setAttribute(
                    'aria-label',
                    `${SITE_PERM_LABELS[key] || key} for ${formatPermOriginLabel(origin)}`
                );
                sel.innerHTML = permSelectHtml(perms[key]);
                const syncTone = () => {
                    sel.classList.toggle('is-allow', sel.value === 'allow');
                    sel.classList.toggle('is-deny', sel.value === 'deny');
                };
                syncTone();
                sel.addEventListener('change', () => {
                    syncTone();
                    window.__axisPermForceOpenOrigin = origin;
                    applyPermChoice(origin, key, sel.value);
                });
                row.appendChild(labelWrap);
                row.appendChild(sel);
                return row;
            }
            function renderSitePermissionTable() {
                const container = document.getElementById('site-perm-list');
                if (!container) return;
                const openOrigins = new Set(
                    Array.from(container.querySelectorAll('.perm-site[open]'))
                        .map((el) => el.dataset.origin)
                        .filter(Boolean)
                );
                if (window.__axisPermForceOpenOrigin) {
                    openOrigins.add(window.__axisPermForceOpenOrigin);
                    window.__axisPermForceOpenOrigin = null;
                }
                container.innerHTML = '';
                const origins = Object.keys(sitePermissionOverrides).sort((a, b) => a.localeCompare(b));
                if (origins.length === 0) {
                    const empty = document.createElement('div');
                    empty.className = 'perm-empty';
                    empty.textContent = t('settings.permissions.empty');
                    container.appendChild(empty);
                    return;
                }
                for (const origin of origins) {
                    const perms = sitePermissionOverrides[origin] || {};
                    const allKeys = permKeysForSite(perms);
                    const orderedKeys = [
                        ...SITE_PERM_PRIMARY.filter((k) => allKeys.includes(k)),
                        ...allKeys.filter((k) => !SITE_PERM_PRIMARY.includes(k))
                    ];
                    const setCount = allKeys.filter((k) => perms[k] === 'allow' || perms[k] === 'deny').length;
                    const startOpen = openOrigins.has(origin);

                    const site = document.createElement('details');
                    site.className = 'perm-site';
                    site.dataset.origin = origin;
                    site.open = startOpen;

                    const summary = document.createElement('summary');
                    summary.className = 'perm-site-summary';
                    const icon = document.createElement('span');
                    icon.className = 'perm-site-favicon';
                    icon.setAttribute('aria-hidden', 'true');
                    icon.textContent = (formatPermOriginLabel(origin).charAt(0) || '?').toUpperCase();
                    if (/^https?:\/\//i.test(origin)) {
                        const img = new Image();
                        img.alt = '';
                        img.decoding = 'async';
                        img.referrerPolicy = 'no-referrer';
                        img.onload = () => {
                            if (!img.naturalWidth) return;
                            icon.textContent = '';
                            icon.appendChild(img);
                        };
                        img.src = origin.replace(/\/+$/, '') + '/favicon.ico';
                    }
                    summary.appendChild(icon);
                    const title = document.createElement('span');
                    title.className = 'perm-site-name';
                    title.textContent = formatPermOriginLabel(origin);
                    title.title = origin;
                    const meta = document.createElement('span');
                    meta.className = 'perm-site-meta';
                    meta.textContent = setCount > 0 ? `${setCount} set` : t('common.default');
                    summary.appendChild(title);
                    summary.appendChild(meta);
                    site.appendChild(summary);

                    const body = document.createElement('div');
                    body.className = 'perm-site-rows';

                    for (const key of orderedKeys) body.appendChild(makePermRow(origin, key, perms));

                    const removeBtn = document.createElement('button');
                    removeBtn.type = 'button';
                    removeBtn.className = 'perm-site-remove';
                    removeBtn.textContent = t('common.remove') || 'Remove site';
                    removeBtn.addEventListener('click', (e) => {
                        e.preventDefault();
                        delete sitePermissionOverrides[origin];
                        persistSitePermissionOverrides();
                    });
                    body.appendChild(removeBtn);
                    site.appendChild(body);
                    container.appendChild(site);
                }
            }
            document.getElementById('site-perm-add-btn')?.addEventListener('click', async () => {
                const errEl = document.getElementById('site-perm-add-error');
                const input = document.getElementById('site-perm-add-input');
                if (errEl) errEl.textContent = '';
                const o = normalizeSiteOriginInput(input && input.value);
                if (!o) {
                    if (errEl) errEl.textContent = t('settings.permissions.invalidUrl');
                    return;
                }
                if (!sitePermissionOverrides[o]) sitePermissionOverrides[o] = {};
                input.value = '';
                window.__axisPermForceOpenOrigin = o;
                await persistSitePermissionOverrides();
            });
            document.getElementById('site-perm-add-input')?.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    document.getElementById('site-perm-add-btn')?.click();
                }
            });
            // Site permission overrides load when that section is opened (or prefetched in native mode).

            let cookieSitesCache = [];
            function formatCookieExpiryLabel(cookie) {
                if (!cookie || cookie.session) return t('settings.cookies.session');
                const exp = Number(cookie.expirationDate);
                if (!exp || exp <= 0) return t('settings.cookies.session');
                const d = new Date(exp * 1000);
                if (Number.isNaN(d.getTime())) return t('settings.cookies.session');
                if (d.getTime() < Date.now()) {
                    return t('settings.cookies.expired', { date: d.toLocaleString() });
                }
                return d.toLocaleString();
            }
            function cookieFlagsLabel(cookie) {
                const parts = [];
                parts.push(cookie.secure ? t('settings.cookies.secure') : t('settings.cookies.notSecure'));
                parts.push(cookie.httpOnly ? t('settings.cookies.httpOnly') : t('settings.cookies.scriptReadable'));
                const ss = String(cookie.sameSite || 'unspecified');
                if (ss && ss !== 'unspecified') parts.push(t('settings.cookies.sameSite', { value: ss }));
                return parts.join(' · ');
            }
            function appendCookieDetailRows(container, cookies) {
                container.innerHTML = '';
                if (!cookies.length) {
                    const empty = document.createElement('div');
                    empty.className = 'cookie-detail-empty';
                    empty.textContent = t('settings.cookies.emptySite');
                    container.appendChild(empty);
                    return;
                }
                for (const c of cookies) {
                    const block = document.createElement('div');
                    block.className = 'cookie-detail-block';
                    const head = document.createElement('div');
                    head.className = 'cookie-detail-head';
                    const name = document.createElement('div');
                    name.className = 'cookie-detail-name';
                    name.textContent = c.name || t('settings.cookies.unnamed');
                    const path = document.createElement('div');
                    path.className = 'cookie-detail-path';
                    path.textContent = t('settings.cookies.path', { path: c.path || '/' });
                    head.append(name, path);
                    const meta = document.createElement('div');
                    meta.className = 'cookie-detail-meta';
                    meta.textContent = `${formatCookieExpiryLabel(c)} · ${cookieFlagsLabel(c)}`;
                    const value = document.createElement('div');
                    value.className = 'cookie-detail-value';
                    value.textContent = c.value || '';
                    value.title = c.value || '';
                    block.append(head, meta, value);
                    container.appendChild(block);
                }
            }
            async function loadCookieDetailsForSite(siteEl, domain) {
                const list = siteEl.querySelector('.cookie-detail-list');
                if (!list) return;
                list.innerHTML = `<div class="cookie-detail-loading">${escapeHtml(t('settings.cookies.loading'))}</div>`;
                let cookies = [];
                try {
                    cookies = (await window.electronAPI.getProfileCookiesForDomain?.(domain)) || [];
                } catch (_) {
                    cookies = [];
                }
                appendCookieDetailRows(list, cookies);
                siteEl.dataset.cookiesLoaded = '1';
            }
            async function loadCookieSites() {
                const listEl = document.getElementById('cookie-site-list');
                if (!listEl) return;
                if (settingsEditingProfileId === 'incognito') {
                    listEl.innerHTML = `<div class="perm-empty">${escapeHtml(t('settings.cookies.incognitoUnavailable'))}</div>`;
                    return;
                }
                try {
                    cookieSitesCache = (await window.electronAPI.getProfileCookieSites?.()) || [];
                } catch (_) {
                    cookieSitesCache = [];
                }
                renderCookieSiteList();
            }
            function renderCookieSiteList() {
                const listEl = document.getElementById('cookie-site-list');
                if (!listEl) return;
                const openDomains = new Set(
                    Array.from(listEl.querySelectorAll('.perm-site[open]'))
                        .map((el) => el.dataset.domain)
                        .filter(Boolean)
                );
                const filter = (
                    document.getElementById('cookie-site-filter')?.value || ''
                )
                    .trim()
                    .toLowerCase();
                const rows = cookieSitesCache.filter(
                    (row) => !filter || String(row.domain || '').toLowerCase().includes(filter)
                );
                if (!rows.length) {
                    listEl.innerHTML =
                        '<div class="perm-empty">' +
                        escapeHtml(filter ? 'No matching sites.' : 'No cookies stored in this profile.') +
                        '</div>';
                    return;
                }
                listEl.innerHTML = '';
                for (const row of rows) {
                    const domain = String(row.domain || '');
                    const count = Number(row.count) || 0;
                    const site = document.createElement('details');
                    site.className = 'perm-site cookie-site';
                    site.dataset.domain = domain;
                    site.open = openDomains.has(domain);
                    const summary = document.createElement('summary');
                    summary.className = 'perm-site-summary';
                    const icon = document.createElement('span');
                    icon.className = 'perm-site-favicon';
                    icon.setAttribute('aria-hidden', 'true');
                    icon.textContent = (domain.charAt(0) || '?').toUpperCase();
                    const origin = `https://${domain.replace(/^\.+/, '')}/`;
                    const img = new Image();
                    img.alt = '';
                    img.decoding = 'async';
                    img.referrerPolicy = 'no-referrer';
                    img.onload = () => {
                        if (!img.naturalWidth) return;
                        icon.textContent = '';
                        icon.appendChild(img);
                    };
                    img.src = origin.replace(/\/+$/, '') + '/favicon.ico';
                    const label = document.createElement('span');
                    label.className = 'perm-site-name';
                    label.textContent = domain;
                    label.title = domain;
                    const meta = document.createElement('span');
                    meta.className = 'perm-site-meta';
                    meta.textContent = count === 1 ? '1 cookie' : `${count} cookies`;
                    summary.append(icon, label, meta);
                    site.appendChild(summary);
                    const body = document.createElement('div');
                    body.className = 'perm-site-rows cookie-site-rows';
                    const detailList = document.createElement('div');
                    detailList.className = 'cookie-detail-list';
                    body.appendChild(detailList);
                    const removeBtn = document.createElement('button');
                    removeBtn.type = 'button';
                    removeBtn.className = 'perm-site-remove';
                    removeBtn.textContent = t('settings.cookies.clearSite');
                    removeBtn.addEventListener('click', async (e) => {
                        e.preventDefault();
                        removeBtn.disabled = true;
                        try {
                            await window.electronAPI.clearProfileCookiesForDomain?.(domain);
                        } catch (_) {}
                        removeBtn.disabled = false;
                        await loadCookieSites();
                    });
                    body.appendChild(removeBtn);
                    site.appendChild(body);
                    site.addEventListener('toggle', () => {
                        if (!site.open) return;
                        if (site.dataset.cookiesLoaded === '1') return;
                        void loadCookieDetailsForSite(site, domain);
                    });
                    if (site.open) void loadCookieDetailsForSite(site, domain);
                    listEl.appendChild(site);
                }
            }
            document.getElementById('cookies-refresh-btn')?.addEventListener('click', () => {
                void loadCookieSites();
            });
            document.getElementById('cookie-site-filter')?.addEventListener('input', () => {
                renderCookieSiteList();
            });
            document.getElementById('cookies-clear-all-btn')?.addEventListener('click', async () => {
                const msg =
                    'Clear all cookies for this profile? You will be signed out of most sites.';
                if (!window.confirm(msg)) return;
                try {
                    await window.electronAPI.clearProfileCookiesAll?.();
                } catch (_) {}
                await loadCookieSites();
            });

            let extensionsCache = [];
            function renderExtensions(list) {
                extensionsCache = Array.isArray(list) ? list : [];
                const container = document.getElementById('extensions-list');
                if (!container) return;
                if (extensionsCache.length === 0) {
                    container.innerHTML = '<div class="extensions-empty">' + escapeHtml(t('settings.extensions.empty')) + '</div>';
                    applySettingsSearch(document.getElementById('settings-search')?.value || '');
                    return;
                }
                container.innerHTML = extensionsCache.map((ext) => {
                    const id = escapeHtml(ext.id);
                    const name = escapeHtml(ext.name || 'Extension');
                    const initial = escapeHtml((ext.name || 'E').trim().slice(0, 1).toUpperCase());
                    const icon = ext.iconUrl
                        ? `<img class="extension-icon" src="${escapeHtml(ext.iconUrl)}" alt="">`
                        : `<div class="extension-icon extension-icon-fallback">${initial}</div>`;
                    const desc = ext.description ? `<div class="extension-desc">${escapeHtml(ext.description)}</div>` : '';
                    const err = ext.error ? `<div class="extension-error">${escapeHtml(ext.error)}</div>` : '';
                    const pathText = ext.installPath ? `<div class="extension-path">${escapeHtml(ext.installPath)}</div>` : '';
                    const optionsDisabled = ext.optionsUrl ? '' : ' disabled';
                    return `
                        <div class="extension-card" data-extension-id="${id}">
                            ${icon}
                            <div class="extension-main">
                                <div class="extension-title-row">
                                    <div class="extension-title">${name}</div>
                                    <div class="extension-version">${escapeHtml(ext.version || '')}</div>
                                    <div class="extension-status">${ext.loaded ? escapeHtml(t('ext.loaded')) : (ext.enabled ? escapeHtml(t('ext.needsReload')) : escapeHtml(t('ext.off')))}</div>
                                </div>
                                ${desc}
                                ${err}
                                ${pathText}
                            </div>
                            <div class="extension-actions">
                                <input type="checkbox" data-extension-toggle="${id}" ${ext.enabled ? 'checked' : ''} title="Enable extension">
                                <button type="button" data-extension-options="${id}"${optionsDisabled}>Options</button>
                                <button type="button" class="destructive" data-extension-remove="${id}">Remove</button>
                            </div>
                        </div>
                    `;
                }).join('');

                container.querySelectorAll('[data-extension-toggle]').forEach((input) => {
                    input.addEventListener('change', async () => {
                        const id = input.getAttribute('data-extension-toggle');
                        input.disabled = true;
                        try {
                            renderExtensions(await window.electronAPI.setExtensionEnabled(id, input.checked));
                        } catch (e) {
                            alert(e && e.message ? e.message : 'Could not update extension.');
                            await loadExtensions();
                        }
                    });
                });
                container.querySelectorAll('[data-extension-options]').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        try {
                            await window.electronAPI.openExtensionOptions(btn.getAttribute('data-extension-options'));
                        } catch (e) {
                            alert(e && e.message ? e.message : 'This extension does not provide an options page.');
                        }
                    });
                });
                container.querySelectorAll('[data-extension-remove]').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        const ext = extensionsCache.find((x) => x.id === btn.getAttribute('data-extension-remove'));
                        if (!confirm(t('note.removeExtensionNamed', { name: ext?.name || t('note.thisExtension') }))) return;
                        renderExtensions(await window.electronAPI.removeExtension(btn.getAttribute('data-extension-remove')));
                    });
                });
                applySettingsSearch(document.getElementById('settings-search')?.value || '');
            }
            async function loadExtensions() {
                try {
                    renderExtensions(await window.electronAPI.getExtensions());
                } catch (e) {
                    const container = document.getElementById('extensions-list');
                    if (container) container.innerHTML = '<div class="extensions-empty">' + escapeHtml(t('settings.extensions.loadFail')) + '</div>';
                }
            }
            document.getElementById('install-extension')?.addEventListener('click', async () => {
                const btn = document.getElementById('install-extension');
                if (btn) btn.disabled = true;
                try {
                    const result = await window.electronAPI.installExtension();
                    if (result && !result.canceled) renderExtensions(result.extensions || []);
                } catch (e) {
                    alert(e && e.message ? e.message : 'Could not install this extension.');
                    await loadExtensions();
                } finally {
                    if (btn) btn.disabled = false;
                }
            });
            document.getElementById('install-extension-webstore')?.addEventListener('click', async () => {
                const btn = document.getElementById('install-extension-webstore');
                const input = document.getElementById('extension-webstore-input');
                const raw = (input && input.value) ? String(input.value).trim() : '';
                if (!raw) {
                    alert('Paste a Chrome Web Store or Mozilla Add-ons URL, a Chrome extension ID, or a Firefox add-on slug.');
                    return;
                }
                if (btn) btn.disabled = true;
                try {
                    const result = await window.electronAPI.installExtensionFromWebStore(raw);
                    if (result && !result.canceled) renderExtensions(result.extensions || []);
                    if (input) input.value = '';
                } catch (e) {
                    alert(e && e.message ? e.message : 'Could not install from the store.');
                    await loadExtensions();
                } finally {
                    if (btn) btn.disabled = false;
                }
            });
            document.getElementById('extension-webstore-input')?.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    document.getElementById('install-extension-webstore')?.click();
                }
            });
            document.getElementById('extensions-open-chrome-webstore')?.addEventListener('click', () => {
                try {
                    window.electronAPI.openUrlInBrowser('https://chromewebstore.google.com/');
                } catch (_) {}
            });
            document.getElementById('extensions-open-firefox-addons')?.addEventListener('click', () => {
                try {
                    window.electronAPI.openUrlInBrowser('https://addons.mozilla.org/firefox/extensions/');
                } catch (_) {}
            });
            document.getElementById('install-extension-crx')?.addEventListener('click', async () => {
                const btn = document.getElementById('install-extension-crx');
                if (btn) btn.disabled = true;
                try {
                    const result = await window.electronAPI.installExtensionCrx();
                    if (result && !result.canceled) renderExtensions(result.extensions || []);
                } catch (e) {
                    alert(e && e.message ? e.message : 'Could not install this .crx file.');
                    await loadExtensions();
                } finally {
                    if (btn) btn.disabled = false;
                }
            });
            // When the store changes elsewhere (New Tab widgets, another window, profile edits),
            // refresh form fields and the visible data lists without rebuilding the whole page.
            function isSettingsTextFieldFocused() {
                const ae = document.activeElement;
                if (!ae || !document.body.contains(ae)) return false;
                const tag = ae.tagName;
                if (tag === 'TEXTAREA') return true;
                if (tag === 'SELECT') return true;
                if (tag === 'INPUT') {
                    const t = String(ae.type || 'text').toLowerCase();
                    return (
                        t === 'text' ||
                        t === 'search' ||
                        t === 'password' ||
                        t === 'url' ||
                        t === 'number' ||
                        t === 'date' ||
                        t === 'email' ||
                        t === ''
                    );
                }
                return !!ae.isContentEditable;
            }

            function applySidebarPositionToForm(pos) {
                const next = pos === 'right' ? 'right' : 'left';
                settings.sidebarPosition = next;
                const el = document.getElementById('sidebar-position');
                if (el && el.value !== next) el.value = next;
            }

            function readLiveSidebarPosition(fallback) {
                try {
                    const g = window.electronAPI?.getSidebarPosition?.();
                    if (g === 'left' || g === 'right') return g;
                } catch (_) {}
                return fallback === 'right' ? 'right' : 'left';
            }

            async function refreshStoreBackedSettingsFields() {
                try {
                    const s = await window.electronAPI.getSettings();
                    if (!s) return;
                    const editingText = isSettingsTextFieldFocused();
                    const editingWidgetField = !!document.activeElement?.closest?.(
                        '#ntp-widgets-active-list'
                    );
                    // Prefer an in-flight language pick over a stale getSettings race.
                    // Never let a pending Universal pick rewrite the profile language
                    // after Universal is turned off.
                    const pendingLang = window.__axisPendingUiLanguage;
                    const pendingUniversal = window.__axisPendingUniversalUiLanguage;
                    if (s.universalBrowserLanguage === true) {
                        if (pendingUniversal) {
                            s.uiLanguage = pendingUniversal;
                            s.universalUiLanguage = pendingUniversal;
                        } else if (pendingLang && s.universalUiLanguage === pendingLang) {
                            s.uiLanguage = pendingLang;
                        }
                    } else if (pendingLang && !pendingUniversal) {
                        s.uiLanguage = pendingLang;
                        s.profileUiLanguage = pendingLang;
                    }
                    // Keep any local profile snapshot if the store row is empty.
                    if (!s.profileUiLanguage && settings.profileUiLanguage) {
                        s.profileUiLanguage = settings.profileUiLanguage;
                    }
                    if (!s.profileUiFont && settings.profileUiFont) {
                        s.profileUiFont = settings.profileUiFont;
                    }
                    const prevAiProviders = Array.isArray(settings.aiProviders) ? settings.aiProviders : [];
                    const nextAiProviders = Array.isArray(s.aiProviders) ? s.aiProviders : [];
                    const aiTouchAt = Number(window.__axisAiProvidersTouchedAt) || 0;
                    if (aiTouchAt && Date.now() - aiTouchAt < 12000) {
                        s.aiProviders = mergeAiProvidersPreservingKeys(prevAiProviders, nextAiProviders);
                        if (settings.activeAiProviderId) s.activeAiProviderId = settings.activeAiProviderId;
                    } else {
                        s.aiProviders = mergeAiProvidersPreservingKeys(prevAiProviders, nextAiProviders);
                    }
                    settings = s;
                    settings.sidebarPosition = readLiveSidebarPosition(s.sidebarPosition);
                    try {
                        const liveLayout = window.electronAPI?.getTabBarLayout?.();
                        const norm = (v) => {
                            const x = String(v || '').trim();
                            if (x === 'top' || x === 'bottom' || x === 'side') return x;
                            return 'side';
                        };
                        settings.tabBarLayout = norm(liveLayout || s.tabBarLayout);
                    } catch (_) {
                        const x = String(s.tabBarLayout || '').trim();
                        settings.tabBarLayout =
                            x === 'top' || x === 'bottom' || x === 'side' ? x : 'side';
                    }
                    if (!editingText) {
                        applySettingsLanguage(settings.uiLanguage);
                    } else {
                        window.AxisI18n?.setLocale?.(settings.uiLanguage);
                    }
                    applySettingsFont(settings.uiFont);

                    if (!editingText) {
                        if (typeof window.__axisApplyLoadedSettingsToForm === 'function') {
                            await window.__axisApplyLoadedSettingsToForm();
                        }
                        applySidebarPositionToForm(settings.sidebarPosition);
                    } else {
                        // Keep in-memory settings current, but don't yank focus mid-edit.
                        applySidebarPositionToForm(settings.sidebarPosition);
                        if (
                            !editingWidgetField &&
                            typeof syncNtpWidgetSettingsFields === 'function'
                        ) {
                            syncNtpWidgetSettingsFields();
                        }
                        if (typeof renderAiProvidersList === 'function') renderAiProvidersList();
                        syncSettingsLightTint?.();
                        syncNativeWindowChromeTransparency?.();
                    }

                    const section = activeSection || 'customization';
                    if (typeof refreshSettingsSectionInternal === 'function') {
                        if (section === 'vault') {
                            const hasOpenReveal = !!document.querySelector(
                                '.vault-table-row--open, .vault-row-detail:not(.hidden)'
                            );
                            if (!vaultEditorMode && !hasOpenReveal && vaultAuthInProgress <= 0) {
                                refreshSettingsSectionInternal(section);
                            }
                        } else {
                            refreshSettingsSectionInternal(section);
                        }
                    }

                    try {
                        const ctx = window.electronAPI?.getSettingsProfileBootstrap?.();
                        if (ctx?.profiles) {
                            settingsEditingProfileId =
                                ctx.profileId || settingsEditingProfileId;
                            renderSettingsProfileList(
                                ctx.profiles || [],
                                settingsEditingProfileId
                            );
                        }
                        } catch (_) {}
                } catch (_) {}
            }
            let _settingsStoreRefreshTimer = null;
            function scheduleSettingsStoreRefresh(delayMs = 140, opts = {}) {
                const force = !!(opts && opts.force);
                if (!force && _settingsReadyAt && Date.now() - _settingsReadyAt < 600) {
                    return;
                }
                if (_settingsStoreRefreshTimer) clearTimeout(_settingsStoreRefreshTimer);
                _settingsStoreRefreshTimer = setTimeout(() => {
                    _settingsStoreRefreshTimer = null;
                    void refreshStoreBackedSettingsFields();
                }, delayMs);
            }

            try {
                if (window.electronAPI?.onSettingsUpdated) {
                    window.electronAPI.onSettingsUpdated((data) => {
                        // Parked updates are for another profile's cache - never apply live.
                        if (data && data.parkedOnly) return;
                        if (data && typeof data.key === 'string' && data.value !== undefined) {
                            if (data.key === 'aiProviders') {
                                const prev = Array.isArray(settings.aiProviders) ? settings.aiProviders : [];
                                settings.aiProviders = mergeAiProvidersPreservingKeys(
                                    prev,
                                    Array.isArray(data.value) ? data.value : []
                                );
                                window.__axisAiProvidersTouchedAt = Date.now();
                                renderAiProvidersList();
                                return;
                            }
                            if (data.key === 'activeAiProviderId') {
                                settings.activeAiProviderId = data.value || null;
                                window.__axisAiProvidersTouchedAt = Date.now();
                                renderAiProvidersList();
                                return;
                            }
                            settings[data.key] = data.value;
                            if (
                                data.key === 'navGestureEnabled' ||
                                data.key === 'navGestureSensitivity' ||
                                data.key === 'navPinchZoomEnabled' ||
                                data.key === 'profileSwipeEnabled'
                            ) {
                                syncGesturesSettingsUi();
                            }
                        }
                        if (data && data.key === 'sidebarPosition') {
                            applySidebarPositionToForm(data.value);
                        }
                        if (data && data.key === 'tabBarLayout') {
                            settings.tabBarLayout = normalizeTabBarLayout(data.value);
                            syncTabBarLayoutControls();
                        }
                        if (data && data.key === 'screenTimeEnabled') {
                            const el = document.getElementById('screen-time-enabled');
                            if (el && document.activeElement !== el) {
                                el.checked = !!data.value;
                            }
                            void renderScreenTimePane();
                        }
                        if (data && (data.key === 'screenTimeLimits' || data.key === 'screenTimeLimitBaselines')) {
                            if (data.key === 'screenTimeLimitBaselines' && data.value && typeof data.value === 'object') {
                                settings.screenTimeLimitBaselines = data.value;
                            }
                            void renderScreenTimePane();
                        }
                        if (data && data.key === 'uiLanguage') {
                            const I = window.AxisI18n;
                            const loc = I?.sanitizeLocale?.(data.value) || data.value || 'en';
                            window.__axisPendingUiLanguage = loc;
                            settings.uiLanguage = loc;
                            applySettingsLanguage(loc);
                            scheduleSettingsStoreRefresh(120);
                            return;
                        }
                        if (
                            data &&
                            (data.key === 'universalBrowserLanguage' ||
                                data.key === 'universalUiLanguage' ||
                                data.key === 'uiFont' ||
                                data.key === 'universalBrowserFont' ||
                                data.key === 'universalUiFont')
                        ) {
                            scheduleSettingsStoreRefresh(80);
                            return;
                        }
                        scheduleSettingsStoreRefresh(60);
                    });
                }
                if (window.electronAPI?.onSettingsStoreUpdated) {
                    window.electronAPI.onSettingsStoreUpdated(() => {
                        applySidebarPositionToForm(readLiveSidebarPosition(settings.sidebarPosition));
                        const aiTouchAt = Number(window.__axisAiProvidersTouchedAt) || 0;
                        if (aiTouchAt && Date.now() - aiTouchAt < 12000) return;
                        scheduleSettingsStoreRefresh(60);
                    });
                }
            } catch (_) {}

            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible') {
                    if (vaultAuthInProgress > 0) return;
                    scheduleSettingsStoreRefresh(80);
                }
            });
            window.addEventListener('focus', () => {
                if (vaultAuthInProgress > 0) return;
                scheduleSettingsStoreRefresh(120);
            });
            window.addEventListener('pageshow', () => {
                if (vaultAuthInProgress > 0) return;
                scheduleSettingsStoreRefresh(60);
            });

            // Settings search (instant filter)
            const settingsSearchInput = document.getElementById('settings-search');
            const settingsSearchEmpty = document.getElementById('settings-search-empty');
            function applySettingsSearch(query) {
                const q = (query || '').trim().toLowerCase();
                const panes = Array.from(document.querySelectorAll('.pane'));
                if (!q) {
                    panes.forEach(pane => {
                        pane.style.display = '';
                        pane.querySelectorAll('.group').forEach(group => { group.style.display = ''; });
                        pane.querySelectorAll('.row, .shortcut-row').forEach(row => { row.style.display = ''; });
                    });
                    if (settingsSearchEmpty) settingsSearchEmpty.style.display = 'none';
                    showActiveSectionOnly(activeSection || 'customization');
                    syncConditionalSettingsRows();
                    return;
                }

                let hasAnyMatch = false;
                panes.forEach(pane => {
                    const paneId = String(pane.id || '').replace(/-pane$/, '');
                    if (!isSettingsSectionAllowed(paneId)) {
                        pane.style.display = 'none';
                        return;
                    }
                    let paneHasMatch = false;
                    const groups = Array.from(pane.querySelectorAll('.group'));
                    if (groups.length === 0) {
                        paneHasMatch = pane.textContent.toLowerCase().includes(q);
                    } else {
                        groups.forEach(group => {
                            const rows = Array.from(group.querySelectorAll('.row, .shortcut-row'));
                            let groupHasMatch = false;
                            if (rows.length > 0) {
                                rows.forEach(row => {
                                    const rowHasMatch = row.textContent.toLowerCase().includes(q);
                                    row.style.display = rowHasMatch ? '' : 'none';
                                    if (rowHasMatch) groupHasMatch = true;
                                });
                            } else {
                                groupHasMatch = group.textContent.toLowerCase().includes(q);
                            }
                            group.style.display = groupHasMatch ? '' : 'none';
                            if (groupHasMatch) paneHasMatch = true;
                        });
                    }
                    pane.style.display = paneHasMatch ? 'block' : 'none';
                    if (paneHasMatch) hasAnyMatch = true;
                });

                // Clear section highlighting while searching
                document.querySelectorAll('.sidebar-item').forEach(n => n.classList.remove('active'));
                if (settingsSearchEmpty) settingsSearchEmpty.style.display = hasAnyMatch ? 'none' : 'block';
            }
            settingsSearchInput?.addEventListener('input', (e) => applySettingsSearch(e.target.value));
            
            // Change handlers
            document.getElementById('ui-language')?.addEventListener('change', (e) => {
                const sel = e.target;
                if (sel?._axisI18nFilling) return;
                if (settings.universalBrowserLanguage) return;
                const I = window.AxisI18n;
                const loc = I?.sanitizeLocale?.(sel.value) || 'en';
                if (loc === settings.uiLanguage && I?.getLocale?.() === loc) return;
                window.__axisPendingUiLanguage = loc;
                window.__axisPendingUniversalUiLanguage = null;
                settings.uiLanguage = loc;
                settings.profileUiLanguage = loc;
                applySettingsLanguage(loc);
                void saveSetting('uiLanguage', loc, false).then(() => {
                    window.__axisPendingUiLanguage = loc;
                    applySettingsLanguage(loc);
                    setTimeout(() => {
                        if (window.__axisPendingUiLanguage === loc) {
                            window.__axisPendingUiLanguage = null;
                        }
                    }, 400);
                });
            });
            document.getElementById('universal-ui-language')?.addEventListener('change', (e) => {
                const sel = e.target;
                if (sel?._axisI18nFilling) return;
                if (!settings.universalBrowserLanguage) return;
                const I = window.AxisI18n;
                const loc = I?.sanitizeLocale?.(sel.value) || 'en';
                if (loc === settings.universalUiLanguage && settings.uiLanguage === loc) return;
                // Keep profile language frozen while Universal is on.
                settings.profileUiLanguage = snapshotProfileUiLanguage();
                window.__axisPendingUniversalUiLanguage = loc;
                window.__axisPendingUiLanguage = null;
                settings.universalUiLanguage = loc;
                settings.uiLanguage = loc;
                applySettingsLanguage(loc);
                void saveSetting('universalUiLanguage', loc, false).then(() => {
                    window.__axisPendingUniversalUiLanguage = loc;
                    applySettingsLanguage(loc);
                    setTimeout(() => {
                        if (window.__axisPendingUniversalUiLanguage === loc) {
                            window.__axisPendingUniversalUiLanguage = null;
                        }
                    }, 400);
                });
            });
            document.getElementById('universal-browser-language')?.addEventListener('change', (e) => {
                const on = !!e.target.checked;
                // Cancel any in-flight pending picks so disable cannot inherit
                // the Universal language into the profile picker.
                window.__axisPendingUiLanguage = null;
                window.__axisPendingUniversalUiLanguage = null;

                if (on) {
                    settings.profileUiLanguage = snapshotProfileUiLanguage();
                    const seed =
                        document.getElementById('universal-ui-language')?.value ||
                        settings.universalUiLanguage ||
                        settings.profileUiLanguage ||
                        'en';
                    settings.universalBrowserLanguage = true;
                    settings.universalUiLanguage = seed;
                    settings.uiLanguage = seed;
                    syncLanguageControls();
                    void saveSetting(
                        'universalBrowserLanguage',
                        { enabled: true, universalUiLanguage: seed },
                        false
                    ).then(() => {
                        void (async () => {
                            try {
                                const next = await window.electronAPI.getSettings();
                                if (next && typeof next === 'object') {
                                    const kept = settings.profileUiLanguage;
                                    Object.assign(settings, next);
                                    if (kept) settings.profileUiLanguage = kept;
                                    applySettingsLanguage(settings.uiLanguage);
                                    syncLanguageControls();
                                }
                            } catch (_) {}
                        })();
                    });
                    return;
                }

                const restored = snapshotProfileUiLanguage();
                settings.universalBrowserLanguage = false;
                settings.uiLanguage = restored;
                settings.profileUiLanguage = restored;
                applySettingsLanguage(restored);
                syncLanguageControls();
                void saveSetting('universalBrowserLanguage', { enabled: false }, false).then(() => {
                    void (async () => {
                        try {
                            const next = await window.electronAPI.getSettings();
                            if (next && typeof next === 'object') {
                                Object.assign(settings, next);
                                // Store wins when present; otherwise keep the snapshot.
                                if (!next.profileUiLanguage && restored) {
                                    settings.profileUiLanguage = restored;
                                }
                                const loc =
                                    settings.profileUiLanguage ||
                                    settings.uiLanguage ||
                                    restored;
                                settings.uiLanguage = loc;
                                applySettingsLanguage(loc);
                                syncLanguageControls();
                            }
                        } catch (_) {}
                    })();
                });
            });
            document.getElementById('ui-font')?.addEventListener('change', (e) => {
                const sel = e.target;
                if (sel?._axisFontFilling) return;
                if (settings.universalBrowserFont) return;
                const font = sanitizeUiFontId(sel.value);
                if (font === settings.uiFont) return;
                settings.uiFont = font;
                settings.profileUiFont = font;
                applySettingsFont(font);
                void saveSetting('uiFont', font, false);
            });
            document.getElementById('universal-ui-font')?.addEventListener('change', (e) => {
                const sel = e.target;
                if (sel?._axisFontFilling) return;
                if (!settings.universalBrowserFont) return;
                const font = sanitizeUiFontId(sel.value);
                if (font === settings.universalUiFont && settings.uiFont === font) return;
                settings.profileUiFont = snapshotProfileUiFont();
                settings.universalUiFont = font;
                settings.uiFont = font;
                applySettingsFont(font);
                void saveSetting('universalUiFont', font, false);
            });
            document.getElementById('universal-browser-font')?.addEventListener('change', (e) => {
                const on = !!e.target.checked;
                if (on) {
                    settings.profileUiFont = snapshotProfileUiFont();
                    const seed =
                        document.getElementById('universal-ui-font')?.value ||
                        settings.universalUiFont ||
                        settings.profileUiFont ||
                        'default';
                    settings.universalBrowserFont = true;
                    settings.universalUiFont = seed;
                    settings.uiFont = seed;
                    applySettingsFont(seed);
                    syncFontControls();
                    void saveSetting(
                        'universalBrowserFont',
                        { enabled: true, universalUiFont: seed },
                        false
                    ).then(() => {
                        void (async () => {
                            try {
                                const next = await window.electronAPI.getSettings();
                                if (next && typeof next === 'object') {
                                    const kept = settings.profileUiFont;
                                    Object.assign(settings, next);
                                    if (kept) settings.profileUiFont = kept;
                                    applySettingsFont(settings.uiFont);
                                    syncFontControls();
                                }
                            } catch (_) {}
                        })();
                    });
                    return;
                }
                const restored = snapshotProfileUiFont();
                settings.universalBrowserFont = false;
                settings.uiFont = restored;
                settings.profileUiFont = restored;
                applySettingsFont(restored);
                syncFontControls();
                void saveSetting('universalBrowserFont', { enabled: false }, false).then(() => {
                    void (async () => {
                        try {
                            const next = await window.electronAPI.getSettings();
                            if (next && typeof next === 'object') {
                                Object.assign(settings, next);
                                if (!next.profileUiFont && restored) {
                                    settings.profileUiFont = restored;
                                }
                                const font =
                                    settings.profileUiFont || settings.uiFont || restored;
                                settings.uiFont = font;
                                applySettingsFont(font);
                                syncFontControls();
                            }
                        } catch (_) {}
                    })();
                });
            });
            document.getElementById('tab-bar-layout')?.addEventListener('change', (e) => {
                const layout = normalizeTabBarLayout(e.target.value);
                settings.tabBarLayout = layout;
                syncTabBarLayoutControls();
                saveSetting('tabBarLayout', layout, false);
            });
            document.getElementById('sidebar-position').addEventListener('change', e => saveSetting('sidebarPosition', e.target.value, false));
            let sidebarZoomSaveTimer = null;
            const persistSidebarZoom = (raw) => {
                const zoom = normalizeSidebarZoom(raw);
                syncSidebarZoomControl(zoom);
                saveSetting('sidebarZoom', zoom, false);
            };
            document.getElementById('sidebar-zoom')?.addEventListener('input', (e) => {
                const zoom = normalizeSidebarZoom(e.target.value);
                const label = document.getElementById('sidebar-zoom-label');
                if (label) label.textContent = zoom + '%';
                if (sidebarZoomSaveTimer) clearTimeout(sidebarZoomSaveTimer);
                sidebarZoomSaveTimer = setTimeout(() => {
                    sidebarZoomSaveTimer = null;
                    persistSidebarZoom(e.target.value);
                }, 60);
            });
            document.getElementById('sidebar-zoom')?.addEventListener('change', (e) => {
                if (sidebarZoomSaveTimer) {
                    clearTimeout(sidebarZoomSaveTimer);
                    sidebarZoomSaveTimer = null;
                }
                persistSidebarZoom(e.target.value);
            });
            document.getElementById('search-engine').addEventListener('change', e => saveSetting('searchEngine', e.target.value, false));
            document.getElementById('always-show-full-url').addEventListener('change', e => saveSetting('alwaysShowFullUrl', e.target.checked, false));
            document.getElementById('url-bar-style')?.addEventListener('change', (e) => {
                const v = e.target.value === 'float' ? 'float' : 'standard';
                saveSetting('urlBarStyle', v, false);
            });
            document.getElementById('page-fill')?.addEventListener('change', (e) => {
                saveSetting('pageFill', e.target.checked === true, false);
            });
            document.getElementById('show-tab-bar-tidy')?.addEventListener('change', (e) => {
                saveSetting('showTabBarTidy', e.target.checked === true, false);
            });
            document.getElementById('show-tab-bar-clear')?.addEventListener('change', (e) => {
                saveSetting('showTabBarClear', e.target.checked === true, false);
            });
            function syncSleepTabsAvailability() {
                const on = document.getElementById('sleep-tabs-enabled')?.checked === true;
                for (const id of ['sleep-tabs-minutes-row', 'sleep-tabs-exceptions-row']) {
                    const row = document.getElementById(id);
                    if (!row) continue;
                    row.classList.toggle('is-disabled', !on);
                    row.querySelectorAll('input, select').forEach((input) => {
                        input.disabled = !on;
                    });
                }
            }
            window.__axisSyncSleepTabsAvailability = syncSleepTabsAvailability;
            document.getElementById('sleep-tabs-enabled')?.addEventListener('change', (e) => {
                saveSetting('sleepTabsEnabled', e.target.checked === true, false);
                syncSleepTabsAvailability();
            });
            syncSleepTabsAvailability();
            function clampSleepAmount(raw, unit) {
                const n = Math.round(Number(raw) || 0);
                const u = unit === 'seconds' || unit === 'hours' ? unit : 'minutes';
                const max = u === 'seconds' ? 86400 : u === 'hours' ? 168 : 10080;
                return Math.min(max, Math.max(1, n || (u === 'minutes' ? 10 : 1)));
            }
            document.getElementById('sleep-tabs-minutes')?.addEventListener('change', (e) => {
                const unit = document.getElementById('sleep-tabs-unit')?.value || 'minutes';
                const amount = clampSleepAmount(e.target.value, unit);
                e.target.value = String(amount);
                saveSetting('sleepTabsMinutes', amount, false);
            });
            document.getElementById('sleep-tabs-unit')?.addEventListener('change', (e) => {
                const unit = e.target.value === 'seconds' || e.target.value === 'hours' ? e.target.value : 'minutes';
                const amountEl = document.getElementById('sleep-tabs-minutes');
                const amount = clampSleepAmount(amountEl?.value, unit);
                if (amountEl) amountEl.value = String(amount);
                saveSetting('sleepTabsUnit', unit, false);
                saveSetting('sleepTabsMinutes', amount, false);
            });
            document.getElementById('sleep-tabs-exceptions')?.addEventListener('change', (e) => {
                const list = String(e.target.value || '')
                    .split(/[\n,]/)
                    .map((item) => item.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0])
                    .filter(Boolean);
                const unique = [...new Set(list)].slice(0, 200);
                e.target.value = unique.join(', ');
                saveSetting('sleepTabsExceptions', unique, false);
            });
            document.getElementById('https-only-mode').addEventListener('change', e => saveSetting('httpsOnlyMode', e.target.checked, false));
            document.getElementById('ad-blocker-enabled').addEventListener('change', e => saveSetting('adBlockerEnabled', e.target.checked, false));
            document.getElementById('javascript-enabled').addEventListener('change', e => saveSetting('javascriptEnabled', e.target.checked, false));
            document.getElementById('screen-time-enabled')?.addEventListener('change', async (e) => {
                settings.screenTimeEnabled = e.target.checked;
                await saveSetting('screenTimeEnabled', e.target.checked, false);
                void renderScreenTimePane();
            });
            document.getElementById('screen-time-clear')?.addEventListener('click', async () => {
                if (!window.electronAPI?.clearScreenTimeData) return;
                await window.electronAPI.clearScreenTimeData();
                settings.screenTimeLog = {};
                settings.screenTimeLimitBaselines = {};
                void renderScreenTimePane();
            });
            function parseScreenTimeLimitInput(rawValue, unit) {
                const value = Math.floor(Number(rawValue) || 0);
                if (value <= 0) return 0;
                const u = String(unit || 'minutes').toLowerCase();
                let seconds = value * 60;
                if (u === 'seconds' || u === 'second' || u === 'sec' || u === 's') {
                    seconds = value;
                } else if (u === 'hours' || u === 'hour' || u === 'hr' || u === 'h') {
                    seconds = value * 3600;
                }
                return Math.min(24 * 3600, Math.max(1, seconds));
            }

            document.getElementById('screen-time-limit-add')?.addEventListener('click', async () => {
                const domainInput = document.getElementById('screen-time-limit-domain');
                const valueEl = document.getElementById('screen-time-limit-value');
                const unitEl = document.getElementById('screen-time-limit-unit');
                let domain = String(domainInput?.value || '')
                    .trim()
                    .toLowerCase()
                    .replace(/^https?:\/\//i, '')
                    .replace(/^www\./i, '')
                    .split('/')[0];
                const limitSeconds = parseScreenTimeLimitInput(valueEl?.value, unitEl?.value);
                if (!domain || limitSeconds <= 0) return;
                let usageToday = 0;
                try {
                    const stats = await window.electronAPI.getScreenTimeStats();
                    usageToday = Number(stats?.domainUsage?.[domain]) || 0;
                } catch (_) {}
                const limits = { ...(settings.screenTimeLimits || {}) };
                limits[domain] = limitSeconds;
                settings.screenTimeLimits = limits;
                const baselines = { ...(settings.screenTimeLimitBaselines || {}) };
                baselines[domain] = usageToday;
                settings.screenTimeLimitBaselines = baselines;
                await saveSetting('screenTimeLimits', limits, false);
                await saveSetting('screenTimeLimitBaselines', baselines, false);
                if (domainInput) domainInput.value = '';
                if (valueEl) valueEl.value = '30';
                if (unitEl) unitEl.value = 'minutes';
                void renderScreenTimePane();
            });
            document.getElementById('incognito-search-engine')?.addEventListener('change', e => saveSetting('searchEngine', e.target.value, false));
            document.getElementById('incognito-https-only-mode')?.addEventListener('change', e => saveSetting('httpsOnlyMode', e.target.checked, false));
            document.getElementById('incognito-link-preview')?.addEventListener('change', e => saveSetting('linkPreview', e.target.checked, false));
            document.getElementById('incognito-ad-blocker-enabled')?.addEventListener('change', e => saveSetting('adBlockerEnabled', e.target.checked, false));
            document.getElementById('incognito-javascript-enabled')?.addEventListener('change', e => saveSetting('javascriptEnabled', e.target.checked, false));
            document.getElementById('incognito-ai-features-enabled')?.addEventListener('change', e => {
                settings.aiFeaturesEnabled = e.target.checked;
                syncIncognitoAiSettingsUi();
                saveSetting('aiFeaturesEnabled', e.target.checked, false);
            });
            document.getElementById('incognito-active-ai-provider')?.addEventListener('change', e => {
                settings.activeAiProviderId = e.target.value || null;
                saveSetting('activeAiProviderId', settings.activeAiProviderId, false);
                renderIncognitoAiProvidersList();
            });
            document.getElementById('incognito-ai-open-add-btn')?.addEventListener('click', () => {
                document.getElementById('incognito-ai-add-block')?.classList.remove('hidden');
                document.getElementById('incognito-ai-provider-key')?.focus();
            });
            document.getElementById('incognito-ai-cancel-key-btn')?.addEventListener('click', () => {
                document.getElementById('incognito-ai-add-block')?.classList.add('hidden');
                const keyEl = document.getElementById('incognito-ai-provider-key');
                const labelEl = document.getElementById('incognito-ai-provider-label');
                if (keyEl) keyEl.value = '';
                if (labelEl) labelEl.value = '';
                incognitoAiToast('');
            });
            document.getElementById('incognito-ai-save-key-btn')?.addEventListener('click', async () => {
                const provider = document.getElementById('incognito-ai-provider-type')?.value || 'groq';
                const apiKey = String(document.getElementById('incognito-ai-provider-key')?.value || '').trim();
                const label = String(document.getElementById('incognito-ai-provider-label')?.value || '').trim();
                if (!apiKey) {
                    incognitoAiToast(t('settings.ai.pasteKeyFirst'), true);
                    return;
                }
                const entry = AxisAiProviders.sanitizeEntry({
                    id: AxisAiProviders.createProviderId(),
                    provider,
                    label,
                    apiKey
                });
                if (!entry) {
                    incognitoAiToast('Could not save that key', true);
                    return;
                }
                if (!Array.isArray(settings.aiProviders)) settings.aiProviders = [];
                settings.aiProviders.push(entry);
                if (!settings.activeAiProviderId) settings.activeAiProviderId = entry.id;
                await persistIncognitoAiProviders();
                document.getElementById('incognito-ai-add-block')?.classList.add('hidden');
                document.getElementById('incognito-ai-provider-key').value = '';
                document.getElementById('incognito-ai-provider-label').value = '';
                incognitoAiToast('API key saved');
                renderIncognitoAiProvidersList();
            });
            document.getElementById('unpinned-clear-mode').addEventListener('change', e => {
                syncUnpinnedClearCustomRow();
                saveSetting('unpinnedClearMode', e.target.value, false);
            });
            document.getElementById('unpinned-clear-custom-minutes').addEventListener('change', e => {
                const mins = Math.min(10080, Math.max(1, parseInt(e.target.value, 10) || 60));
                e.target.value = String(mins);
                saveSetting('unpinnedClearCustomMinutes', mins, false);
            });
            document.getElementById('speech-enabled')?.addEventListener('change', e => saveSetting('speechEnabled', e.target.checked, false));
            document.getElementById('speech-voice')?.addEventListener('change', e => {
                speechVoicePersist = e.target.value || '';
                saveSetting('speechVoiceURI', e.target.value || '', false);
            });
            document.getElementById('speech-rate')?.addEventListener('change', e => saveSetting('speechRate', parseFloat(e.target.value), false));
            document.getElementById('speech-pitch')?.addEventListener('change', e => saveSetting('speechPitch', parseFloat(e.target.value), false));
            document.getElementById('ambient-audio-enabled').addEventListener('change', e => {
                syncAmbientControlsDisabled();
                saveSetting('ambientAudioEnabled', e.target.checked, false);
            });
            document.getElementById('ambient-mute-when-tab-audio').addEventListener('change', e => {
                saveSetting('ambientMuteWhenTabAudio', e.target.checked, false);
            });
            document.getElementById('ambient-audio-preset').addEventListener('change', e => saveSetting('ambientAudioPreset', e.target.value, false));
            let ambientVolSaveTimer = null;
            const persistAmbientVolume = (raw) => {
                const n = Math.max(0, Math.min(100, parseInt(raw, 10) || 0));
                ambientVolLabel.textContent = n + '%';
                saveSetting('ambientAudioVolume', n, false);
            };
            ambientVolInput.addEventListener('input', e => {
                const n = Math.max(0, Math.min(100, parseInt(e.target.value, 10) || 0));
                ambientVolLabel.textContent = n + '%';
                if (ambientVolSaveTimer) clearTimeout(ambientVolSaveTimer);
                ambientVolSaveTimer = setTimeout(() => {
                    ambientVolSaveTimer = null;
                    persistAmbientVolume(e.target.value);
                }, 60);
            });
            ambientVolInput.addEventListener('change', e => {
                if (ambientVolSaveTimer) {
                    clearTimeout(ambientVolSaveTimer);
                    ambientVolSaveTimer = null;
                }
                persistAmbientVolume(e.target.value);
            });
            document.getElementById('ui-theme').addEventListener('change', async e => {
                const v =
                    e.target.value === 'light' || e.target.value === 'system'
                        ? e.target.value
                        : 'dark';
                settings.uiTheme = v;
                await syncSettingsLightTint();
                saveSetting('uiTheme', v, true);
            });
            document.getElementById('theme-color').addEventListener('input', e => {
                saveSetting('themeColor', e.target.value, true);
                updateThemePreview();
            });
            document.getElementById('gradient-color').addEventListener('input', e => {
                saveSetting('gradientColor', e.target.value, true);
                updateThemePreview();
            });
            document.getElementById('gradient-enabled').addEventListener('change', e => {
                const v = e.target.checked;
                saveSetting('gradientEnabled', v, true);
                syncGradientRowsVisibility();
                updateThemePreview();
            });
            document.getElementById('gradient-direction').addEventListener('change', e => {
                saveSetting('gradientDirection', e.target.value, true);
                updateThemePreview();
            });
            document.getElementById('theme-schedule-enabled')?.addEventListener('change', () => {
                syncThemeScheduleRows();
                persistThemeSchedule();
            });
            document.getElementById('theme-schedule-add')?.addEventListener('click', () => {
                if (themeScheduleItems.length >= 10) return;
                themeScheduleItems.push({
                    id: `ts${Date.now().toString(36)}`,
                    start: nextScheduleClock(),
                    themeColor: themeHexOk(settings.themeColor, '#1a1a1a'),
                    gradientColor: themeHexOk(settings.gradientColor, '#2a2a2a'),
                    gradientEnabled: false,
                    gradientDirection: themeGradientDirection(settings.gradientDirection),
                    uiTheme: settings.uiTheme === 'light' || settings.uiTheme === 'system' ? settings.uiTheme : 'dark'
                });
                renderThemeScheduleList();
                persistThemeSchedule();
            });
            document.getElementById('ntp-welcome-enabled')?.addEventListener('change', e => {
                syncNtpSettingsNestedState();
                saveSetting('ntpWelcomeEnabled', e.target.checked, false);
            });
            document.getElementById('new-tab-mode-select')?.addEventListener('change', (e) => {
                const v = e.target.value === 'spotlight' ? 'spotlight' : 'page';
                saveSetting('newTabMode', v, false);
            });
            document.getElementById('ntp-welcome-greeting')?.addEventListener('change', e => saveSetting('ntpWelcomeGreeting', e.target.checked, false));
            function saveNtpGreetingName() {
                const el = document.getElementById('ntp-greeting-name');
                if (!el) return;
                const trimmed = String(el.value || '').trim().slice(0, 64);
                saveSetting('ntpGreetingName', trimmed || 'User', false);
            }
            document.getElementById('ntp-greeting-name')?.addEventListener('change', saveNtpGreetingName);
            document.getElementById('ntp-greeting-name')?.addEventListener('blur', saveNtpGreetingName);
            document.getElementById('ntp-ai-search')?.addEventListener('change', e => saveSetting('ntpAiSearchEnabled', e.target.checked, false));
            document.getElementById('ntp-show-settings-shortcut')?.addEventListener('change', e =>
                saveSetting('ntpShowSettingsShortcut', e.target.checked, false)
            );
            document.getElementById('ntp-widgets-enabled')?.addEventListener('change', e => {
                saveSetting('ntpWidgetsEnabled', e.target.checked, false);
                syncNtpWidgetSettingsFields();
            });
            document.getElementById('ntp-widget-backgrounds')?.addEventListener('change', e =>
                saveSetting('ntpWidgetBackgrounds', e.target.checked, false)
            );
            document.getElementById('ntp-show-widgets-edit-button')?.addEventListener('change', e =>
                saveSetting('ntpShowWidgetsEditButton', e.target.checked, false)
            );
            document.getElementById('ntp-widgets-active-list')?.addEventListener('change', (e) => {
                const shopProvider = e.target.closest('[data-ntp-shop-provider]');
                if (shopProvider) {
                    const def = window.AxisAiProviders?.getProviderDef?.(shopProvider.value);
                    const secret = shopProvider.closest('.ntp-shop-key')?.querySelector('[data-ntp-shop-secret]');
                    if (secret && def?.keyPlaceholder && !String(secret.value || '').trim()) {
                        secret.placeholder = `Paste key (${def.keyPlaceholder})`;
                    }
                    return;
                }
                const input = e.target.closest('[data-ntp-field][data-widget-id]');
                if (!input) return;
                const field = input.dataset.ntpField;
                const widgetId = input.dataset.widgetId;
                if (!field || !widgetId) return;
                let value = String(input.value || '').trim();
                if (field === 'hour12') value = value !== 'false';
                if (field === 'weekStartsOn') value = Number(value) === 1 ? 1 : 0;
                if (field === 'calendarSystem') {
                    value = window.AxisNtpWidgets?.normalizeCalendarSystem
                        ? window.AxisNtpWidgets.normalizeCalendarSystem(value)
                        : value || 'gregory';
                }
                if (field === 'viewMode') {
                    value = window.AxisNtpWidgets?.normalizeCalendarViewMode
                        ? window.AxisNtpWidgets.normalizeCalendarViewMode(value)
                        : value || 'auto';
                }
                if (field === 'frequency') {
                    value = window.AxisNtpWidgets?.normalizeShopFrequency
                        ? window.AxisNtpWidgets.normalizeShopFrequency(value)
                        : value || 'startup';
                }
                if (field === 'product' || field === 'notes' || field === 'place') {
                    void patchNtpWidgetConfigById(widgetId, {
                        [field]: value,
                        lastResult: undefined,
                        lastScanAt: undefined,
                        lastAttemptAt: undefined,
                        lastAttemptSig: undefined
                    });
                    return;
                }
                void patchNtpWidgetConfigById(widgetId, { [field]: value });
            });

            let weatherCitySearchTimer = null;
            let weatherCitySearchToken = 0;
            let tickerSearchTimer = null;
            let tickerSearchToken = 0;
            document.getElementById('ntp-widgets-active-list')?.addEventListener('input', (e) => {
                const tickerSearch = e.target.closest('[data-ntp-ticker-search]');
                if (tickerSearch) {
                    const widgetId = tickerSearch.dataset.widgetId;
                    const picker = tickerSearch.closest('.ntp-ticker-picker');
                    const resultsEl = picker?.querySelector('[data-ntp-ticker-results]');
                    const api = window.AxisNtpWidgets;
                    if (!widgetId || !resultsEl || !api?.searchTickers) return;

                    const q = String(tickerSearch.value || '').trim();
                    clearTimeout(tickerSearchTimer);
                    if (q.length < 1) {
                        resultsEl.classList.add('hidden');
                        resultsEl.innerHTML = '';
                        return;
                    }

                    const token = ++tickerSearchToken;
                    resultsEl.innerHTML = '<div class="ntp-weather-city-empty">' + escapeHtml(t('settings.weather.searching')) + '</div>';
                    resultsEl.classList.remove('hidden');

                    tickerSearchTimer = setTimeout(async () => {
                        let rows = [];
                        let failed = false;
                        try {
                            if (typeof window.electronAPI?.searchTickers === 'function') {
                                const res = await window.electronAPI.searchTickers(q, 10);
                                if (res?.ok && Array.isArray(res.results)) {
                                    rows = res.results;
                                } else {
                                    failed = true;
                                    rows = await api.searchTickers(q, { limit: 10 });
                                }
                            } else {
                                rows = await api.searchTickers(q, { limit: 10 });
                            }
                        } catch (_) {
                            failed = true;
                            rows = [];
                        }
                        if (token !== tickerSearchToken) return;
                        if (!rows.length) {
                            resultsEl.innerHTML = failed
                                ? '<div class="ntp-weather-city-empty">Couldn’t reach ticker search - check your connection and try again</div>'
                                : '<div class="ntp-weather-city-empty">No tickers found - try another symbol</div>';
                            resultsEl.classList.remove('hidden');
                            return;
                        }
                        resultsEl.innerHTML = rows
                            .map((r) => {
                                const symbol = escapeHtml(r.symbol || '');
                                const rawName = String(r.name || '').trim();
                                const nameText =
                                    rawName &&
                                    rawName.toUpperCase() !== String(r.symbol || '').toUpperCase()
                                        ? rawName
                                        : '';
                                const metaBits = [r.type, r.exch].filter(Boolean).join(' · ');
                                const restParts = [nameText, metaBits].filter(Boolean);
                                const rest = restParts.length
                                    ? ` - <span class="ntp-ticker-option-rest">${escapeHtml(restParts.join(' · '))}</span>`
                                    : '';
                                return `<div class="ntp-ticker-option" role="option" tabindex="0" data-ntp-ticker-pick
        data-widget-id="${escapeHtml(widgetId)}"
        data-symbol="${symbol}" title="${symbol}${nameText ? ' - ' + escapeHtml(nameText) : ''}">
  <span class="ntp-ticker-option-sym">${symbol}</span>${rest}
</div>`;
                            })
                            .join('');
                        resultsEl.classList.remove('hidden');
                    }, 200);
                    return;
                }

                const search = e.target.closest('[data-ntp-city-search], [data-ntp-weather-city-search]');
                if (!search) return;
                const widgetId = search.dataset.widgetId;
                const picker = search.closest('.ntp-city-picker, .ntp-weather-city-picker');
                const resultsEl = picker?.querySelector(
                    '[data-ntp-city-results], [data-ntp-weather-city-results]'
                );
                const api = window.AxisNtpWidgets;
                if (!widgetId || !resultsEl || !api?.searchCities) return;

                const q = String(search.value || '').trim();
                clearTimeout(weatherCitySearchTimer);
                if (q.length < 2) {
                    resultsEl.classList.add('hidden');
                    resultsEl.innerHTML = '';
                    return;
                }

                const token = ++weatherCitySearchToken;
                resultsEl.innerHTML = '<div class="ntp-weather-city-empty">' + escapeHtml(t('settings.weather.searching')) + '</div>';
                resultsEl.classList.remove('hidden');

                weatherCitySearchTimer = setTimeout(async () => {
                    let rows = [];
                    let failed = false;
                    try {
                        if (typeof window.electronAPI?.searchWeatherCities === 'function') {
                            const res = await window.electronAPI.searchWeatherCities(q, 12);
                            if (res?.ok && Array.isArray(res.results)) {
                                rows = res.results;
                            } else {
                                failed = true;
                                rows = await api.searchCities(q, { limit: 12 });
                            }
                        } else {
                            rows = await api.searchCities(q, { limit: 12 });
                        }
                    } catch (_) {
                        failed = true;
                        rows = [];
                    }
                    if (token !== weatherCitySearchToken) return;
                    if (!rows.length) {
                        resultsEl.innerHTML = failed
                            ? '<div class="ntp-weather-city-empty">Couldn’t reach city search - check your connection and try again</div>'
                            : '<div class="ntp-weather-city-empty">No cities found - try another spelling</div>';
                        resultsEl.classList.remove('hidden');
                        return;
                    }
                    resultsEl.innerHTML = rows
                        .map((r) => {
                            const label = escapeHtml(r.label || r.name || '');
                            return `<button type="button" class="ntp-weather-city-option" data-ntp-city-pick
        data-widget-id="${escapeHtml(widgetId)}"
        data-city="${escapeHtml(r.name || '')}"
        data-label="${escapeHtml(r.label || r.name || '')}"
        data-short="${escapeHtml(r.short || r.name || '')}"
        data-tz="${escapeHtml(r.timezone || '')}"
        data-lat="${r.latitude ?? ''}"
        data-lon="${r.longitude ?? ''}">${label}</button>`;
                        })
                        .join('');
                    resultsEl.classList.remove('hidden');
                }, 200);
            });

            document.getElementById('ntp-widgets-active-list')?.addEventListener('keydown', (e) => {
                const addStore = e.target.closest('[data-ntp-shop-add]');
                if (addStore && e.key === 'Enter') {
                    e.preventDefault();
                    const widgetId = addStore.dataset.widgetId;
                    const name = String(addStore.value || '').trim();
                    if (!widgetId || name.length < 2) return;
                    const next = getNtpShopStores(widgetId).concat(name);
                    addStore.value = '';
                    void setNtpShopStores(widgetId, next);
                    return;
                }
                if (e.key !== 'Enter' && e.key !== ' ') return;
                const opt = e.target.closest('[data-ntp-ticker-pick]');
                if (!opt) return;
                e.preventDefault();
                opt.click();
            });

            function shopKeyState(widgetId) {
                const cur = shopKeyUi.get(widgetId) || {};
                return cur;
            }

            async function saveShopKey(widgetId, root) {
                const provider = root?.querySelector('[data-ntp-shop-provider]')?.value || 'groq';
                let apiKey = String(root?.querySelector('[data-ntp-shop-secret]')?.value || '').trim();
                const label = String(root?.querySelector('[data-ntp-shop-label]')?.value || '').trim();
                const ui = shopKeyState(widgetId);
                const existing = getNtpShopKey(widgetId);
                if (ui.editing && !apiKey) apiKey = String(existing?.apiKey || '').trim();
                if (!apiKey) {
                    shopKeyUi.set(widgetId, { ...ui, open: true, toast: t('settings.ai.pasteKeyFirst'), error: true });
                    renderNtpWidgetSettingsList();
                    return;
                }
                const entry = window.AxisAiProviders?.sanitizeEntry?.({
                    id: existing?.id || window.AxisAiProviders.createProviderId(),
                    provider,
                    label,
                    apiKey,
                    model: existing?.model || ''
                });
                if (!entry) {
                    shopKeyUi.set(widgetId, { ...ui, open: true, toast: t('settings.ai.saveKeyFail'), error: true });
                    renderNtpWidgetSettingsList();
                    return;
                }
                shopKeyUi.set(widgetId, {
                    open: false,
                    editing: false,
                    revealed: false,
                    toast: t('common.saved'),
                    error: false
                });
                await patchNtpWidgetConfigById(widgetId, {
                    aiKey: entry,
                    lastResult: undefined,
                    lastScanAt: undefined,
                    lastAttemptAt: undefined,
                    lastAttemptSig: undefined
                });
                renderNtpWidgetSettingsList();
            }

            function getNtpShopKey(widgetId) {
                const api = window.AxisNtpWidgets;
                const layout = api
                    ? api.normalizeLayout(settings.ntpWidgetLayout)
                    : Array.isArray(settings.ntpWidgetLayout)
                      ? settings.ntpWidgetLayout
                      : [];
                const w = layout.find((x) => x.id === widgetId);
                if (!w) return null;
                return api?.normalizeShopKey ? api.normalizeShopKey(w.config?.aiKey) : w.config?.aiKey || null;
            }

            document.getElementById('ntp-widgets-active-list')?.addEventListener('click', (e) => {
                const shopKeyOpen = e.target.closest('[data-ntp-shop-key-open]');
                if (shopKeyOpen) {
                    e.preventDefault();
                    const widgetId = shopKeyOpen.dataset.widgetId;
                    shopKeyUi.set(widgetId, { open: true, editing: false, revealed: false, toast: '', error: false });
                    renderNtpWidgetSettingsList();
                    document.querySelector(`[data-ntp-shop-secret][data-widget-id="${CSS.escape(widgetId)}"]`)?.focus();
                    return;
                }
                const shopKeyCancel = e.target.closest('[data-ntp-shop-key-cancel]');
                if (shopKeyCancel) {
                    e.preventDefault();
                    const widgetId = shopKeyCancel.dataset.widgetId;
                    const ui = shopKeyState(widgetId);
                    shopKeyUi.set(widgetId, { ...ui, open: false, editing: false, toast: '', error: false });
                    renderNtpWidgetSettingsList();
                    return;
                }
                const shopKeySave = e.target.closest('[data-ntp-shop-key-save]');
                if (shopKeySave) {
                    e.preventDefault();
                    const widgetId = shopKeySave.dataset.widgetId;
                    const root = shopKeySave.closest('.ntp-shop-key');
                    if (widgetId && root) void saveShopKey(widgetId, root);
                    return;
                }
                const shopKeyGet = e.target.closest('[data-ntp-shop-key-get]');
                if (shopKeyGet) {
                    e.preventDefault();
                    const root = shopKeyGet.closest('.ntp-shop-key');
                    const provider = root?.querySelector('[data-ntp-shop-provider]')?.value || 'groq';
                    const def = window.AxisAiProviders?.getProviderDef?.(provider);
                    const url = def?.signupUrl || 'https://console.groq.com/keys';
                    if (window.electronAPI?.openExternalUrl) window.electronAPI.openExternalUrl(url);
                    else if (window.electronAPI?.openUrlInBrowser) window.electronAPI.openUrlInBrowser(url);
                    return;
                }
                const shopKeyEdit = e.target.closest('[data-ntp-shop-key-edit]');
                if (shopKeyEdit) {
                    e.preventDefault();
                    const widgetId = shopKeyEdit.dataset.widgetId;
                    const entry = getNtpShopKey(widgetId);
                    if (!widgetId || !entry) return;
                    void (async () => {
                        shopKeyUi.set(widgetId, { ...shopKeyState(widgetId), toast: t('settings.ai.waitingAuth'), error: false });
                        renderNtpWidgetSettingsList();
                        try {
                            const ok = await window.electronAPI.vaultVerifyDevice(t('settings.ai.editKey'));
                            if (!ok) {
                                shopKeyUi.set(widgetId, { open: false, editing: false, revealed: false, toast: t('settings.ai.authCancelled'), error: true });
                                renderNtpWidgetSettingsList();
                                return;
                            }
                            shopKeyUi.set(widgetId, { open: true, editing: true, revealed: false, toast: '', error: false });
                            renderNtpWidgetSettingsList();
                            document.querySelector(`[data-ntp-shop-secret][data-widget-id="${CSS.escape(widgetId)}"]`)?.focus();
                        } catch (err) {
                            shopKeyUi.set(widgetId, { open: false, editing: false, revealed: false, toast: err?.message || t('settings.ai.verifyFail'), error: true });
                            renderNtpWidgetSettingsList();
                        }
                    })();
                    return;
                }
                const shopKeyRemove = e.target.closest('[data-ntp-shop-key-remove]');
                if (shopKeyRemove) {
                    e.preventDefault();
                    const widgetId = shopKeyRemove.dataset.widgetId;
                    if (!widgetId) return;
                    shopKeyUi.set(widgetId, { open: false, editing: false, revealed: false, toast: '', error: false });
                    void patchNtpWidgetConfigById(widgetId, {
                        aiKey: undefined,
                        lastResult: undefined,
                        lastScanAt: undefined,
                        lastAttemptAt: undefined,
                        lastAttemptSig: undefined
                    }).then(() => renderNtpWidgetSettingsList());
                    return;
                }
                const shopEye = e.target.closest('[data-ntp-shop-eye]');
                if (shopEye) {
                    e.preventDefault();
                    const widgetId = shopEye.dataset.widgetId;
                    const ui = shopKeyState(widgetId);
                    if (ui.revealed) {
                        shopKeyUi.set(widgetId, { ...ui, revealed: false, toast: '', error: false });
                        renderNtpWidgetSettingsList();
                        return;
                    }
                    void (async () => {
                        shopKeyUi.set(widgetId, { ...ui, toast: t('settings.ai.waitingAuth'), error: false });
                        renderNtpWidgetSettingsList();
                        try {
                            const ok = await window.electronAPI.vaultVerifyDevice(t('settings.ai.showKey'));
                            if (!ok) {
                                shopKeyUi.set(widgetId, { ...shopKeyState(widgetId), toast: t('settings.ai.authCancelled'), error: true });
                                renderNtpWidgetSettingsList();
                                return;
                            }
                            shopKeyUi.set(widgetId, { ...shopKeyState(widgetId), revealed: true, toast: '', error: false });
                            renderNtpWidgetSettingsList();
                        } catch (err) {
                            shopKeyUi.set(widgetId, { ...shopKeyState(widgetId), toast: err?.message || t('settings.ai.verifyFail'), error: true });
                            renderNtpWidgetSettingsList();
                        }
                    })();
                    return;
                }
                const shopMove = e.target.closest('[data-ntp-shop-move]');
                if (shopMove) {
                    e.preventDefault();
                    if (shopMove.disabled) return;
                    const widgetId = shopMove.dataset.widgetId;
                    const name = shopMove.getAttribute('data-store') || '';
                    const dir = shopMove.getAttribute('data-ntp-shop-move') === 'up' ? -1 : 1;
                    if (!widgetId || !name) return;
                    void moveNtpShopStore(widgetId, name, dir);
                    return;
                }
                const shopRemove = e.target.closest('[data-ntp-shop-remove]');
                if (shopRemove) {
                    e.preventDefault();
                    const widgetId = shopRemove.dataset.widgetId;
                    const name = shopRemove.getAttribute('data-store') || '';
                    if (!widgetId || !name) return;
                    const next = getNtpShopStores(widgetId).filter(
                        (item) => item.toLowerCase() !== name.toLowerCase()
                    );
                    void setNtpShopStores(widgetId, next);
                    return;
                }
                const moveBtn = e.target.closest('[data-ntp-ticker-move]');
                if (moveBtn) {
                    e.preventDefault();
                    if (moveBtn.disabled) return;
                    const widgetId = moveBtn.dataset.widgetId;
                    const symbol = moveBtn.getAttribute('data-symbol') || '';
                    const dir = moveBtn.getAttribute('data-ntp-ticker-move') === 'up' ? -1 : 1;
                    if (!widgetId || !symbol) return;
                    void moveNtpTicker(widgetId, symbol, dir);
                    return;
                }

                const removeChip = e.target.closest('[data-ntp-ticker-remove]');
                if (removeChip) {
                    e.preventDefault();
                    const widgetId = removeChip.dataset.widgetId;
                    const symbol = removeChip.getAttribute('data-symbol') || '';
                    if (!widgetId || !symbol) return;
                    const next = getNtpTickerSymbols(widgetId).filter((s) => s !== symbol);
                    void setNtpTickerSymbols(widgetId, next);
                    return;
                }

                const tickerOpt = e.target.closest('[data-ntp-ticker-pick]');
                if (tickerOpt) {
                    e.preventDefault();
                    const widgetId = tickerOpt.dataset.widgetId;
                    const symbol = tickerOpt.getAttribute('data-symbol') || '';
                    if (!widgetId || !symbol) return;
                    const current = getNtpTickerSymbols(widgetId);
                    const next = window.AxisNtpWidgets?.normalizeMarketSymbols
                        ? window.AxisNtpWidgets.normalizeMarketSymbols([...current, symbol])
                        : [...current, symbol].slice(0, 8);
                    const picker = tickerOpt.closest('.ntp-ticker-picker');
                    const search = picker?.querySelector('[data-ntp-ticker-search]');
                    const resultsEl = picker?.querySelector('[data-ntp-ticker-results]');
                    if (search) search.value = '';
                    if (resultsEl) {
                        resultsEl.classList.add('hidden');
                        resultsEl.innerHTML = '';
                    }
                    void setNtpTickerSymbols(widgetId, next);
                    return;
                }

                const opt = e.target.closest('[data-ntp-city-pick], [data-ntp-weather-pick]');
                if (!opt) return;
                e.preventDefault();
                const widgetId = opt.dataset.widgetId;
                if (!widgetId) return;
                const city = opt.getAttribute('data-city') || '';
                const label = opt.getAttribute('data-label') || city;
                const short = opt.getAttribute('data-short') || city;
                const timezone = opt.getAttribute('data-tz') || '';
                const lat = Number(opt.getAttribute('data-lat'));
                const lon = Number(opt.getAttribute('data-lon'));
                const picker = opt.closest('.ntp-city-picker, .ntp-weather-city-picker');
                const selected = picker?.querySelector(
                    '[data-ntp-city-selected], [data-ntp-weather-selected]'
                );
                const search = picker?.querySelector(
                    '[data-ntp-city-search], [data-ntp-weather-city-search]'
                );
                const resultsEl = picker?.querySelector(
                    '[data-ntp-city-results], [data-ntp-weather-city-results]'
                );
                if (selected) selected.textContent = label;
                if (search) search.value = '';
                if (resultsEl) {
                    resultsEl.classList.add('hidden');
                    resultsEl.innerHTML = '';
                }
                const patch = {
                    city,
                    placeLabel: short || label,
                    latitude: Number.isFinite(lat) ? lat : undefined,
                    longitude: Number.isFinite(lon) ? lon : undefined
                };
                if (timezone) patch.timezone = timezone;
                void patchNtpWidgetConfigById(widgetId, patch);
            });

            document.getElementById('ntp-widgets-reset-layout')?.addEventListener('click', () => {
                void (async () => {
                    settings.ntpWidgetLayout = [];
                    await saveSetting('ntpWidgetLayout', settings.ntpWidgetLayout, false);
                    syncNtpWidgetSettingsFields();
                })();
            });
            document.getElementById('ai-features-enabled')?.addEventListener('change', e => {
                settings.aiFeaturesEnabled = e.target.checked;
                syncAiFeaturesSettingsUi();
                saveSetting('aiFeaturesEnabled', e.target.checked, false);
            });
            document.getElementById('transparent-sites').addEventListener('change', e => {
                saveSetting('transparentSites', e.target.checked, true);
            });
            document.getElementById('site-theme-color')?.addEventListener('change', e => {
                saveSetting('siteThemeColor', e.target.checked, true);
            });
            document.getElementById('link-preview').addEventListener('change', e => {
                saveSetting('linkPreview', e.target.checked, false);
            });
            document.getElementById('nav-gesture-enabled')?.addEventListener('change', (e) => {
                settings.navGestureEnabled = e.target.checked;
                syncGesturesSettingsUi();
                saveSetting('navGestureEnabled', e.target.checked, false);
            });
            document.getElementById('profile-swipe-enabled')?.addEventListener('change', (e) => {
                settings.profileSwipeEnabled = e.target.checked;
                syncGesturesSettingsUi();
                saveSetting('profileSwipeEnabled', e.target.checked, false);
            });
            const navGestureSensInput = document.getElementById('nav-gesture-sensitivity');
            const navGestureSensLabel = document.getElementById('nav-gesture-sensitivity-label');
            navGestureSensInput?.addEventListener('input', (e) => {
                const v = Math.max(50, Math.min(150, parseInt(e.target.value, 10) || 100));
                if (navGestureSensLabel) navGestureSensLabel.textContent = `${v}%`;
                settings.navGestureSensitivity = v;
                syncGesturesSettingsUi();
            });
            navGestureSensInput?.addEventListener('change', (e) => {
                const v = Math.max(50, Math.min(150, parseInt(e.target.value, 10) || 100));
                settings.navGestureSensitivity = v;
                if (navGestureSensLabel) navGestureSensLabel.textContent = `${v}%`;
                syncGesturesSettingsUi();
                saveSetting('navGestureSensitivity', v, false);
            });
            syncGesturesSettingsUi();
            wclInput.addEventListener('input', (e) => {
                const v = parseInt(e.target.value, 10);
                const n = Number.isFinite(v) ? v : 0;
                wclLabel.textContent = formatWindowChromeLightLabel(n);
                settings.windowChromeLight = n;
                syncNativeWindowChromeTransparency();
            });
            wclInput.addEventListener('change', (e) => {
                const v = Math.max(0, Math.min(100, parseInt(e.target.value, 10) || 0));
                settings.windowChromeLight = v;
                syncNativeWindowChromeTransparency();
                saveSetting('windowChromeLight', v, true);
                wclLabel.textContent = formatWindowChromeLightLabel(v);
            });
            
            // History - load in pages as you scroll
            const HISTORY_PAGE_SIZE = 60;
            let historyAllItems = [];
            let historyVisibleCount = 0;
            let historySearchQuery = '';
            let historyObserver = null;

            function buildHistoryItemHtml(item) {
                return `<div class="history-item" data-url="${escapeHtml(item.url)}" data-id="${escapeHtml(String(item.id))}">
                            <img class="history-favicon" src="${escapeHtml(item.favicon || '')}" alt="" onerror="this.style.display='none'">
                            <div class="history-info">
                                <div class="history-title">${escapeHtml(item.title)}</div>
                                <div class="history-url">${escapeHtml(item.url)}</div>
                            </div>
                            <div class="history-time">${escapeHtml(formatTimeAgo(item.timestamp))}</div>
                            <button class="history-delete" data-id="${item.id}">Delete</button>
                </div>`;
            }

            let historyFilteredCache = null;

            function filterHistoryLocally() {
                const q = historySearchQuery.trim().toLowerCase();
                if (!q) return historyAllItems;
                return historyAllItems.filter((item) => {
                    const title = String(item.title || '').toLowerCase();
                    const url = String(item.url || '').toLowerCase();
                    return title.includes(q) || url.includes(q);
                });
            }

            function getFilteredHistoryItems() {
                if (Array.isArray(historyFilteredCache)) return historyFilteredCache;
                return filterHistoryLocally();
            }

            async function refreshHistoryFilter() {
                const q = historySearchQuery.trim();
                if (!q) {
                    historyFilteredCache = historyAllItems;
                    return;
                }
                try {
                    if (typeof window.electronAPI?.filterHistory === 'function') {
                        const hits = await window.electronAPI.filterHistory(q);
                        if (historySearchQuery.trim() !== q) return;
                        if (Array.isArray(hits)) {
                            historyFilteredCache = hits;
                            return;
                        }
                    }
                } catch (_) {}
                if (historySearchQuery.trim() !== q) return;
                historyFilteredCache = filterHistoryLocally();
            }

            function wireHistoryListHandlers(list) {
                list.querySelectorAll('.history-delete').forEach((btn) => {
                    if (btn.dataset.bound) return;
                    btn.dataset.bound = '1';
                    btn.addEventListener('click', async (e) => {
                        e.stopPropagation();
                        const rawId = btn.dataset.id;
                        const id = /^\d+$/.test(String(rawId || '')) ? parseInt(rawId, 10) : rawId;
                        await window.electronAPI.deleteHistoryItem(id);
                        populateHistory();
                    });
                });
                list.querySelectorAll('.history-item').forEach((item) => {
                    if (item.dataset.bound) return;
                    item.dataset.bound = '1';
                    item.addEventListener('click', (e) => {
                        if (e.target.closest('.history-delete')) return;
                        const url = (item.dataset.url || '').trim();
                        if (!url) return;
                        void window.electronAPI?.openUrlInBrowser?.(url);
                    });
                });
            }

            function updateHistoryCountLabel() {
                const el = document.getElementById('history-count');
                if (!el) return;
                const filtered = getFilteredHistoryItems();
                const total = filtered.length;
                const shown = Math.min(historyVisibleCount, total);
                if (total === 0) {
                    el.textContent = '';
                    return;
                }
                if (shown >= total) {
                    el.textContent = `${total} item${total === 1 ? '' : 's'}`;
                } else {
                    el.textContent = `${shown} of ${total}`;
                }
            }

            function updateHistorySentinel(hasMore) {
                const list = document.getElementById('history-list');
                if (!list) return;
                updateHistoryCountLabel();
                let sentinel = document.getElementById('history-load-sentinel');
                let status = document.getElementById('history-load-status');
                if (!hasMore) {
                    sentinel?.remove();
                    if (status) status.remove();
                    if (historyObserver) {
                        historyObserver.disconnect();
                        historyObserver = null;
                    }
                    return;
                }
                if (!sentinel) {
                    sentinel = document.createElement('div');
                    sentinel.id = 'history-load-sentinel';
                    sentinel.className = 'history-load-sentinel';
                    list.appendChild(sentinel);
                } else if (sentinel.parentElement !== list) {
                    list.appendChild(sentinel);
                }
                if (!status) {
                    status = document.createElement('div');
                    status.id = 'history-load-status';
                    status.className = 'history-load-more';
                    list.appendChild(status);
                } else if (status.parentElement !== list) {
                    list.insertBefore(status, sentinel);
                }
                status.textContent = t('settings.history.more');
                setupHistoryObserver(sentinel);
            }

            function setupHistoryObserver(sentinel) {
                const root = document.querySelector('.main');
                if (!root || !sentinel) return;
                if (historyObserver) historyObserver.disconnect();
                historyObserver = new IntersectionObserver(
                    (entries) => {
                        if (entries.some((entry) => entry.isIntersecting)) {
                            renderMoreHistory(false);
                        }
                    },
                    { root, rootMargin: '240px 0px' }
                );
                historyObserver.observe(sentinel);
            }

            function renderMoreHistory(reset = false) {
                const list = document.getElementById('history-list');
                if (!list) return;
                const filtered = getFilteredHistoryItems();
                if (reset) {
                    historyVisibleCount = 0;
                    list.innerHTML = '';
                }
                if (filtered.length === 0) {
                    historyVisibleCount = 0;
                    list.innerHTML = '<div class="empty-state">' + escapeHtml(t('settings.history.empty')) + '</div>';
                    if (historyObserver) {
                        historyObserver.disconnect();
                        historyObserver = null;
                    }
                    updateHistoryCountLabel();
                    return;
                }
                const batch = filtered.slice(historyVisibleCount, historyVisibleCount + HISTORY_PAGE_SIZE);
                if (!batch.length) {
                    updateHistorySentinel(false);
                    return;
                }
                historyVisibleCount += batch.length;
                const html = batch.map((item) => buildHistoryItemHtml(item)).join('');
                const status = document.getElementById('history-load-status');
                if (status && list.contains(status)) {
                    status.insertAdjacentHTML('beforebegin', html);
                } else {
                    list.insertAdjacentHTML('beforeend', html);
                }
                wireHistoryListHandlers(list);
                updateHistorySentinel(historyVisibleCount < filtered.length);
            }

            async function populateHistory() {
                const list = document.getElementById('history-list');
                if (!list) return;
                try {
                    historyAllItems = (await window.electronAPI.getHistory()) || [];
                    historySearchQuery = document.getElementById('history-search')?.value || '';
                    await refreshHistoryFilter();
                    renderMoreHistory(true);
                } catch (e) {
                    list.innerHTML = '<div class="empty-state">' + escapeHtml(t('settings.history.loadFail')) + '</div>';
                }
            }
            let historySearchTimer = null;
            document.getElementById('history-search').addEventListener('input', (e) => {
                historySearchQuery = e.target.value || '';
                if (historySearchTimer) clearTimeout(historySearchTimer);
                historySearchTimer = setTimeout(async () => {
                    historySearchTimer = null;
                    await refreshHistoryFilter();
                    if ((document.getElementById('history-search')?.value || '') !== historySearchQuery) return;
                    renderMoreHistory(true);
                }, 120);
            });
            document.getElementById('clear-history').addEventListener('click', async () => {
                if (confirm(t('settings.history.clearConfirm'))) {
                    await window.electronAPI.clearHistory();
                    populateHistory();
                }
            });
            // History loads when that section is opened (or prefetched in native mode).
            
            // Shortcuts: overrides store null = disabled; omitted key = use default
            async function persistShortcutOverrides() {
                await window.electronAPI.setShortcuts(shortcutOverrides);
            }
            async function persistCustomShortcuts() {
                customShortcuts = await window.electronAPI.setCustomShortcuts(customShortcuts);
            }
            async function reloadShortcutState() {
                shortcutOverrides = (await window.electronAPI.getShortcutOverrides()) || {};
                shortcutDefaults = (await window.electronAPI.getDefaultShortcuts()) || {};
                customShortcuts = (await window.electronAPI.getCustomShortcuts?.()) || [];
                customShortcuts = customShortcuts.filter(
                    (cs) =>
                        cs &&
                        cs.keys &&
                        ((Array.isArray(cs.steps) && cs.steps.length) || cs.command)
                );
            }
            function mergedActiveShortcuts() {
                const merged = {};
                for (const { action } of SHORTCUT_ACTIONS) {
                    const def = shortcutDefaults[action];
                    if (!def) continue;
                    if (Object.prototype.hasOwnProperty.call(shortcutOverrides, action)) {
                        const v = shortcutOverrides[action];
                        if (v !== null && v !== '' && v !== '__disabled__') merged[action] = v;
                    } else {
                        merged[action] = def;
                    }
                }
                return merged;
            }
            function shortcutLabel(item) {
                return item.labelKey
                    ? t(item.labelKey, item.labelN != null ? { n: item.labelN } : undefined)
                    : item.label || item.name || item.action;
            }
            function isBindableSingleKey(key) {
                if (!key || typeof key !== 'string') return false;
                if (/^F\d{1,2}$/i.test(key)) return true;
                if (
                    /^(Space|Tab|Enter|Backspace|Delete|Left|Right|Up|Down|Home|End|PageUp|PageDown|Comma|Period|Slash|Backslash|Minus|Equal|Backquote)$/.test(
                        key
                    )
                ) {
                    return true;
                }
                if (key.length === 1 && /[A-Za-z0-9]/.test(key)) return true;
                return false;
            }
            function isCompleteShortcut(accel) {
                if (!accel || typeof accel !== 'string') return false;
                const parts = accel.split('+').filter(Boolean);
                if (!parts.length) return false;
                if (parts.length >= 2) return true;
                return isBindableSingleKey(parts[0]);
            }
            function captureShortcutFromEvent(e) {
                if (!e) return null;
                const isMac = navigator.platform.toUpperCase().includes('MAC');
                const parts = [];
                if (isMac && e.metaKey) parts.push('Cmd');
                else if (e.ctrlKey) parts.push('Ctrl');
                if (e.altKey) parts.push('Alt');
                if (e.shiftKey) parts.push('Shift');
                let key = e.key;
                if (key === ' ') key = 'Space';
                else if (key === 'ArrowLeft') key = 'Left';
                else if (key === 'ArrowRight') key = 'Right';
                else if (key === 'ArrowUp') key = 'Up';
                else if (key === 'ArrowDown') key = 'Down';
                else if (key === 'Escape') return null;
                else if (key.length === 1) key = key.toUpperCase();
                if (['Control', 'Meta', 'Alt', 'Shift', 'Dead'].includes(key)) return null;
                if (!parts.length) return isBindableSingleKey(key) ? key : null;
                parts.push(key);
                return parts.join('+');
            }
            function captureShortcutFromPayload(payload) {
                if (!payload || typeof payload !== 'object') return null;
                if (payload.accelerator && isCompleteShortcut(payload.accelerator)) return payload.accelerator;
                const isMac = navigator.platform.toUpperCase().includes('MAC');
                const parts = [];
                if (isMac && payload.meta) parts.push('Cmd');
                else if (payload.control) parts.push('Ctrl');
                if (payload.alt) parts.push('Alt');
                if (payload.shift) parts.push('Shift');
                let key = payload.key || '';
                if (key === ' ') key = 'Space';
                else if (key === 'ArrowLeft') key = 'Left';
                else if (key === 'ArrowRight') key = 'Right';
                else if (key === 'ArrowUp') key = 'Up';
                else if (key === 'ArrowDown') key = 'Down';
                else if (key.length === 1) key = key.toUpperCase();
                if (['Control', 'Meta', 'Alt', 'Shift', 'Escape', 'Dead'].includes(key)) return null;
                if (!parts.length) return isBindableSingleKey(key) ? key : null;
                parts.push(key);
                return parts.join('+');
            }
            let activeShortcutCaptureBtn = null;
            function bindShortcutCapture(input, onCapture) {
                if (!input || input.disabled) return;
                let unsub = null;
                let busy = false;
                let epoch = null;
                let active = false;
                let outsideListen = null;
                let keyListen = null;
                const stopListen = () => {
                    if (outsideListen) {
                        document.removeEventListener('pointerdown', outsideListen, true);
                        outsideListen = null;
                    }
                    if (keyListen) {
                        window.removeEventListener('keydown', keyListen, true);
                        keyListen = null;
                    }
                    if (typeof unsub === 'function') {
                        try { unsub(); } catch (_) {}
                    }
                    unsub = null;
                };
                const setRecordingLabel = () => {
                    const label = t('settings.shortcut.pressKeys');
                    if (input.tagName === 'BUTTON') input.textContent = label;
                    else input.value = label;
                };
                const restoreDisplay = () => {
                    if (typeof input._axisRestoreValue === 'function') input._axisRestoreValue();
                };
                const endCapture = async (shortcut) => {
                    if (!active || busy) return;
                    busy = true;
                    active = false;
                    if (activeShortcutCaptureBtn === input) activeShortcutCaptureBtn = null;
                    input.classList.remove('is-recording');
                    input.removeAttribute('data-recording');
                    const mine = epoch;
                    epoch = null;
                    stopListen();
                    try { await window.electronAPI?.endShortcutCapture?.(mine); } catch (_) {}
                    try {
                        if (shortcut) {
                            await onCapture(shortcut, input);
                        } else {
                            restoreDisplay();
                        }
                    } finally {
                        busy = false;
                    }
                };
                const startCapture = async (e) => {
                    if (input.disabled || active) return;
                    if (activeShortcutCaptureBtn && activeShortcutCaptureBtn !== input) {
                        activeShortcutCaptureBtn.blur?.();
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    active = true;
                    activeShortcutCaptureBtn = input;
                    input.classList.add('is-recording');
                    input.dataset.recording = '1';
                    setRecordingLabel();
                    try {
                        epoch = await window.electronAPI?.beginShortcutCapture?.();
                    } catch (_) {}
                    unsub = window.electronAPI?.onShortcutCaptureKey?.((payload) => {
                        if (!active || busy) return;
                        if (!payload || payload.cancel || payload.key === 'Escape') {
                            void endCapture(null);
                            return;
                        }
                        const shortcut = captureShortcutFromPayload(payload);
                        if (shortcut && isCompleteShortcut(shortcut)) void endCapture(shortcut);
                    });
                    outsideListen = (ev) => {
                        if (!active || busy) return;
                        if (input.contains(ev.target)) return;
                        void endCapture(null);
                    };
                    setTimeout(() => {
                        if (active) document.addEventListener('pointerdown', outsideListen, true);
                    }, 0);
                    keyListen = (ev) => {
                        if (!active || busy) return;
                        ev.preventDefault();
                        ev.stopPropagation();
                        if (ev.key === 'Escape') {
                            void endCapture(null);
                            return;
                        }
                        const shortcut = captureShortcutFromEvent(ev);
                        if (shortcut && isCompleteShortcut(shortcut)) void endCapture(shortcut);
                    };
                    window.addEventListener('keydown', keyListen, true);
                    try { input.focus({ preventScroll: true }); } catch (_) {}
                };
                input.addEventListener('pointerdown', (e) => {
                    void startCapture(e);
                });
                input.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        void startCapture(e);
                    }
                });
            }
            function applyShortcutKeyLabel(btn, shortcut) {
                if (!btn) return;
                btn.textContent = shortcut ? formatShortcut(shortcut) : t('settings.shortcut.pressKeys');
            }
            function ensureShortcutResetButton(row, action) {
                if (!row || row.querySelector('[data-reset-action]')) return;
                const actions = row.querySelector('.shortcut-row-actions');
                if (!actions) return;
                const disableBtn = actions.querySelector('[data-disable-action]');
                const resetBtn = document.createElement('button');
                resetBtn.type = 'button';
                resetBtn.className = 'shortcut-action-btn';
                resetBtn.dataset.resetAction = action;
                resetBtn.textContent = t('settings.shortcut.reset') || 'Reset';
                if (disableBtn) actions.insertBefore(resetBtn, disableBtn);
                else actions.appendChild(resetBtn);
            }
            function tOr(key, fallback) {
                const v = t(key);
                return v && v !== key ? v : fallback;
            }
            function builder() {
                return window.AXIS_SHORTCUT_BUILDER || null;
            }
            function defaultBuilderStep() {
                return { verb: '', target: '' };
            }
            function normalizeBuilderSteps(raw) {
                const b = builder();
                if (!b) return [defaultBuilderStep()];
                if (Array.isArray(raw) && raw.length) {
                    return raw.map((step) => {
                        if (step && typeof step === 'object') {
                            return { verb: step.verb || '', target: step.target || '' };
                        }
                        if (typeof step === 'string') {
                            const pair = b.actionToBuilderStep(step);
                            return { verb: pair.verb, target: pair.target };
                        }
                        return defaultBuilderStep();
                    });
                }
                return [defaultBuilderStep()];
            }
            function builderStepLabel(step) {
                const b = builder();
                if (!b || !step) return '';
                return b.stepLabel(step.verb, step.target);
            }
            function builderStepsSummary(steps) {
                const list = normalizeBuilderSteps(steps);
                return list.map((s) => builderStepLabel(s)).join(' → ');
            }
            function renderBuilderStepRow(step, idx) {
                const b = builder();
                const verb = step?.verb || '';
                const target = verb ? step?.target || '' : '';
                const verbPh = '—';
                const targetPh = '—';
                const verbOpts = b ? b.verbOptions(verb, verbPh) : '';
                const targetOpts = b ? b.targetOptions(verb, target, targetPh) : '';
                return `
                    <div class="shortcut-custom-step" data-step-index="${idx}">
                        <select class="shortcut-step-verb" data-step-verb="${idx}" aria-label="${escapeHtml(tOr('settings.shortcuts.customVerb', 'Do'))}">${verbOpts}</select>
                        <select class="shortcut-step-target" data-step-target="${idx}" aria-label="${escapeHtml(tOr('settings.shortcuts.customTarget', 'What'))}"${verb ? '' : ' disabled'}>${targetOpts}</select>
                        <button type="button" class="shortcut-action-btn" data-duplicate-custom-step="${idx}" title="${escapeHtml(tOr('settings.shortcuts.duplicateStep', 'Duplicate step'))}">⧉</button>
                        <button type="button" class="shortcut-action-btn" data-remove-custom-step="${idx}" title="Remove">−</button>
                    </div>`;
            }
            async function persistCustomGestures() {
                customGestures = await window.electronAPI.setCustomGestures(customGestures);
            }
            async function reloadGestureState() {
                customGestures = (await window.electronAPI.getCustomGestures?.()) || [];
                customGestures = customGestures.filter(
                    (g) =>
                        g &&
                        g.gesture &&
                        ((Array.isArray(g.steps) && g.steps.length) || g.command)
                );
            }
            function renderCustomGestureStepsEditor(steps) {
                const rows = normalizeBuilderSteps(steps)
                    .map((step, idx) => renderBuilderStepRow(step, idx))
                    .join('');
                return `
                    <div class="shortcut-custom-steps gesture-custom-steps">
                        ${rows}
                        <button type="button" class="shortcut-action-btn" data-add-gesture-step>+ ${escapeHtml(tOr('settings.shortcuts.addStep', 'Add step'))}</button>
                    </div>`;
            }
            function readCustomGestureDraftFromDom() {
                const card = document.querySelector('[data-gesture-draft="1"]');
                if (!customGestureDraft || !card) return;
                const nameEl = card.querySelector('.gesture-custom-name');
                if (nameEl) {
                    customGestureDraft.name =
                        nameEl.value.trim() || customGestureDraft.name || 'New gesture';
                }
                const steps = [];
                card.querySelectorAll('.shortcut-custom-step').forEach((row) => {
                    const verb = row.querySelector('.shortcut-step-verb')?.value || '';
                    const target = (verb && row.querySelector('.shortcut-step-target')?.value) || '';
                    steps.push({ verb, target });
                });
                customGestureDraft.builderSteps = steps.length ? steps : [defaultBuilderStep()];
            }
            function bindGestureRecordPad(pad) {
                if (!pad) return;
                let accX = 0;
                let accY = 0;
                let pinchAcc = 0;
                let lastMs = 0;
                let wheelBound = false;
                const THRESH = 48;
                const finish = (gesture) => {
                    if (!customGestureDraft) return;
                    customGestureDraft.gesture = gesture;
                    const label = pad.parentElement?.querySelector('[data-gesture-label]');
                    if (label) label.textContent = formatGestureLabel(gesture);
                    pad.classList.remove('gesture-record-pad--recording');
                    pad.classList.add('gesture-record-pad--captured');
                    pad.textContent = formatGestureLabel(gesture);
                    if (wheelBound) {
                        pad.removeEventListener('wheel', onWheel);
                        wheelBound = false;
                    }
                };
                const onWheel = (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    let dx = Number(e.deltaX) || 0;
                    let dy = Number(e.deltaY) || 0;
                    if (e.deltaMode === 1) {
                        dx *= 16;
                        dy *= 16;
                    } else if (e.deltaMode === 2) {
                        dx *= 96;
                        dy *= 96;
                    }
                    const now = Date.now();
                    if (now - lastMs > 220) {
                        accX = 0;
                        accY = 0;
                        pinchAcc = 0;
                    }
                    lastMs = now;
                    if (e.ctrlKey || e.metaKey) {
                        pinchAcc += dy;
                        if (Math.abs(pinchAcc) >= 8) {
                            finish(pinchAcc > 0 ? 'pinch-out' : 'pinch-in');
                        }
                        return;
                    }
                    accX += dx;
                    accY += dy;
                    if (Math.abs(accX) >= THRESH && Math.abs(accX) > Math.abs(accY)) {
                        finish(accX < 0 ? 'swipe-left' : 'swipe-right');
                        return;
                    }
                    if (Math.abs(accY) >= THRESH && Math.abs(accY) > Math.abs(accX)) {
                        finish(accY < 0 ? 'swipe-up' : 'swipe-down');
                    }
                };
                const start = () => {
                    accX = 0;
                    accY = 0;
                    pinchAcc = 0;
                    pad.classList.add('gesture-record-pad--recording');
                    if (!wheelBound) {
                        pad.addEventListener('wheel', onWheel, { passive: false });
                        wheelBound = true;
                    }
                };
                pad.addEventListener('pointerdown', start);
                pad.addEventListener('focus', start);
            }
            async function saveCustomGestureDraft() {
                readCustomGestureDraftFromDom();
                if (!customGestureDraft) return;
                if (!customGestureDraft.gesture) {
                    alert('Swipe or pinch on the record area first.');
                    return;
                }
                const builderSteps = (customGestureDraft.builderSteps || []).filter(
                    (s) => s && (s.verb || s.target)
                );
                if (builderSteps.some((s) => !s.verb || !s.target)) {
                    alert(tOr('settings.shortcuts.finishSteps', 'Pick both an action and a target for every step.'));
                    return;
                }
                if (!builderSteps.length) {
                    alert(tOr('settings.shortcuts.needStep', 'Add at least one action.'));
                    return;
                }
                const b = builder();
                const steps = b ? b.builderStepsToActions(builderSteps) : [];
                if (!steps.length) {
                    alert(tOr('settings.shortcuts.addStep', 'Add at least one valid step'));
                    return;
                }
                const saved = {
                    id: customGestureDraft.id,
                    name: customGestureDraft.name || 'New gesture',
                    kind: 'macro',
                    gesture: customGestureDraft.gesture,
                    builderSteps,
                    steps,
                    command: steps[0]
                };
                customGestures = customGestures.filter(
                    (g) => g.id === saved.id || g.gesture !== saved.gesture
                );
                if (customGestureDraft.editingId) {
                    const idx = customGestures.findIndex((x) => x.id === customGestureDraft.editingId);
                    if (idx >= 0) customGestures[idx] = saved;
                    else customGestures.push(saved);
                } else {
                    customGestures.push(saved);
                }
                customGestureDraft = null;
                await persistCustomGestures();
                renderCustomGesturesSection();
            }
            function renderCustomGesturesSection() {
                const mount = document.getElementById('custom-gestures-mount');
                if (!mount) return;
                const savedRows = customGestures
                    .map((cg) => {
                        const id = escapeHtml(cg.id || '');
                        const name = escapeHtml(cg.name || 'Gesture');
                        const gesture = escapeHtml(formatGestureLabel(cg.gesture));
                        const summary = escapeHtml(builderStepsSummary(cg.builderSteps || cg.steps));
                        return `
                            <div class="row gesture-saved-row" data-gesture-id="${id}">
                                <div class="row-label">
                                    <div class="row-title">${name}</div>
                                    <div class="row-desc">${gesture}${summary ? ` · ${summary}` : ''}</div>
                                </div>
                                <div class="gesture-saved-actions">
                                    <button type="button" class="shortcut-action-btn" data-edit-gesture="${id}">${escapeHtml(t('common.edit') || 'Edit')}</button>
                                    <button type="button" class="shortcut-action-btn" data-delete-gesture="${id}">${escapeHtml(t('common.delete'))}</button>
                                </div>
                            </div>`;
                    })
                    .join('');
                const draft = customGestureDraft
                    ? `
                    <div class="gesture-draft-panel" data-gesture-draft="1">
                        <label class="gesture-draft-field">
                            <span class="gesture-draft-label">Name</span>
                            <input type="text" class="gesture-custom-name settings-inline-input" value="${escapeHtml(customGestureDraft.name || '')}" placeholder="Gesture name">
                        </label>
                        <label class="gesture-draft-field">
                            <span class="gesture-draft-label">Gesture</span>
                            <div class="gesture-record-pad${customGestureDraft.gesture ? ' gesture-record-pad--captured' : ''}" data-gesture-record-pad tabindex="0">${escapeHtml(customGestureDraft.gesture ? formatGestureLabel(customGestureDraft.gesture) : 'Swipe or pinch here')}</div>
                        </label>
                        ${renderCustomGestureStepsEditor(customGestureDraft.builderSteps || [defaultBuilderStep()])}
                        <div class="gesture-draft-actions">
                            <button type="button" class="shortcut-action-btn shortcut-action-btn--primary" data-save-gesture-draft>${escapeHtml(t('common.save') || 'Save')}</button>
                            <button type="button" class="shortcut-action-btn" data-cancel-gesture-draft>${escapeHtml(t('common.cancel') || 'Cancel')}</button>
                        </div>
                    </div>`
                    : '';
                mount.innerHTML = `
                    <div class="gesture-custom-block">
                        <div class="row gesture-custom-header">
                            <div class="row-label">
                                <div class="row-title">Custom gestures</div>
                                <div class="row-desc">Assign browser actions to swipes or pinches.</div>
                            </div>
                            ${!customGestureDraft ? `<button type="button" class="shortcut-action-btn" data-add-custom-gesture">Add</button>` : ''}
                        </div>
                        ${savedRows}
                        ${draft}
                        ${!savedRows && !customGestureDraft ? '<div class="gesture-empty-hint">No custom gestures yet.</div>' : ''}
                    </div>`;
                const pad = mount.querySelector('[data-gesture-record-pad]');
                if (pad) bindGestureRecordPad(pad);
                mount.querySelector('[data-add-custom-gesture]')?.addEventListener('click', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    beginCustomGestureDraft();
                });
            }
            function beginCustomGestureDraft() {
                customGestureDraft = {
                    id: `g${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36)}`,
                    name: 'New gesture',
                    kind: 'macro',
                    gesture: '',
                    builderSteps: [defaultBuilderStep()]
                };
                renderCustomGesturesSection();
            }
            window.__axisBeginCustomGestureDraft = beginCustomGestureDraft;
            window.__axisFlushPendingGestureAdd?.();

            function setupCustomGesturesDelegation() {
                const root = document.getElementById('settings-main');
                if (!root || root._axisCustomGesturesDelegated) return;
                root._axisCustomGesturesDelegated = true;
                root.addEventListener('click', async (e) => {
                    const addBtn = e.target.closest('[data-add-custom-gesture]');
                    if (addBtn) {
                        e.preventDefault();
                        e.stopPropagation();
                        beginCustomGestureDraft();
                        return;
                    }
                    if (!e.target.closest('#gestures-pane')) return;
                    const addStepBtn = e.target.closest('[data-add-gesture-step]');
                    if (addStepBtn) {
                        e.preventDefault();
                        if (!customGestureDraft) return;
                        readCustomGestureDraftFromDom();
                        customGestureDraft.builderSteps = customGestureDraft.builderSteps || [defaultBuilderStep()];
                        customGestureDraft.builderSteps.push(defaultBuilderStep());
                        renderCustomGesturesSection();
                        return;
                    }
                    const editBtn = e.target.closest('[data-edit-gesture]');
                    if (editBtn) {
                        e.preventDefault();
                        const id = editBtn.getAttribute('data-edit-gesture');
                        const item = customGestures.find((x) => x.id === id);
                        if (!item) return;
                        customGestureDraft = {
                            id: item.id,
                            editingId: item.id,
                            name: item.name,
                            gesture: item.gesture,
                            builderSteps: normalizeBuilderSteps(item.builderSteps || item.steps)
                        };
                        renderCustomGesturesSection();
                        return;
                    }
                    const removeStepBtn = e.target.closest('[data-remove-custom-step]');
                    if (removeStepBtn && removeStepBtn.closest('[data-gesture-draft="1"]')) {
                        e.preventDefault();
                        if (!customGestureDraft) return;
                        readCustomGestureDraftFromDom();
                        const idx = Number(removeStepBtn.getAttribute('data-remove-custom-step'));
                        if ((customGestureDraft.builderSteps || []).length <= 1) return;
                        customGestureDraft.builderSteps.splice(idx, 1);
                        renderCustomGesturesSection();
                        return;
                    }
                    const dupStepBtn = e.target.closest('[data-duplicate-custom-step]');
                    if (dupStepBtn && dupStepBtn.closest('[data-gesture-draft="1"]')) {
                        e.preventDefault();
                        if (!customGestureDraft) return;
                        readCustomGestureDraftFromDom();
                        const idx = Number(dupStepBtn.getAttribute('data-duplicate-custom-step'));
                        const steps = customGestureDraft.builderSteps || [defaultBuilderStep()];
                        const src = steps[idx] || defaultBuilderStep();
                        steps.splice(idx + 1, 0, { verb: src.verb, target: src.target });
                        customGestureDraft.builderSteps = steps;
                        renderCustomGesturesSection();
                        return;
                    }
                    const saveBtn = e.target.closest('[data-save-gesture-draft]');
                    if (saveBtn) {
                        e.preventDefault();
                        try {
                            await saveCustomGestureDraft();
                        } catch (err) {
                            console.error('Failed to save custom gesture', err);
                        }
                        return;
                    }
                    const cancelBtn = e.target.closest('[data-cancel-gesture-draft]');
                    if (cancelBtn) {
                        e.preventDefault();
                        customGestureDraft = null;
                        renderCustomGesturesSection();
                        return;
                    }
                    const delBtn = e.target.closest('[data-delete-gesture]');
                    if (delBtn) {
                        e.preventDefault();
                        const id = delBtn.getAttribute('data-delete-gesture');
                        customGestures = customGestures.filter((x) => x.id !== id);
                        renderCustomGesturesSection();
                        try {
                            await persistCustomGestures();
                        } catch (err) {
                            console.error('Failed to delete custom gesture', err);
                        }
                    }
                });
                root.addEventListener('change', (e) => {
                    if (!e.target.closest('#gestures-pane')) return;
                    if (!customGestureDraft) return;
                    const card = e.target.closest('[data-gesture-draft="1"]');
                    if (!card) return;
                    if (e.target.classList.contains('gesture-custom-name')) {
                        readCustomGestureDraftFromDom();
                        return;
                    }
                    if (e.target.classList.contains('shortcut-step-verb')) {
                        readCustomGestureDraftFromDom();
                        const idx = Number(e.target.getAttribute('data-step-verb'));
                        const b = builder();
                        const step = customGestureDraft.builderSteps?.[idx];
                        if (step && b) {
                            const options = b.targetsForVerb(step.verb);
                            step.target = options.length === 1 ? options[0].target : '';
                            customGestureDraft.builderSteps[idx] = step;
                        }
                        renderCustomGesturesSection();
                        return;
                    }
                    if (e.target.classList.contains('shortcut-step-target')) {
                        readCustomGestureDraftFromDom();
                    }
                });
            }
            setupCustomGesturesDelegation();
            function renderCustomShortcutStepsEditor(steps) {
                const rows = normalizeBuilderSteps(steps)
                    .map((step, idx) => renderBuilderStepRow(step, idx))
                    .join('');
                return `
                    <div class="shortcut-custom-steps">
                        <div class="shortcut-custom-steps-label">${escapeHtml(tOr('settings.shortcuts.customSteps', 'What should happen (in order)'))}</div>
                        ${rows}
                        <button type="button" class="shortcut-action-btn" data-add-custom-step>+ ${escapeHtml(tOr('settings.shortcuts.addStep', 'Add step'))}</button>
                    </div>`;
            }
            function renderCustomShortcutDraftCard() {
                if (!customShortcutDraft) return '';
                const name = escapeHtml(customShortcutDraft.name || '');
                const keys = customShortcutDraft.keys
                    ? formatShortcut(customShortcutDraft.keys)
                    : t('settings.shortcut.pressKeys');
                const steps = customShortcutDraft.builderSteps || customShortcutDraft.steps || [defaultBuilderStep()];
                const editing = customShortcutDraft.editingId ? ' shortcut-custom-card--editing' : '';
                return `
                    <div class="shortcut-custom-card shortcut-custom-card--draft${editing}" data-custom-draft="1">
                        <div class="shortcut-custom-top">
                            <input type="text" class="shortcut-custom-name" value="${name}" placeholder="${escapeHtml(t('common.name'))}" aria-label="${escapeHtml(t('common.name'))}">
                            <button type="button" class="shortcut-key-btn" data-draft-keys="1">${escapeHtml(keys)}</button>
                        </div>
                        ${renderCustomShortcutStepsEditor(steps)}
                        <div class="shortcut-custom-actions">
                            <button type="button" class="shortcut-action-btn shortcut-action-btn--primary" data-save-custom-draft>${escapeHtml(t('common.save') || 'Save')}</button>
                            <button type="button" class="shortcut-action-btn" data-cancel-custom-draft>${escapeHtml(t('common.cancel') || 'Cancel')}</button>
                        </div>
                    </div>`;
            }
            function renderSavedCustomShortcutRow(cs) {
                const id = escapeHtml(cs.id || '');
                const name = escapeHtml(cs.name || t('settings.shortcuts.newCustom') || 'Shortcut');
                const keys = cs.keys ? formatShortcut(cs.keys) : t('settings.shortcut.pressKeys');
                return `
                    <div class="shortcut-row shortcut-row--custom" data-custom-id="${id}">
                        <div class="shortcut-row-main">
                            <span class="shortcut-row-name">${name}</span>
                        </div>
                        <div class="shortcut-row-actions">
                            <button type="button" class="shortcut-key-btn" data-custom-keys="${id}" aria-label="${name}">${escapeHtml(keys)}</button>
                            <button type="button" class="shortcut-action-btn" data-edit-custom="${id}">${escapeHtml(t('common.edit') || 'Edit')}</button>
                            <button type="button" class="shortcut-action-btn" data-delete-custom="${id}">${escapeHtml(t('common.delete'))}</button>
                        </div>
                    </div>`;
            }
            function renderCustomShortcutsSection() {
                const cards = customShortcuts.map((cs) => renderSavedCustomShortcutRow(cs)).join('');
                const draft = renderCustomShortcutDraftCard();
                const showAdd = !customShortcutDraft;
                let body = draft;
                if (cards) {
                    body += cards;
                } else if (!customShortcutDraft) {
                    body += `<div class="shortcut-row-empty">${escapeHtml(t('settings.shortcuts.customEmpty'))}</div>`;
                }
                return `
                    <div class="shortcuts-section shortcuts-section--custom">
                        <div class="shortcuts-subheading-row">
                            <div class="shortcuts-subheading">${escapeHtml(t('settings.shortcuts.custom'))}</div>
                            ${showAdd ? `<button type="button" class="shortcut-action-btn" data-add-custom-shortcut>${escapeHtml(t('settings.shortcuts.addCustom'))}</button>` : ''}
                        </div>
                        <div class="group-content">${body}</div>
                    </div>`;
            }
            function bindCustomShortcutKeyButtons() {
                const list = document.getElementById('shortcuts-list');
                if (!list) return;
                list.querySelectorAll('[data-custom-keys]').forEach((btn) => {
                    const id = btn.getAttribute('data-custom-keys');
                    const item = customShortcuts.find((x) => x.id === id);
                    if (!item) return;
                    btn._axisRestoreValue = () => {
                        btn.textContent = item.keys ? formatShortcut(item.keys) : t('settings.shortcut.pressKeys');
                    };
                    bindShortcutCapture(btn, async (shortcut) => {
                        const merged = mergedActiveShortcuts();
                        for (const [other, sc] of Object.entries(merged)) {
                            if (sc === shortcut) {
                                if (!confirm(t('settings.shortcut.conflict', { name: other }))) return;
                            }
                        }
                        for (const other of customShortcuts) {
                            if (other.id !== item.id && other.keys === shortcut) {
                                if (!confirm(t('settings.shortcut.conflict', { name: other.name || 'Shortcut' }))) return;
                                other.keys = '';
                            }
                        }
                        item.keys = shortcut;
                        await persistCustomShortcuts();
                        applyShortcutKeyLabel(btn, shortcut);
                    });
                });
                const draftBtn = list.querySelector('[data-draft-keys]');
                if (draftBtn && customShortcutDraft) {
                    draftBtn._axisRestoreValue = () => {
                        draftBtn.textContent = customShortcutDraft.keys
                            ? formatShortcut(customShortcutDraft.keys)
                            : t('settings.shortcut.pressKeys');
                    };
                    bindShortcutCapture(draftBtn, async (shortcut) => {
                        if (!customShortcutDraft) return;
                        customShortcutDraft.keys = shortcut;
                        applyShortcutKeyLabel(draftBtn, shortcut);
                    });
                }
            }
            function readCustomShortcutDraftFromDom() {
                const card = document.querySelector('[data-custom-draft="1"]');
                if (!customShortcutDraft || !card) return;
                const nameEl = card.querySelector('.shortcut-custom-name');
                if (nameEl) {
                    customShortcutDraft.name =
                        nameEl.value.trim() || customShortcutDraft.name || t('settings.shortcuts.newCustom');
                }
                const steps = [];
                card.querySelectorAll('.shortcut-custom-step').forEach((row) => {
                    const verb = row.querySelector('.shortcut-step-verb')?.value || '';
                    const target = (verb && row.querySelector('.shortcut-step-target')?.value) || '';
                    steps.push({ verb, target });
                });
                customShortcutDraft.builderSteps = steps.length ? steps : [defaultBuilderStep()];
            }
            async function saveCustomShortcutDraft() {
                readCustomShortcutDraftFromDom();
                if (!customShortcutDraft) return;
                if (!customShortcutDraft.keys || !isCompleteShortcut(customShortcutDraft.keys)) {
                    alert(t('settings.shortcut.pressKeys') || 'Press keys to set a shortcut');
                    return;
                }
                const builderSteps = (customShortcutDraft.builderSteps || []).filter(
                    (s) => s && (s.verb || s.target)
                );
                if (builderSteps.some((s) => !s.verb || !s.target)) {
                    alert(tOr('settings.shortcuts.finishSteps', 'Pick both an action and a target for every step.'));
                    return;
                }
                if (!builderSteps.length) {
                    alert(tOr('settings.shortcuts.needStep', 'Add at least one action.'));
                    return;
                }
                const b = builder();
                const steps = b ? b.builderStepsToActions(builderSteps) : [];
                if (!steps.length) {
                    alert(tOr('settings.shortcuts.addStep', 'Add at least one valid step'));
                    return;
                }
                const saved = {
                    id: customShortcutDraft.id,
                    name: customShortcutDraft.name || t('settings.shortcuts.newCustom') || 'Shortcut',
                    kind: 'macro',
                    builderSteps,
                    steps,
                    command: steps[0],
                    keys: customShortcutDraft.keys
                };
                if (customShortcutDraft.editingId) {
                    const idx = customShortcuts.findIndex((x) => x.id === customShortcutDraft.editingId);
                    if (idx >= 0) customShortcuts[idx] = saved;
                    else customShortcuts.push(saved);
                } else {
                    customShortcuts.push(saved);
                }
                customShortcutDraft = null;
                await persistCustomShortcuts();
                renderShortcuts();
            }
            function setupCustomShortcutsDelegation() {
                const list = document.getElementById('shortcuts-list');
                if (!list || list._axisCustomShortcutsDelegated) return;
                list._axisCustomShortcutsDelegated = true;

                list.addEventListener('click', async (e) => {
                    const addBtn = e.target.closest('[data-add-custom-shortcut]');
                    if (addBtn) {
                        e.preventDefault();
                        customShortcutDraft = {
                            id: `c${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36)}`,
                            name: t('settings.shortcuts.newCustom') || 'New shortcut',
                            kind: 'macro',
                            builderSteps: [defaultBuilderStep()],
                            keys: ''
                        };
                        renderShortcuts();
                        return;
                    }
                    const addStepBtn = e.target.closest('[data-add-custom-step]');
                    if (addStepBtn) {
                        e.preventDefault();
                        if (!customShortcutDraft) return;
                        readCustomShortcutDraftFromDom();
                        customShortcutDraft.builderSteps = customShortcutDraft.builderSteps || [defaultBuilderStep()];
                        customShortcutDraft.builderSteps.push(defaultBuilderStep());
                        renderShortcuts();
                        return;
                    }
                    const editBtn = e.target.closest('[data-edit-custom]');
                    if (editBtn) {
                        e.preventDefault();
                        const id = editBtn.getAttribute('data-edit-custom');
                        const item = customShortcuts.find((x) => x.id === id);
                        if (!item) return;
                        customShortcutDraft = {
                            id: item.id,
                            editingId: item.id,
                            name: item.name,
                            keys: item.keys,
                            builderSteps: normalizeBuilderSteps(item.builderSteps || item.steps)
                        };
                        renderShortcuts();
                        return;
                    }
                    const removeStepBtn = e.target.closest('[data-remove-custom-step]');
                    if (removeStepBtn) {
                        e.preventDefault();
                        if (!customShortcutDraft) return;
                        readCustomShortcutDraftFromDom();
                        const idx = Number(removeStepBtn.getAttribute('data-remove-custom-step'));
                        if ((customShortcutDraft.builderSteps || []).length <= 1) return;
                        customShortcutDraft.builderSteps.splice(idx, 1);
                        renderShortcuts();
                        return;
                    }
                    const dupStepBtn = e.target.closest('[data-duplicate-custom-step]');
                    if (dupStepBtn) {
                        e.preventDefault();
                        if (!customShortcutDraft) return;
                        readCustomShortcutDraftFromDom();
                        const idx = Number(dupStepBtn.getAttribute('data-duplicate-custom-step'));
                        const steps = customShortcutDraft.builderSteps || [defaultBuilderStep()];
                        const src = steps[idx] || defaultBuilderStep();
                        steps.splice(idx + 1, 0, { verb: src.verb, target: src.target });
                        customShortcutDraft.builderSteps = steps;
                        renderShortcuts();
                        return;
                    }
                    const saveBtn = e.target.closest('[data-save-custom-draft]');
                    if (saveBtn) {
                        e.preventDefault();
                        try {
                            await saveCustomShortcutDraft();
                        } catch (err) {
                            console.error('Failed to save custom shortcut', err);
                        }
                        return;
                    }
                    const cancelBtn = e.target.closest('[data-cancel-custom-draft]');
                    if (cancelBtn) {
                        e.preventDefault();
                        customShortcutDraft = null;
                        renderShortcuts();
                        return;
                    }
                    const delBtn = e.target.closest('[data-delete-custom]');
                    if (delBtn) {
                        e.preventDefault();
                        const id = delBtn.getAttribute('data-delete-custom');
                        customShortcuts = customShortcuts.filter((x) => x.id !== id);
                        renderShortcuts();
                        try {
                            await persistCustomShortcuts();
                        } catch (err) {
                            console.error('Failed to delete custom shortcut', err);
                        }
                    }
                });

                list.addEventListener('change', (e) => {
                    if (!customShortcutDraft) return;
                    const card = e.target.closest('[data-custom-draft="1"]');
                    if (!card) return;
                    if (e.target.classList.contains('shortcut-custom-name')) {
                        readCustomShortcutDraftFromDom();
                        return;
                    }
                    if (e.target.classList.contains('shortcut-step-verb')) {
                        readCustomShortcutDraftFromDom();
                        const idx = Number(e.target.getAttribute('data-step-verb'));
                        const b = builder();
                        const step = customShortcutDraft.builderSteps?.[idx];
                        if (step && b) {
                            const options = b.targetsForVerb(step.verb);
                            step.target = options.length === 1 ? options[0].target : '';
                            customShortcutDraft.builderSteps[idx] = step;
                        }
                        renderShortcuts();
                        return;
                    }
                    if (e.target.classList.contains('shortcut-step-target')) {
                        readCustomShortcutDraftFromDom();
                    }
                });
            }
            function renderShortcuts() {
                const list = document.getElementById('shortcuts-list');
                if (!list) return;
                const merged = mergedActiveShortcuts();
                const actions =
                    settingsEditingProfileId === 'incognito'
                        ? SHORTCUT_ACTIONS.filter(
                              ({ action }) =>
                                  action !== 'next-profile' &&
                                  action !== 'previous-profile' &&
                                  action !== 'pin-tab' &&
                                  action !== 'add-to-favorites' &&
                                  action !== 'history' &&
                                  action !== 'clear-history'
                          )
                        : SHORTCUT_ACTIONS;
                const enabled = actions.filter(({ action }) => merged[action]);
                const disabled = actions.filter(({ action }) => !merged[action] && shortcutDefaults[action]);
                const rowHtml = (item, isDisabled) => {
                    const action = item.action;
                    const label = shortcutLabel(item);
                    const val = merged[action];
                    const showVal = isDisabled ? t('settings.shortcut.disabled') : formatShortcut(val);
                    const isRemapped =
                        !isDisabled &&
                        Object.prototype.hasOwnProperty.call(shortcutOverrides, action) &&
                        shortcutOverrides[action] !== null;
                    const disableBtn = !isDisabled
                        ? `<button type="button" class="shortcut-action-btn" data-disable-action="${escapeHtml(action)}">${escapeHtml(t('settings.shortcut.disable'))}</button>`
                        : `<button type="button" class="shortcut-action-btn" data-enable-action="${escapeHtml(action)}">${escapeHtml(t('settings.shortcut.enable'))}</button>`;
                    const resetBtn = isRemapped
                        ? `<button type="button" class="shortcut-action-btn" data-reset-action="${escapeHtml(action)}">${escapeHtml(t('settings.shortcut.reset') || 'Reset')}</button>`
                        : '';
                    return `
                    <div class="shortcut-row ${isDisabled ? 'shortcut-row-disabled' : ''}" data-shortcut-action="${escapeHtml(action)}">
                        <div class="shortcut-row-main">
                            <span>${escapeHtml(label)}</span>
                        </div>
                        <div class="shortcut-row-actions">
                            <button type="button" class="shortcut-key-btn" data-action="${escapeHtml(action)}" aria-label="${escapeHtml(label)}" ${isDisabled ? 'disabled' : ''}>${escapeHtml(showVal)}</button>
                            ${resetBtn}
                            ${disableBtn}
                        </div>
                    </div>`;
                };
                const enabledRows = enabled.map((item) => rowHtml(item, false)).join('');
                const disabledRows = disabled.length
                    ? disabled.map((item) => rowHtml(item, true)).join('')
                    : `<div class="shortcut-row-empty">${escapeHtml(t('settings.shortcuts.noneDisabled'))}</div>`;
                if (!list._axisShortcutActionsDelegated) {
                    list._axisShortcutActionsDelegated = true;
                    list.addEventListener('click', async (e) => {
                        const resetBtn = e.target.closest('[data-reset-action]');
                        if (resetBtn) {
                            delete shortcutOverrides[resetBtn.getAttribute('data-reset-action')];
                            await persistShortcutOverrides();
                            await reloadShortcutState();
                            renderShortcuts();
                            return;
                        }
                        const disableBtn = e.target.closest('[data-disable-action]');
                        if (disableBtn) {
                            shortcutOverrides[disableBtn.getAttribute('data-disable-action')] = null;
                            await persistShortcutOverrides();
                            await reloadShortcutState();
                            renderShortcuts();
                            return;
                        }
                        const enableBtn = e.target.closest('[data-enable-action]');
                        if (enableBtn) {
                            delete shortcutOverrides[enableBtn.getAttribute('data-enable-action')];
                            await persistShortcutOverrides();
                            await reloadShortcutState();
                            renderShortcuts();
                        }
                    });
                }

                list.innerHTML = `
                    ${renderCustomShortcutsSection()}
                    <div class="shortcuts-section">
                        <div class="shortcuts-subheading">${escapeHtml(t('settings.shortcuts.active'))}</div>
                        <div class="group-content">${enabledRows}</div>
                    </div>
                    <div class="shortcuts-section">
                        <div class="shortcuts-subheading">${escapeHtml(t('settings.shortcuts.disabledSection'))}</div>
                        <div class="group-content">${disabledRows}</div>
                    </div>`;

                setupCustomShortcutsDelegation();
                bindCustomShortcutKeyButtons();

                list.querySelectorAll('.shortcut-key-btn[data-action]').forEach((btn) => {
                    const action = btn.dataset.action;
                    btn._axisRestoreValue = () => {
                        const m = mergedActiveShortcuts();
                        btn.textContent = m[action] ? formatShortcut(m[action]) : t('settings.shortcut.disabled');
                    };
                    bindShortcutCapture(btn, async (shortcut) => {
                        let conflict = null;
                        const m0 = mergedActiveShortcuts();
                        for (const [other, sc] of Object.entries(m0)) {
                            if (other !== action && sc === shortcut) {
                                conflict = other;
                                break;
                            }
                        }
                        if (conflict) {
                            const conflictItem = SHORTCUT_ACTIONS.find((x) => x.action === conflict);
                            const conflictName = conflictItem ? shortcutLabel(conflictItem) : conflict;
                            if (!confirm(t('settings.shortcut.conflict', { name: conflictName }))) {
                                return;
                            }
                            shortcutOverrides[conflict] = null;
                        }
                        if (shortcut === shortcutDefaults[action]) delete shortcutOverrides[action];
                        else shortcutOverrides[action] = shortcut;
                        await persistShortcutOverrides();
                        await reloadShortcutState();
                        if (conflict) {
                            renderShortcuts();
                            return;
                        }
                        applyShortcutKeyLabel(btn, shortcut);
                        ensureShortcutResetButton(btn.closest('.shortcut-row'), action);
                    });
                });

                applySettingsSearch(settingsSearchInput?.value || '');
            }
            document.getElementById('reset-shortcuts').addEventListener('click', async () => {
                if (confirm(t('settings.shortcuts.resetConfirm'))) {
                    await window.electronAPI.resetShortcuts();
                    await reloadShortcutState();
                    renderShortcuts();
                }
            });

            const baseSwitchSection = switchSection;
            let vaultEditorMode = null;
            let vaultEditorId = null;
            let vaultAuthInProgress = 0;

            function beginVaultAuth() {
                vaultAuthInProgress += 1;
            }

            function endVaultAuth() {
                vaultAuthInProgress = Math.max(0, vaultAuthInProgress - 1);
            }

            function vaultToast(message, isError) {
                const el = document.getElementById('vault-toast');
                if (!el) return;
                el.textContent = message || '';
                el.classList.toggle('error', !!isError);
            }

            async function requireVaultAuth(reason) {
                vaultToast('Waiting for authentication…');
                beginVaultAuth();
                try {
                    const ok = await window.electronAPI.vaultVerifyDevice(reason);
                    if (!ok) {
                        vaultToast('Authentication cancelled', true);
                        return false;
                    }
                    vaultToast('');
                    return true;
                } catch (e) {
                    vaultToast(e?.message || 'Could not verify identity', true);
                    return false;
                } finally {
                    endVaultAuth();
                }
            }

            async function refreshVaultPane() {
                const status = await window.electronAPI.vaultStatus();
                const autofill = document.getElementById('vault-autofill-enabled');
                if (autofill) autofill.checked = status.autofillEnabled !== false;
                const encWarn = document.getElementById('vault-encryption-warning');
                if (encWarn) {
                    if (status.secretsEncryptedAtRest === false) {
                        encWarn.textContent =
                            'Device encryption is unavailable, so Axis will not save new passwords or card numbers. Existing sealed items still work when encryption returns.';
                        encWarn.classList.remove('hidden');
                    } else {
                        encWarn.textContent = '';
                        encWarn.classList.add('hidden');
                    }
                }
                await renderVaultLogins();
                await renderVaultCards();
                await renderVaultAddresses();
            }

            function setVaultRowOpen(row, open) {
                if (!row) return;
                row.classList.toggle('vault-table-row--open', !!open);
            }

            function buildLoginRevealHtml(username, password) {
                return `<div class="vault-reveal-grid">
                    <div class="vault-reveal-row"><span class="vault-reveal-label">${escapeHtml(t('settings.vault.username'))}</span><span class="vault-reveal-val">${escapeHtml(username)}</span></div>
                    <div class="vault-reveal-row"><span class="vault-reveal-label">${escapeHtml(t('settings.vault.password'))}</span><span class="vault-reveal-val">${escapeHtml(password)}</span></div>
                </div>`;
            }

            function buildCardRevealHtml(number, expMonth, expYear, cvv) {
                const digits = String(number || '').replace(/\D/g, '');
                const grouped = digits.replace(/(.{4})/g, '$1 ').trim();
                return `<div class="vault-reveal-grid">
                    <div class="vault-reveal-row"><span class="vault-reveal-label">${escapeHtml(t('settings.vault.cardNumber'))}</span><span class="vault-reveal-val">${escapeHtml(grouped)}</span></div>
                    <div class="vault-reveal-row"><span class="vault-reveal-label">${escapeHtml(t('settings.vault.expires'))}</span><span class="vault-reveal-val">${escapeHtml(expMonth)}/${escapeHtml(expYear)}</span></div>
                    <div class="vault-reveal-row"><span class="vault-reveal-label">${escapeHtml(t('settings.vault.cvv'))}</span><span class="vault-reveal-val">${escapeHtml(cvv || '-')}</span></div>
                </div>`;
            }

            function buildAddressRevealHtml(addr) {
                const rows = [
                    [t('settings.vault.fullName'), addr.fullName],
                    [t('settings.vault.organization'), addr.organization],
                    [t('settings.vault.street'), addr.addressLine1],
                    [t('settings.vault.street2'), addr.addressLine2],
                    [t('settings.vault.city'), addr.city],
                    [t('settings.vault.state'), addr.state],
                    [t('settings.vault.postal'), addr.postalCode],
                    [t('settings.vault.country'), addr.country],
                    [t('settings.vault.phone'), addr.phone],
                    [t('settings.vault.email'), addr.email]
                ].filter(([, v]) => String(v || '').trim());
                return `<div class="vault-reveal-grid">${rows
                    .map(
                        ([label, val]) =>
                            `<div class="vault-reveal-row"><span class="vault-reveal-label">${escapeHtml(label)}</span><span class="vault-reveal-val">${escapeHtml(val)}</span></div>`
                    )
                    .join('')}</div>`;
            }

            async function toggleLoginReveal(id, detailEl, btn) {
                const row = btn.closest('.vault-table-row');
                if (btn.getAttribute('aria-pressed') === 'true') {
                    btn.setAttribute('aria-pressed', 'false');
                    detailEl.classList.add('hidden');
                    detailEl.innerHTML = '';
                    setVaultRowOpen(row, false);
                    vaultToast('');
                    return;
                }
                hideVaultEditor();
                vaultToast('Waiting for authentication…');
                beginVaultAuth();
                try {
                    const revealed = await window.electronAPI.vaultRevealLogin(id);
                    if (!revealed || !revealed.ok) {
                        vaultToast(
                            revealed?.cancelled ? 'Authentication cancelled' : 'Could not verify identity',
                            true
                        );
                        return;
                    }
                    detailEl.innerHTML = buildLoginRevealHtml(revealed.username, revealed.password);
                    detailEl.classList.remove('hidden');
                    btn.setAttribute('aria-pressed', 'true');
                    setVaultRowOpen(row, true);
                    vaultToast('');
                } catch (e) {
                    vaultToast(e?.message || 'Could not verify identity', true);
                } finally {
                    endVaultAuth();
                }
            }

            async function toggleCardReveal(id, detailEl, btn) {
                const row = btn.closest('.vault-table-row');
                if (btn.getAttribute('aria-pressed') === 'true') {
                    btn.setAttribute('aria-pressed', 'false');
                    detailEl.classList.add('hidden');
                    detailEl.innerHTML = '';
                    setVaultRowOpen(row, false);
                    vaultToast('');
                    return;
                }
                hideVaultEditor();
                vaultToast('Waiting for authentication…');
                beginVaultAuth();
                try {
                    const revealed = await window.electronAPI.vaultRevealCard(id);
                    if (!revealed || !revealed.ok) {
                        vaultToast(
                            revealed?.cancelled ? 'Authentication cancelled' : 'Could not verify identity',
                            true
                        );
                        return;
                    }
                    detailEl.innerHTML = buildCardRevealHtml(
                        revealed.number,
                        revealed.expMonth,
                        revealed.expYear,
                        revealed.cvv
                    );
                    detailEl.classList.remove('hidden');
                    btn.setAttribute('aria-pressed', 'true');
                    setVaultRowOpen(row, true);
                    vaultToast('');
                } catch (e) {
                    vaultToast(e?.message || 'Could not verify identity', true);
                } finally {
                    endVaultAuth();
                }
            }

            async function toggleAddressReveal(id, detailEl, btn) {
                const row = btn.closest('.vault-table-row');
                if (btn.getAttribute('aria-pressed') === 'true') {
                    btn.setAttribute('aria-pressed', 'false');
                    detailEl.classList.add('hidden');
                    detailEl.innerHTML = '';
                    setVaultRowOpen(row, false);
                    vaultToast('');
                    return;
                }
                hideVaultEditor();
                vaultToast(t('settings.vault.waitingAuth'));
                beginVaultAuth();
                try {
                    const revealed = await window.electronAPI.vaultGetAddress(id);
                    if (!revealed) {
                        vaultToast(t('settings.vault.authCancelled'), true);
                        return;
                    }
                    detailEl.innerHTML = buildAddressRevealHtml(revealed);
                    detailEl.classList.remove('hidden');
                    btn.setAttribute('aria-pressed', 'true');
                    setVaultRowOpen(row, true);
                    vaultToast('');
                } catch (e) {
                    vaultToast(e?.message || t('settings.vault.authFailed'), true);
                } finally {
                    endVaultAuth();
                }
            }

            async function renderVaultLogins() {
                const list = document.getElementById('vault-logins-list');
                if (!list) return;
                const res = await window.electronAPI.vaultListLogins();
                const items = res.items || [];
                const countEl = document.getElementById('vault-login-count');
                if (countEl) countEl.textContent = items.length === 1 ? '1 password' : `${items.length} passwords`;
                if (!items.length) {
                    list.innerHTML = '<div class="empty-state" style="padding:16px 12px;">' + escapeHtml(t('settings.vault.noPasswords')) + '</div>';
                    return;
                }
                list.innerHTML = items.map((item) => {
                    const site = escapeHtml(item.origin || '-');
                    const id = escapeHtml(item.id);
                    return `<div class="vault-table-row" data-login-id="${id}">
                        <div class="vault-td-site"><strong>${site}</strong></div>
                        <div class="vault-td-actions">
                            <button type="button" class="vault-icon-btn vault-eye-login" data-id="${id}" title="${escapeHtml(t('common.view'))}" aria-label="${escapeHtml(t('common.view'))}" aria-pressed="false"></button>
                            <button type="button" class="vault-icon-btn vault-edit-login" data-id="${id}" title="Edit" aria-label="Edit">✎</button>
                            <button type="button" class="vault-icon-btn destructive vault-del-login" data-id="${id}" title="Delete" aria-label="Delete">⌫</button>
                        </div>
                        <div class="vault-row-detail hidden" data-login-detail="${id}"></div>
                    </div>`;
                }).join('');
                list.querySelectorAll('.vault-eye-login').forEach((btn) => {
                    mountVaultEyeButton(btn);
                    btn.addEventListener('click', () => {
                        const row = btn.closest('.vault-table-row');
                        const detail = row?.querySelector('[data-login-detail]');
                        if (detail) void toggleLoginReveal(btn.dataset.id, detail, btn);
                    });
                });
                list.querySelectorAll('.vault-edit-login').forEach((btn) => {
                    btn.addEventListener('click', () => void openVaultLoginEditor(btn.dataset.id));
                });
                list.querySelectorAll('.vault-del-login').forEach((btn) => {
                    btn.addEventListener('click', () => void deleteVaultLogin(btn.dataset.id));
                });
            }

            async function renderVaultCards() {
                const list = document.getElementById('vault-cards-list');
                if (!list) return;
                const res = await window.electronAPI.vaultListCards();
                const items = res.items || [];
                const countEl = document.getElementById('vault-card-count');
                if (countEl) countEl.textContent = items.length === 1 ? '1 card' : `${items.length} cards`;
                if (!items.length) {
                    list.innerHTML = '<div class="empty-state" style="padding:16px 12px;">' + escapeHtml(t('settings.vault.noCards')) + '</div>';
                    return;
                }
                list.innerHTML = items.map((item) => {
                    const title = escapeHtml(item.label || item.masked || 'Saved card');
                    const id = escapeHtml(item.id);
                    return `<div class="vault-table-row">
                        <div class="vault-td-site"><strong>${title}</strong></div>
                        <div class="vault-td-actions">
                            <button type="button" class="vault-icon-btn vault-eye-card" data-id="${id}" title="${escapeHtml(t('common.view'))}" aria-label="${escapeHtml(t('common.view'))}" aria-pressed="false"></button>
                            <button type="button" class="vault-icon-btn vault-edit-card" data-id="${id}" title="Edit" aria-label="Edit">✎</button>
                            <button type="button" class="vault-icon-btn destructive vault-del-card" data-id="${id}" title="Delete" aria-label="Delete">⌫</button>
                        </div>
                        <div class="vault-row-detail hidden" data-card-detail="${id}"></div>
                    </div>`;
                }).join('');
                list.querySelectorAll('.vault-eye-card').forEach((btn) => {
                    mountVaultEyeButton(btn);
                    btn.addEventListener('click', () => {
                        const row = btn.closest('.vault-table-row');
                        const detail = row?.querySelector('[data-card-detail]');
                        if (detail) void toggleCardReveal(btn.dataset.id, detail, btn);
                    });
                });
                list.querySelectorAll('.vault-edit-card').forEach((btn) => {
                    btn.addEventListener('click', () => void openVaultCardEditor(btn.dataset.id));
                });
                list.querySelectorAll('.vault-del-card').forEach((btn) => {
                    btn.addEventListener('click', () => void deleteVaultCard(btn.dataset.id));
                });
            }

            async function renderVaultAddresses() {
                const list = document.getElementById('vault-addresses-list');
                if (!list) return;
                const res = await window.electronAPI.vaultListAddresses();
                const items = res.items || [];
                const countEl = document.getElementById('vault-address-count');
                if (countEl) countEl.textContent = items.length === 1 ? '1 address' : `${items.length} addresses`;
                if (!items.length) {
                    list.innerHTML = '<div class="empty-state" style="padding:16px 12px;">' + escapeHtml(t('settings.vault.noAddresses')) + '</div>';
                    return;
                }
                list.innerHTML = items.map((item) => {
                    const label = item.label ? `${escapeHtml(item.label)} · ` : '';
                    const name = escapeHtml(item.fullName || 'Saved address');
                    const summary = escapeHtml(item.summary || '');
                    const id = escapeHtml(item.id);
                    return `<div class="vault-table-row" data-address-id="${id}">
                        <div class="vault-td-site"><strong>${label}${name}</strong><div style="font-size:12px;color:#86868b;margin-top:2px;">${summary}</div></div>
                        <div class="vault-td-actions">
                            <button type="button" class="vault-icon-btn vault-eye-address" data-id="${id}" title="${escapeHtml(t('common.view'))}" aria-label="${escapeHtml(t('common.view'))}" aria-pressed="false"></button>
                            <button type="button" class="vault-icon-btn vault-edit-address" data-id="${id}" title="${escapeHtml(t('common.edit'))}" aria-label="${escapeHtml(t('common.edit'))}">✎</button>
                            <button type="button" class="vault-icon-btn destructive vault-del-address" data-id="${id}" title="${escapeHtml(t('common.delete'))}" aria-label="${escapeHtml(t('common.delete'))}">⌫</button>
                        </div>
                        <div class="vault-row-detail hidden" data-address-detail="${id}"></div>
                    </div>`;
                }).join('');
                list.querySelectorAll('.vault-eye-address').forEach((btn) => {
                    mountVaultEyeButton(btn);
                    btn.addEventListener('click', () => {
                        const row = btn.closest('.vault-table-row');
                        const detail = row?.querySelector('[data-address-detail]');
                        if (detail) void toggleAddressReveal(btn.dataset.id, detail, btn);
                    });
                });
                list.querySelectorAll('.vault-edit-address').forEach((btn) => {
                    btn.addEventListener('click', () => void openVaultAddressEditor(btn.dataset.id));
                });
                list.querySelectorAll('.vault-del-address').forEach((btn) => {
                    btn.addEventListener('click', () => void deleteVaultAddress(btn.dataset.id));
                });
            }

            function parkVaultEditor() {
                const ed = document.getElementById('vault-editor');
                const park = document.getElementById('vault-editor-park');
                if (ed && park && ed.parentElement !== park) park.appendChild(ed);
                ed?.classList.add('hidden');
                ed?.classList.remove('vault-editor--inline');
            }

            function mountVaultEditor(targetEl, inline = false) {
                const ed = document.getElementById('vault-editor');
                if (!ed || !targetEl) return;
                targetEl.appendChild(ed);
                ed.classList.remove('hidden');
                ed.classList.toggle('vault-editor--inline', inline);
            }

            function syncVaultEditorSensitiveUi(isAddMode) {
                const pw = document.getElementById('vault-edit-password');
                const pwEye = document.getElementById('vault-edit-password-eye');
                const num = document.getElementById('vault-edit-card-number');
                const numEye = document.getElementById('vault-edit-card-number-eye');
                const cvv = document.getElementById('vault-edit-cvv');
                const cvvEye = document.getElementById('vault-edit-cvv-eye');
                if (pw) pw.type = isAddMode ? 'text' : 'password';
                if (num) num.type = isAddMode ? 'text' : 'password';
                if (cvv) cvv.type = isAddMode ? 'text' : 'password';
                [pwEye, numEye, cvvEye].forEach((btn) => {
                    if (!btn) return;
                    btn.classList.toggle('hidden', isAddMode);
                    if (isAddMode) btn.setAttribute('aria-pressed', 'false');
                });
            }

            function closeVaultRowPanels({ keepEditor = false } = {}) {
                if (!keepEditor) parkVaultEditor();
                document.querySelectorAll('.vault-row-detail').forEach((el) => {
                    if (keepEditor && el.querySelector('#vault-editor')) return;
                    el.classList.add('hidden');
                    if (!el.querySelector('#vault-editor')) el.innerHTML = '';
                });
                document.querySelectorAll('.vault-table-row--open').forEach((row) => {
                    if (keepEditor && row.querySelector('#vault-editor')) return;
                    row.classList.remove('vault-table-row--open');
                });
                document.querySelectorAll('.vault-eye-login, .vault-eye-card, .vault-eye-address').forEach((btn) => {
                    btn.setAttribute('aria-pressed', 'false');
                });
            }

            function hideVaultEditor() {
                parkVaultEditor();
                vaultEditorMode = null;
                vaultEditorId = null;
                closeVaultRowPanels();
            }

            parkVaultEditor();

            async function openVaultLoginEditor(id) {
                closeVaultRowPanels();
                vaultEditorMode = 'login';
                vaultEditorId = id || null;
                const ed = document.getElementById('vault-editor');
                document.getElementById('vault-editor-title').textContent = id ? t('settings.vault.editPassword') : t('settings.vault.addPassword');
                document.getElementById('vault-editor-login-fields').classList.remove('hidden');
                document.getElementById('vault-editor-card-fields').classList.add('hidden');
                document.getElementById('vault-editor-address-fields').classList.add('hidden');
                document.getElementById('vault-editor-error').textContent = '';
                const pw = document.getElementById('vault-edit-password');
                const pwEye = document.getElementById('vault-edit-password-eye');
                let mountTarget = document.querySelector('[data-vault-editor-home="login"]');
                let mountInline = false;
                if (id) {
                    vaultToast('Waiting for authentication…');
                    let revealed;
                    beginVaultAuth();
                    try {
                        revealed = await window.electronAPI.vaultRevealLogin(id);
                    } catch (e) {
                        vaultToast(e?.message || 'Could not verify identity', true);
                        vaultEditorMode = null;
                        vaultEditorId = null;
                        return;
                    } finally {
                        endVaultAuth();
                    }
                    if (!revealed?.ok) {
                        vaultToast(
                            revealed?.cancelled ? 'Authentication cancelled' : 'Could not verify identity',
                            true
                        );
                        vaultEditorMode = null;
                        vaultEditorId = null;
                        return;
                    }
                    const row = document.querySelector(`.vault-table-row[data-login-id="${CSS.escape(id)}"]`);
                    const detail = row?.querySelector('[data-login-detail]');
                    if (detail) {
                        mountTarget = detail;
                        mountInline = true;
                        detail.classList.remove('hidden');
                        setVaultRowOpen(row, true);
                    }
                    const rowMeta = revealed;
                    document.getElementById('vault-edit-origin').value = rowMeta.origin || '';
                    document.getElementById('vault-edit-username').value = revealed.username || '';
                    if (pw) {
                        pw.type = 'password';
                        pw.value = revealed.password || '';
                        pw.placeholder = '';
                    }
                    document.getElementById('vault-edit-notes').value = rowMeta.notes || '';
                    syncVaultEditorSensitiveUi(false);
                    vaultToast('');
                } else {
                    document.getElementById('vault-edit-origin').value = '';
                    document.getElementById('vault-edit-username').value = '';
                    if (pw) {
                        pw.value = '';
                        pw.placeholder = '';
                    }
                    document.getElementById('vault-edit-notes').value = '';
                }
                syncVaultEditorSensitiveUi(!id);
                if (mountTarget) {
                    mountVaultEditor(mountTarget, mountInline);
                    if (mountInline) mountTarget.closest('.vault-table-row')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                } else {
                    ed?.classList.remove('hidden');
                }
            }

            async function openVaultCardEditor(id) {
                closeVaultRowPanels();
                vaultEditorMode = 'card';
                vaultEditorId = id || null;
                const ed = document.getElementById('vault-editor');
                document.getElementById('vault-editor-title').textContent = id ? t('settings.vault.editCard') : t('settings.vault.addCard');
                document.getElementById('vault-editor-login-fields').classList.add('hidden');
                document.getElementById('vault-editor-card-fields').classList.remove('hidden');
                document.getElementById('vault-editor-address-fields').classList.add('hidden');
                document.getElementById('vault-editor-error').textContent = '';
                let mountTarget = document.querySelector('[data-vault-editor-home="card"]');
                let mountInline = false;
                if (id) {
                    vaultToast('Waiting for authentication…');
                    let revealed;
                    beginVaultAuth();
                    try {
                        revealed = await window.electronAPI.vaultRevealCard(id);
                    } catch (e) {
                        vaultToast(e?.message || 'Could not verify identity', true);
                        vaultEditorMode = null;
                        vaultEditorId = null;
                        return;
                    } finally {
                        endVaultAuth();
                    }
                    if (!revealed?.ok) {
                        vaultToast(
                            revealed?.cancelled ? 'Authentication cancelled' : 'Could not verify identity',
                            true
                        );
                        vaultEditorMode = null;
                        vaultEditorId = null;
                        return;
                    }
                    const row = document.querySelector(`[data-card-detail="${CSS.escape(id)}"]`)?.closest('.vault-table-row');
                    const detail = row?.querySelector('[data-card-detail]');
                    if (detail) {
                        mountTarget = detail;
                        mountInline = true;
                        detail.classList.remove('hidden');
                        setVaultRowOpen(row, true);
                    }
                    const rowMeta = revealed;
                    document.getElementById('vault-edit-card-label').value = rowMeta.label || '';
                    document.getElementById('vault-edit-cardholder').value = rowMeta.cardholder || '';
                    const num = document.getElementById('vault-edit-card-number');
                    if (num) {
                        num.type = 'text';
                        num.value = revealed.number || '';
                        num.placeholder = '';
                    }
                    document.getElementById('vault-edit-exp-month').value = rowMeta.expMonth || revealed.expMonth || '';
                    document.getElementById('vault-edit-exp-year').value = rowMeta.expYear || revealed.expYear || '';
                    const cvv = document.getElementById('vault-edit-cvv');
                    if (cvv) {
                        cvv.type = 'password';
                        cvv.value = revealed.cvv || '';
                        cvv.placeholder = '';
                    }
                    document.getElementById('vault-edit-billing-zip').value = rowMeta.billingZip || '';
                    syncVaultEditorSensitiveUi(false);
                    vaultToast('');
                } else {
                    ['vault-edit-card-label','vault-edit-cardholder','vault-edit-card-number','vault-edit-exp-month','vault-edit-exp-year','vault-edit-cvv','vault-edit-billing-zip'].forEach((i) => {
                        const el = document.getElementById(i);
                        if (el) el.value = '';
                    });
                }
                syncVaultEditorSensitiveUi(!id);
                if (mountTarget) {
                    mountVaultEditor(mountTarget, mountInline);
                    if (mountInline) mountTarget.closest('.vault-table-row')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                } else {
                    ed?.classList.remove('hidden');
                }
            }

            async function openVaultAddressEditor(id) {
                closeVaultRowPanels();
                vaultEditorMode = 'address';
                vaultEditorId = id || null;
                const ed = document.getElementById('vault-editor');
                document.getElementById('vault-editor-title').textContent = id ? t('settings.vault.editAddress') : t('settings.vault.addAddress');
                document.getElementById('vault-editor-login-fields').classList.add('hidden');
                document.getElementById('vault-editor-card-fields').classList.add('hidden');
                document.getElementById('vault-editor-address-fields').classList.remove('hidden');
                document.getElementById('vault-editor-error').textContent = '';
                let mountTarget = document.querySelector('[data-vault-editor-home="address"]');
                let mountInline = false;
                const fieldIds = [
                    'vault-edit-address-label',
                    'vault-edit-address-name',
                    'vault-edit-address-org',
                    'vault-edit-address-line1',
                    'vault-edit-address-line2',
                    'vault-edit-address-city',
                    'vault-edit-address-state',
                    'vault-edit-address-postal',
                    'vault-edit-address-country',
                    'vault-edit-address-phone',
                    'vault-edit-address-email'
                ];
                if (id) {
                    vaultToast('Waiting for authentication…');
                    beginVaultAuth();
                    let rowMeta;
                    try {
                        rowMeta = await window.electronAPI.vaultGetAddress(id);
                    } catch (e) {
                        vaultToast(e?.message || 'Could not verify identity', true);
                        vaultEditorMode = null;
                        vaultEditorId = null;
                        return;
                    } finally {
                        endVaultAuth();
                    }
                    if (!rowMeta) {
                        vaultToast('Authentication cancelled', true);
                        vaultEditorMode = null;
                        vaultEditorId = null;
                        return;
                    }
                    const row = document.querySelector(`.vault-table-row[data-address-id="${CSS.escape(id)}"]`);
                    const detail = row?.querySelector('[data-address-detail]');
                    if (detail) {
                        mountTarget = detail;
                        mountInline = true;
                        detail.classList.remove('hidden');
                        setVaultRowOpen(row, true);
                    }
                    document.getElementById('vault-edit-address-label').value = rowMeta.label || '';
                    document.getElementById('vault-edit-address-name').value = rowMeta.fullName || '';
                    document.getElementById('vault-edit-address-org').value = rowMeta.organization || '';
                    document.getElementById('vault-edit-address-line1').value = rowMeta.addressLine1 || '';
                    document.getElementById('vault-edit-address-line2').value = rowMeta.addressLine2 || '';
                    document.getElementById('vault-edit-address-city').value = rowMeta.city || '';
                    document.getElementById('vault-edit-address-state').value = rowMeta.state || '';
                    document.getElementById('vault-edit-address-postal').value = rowMeta.postalCode || '';
                    document.getElementById('vault-edit-address-country').value = rowMeta.country || '';
                    document.getElementById('vault-edit-address-phone').value = rowMeta.phone || '';
                    document.getElementById('vault-edit-address-email').value = rowMeta.email || '';
                    syncVaultEditorSensitiveUi(false);
                    vaultToast('');
                } else {
                    fieldIds.forEach((fid) => {
                        const el = document.getElementById(fid);
                        if (el) el.value = '';
                    });
                    syncVaultEditorSensitiveUi(true);
                }
                if (mountTarget) {
                    mountVaultEditor(mountTarget, mountInline);
                    if (mountInline) mountTarget.closest('.vault-table-row')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                } else {
                    ed?.classList.remove('hidden');
                }
            }

            async function saveVaultEditor() {
                const err = document.getElementById('vault-editor-error');
                if (err) err.textContent = '';
                vaultToast('Waiting for authentication…');
                beginVaultAuth();
                try {
                    if (vaultEditorMode === 'login') {
                        const origin = document.getElementById('vault-edit-origin').value;
                        await window.electronAPI.vaultSaveLogin({
                            id: vaultEditorId,
                            origin,
                            title: '',
                            username: document.getElementById('vault-edit-username').value,
                            password: document.getElementById('vault-edit-password').value,
                            notes: document.getElementById('vault-edit-notes').value
                        });
                        await renderVaultLogins();
                    } else if (vaultEditorMode === 'card') {
                        await window.electronAPI.vaultSaveCard({
                            id: vaultEditorId,
                            label: document.getElementById('vault-edit-card-label').value,
                            cardholder: document.getElementById('vault-edit-cardholder').value,
                            number: document.getElementById('vault-edit-card-number').value,
                            expMonth: document.getElementById('vault-edit-exp-month').value,
                            expYear: document.getElementById('vault-edit-exp-year').value,
                            cvv: document.getElementById('vault-edit-cvv').value,
                            billingZip: document.getElementById('vault-edit-billing-zip').value
                        });
                        await renderVaultCards();
                    } else if (vaultEditorMode === 'address') {
                        await window.electronAPI.vaultSaveAddress({
                            id: vaultEditorId,
                            label: document.getElementById('vault-edit-address-label').value,
                            fullName: document.getElementById('vault-edit-address-name').value,
                            organization: document.getElementById('vault-edit-address-org').value,
                            addressLine1: document.getElementById('vault-edit-address-line1').value,
                            addressLine2: document.getElementById('vault-edit-address-line2').value,
                            city: document.getElementById('vault-edit-address-city').value,
                            state: document.getElementById('vault-edit-address-state').value,
                            postalCode: document.getElementById('vault-edit-address-postal').value,
                            country: document.getElementById('vault-edit-address-country').value,
                            phone: document.getElementById('vault-edit-address-phone').value,
                            email: document.getElementById('vault-edit-address-email').value
                        });
                        await renderVaultAddresses();
                    }
                    hideVaultEditor();
                    vaultToast('');
                } catch (e) {
                    const cancelled = /authentication cancelled|cancelled/i.test(String(e?.message || ''));
                    vaultToast(cancelled ? 'Authentication cancelled' : e?.message || 'Could not save', true);
                    if (err && !cancelled) err.textContent = e?.message || 'Could not save';
                } finally {
                    endVaultAuth();
                }
            }

            async function deleteVaultLogin(id) {
                if (!confirm(t('settings.vault.deletePasswordConfirm'))) return;
                vaultToast('Waiting for authentication…');
                beginVaultAuth();
                try {
                    const ok = await window.electronAPI.vaultDeleteLogin(id);
                    if (!ok) {
                        vaultToast('Authentication cancelled', true);
                        return;
                    }
                    hideVaultEditor();
                    await renderVaultLogins();
                    vaultToast('');
                } catch (e) {
                    vaultToast(e?.message || 'Could not delete', true);
                } finally {
                    endVaultAuth();
                }
            }

            async function deleteVaultCard(id) {
                if (!confirm(t('settings.vault.deleteCardConfirm'))) return;
                vaultToast('Waiting for authentication…');
                beginVaultAuth();
                try {
                    const ok = await window.electronAPI.vaultDeleteCard(id);
                    if (!ok) {
                        vaultToast('Authentication cancelled', true);
                        return;
                    }
                    hideVaultEditor();
                    await renderVaultCards();
                    vaultToast('');
                } catch (e) {
                    vaultToast(e?.message || 'Could not delete', true);
                } finally {
                    endVaultAuth();
                }
            }

            async function deleteVaultAddress(id) {
                if (!confirm(t('settings.vault.deleteAddressConfirm'))) return;
                vaultToast('Waiting for authentication…');
                beginVaultAuth();
                try {
                    const ok = await window.electronAPI.vaultDeleteAddress(id);
                    if (!ok) {
                        vaultToast('Authentication cancelled', true);
                        return;
                    }
                    hideVaultEditor();
                    await renderVaultAddresses();
                    vaultToast('');
                } catch (e) {
                    vaultToast(e?.message || 'Could not delete', true);
                } finally {
                    endVaultAuth();
                }
            }

            document.getElementById('vault-autofill-enabled')?.addEventListener('change', async (e) => {
                await window.electronAPI.setSetting('vaultAutofillEnabled', e.target.checked);
            });

            mountVaultEyeButton(document.getElementById('vault-edit-password-eye'));
            mountVaultEyeButton(document.getElementById('vault-edit-card-number-eye'));
            mountVaultEyeButton(document.getElementById('vault-edit-cvv-eye'));

            document.getElementById('vault-edit-password-eye')?.addEventListener('click', async () => {
                if (!vaultEditorId || vaultEditorMode !== 'login') return;
                const input = document.getElementById('vault-edit-password');
                const btn = document.getElementById('vault-edit-password-eye');
                if (!input || !btn) return;
                if (btn.getAttribute('aria-pressed') === 'true') {
                    input.type = 'password';
                    input.value = '';
                    btn.setAttribute('aria-pressed', 'false');
                    return;
                }
                vaultToast('Waiting for authentication…');
                beginVaultAuth();
                try {
                    const revealed = await window.electronAPI.vaultRevealLogin(vaultEditorId);
                    if (!revealed?.ok) {
                        vaultToast(revealed?.cancelled ? 'Authentication cancelled' : 'Could not verify', true);
                        return;
                    }
                    input.type = 'text';
                    input.value = revealed.password || '';
                    btn.setAttribute('aria-pressed', 'true');
                    vaultToast('');
                } catch (e) {
                    vaultToast(e?.message || 'Could not verify', true);
                } finally {
                    endVaultAuth();
                }
            });

            document.getElementById('vault-edit-card-number-eye')?.addEventListener('click', async () => {
                if (!vaultEditorId || vaultEditorMode !== 'card') return;
                const input = document.getElementById('vault-edit-card-number');
                const btn = document.getElementById('vault-edit-card-number-eye');
                if (!input || !btn) return;
                if (btn.getAttribute('aria-pressed') === 'true') {
                    input.type = 'password';
                    input.value = '';
                    btn.setAttribute('aria-pressed', 'false');
                    return;
                }
                vaultToast('Waiting for authentication…');
                beginVaultAuth();
                try {
                    const revealed = await window.electronAPI.vaultRevealCard(vaultEditorId);
                    if (!revealed?.ok) {
                        vaultToast(revealed?.cancelled ? 'Authentication cancelled' : 'Could not verify', true);
                        return;
                    }
                    input.type = 'text';
                    input.value = revealed.number || '';
                    btn.setAttribute('aria-pressed', 'true');
                    vaultToast('');
                } catch (e) {
                    vaultToast(e?.message || 'Could not verify', true);
                } finally {
                    endVaultAuth();
                }
            });

            document.getElementById('vault-edit-cvv-eye')?.addEventListener('click', async () => {
                if (!vaultEditorId || vaultEditorMode !== 'card') return;
                const input = document.getElementById('vault-edit-cvv');
                const btn = document.getElementById('vault-edit-cvv-eye');
                if (!input || !btn) return;
                if (btn.getAttribute('aria-pressed') === 'true') {
                    input.type = 'password';
                    input.value = '';
                    btn.setAttribute('aria-pressed', 'false');
                    return;
                }
                vaultToast('Waiting for authentication…');
                beginVaultAuth();
                try {
                    const revealed = await window.electronAPI.vaultRevealCard(vaultEditorId);
                    if (!revealed?.ok) {
                        vaultToast(revealed?.cancelled ? 'Authentication cancelled' : 'Could not verify', true);
                        return;
                    }
                    input.type = 'text';
                    input.value = revealed.cvv || '';
                    btn.setAttribute('aria-pressed', 'true');
                    vaultToast('');
                } catch (e) {
                    vaultToast(e?.message || 'Could not verify', true);
                } finally {
                    endVaultAuth();
                }
            });

            document.querySelectorAll('.vault-segment').forEach((btn) => {
                btn.addEventListener('click', () => {
                    document.querySelectorAll('.vault-segment').forEach((b) => {
                        b.classList.remove('active');
                        b.setAttribute('aria-selected', 'false');
                    });
                    btn.classList.add('active');
                    btn.setAttribute('aria-selected', 'true');
                    const tab = btn.dataset.vaultSubtab;
                    document.getElementById('vault-passwords-panel')?.classList.toggle('hidden', tab !== 'passwords');
                    document.getElementById('vault-cards-panel')?.classList.toggle('hidden', tab !== 'cards');
                    document.getElementById('vault-addresses-panel')?.classList.toggle('hidden', tab !== 'addresses');
                    hideVaultEditor();
                });
            });

            document.getElementById('vault-add-login-btn')?.addEventListener('click', () => void openVaultLoginEditor(null));
            document.getElementById('vault-add-card-btn')?.addEventListener('click', () => void openVaultCardEditor(null));
            document.getElementById('vault-add-address-btn')?.addEventListener('click', () => void openVaultAddressEditor(null));
            document.getElementById('vault-editor-save')?.addEventListener('click', () => void saveVaultEditor());
            document.getElementById('vault-editor-cancel')?.addEventListener('click', () => hideVaultEditor());

            let profilesCurrentId = 'personal';
            let profilesCustomImportPath = '';
            const profilesOverviewBody = document.getElementById('profiles-overview-body');
            const profilesTrashList = document.getElementById('profiles-trash-list');
            const profilesTrashStatus = document.getElementById('profiles-trash-status');
            const profilesStartupMode = document.getElementById('profiles-startup-mode');
            const profilesStartupProfileRow = document.getElementById('profiles-startup-profile-row');
            const profilesStartupProfile = document.getElementById('profiles-startup-profile');
            const profilesNewWindowMode = document.getElementById('profiles-new-window-mode');
            const profilesExportSelect = document.getElementById('profiles-export-select');
            const profilesBackupStatus = document.getElementById('profiles-backup-status');
            const profilesImportBrowser = document.getElementById('profiles-import-browser');
            const profilesImportSource = document.getElementById('profiles-import-source');
            const profilesImportName = document.getElementById('profiles-import-name');
            const profilesImportPreview = document.getElementById('profiles-import-preview');
            const profilesImportStatus = document.getElementById('profiles-import-status');

            function setProfilesStatus(el, text, kind = '') {
                if (!el) return;
                el.textContent = text || '';
                el.classList.remove('ok', 'err');
                if (kind) el.classList.add(kind);
            }

            function setImportStatus(text, kind = '') {
                setProfilesStatus(profilesImportStatus, text, kind);
            }

            function setBackupStatus(text, kind = '') {
                setProfilesStatus(profilesBackupStatus, text, kind);
            }

            function syncStartupProfileRowVisibility() {
                const show = profilesStartupMode?.value === 'fixed';
                profilesStartupProfileRow?.classList.toggle('hidden', !show);
            }

            function fillProfileSelect(selectEl, profiles, selectedId) {
                if (!selectEl) return;
                selectEl.innerHTML = (profiles || [])
                    .map(
                        (p) =>
                            `<option value="${escapeHtml(p.id)}"${p.id === selectedId ? ' selected' : ''}>${escapeHtml(p.name || p.id)}</option>`
                    )
                    .join('');
            }

            async function loadProfileGlobalSettings(profiles) {
                if (!window.electronAPI?.getProfileGlobalSettings) return;
                const settings = await window.electronAPI.getProfileGlobalSettings();
                if (profilesStartupMode) profilesStartupMode.value = settings.profileStartupMode || 'resume';
                if (profilesNewWindowMode) profilesNewWindowMode.value = settings.profileNewWindowMode || 'same';
                fillProfileSelect(
                    profilesStartupProfile,
                    profiles,
                    settings.profileStartupProfileId || profilesCurrentId
                );
                syncStartupProfileRowVisibility();
            }

            function renderProfilesOverview(profiles, currentId) {
                if (!profilesOverviewBody) return;
                if (!Array.isArray(profiles) || profiles.length === 0) {
                    profilesOverviewBody.innerHTML = '<tr><td colspan="6">' + escapeHtml(t('settings.profiles.none')) + '</td></tr>';
                    return;
                }
                profilesOverviewBody.innerHTML = profiles
                    .map((p) => {
                        const active = p.id === currentId;
                        return `<tr class="${active ? 'active' : ''}">
                            <td>${escapeHtml(p.name || p.id)}</td>
                            <td class="num">${p.favorites ?? 0}</td>
                            <td class="num">${p.history ?? 0}</td>
                            <td class="num">${p.pinnedTabs ?? 0}</td>
                            <td class="num">${p.extensions ?? 0}</td>
                            <td class="num">${escapeHtml(p.storageLabel || '')}</td>
                        </tr>`;
                    })
                    .join('');
                fillProfileSelect(profilesExportSelect, profiles, currentId);
            }

            async function refreshProfilesTrash() {
                if (!profilesTrashList || !window.electronAPI?.listTrashedProfiles) return;
                try {
                    const entries = await window.electronAPI.listTrashedProfiles();
                    if (!Array.isArray(entries) || entries.length === 0) {
                        profilesTrashList.innerHTML = '<p class="profiles-trash-empty">' + escapeHtml(t('settings.profiles.noneTrash')) + '</p>';
                        return;
                    }
                    profilesTrashList.innerHTML = entries
                        .map((entry) => {
                            const deletedAt = entry.deletedAt
                                ? new Date(entry.deletedAt).toLocaleString()
                                : 'Recently';
                            const name = String(entry.name || entry.profileId || 'Profile');
                            return `<div class="profiles-trash-row" data-trash-id="${entry.trashId}">
                                <div class="profiles-trash-meta">
                                    <div class="profiles-trash-name">${name}</div>
                                    <div class="profiles-trash-date">Deleted ${deletedAt}</div>
                                </div>
                                <div class="profiles-trash-actions">
                                    <button type="button" class="profiles-trash-restore" data-trash-id="${entry.trashId}">Restore</button>
                                    <button type="button" class="profiles-trash-delete" data-trash-id="${entry.trashId}">Delete permanently</button>
                                </div>
                            </div>`;
                        })
                        .join('');
                } catch (_) {
                    profilesTrashList.innerHTML = '<p class="profiles-trash-empty">' + escapeHtml(t('settings.profiles.trashLoadFail')) + '</p>';
                }
            }

            function setTrashStatus(text, kind) {
                if (!profilesTrashStatus) return;
                profilesTrashStatus.textContent = text || '';
                profilesTrashStatus.className = `profiles-status${kind ? ` profiles-status--${kind}` : ''}`;
            }

            profilesTrashList?.addEventListener('click', (event) => {
                const restoreBtn = event.target.closest('.profiles-trash-restore');
                const deleteBtn = event.target.closest('.profiles-trash-delete');
                if (restoreBtn) {
                    const trashId = restoreBtn.getAttribute('data-trash-id');
                    void (async () => {
                        setTrashStatus('Restoring…');
                        try {
                            const result = await window.electronAPI.restoreTrashedProfile?.({ trashId });
                            if (!result?.ok) {
                                setTrashStatus(result?.error || 'Restore failed', 'err');
                                return;
                            }
                            setTrashStatus(`Restored “${result.profileName || 'profile'}”.`, 'ok');
                            await refreshProfilesPane();
                        } catch (e) {
                            setTrashStatus(String(e?.message || e), 'err');
                        }
                    })();
                    return;
                }
                if (deleteBtn) {
                    const trashId = deleteBtn.getAttribute('data-trash-id');
                    void (async () => {
                        setTrashStatus('Removing…');
                        try {
                            const result = await window.electronAPI.permanentlyDeleteTrashedProfile?.({ trashId });
                            if (!result?.ok) {
                                setTrashStatus(result?.error || 'Delete failed', 'err');
                                return;
                            }
                            setTrashStatus('Profile removed permanently.', 'ok');
                            await refreshProfilesTrash();
                        } catch (e) {
                            setTrashStatus(String(e?.message || e), 'err');
                        }
                    })();
                }
            });

            async function refreshProfilesPane() {
                if (!window.electronAPI?.getProfilesOverviewForWindow) return;
                try {
                    const overview = await window.electronAPI.getProfilesOverviewForWindow();
                    const profiles = overview?.profiles || [];
                    profilesCurrentId = overview?.currentProfileId || 'personal';
                    renderProfilesOverview(profiles, profilesCurrentId);
                    await loadProfileGlobalSettings(profiles);
                } catch (_) {
                    if (profilesOverviewBody) {
                        profilesOverviewBody.innerHTML = '<tr><td colspan="6">' + escapeHtml(t('settings.profiles.loadFail')) + '</td></tr>';
                    }
                }
                await refreshProfilesTrash();
                const importBusy =
                    document.activeElement === profilesImportBrowser ||
                    document.activeElement === profilesImportSource ||
                    !!(profilesImportBrowser?.value || profilesCustomImportPath);
                if (importBusy) {
                    await refreshImportBrowsers({ force: false });
                } else {
                    await refreshImportBrowsers({ force: true });
                }
            }

            profilesStartupMode?.addEventListener('change', () => {
                syncStartupProfileRowVisibility();
                void window.electronAPI
                    ?.setProfileGlobalSetting?.('profileStartupMode', profilesStartupMode.value)
                    .catch(() => {});
            });

            profilesStartupProfile?.addEventListener('change', () => {
                void window.electronAPI
                    ?.setProfileGlobalSetting?.('profileStartupProfileId', profilesStartupProfile.value)
                    .catch(() => {});
            });

            profilesNewWindowMode?.addEventListener('change', () => {
                void window.electronAPI
                    ?.setProfileGlobalSetting?.('profileNewWindowMode', profilesNewWindowMode.value)
                    .catch(() => {});
            });

            document.getElementById('profiles-export-btn')?.addEventListener('click', () => {
                void (async () => {
                    setBackupStatus('Exporting…');
                    const profileId = profilesExportSelect?.value || profilesCurrentId;
                    try {
                        const result = await window.electronAPI.exportAxisProfile?.(profileId);
                        if (result?.cancelled) {
                            setBackupStatus('');
                            return;
                        }
                        if (!result?.ok) {
                            setBackupStatus(result?.error || 'Export failed', 'err');
                            return;
                        }
                        setBackupStatus('Profile backup saved.', 'ok');
                    } catch (e) {
                        setBackupStatus(String(e?.message || e), 'err');
                    }
                })();
            });

            document.getElementById('profiles-import-backup-btn')?.addEventListener('click', () => {
                void (async () => {
                    setBackupStatus('Importing…');
                    try {
                        const result = await window.electronAPI.importAxisProfileBackup?.();
                        if (result?.cancelled) {
                            setBackupStatus('');
                            return;
                        }
                        if (!result?.ok) {
                            setBackupStatus(result?.error || 'Import failed', 'err');
                            return;
                        }
                        setBackupStatus(`Imported “${result.profileName}”.`, 'ok');
                        await refreshProfilesPane();
                    } catch (e) {
                        setBackupStatus(String(e?.message || e), 'err');
                    }
                })();
            });

            function formatImportPreview(p, warnList) {
                if (!p) return '';
                const parts = [
                    `${p.favorites || 0} favorites`,
                    `${p.pinnedTabs || 0} pinned tabs`,
                    `${p.tabGroups || 0} tab groups`,
                    `${p.openTabs || 0} unpinned tabs`,
                    `${p.passwords || 0} passwords`,
                    `${p.cards || 0} cards`,
                    `${p.addresses || 0} addresses`,
                    `${p.extensions || 0} extensions`,
                    `${p.sitePermissions || 0} site permission rules`,
                    `${p.history || 0} history items`
                ];
                const totalItems =
                    (p.favorites || 0) +
                    (p.pinnedTabs || 0) +
                    (p.tabGroups || 0) +
                    (p.openTabs || 0);
                let text =
                    totalItems === 0
                        ? 'No sidebar or tab items found with the current options.'
                        : `Found ${parts.join(', ')}.`;
                if (Array.isArray(warnList) && warnList.length > 0) {
                    text += ` ${warnList.slice(0, 2).join(' ')}`;
                }
                return text;
            }

            function buildImportPayload() {
                const payload = {
                    profileName: profilesImportName?.value?.trim() || 'Imported',
                    importFavorites: document.getElementById('profiles-import-favorites')?.checked !== false,
                    importBookmarks: document.getElementById('profiles-import-bookmarks')?.checked !== false,
                    importOpenTabs: document.getElementById('profiles-import-open-tabs')?.checked === true,
                    importFolders: document.getElementById('profiles-import-folders')?.checked !== false,
                    importHistory: document.getElementById('profiles-import-history')?.checked !== false,
                    importPasswords: document.getElementById('profiles-import-passwords')?.checked !== false,
                    importCards: document.getElementById('profiles-import-cards')?.checked !== false,
                    importAddresses: document.getElementById('profiles-import-addresses')?.checked !== false,
                    importSitePermissions:
                        document.getElementById('profiles-import-permissions')?.checked !== false,
                    importExtensions: document.getElementById('profiles-import-extensions')?.checked !== false
                };
                if (profilesCustomImportPath) {
                    payload.customProfilePath = profilesCustomImportPath;
                } else {
                    payload.browserId = profilesImportBrowser?.value || '';
                    payload.sourceProfileId = profilesImportSource?.value || '';
                }
                return payload;
            }

            async function refreshImportPreview() {
                if (!profilesImportPreview || !window.electronAPI?.previewBrowserImport) return;
                const payload = buildImportPayload();
                if (!payload.customProfilePath && (!payload.browserId || !payload.sourceProfileId)) {
                    profilesImportPreview.textContent = '';
                    return;
                }
                try {
                    const preview = await window.electronAPI.previewBrowserImport(payload);
                    if (preview?.ok) {
                        profilesImportPreview.textContent = formatImportPreview(
                            preview.preview,
                            preview.warnings
                        );
                    } else {
                        profilesImportPreview.textContent =
                            preview?.error || t('settings.profiles.scanProfileFail');
                    }
                } catch (e) {
                    profilesImportPreview.textContent = String(e?.message || e || t('settings.profiles.scanProfileFail'));
                }
            }

            async function refreshImportBrowsers(options = {}) {
                if (!profilesImportBrowser) return;
                const force = options.force === true;
                const prevBrowser = String(profilesImportBrowser.value || '');
                const prevSource = profilesImportSource ? String(profilesImportSource.value || '') : '';
                const keepCustom = !!profilesCustomImportPath && !force;
                if (force) {
                    profilesCustomImportPath = '';
                    if (profilesImportPreview) profilesImportPreview.textContent = '';
                    setImportStatus('');
                }
                try {
                    const browsers = (await window.electronAPI.listImportableBrowsers?.()) || [];
                    profilesImportBrowser.innerHTML =
                        browsers.length > 0
                            ? '<option value="">Select a browser…</option>' +
                              browsers
                                  .map(
                                      (b) =>
                                          `<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)} (${b.profileCount} profile${b.profileCount === 1 ? '' : 's'})</option>`
                                  )
                                  .join('')
                            : '<option value="">No supported browsers found on this computer</option>';

                    const stillValid = prevBrowser && browsers.some((b) => b.id === prevBrowser);
                    if (stillValid) {
                        profilesImportBrowser.value = prevBrowser;
                    } else if (keepCustom) {
                        profilesImportBrowser.value = '';
                    }

                    if (keepCustom && profilesCustomImportPath && profilesImportSource) {
                        profilesImportSource.innerHTML = `<option value="custom">${escapeHtml(pathBasename(profilesCustomImportPath))}</option>`;
                        profilesImportSource.disabled = false;
                        await refreshImportPreview();
                        return;
                    }

                    if (stillValid) {
                        await refreshImportSources({ preserveSourceId: prevSource });
                    } else if (profilesImportSource) {
                        profilesImportSource.innerHTML = '<option value="">' + escapeHtml(t('settings.profiles.chooseBrowser')) + '</option>';
                        profilesImportSource.disabled = true;
                    }
                } catch (_) {
                    if (!prevBrowser) {
                        profilesImportBrowser.innerHTML = '<option value="">' + escapeHtml(t('settings.profiles.scanFail')) + '</option>';
                    }
                }
            }

            async function refreshImportSources(options = {}) {
                if (!profilesImportBrowser || !profilesImportSource) return;
                const preserveSourceId = options.preserveSourceId || '';
                if (!options.preserveCustom) {
                    profilesCustomImportPath = '';
                }
                if (profilesImportPreview && !preserveSourceId) profilesImportPreview.textContent = '';
                const browserId = profilesImportBrowser.value;
                if (!browserId) {
                    profilesImportSource.innerHTML = '<option value="">' + escapeHtml(t('settings.profiles.chooseBrowser')) + '</option>';
                    profilesImportSource.disabled = true;
                    return;
                }
                try {
                    const sources = (await window.electronAPI.listBrowserImportProfiles?.(browserId)) || [];
                    profilesImportSource.innerHTML =
                        sources.length > 0
                            ? sources
                                  .map(
                                      (s) =>
                                          `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`
                                  )
                                  .join('')
                            : '<option value="">' + escapeHtml(t('settings.profiles.noneFound')) + '</option>';
                    profilesImportSource.disabled = sources.length === 0;
                    if (preserveSourceId && sources.some((s) => s.id === preserveSourceId)) {
                        profilesImportSource.value = preserveSourceId;
                    } else if (sources[0] && profilesImportName && !profilesImportName.value.trim()) {
                        profilesImportName.value = sources[0].name;
                    }
                    await refreshImportPreview();
                } catch (_) {
                    profilesImportSource.innerHTML = '<option value="">' + escapeHtml(t('settings.profiles.readFail')) + '</option>';
                    profilesImportSource.disabled = true;
                }
            }

            profilesImportBrowser?.addEventListener('change', () => void refreshImportSources());

            profilesImportSource?.addEventListener('change', () => {
                const opt = profilesImportSource.selectedOptions?.[0];
                if (opt && profilesImportName) profilesImportName.value = opt.textContent || '';
                void refreshImportPreview();
            });

            document
                .querySelectorAll(
                    '#profiles-import-favorites, #profiles-import-bookmarks, #profiles-import-open-tabs, #profiles-import-folders, #profiles-import-history, #profiles-import-passwords, #profiles-import-cards, #profiles-import-addresses, #profiles-import-permissions, #profiles-import-extensions'
                )
                .forEach((el) => el?.addEventListener('change', () => void refreshImportPreview()));

            document.getElementById('profiles-import-folder')?.addEventListener('click', () => {
                void (async () => {
                    const picked = await window.electronAPI.pickBrowserProfileFolder?.();
                    if (!picked?.ok || !picked.path) return;
                    profilesCustomImportPath = picked.path;
                    if (profilesImportBrowser) profilesImportBrowser.value = '';
                    if (profilesImportSource) {
                        profilesImportSource.innerHTML = `<option value="custom">${escapeHtml(pathBasename(picked.path))}</option>`;
                        profilesImportSource.disabled = false;
                    }
                    if (profilesImportName && !profilesImportName.value.trim()) {
                        profilesImportName.value = pathBasename(picked.path);
                    }
                    await refreshImportPreview();
                })();
            });

            function pathBasename(p) {
                const parts = String(p || '').split(/[/\\]/).filter(Boolean);
                return parts[parts.length - 1] || 'Imported';
            }

            document.getElementById('profiles-import-run')?.addEventListener('click', () => {
                void (async () => {
                    setImportStatus('Importing…');
                    const payload = buildImportPayload();
                    try {
                        const result = await window.electronAPI.importBrowserProfile?.(payload);
                        if (!result?.ok) {
                            setImportStatus(result?.error || 'Import failed', 'err');
                            return;
                        }
                        const stats = result.stats || {};
                        const warnText =
                            Array.isArray(result.warnings) && result.warnings.length > 0
                                ? ` ${result.warnings[0]}`
                                : '';
                        setImportStatus(
                            `Created “${result.profileName}” with ${stats.tabGroups || 0} tab groups, ${stats.pinnedTabs || 0} pinned tabs, ${stats.unpinnedTabs || 0} open tabs, ${stats.favorites || 0} favorites, ${stats.passwords || 0} passwords, ${stats.cards || 0} cards, ${stats.addresses || 0} addresses, ${stats.extensions || 0} extensions, ${stats.sitePermissions || 0} site permission rules, and ${stats.history || 0} history items.${warnText}`,
                            'ok'
                        );
                        profilesCustomImportPath = '';
                        await reloadSettingsForEditingProfile(result.profileId);
                        if (settingsEditingProfileId === result.profileId) {
                            window.__axisRefreshAllSettingsData?.();
                        }
                        try {
                            await window.electronAPI?.switchProfileInWindow?.(result.profileId);
                        } catch (_) {}
                        await refreshProfilesPane();
                    } catch (e) {
                        setImportStatus(String(e?.message || e), 'err');
                    }
                })();
            });

            window.electronAPI?.onProfilesUpdated?.(() => {
                void refreshProfilesPane();
                try {
                    const ctx = window.electronAPI?.getSettingsProfileBootstrap?.();
                    if (ctx) {
                        settingsEditingProfileId = ctx.profileId || settingsEditingProfileId;
                        renderSettingsProfileList(ctx.profiles || [], settingsEditingProfileId, ctx.incognitoProfile);
                        syncSettingsNavForProfile(settingsEditingProfileId);
                    }
                } catch (_) {}
            });

            async function reloadSettingsForEditingProfile(nextId) {
                if (!nextId || nextId === settingsEditingProfileId) return;
                const leavingIncognito = settingsEditingProfileId === 'incognito' && nextId !== 'incognito';
                const wrap = document.getElementById('settings-profile-switch');
                wrap?.classList.add('is-switching');
                try {
                    const res = await window.electronAPI?.setSettingsEditingProfile?.(nextId);
                    if (!res?.ok) return;
                    settingsEditingProfileId = res.profileId || nextId;
                    settings = (await window.electronAPI.getSettings()) || {};
                    shortcutOverrides = (await window.electronAPI.getShortcutOverrides()) || {};
                    if (typeof window.__axisApplyLoadedSettingsToForm === 'function') {
                        await window.__axisApplyLoadedSettingsToForm();
                    }
                    if (typeof hideVaultEditor === 'function') hideVaultEditor();
                    vaultEditorMode = null;
                    vaultToast?.('');
                    aiProviderRevealState?.clear?.();
                    profilesCurrentId = settingsEditingProfileId;
                    const ctx = window.electronAPI?.getSettingsProfileBootstrap?.() || { profiles: [] };
                    renderSettingsProfileList(
                        ctx.profiles || [],
                        settingsEditingProfileId,
                        ctx.incognitoProfile
                    );
                    syncSettingsNavForProfile(settingsEditingProfileId);
                    if (settingsEditingProfileId === 'incognito') {
                        switchSection(
                            isSettingsSectionAllowed(activeSection) ? activeSection : 'customization'
                        );
                    } else if (leavingIncognito || activeSection === 'incognito') {
                        switchSection('customization');
                    } else {
                        refreshSettingsSection(activeSection || 'customization');
                    }
                    closeSettingsProfileMenu();
                    try {
                        const u = new URL(location.href);
                        u.searchParams.set('profile', settingsEditingProfileId);
                        history.replaceState(null, '', u.pathname + u.search + location.hash);
                    } catch (_) {}
                } finally {
                    wrap?.classList.remove('is-switching');
                }
            }

            function formatScreenTimeMinutes(totalSec) {
                const sec = Math.max(0, Math.floor(Number(totalSec) || 0));
                if (sec < 60) return `${sec}s`;
                const m = Math.round(sec / 60);
                if (m < 60) return `${m}m`;
                const h = Math.floor(m / 60);
                const rm = m % 60;
                return rm ? `${h}h ${rm}m` : `${h}h`;
            }

            function formatScreenTimeLimitDuration(seconds) {
                const sec = Math.max(0, Math.floor(Number(seconds) || 0));
                if (sec < 60) return `${sec}s`;
                const m = Math.floor(sec / 60);
                if (m < 60) return `${m}m`;
                const h = Math.floor(m / 60);
                const rm = m % 60;
                return rm ? `${h}h ${rm}m` : `${h}h`;
            }

            async function renderScreenTimePane() {
                const enabledEl = document.getElementById('screen-time-enabled');
                const panel = document.getElementById('screen-time-panel');
                const limitsSection = document.getElementById('screen-time-limits-section');
                const offHint = document.getElementById('screen-time-off');
                const todayEl = document.getElementById('screen-time-today');
                const chartEl = document.getElementById('screen-time-chart');
                const topEl = document.getElementById('screen-time-top');
                const limitsList = document.getElementById('screen-time-limits-list');
                if (!enabledEl || !panel || !chartEl) return;
                const enabled = !!settings.screenTimeEnabled;
                enabledEl.checked = enabled;
                panel.hidden = !enabled;
                if (limitsSection) limitsSection.hidden = !enabled;
                if (offHint) offHint.hidden = enabled;
                if (!enabled) {
                    chartEl.innerHTML = '';
                    if (topEl) topEl.innerHTML = '';
                    if (limitsList) limitsList.innerHTML = '';
                    if (todayEl) todayEl.textContent = '0m';
                    return;
                }
                let stats = { days: [], hours: [], topDomains: [], todayTotal: 0, limits: {} };
                try {
                    stats = await window.electronAPI.getScreenTimeStats();
                } catch (_) {}
                if (stats.limits && typeof stats.limits === 'object') {
                    settings.screenTimeLimits = stats.limits;
                }
                if (stats.limitBaselines && typeof stats.limitBaselines === 'object') {
                    settings.screenTimeLimitBaselines = stats.limitBaselines;
                }
                const maxSec = 24 * 3600;
                const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
                const todayKey = (() => {
                    const d = new Date();
                    const y = d.getFullYear();
                    const m = String(d.getMonth() + 1).padStart(2, '0');
                    const day = String(d.getDate()).padStart(2, '0');
                    return `${y}-${m}-${day}`;
                })();
                const days = Array.isArray(stats.days) ? stats.days : [];
                if (!screenTimeSelectedDate || !days.some((d) => d.date === screenTimeSelectedDate)) {
                    screenTimeSelectedDate = todayKey;
                }
                const selectedDay =
                    days.find((d) => d.date === screenTimeSelectedDate) || days[days.length - 1] || null;
                const selectedTotal = selectedDay ? Number(selectedDay.total) || 0 : 0;
                if (todayEl) todayEl.textContent = formatScreenTimeMinutes(selectedTotal);
                const summaryLabel = document.getElementById('screen-time-summary-label');
                if (summaryLabel) {
                    if (screenTimeSelectedDate === todayKey) {
                        const todayTxt = AxisI18n.t('settings.screenTime.today');
                        summaryLabel.textContent =
                            todayTxt && todayTxt !== 'settings.screenTime.today' ? todayTxt : 'Today';
                    } else {
                        try {
                            const dt = new Date(`${screenTimeSelectedDate}T12:00:00`);
                            summaryLabel.textContent = dt.toLocaleDateString(undefined, {
                                weekday: 'short',
                                month: 'short',
                                day: 'numeric'
                            });
                        } catch (_) {
                            summaryLabel.textContent = screenTimeSelectedDate;
                        }
                    }
                }
                const chartIsLight =
                    document.documentElement.classList.contains('settings-light-tint') ||
                    !document.documentElement.classList.contains('axis-dark');
                chartEl.classList.toggle('screen-time-chart--light', chartIsLight);
                chartEl.innerHTML = days
                    .map((d) => {
                        const total = Number(d.total) || 0;
                        const barH = axisScreenTimeBarHeightPx(total, 72, maxSec);
                        const isToday = d.date === todayKey;
                        let label = '';
                        try {
                            const dt = new Date(`${d.date}T12:00:00`);
                            label = dayNames[dt.getDay()] || d.date.slice(5);
                        } catch (_) {
                            label = d.date?.slice(5) || '';
                        }
                        const tip = formatScreenTimeMinutes(total);
                        const isSelected = d.date === screenTimeSelectedDate;
                        return `<div class="screen-time-bar-col${isToday ? ' is-today' : ''}${isSelected ? ' is-selected' : ''}" data-screen-time-date="${escapeHtml(d.date)}" data-tip="${escapeHtml(tip)}"><div class="screen-time-bar-track"><div class="screen-time-bar" style="height:${barH}px"></div></div><span class="screen-time-bar-label">${label}</span></div>`;
                    })
                    .join('');
                if (!chartEl._axisScreenTimeChartBound) {
                    chartEl._axisScreenTimeChartBound = true;
                    chartEl.addEventListener('click', (e) => {
                        const col = e.target.closest('[data-screen-time-date]');
                        if (!col) return;
                        const date = col.getAttribute('data-screen-time-date');
                        if (!date || date === screenTimeSelectedDate) return;
                        screenTimeSelectedDate = date;
                        void renderScreenTimePane();
                    });
                    chartEl.addEventListener('keydown', (e) => {
                        if (e.key !== 'Enter' && e.key !== ' ') return;
                        const col = e.target.closest('[data-screen-time-date]');
                        if (!col) return;
                        e.preventDefault();
                        const date = col.getAttribute('data-screen-time-date');
                        if (!date || date === screenTimeSelectedDate) return;
                        screenTimeSelectedDate = date;
                        void renderScreenTimePane();
                    });
                }
                const tops = Array.isArray(selectedDay?.topDomains)
                    ? selectedDay.topDomains
                    : Array.isArray(stats.topDomains)
                      ? stats.topDomains
                      : [];
                const topSitesLabel = (() => {
                    const v = AxisI18n.t('settings.screenTime.usage');
                    return v && v !== 'settings.screenTime.usage' ? v : 'Usage';
                })();
                const emptyDayLabel =
                    screenTimeSelectedDate === todayKey
                        ? (() => {
                              const v = AxisI18n.t('settings.screenTime.empty');
                              return v && v !== 'settings.screenTime.empty' ? v : 'No sites yet today';
                          })()
                        : (() => {
                              const v = AxisI18n.t('settings.screenTime.emptyDay');
                              return v && v !== 'settings.screenTime.emptyDay'
                                  ? v
                                  : 'No sites recorded this day';
                          })();
                if (topEl) {
                    topEl.innerHTML = tops.length
                        ? `<div class="screen-time-top-heading">${escapeHtml(topSitesLabel)}</div>${tops
                              .map(
                                  (row) =>
                                      `<div class="screen-time-top-row"><span class="screen-time-top-domain">${escapeHtml(row.domain)}</span><span class="screen-time-top-time">${formatScreenTimeMinutes(row.total)}</span></div>`
                              )
                              .join('')}`
                        : `<div class="screen-time-top-heading">${escapeHtml(topSitesLabel)}</div><div class="screen-time-top-row"><span class="screen-time-top-domain">${escapeHtml(emptyDayLabel)}</span></div>`;
                }
                const limits = settings.screenTimeLimits && typeof settings.screenTimeLimits === 'object'
                    ? settings.screenTimeLimits
                    : {};
                const baselines =
                    settings.screenTimeLimitBaselines && typeof settings.screenTimeLimitBaselines === 'object'
                        ? settings.screenTimeLimitBaselines
                        : {};
                const usage = stats.domainUsage && typeof stats.domainUsage === 'object' ? stats.domainUsage : {};
                const limitRows = Object.keys(limits).sort((a, b) => a.localeCompare(b));
                if (limitsList) {
                    const emptyLabel =
                        AxisI18n.t('settings.screenTime.limitEmpty') ||
                        AxisI18n.t('settings.screenTime.limitsEmpty') ||
                        'No site limits yet';
                    const removeLabel = AxisI18n.t('common.remove') || 'Remove';
                    const todayLabel = AxisI18n.t('settings.screenTime.today') || 'Today';
                    limitsList.innerHTML = limitRows.length
                        ? limitRows
                              .map((domain) => {
                                  const capSec = limits[domain];
                                  const rawUsed = Number(usage[domain]) || 0;
                                  const baseline = Number(baselines[domain]) || 0;
                                  const usedSec = Math.max(0, rawUsed - baseline);
                                  const usedLabel = formatScreenTimeMinutes(usedSec);
                                  const capLabel = formatScreenTimeLimitDuration(capSec);
                                  const over = usedSec >= capSec;
                                  return `<div class="row screen-time-limit-row"><div class="row-label"><div class="row-title">${escapeHtml(domain)}</div><div class="row-sub${over ? ' is-over' : ''}">${escapeHtml(usedLabel)} / ${escapeHtml(capLabel)} · ${escapeHtml(todayLabel)}</div></div><div class="row-controls"><button type="button" class="destructive" data-remove-limit="${escapeHtml(domain)}">${escapeHtml(removeLabel)}</button></div></div>`;
                              })
                              .join('')
                        : `<div class="screen-time-limits-empty">${escapeHtml(emptyLabel)}</div>`;
                    limitsList.querySelectorAll('[data-remove-limit]').forEach((btn) => {
                        btn.addEventListener('click', async () => {
                            const domain = btn.getAttribute('data-remove-limit');
                            if (!domain) return;
                            const next = { ...(settings.screenTimeLimits || {}) };
                            delete next[domain];
                            settings.screenTimeLimits = next;
                            const nextBaselines = { ...(settings.screenTimeLimitBaselines || {}) };
                            delete nextBaselines[domain];
                            settings.screenTimeLimitBaselines = nextBaselines;
                            await saveSetting('screenTimeLimits', next, false);
                            await saveSetting('screenTimeLimitBaselines', nextBaselines, false);
                            void renderScreenTimePane();
                        });
                    });
                }
            }

            let aboutWired = false;
            let aboutUpdateReady = false;

            function fillAboutCopy(info) {
                const versionRow = document.getElementById('about-version-row');
                const engineEl = document.getElementById('about-engine');
                const chromiumEl = document.getElementById('about-chromium');
                const versionText = info?.version ? String(info.version) : '';
                if (versionRow) versionRow.textContent = versionText || '—';
                if (engineEl) engineEl.textContent = info?.electron ? String(info.electron) : '—';
                if (chromiumEl) {
                    const chrome = info?.chrome ? String(info.chrome).split('.')[0] : '';
                    chromiumEl.textContent = chrome || '—';
                }
                return versionText;
            }

            function paintAboutStatus(status, info) {
                const checkBtn = document.getElementById('about-check');
                fillAboutCopy(info);
                const updateReady = !!(status?.available && !status?.preview && status?.version);
                aboutUpdateReady = updateReady;
                if (checkBtn) {
                    if (updateReady) {
                        checkBtn.textContent = t('settings.about.installVersion', {
                            ver: String(status.version || '')
                        });
                    } else if (status?.status === 'checking') checkBtn.textContent = t('settings.about.checking');
                    else if (status?.status === 'installing') checkBtn.textContent = t('settings.about.restarting');
                    else checkBtn.textContent = t('settings.about.check');
                }
                const lastEl = document.getElementById('about-last-check');
                if (lastEl) {
                    const when = Number(status?.lastChecked);
                    lastEl.textContent = Number.isFinite(when) && when > 0
                        ? new Date(when).toLocaleString()
                        : t('settings.about.notYet');
                }
                const autoEl = document.getElementById('about-auto-updates');
                if (autoEl && document.activeElement !== autoEl) {
                    autoEl.checked = status?.automatic !== false;
                }
            }

            async function refreshAboutPane() {
                const checkBtn = document.getElementById('about-check');
                let info = null;
                let status = null;
                try { info = await window.electronAPI?.getAboutInfo?.(); } catch (_) {}
                try { status = await window.electronAPI?.getUpdateStatus?.(); } catch (_) {}
                paintAboutStatus(status, info);
                if (!aboutWired) {
                    aboutWired = true;
                    checkBtn?.addEventListener('click', async () => {
                        if (aboutUpdateReady) {
                            if (checkBtn) checkBtn.textContent = t('settings.about.restarting');
                            let result = null;
                            try { result = await window.electronAPI?.restartToUpdate?.(); } catch (_) {}
                            if (result && result.ok === false) {
                                if (checkBtn) checkBtn.textContent = t('settings.about.installFailed');
                            }
                            return;
                        }
                        if (checkBtn) checkBtn.textContent = t('settings.about.checking');
                        try { await window.electronAPI?.checkForUpdates?.(); } catch (_) {}
                        await refreshAboutPane();
                    });
                    document.querySelectorAll('[data-about-link]').forEach((btn) => {
                        btn.addEventListener('click', () => {
                            const url = btn.getAttribute('data-about-link');
                            if (!url) return;
                            const open = window.electronAPI?.openUrlInBrowser || window.electronAPI?.openExternalUrl;
                            if (typeof open === 'function') void open(url);
                        });
                    });
                    document.querySelectorAll('[data-about-section]').forEach((btn) => {
                        btn.addEventListener('click', () => {
                            const section = btn.getAttribute('data-about-section');
                            document.querySelector(`.sidebar-item[data-section="${section}"]`)?.click();
                        });
                    });
                    document.getElementById('about-auto-updates')?.addEventListener('change', (e) => {
                        void window.electronAPI?.setAutomaticUpdateChecks?.(!!e.target.checked);
                    });
                    try {
                        window.electronAPI?.onAxisUpdateStatus?.((payload) => {
                            if (document.getElementById('about-pane')?.classList.contains('active')) {
                                paintAboutStatus(payload, info);
                            }
                        });
                    } catch (_) {}
                }
            }

            const refreshSettingsSectionInternal = (section) => {
                if (section === 'screentime') void renderScreenTimePane();
                else if (section === 'history') void populateHistory();
                else if (section === 'extensions') void loadExtensions();
                else if (section === 'permissions') void loadSitePermissionOverrides();
                else if (section === 'cookies') void loadCookieSites();
                else if (section === 'vault') void refreshVaultPane();
                else if (section === 'profiles') void refreshProfilesPane();
                else if (section === 'shortcuts') {
                    void reloadShortcutState().then(() => renderShortcuts());
                }                 else if (section === 'gestures') {
                    syncGesturesSettingsUi();
                } else if (section === 'about') {
                    void refreshAboutPane();
                }
            };
            window.__axisRefreshAllSettingsData = () => {
                void refreshStoreBackedSettingsFields();
                void populateHistory();
                void loadExtensions();
                void loadSitePermissionOverrides();
                void refreshVaultPane();
                void refreshProfilesPane();
                void renderScreenTimePane();
                void reloadShortcutState().then(() => renderShortcuts());
            };

            const refreshSettingsSection = (section) => {
                // Always re-fetch list data when opening a section so History, Vault,
                // Extensions, etc. stay current without closing Settings.
                refreshSettingsSectionInternal(section);
            };

            switchSection = (section) => {
                baseSwitchSection(section);
                if (!suppressSectionRefresh) {
                    scheduleSettingsStoreRefresh(40);
                    refreshSettingsSection(section);
                }
            };
            window.__axisSwitchSettingsSection = switchSection;

            window.electronAPI?.onSettingsEditingProfileChanged?.((data) => {
                const id = data?.profileId;
                if (id && id !== settingsEditingProfileId) void reloadSettingsForEditingProfile(id);
            });

            if (settingsEditingProfileId === 'incognito') {
                await applyLoadedSettingsToForm();
            }

            applyBootstrapLightTint();
            _settingsReadyAt = Date.now();

            try {
                setupCustomGesturesDelegation();
                if (typeof beginCustomGestureDraft === 'function') {
                    window.__axisBeginCustomGestureDraft = beginCustomGestureDraft;
                }
                void reloadGestureState().then(() => renderCustomGesturesSection());
            } catch (err) {
                console.error('Custom gestures init failed', err);
            }

            settingsDynamicI18nReady = true;
            requestAnimationFrame(() => {
                refreshSettingsSection(activeSection || 'customization');
            });
        })();
    
