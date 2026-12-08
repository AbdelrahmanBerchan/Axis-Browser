'use strict';

/**
 * Extension popup and options windows. Electron injects chrome.* after this
 * script runs, so the gap-shims wait until that object exists. A blank chrome
 * object is never created here — that would block the real injection.
 * The shim is inlined because a sandboxed preload cannot require another file.
 */
(function axisExtensionPopupPreload() {
  function apply() {
    try {
      const root = typeof globalThis !== 'undefined' ? globalThis : window;
      const chromeObj = root.chrome;
      if (!chromeObj) return false;
      const noop = function () {
        const cb = arguments.length ? arguments[arguments.length - 1] : null;
        if (typeof cb === 'function') setTimeout(() => cb(), 0);
      };
      chromeObj.action = chromeObj.action || {};
      for (const key of [
        'setIcon',
        'setBadgeText',
        'setBadgeBackgroundColor',
        'setTitle',
        'setPopup',
        'enable',
        'disable'
      ]) {
        if (typeof chromeObj.action[key] !== 'function') chromeObj.action[key] = noop;
      }
      chromeObj.browserAction = chromeObj.browserAction || chromeObj.action;
      chromeObj.windows = chromeObj.windows || {};
      if (typeof chromeObj.windows.getAll !== 'function') {
        chromeObj.windows.getAll = function (_query, callback) {
          if (typeof _query === 'function') callback = _query;
          if (typeof callback === 'function') setTimeout(() => callback([]), 0);
        };
      }
      if (typeof chromeObj.windows.update !== 'function') chromeObj.windows.update = noop;
      if (typeof chromeObj.windows.create !== 'function') chromeObj.windows.create = noop;
      chromeObj.contextMenus = chromeObj.contextMenus || {};
      for (const key of ['create', 'update', 'remove', 'removeAll']) {
        if (typeof chromeObj.contextMenus[key] !== 'function') chromeObj.contextMenus[key] = noop;
      }
      chromeObj.scripting = chromeObj.scripting || {};
      if (typeof chromeObj.scripting.executeScript !== 'function') {
        chromeObj.scripting.executeScript = function (_details, callback) {
          if (typeof callback === 'function') setTimeout(() => callback([]), 0);
          return Promise.resolve([]);
        };
      }
      if (typeof chromeObj.scripting.insertCSS !== 'function') chromeObj.scripting.insertCSS = noop;
      if (typeof chromeObj.scripting.removeCSS !== 'function') chromeObj.scripting.removeCSS = noop;
      if (chromeObj.runtime && typeof chromeObj.runtime.setUninstallURL !== 'function') {
        chromeObj.runtime.setUninstallURL = noop;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  if (apply()) return;
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    if (apply() || tries > 40) clearInterval(timer);
  }, 25);
  try {
    document.addEventListener('DOMContentLoaded', () => {
      apply();
    });
  } catch (_) {
    /* ignore */
  }
})();
