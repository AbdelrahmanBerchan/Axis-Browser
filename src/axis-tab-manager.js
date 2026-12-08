'use strict';

const { WebContentsView, session } = require('electron');

/**
 * One WebContentsView per tab, owned by the main process.
 * The shell only draws chrome. The page is this view, positioned over the
 * empty viewport (below the address bar / beside the tab strip).
 * Inactive tabs stay loaded and are removed from the window so they are not composited.
 */
class TabManager {
  constructor() {
    this.tabs = new Map();
    this.byContentsId = new Map();
    this._creating = null;
    this._boundWindows = new WeakSet();
  }

  _key(win, tabId) {
    const hostId = win && win.webContents ? win.webContents.id : 0;
    return `${hostId}:${String(tabId)}`;
  }

  claimCreating(contents) {
    if (!this._creating || !contents) return false;
    contents.__axisTabGuest = true;
    contents.__axisShellWebContents = this._creating.win.webContents;
    contents.__axisTabId = String(this._creating.tabId);
    return true;
  }

  recordForContents(contents) {
    if (!contents || contents.isDestroyed?.()) return null;
    return this.byContentsId.get(contents.id) || null;
  }

  _host(event) {
    const { BrowserWindow } = require('electron');
    const contents = event && event.sender;
    if (!contents || contents.isDestroyed?.()) return null;
    const win = BrowserWindow.fromWebContents(contents);
    if (!win || win.isDestroyed()) return null;
    return win;
  }

  _record(win, tabId) {
    if (!win || tabId == null || tabId === '') return null;
    return this.tabs.get(this._key(win, tabId)) || null;
  }

  _prefs(raw) {
    const prefs = {
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      sandbox: false,
      webSecurity: true,
      spellcheck: true,
      backgroundThrottling: true,
      javascript: true,
      webviewTag: false
    };
    for (const part of String(raw || '').split(',')) {
      const bits = part.split('=');
      const key = (bits[0] || '').trim();
      const value = (bits[1] || '').trim().toLowerCase();
      const on = value === 'yes' || value === 'true' || value === '1';
      const off = value === 'no' || value === 'false' || value === '0';
      if (key === 'sandbox') prefs.sandbox = on;
      if (key === 'webSecurity') prefs.webSecurity = !off;
      if (key === 'spellcheck') prefs.spellcheck = !off;
      if (key === 'backgroundThrottling') prefs.backgroundThrottling = !off;
      if (key === 'javascript') prefs.javascript = !off;
    }
    return prefs;
  }

  _bindWindow(win) {
    if (!win || this._boundWindows.has(win)) return;
    this._boundWindows.add(win);
    const relayout = () => this.relayout(win);
    win.on('resize', relayout);
    win.on('resized', relayout);
    win.on('enter-full-screen', relayout);
    win.on('leave-full-screen', relayout);
  }

  /** Reapply the last viewport rect. The shell measures the real box under the toolbar. */
  relayout(win) {
    if (!win || win.isDestroyed() || win.__axisGuestOverlay) return;
    for (const rec of this.tabs.values()) {
      if (rec.win !== win || !rec.attached || !rec.bounds) continue;
      try { rec.view.setBounds(rec.bounds); } catch (_) {}
    }
  }

  _emit(rec, eventName, fields) {
    if (!rec || !rec.win || rec.win.isDestroyed()) return;
    const payload = Object.assign(
      {
        tabId: rec.tabId,
        event: eventName,
        url: rec.url || '',
        title: rec.title || '',
        favicon: rec.favicon || '',
        canGoBack: !!rec.canGoBack,
        canGoForward: !!rec.canGoForward,
        loading: !!rec.loading,
        audible: !!rec.audible
      },
      fields || {}
    );
    try { rec.win.webContents.send('axis-guest-event', payload); } catch (_) {}
  }

  _rememberNav(rec) {
    const wc = rec.view && rec.view.webContents;
    if (!wc || wc.isDestroyed()) return;
    try { rec.url = wc.getURL() || rec.url || ''; } catch (_) {}
    try { rec.title = wc.getTitle() || rec.title || ''; } catch (_) {}
    try {
      const nav = wc.navigationHistory;
      rec.canGoBack = nav ? !!nav.canGoBack() : !!wc.canGoBack();
      rec.canGoForward = nav ? !!nav.canGoForward() : !!wc.canGoForward();
    } catch (_) {}
    try { rec.loading = !!wc.isLoading(); } catch (_) {}
    try { rec.audible = !!wc.isCurrentlyAudible(); } catch (_) {}
  }

  _hook(rec) {
    const wc = rec.view.webContents;
    const emit = (name, fields) => {
      this._rememberNav(rec);
      this._emit(rec, name, fields);
    };
    wc.on('did-start-loading', () => emit('did-start-loading'));
    wc.on('did-stop-loading', () => emit('did-stop-loading'));
    wc.on('dom-ready', () => emit('dom-ready'));
    wc.on('did-finish-load', () => emit('did-finish-load'));
    wc.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
      emit('did-start-navigation', { url: url || '', isInPlace: !!isInPlace, isMainFrame: isMainFrame !== false });
    });
    wc.on('did-navigate', (_event, url) => {
      rec.url = url || rec.url;
      emit('did-navigate', { url: rec.url });
    });
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame !== false && url) rec.url = url;
      emit('did-navigate-in-page', { url: url || '', isMainFrame: isMainFrame !== false });
    });
    wc.on('will-navigate', (event, url) => {
      const next = String(url || '');
      const mainFrame = true;
      let blocked = '';
      if (mainFrame && next.startsWith('chrome-extension://')) blocked = 'extension';
      else if (
        mainFrame &&
        /^file:/i.test(next) &&
        /^https?:/i.test(rec.url || '') &&
        !rec.allowFileNav
      ) blocked = 'file';
      else if (
        mainFrame &&
        rec.httpsOnly &&
        this._isPublicHttp(next) &&
        rec.allowHttpOnce !== next
      ) blocked = 'https';
      if (rec.allowFileNav && /^file:/i.test(next)) rec.allowFileNav = false;
      if (rec.allowHttpOnce && rec.allowHttpOnce === next) rec.allowHttpOnce = '';
      if (blocked) {
        try { event.preventDefault(); } catch (_) {}
      }
      this._emit(rec, 'will-navigate', { url: next, isMainFrame: true, blocked });
    });
    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      emit('did-fail-load', {
        errorCode: Number(errorCode) || 0,
        errorDescription: String(errorDescription || ''),
        validatedURL: String(validatedURL || ''),
        isMainFrame: isMainFrame !== false
      });
    });
    wc.on('page-title-updated', (_event, title) => {
      rec.title = String(title || '');
      emit('page-title-updated', { title: rec.title });
    });
    wc.on('page-favicon-updated', (_event, favicons) => {
      const list = Array.isArray(favicons) ? favicons.map((item) => String(item || '')).filter(Boolean) : [];
      rec.favicon = list[0] || rec.favicon || '';
      emit('page-favicon-updated', { favicons: list });
    });
    wc.on('load-commit', (_event, url, isMainFrame) => {
      emit('load-commit', { url: String(url || ''), isMainFrame: !!isMainFrame });
    });
    wc.on('update-target-url', (_event, url) => {
      this._emit(rec, 'update-target-url', { url: String(url || '') });
    });
    wc.on('context-menu', (_event, params) => {
      const ps = params || {};
      this._emit(rec, 'context-menu', {
        params: {
          x: Number(ps.x) || 0,
          y: Number(ps.y) || 0,
          selectionText: String(ps.selectionText || ''),
          linkURL: String(ps.linkURL || ''),
          srcURL: String(ps.srcURL || ''),
          mediaType: String(ps.mediaType || 'none'),
          isEditable: !!ps.isEditable,
          misspelledWord: String(ps.misspelledWord || ''),
          dictionarySuggestions: Array.isArray(ps.dictionarySuggestions) ? ps.dictionarySuggestions.slice(0, 8) : [],
          editFlags: {
            canCut: !!ps.editFlags?.canCut,
            canCopy: !!ps.editFlags?.canCopy,
            canPaste: !!ps.editFlags?.canPaste,
            canSelectAll: !!ps.editFlags?.canSelectAll
          }
        }
      });
    });
    wc.on('console-message', (details, level, message, line, sourceId) => {
      const text = (details && details.message) || message || '';
      this._emit(rec, 'console-message', {
        message: String(text),
        level: Number((details && details.level) ?? level) || 0,
        line: Number((details && details.lineNumber) ?? line) || 0,
        sourceId: String((details && details.sourceId) || sourceId || '')
      });
    });
    wc.on('enter-html-full-screen', () => this._emit(rec, 'enter-html-full-screen'));
    wc.on('leave-html-full-screen', () => this._emit(rec, 'leave-html-full-screen'));
    wc.on('focus', () => this._emit(rec, 'focus'));
    wc.on('audio-state-changed', () => {
      try { rec.audible = !!wc.isCurrentlyAudible(); } catch (_) {}
      this._emit(rec, 'wc', { channel: 'audio-state-changed', args: [] });
    });
    wc.on('did-change-load-progress', (_event, progress) => {
      this._emit(rec, 'wc', { channel: 'did-change-load-progress', args: [null, Number(progress) || 0] });
    });
    wc.once('destroyed', () => {
      this._emit(rec, 'destroyed');
      this.byContentsId.delete(wc.id);
      this.tabs.delete(rec.key);
    });
  }

  _isPublicHttp(url) {
    try {
      const parsed = new URL(String(url || ''));
      if (parsed.protocol !== 'http:') return false;
      const host = parsed.hostname.toLowerCase();
      if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  create(win, payload) {
    const tabId = payload && payload.tabId != null ? String(payload.tabId) : '';
    if (!win || win.isDestroyed() || !tabId) return { webContentsId: 0 };
    const key = this._key(win, tabId);
    const existing = this.tabs.get(key);
    if (existing && existing.view && !existing.view.webContents.isDestroyed()) {
      return { webContentsId: existing.view.webContents.id };
    }
    const partition = String((payload && payload.partition) || 'persist:main');
    const prefs = this._prefs(payload && payload.webPreferences);
    const preload = String((payload && payload.preload) || '');
    if (preload) prefs.preload = preload;
    let guestSession = null;
    try { guestSession = session.fromPartition(partition); } catch (_) { guestSession = null; }
    if (guestSession) prefs.session = guestSession;
    this._creating = { win, tabId };
    let view;
    try {
      view = new WebContentsView({ webPreferences: prefs });
    } finally {
      this._creating = null;
    }
    try { view.setBackgroundColor('#18181A'); } catch (_) {}
    const rec = {
      key,
      tabId,
      win,
      view,
      url: '',
      title: '',
      favicon: '',
      partition,
      bounds: null,
      attached: false,
      resumeAfterOverlay: false,
      loading: false,
      audible: false,
      canGoBack: false,
      canGoForward: false,
      muted: false,
      zoom: 1,
      httpsOnly: !!win.__axisHttpsOnly,
      allowFileNav: false,
      allowHttpOnce: ''
    };
    this.tabs.set(key, rec);
    this.byContentsId.set(view.webContents.id, rec);
    view.webContents.__axisTabGuest = true;
    view.webContents.__axisShellWebContents = win.webContents;
    view.webContents.__axisTabId = tabId;
    this._hook(rec);
    this._bindWindow(win);
    return { webContentsId: view.webContents.id };
  }

  closeByContentsId(webContentsId) {
    const rec = this.byContentsId.get(Number(webContentsId) || 0);
    if (!rec) return false;
    return this._destroy(rec);
  }

  close(win, tabId) {
    const rec = this._record(win, tabId);
    if (!rec) return false;
    return this._destroy(rec);
  }

  _destroy(rec) {
    if (!rec || rec.closed) return false;
    rec.closed = true;
    this.tabs.delete(rec.key);
    const wc = rec.view && rec.view.webContents;
    const id = wc && !wc.isDestroyed() ? wc.id : 0;
    if (id) this.byContentsId.delete(id);
    try {
      if (rec.win && !rec.win.isDestroyed()) rec.win.contentView.removeChildView(rec.view);
    } catch (_) {}
    rec.attached = false;
    try {
      if (wc && !wc.isDestroyed()) wc.close();
    } catch (_) {}
    return true;
  }

  _wc(rec) {
    const wc = rec && rec.view && rec.view.webContents;
    if (!wc || wc.isDestroyed()) return null;
    return wc;
  }

  setPresence(rec, parked, frame) {
    if (!rec || !rec.win || rec.win.isDestroyed()) return false;
    const wc = this._wc(rec);
    if (!wc) return false;
    try { wc.setBackgroundThrottling(!!parked); } catch (_) {}
    try {
      if (typeof wc.setFrameRate === 'function') {
        wc.setFrameRate(parked ? 1 : (process.platform === 'darwin' ? 120 : 60));
      }
    } catch (_) {}
    const root = rec.win.contentView;
    if (parked || rec.win.__axisGuestOverlay) {
      if (rec.attached && rec.win.__axisGuestOverlay) rec.resumeAfterOverlay = true;
      try { root.removeChildView(rec.view); } catch (_) {}
      rec.attached = false;
      return true;
    }
    const box = frame && Number(frame.width) >= 40 && Number(frame.height) >= 40 ? {
      x: Math.round(Number(frame.x) || 0),
      y: Math.round(Number(frame.y) || 0),
      width: Math.round(Number(frame.width)),
      height: Math.round(Number(frame.height))
    } : rec.bounds;
    if (!box) return true;
    rec.bounds = box;
    try { root.addChildView(rec.view); } catch (_) {}
    rec.attached = true;
    rec.resumeAfterOverlay = false;
    try { rec.view.setBounds(box); } catch (_) {}
    return true;
  }

  setOverlay(win, open) {
    if (!win || win.isDestroyed()) return false;
    win.__axisGuestOverlay = !!open;
    if (open) {
      for (const rec of this.tabs.values()) {
        if (rec.win !== win || !rec.attached) continue;
        rec.resumeAfterOverlay = true;
        try { win.contentView.removeChildView(rec.view); } catch (_) {}
        rec.attached = false;
      }
      return true;
    }
    for (const rec of this.tabs.values()) {
      if (rec.win !== win || !rec.resumeAfterOverlay || !rec.bounds) continue;
      rec.resumeAfterOverlay = false;
      this.setPresence(rec, false, rec.bounds);
    }
    return true;
  }

  stateOf(rec) {
    if (!rec) return null;
    this._rememberNav(rec);
    const wc = this._wc(rec);
    return {
      webContentsId: wc ? wc.id : 0,
      url: rec.url || '',
      title: rec.title || '',
      favicon: rec.favicon || '',
      loading: !!rec.loading,
      audible: !!rec.audible,
      canGoBack: !!rec.canGoBack,
      canGoForward: !!rec.canGoForward,
      muted: !!rec.muted,
      zoom: Number(rec.zoom) || 1
    };
  }

  sync(event, method, payload) {
    const win = this._host(event);
    if (!win) return null;
    const body = payload || {};
    if (method === 'policy') {
      win.__axisHttpsOnly = !!body.httpsOnly;
      for (const rec of this.tabs.values()) {
        if (rec.win === win) rec.httpsOnly = !!body.httpsOnly;
      }
      return true;
    }
    if (method === 'overlay') {
      return this.setOverlay(win, !!body.open);
    }
    if (method === 'create') return this.create(win, body);
    const rec = body.webContentsId
      ? this.recordForContents({ id: Number(body.webContentsId), isDestroyed: () => false })
      : this._record(win, body.tabId);
    const owned = rec && rec.win === win ? rec : null;
    if (method === 'close') return owned ? this._destroy(owned) : false;
    if (!owned && method !== 'state') return null;
    const wc = this._wc(owned);
    if (method === 'state') return this.stateOf(owned);
    if (!wc) return null;
    try {
      if (method === 'loadURL') {
        const url = String(body.url || '');
        if (!url) return false;
        void wc.loadURL(url).catch(() => {});
        return true;
      }
      if (method === 'goBack') {
        if (wc.navigationHistory) wc.navigationHistory.goBack();
        else wc.goBack();
        return true;
      }
      if (method === 'goForward') {
        if (wc.navigationHistory) wc.navigationHistory.goForward();
        else wc.goForward();
        return true;
      }
      if (method === 'reload') {
        if (body.ignoreCache) wc.reloadIgnoringCache();
        else wc.reload();
        return true;
      }
      if (method === 'stop') {
        wc.stop();
        return true;
      }
      if (method === 'presence') {
        return this.setPresence(owned, !!body.parked, body.frame || null);
      }
      if (method === 'allowFile') {
        owned.allowFileNav = !!body.allow;
        return true;
      }
      if (method === 'allowHttp') {
        owned.allowHttpOnce = String(body.url || '');
        return true;
      }
      if (method === 'send') {
        wc.send(String(body.channel || ''), ...(Array.isArray(body.args) ? body.args : []));
        return true;
      }
      if (method === 'setAudioMuted') {
        owned.muted = !!body.muted;
        wc.setAudioMuted(!!body.muted);
        return true;
      }
      if (method === 'setZoomFactor') {
        const z = Number(body.zoom);
        if (!Number.isFinite(z)) return false;
        owned.zoom = z;
        wc.setZoomFactor(z);
        return true;
      }
      if (method === 'setThrottling') {
        wc.setBackgroundThrottling(!!body.allowed);
        return true;
      }
      if (method === 'focus') {
        wc.focus();
        return true;
      }
    } catch (_) {
      return false;
    }
    return null;
  }

  async call(event, method, payload) {
    const win = this._host(event);
    if (!win) return null;
    const body = payload || {};
    const rec = body.webContentsId
      ? this.byContentsId.get(Number(body.webContentsId) || 0)
      : this._record(win, body.tabId);
    if (!rec || rec.win !== win) return null;
    const wc = this._wc(rec);
    if (!wc) return null;
    if (method === 'executeJavaScript') {
      return wc.executeJavaScript(String(body.code || ''), !!body.userGesture);
    }
    if (method === 'insertCSS') return wc.insertCSS(String(body.css || ''));
    if (method === 'removeInsertedCSS') {
      await wc.removeInsertedCSS(String(body.key || ''));
      return true;
    }
    if (method === 'print') {
      wc.print(body.options && typeof body.options === 'object' ? body.options : {});
      return true;
    }
    if (method === 'openDevTools') {
      wc.openDevTools({ mode: 'undocked' });
      return true;
    }
    if (method === 'closeDevTools') {
      wc.closeDevTools();
      return true;
    }
    if (method === 'isDevToolsOpened') return !!wc.isDevToolsOpened();
    if (method === 'inspectElement') {
      wc.inspectElement(Math.round(Number(body.x) || 0), Math.round(Number(body.y) || 0));
      return true;
    }
    if (method === 'findInPage') return wc.findInPage(String(body.text || ''), body.options || {});
    if (method === 'stopFindInPage') {
      wc.stopFindInPage(body.action || 'clearSelection');
      return true;
    }
    if (method === 'downloadURL') {
      wc.downloadURL(String(body.url || ''));
      return true;
    }
    if (method === 'capturePage') {
      const image = await wc.capturePage();
      return image && image.toDataURL ? image.toDataURL() : '';
    }
    return null;
  }

  forwardToShell(contents, channel, args) {
    const rec = this.recordForContents(contents);
    if (!rec) return false;
    this._emit(rec, 'ipc-message', {
      channel: String(channel || ''),
      args: Array.isArray(args) ? args : []
    });
    return true;
  }
}

module.exports = { TabManager };
