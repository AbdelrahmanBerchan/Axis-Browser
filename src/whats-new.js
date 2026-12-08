'use strict';

(function () {
    function tr(key) {
        try {
            return window.AxisI18n?.t?.(key) || key;
        } catch (_) {
            return key;
        }
    }

    function applyThemeFromBootstrap() {
        let theme = 'dark';
        try {
            const boot = window.electronAPI?.getSettingsWindowBootstrap?.();
            if (boot && typeof boot.uiTheme === 'string') theme = boot.uiTheme;
        } catch (_) {}
        try {
            const lang = window.electronAPI?.getUiLanguageSync?.();
            if (lang && window.AxisI18n) {
                void Promise.resolve(window.AxisI18n.ensureLocale?.(lang)).then(() => {
                    window.AxisI18n.setLocale(lang);
                    window.AxisI18n.applyToDom(document);
                });
            }
        } catch (_) {}
        document.documentElement.classList.toggle('axis-dark', theme !== 'light');
        const schemeMeta = document.getElementById('axis-whatsnew-color-scheme');
        if (schemeMeta) schemeMeta.setAttribute('content', theme === 'light' ? 'light' : 'dark');
    }

    function simpleMarkdownToHtml(md) {
        const lines = String(md || '').split('\n');
        const out = [];
        let inList = false;
        const closeList = () => {
            if (inList) {
                out.push('</ul>');
                inList = false;
            }
        };
        for (const raw of lines) {
            const line = raw.replace(/\r$/, '');
            if (/^##\s+/.test(line)) {
                closeList();
                out.push('<h2>' + escapeHtml(line.replace(/^##\s+/, '')) + '</h2>');
                continue;
            }
            if (/^###\s+/.test(line)) {
                closeList();
                out.push('<h3>' + escapeHtml(line.replace(/^###\s+/, '')) + '</h3>');
                continue;
            }
            if (/^-\s+/.test(line)) {
                if (!inList) {
                    out.push('<ul>');
                    inList = true;
                }
                out.push('<li>' + escapeHtml(line.replace(/^-\s+/, '')) + '</li>');
                continue;
            }
            closeList();
            if (!line.trim()) {
                out.push('<br>');
            } else {
                out.push(escapeHtml(line) + '<br>');
            }
        }
        closeList();
        return out.join('\n');
    }

    function escapeHtml(s) {
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    async function loadChangelog() {
        const body = document.getElementById('whats-new-body');
        if (!body) return;
        let text = '';
        try {
            text = String((await window.electronAPI?.readChangelogMarkdown?.()) || '').trim();
        } catch (_) {}
        if (!text) {
            try {
                const url = new URL('../changelog.md', window.location.href).href;
                const res = await fetch(url, { cache: 'no-cache' });
                if (res.ok) text = String(await res.text()).trim();
            } catch (_) {}
        }
        body.classList.remove('whats-new-loading');
        body.removeAttribute('aria-busy');
        if (text) {
            body.innerHTML = simpleMarkdownToHtml(text);
        } else {
            body.textContent = tr('whatsNew.loadError');
        }
    }

    applyThemeFromBootstrap();
    void loadChangelog();
})();
