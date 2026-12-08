        /** Match main browser shell: 0 = least see-through, 100 = most. Same curve as `getShellChromeStyle`. */
        function axisApplyNativeWindowChromeTransparency(_n, isLightTint) {
            const root = document.documentElement;
            if (!root.classList.contains('settings-native-window')) return;
            root.classList.remove('settings-opaque-shell');
            if (isLightTint) {
                root.style.setProperty('--settings-text', '#141414');
                root.style.setProperty('--settings-muted', '#4a4a4f');
                root.style.setProperty('--settings-native-sidebar-bg', 'rgba(255, 255, 255, 0.94)');
                root.style.setProperty('--settings-native-card-bg', '#ffffff');
                root.style.setProperty('--settings-native-search-bg', '#ffffff');
            } else {
                /* Light mode pinned these inline; clear them so dark text/title/profile colours return. */
                root.style.removeProperty('--settings-text');
                root.style.removeProperty('--settings-muted');
                root.style.setProperty('--settings-native-sidebar-bg', 'rgba(22, 22, 24, 0.46)');
                root.style.setProperty('--settings-native-card-bg', 'rgba(28, 28, 30, 0.42)');
                root.style.setProperty('--settings-native-search-bg', 'rgba(255, 255, 255, 0.08)');
            }
            root.style.setProperty('--settings-native-sidebar-blur', '40px');
            root.style.setProperty('--settings-native-card-blur', '28px');
            root.style.setProperty('--settings-native-search-blur', '16px');
            root.style.setProperty('--settings-native-sidebar-sat', '180%');
            root.style.setProperty('--settings-native-card-sat', '160%');
            root.style.setProperty('--settings-native-card-shadow', 'none');
        }

        // Settings always renders in dark chrome. `uiTheme` in General only affects the main browser.
        (function applyInitialAxisTheme() {
            try {
                if (new URLSearchParams(location.search).get('embedded') === '1') {
                    document.documentElement.classList.add('settings-embedded');
                    document.documentElement.classList.remove('settings-native-window');
                } else {
                    document.documentElement.classList.add('settings-native-window');
                }
            } catch (_) {}
            const setFromValue = () => {
                let uiTheme = 'dark';
                let boot = null;
                try {
                    boot = window.electronAPI?.getSettingsWindowBootstrap?.();
                    if (boot?.effectiveUiTheme === 'light') uiTheme = 'light';
                    else if (boot?.effectiveUiTheme === 'dark') uiTheme = 'dark';
                    else if (boot?.uiTheme === 'light') uiTheme = 'light';
                } catch (_) {}
                const isLight = uiTheme === 'light';
                document.documentElement.classList.toggle('axis-dark', !isLight);
                document.documentElement.classList.toggle('settings-light-tint', isLight);
                try {
                    if (!document.documentElement.classList.contains('settings-embedded')) {
                        const wclRaw = Number(boot?.windowChromeLight);
                        const wcl = Number.isFinite(wclRaw) ? wclRaw : 50;
                        axisApplyNativeWindowChromeTransparency(wcl, isLight);
                    }
                } catch (_) {}
                try {
                    const shellPlatform = window.electronAPI?.platform;
                    if (shellPlatform === 'darwin') {
                        document.documentElement.classList.add('macos');
                    } else if (shellPlatform === 'win32') {
                        document.documentElement.classList.add('win32', 'platform-win32');
                        document.documentElement.style.setProperty('--axis-win-titlebar-height', '48px');
                        document.documentElement.style.setProperty('--axis-win-caption-inset', '152px');
                    } else if (shellPlatform === 'linux') {
                        document.documentElement.classList.add('linux', 'platform-linux');
                    }
                } catch (_) {}
                try {
                    document.documentElement.style.colorScheme = isLight ? 'light' : 'dark';
                    const meta = document.getElementById('axis-settings-color-scheme');
                    if (meta) {
                        meta.setAttribute('content', isLight ? 'light' : 'dark');
                    }
                } catch (_) {}
            };

            setFromValue();
        })();
    
