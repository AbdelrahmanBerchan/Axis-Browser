'use strict';

/**
 * Layout slot for a tab. Not a <webview>.
 * Page pixels belong to the main-process WebContentsView.
 * This element only reports the viewport and forwards the old guest calls over IPC.
 */
(function () {
  const slots = new Map();

  function api() {
    return window.electronAPI || null;
  }

  class AxisGuestSlot extends HTMLElement {
    constructor() {
      super();
      this._wcId = 0;
      this._url = '';
      this._title = '';
      this._loading = false;
      this._audible = false;
      this._canBack = false;
      this._canFwd = false;
      this._muted = false;
      this._zoom = 1;
      this._destroyed = false;
      this._allowFile = false;
      this._wcListeners = [];
      const slot = this;
      Object.defineProperty(this, '__axisAllowNextFileNav', {
        configurable: true,
        enumerable: true,
        get() {
          return !!slot._allowFile;
        },
        set(value) {
          slot._allowFile = !!value;
          slot._sync('allowFile', { allow: slot._allowFile });
        }
      });
    }

    _tabId() {
      return String(this.dataset.tabId || '');
    }

    _sync(method, extra) {
      const bridge = api();
      if (!bridge || typeof bridge.tabSync !== 'function') return null;
      try {
        return bridge.tabSync(method, Object.assign({ tabId: this._tabId(), webContentsId: this._wcId || 0 }, extra || {}));
      } catch (_) {
        return null;
      }
    }

    _call(method, extra) {
      const bridge = api();
      if (!bridge || typeof bridge.tabCall !== 'function') return Promise.resolve(null);
      return bridge.tabCall(method, Object.assign({ tabId: this._tabId(), webContentsId: this._wcId || 0 }, extra || {}));
    }

    connectGuest() {
      if (this._wcId || this._destroyed) return this._wcId;
      const created = this._sync('create', {
        partition: this.getAttribute('partition') || '',
        preload: this.getAttribute('preload') || '',
        webPreferences: this.getAttribute('webpreferences') || ''
      });
      this._wcId = created && created.webContentsId ? Number(created.webContentsId) : 0;
      if (this._tabId()) slots.set(this._tabId(), this);
      return this._wcId;
    }

    get src() {
      return this._url || '';
    }

    set src(value) {
      this.loadURL(value);
    }

    loadURL(url) {
      this.connectGuest();
      const next = String(url || '');
      return this._sync('loadURL', { url: next });
    }

    getURL() {
      return this._url || '';
    }

    getTitle() {
      return this._title || '';
    }

    reload() {
      this.connectGuest();
      return this._sync('reload', { ignoreCache: false });
    }

    reloadIgnoringCache() {
      this.connectGuest();
      return this._sync('reload', { ignoreCache: true });
    }

    goBack() {
      return this._sync('goBack', {});
    }

    goForward() {
      return this._sync('goForward', {});
    }

    stop() {
      return this._sync('stop', {});
    }

    canGoBack() {
      return !!this._canBack;
    }

    canGoForward() {
      return !!this._canFwd;
    }

    isLoading() {
      return !!this._loading;
    }

    getWebContentsId() {
      return this._wcId || 0;
    }

    isCurrentlyAudible() {
      return !!this._audible;
    }

    setAudioMuted(muted) {
      this._muted = !!muted;
      return this._sync('setAudioMuted', { muted: this._muted });
    }

    isAudioMuted() {
      return !!this._muted;
    }

    setZoomFactor(zoom) {
      this._zoom = Number(zoom) || 1;
      return this._sync('setZoomFactor', { zoom: this._zoom });
    }

    getZoomFactor() {
      return this._zoom || 1;
    }

    executeJavaScript(code, userGesture) {
      this.connectGuest();
      return this._call('executeJavaScript', { code: String(code || ''), userGesture: !!userGesture });
    }

    insertCSS(css) {
      this.connectGuest();
      return this._call('insertCSS', { css: String(css || '') });
    }

    removeInsertedCSS(key) {
      return this._call('removeInsertedCSS', { key: String(key || '') });
    }

    send(channel, ...args) {
      this.connectGuest();
      return this._sync('send', { channel: String(channel || ''), args });
    }

    print(options) {
      return this._call('print', { options: options || {} });
    }

    openDevTools() {
      return this._call('openDevTools', {});
    }

    closeDevTools() {
      return this._call('closeDevTools', {});
    }

    isDevToolsOpened() {
      return this._call('isDevToolsOpened', {});
    }

    inspectElement(x, y) {
      return this._call('inspectElement', { x, y });
    }

    findInPage(text, options) {
      return this._call('findInPage', { text: String(text || ''), options: options || {} });
    }

    stopFindInPage(action) {
      return this._call('stopFindInPage', { action: action || 'clearSelection' });
    }

    downloadURL(url) {
      return this._call('downloadURL', { url: String(url || '') });
    }

    getWebContents() {
      const slot = this;
      return {
        id: slot._wcId || 0,
        isDestroyed() {
          return !!slot._destroyed;
        },
        setBackgroundThrottling(allowed) {
          slot._sync('setThrottling', { allowed: !!allowed });
        },
        navigationHistory: {
          canGoBack: () => slot.canGoBack(),
          canGoForward: () => slot.canGoForward(),
          goBack: () => slot.goBack(),
          goForward: () => slot.goForward()
        },
        on(name, fn) {
          if (typeof fn === 'function') slot._wcListeners.push({ ev: name, fn });
        },
        removeListener(name, fn) {
          slot._wcListeners = slot._wcListeners.filter((item) => item.ev !== name || item.fn !== fn);
        }
      };
    }

    focus() {
      this._sync('focus', {});
      return HTMLElement.prototype.focus.call(this);
    }

    _applyState(payload) {
      if (!payload) return;
      if (typeof payload.title === 'string' && payload.title && payload.event === 'page-title-updated') this._title = payload.title;
      if (typeof payload.canGoBack === 'boolean') this._canBack = payload.canGoBack;
      if (typeof payload.canGoForward === 'boolean') this._canFwd = payload.canGoForward;
      if (typeof payload.audible === 'boolean') this._audible = payload.audible;
      if (payload.event === 'did-start-loading') this._loading = true;
      if (payload.event === 'did-stop-loading' || payload.event === 'did-fail-load' || payload.event === 'did-finish-load') {
        this._loading = false;
      }
      if (payload.event === 'did-navigate' || payload.event === 'did-navigate-in-page' || payload.event === 'did-start-navigation') {
        if (payload.url) this._url = payload.url;
      }
    }

    _onMainEvent(payload) {
      if (!payload || this._destroyed) return;
      if (payload.event === 'destroyed') {
        this._destroyed = true;
        slots.delete(this._tabId());
      }
      this._applyState(payload);
      if (payload.event === 'wc') {
        const args = Array.isArray(payload.args) ? payload.args : [];
        for (const item of this._wcListeners) {
          if (item.ev === payload.channel) {
            try { item.fn(...args); } catch (_) {}
          }
        }
        return;
      }
      if (payload.event === 'focus') {
        this.dispatchEvent(new Event('focus'));
        return;
      }
      const ev = new Event(payload.event, { cancelable: true });
      if (payload.url != null) ev.url = payload.url;
      if (payload.title != null) ev.title = payload.title;
      if (payload.favicons) ev.favicons = payload.favicons;
      if (payload.isMainFrame != null) ev.isMainFrame = payload.isMainFrame;
      if (payload.isInPlace != null) ev.isInPlace = payload.isInPlace;
      if (payload.errorCode != null) ev.errorCode = payload.errorCode;
      if (payload.errorDescription != null) ev.errorDescription = payload.errorDescription;
      if (payload.validatedURL != null) ev.validatedURL = payload.validatedURL;
      if (payload.channel != null) ev.channel = payload.channel;
      if (payload.args) ev.args = payload.args;
      if (payload.params) ev.params = payload.params;
      if (payload.message != null) ev.message = payload.message;
      if (payload.level != null) ev.level = payload.level;
      if (payload.blocked) ev.blocked = payload.blocked;
      this.dispatchEvent(ev);
    }
  }

  if (!customElements.get('axis-guest')) {
    customElements.define('axis-guest', AxisGuestSlot);
  }

  function bootEvents() {
    const bridge = api();
    if (!bridge || typeof bridge.onTabEvent !== 'function' || window.__axisGuestEventsBound) return;
    window.__axisGuestEventsBound = true;
    bridge.onTabEvent((payload) => {
      if (!payload) return;
      const slot = slots.get(String(payload.tabId || ''));
      if (slot) slot._onMainEvent(payload);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootEvents, { once: true });
  } else {
    bootEvents();
  }
  window.__axisGuestSlots = slots;
})();
