const { app, BrowserWindow, Menu, ipcMain, dialog, session, globalShortcut, shell, screen, nativeImage, clipboard, nativeTheme, systemPreferences, net, desktopCapturer } = require('electron');
const path = require('path');
const { ALLOWED_IDS: AXIS_SHORTCUT_ALLOWED_IDS } = require('./axis-shortcut-catalog.js');
const { scheduleDailyActivePing } = require('./axis-analytics.js');
const { applyStarterSidebarIfNeeded } = require('./axis-starter-sidebar.js');
// Must run before `ready`. Keep Dock label + userData folder identical for `npm start` and the packaged .app
// (package.json `name` is lowercase `axis`, which otherwise creates a separate Application Support folder).
app.setName('Axis');
const axisEmit = process.emit;
process.emit = function axisEmitWarning(event, warning, ...rest) {
  if (event === 'warning') {
    const text = `${warning && warning.name ? warning.name : ''} ${warning && warning.message ? warning.message : ''}`;
    if (text.includes('ExtensionLoadWarning') || /Permission '.+' is unknown/.test(text)) {
      return false;
    }
  }
  return axisEmit.call(this, event, warning, ...rest);
};
try {
  app.setPath('userData', path.join(app.getPath('appData'), 'Axis'));
} catch (_) {}
if (process.platform === 'win32') {
  try {
    app.setAppUserModelId('com.axis.browser');
  } catch (_) {}
}

/**
 * Single-instance + external http(s) links (macOS open-url, Windows/Linux argv).
 * Must be registered before ready so Launch Services can hand off URLs.
 */
const axisPendingOpenUrls = [];
let axisShellReadyForUrls = false;

function axisExtractHttpUrlsFromArgv(argv) {
  const out = [];
  for (const raw of argv || []) {
    if (typeof raw !== 'string' || !raw) continue;
    // Ignore electron/node switches and file paths.
    if (raw.startsWith('-')) continue;
    try {
      const u = new URL(raw);
      if (u.protocol === 'http:' || u.protocol === 'https:') out.push(u.href);
    } catch (_) {}
  }
  return out;
}

function axisFocusBrowserWindow(win) {
  if (!win || win.isDestroyed()) return;
  try {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  } catch (_) {}
}

function axisOpenExternalHttpUrl(url) {
  if (!url || typeof url !== 'string') return false;
  let href = '';
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    href = u.href;
  } catch (_) {
    return false;
  }
  if (!axisShellReadyForUrls) {
    axisPendingOpenUrls.push(href);
    return true;
  }
  const focused = BrowserWindow.getFocusedWindow();
  let target =
    focused &&
    !focused.isDestroyed() &&
    !focused.__axisIsSettingsWindow &&
    (() => {
      try {
        return (focused.webContents.getURL() || '').includes('index.html');
      } catch (_) {
        return false;
      }
    })()
      ? focused
      : null;
  if (!target || target.isDestroyed()) {
    target =
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow
        : BrowserWindow.getAllWindows().find((w) => {
            if (!w || w.isDestroyed() || w.__axisIsSettingsWindow) return false;
            try {
              return (w.webContents.getURL() || '').includes('index.html');
            } catch (_) {
              return false;
            }
          }) || null;
  }
  if (!target || target.isDestroyed()) {
    axisPendingOpenUrls.push(href);
    try {
      createWindow({ profileId: AXIS_DEFAULT_PROFILE_ID });
    } catch (_) {}
    return true;
  }
  axisFocusBrowserWindow(target);
  try {
    target.webContents.send('open-url-in-browser', href);
  } catch (_) {
    axisPendingOpenUrls.push(href);
  }
  return true;
}

function axisFlushPendingOpenUrls() {
  axisShellReadyForUrls = true;
  const queued = axisPendingOpenUrls.splice(0, axisPendingOpenUrls.length);
  for (const href of queued) {
    axisOpenExternalHttpUrl(href);
  }
}

function axisRegisterDefaultBrowserProtocolClients() {
  try {
    if (process.defaultApp) {
      // `npm start` / electron . - Launch Services needs the script path as an arg.
      const appEntry =
        process.argv.length >= 2 ? path.resolve(process.argv[1]) : path.join(__dirname, 'main.js');
      app.setAsDefaultProtocolClient('http', process.execPath, [appEntry]);
      app.setAsDefaultProtocolClient('https', process.execPath, [appEntry]);
    } else {
      app.setAsDefaultProtocolClient('http');
      app.setAsDefaultProtocolClient('https');
    }
  } catch (_) {}
}

const axisGotSingleInstanceLock = app.requestSingleInstanceLock();
if (!axisGotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const urls = axisExtractHttpUrlsFromArgv(argv);
    if (urls.length) {
      urls.forEach((u) => axisOpenExternalHttpUrl(u));
    } else {
      const win =
        (mainWindow && !mainWindow.isDestroyed() && mainWindow) ||
        BrowserWindow.getAllWindows().find((w) => w && !w.isDestroyed());
      axisFocusBrowserWindow(win);
    }
  });
}

// macOS: URL opens arrive here (including when Axis was not running).
app.on('open-url', (event, url) => {
  event.preventDefault();
  axisOpenExternalHttpUrl(url);
});

// Cold-start URLs from the command line (Windows / Linux / some macOS launches).
for (const href of axisExtractHttpUrlsFromArgv(process.argv)) {
  axisPendingOpenUrls.push(href);
}

const ElectronStore = require('electron-store');
const fs = require('fs');

/**
 * electron-store re-reads and re-parses the whole JSON file on every get/has/set. Profile
 * stores are read hundreds of times per profile switch, which stalls the main process (and
 * every renderer sync IPC such as <webview>.getURL()). Keep the parsed data in memory,
 * revalidated by mtime/size so external edits are still picked up.
 */
const axisStoreDataCache = new Map();

function axisCloneStoreValue(value) {
  return value !== null && typeof value === 'object' ? structuredClone(value) : value;
}

class Store extends ElectronStore {
  _axisCachedData() {
    const filePath = this.path;
    let stat = null;
    try {
      stat = fs.statSync(filePath);
    } catch (_) {
      axisStoreDataCache.delete(filePath);
      return super.store;
    }
    const hit = axisStoreDataCache.get(filePath);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.data;
    const data = super.store;
    axisStoreDataCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, data });
    return data;
  }

  get store() {
    return structuredClone(this._axisCachedData());
  }

  set store(value) {
    super.store = value;
    try {
      const stat = fs.statSync(this.path);
      axisStoreDataCache.set(this.path, {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        data: structuredClone(value)
      });
    } catch (_) {
      axisStoreDataCache.delete(this.path);
    }
  }

  get(key, defaultValue) {
    if (typeof key !== 'string' || key.includes('.')) return super.get(key, defaultValue);
    const data = this._axisCachedData();
    return Object.prototype.hasOwnProperty.call(data, key) && data[key] !== undefined
      ? axisCloneStoreValue(data[key])
      : defaultValue;
  }

  has(key) {
    if (typeof key !== 'string' || key.includes('.')) return super.has(key);
    return Object.prototype.hasOwnProperty.call(this._axisCachedData(), key);
  }
}
const os = require('os');
const { exec, execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);
let AdmZipCtor = null;
function getAdmZip() {
  if (!AdmZipCtor) AdmZipCtor = require('adm-zip');
  return AdmZipCtor;
}
const { pathToFileURL, fileURLToPath } = require('url');
const { installAxisShellCspOnAllSessions } = require('./axis-shell-csp');
const { createAxisVault, formatAddressSummary } = require('./axis-vault');
const { sanitizeProfileIcon } = require('./axis-profile-icons');
const {
  listImportableBrowsers,
  discoverImportableBrowsersAsync,
  listBrowserImportProfiles,
  importBrowserProfileData,
  previewBrowserImport,
  resolveImportBrowserFromApplication,
  inspectCustomProfileFolder,
  buildAxisProfileExportPayload,
  importAxisProfileBackup
} = require('./axis-profile-import');
const { createProfileTrashApi } = require('./axis-profile-trash');
const { trimProfileHistoryItems } = require('./axis-history-store');
const { AXIS_VAULT_PAGE_SCAN_JS } = require('./axis-vault-page-scan');
const {
  AXIS_VAULT_AUTOFILL_BOOTSTRAP_JS,
  AXIS_VAULT_AUTOFILL_PROBE_JS,
  AXIS_VAULT_AUTOFILL_HIDE_JS,
  buildVaultAutofillShowMenuJs,
  buildVaultAutofillFillLoginJs,
  buildVaultAutofillFillCardJs,
  buildVaultAutofillFillAddressJs
} = require('./axis-vault-autofill-inject');
const {
  getAxisLibraryRootDirs: getAxisLibraryRootDirsHelper,
  isPathInsideAxisLibraryRoots: isPathInsideAxisLibraryRootsHelper,
  isAxisSettingsGuestUrl,
  isAxisShellFileUrl,
  isWebsiteGuestUrl,
  isExtensionPageUrl,
  isZipEntryPathSafe,
  formatAddressCandidateSummary
} = require('./axis-security-helpers');
const {
  sealSecret: sealAxisSecret,
  openSecret: openAxisSecret,
  isSealedSecret: isAxisSealedSecret,
  encryptionReady: axisEncryptionReady
} = require('./axis-vault');
const { installAxisPageSecurityOnSession, installAxisPageSecurityOnWebContents, getPageSecurityInfo } = require('./axis-page-security');
const axisUpdateCheck = require('./axis-update-check');
const AxisI18n = require('./axis-i18n');
const AxisUiFonts = require('./axis-ui-fonts');
require('./axis-locale-index');

function getMenuLocaleProfileId() {
  try {
    const win = BrowserWindow.getFocusedWindow() || getActiveAxisWindow();
    if (win && !win.isDestroyed()) {
      if (win.__axisIsIncognito === true) return 'incognito';
      // Dedicated Settings window only: menu follows the profile Settings is editing.
      if (win.__axisIsSettingsWindow) {
        return (
          getSettingsEditingProfileIdForWindow(win) ||
          sanitizeProfileId(win.__axisSettingsProfileId) ||
          AXIS_DEFAULT_PROFILE_ID
        );
      }
      // Browsing window (even with embedded Settings open): menu follows the
      // profile you are browsing as, so a profile swipe cannot leave the menu stuck.
      if (win.__axisProfileId) return sanitizeProfileId(win.__axisProfileId);
    }
  } catch (_) {}
  return getActiveProfileId();
}

function syncMenuLocale(profileId) {
  try {
    const pid = sanitizeProfileId(profileId || getMenuLocaleProfileId());
    const loc = resolveUiLanguageForProfile(pid);
    if (typeof AxisI18n.ensureLocale === 'function') AxisI18n.ensureLocale(loc);
    AxisI18n.setLocale(loc);
  } catch (_) {
    try { AxisI18n.setLocale('en'); } catch (__) {}
  }
}

function uiT(key, vars) {
  try {
    return AxisI18n.t(key, vars);
  } catch (_) {
    return key;
  }
}

/** App branding image (project root). Used for windows, macOS Dock, About panel, and packaged .app icon. */
const APP_ICON_PATH = path.join(__dirname, '..', 'Axis_logo.png');

/** Cached squircle-masked image for Dock + About (macOS only). */
let macSquircleIconNativeImageCache = null;

function getAppIconNativeImage() {
  try {
    if (fs.existsSync(APP_ICON_PATH)) {
      const img = nativeImage.createFromPath(APP_ICON_PATH);
      if (!img.isEmpty()) return img;
    }
  } catch (_) {}
  return null;
}

/**
 * macOS: `app.dock.setIcon()` draws the bitmap as-is - unlike a bundled .icns, the Dock does not apply the
 * standard squircle mask. Apply a superellipse (n=4) alpha mask so the tile matches other apps.
 */
function applySquircleAlphaToJimp(image) {
  const w = image.bitmap.width;
  const h = image.bitmap.height;
  const n = 4;
  const halfW = w * 0.5;
  const halfH = h * 0.5;
  image.scan(0, 0, w, h, (x, y, idx) => {
    const u = (x + 0.5 - halfW) / halfW;
    const v = (y + 0.5 - halfH) / halfH;
    if (Math.abs(u) ** n + Math.abs(v) ** n > 1) {
      image.bitmap.data[idx + 3] = 0;
    }
  });
}

function getDockSquircleCachePath() {
  try {
    // Bump filename when squircle pipeline changes so stale cache is not reused.
    return path.join(app.getPath('userData'), 'dock-squircle-cache-v3.png');
  } catch (_) {
    return path.join(os.tmpdir(), 'axis-browser-dock-squircle-cache-v3.png');
  }
}

async function getMacSquircleIconNativeImage() {
  if (process.platform !== 'darwin') return null;
  if (macSquircleIconNativeImageCache) return macSquircleIconNativeImageCache;
  if (!fs.existsSync(APP_ICON_PATH)) return null;

  const cachePath = getDockSquircleCachePath();
  try {
    if (cachePath && fs.existsSync(cachePath)) {
      const srcM = fs.statSync(APP_ICON_PATH).mtimeMs;
      const cacheM = fs.statSync(cachePath).mtimeMs;
      if (cacheM >= srcM) {
        const cached = nativeImage.createFromPath(cachePath);
        if (!cached.isEmpty()) {
          macSquircleIconNativeImageCache = cached;
          return cached;
        }
      }
    }
  } catch (_) {}

  let Jimp;
  let JimpMime;
  try {
    const jimpModule = require('jimp');
    Jimp = jimpModule.Jimp;
    JimpMime = jimpModule.JimpMime;
  } catch (_) {
    return getAppIconNativeImage();
  }
  try {
    const image = await Jimp.read(APP_ICON_PATH);
    const side = 512;
    // `app.dock.setIcon()` does not apply the template mask. Build a full-tile squircle first, then
    // shrink that bitmap - do NOT inset the logo *before* masking: a small square bitmap fully inside
    // the squircle reads as a square tile (no curved silhouette). System icons look smaller because the
    // whole squircle is scaled down with margin, not because the art is an unmasked square.
    image.contain({ w: side, h: side });
    applySquircleAlphaToJimp(image);
    const visualScale = 0.78;
    const inner = Math.round(side * visualScale);
    image.resize({ w: inner, h: inner });
    const padded = new Jimp({ width: side, height: side, color: 0x00000000 });
    const ox = Math.round((side - inner) / 2);
    const oy = Math.round((side - inner) / 2);
    padded.composite(image, ox, oy);
    const buf = await padded.getBuffer(JimpMime.png);
    const out = nativeImage.createFromBuffer(buf);
    if (!out.isEmpty()) {
      macSquircleIconNativeImageCache = out;
      try {
        if (cachePath) fs.writeFileSync(cachePath, buf);
      } catch (_) {}
      return out;
    }
  } catch (_) {}
  return getAppIconNativeImage();
}

/** macOS: Dock uses squircle-masked `Axis_logo.png` so the tile matches other apps. */
async function applyMacDockIcon() {
  if (process.platform !== 'darwin') return;
  const img = await getMacSquircleIconNativeImage();
  if (!img) return;
  try {
    app.dock.setIcon(img);
  } catch (_) {}
}

/** macOS: Native `role: 'about'` cannot show `Axis_logo` in development (uses Electron.app bundle icon). Use a message box with the same `nativeImage` as the Dock. */
async function showMacAboutDialog() {
  if (process.platform !== 'darwin') return;
  const appName = 'Axis';
  const parent = BrowserWindow.getFocusedWindow() || mainWindow;
  const win = parent && !parent.isDestroyed() ? parent : undefined;
  const iconImg = (await getMacSquircleIconNativeImage()) || getAppIconNativeImage();
  const opts = {
    type: 'info',
    title: uiT('app.about', { name: appName }),
    message: appName,
    detail: uiT('app.aboutVersion', { ver: app.getVersion() }),
    buttons: [uiT('common.ok')],
    defaultId: 0
  };
  if (iconImg && !iconImg.isEmpty()) {
    opts.icon = iconImg;
  }
  if (win) {
    dialog.showMessageBox(win, opts);
  } else {
    dialog.showMessageBox(opts);
  }
}

// Initialize settings store
const store = new Store();
const AXIS_LAST_CLEAN_EXIT_KEY = 'axisLastSessionCleanExit';
/** Window-wide sidebar dock side - shared across every profile in this window. */
const AXIS_SIDEBAR_POSITION_KEY = 'sidebarPosition';
/** Window-wide tab bar layout: vertical strip (side) or horizontal strip (top). */
const AXIS_TAB_BAR_LAYOUT_KEY = 'tabBarLayout';
/** App-wide UI language override (all profiles + Incognito) when enabled. */
const AXIS_UNIVERSAL_LANG_ENABLED_KEY = 'universalBrowserLanguage';
const AXIS_UNIVERSAL_LANG_CODE_KEY = 'universalUiLanguage';
/** App-wide UI font override (all profiles + Incognito) when enabled. */
const AXIS_UNIVERSAL_FONT_ENABLED_KEY = 'universalBrowserFont';
const AXIS_UNIVERSAL_FONT_CODE_KEY = 'universalUiFont';

function sanitizeUiFontId(raw) {
  return AxisUiFonts.sanitizeId(raw);
}

function getUiFontStack(id) {
  return AxisUiFonts.getStack(id);
}

function isUniversalBrowserFontEnabled() {
  return store.get(AXIS_UNIVERSAL_FONT_ENABLED_KEY) === true;
}

function getUniversalUiFontId() {
  return sanitizeUiFontId(store.get(AXIS_UNIVERSAL_FONT_CODE_KEY, 'default') || 'default');
}

function setUniversalBrowserFontEnabled(on, seedFont) {
  const enabled = !!on;
  store.set(AXIS_UNIVERSAL_FONT_ENABLED_KEY, enabled);
  if (enabled) {
    let font = '';
    if (seedFont != null && String(seedFont).trim() !== '') {
      font = sanitizeUiFontId(seedFont);
    } else {
      font = sanitizeUiFontId(store.get(AXIS_UNIVERSAL_FONT_CODE_KEY, '') || '');
    }
    if (!font) {
      try {
        font = sanitizeUiFontId(
          getProfileStore(AXIS_DEFAULT_PROFILE_ID).get('uiFont', 'default') || 'default'
        );
      } catch (_) {
        font = 'default';
      }
    }
    store.set(AXIS_UNIVERSAL_FONT_CODE_KEY, font);
    return { enabled: true, uiFont: font, universalUiFont: font };
  }
  return {
    enabled: false,
    uiFont: getUniversalUiFontId(),
    universalUiFont: getUniversalUiFontId()
  };
}

function setUniversalUiFontId(code) {
  const font = sanitizeUiFontId(code);
  store.set(AXIS_UNIVERSAL_FONT_CODE_KEY, font);
  return font;
}

function resolveUiFontForProfile(profileId, profileSettings) {
  if (isUniversalBrowserFontEnabled()) {
    return getUniversalUiFontId();
  }
  const raw =
    (profileSettings && profileSettings.uiFont) ||
    (() => {
      try {
        if (profileId === 'incognito') {
          return ensureIncognitoProfileStore().get('uiFont', 'default');
        }
        return getProfileStore(profileId).get('uiFont', 'default');
      } catch (_) {
        return 'default';
      }
    })();
  return sanitizeUiFontId(raw);
}

function getGlobalSidebarPosition() {
  if (store.has(AXIS_SIDEBAR_POSITION_KEY)) {
    return store.get(AXIS_SIDEBAR_POSITION_KEY) === 'right' ? 'right' : 'left';
  }
  try {
    const legacy = getProfileStore(AXIS_DEFAULT_PROFILE_ID).get('sidebarPosition', 'left');
    const v = legacy === 'right' ? 'right' : 'left';
    store.set(AXIS_SIDEBAR_POSITION_KEY, v);
    return v;
  } catch (_) {
    return 'left';
  }
}

function normalizeGlobalTabBarLayout(value) {
  const v = String(value || '').trim();
  if (v === 'top' || v === 'bottom' || v === 'side') return v;
  return 'side';
}

function getGlobalTabBarLayout() {
  if (store.has(AXIS_TAB_BAR_LAYOUT_KEY)) {
    return normalizeGlobalTabBarLayout(store.get(AXIS_TAB_BAR_LAYOUT_KEY));
  }
  return 'side';
}

function setGlobalTabBarLayout(value) {
  const v = normalizeGlobalTabBarLayout(value);
  store.set(AXIS_TAB_BAR_LAYOUT_KEY, v);
  try {
    for (const p of listAxisProfiles()) {
      try {
        getProfileStore(p.id).set(AXIS_TAB_BAR_LAYOUT_KEY, v);
      } catch (_) {}
    }
  } catch (_) {}
  return v;
}

function setGlobalSidebarPosition(value) {
  const v = value === 'right' ? 'right' : 'left';
  store.set(AXIS_SIDEBAR_POSITION_KEY, v);
  // Keep per-profile copies in sync so Settings always reads the window-wide value
  // even if a caller forgets to merge globals.
  try {
    for (const p of listAxisProfiles()) {
      try {
        getProfileStore(p.id).set(AXIS_SIDEBAR_POSITION_KEY, v);
      } catch (_) {}
    }
  } catch (_) {}
  return v;
}

function isUniversalBrowserLanguageEnabled() {
  return store.get(AXIS_UNIVERSAL_LANG_ENABLED_KEY) === true;
}

function getUniversalUiLanguageCode() {
  try {
    const raw = store.get(AXIS_UNIVERSAL_LANG_CODE_KEY, '') || '';
    const loc = AxisI18n.sanitizeLocale(raw);
    if (loc) return loc;
  } catch (_) {}
  try {
    return AxisI18n.sanitizeLocale(app.getLocale()) || 'en';
  } catch (_) {
    return 'en';
  }
}

function setUniversalBrowserLanguageEnabled(on, seedLocale) {
  const enabled = !!on;
  store.set(AXIS_UNIVERSAL_LANG_ENABLED_KEY, enabled);
  if (enabled) {
    let loc = '';
    try {
      loc = AxisI18n.sanitizeLocale(seedLocale || store.get(AXIS_UNIVERSAL_LANG_CODE_KEY) || '') || '';
    } catch (_) {}
    if (!loc) {
      try {
        loc =
          AxisI18n.sanitizeLocale(getProfileStore(AXIS_DEFAULT_PROFILE_ID).get('uiLanguage', '')) ||
          AxisI18n.sanitizeLocale(app.getLocale()) ||
          'en';
      } catch (_) {
        loc = 'en';
      }
    }
    store.set(AXIS_UNIVERSAL_LANG_CODE_KEY, loc);
    // Do not overwrite each profile's stored uiLanguage - resolve at read time so
    // turning Universal off restores each profile's own language.
    return { enabled: true, uiLanguage: loc, universalUiLanguage: loc };
  }
  return {
    enabled: false,
    uiLanguage: getUniversalUiLanguageCode(),
    universalUiLanguage: getUniversalUiLanguageCode()
  };
}

function setUniversalUiLanguageCode(code) {
  let loc = 'en';
  try {
    loc = AxisI18n.sanitizeLocale(code) || 'en';
  } catch (_) {}
  store.set(AXIS_UNIVERSAL_LANG_CODE_KEY, loc);
  return loc;
}

function resolveUiLanguageForProfile(profileId, profileSettings) {
  if (isUniversalBrowserLanguageEnabled()) {
    return getUniversalUiLanguageCode();
  }
  const raw =
    (profileSettings && profileSettings.uiLanguage) ||
    (() => {
      try {
        if (profileId === 'incognito') {
          return ensureIncognitoProfileStore().get('uiLanguage', '');
        }
        return getProfileStore(profileId).get('uiLanguage', '');
      } catch (_) {
        return '';
      }
    })();
  try {
    return AxisI18n.sanitizeLocale(raw) || AxisI18n.sanitizeLocale(app.getLocale()) || 'en';
  } catch (_) {
    return 'en';
  }
}

function mergeGlobalSettingsIntoProfileSettings(profileSettings) {
  const raw =
    profileSettings && typeof profileSettings === 'object' ? { ...profileSettings } : {};
  let profileLang = '';
  try {
    profileLang = AxisI18n.sanitizeLocale(raw.uiLanguage) || '';
  } catch (_) {
    profileLang = String(raw.uiLanguage || '');
  }
  const universalOn = isUniversalBrowserLanguageEnabled();
  const universalLang = getUniversalUiLanguageCode();
  const profileFont = sanitizeUiFontId(raw.uiFont || 'default');
  const universalFontOn = isUniversalBrowserFontEnabled();
  const universalFont = getUniversalUiFontId();
  return {
    ...raw,
    sidebarPosition: getGlobalSidebarPosition(),
    tabBarLayout: getGlobalTabBarLayout(),
    universalBrowserLanguage: universalOn,
    universalUiLanguage: universalLang,
    // Raw per-profile language (for the greyed-out picker while Universal is on).
    // Never fall back to the universal code - that made disable look like it
    // "stole" the profile picker's language.
    profileUiLanguage: profileLang,
    uiLanguage: universalOn
      ? universalLang
      : profileLang ||
        (() => {
          try {
            return AxisI18n.sanitizeLocale(app.getLocale()) || 'en';
          } catch (_) {
            return 'en';
          }
        })(),
    universalBrowserFont: universalFontOn,
    universalUiFont: universalFont,
    profileUiFont: profileFont,
    uiFont: universalFontOn ? universalFont : profileFont,
    uiFontStack: getUiFontStack(universalFontOn ? universalFont : profileFont)
  };
}
/** Captured at process start before the session is marked dirty (renderer reads via IPC). */
let axisSessionLastExitClean = true;

function wasLastAxisSessionCleanExit() {
  return store.get(AXIS_LAST_CLEAN_EXIT_KEY, true) !== false;
}

function markAxisSessionRunning() {
  store.set(AXIS_LAST_CLEAN_EXIT_KEY, false);
}

function markAxisSessionCleanExit() {
  store.set(AXIS_LAST_CLEAN_EXIT_KEY, true);
}

const AXIS_DEFAULT_PROFILE_ID = 'personal';
const AXIS_PROFILES_STORE_KEY = 'profiles';
const AXIS_LAST_ACTIVE_PROFILE_KEY = 'lastActiveProfileId';
const axisProfileStores = new Map();

/** Per-profile vault instances (separate password/card files). */
const axisVaultByProfile = new Map();

// Electron defaults `nativeTheme.themeSource` to `system`, so when the OS switches
// light/dark, Chromium's `prefers-color-scheme`, vibrancy materials, and native form
// chrome follow - which fights Axis (user theme + in-app Appearance). Pin a stable
// dark scheme for the whole app; light “Appearance” remains overlay/CSS (`data-ui-theme`)
// and `settings.html`'s own `color-scheme`, not OS-driven.
try {
  nativeTheme.themeSource = 'dark';
} catch (_) {}

/** OS light/dark preference while `themeSource` stays pinned to `dark`. */
function getSystemUiThemePreference() {
  try {
    if (process.platform === 'darwin') {
      // `isDarkMode` was removed in Electron 13+. Read the global OS setting directly -
      // `shouldUseDarkColorsForSystemIntegratedUI` mirrors the *app* theme on macOS, which
      // we pin to dark, so it cannot represent the system preference.
      if (typeof systemPreferences.getUserDefault === 'function') {
        try {
          const style = systemPreferences.getUserDefault('AppleInterfaceStyle', 'string');
          return style === 'Dark' ? 'dark' : 'light';
        } catch (_) {
          // Key is absent when macOS is in light mode.
          return 'light';
        }
      }
    }
    if (
      process.platform === 'win32' &&
      typeof nativeTheme.shouldUseDarkColorsForSystemIntegratedUI === 'boolean'
    ) {
      return nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? 'dark' : 'light';
    }
    // Linux / fallback: momentarily follow the OS, read, then restore the app pin.
    const prev = nativeTheme.themeSource;
    nativeTheme.themeSource = 'system';
    const dark = nativeTheme.shouldUseDarkColors === true;
    nativeTheme.themeSource = prev || 'dark';
    return dark ? 'dark' : 'light';
  } catch (_) {}
  return 'dark';
}

function broadcastSystemUiThemeChanged() {
  const theme = getSystemUiThemePreference();
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send('system-ui-theme-changed', theme);
    } catch (_) {}
  }
}

try {
  nativeTheme.on('updated', () => {
    broadcastSystemUiThemeChanged();
    if (process.platform === 'win32') {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w.isDestroyed()) {
          applyVibrancyToWindow(w);
        }
      }
    }
  });
} catch (_) {}

try {
  if (
    process.platform === 'darwin' &&
    typeof systemPreferences.subscribeNotification === 'function'
  ) {
    systemPreferences.subscribeNotification(
      'AppleInterfaceThemeChangedNotification',
      () => broadcastSystemUiThemeChanged()
    );
  }
} catch (_) {}

// Initialize history and downloads stores
const historyStore = new Store({ name: 'history' });
const downloadsStore = new Store({ name: 'downloads' });
const notesStore = new Store({ name: 'notes' });

const AXIS_EXTENSIONS_STORE_KEY = 'extensions';
const axisExtensionRuntime = new Map();
/** Small `BrowserWindow` instances opened for `default_popup` (keyed by our extension record id). */
const axisExtensionPopupByRecordId = new Map();

const AXIS_EXTENSION_SESSION_PARTITION = 'persist:main';

function sanitizeProfileId(raw) {
  const id = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!id) return AXIS_DEFAULT_PROFILE_ID;
  const safe = id.replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').slice(0, 48);
  return safe || AXIS_DEFAULT_PROFILE_ID;
}

function normalizeAxisProfileRecord(p) {
  const id = sanitizeProfileId(p?.id);
  return {
    id,
    name: typeof p?.name === 'string' && p.name.trim() ? p.name.trim() : 'Profile',
    icon: sanitizeProfileIcon(p?.icon)
  };
}

function listAxisProfiles() {
  const fromStore = store.get(AXIS_PROFILES_STORE_KEY, []);
  const out = Array.isArray(fromStore) ? [...fromStore] : [];
  if (!out.some((p) => sanitizeProfileId(p?.id) === AXIS_DEFAULT_PROFILE_ID)) {
    out.unshift({ id: AXIS_DEFAULT_PROFILE_ID, name: 'Personal', icon: 'user' });
  }
  return out
    .map(normalizeAxisProfileRecord)
    .filter((p, idx, arr) => arr.findIndex((x) => x.id === p.id) === idx);
}

function saveAxisProfiles(profiles) {
  const cleaned = (Array.isArray(profiles) ? profiles : [])
    .map(normalizeAxisProfileRecord)
    .filter((p, idx, arr) => arr.findIndex((x) => x.id === p.id) === idx);
  store.set(AXIS_PROFILES_STORE_KEY, cleaned);
}

function rememberLastActiveProfile(profileId) {
  const id = sanitizeProfileId(profileId);
  if (!id || id === 'incognito') return;
  store.set(AXIS_LAST_ACTIVE_PROFILE_KEY, id);
}

function getProfileGlobalSettings() {
  return {
    profileStartupMode: store.get('profileStartupMode', 'resume'),
    profileStartupProfileId: sanitizeProfileId(
      store.get('profileStartupProfileId', AXIS_DEFAULT_PROFILE_ID)
    ),
    profileNewWindowMode: store.get('profileNewWindowMode', 'same')
  };
}

function setProfileGlobalSetting(key, value) {
  if (key === 'profileStartupMode') {
    const mode = value === 'personal' || value === 'fixed' ? value : 'resume';
    store.set('profileStartupMode', mode);
    return mode;
  }
  if (key === 'profileStartupProfileId') {
    const id = sanitizeProfileId(value);
    store.set('profileStartupProfileId', id);
    return id;
  }
  if (key === 'profileNewWindowMode') {
    const mode = value === 'personal' ? 'personal' : 'same';
    store.set('profileNewWindowMode', mode);
    return mode;
  }
  return null;
}

function resolveStartupProfileId() {
  const { profileStartupMode, profileStartupProfileId } = getProfileGlobalSettings();
  if (profileStartupMode === 'personal') return AXIS_DEFAULT_PROFILE_ID;
  if (profileStartupMode === 'fixed') {
    const id = sanitizeProfileId(profileStartupProfileId);
    if (listAxisProfiles().some((p) => p.id === id)) return id;
    return AXIS_DEFAULT_PROFILE_ID;
  }
  const last = sanitizeProfileId(store.get(AXIS_LAST_ACTIVE_PROFILE_KEY, AXIS_DEFAULT_PROFILE_ID));
  if (listAxisProfiles().some((p) => p.id === last)) return last;
  return AXIS_DEFAULT_PROFILE_ID;
}

function resolveNewWindowProfileId(focusedWin = null) {
  const { profileNewWindowMode } = getProfileGlobalSettings();
  if (profileNewWindowMode === 'personal') return AXIS_DEFAULT_PROFILE_ID;
  let win = focusedWin;
  if (!win || win.isDestroyed()) win = BrowserWindow.getFocusedWindow();
  if (win && !win.isDestroyed() && win.__axisIsIncognito !== true) {
    return sanitizeProfileId(win.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
  }
  return resolveStartupProfileId();
}

function formatProfileStorageBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getProfileStorageBytes(profileId) {
  const id = sanitizeProfileId(profileId);
  let total = 0;
  for (const filePath of [getProfileStoreFilePath(id), getProfileVaultFilePath(id)]) {
    try {
      total += fs.statSync(filePath).size;
    } catch (_) {}
  }
  const extDir = path.join(app.getPath('userData'), 'axis-extensions', id);
  try {
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else {
          try {
            total += fs.statSync(full).size;
          } catch (_) {}
        }
      }
    };
    if (fs.existsSync(extDir)) walk(extDir);
  } catch (_) {}
  return total;
}

function getProfilesOverview() {
  return listAxisProfiles().map((profile) => {
    const id = profile.id;
    const profileStore = getProfileStore(id);
    const favorites = profileStore.get('favorites', []);
    const historyItems = profileStore.get('historyItems', []);
    const pinnedTabs = profileStore.get('pinnedTabs', []);
    const extensions = getStoredAxisExtensions(id);
    return {
      id,
      name: profile.name,
      icon: profile.icon,
      favorites: Array.isArray(favorites) ? favorites.length : 0,
      history: Array.isArray(historyItems) ? historyItems.length : 0,
      pinnedTabs: Array.isArray(pinnedTabs) ? pinnedTabs.length : 0,
      extensions: Array.isArray(extensions) ? extensions.length : 0,
      storageBytes: getProfileStorageBytes(id),
      storageLabel: formatProfileStorageBytes(getProfileStorageBytes(id))
    };
  });
}

function broadcastProfilesUpdated(evictProfileId) {
  const payload = evictProfileId
    ? { evictProfileId: sanitizeProfileId(evictProfileId) }
    : null;
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed() || w.__axisIsIncognito) continue;
    try {
      w.webContents.send('profiles-updated', payload);
    } catch (_) {}
  }
  try {
    createMenu();
  } catch (_) {}
}

function refreshProfileWindowTitles(profileId) {
  const id = sanitizeProfileId(profileId);
  const name = getProfileName(id);
  const title =
    id === AXIS_DEFAULT_PROFILE_ID && name === 'Personal' ? 'Axis Browser' : `Axis - ${name}`;
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed() || w.__axisIsIncognito) continue;
    if (sanitizeProfileId(w.__axisProfileId || AXIS_DEFAULT_PROFILE_ID) === id) {
      try {
        w.setTitle(title);
      } catch (_) {}
    }
  }
}

function getProfileVaultFilePath(profileId) {
  const id = sanitizeProfileId(profileId);
  if (id === AXIS_DEFAULT_PROFILE_ID) {
    return path.join(app.getPath('userData'), 'axis-vault-v2.json');
  }
  return path.join(app.getPath('userData'), `axis-vault-v2-${id}.json`);
}

function getProfileStoreFilePath(profileId) {
  return path.join(app.getPath('userData'), `profile-${sanitizeProfileId(profileId)}.json`);
}

const profileTrash = createProfileTrashApi({
  app,
  sanitizeProfileId,
  getProfileStoreFilePath,
  getProfileVaultFilePath,
  listAxisProfiles,
  saveAxisProfiles,
  axisProfileStores,
  axisVaultByProfile,
  getStoredAxisExtensions,
  setStoredAxisExtensions,
  AXIS_DEFAULT_PROFILE_ID
});

function updateAxisProfile(profileId, updates = {}) {
  const id = sanitizeProfileId(profileId);
  const profiles = listAxisProfiles();
  const idx = profiles.findIndex((p) => p.id === id);
  if (idx === -1) throw new Error('Profile not found');
  if (updates.name != null) {
    const name = typeof updates.name === 'string' ? updates.name.trim() : '';
    if (!name) throw new Error('Profile name is required');
    profiles[idx].name = name.slice(0, 48);
  }
  if (updates.icon != null) {
    profiles[idx].icon = sanitizeProfileIcon(updates.icon);
  }
  saveAxisProfiles(profiles);
  refreshProfileWindowTitles(id);
  broadcastProfilesUpdated();
  return profiles[idx];
}

function reorderAxisProfiles(orderedIds) {
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    throw new Error('Invalid profile order');
  }
  const current = listAxisProfiles();
  const byId = new Map(current.map((p) => [p.id, p]));
  const next = [];
  for (const raw of orderedIds) {
    const id = sanitizeProfileId(raw);
    const rec = byId.get(id);
    if (rec) {
      next.push({ id: rec.id, name: rec.name, icon: rec.icon });
      byId.delete(id);
    }
  }
  for (const rec of byId.values()) {
    next.push({ id: rec.id, name: rec.name, icon: rec.icon });
  }
  if (next.length !== current.length) {
    throw new Error('Profile order must include every profile');
  }
  saveAxisProfiles(next);
  broadcastProfilesUpdated();
  return next;
}

async function deleteAxisProfile(profileId) {
  const id = sanitizeProfileId(profileId);
  if (id === AXIS_DEFAULT_PROFILE_ID) {
    throw new Error('The Personal profile cannot be deleted.');
  }

  const wins = BrowserWindow.getAllWindows().filter(
    (w) =>
      w &&
      !w.isDestroyed() &&
      w.__axisIsIncognito !== true &&
      sanitizeProfileId(w.__axisProfileId || AXIS_DEFAULT_PROFILE_ID) === id
  );
  for (const w of wins) {
    try {
      w.webContents.send('axis-switch-profile', {
        profileId: AXIS_DEFAULT_PROFILE_ID,
        animate: false
      });
      await switchProfileInBrowserWindow(w, AXIS_DEFAULT_PROFILE_ID);
    } catch (_) {}
  }

  const extensions = getStoredAxisExtensions(id);
  const trashEntry = await profileTrash.trashAxisProfile(id);

  for (const record of extensions) {
    try {
      unloadAxisExtensionRecord(record, id);
      deleteExtensionRuntimeState(id, record.id);
    } catch (_) {}
  }

  const sess = getAxisExtensionSession(id);
  try {
    await sess.clearStorageData();
    await sess.clearCache();
    await sess.clearAuthCache();
    await sess.clearHostResolverCache();
  } catch (_) {}

  axisVaultByProfile.delete(id);

  if (axisProfileStores.has(id)) {
    axisProfileStores.delete(id);
  }

  const profiles = listAxisProfiles().filter((p) => p.id !== id);
  saveAxisProfiles(profiles);
  broadcastProfilesUpdated();

  const remaining = BrowserWindow.getAllWindows().filter((w) => w && !w.isDestroyed() && w.__axisIsIncognito !== true);
  if (remaining.length === 0) {
    createWindow({ profileId: AXIS_DEFAULT_PROFILE_ID });
  }

  return { ok: true, trashId: trashEntry.trashId, profileId: id, profileName: trashEntry.name };
}

function ensureAxisProfile(profileId, displayName, icon) {
  const id = sanitizeProfileId(profileId);
  const profiles = listAxisProfiles();
  const exists = profiles.find((p) => p.id === id);
  if (!exists) {
    profiles.push({
      id,
      name: typeof displayName === 'string' && displayName.trim() ? displayName.trim() : id,
      icon: sanitizeProfileIcon(icon)
    });
    saveAxisProfiles(profiles);
  }
  getProfileStore(id);
  initializeProfileDefaults(id);
  return id;
}

function allocateProfileId(displayName) {
  const profiles = listAxisProfiles();
  const name = typeof displayName === 'string' && displayName.trim() ? displayName.trim() : 'New Profile';
  let base = sanitizeProfileId(name);
  if (!base || base === AXIS_DEFAULT_PROFILE_ID || profiles.some((p) => p.id === base)) {
    base = `profile-${Date.now().toString(36)}`;
  }
  let id = base;
  let n = 2;
  while (profiles.some((p) => p.id === id)) {
    id = `${base}-${n++}`;
  }
  return { id, name };
}

function getProfileStore(profileId) {
  const id = sanitizeProfileId(profileId);
  if (axisProfileStores.has(id)) {
    return axisProfileStores.get(id);
  }
  const profileStore = new Store({ name: `profile-${id}` });
  if (id === AXIS_DEFAULT_PROFILE_ID) {
    try {
      const seeded = profileStore.get('__seededFromLegacyStore', false);
      if (!seeded) {
        profileStore.set(store.store || {});
        profileStore.set('__seededFromLegacyStore', true);
        if (!profileStore.get('historyItems')) {
          profileStore.set('historyItems', historyStore.get('items', []) || []);
        }
        if (!profileStore.get('downloadItems')) {
          profileStore.set('downloadItems', downloadsStore.get('items', []) || []);
        }
        if (!profileStore.get('noteItems')) {
          profileStore.set('noteItems', notesStore.get('items', []) || []);
        }
        profileStore.set('__historySeeded', true);
      }
    } catch (_) {}
  }
  initializeProfileDefaults(id, profileStore);
  axisProfileStores.set(id, profileStore);
  return profileStore;
}

function initializeProfileDefaults(profileId, profileStore) {
  const s = profileStore || getProfileStore(profileId);
  const defaults = {
    uiTheme: 'dark',
    theme: 'dark',
    accentColor: '#555',
    adBlockerEnabled: true,
    adBlockerSiteExceptions: {},
    blockTrackers: true,
    blockAds: true,
    javascriptEnabled: true,
    transparentSites: false,
    siteThemeColor: false,
    linkPreview: true,
    navGestureEnabled: true,
    navGestureSensitivity: 100,
    navPinchZoomEnabled: true,
    profileSwipeEnabled: true,
    vaultAutofillEnabled: true,
    windowChromeLight: 50,
    sidebarZoom: 100,
    searchEngine: 'google',
    urlBarStyle: 'standard',
    pageFill: false,
    showTabBarTidy: false,
    showTabBarClear: true,
    sleepTabsEnabled: true,
    sleepTabsMinutes: 10,
    sleepTabsUnit: 'minutes',
    sleepTabsExceptions: [],
    recentSearches: [],
    dismissedSuggestions: [],
    favorites: [],
    pinnedTabs: [],
    tabGroups: [],
    unpinnedTabs: [],
    unpinnedTabsRecovery: [],
    sitePermissionOverrides: {},
    historyItems: [],
    downloadItems: [],
    noteItems: [],
    ntpWelcomeEnabled: true,
    ntpWelcomeWeather: false,
    ntpWelcomeGreeting: true,
    ntpAiSearchEnabled: true,
    ntpWidgetsEnabled: false,
    ntpWidgetLayout: null,
    ntpWidgetBackgrounds: true,
    ntpShowSettingsShortcut: true,
    ntpShowWidgetsEditButton: true,
    newTabMode: 'spotlight',
    aiFeaturesEnabled: true,
    ntpGreetingName: 'User',
    unpinnedClearMode: 'never',
    unpinnedClearCustomMinutes: 60,
    ambientAudioEnabled: false,
    ambientMuteWhenTabAudio: true,
    ambientAudioPreset: 'rain',
    ambientAudioVolume: 48,
    screenTimeEnabled: false,
    screenTimeLog: {},
    screenTimeLimits: {},
    screenTimeLimitBaselines: {},
    screenTimeLimitsInSeconds: true,
    uiLanguage: (() => {
      try {
        return AxisI18n.sanitizeLocale(app.getLocale()) || 'en';
      } catch (_) {
        return 'en';
      }
    })(),
    uiFont: 'default'
  };
  // Always fill missing keys (including on older profiles created before a setting existed).
  const current = s.store;
  const patch = {};
  for (const [key, value] of Object.entries(defaults)) {
    if (current[key] === undefined) patch[key] = value;
  }
  // Older builds auto-approved site permissions (Electron’s default). Wipe saved choices
  // once so Allow / Block prompts can appear again.
  if (current.sitePermissionsPromptV3 !== true) {
    patch.sitePermissionOverrides = {};
    patch.sitePermissionsPromptV3 = true;
    patch.sitePermissionsPromptV2 = true;
  }
  if (!current.__profileInitialized) patch.__profileInitialized = true;
  if (Object.keys(patch).length) s.set(patch);
  applyStarterSidebarIfNeeded(profileId, s);
}

function getProfilePartition(profileId) {
  const id = sanitizeProfileId(profileId);
  if (id === 'incognito') return 'incognito';
  if (id === AXIS_DEFAULT_PROFILE_ID) {
    return AXIS_EXTENSION_SESSION_PARTITION;
  }
  return `persist:profile-${id}`;
}

function getProfileIdFromSession(sess) {
  if (!sess || typeof sess.getPartition !== 'function') return AXIS_DEFAULT_PROFILE_ID;
  const part = sess.getPartition();
  if (part === 'incognito') return 'incognito';
  if (!part) return AXIS_DEFAULT_PROFILE_ID;
  if (part === AXIS_EXTENSION_SESSION_PARTITION || part === 'persist:main') {
    return AXIS_DEFAULT_PROFILE_ID;
  }
  const m = /^persist:profile-(.+)$/.exec(part);
  return m ? sanitizeProfileId(m[1]) : AXIS_DEFAULT_PROFILE_ID;
}

function getProfileSitePermissionStore(profileId) {
  return getProfileStore(profileId);
}

function getHistoryItems(profileId) {
  return getProfileStore(profileId).get('historyItems', []) || [];
}

function setHistoryItems(profileId, items) {
  getProfileStore(profileId).set('historyItems', trimProfileHistoryItems(items));
}

function getDownloadItems(profileId) {
  return getProfileStore(profileId).get('downloadItems', []) || [];
}

function setDownloadItems(profileId, items) {
  getProfileStore(profileId).set('downloadItems', Array.isArray(items) ? items : []);
}

function getNoteItems(profileId) {
  return getProfileStore(profileId).get('noteItems', []) || [];
}

function setNoteItems(profileId, items) {
  getProfileStore(profileId).set('noteItems', Array.isArray(items) ? items : []);
}

function ensureAxisVaultForProfile(profileId) {
  const id = sanitizeProfileId(profileId);
  if (!axisVaultByProfile.has(id)) {
    axisVaultByProfile.set(id, createAxisVault(app, null, id));
  }
  return axisVaultByProfile.get(id);
}

function ensureAxisVaultFromEvent(event) {
  return ensureAxisVaultForProfile(getProfileIdForEvent(event));
}

function getAxisExtensionSession(profileId = AXIS_DEFAULT_PROFILE_ID) {
  return session.fromPartition(getProfilePartition(profileId));
}

function extensionRuntimeKey(profileId, recordId) {
  return `${sanitizeProfileId(profileId)}::${recordId}`;
}

/**
 * Extension popup/options guest webviews (bridge fallback only).
 * Site tabs stay contextIsolation+sandbox; extension UI needs chrome.* in-page.
 */
function getAxisExtensionPopupGuestWebpreferencesAttr() {
  // Guest bridge must match Electron extension-page requirements.
  return [
    'contextIsolation=true',
    'nodeIntegration=false',
    'sandbox=true',
    'webSecurity=true',
    'accelerated2dCanvas=true',
    'enableWebGL=true',
    'enableWebGL2=true',
    'enableGpuRasterization=true',
    'enableZeroCopy=false',
    'enableHardwareAcceleration=true',
    'backgroundThrottling=false',
    'offscreen=false',
    'spellcheck=yes'
  ].join(',');
}

/** Load popup inside a guest webview as a last-resort fallback. */
function buildAxisExtensionPopupBridgeDataUrl(popupUrl, partition) {
  if (!popupUrl || typeof popupUrl !== 'string') {
    throw new Error('Invalid extension popup URL');
  }
  let parsed;
  try {
    parsed = new URL(popupUrl);
  } catch (_) {
    throw new Error('Invalid extension popup URL');
  }
  if (parsed.protocol !== 'chrome-extension:') {
    throw new Error('Invalid extension popup URL');
  }
  const part =
    typeof partition === 'string' && partition
      ? partition
      : AXIS_EXTENSION_SESSION_PARTITION;
  const partEsc = String(part)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const srcEsc = String(popupUrl)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const wp = getAxisExtensionPopupGuestWebpreferencesAttr().replace(/"/g, '&quot;');
  const html =
    '<!DOCTYPE html><html><head><meta charset="UTF-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
    'script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; ' +
    'child-src chrome-extension:; frame-src chrome-extension:;">' +
    '<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#ffffff;color:#1f1f1f;font:13px -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}' +
    'webview{display:flex;width:100%;height:100%;border:0;background:transparent}' +
    '#axis-ext-status{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:18px;box-sizing:border-box;color:#555;background:#ffffff}' +
    '#axis-ext-status.hidden{display:none}</style></head><body>' +
    '<div id="axis-ext-status">Loading extension…</div>' +
    `<webview src="${srcEsc}" partition="${partEsc}" allowpopups ` +
    `webpreferences="${wp}"></webview>` +
    '<script>(function(){var status=document.getElementById("axis-ext-status");var wv=document.querySelector("webview");function hide(){if(status)status.className="hidden";}function fail(e){if(!status)return;var msg=e&&e.errorDescription?e.errorDescription:"Could not load this extension popup.";status.className="";status.textContent=msg;}if(wv){wv.addEventListener("dom-ready",hide);wv.addEventListener("did-finish-load",hide);wv.addEventListener("did-fail-load",fail);setTimeout(function(){try{if(wv.getURL&&wv.getURL())hide();}catch(e){}},1200);}})();</script>' +
    '</body></html>';
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function attachAxisExtensionPopupShowHandlers(popupWin) {
  let shown = false;
  const reveal = () => {
    if (shown || popupWin.isDestroyed()) return;
    shown = true;
    try {
      popupWin.show();
      popupWin.focus();
    } catch (_) {
      /* ignore */
    }
  };
  popupWin.once('ready-to-show', reveal);
  popupWin.webContents.once('did-finish-load', () => {
    setImmediate(reveal);
  });
  popupWin.webContents.on('did-fail-load', (_event, _code, _desc, _url, isMainFrame) => {
    if (isMainFrame) reveal();
  });
  setTimeout(reveal, 2000);
}

async function fitAxisExtensionPopupToContent(popupWin) {
  if (!popupWin || popupWin.isDestroyed()) return;
  const measureJs = `(function(){
    try {
      var el = document.documentElement;
      var body = document.body;
      var w = Math.max(
        el ? el.scrollWidth : 0,
        el ? el.clientWidth : 0,
        body ? body.scrollWidth : 0,
        body ? body.clientWidth : 0,
        280
      );
      var h = Math.max(
        el ? el.scrollHeight : 0,
        el ? el.clientHeight : 0,
        body ? body.scrollHeight : 0,
        body ? body.clientHeight : 0,
        120
      );
      return {
        w: Math.min(800, Math.max(280, Math.ceil(w))),
        h: Math.min(720, Math.max(120, Math.ceil(h)))
      };
    } catch (e) { return null; }
  })();`;
  try {
    let size = null;
    const guestId = await popupWin.webContents.executeJavaScript(
      `(function(){
        try {
          var wv = document.querySelector('webview');
          if (!wv || typeof wv.getWebContentsId !== 'function') return 0;
          return wv.getWebContentsId() || 0;
        } catch (e) { return 0; }
      })();`,
      true
    ).catch(() => 0);
    if (guestId) {
      try {
        const { webContents } = require('electron');
        const guest = webContents.fromId(guestId);
        if (guest && !guest.isDestroyed()) {
          size = await guest.executeJavaScript(measureJs, true);
        }
      } catch (_) {}
    }
    if (!size) {
      size = await popupWin.webContents.executeJavaScript(measureJs, true);
    }
    if (size && size.w && size.h) {
      popupWin.setContentSize(size.w, size.h);
    }
  } catch (_) {}
}

function getAxisExtensionsDir() {
  return path.join(app.getPath('userData'), 'extensions');
}

function getAxisExtensionRuntimeDir() {
  return path.join(app.getPath('userData'), 'extension-runtime');
}

function makeExtensionRecordId(name) {
  const base = String(name || 'extension')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'extension';
  return `${base}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Infer Chrome Web Store / AMO listing token saved on install (backfill for older records). */
function inferStoreListingTokenForRecord(record) {
  if (!record || typeof record !== 'object') return '';
  const existing = String(record.storeListingToken || '').trim();
  if (existing) return existing;
  const extId = String(record.extensionId || '').trim().toLowerCase();
  if (/^[a-p]{32}$/.test(extId)) return extId;
  return '';
}

function normalizeStoredAxisExtensions(profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  const raw = getProfileStore(pid).get(AXIS_EXTENSIONS_STORE_KEY, []);
  const list = Array.isArray(raw) ? raw.filter((x) => x && typeof x === 'object') : [];
  let changed = false;
  const out = list.map((rec) => {
    const token = inferStoreListingTokenForRecord(rec);
    if (!token || token === String(rec.storeListingToken || '').trim()) return rec;
    changed = true;
    return { ...rec, storeListingToken: token };
  });
  if (changed) setStoredAxisExtensions(pid, out);
  return out;
}

function getStoredAxisExtensions(profileId = AXIS_DEFAULT_PROFILE_ID) {
  return normalizeStoredAxisExtensions(profileId);
}

function setStoredAxisExtensions(profileId, list) {
  getProfileStore(profileId).set(AXIS_EXTENSIONS_STORE_KEY, Array.isArray(list) ? list : []);
}

function getExtensionRuntimeState(profileId, recordId) {
  return axisExtensionRuntime.get(extensionRuntimeKey(profileId, recordId)) || {};
}

function setExtensionRuntimeState(profileId, recordId, state) {
  axisExtensionRuntime.set(extensionRuntimeKey(profileId, recordId), state);
}

function deleteExtensionRuntimeState(profileId, recordId) {
  axisExtensionRuntime.delete(extensionRuntimeKey(profileId, recordId));
}

async function readAxisExtensionManifest(extensionPath) {
  const manifestPath = path.join(extensionPath, 'manifest.json');
  const text = await fs.promises.readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(text);
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Invalid manifest.json');
  }
  if (!manifest.name || !manifest.version || !manifest.manifest_version) {
    throw new Error('manifest.json must include name, version, and manifest_version');
  }
  return manifest;
}

function getAxisManifestText(value, fallback = '') {
  if (typeof value === 'string' && value.trim()) return value.trim();
  return fallback;
}

/** Chrome manifest i18n placeholder, e.g. `__MSG_extName__`. */
const AXIS_MANIFEST_I18N_RE = /^__MSG_([A-Za-z0-9@_]+)__$/;

function parseManifestI18nKey(value) {
  if (typeof value !== 'string') return null;
  const m = value.trim().match(AXIS_MANIFEST_I18N_RE);
  return m ? m[1] : null;
}

const axisExtensionI18nMessagesCache = new Map();

function lookupI18nMessageEntry(messages, key) {
  if (!messages || !key) return '';
  const entry = messages[key];
  if (!entry) return '';
  if (typeof entry === 'string') return entry.trim();
  if (entry && typeof entry.message === 'string') return entry.message.trim();
  return '';
}

function normalizeExtensionLocaleTag(tag) {
  return String(tag || '')
    .trim()
    .replace(/-/g, '_')
    .toLowerCase();
}

function resolveExtensionLocaleDir(requested, availableDirs) {
  const want = normalizeExtensionLocaleTag(requested);
  if (!want) return null;
  return availableDirs.find((d) => normalizeExtensionLocaleTag(d) === want) || null;
}

async function loadExtensionI18nMessages(extensionPath, manifest) {
  const localesRoot = path.join(extensionPath, '_locales');
  let available = [];
  try {
    const entries = await fs.promises.readdir(localesRoot, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const msgPath = path.join(localesRoot, ent.name, 'messages.json');
      try {
        await fs.promises.access(msgPath);
        available.push(ent.name);
      } catch (_) {
        /* no messages.json */
      }
    }
  } catch (_) {
    return null;
  }
  if (available.length === 0) return null;

  const tryOrder = [];
  const def = typeof manifest?.default_locale === 'string' ? manifest.default_locale.trim() : '';
  if (def) tryOrder.push(def);
  for (const loc of ['en', 'en_US', 'en_GB', 'en-US', 'en-GB']) {
    if (!tryOrder.some((x) => normalizeExtensionLocaleTag(x) === normalizeExtensionLocaleTag(loc))) {
      tryOrder.push(loc);
    }
  }
  for (const loc of available) {
    if (!tryOrder.some((x) => normalizeExtensionLocaleTag(x) === normalizeExtensionLocaleTag(loc))) {
      tryOrder.push(loc);
    }
  }

  for (const localeTag of tryOrder) {
    const localeDir = resolveExtensionLocaleDir(localeTag, available);
    if (!localeDir) continue;
    try {
      const text = await fs.promises.readFile(
        path.join(localesRoot, localeDir, 'messages.json'),
        'utf8'
      );
      const data = JSON.parse(text);
      if (data && typeof data === 'object') return data;
    } catch (_) {
      /* try next locale */
    }
  }
  return null;
}

async function getExtensionI18nMessages(extensionPath, manifest) {
  const key = extensionPath || '';
  if (axisExtensionI18nMessagesCache.has(key)) {
    return axisExtensionI18nMessagesCache.get(key);
  }
  const messages = await loadExtensionI18nMessages(extensionPath, manifest);
  axisExtensionI18nMessagesCache.set(key, messages);
  return messages;
}

async function resolveAxisManifestString(raw, extensionPath, manifest, fallback = '') {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return fallback;
  const i18nKey = parseManifestI18nKey(text);
  if (!i18nKey || !extensionPath) return text;
  const messages = await getExtensionI18nMessages(extensionPath, manifest);
  let resolved = lookupI18nMessageEntry(messages, i18nKey);
  if (!resolved && i18nKey.includes('@')) {
    resolved = lookupI18nMessageEntry(messages, i18nKey.split('@')[0]);
  }
  if (resolved) return resolved;
  if (i18nKey) return fallback;
  return text;
}

/** Fix stored/display fields that still contain `__MSG_*__` after install or from older Axis versions. */
async function hydrateExtensionRecordManifestStrings(record, profileId = AXIS_DEFAULT_PROFILE_ID) {
  if (!record?.path) return record;
  const needsName = !!parseManifestI18nKey(record.name);
  const needsDesc = !!parseManifestI18nKey(record.description);
  if (!needsName && !needsDesc) return record;
  try {
    const manifest = await readAxisExtensionManifest(record.path);
    let name = record.name;
    let description = record.description;
    if (needsName) {
      name = await resolveAxisManifestString(record.name, record.path, manifest, 'Extension');
    }
    if (needsDesc) {
      description = await resolveAxisManifestString(record.description, record.path, manifest, '');
    }
    if (name === record.name && description === record.description) return record;
    const pid = sanitizeProfileId(profileId);
    const all = getStoredAxisExtensions(pid);
    const idx = all.findIndex((x) => x.id === record.id);
    if (idx >= 0) {
      all[idx] = { ...all[idx], name, description };
      setStoredAxisExtensions(pid, all);
    }
    return { ...record, name, description };
  } catch (_) {
    return record;
  }
}

function getAxisExtensionOptionsPage(manifest) {
  const page = manifest?.options_ui?.page || manifest?.options_page || '';
  return typeof page === 'string' ? page.replace(/^\/+/, '') : '';
}

function getAxisExtensionDefaultPopup(manifest) {
  if (!manifest || typeof manifest !== 'object') return '';
  const action = manifest.action;
  if (action && typeof action.default_popup === 'string' && action.default_popup.trim()) {
    return action.default_popup.replace(/^\/+/, '');
  }
  const ba = manifest.browser_action;
  if (ba && typeof ba.default_popup === 'string' && ba.default_popup.trim()) {
    return ba.default_popup.replace(/^\/+/, '');
  }
  const pa = manifest.page_action;
  if (pa && typeof pa.default_popup === 'string' && pa.default_popup.trim()) {
    return pa.default_popup.replace(/^\/+/, '');
  }
  return '';
}

function getAxisExtensionIconUrl(extensionPath, manifest) {
  const icons = manifest && manifest.icons && typeof manifest.icons === 'object' ? manifest.icons : null;
  if (!icons) return '';
  const sizes = Object.keys(icons)
    .map((s) => Number(s))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => b - a);
  for (const size of sizes) {
    const rel = icons[String(size)];
    if (typeof rel !== 'string') continue;
    const iconPath = path.join(extensionPath, rel);
    try {
      if (fs.existsSync(iconPath)) return pathToFileURL(iconPath).toString();
    } catch (_) {}
  }
  return '';
}

function convertMv3WebAccessibleResources(resources) {
  if (!Array.isArray(resources)) return resources;
  const out = [];
  for (const entry of resources) {
    if (typeof entry === 'string') {
      out.push(entry);
    } else if (entry && typeof entry === 'object' && Array.isArray(entry.resources)) {
      out.push(...entry.resources.filter((x) => typeof x === 'string'));
    }
  }
  return Array.from(new Set(out));
}

function getAxisExtensionApiShimSource() {
  return `
(function () {
  var root = typeof globalThis !== 'undefined' ? globalThis : self;
  // Never create a blank chrome object - that blocks Electron's real chrome.* injection.
  var chromeObj = root.chrome;
  if (!chromeObj) return;
  function eventStub() {
    return {
      addListener: function () {},
      removeListener: function () {},
      hasListener: function () { return false; }
    };
  }
  function noop() {
    var cb = arguments.length ? arguments[arguments.length - 1] : null;
    if (typeof cb === 'function') setTimeout(function () { cb(); }, 0);
  }
  chromeObj.action = chromeObj.action || {};
  ['setIcon', 'setBadgeText', 'setBadgeBackgroundColor', 'setTitle', 'setPopup', 'enable', 'disable'].forEach(function (key) {
    if (typeof chromeObj.action[key] !== 'function') chromeObj.action[key] = noop;
  });
  chromeObj.browserAction = chromeObj.browserAction || chromeObj.action;
  chromeObj.contextMenus = chromeObj.contextMenus || {};
  ['create', 'update', 'remove', 'removeAll'].forEach(function (key) {
    if (typeof chromeObj.contextMenus[key] !== 'function') chromeObj.contextMenus[key] = noop;
  });
  chromeObj.contextMenus.onClicked = chromeObj.contextMenus.onClicked || eventStub();
  chromeObj.scripting = chromeObj.scripting || {};
  if (typeof chromeObj.scripting.executeScript !== 'function') {
    chromeObj.scripting.executeScript = function (_details, callback) {
      if (typeof callback === 'function') setTimeout(function () { callback([]); }, 0);
      return Promise.resolve([]);
    };
  }
  if (typeof chromeObj.scripting.insertCSS !== 'function') chromeObj.scripting.insertCSS = noop;
  if (typeof chromeObj.scripting.removeCSS !== 'function') chromeObj.scripting.removeCSS = noop;
  chromeObj.fontSettings = chromeObj.fontSettings || {};
  if (typeof chromeObj.fontSettings.getFontList !== 'function') {
    chromeObj.fontSettings.getFontList = function (callback) {
      if (typeof callback === 'function') setTimeout(function () { callback([]); }, 0);
    };
  }
  chromeObj.windows = chromeObj.windows || {};
  if (typeof chromeObj.windows.getAll !== 'function') {
    chromeObj.windows.getAll = function (_query, callback) {
      if (typeof _query === 'function') callback = _query;
      if (typeof callback === 'function') setTimeout(function () { callback([]); }, 0);
    };
  }
  if (typeof chromeObj.windows.update !== 'function') chromeObj.windows.update = noop;
  if (typeof chromeObj.windows.create !== 'function') chromeObj.windows.create = noop;
  if (chromeObj.runtime && typeof chromeObj.runtime.setUninstallURL !== 'function') {
    chromeObj.runtime.setUninstallURL = noop;
  }
})();`;
}

/** Permissions Electron rejects (ExtensionLoadWarning / load failures). */
const AXIS_UNSUPPORTED_EXTENSION_PERMISSIONS = new Set([
  'contextMenus',
  'notifications',
  'webNavigation',
  'contentSettings',
  'identity',
  'tts',
  'cookies',
  'sidePanel',
  'fontSettings',
  'proxy',
  'privacy',
  'browsingData',
  'history',
  'topSites',
  'bookmarks',
  'downloads',
  'pageCapture',
  'nativeMessaging',
  'geolocation',
  'tabCapture',
  'scripting',
  'declarativeNetRequest',
  'declarativeNetRequestFeedback',
  'declarativeNetRequestWithHostAccess'
]);

function manifestHasUnsupportedPermissions(manifest) {
  if (!manifest || typeof manifest !== 'object') return false;
  const all = [
    ...(Array.isArray(manifest.permissions) ? manifest.permissions : []),
    ...(Array.isArray(manifest.optional_permissions) ? manifest.optional_permissions : [])
  ];
  return all.some((p) => typeof p === 'string' && AXIS_UNSUPPORTED_EXTENSION_PERMISSIONS.has(p));
}

function filterAxisExtensionPermissions(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(
    (p) => typeof p === 'string' && p && !AXIS_UNSUPPORTED_EXTENSION_PERMISSIONS.has(p)
  );
}

/** MV3 copy with permissions Electron rejects stripped (keeps service workers). */
async function prepareAxisExtensionSanitizedMv3Path(record, manifest) {
  if (!record?.path || !manifest || typeof manifest !== 'object') return '';
  const perms = filterAxisExtensionPermissions(manifest.permissions);
  const optPerms = filterAxisExtensionPermissions(manifest.optional_permissions);
  const origPerms = Array.isArray(manifest.permissions) ? manifest.permissions.length : 0;
  const origOpt = Array.isArray(manifest.optional_permissions) ? manifest.optional_permissions.length : 0;
  const forceSanitize = manifestHasUnsupportedPermissions(manifest);
  if (!forceSanitize && perms.length === origPerms && optPerms.length === origOpt) return '';
  const runtimeRoot = getAxisExtensionRuntimeDir();
  const safeId = `${String(record.id || 'extension').replace(/[^a-zA-Z0-9._-]/g, '-')}-mv3san`;
  const cleanPath = path.join(runtimeRoot, safeId);
  await fs.promises.rm(cleanPath, { recursive: true, force: true }).catch(() => {});
  await fs.promises.mkdir(runtimeRoot, { recursive: true });
  await fs.promises.cp(record.path, cleanPath, { recursive: true, force: true, errorOnExist: false });
  const cleanManifest = { ...manifest, permissions: perms };
  if (optPerms.length) cleanManifest.optional_permissions = optPerms;
  else delete cleanManifest.optional_permissions;
  await fs.promises.writeFile(
    path.join(cleanPath, 'manifest.json'),
    JSON.stringify(cleanManifest, null, 2),
    'utf8'
  );
  return cleanPath;
}

async function prepareAxisExtensionLoadPath(record, manifest, opts = {}) {
  const force = opts && opts.force === true;
  if (!record?.path || !manifest || manifest.manifest_version !== 3) {
    return record?.path || '';
  }
  const serviceWorker = manifest.background?.service_worker;
  // Only rewrite automatically for service workers (Electron cannot run them).
  // action / host_permissions alone are tried native-first, then force-compat on failure.
  const needsCompat = force || !!serviceWorker;
  if (!needsCompat) return record.path;

  const runtimeRoot = getAxisExtensionRuntimeDir();
  const safeId = String(record.id || 'extension').replace(/[^a-zA-Z0-9._-]/g, '-');
  const compatPath = path.join(runtimeRoot, safeId);
  await fs.promises.rm(compatPath, { recursive: true, force: true }).catch(() => {});
  await fs.promises.mkdir(runtimeRoot, { recursive: true });
  await fs.promises.cp(record.path, compatPath, {
    recursive: true,
    force: true,
    errorOnExist: false
  });

  const compatManifest = { ...manifest, manifest_version: 2 };
  const shimFile = 'axis_extension_api_shim.js';
  await fs.promises.writeFile(path.join(compatPath, shimFile), getAxisExtensionApiShimSource(), 'utf8');

  if (manifest.action && typeof manifest.action === 'object') {
    compatManifest.browser_action = {
      ...(manifest.browser_action && typeof manifest.browser_action === 'object' ? manifest.browser_action : {}),
      ...manifest.action
    };
  }
  delete compatManifest.action;

  const permissions = new Set(filterAxisExtensionPermissions(manifest.permissions));
  if (Array.isArray(manifest.host_permissions)) {
    for (const p of manifest.host_permissions) {
      if (typeof p === 'string') permissions.add(p);
    }
  }
  compatManifest.permissions = Array.from(permissions);
  delete compatManifest.host_permissions;

  const optionalPermissions = new Set(
    filterAxisExtensionPermissions(manifest.optional_permissions)
  );
  if (Array.isArray(manifest.optional_host_permissions)) {
    for (const p of manifest.optional_host_permissions) {
      if (typeof p === 'string') optionalPermissions.add(p);
    }
  }
  delete compatManifest.optional_permissions;
  if (optionalPermissions.size > 0) {
    compatManifest.optional_permissions = Array.from(optionalPermissions);
  }
  delete compatManifest.optional_host_permissions;

  if (Array.isArray(manifest.web_accessible_resources)) {
    compatManifest.web_accessible_resources = convertMv3WebAccessibleResources(
      manifest.web_accessible_resources
    );
  }
  if (Array.isArray(manifest.content_scripts)) {
    compatManifest.content_scripts = manifest.content_scripts.map((script) => {
      if (!script || typeof script !== 'object') return script;
      const copy = { ...script };
      delete copy.world;
      return copy;
    });
  }

  if (serviceWorker) {
    if (manifest.background?.type === 'module') {
      // Chromium reserves filenames that start with "_".
      const bgPage = 'axis_mv3_background.html';
      await fs.promises.writeFile(
        path.join(compatPath, bgPage),
        `<!doctype html><meta charset="utf-8"><script src="${shimFile}"></script><script type="module" src="${String(serviceWorker).replace(/"/g, '&quot;')}"></script>`,
        'utf8'
      );
      compatManifest.background = { page: bgPage, persistent: false };
    } else {
      compatManifest.background = { scripts: [shimFile, serviceWorker], persistent: false };
    }
  } else if (manifest.background?.scripts && Array.isArray(manifest.background.scripts)) {
    compatManifest.background = {
      ...manifest.background,
      scripts: [shimFile, ...manifest.background.scripts]
    };
  }

  // MV3 action commands → MV2 browser_action commands.
  if (compatManifest.commands && typeof compatManifest.commands === 'object') {
    const cmds = { ...compatManifest.commands };
    if (cmds._execute_action) {
      cmds._execute_browser_action = cmds._execute_action;
      delete cmds._execute_action;
    }
    compatManifest.commands = cmds;
  }

  // MV3 side_panel is unsupported in Electron - drop so load warnings stay quiet.
  delete compatManifest.side_panel;
  delete compatManifest.sidePanel;

  if (
    compatManifest.content_security_policy &&
    typeof compatManifest.content_security_policy === 'object'
  ) {
    compatManifest.content_security_policy =
      compatManifest.content_security_policy.extension_pages ||
      "script-src 'self'; object-src 'self'";
  }

  await fs.promises.writeFile(
    path.join(compatPath, 'manifest.json'),
    JSON.stringify(compatManifest, null, 2),
    'utf8'
  );
  return compatPath;
}

function parseChromeWebStoreExtensionId(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const compact = s.replace(/\s+/g, '');
  const onlyId = /^([a-p]{32})$/i.exec(compact);
  if (onlyId) return onlyId[1].toLowerCase();
  try {
    const u = new URL(compact.includes('://') ? compact : `https://${compact}`);
    const parts = u.pathname.split('/').filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      const seg = parts[i];
      if (seg && /^[a-p]{32}$/i.test(seg)) return seg.toLowerCase();
    }
  } catch (_) {}
  return null;
}

/** Mozilla Add-ons slug / numeric id from URL or plain slug (not used for 32-char Chrome IDs - caller handles that first). */
function parseFirefoxAmoAddonKey(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const compact = s.replace(/\s+/g, '');
  try {
    const u = new URL(compact.includes('://') ? compact : `https://${compact}`);
    const host = (u.hostname || '').replace(/^www\./i, '').toLowerCase();
    if (host === 'addons.mozilla.org') {
      const parts = u.pathname.split('/').filter(Boolean);
      const ai = parts.indexOf('addon');
      if (ai >= 0 && parts[ai + 1]) {
        const key = decodeURIComponent(parts[ai + 1]);
        if (key && /^[a-zA-Z0-9._-]+$/.test(key)) return key;
      }
    }
  } catch (_) {
    /* ignore */
  }
  if (/[:/]/i.test(compact)) return null;
  if (/^[a-p]{32}$/i.test(compact)) return null;
  if (/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,249}$/.test(compact)) return compact;
  return null;
}

async function fetchXpiBufferForFirefoxAmo(addonKey) {
  const key = String(addonKey || '').trim();
  if (!key) throw new Error('Invalid Firefox add-on');
  const apiUrl = `https://addons.mozilla.org/api/v5/addons/addon/${encodeURIComponent(key)}/`;
  const res = await fetch(apiUrl, {
    headers: {
      Accept: 'application/json',
      'User-Agent': `AxisBrowser/${app.getVersion?.() || '1.0'}`
    }
  });
  if (!res.ok) {
    throw new Error(
      `Mozilla Add-ons API error (${res.status}). Check the add-on URL or slug - the listing may be missing or restricted.`
    );
  }
  const data = await res.json();
  const fileUrl = data?.current_version?.file?.url;
  if (!fileUrl || typeof fileUrl !== 'string') {
    throw new Error('This add-on has no public file URL (it may be Android-only or not approved).');
  }
  const xpiRes = await fetch(fileUrl, {
    redirect: 'follow',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0',
      Accept: 'application/x-xpinstall,*/*'
    }
  });
  if (!xpiRes.ok) {
    throw new Error(`XPI download failed (${xpiRes.status}). Try again or install an unpacked copy.`);
  }
  const buf = Buffer.from(await xpiRes.arrayBuffer());
  if (buf.length < 200) {
    throw new Error('Download was too small - the add-on file may be unavailable.');
  }
  return buf;
}

function extractZipSafelyTo(zip, destDir) {
  const root = path.resolve(destDir);
  const entries = typeof zip.getEntries === 'function' ? zip.getEntries() : [];
  for (const entry of entries) {
    const name = String(entry.entryName || entry.name || '');
    if (!isZipEntryPathSafe(root, name)) {
      throw new Error('Archive contains an unsafe path');
    }
  }
  zip.extractAllTo(destDir, true);
}

function getAxisLibraryRootDirs() {
  return getAxisLibraryRootDirsHelper();
}

function isPathInsideAxisLibraryRoots(filePath) {
  return isPathInsideAxisLibraryRootsHelper(filePath);
}

async function installAxisExtensionFromXpiBuffer(
  xpiBuffer,
  profileId = AXIS_DEFAULT_PROFILE_ID,
  storeListingToken = ''
) {
  const tempRoot = path.join(os.tmpdir(), `axis-ext-xpi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const unpackedDir = path.join(tempRoot, 'unpacked');
  await fs.promises.mkdir(unpackedDir, { recursive: true });
  try {
    const zip = new (getAdmZip())(xpiBuffer);
    extractZipSafelyTo(zip, unpackedDir);
    return await commitAxisExtensionInstall(unpackedDir, profileId, {
      storeListingToken
    });
  } finally {
    await fs.promises.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

async function installExtensionFromStoreUrlOrId(rawInput, profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  const s = String(rawInput || '').trim();
  const compact = s.replace(/\s+/g, '');
  const listingToken = resolveStoreListingTokenForInput(rawInput);

  if (/addons\.mozilla\.org/i.test(s)) {
    const mozKey = parseFirefoxAmoAddonKey(rawInput);
    if (!mozKey) {
      throw new Error('Could not read the add-on slug from this Mozilla Add-ons URL.');
    }
    const xpi = await fetchXpiBufferForFirefoxAmo(mozKey);
    return installAxisExtensionFromXpiBuffer(xpi, pid, listingToken || `amo:${mozKey.toLowerCase()}`);
  }

  if (/^[a-p]{32}$/i.test(compact)) {
    const crx = await fetchCrxBufferForExtensionId(compact.toLowerCase());
    return installAxisExtensionFromCrxBuffer(crx, pid, listingToken || compact.toLowerCase());
  }

  const firefoxKey = parseFirefoxAmoAddonKey(rawInput);
  if (firefoxKey) {
    const xpi = await fetchXpiBufferForFirefoxAmo(firefoxKey);
    return installAxisExtensionFromXpiBuffer(xpi, pid, listingToken || `amo:${firefoxKey.toLowerCase()}`);
  }

  return installAxisExtensionFromChromeWebStoreInput(rawInput, pid, listingToken);
}

/** CRX2 / CRX3: payload after header is a ZIP of the unpacked extension. */
function extractZipPayloadFromCrx(crxBuffer) {
  if (!Buffer.isBuffer(crxBuffer) || crxBuffer.length < 16) {
    throw new Error('Invalid .crx file (too small)');
  }
  const magic = crxBuffer.toString('utf8', 0, 4);
  if (magic !== 'Cr24') {
    throw new Error('Not a Chrome extension package (.crx). Expected Cr24 header.');
  }
  const ver = crxBuffer.readUInt32LE(4);
  let zipStart;
  if (ver === 2) {
    const keySize = crxBuffer.readUInt32LE(8);
    const sigSize = crxBuffer.readUInt32LE(12);
    zipStart = 16 + keySize + sigSize;
  } else if (ver === 3) {
    const headerSize = crxBuffer.readUInt32LE(8);
    zipStart = 12 + headerSize;
  } else {
    throw new Error(`Unsupported CRX version (${ver}). Try installing unpacked instead.`);
  }
  if (zipStart >= crxBuffer.length) {
    throw new Error('Invalid .crx layout');
  }
  return crxBuffer.subarray(zipStart);
}

async function fetchCrxBufferForExtensionId(extensionId) {
  const id = String(extensionId || '').toLowerCase();
  if (!/^[a-p]{32}$/.test(id)) {
    throw new Error('Invalid extension ID');
  }
  const chromeVer = process.versions.chrome || '131.0.0.0';
  const params = new URLSearchParams({
    response: 'redirect',
    prodversion: chromeVer,
    acceptformat: 'crx2,crx3',
    x: `id=${id}&installsource=ondemand&uc`
  });
  const url = `https://clients2.google.com/service/update2/crx?${params.toString()}`;
  const res = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVer} Safari/537.36`,
      'Accept': '*/*'
    }
  });
  if (!res.ok) {
    throw new Error(
      `Chrome Web Store download failed (${res.status}). The extension may be restricted, region-blocked, or the ID may be wrong.`
    );
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 200) {
    throw new Error('Download was too small. Google may have refused this request - try Install .crx or unpacked.');
  }
  return buf;
}

/** Chrome Web Store id or `amo:slug` for matching store listing pages to installed add-ons. */
function resolveStoreListingTokenForInput(rawInput) {
  const s = String(rawInput || '').trim();
  if (/addons\.mozilla\.org/i.test(s)) {
    const mozKey = parseFirefoxAmoAddonKey(rawInput);
    return mozKey ? `amo:${mozKey.toLowerCase()}` : null;
  }
  const compact = s.replace(/\s+/g, '');
  if (/^[a-p]{32}$/i.test(compact)) return compact.toLowerCase();
  const firefoxKey = parseFirefoxAmoAddonKey(rawInput);
  if (firefoxKey) return `amo:${firefoxKey.toLowerCase()}`;
  const extId = parseChromeWebStoreExtensionId(rawInput);
  return extId || null;
}

async function commitAxisExtensionInstall(sourceDir, profileId = AXIS_DEFAULT_PROFILE_ID, opts = {}) {
  const pid = sanitizeProfileId(profileId);
  const manifest = await readAxisExtensionManifest(sourceDir);
  const displayName = await resolveAxisManifestString(
    manifest.name,
    sourceDir,
    manifest,
    'Extension'
  );
  const displayDescription = await resolveAxisManifestString(
    manifest.description,
    sourceDir,
    manifest,
    ''
  );
  await fs.promises.mkdir(getAxisExtensionsDir(), { recursive: true });
  const id = makeExtensionRecordId(displayName);
  const destPath = path.join(getAxisExtensionsDir(), id);
  await fs.promises.cp(sourceDir, destPath, {
    recursive: true,
    errorOnExist: false,
    force: true
  });
  axisExtensionI18nMessagesCache.set(destPath, await getExtensionI18nMessages(sourceDir, manifest));
  const storeListingToken =
    typeof opts.storeListingToken === 'string' ? opts.storeListingToken.trim() : '';
  const record = {
    id,
    extensionId: '',
    name: displayName,
    version: getAxisManifestText(manifest.version),
    description: displayDescription,
    manifestVersion: manifest.manifest_version,
    enabled: true,
    path: destPath,
    iconUrl: getAxisExtensionIconUrl(destPath, manifest),
    optionsPage: getAxisExtensionOptionsPage(manifest),
    popupPage: getAxisExtensionDefaultPopup(manifest),
    installedAt: Date.now(),
    storeListingToken: storeListingToken || ''
  };
  const all = getStoredAxisExtensions(pid);
  all.push(record);
  setStoredAxisExtensions(pid, all);
  const loaded = await loadAxisExtensionRecord(record, pid);
  if (loaded.error) {
    await fs.promises.rm(destPath, { recursive: true, force: true }).catch(() => {});
    setStoredAxisExtensions(pid, getStoredAxisExtensions(pid).filter((x) => x.id !== id));
    throw new Error(loaded.error);
  }
  broadcastSettingsUpdated(pid);
  try {
    createMenu();
  } catch (_) {}
  return { extension: loaded, extensions: await listAxisExtensions(pid) };
}

async function installAxisExtensionFromCrxBuffer(
  crxBuffer,
  profileId = AXIS_DEFAULT_PROFILE_ID,
  storeListingToken = ''
) {
  const zipBuf = extractZipPayloadFromCrx(crxBuffer);
  const tempRoot = path.join(os.tmpdir(), `axis-ext-crx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const unpackedDir = path.join(tempRoot, 'unpacked');
  await fs.promises.mkdir(unpackedDir, { recursive: true });
  try {
    const zip = new (getAdmZip())(zipBuf);
    extractZipSafelyTo(zip, unpackedDir);
    return await commitAxisExtensionInstall(unpackedDir, profileId, {
      storeListingToken
    });
  } finally {
    await fs.promises.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
  }
}

async function installAxisExtensionFromChromeWebStoreInput(
  rawInput,
  profileId = AXIS_DEFAULT_PROFILE_ID,
  storeListingToken = ''
) {
  const extId = parseChromeWebStoreExtensionId(rawInput);
  if (!extId) {
    throw new Error(
      'Paste a Chrome Web Store link (chromewebstore.google.com / chrome.google.com) or the 32-character extension ID (letters a-p only).'
    );
  }
  const crx = await fetchCrxBufferForExtensionId(extId);
  return installAxisExtensionFromCrxBuffer(crx, profileId, storeListingToken || extId);
}

function toAxisExtensionView(record, profileId = AXIS_DEFAULT_PROFILE_ID) {
  const rt = getExtensionRuntimeState(profileId, record.id);
  const loadedId = rt.loadedId || record.extensionId || '';
  const activeExtensionId = rt.loadedId || '';
  const optionsPath = record.optionsPage || '';
  const popupPath = record.popupPage || '';
  return {
    id: record.id,
    extensionId: loadedId,
    name: record.name || 'Extension',
    version: record.version || '',
    description: record.description || '',
    enabled: record.enabled !== false,
    loaded: !!rt.loadedId,
    error: rt.error || '',
    installPath: record.path || '',
    iconUrl: record.iconUrl || '',
    optionsUrl: activeExtensionId && optionsPath ? `chrome-extension://${activeExtensionId}/${optionsPath}` : '',
    popupUrl: activeExtensionId && popupPath ? `chrome-extension://${activeExtensionId}/${popupPath}` : '',
    installedAt: record.installedAt || 0,
    manifestVersion: record.manifestVersion || null,
    storeListingToken: record.storeListingToken || ''
  };
}

async function loadAxisExtensionRecord(record, profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  if (!record || record.enabled === false) return toAxisExtensionView(record, pid);
  const existing = getExtensionRuntimeState(pid, record.id);
  if (existing?.loadedId) return toAxisExtensionView(record, pid);

  try {
    const manifest = await readAxisExtensionManifest(record.path);
    const extSession = getAxisExtensionSession(pid);
    const loadExtension =
      extSession.extensions && typeof extSession.extensions.loadExtension === 'function'
        ? extSession.extensions.loadExtension.bind(extSession.extensions)
        : extSession.loadExtension.bind(extSession);

    let ext = null;
    let lastErr = null;
    /* Electron 45 runs Manifest V3 service workers. Load the real package first.
       The MV2 rewrite is only a fallback when that load throws. */
    const hasServiceWorker =
      manifest.manifest_version === 3 && !!manifest.background?.service_worker;
    const pathsToTry = [];
    let sanPath = '';
    const unsupportedPerms = manifestHasUnsupportedPermissions(manifest);
    try {
      sanPath = await prepareAxisExtensionSanitizedMv3Path(record, manifest);
    } catch (_) {}
    /* Never hand Electron the store folder when it contains permissions Electron does not know.
       That load is what prints "Permission is unknown" even if a clean copy exists. */
    if (unsupportedPerms) {
      if (sanPath) pathsToTry.push(sanPath);
    } else if (record.path) {
      pathsToTry.push(record.path);
    }
    if (hasServiceWorker) {
      try {
        const compatPath = await prepareAxisExtensionLoadPath(record, manifest, { force: true });
        if (compatPath && !pathsToTry.includes(compatPath)) pathsToTry.push(compatPath);
      } catch (_) {}
    }
    for (const loadPath of pathsToTry) {
      try {
        ext = await loadExtension(loadPath, { allowFileAccess: true });
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        ext = null;
      }
    }
    if (!ext && manifest.manifest_version === 3 && !hasServiceWorker) {
      const compatPath = await prepareAxisExtensionLoadPath(record, manifest, { force: true });
      if (compatPath && compatPath !== record.path) {
        try {
          ext = await loadExtension(compatPath, { allowFileAccess: true });
          lastErr = null;
        } catch (compatErr) {
          lastErr = compatErr;
        }
      }
    }
    if (!ext) throw lastErr || new Error('Failed to load extension');

    const next = {
      ...record,
      extensionId: ext.id,
      name: await resolveAxisManifestString(
        manifest.name,
        record.path,
        manifest,
        ext.name || record.name || 'Extension'
      ),
      version: getAxisManifestText(manifest.version, record.version),
      description: await resolveAxisManifestString(
        manifest.description,
        record.path,
        manifest,
        record.description || ''
      ),
      manifestVersion: manifest.manifest_version,
      optionsPage: getAxisExtensionOptionsPage(manifest),
      popupPage: getAxisExtensionDefaultPopup(manifest),
      iconUrl: getAxisExtensionIconUrl(record.path, manifest)
    };
    setExtensionRuntimeState(pid, record.id, { loadedId: ext.id, error: '' });
    const all = getStoredAxisExtensions(pid);
    const idx = all.findIndex((x) => x.id === record.id);
    if (idx >= 0) {
      all[idx] = next;
      setStoredAxisExtensions(pid, all);
    }
    return toAxisExtensionView(next, pid);
  } catch (error) {
    setExtensionRuntimeState(pid, record.id, {
      loadedId: '',
      error: error && error.message ? error.message : String(error)
    });
    return toAxisExtensionView(record, pid);
  }
}

function unloadAxisExtensionRecord(record, profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  if (!record) return;
  const popupKey = extensionRuntimeKey(pid, record.id);
  const prevWin = axisExtensionPopupByRecordId.get(popupKey);
  if (prevWin && !prevWin.isDestroyed()) {
    try {
      prevWin.close();
    } catch (_) {}
    axisExtensionPopupByRecordId.delete(popupKey);
  }
  const rt = getExtensionRuntimeState(pid, record.id);
  const extensionId = rt?.loadedId || record.extensionId;
  if (extensionId) {
    try {
      const sess = getAxisExtensionSession(pid);
      if (sess.extensions && typeof sess.extensions.removeExtension === 'function') {
        sess.extensions.removeExtension(extensionId);
      } else if (typeof sess.removeExtension === 'function') {
        sess.removeExtension(extensionId);
      }
    } catch (_) {}
  }
  setExtensionRuntimeState(pid, record.id, { loadedId: '', error: '' });
}

async function loadStoredAxisExtensionsForProfile(profileId) {
  const pid = sanitizeProfileId(profileId);
  const all = getStoredAxisExtensions(pid);
  for (const record of all) {
    await hydrateExtensionRecordManifestStrings(record, pid);
  }
  for (const record of getStoredAxisExtensions(pid)) {
    if (record.enabled === false) continue;
    await loadAxisExtensionRecord(record, pid);
  }
  broadcastExtensionsReady(pid);
}

async function loadAllProfileExtensions() {
  for (const p of listAxisProfiles()) {
    await migrateAxisExtensionPopupPagesIfNeeded(p.id);
    await loadStoredAxisExtensionsForProfile(p.id);
  }
}

async function migrateAxisExtensionPopupPagesIfNeeded(profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  const all = getStoredAxisExtensions(pid);
  let changed = false;
  const out = await Promise.all(
    all.map(async (rec) => {
      if (rec.popupPage !== undefined) return rec;
      changed = true;
      try {
        const manifest = await readAxisExtensionManifest(rec.path);
        return {
          ...rec,
          popupPage: getAxisExtensionDefaultPopup(manifest) || ''
        };
      } catch (_) {
        return { ...rec, popupPage: '' };
      }
    })
  );
  if (changed) setStoredAxisExtensions(pid, out);
}

async function listAxisExtensions(profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  const all = getStoredAxisExtensions(pid);
  const out = [];
  for (const rec of all) {
    const hydrated = await hydrateExtensionRecordManifestStrings(rec, pid);
    out.push(toAxisExtensionView(hydrated, pid));
  }
  return out;
}

/**
 * Whether this profile already has an extension from a store listing URL / token.
 * Reads persisted profile store (works immediately after app restart).
 */
async function resolveStoreListingInstallStatus(profileId, rawUrlOrToken) {
  const pid = sanitizeProfileId(profileId);
  let token = '';
  const raw = String(rawUrlOrToken || '').trim();
  if (/^amo:[a-z0-9._-]+$/i.test(raw)) {
    token = raw.toLowerCase();
  } else if (/^[a-p]{32}$/i.test(raw.replace(/\s+/g, ''))) {
    token = raw.replace(/\s+/g, '').toLowerCase();
  } else if (raw) {
    token = resolveStoreListingTokenForInput(raw) || '';
  }
  if (!token) {
    return { installed: false, token: '', name: '', version: '', extensionRecordId: '' };
  }
  const cwsId = token.startsWith('amo:') ? null : token;
  const all = getStoredAxisExtensions(pid);
  let match = null;
  for (const rec of all) {
    const listing = String(rec.storeListingToken || '').trim();
    if (listing && listing === token) {
      match = rec;
      break;
    }
    if (cwsId) {
      const extId = String(rec.extensionId || '').trim().toLowerCase();
      if (extId && extId === cwsId) {
        match = rec;
        break;
      }
    }
  }
  if (!match) {
    return { installed: false, token, name: '', version: '', extensionRecordId: '' };
  }
  const hydrated = await hydrateExtensionRecordManifestStrings(match, pid);
  const view = toAxisExtensionView(hydrated, pid);
  return {
    installed: true,
    token,
    name: view.name || '',
    version: view.version || '',
    extensionRecordId: view.id || ''
  };
}

async function installAxisExtensionFromFolder(ownerWindow, profileId) {
  const pid =
    profileId ||
    (ownerWindow && !ownerWindow.isDestroyed()
      ? sanitizeProfileId(ownerWindow.__axisProfileId)
      : AXIS_DEFAULT_PROFILE_ID);
  const dialogOptions = {
    title: uiT('ext.installTitle'),
    message: uiT('ext.installFolder'),
    properties: ['openDirectory']
  };
  const result = ownerWindow
    ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
    : await dialog.showOpenDialog(dialogOptions);
  if (result.canceled || !result.filePaths || !result.filePaths[0]) {
    return { canceled: true, extensions: await listAxisExtensions(pid) };
  }

  const sourcePath = result.filePaths[0];
  const out = await commitAxisExtensionInstall(sourcePath, pid);
  return { canceled: false, ...out };
}

async function installAxisExtensionFromCrxFile(ownerWindow, profileId) {
  const pid =
    profileId ||
    (ownerWindow && !ownerWindow.isDestroyed()
      ? sanitizeProfileId(ownerWindow.__axisProfileId)
      : AXIS_DEFAULT_PROFILE_ID);
  const dialogOptions = {
    title: uiT('ext.installCrxTitle'),
    message: uiT('ext.installCrx'),
    properties: ['openFile'],
    filters: [{ name: 'Chrome Extension', extensions: ['crx'] }, { name: 'All Files', extensions: ['*'] }]
  };
  const result = ownerWindow
    ? await dialog.showOpenDialog(ownerWindow, dialogOptions)
    : await dialog.showOpenDialog(dialogOptions);
  if (result.canceled || !result.filePaths || !result.filePaths[0]) {
    return { canceled: true, extensions: await listAxisExtensions(pid) };
  }
  const crxBuf = await fs.promises.readFile(result.filePaths[0]);
  const out = await installAxisExtensionFromCrxBuffer(crxBuf, pid);
  return { canceled: false, ...out };
}

async function setAxisExtensionEnabled(id, enabled, profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  const all = getStoredAxisExtensions(pid);
  const idx = all.findIndex((x) => x.id === id);
  if (idx < 0) throw new Error('Extension not found');
  all[idx] = { ...all[idx], enabled: !!enabled };
  setStoredAxisExtensions(pid, all);
  if (enabled) {
    await loadAxisExtensionRecord(all[idx], pid);
  } else {
    unloadAxisExtensionRecord(all[idx], pid);
  }
  broadcastSettingsUpdated(pid);
  try {
    createMenu();
  } catch (_) {}
  return await listAxisExtensions(pid);
}

async function removeAxisExtension(id, profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  const all = getStoredAxisExtensions(pid);
  const record = all.find((x) => x.id === id);
  if (!record) throw new Error('Extension not found');
  unloadAxisExtensionRecord(record, pid);
  setStoredAxisExtensions(pid, all.filter((x) => x.id !== id));
  try {
    const root = getAxisExtensionsDir();
    const rel = path.relative(root, record.path || '');
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      await fs.promises.rm(record.path, { recursive: true, force: true });
    }
  } catch (_) {}
  deleteExtensionRuntimeState(pid, id);
  broadcastSettingsUpdated(pid);
  try {
    createMenu();
  } catch (_) {}
  return await listAxisExtensions(pid);
}

function isLoadedAxisChromeExtensionId(extensionId) {
  const id = String(extensionId || '').trim();
  if (!id) return false;
  for (const state of axisExtensionRuntime.values()) {
    if (state && state.loadedId && String(state.loadedId) === id) return true;
  }
  try {
    for (const p of listAxisProfiles()) {
      const sess = getAxisExtensionSession(p.id);
      const all =
        sess && typeof sess.getAllExtensions === 'function' ? sess.getAllExtensions() : null;
      if (!all) continue;
      if (all[id]) return true;
      for (const ext of Object.values(all)) {
        if (ext && ext.id === id) return true;
      }
    }
  } catch (_) {}
  return false;
}

function isSafeChromeExtensionUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'chrome-extension:') return false;
    return isLoadedAxisChromeExtensionId(u.hostname);
  } catch {
    return false;
  }
}

function getAxisExtensionPageWebPreferences(extSession) {
  return {
    session: extSession,
    preload: path.join(__dirname, 'extension-popup-preload.js'),
    // Electron only injects chrome.* into extension pages with isolation+sandbox.
    // contextIsolation:false causes chrome-extension:// loads to fail (ERR_FAILED).
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    webviewTag: false,
    backgroundThrottling: false,
    spellcheck: false
  };
}

function getAxisExtensionPopupWebPreferences(extSession) {
  return {
    ...getAxisExtensionPageWebPreferences(extSession),
    webviewTag: true
  };
}

async function readAxisExtensionPopupDefaultSize(record) {
  try {
    const manifest = await readAxisExtensionManifest(record?.path);
    if (!manifest) return null;
    const action = manifest.action || manifest.browser_action || {};
    const popupPath = action.default_popup;
    if (!popupPath || !record?.path) return null;
    const htmlPath = path.join(record.path, popupPath);
    const raw = await fs.promises.readFile(htmlPath, 'utf8').catch(() => '');
    const m = raw.match(/width\s*:\s*(\d+)px/i) || raw.match(/min-width\s*:\s*(\d+)px/i);
    const mh = raw.match(/height\s*:\s*(\d+)px/i) || raw.match(/min-height\s*:\s*(\d+)px/i);
    const w = m ? Number(m[1]) : 0;
    const h = mh ? Number(mh[1]) : 0;
    if (w > 0 && h > 0) return { w: Math.min(900, w + 8), h: Math.min(900, h + 8) };
  } catch (_) {}
  return null;
}

function attachAxisExtensionPageOpenHandler(win, profileId, ownerWindow) {
  if (!win || win.isDestroyed()) return;
  try {
    win.webContents.setWindowOpenHandler(({ url }) => {
      const target = String(url || '');
      if (isSafeChromeExtensionUrl(target)) {
        const owner = ownerWindow && !ownerWindow.isDestroyed() ? ownerWindow : win.getParentWindow();
        void openAxisExtensionPageUrl(target, profileId, owner || undefined).catch(() => {});
        return { action: 'deny' };
      }
      if (/^https:\/\//i.test(target)) {
        const owner = ownerWindow && !ownerWindow.isDestroyed() ? ownerWindow : win.getParentWindow();
        if (owner && !owner.isDestroyed()) {
          try { owner.webContents.send('open-url-in-browser', target); } catch (_) {}
        }
      }
      return { action: 'deny' };
    });
  } catch (_) {}
}

async function loadAxisExtensionPageUrl(win, url, record, profileId) {
  const pid = sanitizeProfileId(profileId || AXIS_DEFAULT_PROFILE_ID);
  const part = getProfilePartition(pid);
  try {
    await win.loadURL(url);
    return;
  } catch (_) {}
  if (record) {
    try {
      await loadAxisExtensionRecord(record, pid);
    } catch (_) {}
  }
  try {
    await win.loadURL(url);
    return;
  } catch (_) {}
  if (record && typeof url === 'string' && url.includes('chrome-extension:')) {
    const bridge = buildAxisExtensionPopupBridgeDataUrl(url, part);
    await win.loadURL(bridge);
  }
}

async function openAxisExtensionOptions(id, profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  const record = getStoredAxisExtensions(pid).find((x) => x.id === id);
  if (!record) throw new Error('Extension not found');
  if (record.enabled === false) throw new Error('Enable this extension before opening its options.');
  let view = toAxisExtensionView(record, pid);
  if (record.enabled !== false && !view.loaded) {
    view = await loadAxisExtensionRecord(record, pid);
  }
  if (!view.optionsUrl) throw new Error('This extension does not provide an options page');
  const extSession = getAxisExtensionSession(pid);
  const parentWin =
    mainWindow && !mainWindow.isDestroyed()
      ? mainWindow
      : BrowserWindow.getFocusedWindow();
  const win = new BrowserWindow({
    width: 920,
    height: 720,
    minWidth: 480,
    minHeight: 360,
    show: false,
    title: `${view.name || 'Extension'} - Options`,
    icon: fs.existsSync(APP_ICON_PATH) ? APP_ICON_PATH : undefined,
    parent: parentWin && !parentWin.isDestroyed() ? parentWin : undefined,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: getAxisExtensionPageWebPreferences(extSession)
  });
  attachAxisExtensionPageOpenHandler(win, pid, parentWin);
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show();
      win.focus();
    }
  });
  setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) {
      win.show();
      win.focus();
    }
  }, 1500);
  await loadAxisExtensionPageUrl(win, view.optionsUrl, record, pid);
  return true;
}

async function openAxisExtensionPopup(id, profileId = AXIS_DEFAULT_PROFILE_ID, ownerWindow) {
  const pid = sanitizeProfileId(profileId);
  const record = getStoredAxisExtensions(pid).find((x) => x.id === id);
  if (!record) throw new Error('Extension not found');
  if (record.enabled === false) throw new Error('Enable this extension before opening its popup.');
  let view = toAxisExtensionView(record, pid);
  if (record.enabled !== false && !view.loaded) {
    view = await loadAxisExtensionRecord(record, pid);
  }
  if (!view.popupUrl) throw new Error('This extension does not provide a toolbar popup.');
  const popupKey = extensionRuntimeKey(pid, id);
  const prev = axisExtensionPopupByRecordId.get(popupKey);
  if (prev && !prev.isDestroyed()) {
    try {
      if (prev.isMinimized()) prev.restore();
      prev.show();
      prev.focus();
      return true;
    } catch (_) {
      axisExtensionPopupByRecordId.delete(popupKey);
    }
  }

  const extSession = getAxisExtensionSession(pid);
  const parentWin =
    ownerWindow && !ownerWindow.isDestroyed()
      ? ownerWindow
      : mainWindow && !mainWindow.isDestroyed()
        ? mainWindow
        : null;

  const popupWin = new BrowserWindow({
    width: 400,
    height: 540,
    minWidth: 280,
    minHeight: 120,
    useContentSize: true,
    show: false,
    title: view.name || 'Extension',
    icon: fs.existsSync(APP_ICON_PATH) ? APP_ICON_PATH : undefined,
    parent: parentWin || undefined,
    modal: false,
    autoHideMenuBar: true,
    backgroundColor: '#1c1c1e',
    roundedCorners: true,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: getAxisExtensionPopupWebPreferences(extSession)
  });
  attachAxisExtensionPageOpenHandler(popupWin, pid, parentWin);

  axisExtensionPopupByRecordId.set(popupKey, popupWin);
  popupWin.on('closed', () => {
    if (axisExtensionPopupByRecordId.get(popupKey) === popupWin) {
      axisExtensionPopupByRecordId.delete(popupKey);
    }
  });

  const scheduleFit = () => {
    setTimeout(() => {
      void fitAxisExtensionPopupToContent(popupWin);
    }, 60);
    setTimeout(() => {
      void fitAxisExtensionPopupToContent(popupWin);
    }, 350);
  };
  popupWin.webContents.on('did-finish-load', scheduleFit);
  popupWin.webContents.on('dom-ready', scheduleFit);

  attachAxisExtensionPopupShowHandlers(popupWin);

  try {
    const preset = await readAxisExtensionPopupDefaultSize(record);
    if (preset?.w && preset?.h) {
      popupWin.setContentSize(preset.w, preset.h);
    }
    await loadAxisExtensionPageUrl(popupWin, view.popupUrl, record, pid);
  } catch (err) {
    axisExtensionPopupByRecordId.delete(popupKey);
    if (!popupWin.isDestroyed()) {
      try { popupWin.close(); } catch (_) {}
    }
    throw err;
  }

  return true;
}

/**
 * Open any chrome-extension:// page for a loaded extension in a proper extension
 * window (site tabs stay sandboxed and cannot host extension chrome.* APIs).
 */
async function openAxisExtensionPageUrl(url, profileId = AXIS_DEFAULT_PROFILE_ID, ownerWindow) {
  if (!isSafeChromeExtensionUrl(url)) {
    throw new Error('Unknown or invalid extension page');
  }
  const pid = sanitizeProfileId(profileId);
  let parsed;
  try {
    parsed = new URL(url);
  } catch (_) {
    throw new Error('Invalid extension page URL');
  }
  const extensionId = parsed.hostname;
  const record = getStoredAxisExtensions(pid).find(
    (x) =>
      x &&
      (String(x.extensionId || '') === extensionId ||
        String(getExtensionRuntimeState(pid, x.id)?.loadedId || '') === extensionId)
  );
  if (record && record.enabled === false) {
    throw new Error('Enable this extension before opening its pages.');
  }
  if (record && record.enabled !== false) {
    const view = toAxisExtensionView(record, pid);
    if (!view.loaded) {
      await loadAxisExtensionRecord(record, pid);
    }
  }
  if (!isLoadedAxisChromeExtensionId(extensionId)) {
    throw new Error('Extension is not loaded');
  }

  const extSession = getAxisExtensionSession(pid);
  const parentWin =
    ownerWindow && !ownerWindow.isDestroyed()
      ? ownerWindow
      : mainWindow && !mainWindow.isDestroyed()
        ? mainWindow
        : BrowserWindow.getFocusedWindow();
  const win = new BrowserWindow({
    width: 920,
    height: 720,
    minWidth: 320,
    minHeight: 200,
    show: false,
    title: record?.name || 'Extension',
    icon: fs.existsSync(APP_ICON_PATH) ? APP_ICON_PATH : undefined,
    parent: parentWin && !parentWin.isDestroyed() ? parentWin : undefined,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: getAxisExtensionPageWebPreferences(extSession)
  });
  attachAxisExtensionPageOpenHandler(win, pid, parentWin);
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show();
      win.focus();
    }
  });
  setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) {
      win.show();
      win.focus();
    }
  }, 1500);
  await loadAxisExtensionPageUrl(win, url, record, pid);
  return true;
}

/** Open toolbar popup when available, otherwise options - shared by macOS menu and in-app UI. */
async function openAxisExtensionPopupOrOptions(id, profileId = AXIS_DEFAULT_PROFILE_ID, ownerWindow) {
  const pid = sanitizeProfileId(profileId);
  const record = getStoredAxisExtensions(pid).find((x) => x.id === id);
  if (!record) throw new Error('Extension not found');
  if (record.enabled === false) throw new Error('Enable this extension before opening it.');
  let view = toAxisExtensionView(record, pid);
  if (record.enabled !== false && !view.loaded) {
    view = await loadAxisExtensionRecord(record, pid);
  }
  if (view.popupUrl) {
    await openAxisExtensionPopup(id, pid, ownerWindow);
    return true;
  }
  if (view.optionsUrl) {
    await openAxisExtensionOptions(id, pid);
    return true;
  }
  throw new Error('This extension does not provide a toolbar popup or options page.');
}

function normalizePermissionOrigin(url) {
  if (!url || typeof url !== 'string') return null;
  try {
    return new URL(url).origin;
  } catch {
    try {
      const s = url.trim();
      if (!s) return null;
      return new URL(s.includes('://') ? s : `https://${s}`).origin;
    } catch {
      return null;
    }
  }
}

const SITE_PERMISSION_KEY_ALIASES = {
  notification: 'notifications',
  notifications: 'notifications',
  idleDetection: 'idle-detection',
  'idle-detection': 'idle-detection',
  clipboardRead: 'clipboard-read',
  'clipboard-read': 'clipboard-read',
  clipboardSanitizedWrite: 'clipboard-sanitized-write',
  'clipboard-sanitized-write': 'clipboard-sanitized-write',
  windowManagement: 'window-management',
  'window-management': 'window-management',
  speakerSelection: 'speaker-selection',
  'speaker-selection': 'speaker-selection',
  displayCapture: 'display-capture',
  'display-capture': 'display-capture',
  storageAccess: 'storage-access',
  'storage-access': 'storage-access',
  topLevelStorageAccess: 'top-level-storage-access',
  'top-level-storage-access': 'top-level-storage-access',
  pointerlock: 'pointerLock',
  pointerLock: 'pointerLock',
  keyboardlock: 'keyboardLock',
  keyboardLock: 'keyboardLock',
  midiSysex: 'midiSysex',
  mediaKeySystem: 'mediaKeySystem',
  geolocation: 'geolocation',
  openExternal: 'openExternal',
  fileSystem: 'fileSystem',
  midi: 'midi',
  fullscreen: 'fullscreen',
  usb: 'usb',
  hid: 'hid',
  serial: 'serial',
  bluetooth: 'bluetooth',
  sensors: 'sensors',
  unknown: 'unknown'
};

function normalizeSitePermissionKey(permission) {
  const p = String(permission || '').trim();
  if (!p) return '';
  return SITE_PERMISSION_KEY_ALIASES[p] || p;
}

function resolveSitePermissionOrigin(webContents, details, fallbackOrigin) {
  const candidates = [];
  if (details && details.securityOrigin) candidates.push(details.securityOrigin);
  if (details && details.requestingUrl) candidates.push(details.requestingUrl);
  if (fallbackOrigin) candidates.push(fallbackOrigin);
  try {
    const url = webContents && webContents.getURL && webContents.getURL();
    if (url) candidates.push(url);
  } catch (_) {}
  for (const candidate of candidates) {
    const origin = normalizePermissionOrigin(candidate);
    if (origin) return origin;
  }
  return null;
}

function lookupStoredSitePermission(site, permission) {
  if (!site || typeof site !== 'object') return null;
  const canonical = normalizeSitePermissionKey(permission);
  const keys = [canonical, String(permission || '')];
  for (const key of keys) {
    if (!key) continue;
    const v = site[key];
    if (v === 'allow' || v === 'deny') return v;
  }
  for (const [k, v] of Object.entries(site)) {
    if (normalizeSitePermissionKey(k) === canonical && (v === 'allow' || v === 'deny')) return v;
  }
  return null;
}

function cleanSitePermissionOverrides(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const allowedKeys = new Set([
    'camera',
    'microphone',
    'notifications',
    'geolocation',
    'display-capture',
    'openExternal',
    'clipboard-read',
    'clipboard-sanitized-write',
    'fileSystem',
    'midi',
    'midiSysex',
    'window-management',
    'speaker-selection',
    'fullscreen',
    'pointerLock',
    'keyboardLock',
    'idle-detection',
    'storage-access',
    'top-level-storage-access',
    'mediaKeySystem',
    'unknown',
    'usb',
    'hid',
    'serial',
    'bluetooth',
    'sensors'
  ]);
  for (const [origin, perms] of Object.entries(raw)) {
    if (!origin || typeof perms !== 'object' || !perms) continue;
    const row = {};
    for (const [k, v] of Object.entries(perms)) {
      if (!allowedKeys.has(k) && !/^[a-zA-Z0-9._-]{1,64}$/.test(k)) continue;
      if (v === 'allow' || v === 'deny') row[k] = v;
    }
    out[origin] = row;
  }
  return out;
}

/** Notify windows for one profile (or all if profileId omitted) to reload store-backed state. */
function broadcastSettingsUpdated(profileId = null, changed = null) {
  const target = profileId != null ? sanitizeProfileId(profileId) : null;
  const changedKey = changed && typeof changed.key === 'string' ? changed.key : null;
  const includeIncognito = !!(changed && changed.includeIncognito);
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    const isIncog = w.__axisIsIncognito === true;
    if (!target && isIncog && !includeIncognito) continue;
    const browsingProfile = isIncog
      ? 'incognito'
      : sanitizeProfileId(w.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
    // Settings windows follow the profile they are editing. Browser windows must follow
    // the *browsing* profile - otherwise a leftover "Editing profile" in Settings can
    // block New Tab / chrome updates for the profile you are actually using.
    const matchProfile = w.__axisIsSettingsWindow
      ? getSettingsEditingProfileIdForWindow(w) || browsingProfile
      : browsingProfile;
    if (target && matchProfile !== target) {
      // Still notify so parked runtime / bootstrap for `target` can be patched
      // (otherwise a swipe later remounts a stale language/font).
      if (changedKey) {
        try {
          const parked = {
            profileId: target,
            key: changedKey,
            parkedOnly: true
          };
          if (changed && Object.prototype.hasOwnProperty.call(changed, 'value')) {
            parked.value = changed.value;
          }
          if (changed && Object.prototype.hasOwnProperty.call(changed, 'uiLanguage')) {
            parked.uiLanguage = changed.uiLanguage;
          }
          if (changed && Object.prototype.hasOwnProperty.call(changed, 'universalUiLanguage')) {
            parked.universalUiLanguage = changed.universalUiLanguage;
          }
          if (changed && Object.prototype.hasOwnProperty.call(changed, 'uiFont')) {
            parked.uiFont = changed.uiFont;
          }
          if (changed && Object.prototype.hasOwnProperty.call(changed, 'universalUiFont')) {
            parked.universalUiFont = changed.universalUiFont;
          }
          w.webContents.send('settings-updated', parked);
        } catch (_) {}
      }
      continue;
    }
    try {
      // Glass tint follows the theme. Debounced so dragging a color updates the focused window without rebuilding the glass on every tick.
      if (
        !changedKey ||
        changedKey === 'windowChromeLight' ||
        changedKey === 'uiTheme' ||
        changedKey === 'themeColor' ||
        changedKey === 'gradientColor' ||
        changedKey === 'gradientEnabled' ||
        changedKey === 'gradientDirection' ||
        changedKey === 'themeSchedule' ||
        changedKey === 'themeScheduleEnabled'
      ) {
        scheduleAxisVibrancy(w);
      }
      const payload = { profileId: matchProfile };
      if (changedKey) {
        payload.key = changedKey;
        if (changed && Object.prototype.hasOwnProperty.call(changed, 'value')) {
          payload.value = changed.value;
        }
        if (changed && Object.prototype.hasOwnProperty.call(changed, 'uiLanguage')) {
          payload.uiLanguage = changed.uiLanguage;
        }
        if (changed && Object.prototype.hasOwnProperty.call(changed, 'universalUiLanguage')) {
          payload.universalUiLanguage = changed.universalUiLanguage;
        }
        if (changed && Object.prototype.hasOwnProperty.call(changed, 'uiFont')) {
          payload.uiFont = changed.uiFont;
        }
        if (changed && Object.prototype.hasOwnProperty.call(changed, 'universalUiFont')) {
          payload.universalUiFont = changed.universalUiFont;
        }
      }
      w.webContents.send('settings-updated', payload);
    } catch (_) {
      /* window gone */
    }
  }
}

/** After extensions load from disk, refresh store listing UI (installed badge) in browser windows. */
function broadcastExtensionsReady(profileId = null) {
  const target = profileId != null ? sanitizeProfileId(profileId) : null;
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed() || w.__axisIsIncognito) continue;
    const winProfile = sanitizeProfileId(w.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
    if (target && winProfile !== target) continue;
    try {
      w.webContents.send('axis-extensions-ready', { profileId: winProfile });
    } catch (_) {
      /* window gone */
    }
  }
}

/**
 * Resolve the browsing profile for a guest or shell webContents.
 */
function getProfileIdFromWebContents(webContents) {
  if (!webContents || webContents.isDestroyed()) return AXIS_DEFAULT_PROFILE_ID;
  try {
    const win = getWindowFromSender(webContents);
    if (win && !win.isDestroyed() && win.__axisIsIncognito === true) {
      return 'incognito';
    }
    if (win && !win.isDestroyed() && win.__axisProfileId) {
      return sanitizeProfileId(win.__axisProfileId);
    }
  } catch (_) {}
  try {
    return getProfileIdFromSession(webContents.session);
  } catch (_) {
    return AXIS_DEFAULT_PROFILE_ID;
  }
}

function recordSitePermissionDecision(origin, permission, decision, details, profileId = AXIS_DEFAULT_PROFILE_ID) {
  if (!origin || typeof origin !== 'string') return;
  if (decision !== 'allow' && decision !== 'deny') return;
  const pid = sanitizeProfileId(profileId);
  if (pid === 'incognito') return;
  const profileStore = getProfileSitePermissionStore(pid);
  const raw = profileStore.get('sitePermissionOverrides', {});
    const base = raw && typeof raw === 'object' ? raw : {};
    const site = { ...(base[origin] || {}) };

  if (permission === 'media') {
    const types = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : ['video', 'audio'];
    if (!types.length) {
      site.camera = decision;
      site.microphone = decision;
    } else {
      if (types.includes('video')) site.camera = decision;
      if (types.includes('audio')) site.microphone = decision;
    }
  } else if (permission === 'display-capture') {
    site['display-capture'] = decision;
  } else {
    const key = normalizeSitePermissionKey(permission);
    if (key) site[key] = decision;
  }

    const next = { ...base, [origin]: site };
  profileStore.set('sitePermissionOverrides', cleanSitePermissionOverrides(next));
  broadcastSettingsUpdated(pid);
}

const pendingSitePermissionPrompts = new Map();
let nextSitePermissionPromptId = 1;

function describeSitePermissionPrompt(permission, details) {
  const types = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
  const p = String(permission || '');
  if (p === 'media') {
    const wantsCam = !types.length || types.includes('video');
    const wantsMic = !types.length || types.includes('audio');
    if (wantsCam && wantsMic) {
      return { title: uiT('perm.cameraMic.title'), detail: uiT('perm.cameraMic.detail') };
    }
    if (wantsCam) return { title: uiT('perm.camera.title'), detail: uiT('perm.camera.detail') };
    return { title: uiT('perm.mic.title'), detail: uiT('perm.mic.detail') };
  }
  const copy = {
    geolocation: { title: uiT('perm.geo.title'), detail: uiT('perm.geo.detail') },
    notifications: { title: uiT('perm.notify.title'), detail: uiT('perm.notify.detail') },
    'display-capture': { title: uiT('perm.screen.title'), detail: uiT('perm.screen.detail') },
    openExternal: { title: uiT('perm.external.title'), detail: uiT('perm.external.detail') },
    'clipboard-read': { title: uiT('perm.clipRead.title'), detail: uiT('perm.clipRead.detail') },
    'clipboard-sanitized-write': {
      title: uiT('perm.clipWrite.title'),
      detail: uiT('perm.clipWrite.detail')
    },
    fileSystem: { title: uiT('perm.files.title'), detail: uiT('perm.files.detail') },
    midi: { title: uiT('perm.midi.title'), detail: uiT('perm.midi.detail') },
    midiSysex: { title: uiT('perm.midiSysex.title'), detail: uiT('perm.midiSysex.detail') },
    'window-management': { title: uiT('perm.windows.title'), detail: uiT('perm.windows.detail') },
    'speaker-selection': { title: uiT('perm.speakers.title'), detail: uiT('perm.speakers.detail') },
    fullscreen: { title: uiT('perm.fullscreen.title'), detail: uiT('perm.fullscreen.detail') },
    pointerLock: { title: uiT('perm.pointer.title'), detail: uiT('perm.pointer.detail') },
    keyboardLock: { title: uiT('perm.keyboard.title'), detail: uiT('perm.keyboard.detail') },
    'idle-detection': { title: uiT('perm.idle.title'), detail: uiT('perm.idle.detail') },
    'storage-access': { title: uiT('perm.storage.title'), detail: uiT('perm.storage.detail') },
    'top-level-storage-access': {
      title: uiT('perm.storage.title'),
      detail: uiT('perm.storage.detail')
    },
    mediaKeySystem: { title: uiT('perm.drm.title'), detail: uiT('perm.drm.detail') },
    usb: { title: uiT('perm.usb.title'), detail: uiT('perm.usb.detail') },
    hid: { title: uiT('perm.hid.title'), detail: uiT('perm.hid.detail') },
    serial: { title: uiT('perm.serial.title'), detail: uiT('perm.serial.detail') },
    bluetooth: { title: uiT('perm.bluetooth.title'), detail: uiT('perm.bluetooth.detail') },
    sensors: { title: uiT('perm.sensors.title'), detail: uiT('perm.sensors.detail') },
    unknown: { title: uiT('perm.allowSite'), detail: uiT('perm.extra') }
  };
  return copy[p] || {
    title: uiT('perm.allowSite'),
    detail: uiT('perm.extra')
  };
}

function findBrowserWindowForPermissionPrompt(webContents) {
  let win = getWindowFromSender(webContents);
  if (win && !win.isDestroyed() && !win.__axisIsSettingsWindow) return win;
  try {
    const focused = BrowserWindow.getFocusedWindow();
    if (focused && !focused.isDestroyed() && !focused.__axisIsSettingsWindow) return focused;
  } catch (_) {}
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed() || w.__axisIsSettingsWindow) continue;
    return w;
  }
  return null;
}

/**
 * Ask the user to Allow / Block with a native dialog.
 * (In-window modals are easy to miss behind <webview>; Electron also auto-approves
 * when no request handler answers - this path always blocks until the user chooses.)
 */
async function askSitePermissionPrompt(webContents, origin, permission, details) {
  syncMenuLocale(getProfileIdForWebContents(webContents));
  const win = findBrowserWindowForPermissionPrompt(webContents);
  const copy = describeSitePermissionPrompt(permission, details);
  let siteLabel = origin || 'This site';
  try {
    siteLabel = new URL(origin).hostname.replace(/^www\./i, '') || siteLabel;
  } catch (_) {}

  try {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  } catch (_) {}

  const boxOpts = {
    type: 'question',
    buttons: [uiT('common.block'), uiT('common.allow')],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    normalizeAccessKeys: true,
    title: uiT('perm.dialogTitle'),
    message: copy.title,
    detail: `${siteLabel}\n\n${copy.detail}`
  };

  try {
    const result =
      win && !win.isDestroyed()
        ? await dialog.showMessageBox(win, boxOpts)
        : await dialog.showMessageBox(boxOpts);
    return result.response === 1;
  } catch (_) {
    return false;
  }
}

function recordSitePermissionAllowance(origin, permission, details, profileId = AXIS_DEFAULT_PROFILE_ID) {
  recordSitePermissionDecision(origin, permission, 'allow', details, profileId);
}

/** @param {string|null} origin @param {string} permission Electron permission id */
function getSitePermissionDecision(origin, permission, profileId = AXIS_DEFAULT_PROFILE_ID, details = null) {
  const overrides = getProfileStore(profileId).get('sitePermissionOverrides', {});
  if (!origin || typeof overrides !== 'object') return null;
  const site = overrides[origin];
  if (!site || typeof site !== 'object') return null;

  if (permission === 'media') {
    const cam = site.camera;
    const mic = site.microphone;
    const types = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
    const wantsCam = !types.length || types.includes('video');
    const wantsMic = !types.length || types.includes('audio');
    if (wantsCam && cam === 'deny') return 'deny';
    if (wantsMic && mic === 'deny') return 'deny';
    if (wantsCam && wantsMic) {
      if (cam === 'allow' && mic === 'allow') return 'allow';
    return null;
  }
    if (wantsCam) return cam === 'allow' ? 'allow' : null;
    if (wantsMic) return mic === 'allow' ? 'allow' : null;
    return null;
  }

  return lookupStoredSitePermission(site, permission);
}

function findGuestView(hostWin, webContentsId) {
  const root = hostWin && hostWin.contentView;
  if (!root) return null;
  const views = [];
  const walk = (view) => {
    if (!view) return;
    const list = typeof view.getChildren === 'function' ? view.getChildren() : (view.children || []);
    for (const child of list) {
      views.push(child);
      walk(child);
    }
  };
  try { walk(root); } catch (_) { return null; }
  for (const view of views) {
    const wc = view && view.webContents;
    if (wc && !wc.isDestroyed() && wc.id === webContentsId) return view;
  }
  return null;
}

function contentBoundsOfView(view, root) {
  let x = 0;
  let y = 0;
  let width = 0;
  let height = 0;
  let current = view;
  let first = true;
  const seen = new Set();
  while (current && current !== root && !seen.has(current)) {
    seen.add(current);
    let bounds = null;
    try { bounds = current.getBounds(); } catch (_) { bounds = null; }
    if (!bounds) break;
    if (first) {
      width = bounds.width;
      height = bounds.height;
      first = false;
    }
    x += bounds.x || 0;
    y += bounds.y || 0;
    current = typeof current.getParent === 'function' ? current.getParent() : null;
  }
  return { x, y, width, height };
}

function rememberGuestBoundsBeforeHtmlFullscreen(hostWin, guestWc) {
  if (!hostWin || hostWin.isDestroyed() || !guestWc || guestWc.isDestroyed()) return;
  const view = findGuestView(hostWin, guestWc.id);
  const root = hostWin.contentView;
  if (!view || !root) return;
  const content = contentBoundsOfView(view, root);
  let relative = null;
  try { relative = view.getBounds(); } catch (_) { relative = null; }
  if (!content || content.width < 40 || content.height < 40) return;
  let contentW = 0;
  let contentH = 0;
  try {
    const size = hostWin.getContentSize();
    contentW = size[0];
    contentH = size[1];
  } catch (_) {
    return;
  }
  if (content.width >= contentW - 12 && content.height >= contentH - 12) return;
  if (!hostWin.__axisHtmlFsBounds) hostWin.__axisHtmlFsBounds = new Map();
  hostWin.__axisHtmlFsBounds.set(guestWc.id, { content, relative });
}

function pinGuestViewToFrame(hostWin, webContentsId, payload) {
  if (!hostWin || hostWin.isDestroyed() || !payload) return;
  const id = Number(webContentsId) || 0;
  if (!id) return;
  const view = findGuestView(hostWin, id);
  if (!view) return;
  const x = Math.round(Number(payload.x));
  const y = Math.round(Number(payload.y));
  const width = Math.round(Number(payload.width));
  const height = Math.round(Number(payload.height));
  if (![x, y, width, height].every((n) => Number.isFinite(n))) return;
  const force = !!(payload && payload.force);
  /* A forced pin may park a guest off the page. An unforced pin still ignores tiny boxes. */
  if (!force && (width < 40 || height < 40)) return;
  let contentW = 0;
  let contentH = 0;
  try {
    const size = hostWin.getContentSize();
    contentW = size[0];
    contentH = size[1];
  } catch (_) {
    return;
  }
  let current = null;
  try { current = view.getBounds(); } catch (_) { current = null; }
  const stuck = current && current.width >= contentW - 20 && current.height >= contentH - 20;
  if (!force && width >= contentW - 16 && height >= contentH - 16) return;
  if (!force && !stuck && !hostWin.__axisHtmlFsLeaving) return;
  const same =
    current &&
    current.x === x &&
    current.y === y &&
    current.width === width &&
    current.height === height;
  if (!same) {
    try { view.setBounds({ x, y, width, height }); } catch (_) {}
  }
  if (payload.raise) {
    const parent = typeof view.getParent === 'function' ? view.getParent() : null;
    if (parent && typeof parent.removeChildView === 'function' && typeof parent.addChildView === 'function') {
      try {
        parent.removeChildView(view);
        parent.addChildView(view);
      } catch (_) {}
    }
  }
}

function askShellToPinPageFrame(hostWin) {
  if (!hostWin || hostWin.isDestroyed()) return;
  try { hostWin.webContents.send('axis-pin-page-frame'); } catch (_) {}
}

function applyRememberedGuestBounds(hostWin) {
  if (!hostWin || hostWin.isDestroyed() || hostWin.isFullScreen()) return;
  if (hostWin.__axisHtmlFsWasWindow && hostWin.isFullScreen()) return;
  const saved = hostWin.__axisHtmlFsBounds;
  if (!saved || !saved.size) return;
  const root = hostWin.contentView;
  for (const [id, box] of saved) {
    const view = findGuestView(hostWin, id);
    if (!view || !box) continue;
    const parent = typeof view.getParent === 'function' ? view.getParent() : null;
    const bounds = parent === root ? box.content : (box.relative || box.content);
    if (!bounds || bounds.width < 40 || bounds.height < 40) continue;
    try {
      view.setBounds({
        x: Math.round(bounds.x),
        y: Math.round(bounds.y),
        width: Math.round(bounds.width),
        height: Math.round(bounds.height)
      });
    } catch (_) {}
  }
}

function refitGuestsAfterHtmlFullscreen(hostWin) {
  if (!hostWin || hostWin.isDestroyed() || hostWin.isFullScreen()) return;
  const root = hostWin.contentView;
  if (!root) return;
  const views = [];
  const walk = (view) => {
    if (!view) return;
    const list = typeof view.getChildren === 'function' ? view.getChildren() : (view.children || []);
    for (const child of list) {
      views.push(child);
      walk(child);
    }
  };
  try { walk(root); } catch (_) { return; }
  const shellId = hostWin.webContents && hostWin.webContents.id;
  let contentW = 0;
  let contentH = 0;
  try {
    const size = hostWin.getContentSize();
    contentW = size[0];
    contentH = size[1];
  } catch (_) {
    return;
  }
  const stuck = [];
  for (const view of views) {
    const wc = view && view.webContents;
    if (!wc || wc.isDestroyed() || wc.id === shellId) continue;
    let type = '';
    try { type = wc.getType(); } catch (_) { type = ''; }
    if (type !== 'webview') continue;
    let bounds = null;
    try { bounds = typeof view.getBounds === 'function' ? view.getBounds() : null; } catch (_) { bounds = null; }
    if (!bounds) continue;
    if (bounds.width >= contentW - 20 && bounds.height >= contentH - 20) stuck.push(view);
  }
  if (!stuck.length) return;
  hostWin.webContents.executeJavaScript(
    `(() => {
      const box = document.getElementById('webviews-container');
      const br = box ? box.getBoundingClientRect() : null;
      const frame = br && br.width > 40 && br.height > 40
        ? { x: Math.round(br.x), y: Math.round(br.y), width: Math.round(br.width), height: Math.round(br.height) }
        : null;
      const views = Array.from(document.querySelectorAll('webview')).map((el) => {
        const r = el.getBoundingClientRect();
        let id = 0;
        try { id = el.getWebContentsId(); } catch (e) {}
        return { id: id, x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
      });
      return { frame: frame, views: views };
    })()`,
    true
  ).then((payload) => {
    if (!hostWin || hostWin.isDestroyed() || hostWin.isFullScreen() || !payload) return;
    const rects = Array.isArray(payload.views) ? payload.views : [];
    const frame = payload.frame;
    for (const view of stuck) {
      if (!view.webContents || view.webContents.isDestroyed()) continue;
      const id = view.webContents.id;
      let rect = rects.find((item) => item && item.id === id && item.width > 40) || null;
      if (rect && rect.width >= contentW - 20 && rect.height >= contentH - 20) rect = null;
      if (!rect && frame && frame.width < contentW - 20) rect = frame;
      if (!rect || rect.height < 40 || rect.width < 40) continue;
      if (rect.width >= contentW - 20 && rect.height >= contentH - 20) continue;
      try { view.setBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }); } catch (_) {}
    }
  }).catch(() => {});
}

function restoreHostAfterGuestHtmlFullscreen(hostWin) {
  if (!hostWin || hostWin.isDestroyed()) return;
  const keepWindow = !!hostWin.__axisHtmlFsWasWindow;
  const keepSimple = !!hostWin.__axisHtmlFsWasSimple;
  hostWin.__axisHtmlFsNoted = false;
  if (!keepWindow) {
    try {
      if (hostWin.isFullScreen()) hostWin.setFullScreen(false);
    } catch (_) {}
  }
  if (!keepSimple) {
    try {
      if (typeof hostWin.isSimpleFullScreen === 'function' && hostWin.isSimpleFullScreen()) {
        hostWin.setSimpleFullScreen(false);
      }
    } catch (_) {}
  }
  hostWin.__axisHtmlFsLeaving = true;
  const fit = () => {
    applyRememberedGuestBounds(hostWin);
    refitGuestsAfterHtmlFullscreen(hostWin);
    askShellToPinPageFrame(hostWin);
  };
  setTimeout(fit, 0);
  setTimeout(fit, 60);
  setTimeout(fit, 180);
  setTimeout(fit, 420);
  setTimeout(fit, 900);
  setTimeout(() => {
    fit();
    hostWin.__axisHtmlFsLeaving = false;
    try { hostWin.__axisHtmlFsBounds?.clear(); } catch (_) {}
  }, 1600);
}

function sendGuestHtmlFullscreenToShell(guestWebContents, active) {
  if (!guestWebContents || guestWebContents.isDestroyed()) return;
  try {
    const hostWin = getWindowFromSender(guestWebContents);
    if (!hostWin || hostWin.isDestroyed()) return;
    const shell = hostWin.webContents;
    if (!hostWin.__axisHtmlFsGuests) hostWin.__axisHtmlFsGuests = new Set();
    const guestId = guestWebContents.id;
    if (active) {
      if (!hostWin.__axisHtmlFsNoted) {
        hostWin.__axisHtmlFsNoted = true;
        const userWanted = !!hostWin.__axisUserWantedFullscreen;
        try { hostWin.__axisHtmlFsWasWindow = userWanted && !!hostWin.isFullScreen(); } catch (_) { hostWin.__axisHtmlFsWasWindow = false; }
        try {
          hostWin.__axisHtmlFsWasSimple = userWanted && !!(typeof hostWin.isSimpleFullScreen === 'function' && hostWin.isSimpleFullScreen());
        } catch (_) {
          hostWin.__axisHtmlFsWasSimple = false;
        }
      }
      hostWin.__axisHtmlFsGuests.add(guestId);
      shell.executeJavaScript(
        'document.body.classList.add("axis-site-html-fullscreen");',
        true
      );
    } else {
      hostWin.__axisHtmlFsGuests.delete(guestId);
      hostWin.__axisHtmlFsPending = false;
      shell.executeJavaScript(
        'document.body.classList.remove("axis-site-html-fullscreen");' +
          'document.body.classList.remove("axis-site-html-fs-restore");' +
          'try { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen(); } catch (e) {}',
        true
      );
      if (hostWin.__axisHtmlFsGuests.size === 0) {
        restoreHostAfterGuestHtmlFullscreen(hostWin);
      }
    }
    shell.send('axis-guest-html-fullscreen', {
      active: !!active,
      guestWebContentsId: guestWebContents.id
    });
  } catch (_) {}
}

function permissionRequestHandler(webContents, permission, callback, details) {
  // Always answer through our prompt path - Electron grants everything if this
  // handler is missing or never calls callback.
  const safeCallback = (allowed) => {
    try {
      callback(!!allowed);
    } catch (_) {}
  };
  try {
    const profileId = getProfileIdFromWebContents(webContents);
    const origin = resolveSitePermissionOrigin(
      webContents,
      details || {},
      (details && details.requestingUrl) || (details && details.securityOrigin) || ''
    );

    const decided = getSitePermissionDecision(origin, permission, profileId, details);

    if (permission === 'mediaKeySystem') {
      safeCallback(decided !== 'deny');
      return;
    }

    if (permission === 'fullscreen') {
      if (decided === 'deny') {
        safeCallback(false);
        return;
      }
      try {
        if (webContents.getType?.() === 'webview') {
          const win = getWindowFromSender(webContents);
          if (win && !win.isDestroyed()) {
            win.__axisHtmlFsPending = true;
            win.__axisHtmlFsBlockUserUntil = Date.now() + 3000;
            rememberGuestBoundsBeforeHtmlFullscreen(win, webContents);
          }
        }
      } catch (_) {}
      safeCallback(true);
      return;
    }

  if (decided === 'deny') {
      safeCallback(false);
    return;
  }
  if (decided === 'allow') {
      void ensureOsMediaAccess(permission, details).finally(() => safeCallback(true));
    return;
  }

    void askSitePermissionPrompt(webContents, origin, permission, details || {})
      .then(async (allowed) => {
        try {
          const win = getWindowFromSender(webContents);
          const isIncognito = !!(win && win.__axisIsIncognito);
          if (origin && !isIncognito) {
            recordSitePermissionDecision(
              origin,
              permission,
              allowed ? 'allow' : 'deny',
              details || {},
              profileId
            );
          }
        } catch (_) {}
        if (allowed) {
          try {
            await ensureOsMediaAccess(permission, details);
          } catch (_) {}
        }
        safeCallback(!!allowed);
      })
      .catch(() => safeCallback(false));
  } catch (_) {
    safeCallback(false);
  }
}

/** macOS: site Allow is not enough - the app also needs Camera / Mic OS access. */
async function ensureOsMediaAccess(permission, details) {
  if (process.platform !== 'darwin' || !systemPreferences) return;
  try {
    if (permission !== 'media') return;
    const types = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
    const wantsCam = !types.length || types.includes('video');
    const wantsMic = !types.length || types.includes('audio');
    if (wantsCam && typeof systemPreferences.getMediaAccessStatus === 'function') {
      const st = systemPreferences.getMediaAccessStatus('camera');
      if (st !== 'granted' && typeof systemPreferences.askForMediaAccess === 'function') {
        await systemPreferences.askForMediaAccess('camera');
      }
    }
    if (wantsMic && typeof systemPreferences.getMediaAccessStatus === 'function') {
      const st = systemPreferences.getMediaAccessStatus('microphone');
      if (st !== 'granted' && typeof systemPreferences.askForMediaAccess === 'function') {
        await systemPreferences.askForMediaAccess('microphone');
      }
    }
  } catch (_) {}
}

function permissionCheckHandler(webContents, permission, requestingOrigin, details) {
  try {
    const profileId = getProfileIdFromWebContents(webContents);
    const origin = resolveSitePermissionOrigin(webContents, details || {}, requestingOrigin);
    const decided = getSitePermissionDecision(origin, permission, profileId, details);
  if (decided === 'deny') return false;
    if (decided === 'allow') return true;
    if (permission === 'mediaKeySystem') return true;
    if (permission === 'fullscreen') return true;
    // Undecided: deny the sync check so Chromium issues a permission *request*
    // (handled by permissionRequestHandler → user prompt). Returning true here
    // would grant silently.
    return false;
  } catch (_) {
    return false;
  }
}

async function resolveDisplayCaptureStreams(request, origin, webContents) {
  const profileId = webContents
    ? getProfileIdFromWebContents(webContents)
    : AXIS_DEFAULT_PROFILE_ID;
  const decided = getSitePermissionDecision(origin, 'display-capture', profileId, {});
  let allowed = decided === 'allow';
  if (decided == null) {
    allowed = await askSitePermissionPrompt(webContents, origin, 'display-capture', {});
    try {
      const win = webContents ? getWindowFromSender(webContents) : null;
      const isIncognito = !!(win && win.__axisIsIncognito);
      if (origin && !isIncognito) {
        recordSitePermissionDecision(
          origin,
          'display-capture',
          allowed ? 'allow' : 'deny',
          {},
          profileId
        );
      }
    } catch (_) {}
  }
  if (!allowed) return {};
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 1, height: 1 }
    });
    if (!sources.length) return {};
    const streams = { video: sources[0] };
    if (request && request.audioRequested) streams.audio = 'loopback';
    return streams;
  } catch (_) {
    return {};
  }
}

const axisDisplayMediaHandlerSessions = new WeakSet();
const axisPermissionHandlerBoundSessions = new WeakSet();

function installSessionPermissionHandlers(sess) {
  if (!sess) return;
  // Clear any prior handler once per session object, then bind ours. Do not clear on
  // every webview create - a null gap would let Electron auto-approve briefly.
  if (!axisPermissionHandlerBoundSessions.has(sess)) {
    try {
      sess.setPermissionRequestHandler(null);
    } catch (_) {}
    try {
      sess.setPermissionCheckHandler(null);
    } catch (_) {}
    axisPermissionHandlerBoundSessions.add(sess);
  }
  try {
  sess.setPermissionRequestHandler(permissionRequestHandler);
  } catch (err) {
    console.error('[Axis] setPermissionRequestHandler failed:', err);
  }
  try {
  sess.setPermissionCheckHandler(permissionCheckHandler);
  } catch (err) {
    console.error('[Axis] setPermissionCheckHandler failed:', err);
  }
  // Screen share uses a separate Electron handler.
  try {
    if (typeof sess.setDisplayMediaRequestHandler === 'function' && !axisDisplayMediaHandlerSessions.has(sess)) {
      axisDisplayMediaHandlerSessions.add(sess);
      sess.setDisplayMediaRequestHandler((request, callback) => {
        let webContents = null;
        try {
          const frame = request && request.frame;
          if (frame && frame.webContents && !frame.webContents.isDestroyed()) {
            webContents = frame.webContents;
          }
        } catch (_) {}
        if (!webContents) {
          try {
            webContents = findBrowserWindowForPermissionPrompt(null)?.webContents || null;
          } catch (_) {}
        }
        let origin = '';
        try {
          origin =
            normalizePermissionOrigin(request && request.securityOrigin) ||
            normalizePermissionOrigin(webContents && webContents.getURL && webContents.getURL()) ||
            '';
        } catch (_) {}
        void resolveDisplayCaptureStreams(request, origin, webContents)
          .then((streams) => {
            try {
              callback(streams);
            } catch (_) {
              try {
                callback({});
              } catch (__) {}
            }
          })
          .catch(() => {
            try {
              callback({});
            } catch (_) {}
          });
      });
    }
  } catch (err) {
    console.error('[Axis] setDisplayMediaRequestHandler failed:', err);
  }
}

const axisConfiguredSessionPartitions = new Set();
const axisThemeColorSnifferSessions = new Set();
/** Guest partitions that already exist. Do not call fromPartition just to iterate these. */
const axisLiveGuestSessions = new Set();

function isAxisShellSession(sess) {
  try {
    const part = typeof sess.getPartition === 'function' ? String(sess.getPartition() || '') : '';
    return !part;
  } catch (_) {
    return false;
  }
}

function rememberAxisGuestSession(sess) {
  if (!sess || isAxisShellSession(sess)) return;
  axisLiveGuestSessions.add(sess);
}

function attachThemeColorHeaderSniffer(sess) {
  if (!sess?.webRequest?.onHeadersReceived) return;
  const key = typeof sess.getPartition === 'function' ? sess.getPartition() || 'default' : 'default';
  if (axisThemeColorSnifferSessions.has(key)) return;
  axisThemeColorSnifferSessions.add(key);
  try {
    sess.webRequest.onHeadersReceived(
      { urls: ['http://*/*', 'https://*/*'], types: ['mainFrame'] },
      (details, callback) => {
        try {
          const raw = details.responseHeaders || {};
          const themeColor =
            (raw['theme-color'] && raw['theme-color'][0]) ||
            (raw['Theme-Color'] && raw['Theme-Color'][0]);
          if (themeColor && details.url) {
            const payload = { url: details.url, color: String(themeColor).trim() };
            for (const w of BrowserWindow.getAllWindows()) {
              if (w.isDestroyed()) continue;
              try {
                w.webContents.send('axis-theme-color-header', payload);
              } catch (_) {}
            }
          }
        } catch (_) {}
        callback({ responseHeaders: details.responseHeaders });
      }
    );
  } catch (_) {}
}

function configureAxisSessionInstance(sess) {
  if (!sess) return;
  // Always (re)bind permission handlers. Electron auto-approves every request when
  // no handler is set - never skip this, even if the partition was configured earlier.
  try {
    installSessionPermissionHandlers(sess);
  } catch (_) {}
  // The shell session only loads the browser UI. Spellcheck, ad blocking, and the
  // fingerprint preload belong on guest partitions, which are created when used.
  if (isAxisShellSession(sess)) {
    try {
      const { installAxisShellCsp } = require('./axis-shell-csp');
      installAxisShellCsp(sess);
    } catch (_) {}
    return;
  }
  const key = typeof sess.getPartition === 'function' ? sess.getPartition() || 'default' : 'default';
  if (axisConfiguredSessionPartitions.has(key)) return;
  axisConfiguredSessionPartitions.add(key);
  rememberAxisGuestSession(sess);
  try {
    configureSpellChecker(sess);
  } catch (_) {}
  try {
    installAxisPageSecurityOnSession(sess);
  } catch (_) {}
  try {
    const { installAxisShellCsp } = require('./axis-shell-csp');
    installAxisShellCsp(sess);
  } catch (_) {}
  try {
    attachDownloadActivityTracking(sess);
  } catch (_) {}
  try {
    attachThemeColorHeaderSniffer(sess);
  } catch (_) {}
  try {
    syncAdBlockerForProfile(getProfileIdFromSession(sess));
  } catch (_) {}
}

// Keep a global reference of the window object
let mainWindow;
/** Native Settings popup window (single instance; profile chosen in-app). */
let axisSettingsWindow = null;

function findSettingsWindow() {
  if (axisSettingsWindow && !axisSettingsWindow.isDestroyed()) return axisSettingsWindow;
  axisSettingsWindow =
    BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.__axisIsSettingsWindow) || null;
  return axisSettingsWindow;
}

function isSettingsGuestWebContents(webContents) {
  if (!webContents || webContents.isDestroyed()) return false;
  try {
    return String(webContents.getURL() || '').includes('settings.html');
  } catch (_) {
    return false;
  }
}

function getSettingsEditingProfileIdForWindow(win) {
  if (!win || win.isDestroyed()) return null;
  if (win.__axisIsSettingsWindow && win.__axisSettingsProfileId) {
    return sanitizeProfileId(win.__axisSettingsProfileId);
  }
  if (win.__axisSettingsEditingProfileId) {
    return sanitizeProfileId(win.__axisSettingsEditingProfileId);
  }
  return null;
}

function setSettingsEditingProfileOnWindow(win, profileId) {
  if (!win || win.isDestroyed()) return null;
  const id = sanitizeProfileId(profileId);
  if (id === 'incognito') {
    if (win.__axisIsSettingsWindow) {
      win.__axisSettingsProfileId = id;
      win.__axisProfileId = id;
    } else {
      win.__axisSettingsEditingProfileId = id;
      win.__axisSettingsUiActive = true;
    }
    return id;
  }
  const profiles = listAxisProfiles();
  if (!profiles.some((p) => p.id === id)) return null;
  if (win.__axisIsSettingsWindow) {
    win.__axisSettingsProfileId = id;
    // Keep menu-bar locale / active profile id aligned with Settings.
    win.__axisProfileId = id;
  } else {
    win.__axisSettingsEditingProfileId = id;
    win.__axisSettingsUiActive = true;
  }
  return id;
}
let sessionConfigured = false;

/** One-time session configuration - must only run once per app lifecycle. */
function configureSession() {
  if (sessionConfigured) return;
  sessionConfigured = true;

  const mainSession = session.defaultSession;

  setImmediate(() => {
    try {
      mainSession.clearHostResolverCache();
    } catch (_) {}
  });

  // Shell only, plus the profile this window will open. Other profiles and
  // incognito are configured from session-created the first time they exist.
  configureAxisSessionInstance(mainSession);
  try {
    const startupProfileId = resolveStartupProfileId();
    configureAxisSessionInstance(session.fromPartition(getProfilePartition(startupProfileId)));
  } catch (_) {}
  const axisExtensionLoadDebounce = new Map();
  function scheduleExtensionsForSession(sess) {
    try {
      const pid = getProfileIdFromSession(sess);
      if (!pid || pid === 'incognito') return;
      if (axisExtensionLoadDebounce.has(pid)) return;
      const t = setTimeout(() => {
        axisExtensionLoadDebounce.delete(pid);
        void loadStoredAxisExtensionsForProfile(pid);
      }, 80);
      axisExtensionLoadDebounce.set(pid, t);
    } catch (_) {}
  }
  try {
    app.on('session-created', (createdSession) => {
      try {
        attachDownloadActivityTracking(createdSession);
      } catch (_) {}
      try {
        configureAxisSessionInstance(createdSession);
      } catch (_) {}
      scheduleExtensionsForSession(createdSession);
    });
  } catch (_) {}
  // Wipe legacy auto-grants left in the root store (pre-profile migration).
  try {
    if (store.get('sitePermissionsPromptV3') !== true) {
      store.set('sitePermissionOverrides', {});
      store.set('sitePermissionsPromptV3', true);
    }
  } catch (_) {}

  installAxisShellCspOnAllSessions(session);

  try {
    ensureAxisVaultForProfile(resolveStartupProfileId());
  } catch (_) {
    ensureAxisVaultForProfile(AXIS_DEFAULT_PROFILE_ID);
  }
}

/** In-flight downloads from any Axis session - drives URL-bar progress + popup activity in renderer. */
const axisActiveDownloadItems = new Set();
const axisDownloadItemMeta = new Map();
const axisDownloadTrackingSessions = new WeakSet();
let nextAxisDownloadSessionId = 1;
let axisDownloadProgressBroadcastTimer = null;
/** Keep the indicator visible briefly so instant/small downloads still register. */
const AXIS_DOWNLOAD_UI_MIN_MS = 800;
let axisDownloadUiActiveUntil = 0;
let axisDownloadUiHoldTimer = null;

function getAxisAggregateDownloadProgress() {
  let received = 0;
  let total = 0;
  for (const item of axisActiveDownloadItems) {
    try {
      received += item.getReceivedBytes();
      const t = item.getTotalBytes();
      if (t > 0) total += t;
    } catch (_) {
      /* item may be destroyed */
    }
  }
  if (total <= 0) return null;
  return Math.min(1, Math.max(0, received / total));
}

function axisDownloadUiShouldBeActive() {
  return axisActiveDownloadItems.size > 0 || Date.now() < axisDownloadUiActiveUntil;
}

function axisDownloadUiTouch() {
  axisDownloadUiActiveUntil = Math.max(axisDownloadUiActiveUntil, Date.now() + AXIS_DOWNLOAD_UI_MIN_MS);
  scheduleAxisDownloadUiHoldTick();
}

function scheduleAxisDownloadUiHoldTick() {
  if (axisDownloadUiHoldTimer != null) return;
  const tick = () => {
    axisDownloadUiHoldTimer = null;
    broadcastAxisDownloadActivity();
    if (axisActiveDownloadItems.size === 0 && Date.now() < axisDownloadUiActiveUntil) {
      axisDownloadUiHoldTimer = setTimeout(tick, Math.max(40, axisDownloadUiActiveUntil - Date.now()));
    }
  };
  axisDownloadUiHoldTimer = setTimeout(tick, 40);
}

function broadcastAxisDownloadActivity() {
  const hasItems = axisActiveDownloadItems.size > 0;
  const inPostFinishHold = !hasItems && Date.now() < axisDownloadUiActiveUntil;
  const active = hasItems;
  let progress = null;
  let finished = false;
  if (hasItems) {
    progress = getAxisAggregateDownloadProgress();
  } else if (inPostFinishHold) {
    finished = true;
    progress = 1;
  }
  const payload = { active, progress, finished };
  const targets = new Set();
  if (mainWindow && !mainWindow.isDestroyed()) targets.add(mainWindow.webContents);
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.isDestroyed()) continue;
    targets.add(w.webContents);
  }
  for (const wc of targets) {
    if (!wc || wc.isDestroyed()) continue;
    try {
      wc.send('axis-download-activity', payload);
    } catch (_) {
      /* window gone */
    }
  }
}

function scheduleAxisDownloadProgressBroadcast() {
  if (axisDownloadProgressBroadcastTimer != null) return;
  axisDownloadProgressBroadcastTimer = setTimeout(() => {
    axisDownloadProgressBroadcastTimer = null;
    broadcastAxisDownloadActivity();
  }, 40);
}

// ---------------------------------------------------------------------------
// Privacy protection (@ghostery/adblocker-electron) - ads + trackers + fingerprinting
// ---------------------------------------------------------------------------
let axisAdblockBlocker = null;
let axisAdblockLoadPromise = null;
const axisAdblockEnabledSessionKeys = new Set();
const axisAdblockSessionToProfile = new Map();
const axisAdblockStatsByProfile = new Map();
let axisAdblockStatsBroadcastTimer = null;
/** Ghostery registers global IPC once; skip duplicates so multi-session enable still attaches network hooks. */
const axisGhosteryIpcRegistered = new Set();
let axisGhosteryBlockingSessionCount = 0;
const axisFingerprintPreloadBySession = new WeakMap();
const AXIS_FINGERPRINT_PRELOAD_PATH = path.join(__dirname, 'axis-fingerprint-preload.js');
const AXIS_GHOSTERY_COSMETIC_CHANNELS = [
  '@ghostery/adblocker/inject-cosmetic-filters',
  '@ghostery/adblocker/is-mutation-observer-enabled'
];

function getAdblockStatsBucket(profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  if (!axisAdblockStatsByProfile.has(pid)) {
    axisAdblockStatsByProfile.set(pid, {
      totalBlocked: 0,
      byCategory: { ads: 0, trackers: 0, other: 0 },
      byWebContents: new Map(),
    });
  }
  return axisAdblockStatsByProfile.get(pid);
}

function emptyAdblockPageStats(host = '') {
  return {
    host: host || '',
    count: 0,
    byCategory: { ads: 0, trackers: 0, other: 0 },
    byType: {},
    byOtherType: {},
    recentHosts: [],
    recentOtherHosts: [],
    blockedItems: [],
    fingerprintProtected: false,
  };
}

function axisNormalizeBlockedResourceType(resourceType) {
  const t = String(resourceType || 'other');
  if (t === 'xhr' || t === 'fetch') return 'request';
  if (t === 'mainFrame') return 'page';
  if (t === 'subFrame') return 'frame';
  if (
    t === 'script' ||
    t === 'image' ||
    t === 'stylesheet' ||
    t === 'font' ||
    t === 'media' ||
    t === 'websocket' ||
    t === 'ping' ||
    t === 'cspReport'
  ) {
    return t;
  }
  return 'misc';
}

function axisBumpBlockedItem(list, entry, max = 250) {
  const host = String((entry && entry.host) || '').trim() || '(unknown)';
  const category = entry.category === 'ads' || entry.category === 'trackers' ? entry.category : 'other';
  const type = String((entry && entry.type) || 'misc');
  const next = Array.isArray(list) ? list.slice() : [];
  const i = next.findIndex((row) => row.host === host && row.category === category && row.type === type);
  if (i >= 0) {
    next[i] = { ...next[i], count: (next[i].count || 0) + 1 };
  } else {
    next.push({ host, category, type, count: 1 });
  }
  next.sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
  return next.slice(0, max);
}

/** Heuristic categories for the shield panel (filter lists don't expose type over IPC). */
function axisClassifyBlockedRequest(details) {
  const url = String((details && details.url) || '').toLowerCase();
  let host = '';
  try {
    host = new URL(details.url).hostname.toLowerCase();
  } catch (_) {}
  const type = String((details && details.resourceType) || 'other');
  const blob = `${host} ${url}`;

  const trackerHints = [
    'google-analytics',
    'googletagmanager',
    'doubleclick',
    'facebook.net',
    'connect.facebook',
    'hotjar',
    'mixpanel',
    'segment.',
    'amplitude',
    'sentry.io',
    'clarity.ms',
    'scorecardresearch',
    'quantserve',
    'newrelic',
    'nr-data.net',
    'fullstory',
    'mouseflow',
    'optimizely',
    'heap-api',
    'crazyegg',
    'pingdom',
    'adsrvr',
    'adnxs',
    'taboola',
    'outbrain',
    'criteo',
    'moatads',
    'tiktok.com/i18n/pixel',
    'analytics',
    'telemetry',
    'tracking',
    'tracker',
    'pixel.',
    '/pixel',
    'beacon',
  ];
  const adHints = [
    'googlesyndication',
    'googleadservices',
    'pagead',
    'adsystem',
    'amazon-adsystem',
    '2mdn.net',
    'googletagservices',
    'fundingchoices',
    'adservice',
    'adserver',
    'advertising',
    'ads.',
    '/ads/',
    'adtech',
    'sponsor',
    'promoted',
  ];

  if (trackerHints.some((h) => blob.includes(h))) return { category: 'trackers', type, host };
  if (adHints.some((h) => blob.includes(h))) return { category: 'ads', type, host };
  if (type === 'image' || type === 'media' || type === 'stylesheet') {
    if (/^ads?\d*\./.test(host) || host.startsWith('ad.') || host.includes('.ads.')) {
      return { category: 'ads', type, host };
    }
  }
  if (type === 'script' || type === 'xhr' || type === 'fetch') {
    if (host.includes('cdn') && (blob.includes('track') || blob.includes('collect'))) {
      return { category: 'trackers', type, host };
    }
  }
  return { category: 'other', type, host };
}

function axisBumpRecentHost(list, host, max = 12) {
  if (!host) return list || [];
  const next = Array.isArray(list) ? list.slice() : [];
  const i = next.findIndex((row) => row.host === host);
  if (i >= 0) {
    next[i] = { host, count: (next[i].count || 0) + 1 };
  } else {
    next.push({ host, count: 1 });
  }
  next.sort((a, b) => b.count - a.count || a.host.localeCompare(b.host));
  return next.slice(0, max);
}

function axisProfileIdForAdblockDetails(details) {
  try {
    const wcId = details && details.webContentsId;
    if (wcId) {
      const { webContents } = require('electron');
      const wc = webContents.fromId(wcId);
      if (wc && !wc.isDestroyed()) {
        return getProfileIdFromWebContents(wc);
      }
    }
  } catch (_) {}
  return AXIS_DEFAULT_PROFILE_ID;
}

function axisPageHostFromAdblockDetails(details) {
  try {
    const ref = details && details.referrer;
    if (ref) return new URL(ref).hostname || '';
  } catch (_) {}
  try {
    const url = details && details.url;
    if (url) return new URL(url).hostname || '';
  } catch (_) {}
  return '';
}

function axisHostFromUrl(rawUrl) {
  try {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    return new URL(rawUrl).hostname || '';
  } catch (_) {
    return '';
  }
}

function axisScheduleAdblockStatsBroadcast() {
  if (axisAdblockStatsBroadcastTimer) return;
  axisAdblockStatsBroadcastTimer = setTimeout(() => {
    axisAdblockStatsBroadcastTimer = null;
    try {
      for (const w of BrowserWindow.getAllWindows()) {
        if (!w || w.isDestroyed()) continue;
        w.webContents.send('axis-adblock-stats-updated');
      }
    } catch (_) {}
  }, 180);
}

/** Per-tab page counter - resets on each main-frame navigation (reload, new URL). */
function axisResetAdblockPageStats(profileId, webContentsId, pageUrlOrHost) {
  const wcId = Number(webContentsId) || 0;
  if (!wcId) return;
  const host =
    typeof pageUrlOrHost === 'string' && pageUrlOrHost.includes('://')
      ? axisHostFromUrl(pageUrlOrHost)
      : String(pageUrlOrHost || '').trim();
  const bucket = getAdblockStatsBucket(profileId);
  bucket.byWebContents.set(wcId, emptyAdblockPageStats(host));
  axisScheduleAdblockStatsBroadcast();
}

function axisRecordAdblockBlock(details) {
  const profileId = axisProfileIdForAdblockDetails(details);
  const bucket = getAdblockStatsBucket(profileId);
  const classified = axisClassifyBlockedRequest(details);
  const category =
    classified.category === 'ads' || classified.category === 'trackers'
      ? classified.category
      : 'other';
  const typeKey = axisNormalizeBlockedResourceType(classified.type);
  const blockedHost = classified.host || axisHostFromUrl(details && details.url);
  bucket.totalBlocked += 1;
  if (!bucket.byCategory) bucket.byCategory = { ads: 0, trackers: 0, other: 0 };
  bucket.byCategory[category] = (bucket.byCategory[category] || 0) + 1;

  const pageHost = axisPageHostFromAdblockDetails(details);
  const wcId = details && details.webContentsId;
  if (wcId) {
    const prev = bucket.byWebContents.get(wcId) || emptyAdblockPageStats(pageHost);
    if (pageHost && !prev.host) prev.host = pageHost;
    if (!prev.byCategory) prev.byCategory = { ads: 0, trackers: 0, other: 0 };
    if (!prev.byType || typeof prev.byType !== 'object') prev.byType = {};
    if (!prev.byOtherType || typeof prev.byOtherType !== 'object') prev.byOtherType = {};
    prev.count = (prev.count || 0) + 1;
    prev.byCategory[category] = (prev.byCategory[category] || 0) + 1;
    prev.byType[typeKey] = (prev.byType[typeKey] || 0) + 1;
    if (category === 'other') {
      prev.byOtherType[typeKey] = (prev.byOtherType[typeKey] || 0) + 1;
      prev.recentOtherHosts = axisBumpRecentHost(prev.recentOtherHosts, blockedHost);
    }
    prev.recentHosts = axisBumpRecentHost(prev.recentHosts, blockedHost);
    prev.blockedItems = axisBumpBlockedItem(prev.blockedItems, {
      host: blockedHost,
      category,
      type: typeKey,
    });
    bucket.byWebContents.set(wcId, prev);
  }
  axisScheduleAdblockStatsBroadcast();
}

function axisRecordFingerprintProtection(webContents, pageUrl) {
  try {
    if (!webContents || webContents.isDestroyed()) return;
    const profileId = getProfileIdFromWebContents(webContents);
    const wcId = webContents.id;
    const bucket = getAdblockStatsBucket(profileId);
    const host = axisHostFromUrl(typeof pageUrl === 'string' ? pageUrl : '');
    const prev = bucket.byWebContents.get(wcId) || emptyAdblockPageStats(host);
    if (host && !prev.host) prev.host = host;
    if (prev.fingerprintProtected) return;
    prev.fingerprintProtected = true;
    bucket.byWebContents.set(wcId, prev);
    axisScheduleAdblockStatsBroadcast();
  } catch (_) {}
}

function wrapAxisAdblockStats(blocker) {
  if (!blocker || blocker._axisStatsWrapped) return;
  blocker._axisStatsWrapped = true;
  const origBefore = blocker.onBeforeRequest.bind(blocker);
  blocker.onBeforeRequest = (details, callback) => {
    try {
      const rt = details && details.resourceType;
      if (rt === 'ping' || rt === 'beacon' || rt === 'csp_report' || rt === 'websocket') {
        const profileId = axisProfileIdForAdblockDetails(details);
        const pageHost = axisPageHostFromAdblockDetails(details);
        if (!isAdblockDisabledForSite(profileId, pageHost)) {
          axisRecordAdblockBlock(details);
          callback({ cancel: true });
          return;
        }
      }
    } catch (_) {}
    if (details.resourceType === 'mainFrame' && details.webContentsId) {
      axisResetAdblockPageStats(
        axisProfileIdForAdblockDetails(details),
        details.webContentsId,
        details.url || ''
      );
    }
    const profileId = axisProfileIdForAdblockDetails(details);
    const pageHost = axisPageHostFromAdblockDetails(details);
    if (isAdblockDisabledForSite(profileId, pageHost)) {
      callback({});
      return;
    }
    origBefore(details, (result) => {
      if (result && (result.cancel === true || result.redirectURL)) {
        axisRecordAdblockBlock(details);
      }
      callback(result);
    });
  };
  const origCosmetic = blocker.onInjectCosmeticFilters.bind(blocker);
  blocker.onInjectCosmeticFilters = async (event, url, msg) => {
    try {
      const profileId = getProfileIdFromWebContents(event.sender);
      const host = new URL(url).hostname;
      if (isAdblockDisabledForSite(profileId, host)) return;
    } catch (_) {}
    // Ghostery calls executeJavaScript without awaiting; navigation races reject and
    // spam UnhandledPromiseRejectionWarning (common on YouTube). Swallow those.
    let sender = null;
    let origExec = null;
    try {
      sender = event && event.sender;
      if (sender && !sender.isDestroyed() && typeof sender.executeJavaScript === 'function') {
        origExec = sender.executeJavaScript.bind(sender);
        sender.executeJavaScript = (code, userGesture) => {
          try {
            const result = origExec(code, userGesture);
            if (result && typeof result.then === 'function') {
              return result.catch(() => undefined);
            }
            return result;
          } catch (_) {
            return Promise.resolve(undefined);
          }
        };
      }
      return await origCosmetic(event, url, msg);
    } catch (_) {
      return undefined;
    } finally {
      try {
        if (sender && origExec && !sender.isDestroyed()) sender.executeJavaScript = origExec;
      } catch (_) {}
    }
  };
  // Keep theme-color sniffing alive after Ghostery owns onHeadersReceived.
  if (!blocker._axisThemeWrapped) {
    blocker._axisThemeWrapped = true;
    const origHeaders = blocker.onHeadersReceived.bind(blocker);
    blocker.onHeadersReceived = (details, callback) => {
      try {
        if (details && details.resourceType === 'mainFrame') {
          const raw = details.responseHeaders || {};
          const themeColor =
            (raw['theme-color'] && raw['theme-color'][0]) ||
            (raw['Theme-Color'] && raw['Theme-Color'][0]);
          if (themeColor && details.url) {
            const payload = { url: details.url, color: String(themeColor).trim() };
            for (const w of BrowserWindow.getAllWindows()) {
              if (w.isDestroyed()) continue;
              try {
                w.webContents.send('axis-theme-color-header', payload);
              } catch (_) {}
            }
          }
        }
      } catch (_) {}
      return origHeaders(details, callback);
    };
  }
}

/**
 * Ghostery's BlockingContext.enable() registers global ipcMain handlers every time.
 * Second profile/session throws before network listeners attach. Guard handle/remove
 * so every session still gets network + preload blocking.
 */
function withGhosteryCosmeticIpcGuard(fn, { enabling }) {
  const origHandle = ipcMain.handle.bind(ipcMain);
  const origRemove = ipcMain.removeHandler.bind(ipcMain);
  ipcMain.handle = (channel, listener) => {
    if (AXIS_GHOSTERY_COSMETIC_CHANNELS.includes(channel)) {
      if (axisGhosteryIpcRegistered.has(channel)) return undefined;
      const result = origHandle(channel, listener);
      axisGhosteryIpcRegistered.add(channel);
      return result;
    }
    return origHandle(channel, listener);
  };
  ipcMain.removeHandler = (channel) => {
    if (AXIS_GHOSTERY_COSMETIC_CHANNELS.includes(channel)) {
      // Keep handlers while any session still has blocking enabled.
      if (axisGhosteryBlockingSessionCount > 1) return undefined;
      axisGhosteryIpcRegistered.delete(channel);
      return origRemove(channel);
    }
    return origRemove(channel);
  };
  try {
    if (enabling) axisGhosteryBlockingSessionCount += 1;
    const result = fn();
    if (!enabling) {
      axisGhosteryBlockingSessionCount = Math.max(0, axisGhosteryBlockingSessionCount - 1);
    }
    return result;
  } catch (err) {
    if (enabling) {
      axisGhosteryBlockingSessionCount = Math.max(0, axisGhosteryBlockingSessionCount - 1);
    }
    throw err;
  } finally {
    ipcMain.handle = origHandle;
    ipcMain.removeHandler = origRemove;
  }
}

function syncFingerprintPreloadForSession(sess, enabled) {
  if (!sess || typeof sess.registerPreloadScript !== 'function') return;
  try {
    const prev = axisFingerprintPreloadBySession.get(sess);
    if (!enabled) {
      if (prev) {
        try {
          sess.unregisterPreloadScript(prev);
        } catch (_) {}
        axisFingerprintPreloadBySession.delete(sess);
      }
      return;
    }
    if (prev) return;
    const id = sess.registerPreloadScript({
      type: 'frame',
      filePath: AXIS_FINGERPRINT_PRELOAD_PATH
    });
    axisFingerprintPreloadBySession.set(sess, id);
  } catch (err) {
    console.warn('Axis: fingerprint preload registration failed:', err);
  }
}

function isPrivacyProtectionEnabledForProfile(profileId) {
  const pid = sanitizeProfileId(profileId);
  if (pid === 'incognito') {
    return ensureIncognitoProfileStore().get('adBlockerEnabled', true) !== false;
  }
  return getProfileStore(pid).get('adBlockerEnabled', true) !== false;
}

function normalizeAdblockHostname(hostname) {
  if (!hostname || typeof hostname !== 'string') return '';
  return hostname.trim().toLowerCase().replace(/^www\./, '');
}

function getAdblockSiteExceptions(profileId = AXIS_DEFAULT_PROFILE_ID) {
  const raw = getProfileStore(profileId).get('adBlockerSiteExceptions', {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function isAdblockDisabledForSite(profileId, hostname) {
  const h = normalizeAdblockHostname(hostname);
  if (!h) return false;
  return getAdblockSiteExceptions(profileId)[h] === true;
}

function setAdblockSiteException(profileId, hostname, disabled) {
  const h = normalizeAdblockHostname(hostname);
  if (!h) return false;
  const store = getProfileStore(profileId);
  const next = { ...getAdblockSiteExceptions(profileId) };
  if (disabled) next[h] = true;
  else delete next[h];
  store.set('adBlockerSiteExceptions', next);
  broadcastSettingsUpdated(profileId);
  return true;
}

function getAxisSessionKey(sess) {
  try {
    return sess && typeof sess.partition === 'string' ? sess.partition : '';
  } catch (_) {
    return '';
  }
}

function getAxisAdblockSessions() {
  const out = [];
  for (const sess of axisLiveGuestSessions) {
    try {
      if (sess) out.push(sess);
    } catch (_) {}
  }
  return out;
}

function syncAdBlockerForProfile(profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  if (pid === 'incognito') {
    syncAdBlockerForIncognitoSession();
    return;
  }
  const enabled = getProfileStore(pid).get('adBlockerEnabled', true) !== false;
  const sess = getAxisExtensionSession(pid);
  const key = getAxisSessionKey(sess);
  if (key) axisAdblockSessionToProfile.set(key, pid);
  void applyAxisAdBlockerToSession(sess, enabled);
}

function syncAdBlockerFromStore() {
  syncAdBlockerForProfile(AXIS_DEFAULT_PROFILE_ID);
}

async function syncAllProfilesAdBlocker() {
  for (const p of listAxisProfiles()) {
    syncAdBlockerForProfile(p.id);
  }
  syncAdBlockerForIncognitoSession();
}

async function applyAxisAdBlockerToSession(sess, enabled) {
  if (!sess) return;
  const key = getAxisSessionKey(sess);
  if (!enabled) {
    syncFingerprintPreloadForSession(sess, false);
    if (!axisAdblockBlocker) {
      if (key) axisAdblockEnabledSessionKeys.delete(key);
      return;
    }
    try {
      if (axisAdblockBlocker.isBlockingEnabled(sess)) {
        withGhosteryCosmeticIpcGuard(() => {
          axisAdblockBlocker.disableBlockingInSession(sess);
        }, { enabling: false });
      }
      if (key) axisAdblockEnabledSessionKeys.delete(key);
    } catch (_) {}
    // Ghostery clears webRequest listeners on disable - restore theme sniffing.
    try {
      axisThemeColorSnifferSessions.delete(
        typeof sess.getPartition === 'function' ? sess.getPartition() || 'default' : 'default'
      );
      attachThemeColorHeaderSniffer(sess);
    } catch (_) {}
    return;
  }
  try {
    if (typeof globalThis.fetch !== 'function') {
      console.warn('Axis: privacy protection needs global fetch (Electron 39+)');
      return;
    }
    const { ElectronBlocker } = require('@ghostery/adblocker-electron');
    const fsp = fs.promises;
    const cachePath = path.join(app.getPath('userData'), 'axis-adblock-engine.bin');
    const fetchFn = globalThis.fetch.bind(globalThis);
    if (!axisAdblockLoadPromise) {
      axisAdblockLoadPromise = ElectronBlocker.fromPrebuiltAdsAndTracking(fetchFn, {
        path: cachePath,
        read: (p) => fsp.readFile(p),
        write: (p, buf) => fsp.writeFile(p, buf),
      }).catch((err) => {
        axisAdblockLoadPromise = null;
        console.error('Axis: failed to initialize privacy filter lists:', err);
        throw err;
      });
    }
    const blocker = await axisAdblockLoadPromise;
    axisAdblockBlocker = blocker;
    wrapAxisAdblockStats(blocker);
    if (key && !axisAdblockSessionToProfile.has(key)) {
      axisAdblockSessionToProfile.set(key, AXIS_DEFAULT_PROFILE_ID);
    }
    if (key && axisAdblockEnabledSessionKeys.has(key) && blocker.isBlockingEnabled(sess)) {
      syncFingerprintPreloadForSession(sess, true);
      return;
    }
    if (!blocker.isBlockingEnabled(sess)) {
      withGhosteryCosmeticIpcGuard(() => {
        blocker.enableBlockingInSession(sess);
      }, { enabling: true });
    }
    if (key) axisAdblockEnabledSessionKeys.add(key);
    syncFingerprintPreloadForSession(sess, true);
  } catch (e) {
    console.warn('Axis: enable privacy protection on session failed:', e);
  }
}

async function applyAxisAdBlockerEnabled(enabled) {
  const sessions = getAxisAdblockSessions();
  if (!enabled) {
    if (!axisAdblockBlocker) return;
    for (const s of sessions) {
      await applyAxisAdBlockerToSession(s, false);
    }
    return;
  }
  for (const s of sessions) {
    await applyAxisAdBlockerToSession(s, true);
  }
}

/**
 * Enable Chromium spellchecker on a session. macOS uses the native OS spellchecker (no
 * dictionary download); Windows/Linux uses Hunspell and downloads dictionaries from the
 * default Chromium URL - do NOT call setSpellCheckerDictionaryDownloadURL('') or downloads
 * are disabled and nothing gets flagged. Languages default to the app locale + en-US as a
 * fallback so words are flagged on first right-click in a text field.
 */
function configureSpellChecker(sess) {
  if (!sess) return;
  try {
    let langs = [];
    try {
      if (typeof sess.availableSpellCheckerLanguages !== 'undefined') {
        langs = Array.isArray(sess.availableSpellCheckerLanguages)
          ? sess.availableSpellCheckerLanguages
          : [];
      }
    } catch (_) {}
    const preferred = [];
    try {
      const locale = (app.getLocale && app.getLocale()) || 'en-US';
      const short = String(locale).split('-')[0];
      if (short === 'en') {
        preferred.push(locale === 'en-GB' ? 'en-GB' : 'en-US');
      } else {
        preferred.push(locale);
        if (short && short !== locale) preferred.push(short);
        preferred.push('en-US');
      }
    } catch (_) {
      preferred.push('en-US');
    }
    const unique = preferred.filter((l, i) => l && preferred.indexOf(l) === i);
    const isMac = process.platform === 'darwin';
    const chosen = isMac || !langs.length
      ? unique
      : unique.filter((l) => langs.includes(l));
    const final = chosen.length ? chosen : ['en-US'];
    if (typeof sess.setSpellCheckerLanguages === 'function') {
      sess.setSpellCheckerLanguages(final);
    }
    if (typeof sess.setSpellCheckerEnabled === 'function') {
      sess.setSpellCheckerEnabled(true);
    }
    for (const word of axisCustomDictionary) {
      try { sess.addWordToSpellCheckerDictionary(word); } catch (_) {}
    }
  } catch (error) {
    console.warn('configureSpellChecker failed:', error);
  }
}

/**
 * Manual Hunspell (nspell + dictionary-en) as a workaround for a longstanding Electron
 * bug where `context-menu` params on `<webview>` guests come back with an empty
 * `misspelledWord` / `dictionarySuggestions` on macOS even when the session spell
 * checker is active. We run our own check against the same word the user right-clicked
 * on, extracted from the guest via `executeJavaScript`, and inject suggestions into
 * the native context menu from the main process.
 */
let axisSpellEngine = null;
let axisSpellEngineLoading = null;
function ensureSpellEngineLoaded() {
  if (axisSpellEngine) return Promise.resolve(axisSpellEngine);
  if (axisSpellEngineLoading) return axisSpellEngineLoading;
  axisSpellEngineLoading = new Promise((resolve) => {
    try {
      const nspell = require('nspell');
      const dictDir = path.dirname(require.resolve('dictionary-en'));
      const aff = fs.readFileSync(path.join(dictDir, 'index.aff'));
      const dic = fs.readFileSync(path.join(dictDir, 'index.dic'));
      axisSpellEngine = nspell(aff, dic);
      resolve(axisSpellEngine);
    } catch (error) {
      console.warn('[axis:spell] failed to load nspell + dictionary-en:', error);
      resolve(null);
    }
  });
  return axisSpellEngineLoading;
}

/** In-memory set of user-added dictionary words, applied on top of nspell's dictionary. */
const axisCustomDictionary = new Set();

/** True iff the nspell engine flags `word` as misspelled (after custom dictionary). */
function isWordMisspelled(word) {
  if (!word || !axisSpellEngine) return false;
  if (axisCustomDictionary.has(word) || axisCustomDictionary.has(word.toLowerCase())) return false;
  try { return !axisSpellEngine.correct(word); } catch (_) { return false; }
}

/** Top-N suggestions from the nspell engine; empty when engine is not ready. */
function getSpellSuggestions(word, max) {
  if (!word || !axisSpellEngine) return [];
  try {
    const list = axisSpellEngine.suggest(word) || [];
    return list.slice(0, max || 6);
  } catch (_) { return []; }
}

/**
 * Ask the guest WebContents for the word under the click position. Uses
 * `caretPositionFromPoint` for contenteditable / textNode targets and falls back to
 * the `<input>`/`<textarea>` `value` + `selectionStart` for form controls. The `x`
 * / `y` arguments are GUEST-local (from `context-menu` event `params.x` / `.y`).
 */
async function getWordAtGuestPoint(guest, x, y) {
  if (!guest || guest.isDestroyed()) return '';
  const px = Number.isFinite(x) ? Number(x) : 0;
  const py = Number.isFinite(y) ? Number(y) : 0;
  const js = `(function(){
    try {
      var x = ${px}, y = ${py};
      var el = document.elementFromPoint(x, y);
      var WORD = /[A-Za-z\\u00C0-\\u024F\\u0370-\\u03FF'\\-]/;
      var isWord = function(ch){ return WORD.test(ch || ''); };
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
        var v = (el.value != null ? String(el.value) : '');
        var pos = (typeof el.selectionStart === 'number') ? el.selectionStart : v.length;
        pos = Math.max(0, Math.min(v.length, pos));
        var s = pos, e = pos;
        while (s > 0 && isWord(v.charAt(s-1))) s--;
        while (e < v.length && isWord(v.charAt(e))) e++;
        return (v.substring(s, e) || '').replace(/^['\\-]+|['\\-]+$/g, '');
      }
      var range = null;
      if (typeof document.caretPositionFromPoint === 'function') {
        var p = document.caretPositionFromPoint(x, y);
        if (p && p.offsetNode) {
          range = document.createRange();
          range.setStart(p.offsetNode, p.offset);
          range.collapse(true);
        }
      } else if (typeof document.caretRangeFromPoint === 'function') {
        range = document.caretRangeFromPoint(x, y);
      }
      if (range && range.startContainer && range.startContainer.nodeType === 3) {
        var text = String(range.startContainer.textContent || '');
        var off = range.startOffset;
        var s2 = off, e2 = off;
        while (s2 > 0 && isWord(text.charAt(s2-1))) s2--;
        while (e2 < text.length && isWord(text.charAt(e2))) e2++;
        return (text.substring(s2, e2) || '').replace(/^['\\-]+|['\\-]+$/g, '');
      }
      return '';
    } catch (err) { return ''; }
  })();`;
  try {
    const word = await guest.executeJavaScript(js, true);
    return typeof word === 'string' ? word.trim() : '';
  } catch (_) {
    return '';
  }
}

/** Add a word to every known session's custom dictionary + our nspell overlay so it sticks across main + incognito. */
function addWordToAllSpellCheckerDictionaries(word) {
  const w = String(word || '').trim();
  if (!w) return false;
  axisCustomDictionary.add(w);
  axisCustomDictionary.add(w.toLowerCase());
  if (axisSpellEngine && typeof axisSpellEngine.add === 'function') {
    try { axisSpellEngine.add(w); } catch (_) {}
  }
  let added = true;
  for (const sess of axisLiveGuestSessions) {
    if (!sess || typeof sess.addWordToSpellCheckerDictionary !== 'function') continue;
    try { sess.addWordToSpellCheckerDictionary(w); } catch (_) {}
  }
  return added;
}

/** Heuristic: window.open / target=_blank to a file URL should download, not spawn a guest tab. */
function axisIsLikelyDownloadUrl(url) {
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const path = u.pathname.toLowerCase();
    if (
      /\.(zip|rar|7z|tar|gz|bz2|xz|dmg|pkg|exe|msi|deb|rpm|apk|ipa|pdf|doc|docx|xls|xlsx|ppt|pptx|csv|txt|json|xml|mp3|mp4|m4a|wav|flac|avi|mkv|mov|webm|png|jpe?g|gif|webp|svg|ico|bin|iso|torrent|crx|xpi|wasm|woff2?|ttf|otf|eot|apk)$/i.test(
        path
      )
    ) {
      return true;
    }
    if (/\/download(?:s)?(?:\/|$|\?)/i.test(path)) return true;
    if (u.searchParams.has('download')) return true;
    if (u.searchParams.get('export') === 'download') return true;
    if (u.searchParams.has('response-content-disposition')) return true;
    if (/[?&]attachment(?:=|$|&)/i.test(u.search)) return true;
    if (/[?&]dl(?:=|$|&)/i.test(u.search)) return true;
  } catch (_) {
    /* ignore */
  }
  return false;
}

function axisShouldHandleAsDownloadNotNewTab(details) {
  if (!details) return false;
  if (details.disposition === 'save-to-disk') return true;
  return axisIsLikelyDownloadUrl(details.url);
}

/**
 * Chrome Web Store / Mozilla AMO “Add” buttons often start a guest download of `.crx` / `.xpi`.
 * Cancel so files don’t land in Downloads - Axis installs via main-process fetch + Install in Axis.
 */
function axisShouldCancelChromeExtensionPackageDownload(item) {
  try {
    const u = String(item.getURL?.() || '');
    if (!u) return false;
    if (/https?:\/\/clients2\.google\.com\/service\/update2\/crx\b/i.test(u)) return true;
    if (/https?:\/\/clients2\.google\.com\/crx\b/i.test(u)) return true;
    if (/https?:\/\/addons\.mozilla\.org\/[^?]*\/downloads\/file\//i.test(u)) return true;
    if (/https?:\/\/addons\.cdn\.mozilla\.net\//i.test(u)) return true;
    if (/https?:\/\/product-files\.mozilla\.net\//i.test(u)) return true;
  } catch (_) {
    /* ignore */
  }
  return false;
}

function axisSignalDownloadActivitySoon() {
  axisDownloadUiTouch();
  broadcastAxisDownloadActivity();
}

function attachDownloadActivityTracking(sess) {
  if (!sess || typeof sess.on !== 'function') return;
  if (axisDownloadTrackingSessions.has(sess)) return;
  axisDownloadTrackingSessions.add(sess);
  sess.on('will-download', (event, item) => {
    if (axisShouldCancelChromeExtensionPackageDownload(item)) {
      try {
        event.preventDefault();
      } catch (_) {
        /* ignore */
      }
      return;
    }
    axisActiveDownloadItems.add(item);
    axisDownloadItemMeta.set(item, {
      startedAt: Date.now(),
      axisId: nextAxisDownloadSessionId++
    });
    axisDownloadUiTouch();
    const onUpdated = () => scheduleAxisDownloadProgressBroadcast();
    item.on('updated', onUpdated);
    item.once('done', () => {
      try {
        item.removeListener('updated', onUpdated);
      } catch (_) {}
      axisActiveDownloadItems.delete(item);
      axisDownloadItemMeta.delete(item);
      axisDownloadUiTouch();
      broadcastAxisDownloadActivity();
    });
    broadcastAxisDownloadActivity();
  });
}

function listAxisActiveDownloads() {
  const out = [];
  for (const item of axisActiveDownloadItems) {
    try {
      const savePath = item.getSavePath && item.getSavePath();
      const filename = item.getFilename && item.getFilename();
      const totalBytes = item.getTotalBytes ? Number(item.getTotalBytes()) : 0;
      const receivedBytes = item.getReceivedBytes ? Number(item.getReceivedBytes()) : 0;
      const bytesPerSecond = item.getCurrentBytesPerSecond ? Number(item.getCurrentBytesPerSecond()) : 0;
      const meta = axisDownloadItemMeta.get(item) || { startedAt: Date.now(), axisId: 0 };
      const remainingBytes = totalBytes > 0 ? Math.max(0, totalBytes - receivedBytes) : 0;
      const etaSeconds = bytesPerSecond > 0 && remainingBytes > 0
        ? Math.ceil(remainingBytes / bytesPerSecond)
        : null;
      out.push({
        axisId: meta.axisId || 0,
        filename: filename || (savePath ? path.basename(savePath) : ''),
        path: savePath || '',
        totalBytes: Number.isFinite(totalBytes) ? totalBytes : 0,
        receivedBytes: Number.isFinite(receivedBytes) ? receivedBytes : 0,
        bytesPerSecond: Number.isFinite(bytesPerSecond) ? bytesPerSecond : 0,
        etaSeconds: Number.isFinite(etaSeconds) ? etaSeconds : null,
        startedAt: meta.startedAt || Date.now()
      });
    } catch (_) {
      /* item may be destroyed between ticks */
    }
  }
  return out;
}

/** Native caption button row height (Win11 overlay); keep in sync with `styles.css` `--axis-win-titlebar-height`. */
const AXIS_WIN_TITLE_BAR_HEIGHT = 48;

function axisWin32ShellMaterial() {
  if (process.platform !== 'win32') return 'acrylic';
  try {
    const parts = String(os.release() || '').split('.');
    const build = parseInt(parts[2], 10) || 0;
    if (build >= 22000) return 'mica';
  } catch (_) {}
  return 'acrylic';
}

/** Win32 shell material from Settings ▸ Window transparency (0 = opaque, no DWM glass). */
function axisWin32MaterialForChromeLight(rawN) {
  const n = Number(rawN);
  const v = Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 50;
  if (v <= 0) return 'none';
  const base = axisWin32ShellMaterial();
  if (base === 'mica') return 'mica';
  return 'acrylic';
}

function getAxisWin32TitleBarChromeOptions(symbolColor = '#d6d6d6') {
  return {
    backgroundMaterial: axisWin32ShellMaterial(),
    titleBarStyle: 'hidden',
    roundedCorners: true,
    titleBarOverlay: {
      color: '#00000000',
      symbolColor,
      height: AXIS_WIN_TITLE_BAR_HEIGHT
    }
  };
}

/** Native macOS 26+ liquid glass. Vibrancy materials are a dark scrim and must not be stacked on this. */
let axisLiquidGlass = undefined;
function loadAxisLiquidGlass() {
  if (process.platform !== 'darwin') return null;
  if (axisLiquidGlass !== undefined) return axisLiquidGlass;
  try {
    const loaded = require('electron-liquid-glass');
    const api = loaded && typeof loaded.addView === 'function' ? loaded : loaded && loaded.default;
    axisLiquidGlass = api && typeof api.addView === 'function' ? api : null;
  } catch (err) {
    console.error('[axis] liquid glass unavailable', err);
    axisLiquidGlass = null;
  }
  return axisLiquidGlass;
}

/** Theme color as #RRGGBBAA. Alpha follows the transparency slider so the blur stays tinted. */
function axisMixHex(a, b) {
  const parse = (hex) => {
    let x = String(hex || '').trim().replace('#', '');
    if (x.length === 3) x = x.split('').map((c) => c + c).join('');
    if (!/^[0-9a-fA-F]{6}$/.test(x)) return null;
    return [parseInt(x.slice(0, 2), 16), parseInt(x.slice(2, 4), 16), parseInt(x.slice(4, 6), 16)];
  };
  const A = parse(a);
  const B = parse(b);
  if (!A || !B) return a || b || '#1a1a1a';
  return `#${A.map((v, i) => Math.round(v * 0.5 + B[i] * 0.5).toString(16).padStart(2, '0')).join('')}`;
}

function axisPickScheduleSlot(list, now) {
  if (!Array.isArray(list) || !list.length) return null;
  const mins = now.getHours() * 60 + now.getMinutes();
  const toMin = (value) => {
    const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(value || '').trim());
    if (!m) return null;
    const h = Math.min(23, Math.max(0, Number(m[1])));
    const min = Math.min(59, Math.max(0, Number(m[2])));
    return h * 60 + min;
  };
  let best = null;
  let bestStart = -1;
  let latest = null;
  let latestStart = -1;
  let earliest = Infinity;
  let count = 0;
  for (const slot of list) {
    const start = toMin(slot && slot.start);
    if (start == null) continue;
    count += 1;
    if (start <= mins && start >= bestStart) {
      best = slot;
      bestStart = start;
    }
    if (start >= latestStart) {
      latest = slot;
      latestStart = start;
    }
    if (start < earliest) earliest = start;
  }
  if (best) return best;
  if (count >= 2 && mins < earliest) return latest;
  return null;
}

function axisActiveShellTint(profileId) {
  const store = getProfileStore(profileId);
  let theme = store.get('themeColor', '#1a1a1a');
  let second = store.get('gradientColor', theme);
  let useGrad = !!store.get('gradientEnabled', false);
  if (store.get('themeScheduleEnabled')) {
    const list = store.get('themeSchedule');
    const slot = axisPickScheduleSlot(list, new Date());
    if (slot && slot.themeColor) theme = slot.themeColor;
    if (slot && slot.gradientColor) second = slot.gradientColor;
    useGrad = !!(slot && slot.gradientEnabled === true);
  }
  return useGrad ? axisMixHex(theme, second) : theme;
}

const axisVibrancyPending = new Set();
let axisVibrancyTimer = null;
function scheduleAxisVibrancy(browserWindow) {
  if (!browserWindow || browserWindow.isDestroyed()) return;
  axisVibrancyPending.add(browserWindow);
  clearTimeout(axisVibrancyTimer);
  axisVibrancyTimer = setTimeout(() => {
    axisVibrancyTimer = null;
    const wins = [...axisVibrancyPending];
    axisVibrancyPending.clear();
    for (const win of wins) {
      if (!win.isDestroyed()) applyVibrancyToWindow(win);
    }
  }, 32);
}

function axisLiquidGlassTint(themeColor, light, opts = {}) {
  let hex = String(themeColor || '#1a1a1a').trim().replace('#', '');
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) hex = '1a1a1a';
  const t = Math.max(0, Math.min(100, Number(light) || 0)) / 100;
  const focused = !!(opts && opts.focused);
  let alpha = 0.18 - t * 0.08;
  if (focused) alpha += 0.14;
  const aa = Math.round(Math.max(focused ? 0.2 : 0.08, Math.min(focused ? 0.48 : 0.2, alpha)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `#${hex}${aa}`.toUpperCase();
}

function applyAxisLiquidGlass(browserWindow, tintColor) {
  if (!browserWindow || browserWindow.isDestroyed() || browserWindow.__axisIsIncognito) return false;
  const glass = loadAxisLiquidGlass();
  if (!glass) return false;
  try {
    if (typeof glass.isGlassSupported === 'function' && !glass.isGlassSupported()) return false;
  } catch (_) {
    return false;
  }
  try {
  if (
      browserWindow.__axisLiquidGlassTint === tintColor &&
      browserWindow.__axisLiquidGlassId >= 0
    ) {
      pinAxisLiquidGlassLook(browserWindow);
      return true;
    }
    const id = glass.addView(browserWindow.getNativeWindowHandle(), {
      cornerRadius: 0,
      opaque: false,
      tintColor
    });
    if (!Number.isFinite(id) || id < 0) return false;
    browserWindow.__axisLiquidGlassId = id;
    browserWindow.__axisLiquidGlassTint = tintColor;
    browserWindow.__axisLiquidGlassFocused = browserWindow.isFocused();
    pinAxisLiquidGlassLook(browserWindow);
    return true;
  } catch (err) {
    console.error('[axis] liquid glass apply failed', err);
    return false;
  }
}

/** Keep glass variant/scrim stable so focusing or blurring never re-composites or flashes transparent. */
function pinAxisLiquidGlassLook(browserWindow) {
  const id = browserWindow && browserWindow.__axisLiquidGlassId;
  if (id == null || id < 0 || !browserWindow || browserWindow.isDestroyed()) return;
  if (browserWindow.__axisLiquidGlassPinnedId === id) return;
  const glass = loadAxisLiquidGlass();
  if (!glass) return;
  try {
    if (typeof glass.unstable_setVariant === 'function') glass.unstable_setVariant(id, 2);
    if (typeof glass.unstable_setScrim === 'function') glass.unstable_setScrim(id, 1);
    if (typeof glass.unstable_setSubdued === 'function') glass.unstable_setSubdued(id, 1);
    browserWindow.__axisLiquidGlassPinnedId = id;
  } catch (_) {}
}

/** macOS vibrancy / Win32 acrylic for browser + Settings chrome from `windowChromeLight`. */
function applyVibrancyToWindow(browserWindow) {
  if (!browserWindow || browserWindow.isDestroyed()) return;
  if (browserWindow.__axisIsIncognito === true) {
    try {
      if (process.platform === 'darwin') {
        browserWindow.setVibrancy(null);
      } else if (process.platform === 'win32') {
        browserWindow.setBackgroundMaterial('none');
      }
      browserWindow.setBackgroundColor('#000000');
    } catch (_) {}
    return;
  }
  const profileId = sanitizeProfileId(browserWindow.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
  const raw = getProfileStore(profileId).get('windowChromeLight', 50);
  const n = Number(raw);
  const solidChrome = Number.isFinite(n) ? n <= 0 : false;
  const uiTheme = getProfileStore(profileId).get('uiTheme', 'dark');
  const opaqueBg =
    uiTheme === 'light' && !browserWindow.__axisIsIncognito ? '#f3f3f5' : '#0e0e10';

  if (process.platform === 'darwin') {
    try {
      if (solidChrome) {
        browserWindow.setVibrancy(null);
        browserWindow.setBackgroundColor(opaqueBg);
      } else {
        browserWindow.setVibrancy(null);
        browserWindow.setBackgroundColor('#00000000');
        const light = Number.isFinite(n) ? n : 50;
        const settingsWin = !!browserWindow.__axisIsSettingsWindow;
        const settingsLight = settingsWin && getProfileStore(profileId).get('uiTheme', 'dark') === 'light';
        const tintStable = settingsWin
          ? axisLiquidGlassTint(settingsLight ? '#f4f4f6' : '#1c1c1e', light, { focused: false })
          : axisLiquidGlassTint(axisActiveShellTint(profileId), light, { focused: false });
        if (!applyAxisLiquidGlass(browserWindow, tintStable)) {
          browserWindow.setVibrancy('under-window');
        }
      }
    } catch (_) {
      /* ignore */
    }
    return;
  }

  if (process.platform === 'win32') {
    try {
      const material = axisWin32MaterialForChromeLight(raw);
      if (material === 'none') {
        browserWindow.setBackgroundMaterial('none');
        browserWindow.setBackgroundColor(opaqueBg);
      } else {
        browserWindow.setBackgroundMaterial(material);
        browserWindow.setBackgroundColor('#00000000');
      }
    } catch (_) {
      /* ignore */
    }
    applyWindowsTitleBarOverlay(browserWindow);
  }
}

function applyMainWindowVibrancyFromStore() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  applyVibrancyToWindow(mainWindow);
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed() && w !== mainWindow) applyVibrancyToWindow(w);
  }
}
let isQuitConfirmed = false;
let isUserQuitting = false;

/** macOS frameless + hiddenInset: inset from the content (client) edge - must match setWindowButtonPosition docs. */
const MACOS_TRAFFIC_LIGHT_INSET = 16;
/**
 * Horizontal span of the close + minimize + zoom cluster in **points** (AppKit layout; varies slightly by OS).
 * `setWindowButtonPosition({x})` sets the **close** button's left edge (LTR). For the right sidebar we need
 * `x + cluster ≈ clientWidth − inset` so the zoom button clears the edge by the same inset as the left case.
 * 52pt was tight for Big Sur+ button sizes; ~60pt matches measured layouts on recent macOS.
 */
const MACOS_TRAFFIC_LIGHT_CLUSTER_WIDTH = 60;

/** macOS frameless + hiddenInset: traffic-light position only (`roundedCorners` = Electron default). */
const AXIS_MACOS_BROWSER_WINDOW_SHAPE =
  process.platform === 'darwin'
    ? { trafficLightPosition: { x: MACOS_TRAFFIC_LIGHT_INSET, y: MACOS_TRAFFIC_LIGHT_INSET } }
    : {};

const AXIS_BROWSER_SHELL_WEB_PREFERENCES = {
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  webviewTag: true,
  preload: path.join(__dirname, 'preload.js'),
  backgroundThrottling: false,
  offscreen: false,
  experimentalFeatures: true,
  v8CacheOptions: 'code',
  spellcheck: false,
  webSecurity: true,
  disableHtmlFullscreenWindowResize: true,
  webgl: true,
  enableBlinkFeatures:
    'CSSColorSchemeUARendering,CSSContainerQueries,EnableThrottleForegroundTimers,WebGPU,WebGPUDawn'
};

function getAxisBrowserShellWindowChromeOptions() {
  if (process.platform === 'darwin') {
    return {
      titleBarStyle: 'hiddenInset',
      visualEffectState: 'active',
      ...AXIS_MACOS_BROWSER_WINDOW_SHAPE
    };
  }
  if (process.platform === 'win32') {
    return {
      autoHideMenuBar: true,
      thickFrame: true,
      ...getAxisWin32TitleBarChromeOptions('#d6d6d6')
    };
  }
  return {};
}

function getAxisBrowserShellWindowOptions(overrides = {}) {
  const webPreferences = {
    ...AXIS_BROWSER_SHELL_WEB_PREFERENCES,
    ...(overrides.webPreferences || {})
  };
  const { webPreferences: _omit, ...rest } = overrides;
  return {
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    icon: APP_ICON_PATH,
    frame: false,
    show: false,
    transparent: true,
    backgroundColor: '#00000000',
    ...getAxisBrowserShellWindowChromeOptions(),
    ...rest,
    webPreferences
  };
}

function applyWindowsTitleBarOverlay(browserWindow) {
  if (process.platform !== 'win32' || !browserWindow || browserWindow.isDestroyed()) return;
  try {
    const profileId = sanitizeProfileId(browserWindow.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
    const stored = getProfileStore(profileId).get('uiTheme', 'dark');
    const isLight = stored === 'light';
    browserWindow.setTitleBarOverlay({
      color: '#00000000',
      symbolColor: isLight ? '#1c1c1c' : '#d6d6d6',
      height: AXIS_WIN_TITLE_BAR_HEIGHT
    });
  } catch (_) {}
}

/** Keep Win32 caption colors/icons coherent after maximize / fullscreen. */
function attachWindowsTitleBarOverlayReflow(browserWindow) {
  if (process.platform !== 'win32' || !browserWindow) return;
  const refresh = () => {
    if (browserWindow.isDestroyed()) return;
    applyWindowsTitleBarOverlay(browserWindow);
  };
  browserWindow.on('maximize', refresh);
  browserWindow.on('unmaximize', refresh);
  browserWindow.on('enter-full-screen', refresh);
  browserWindow.on('leave-full-screen', refresh);
}

/** Win32: hide the legacy application menu bar (Alt); keep accelerators via auto-hide menu. */
function applyWindowsShellWindowPolicy(browserWindow) {
  if (process.platform !== 'win32' || !browserWindow || browserWindow.isDestroyed()) return;
  try {
    browserWindow.setAutoHideMenuBar(true);
    browserWindow.setMenuBarVisibility(false);
  } catch (_) {}
}

/** Native OS quit prompt (macOS + Windows). Linux keeps in-renderer confirmation. */
function axisQuitFromUserAction() {
  isUserQuitting = true;
  if (process.platform === 'darwin' || process.platform === 'win32') {
    if (showNativeQuitDialog()) {
      void finishConfirmedQuit();
    } else {
      isUserQuitting = false;
      isQuitConfirmed = false;
    }
    return;
  }
  const w = getActiveAxisWindow();
  if (w && !w.isDestroyed()) {
    w.webContents.send('request-quit');
  } else {
    void finishConfirmedQuit();
  }
}

function getBrowserWindowClientWidth(browserWindow) {
  try {
    const b = browserWindow.getContentBounds();
    if (b && Number.isFinite(b.width) && b.width > 0) return Math.round(b.width);
  } catch (_) {}
  try {
    const b = browserWindow.getBounds();
    if (b && Number.isFinite(b.width) && b.width > 0) return Math.round(b.width);
  } catch (_) {}
  return 0;
}

function getBrowserWindowClientHeight(browserWindow) {
  try {
    const b = browserWindow.getContentBounds?.() || browserWindow.getBounds();
    if (b && Number.isFinite(b.height) && b.height > 0) return Math.round(b.height);
  } catch (_) {}
  return 0;
}

function positionMacTrafficLights(browserWindow, sidebarOnRight, tabBarLayout) {
  if (process.platform !== 'darwin' || !browserWindow || browserWindow.isDestroyed()) return;
  const width = getBrowserWindowClientWidth(browserWindow);
  if (width <= 0) return;
  const inset = MACOS_TRAFFIC_LIGHT_INSET;
  const layout = normalizeGlobalTabBarLayout(
    tabBarLayout || browserWindow.__axisTabBarLayout || 'side'
  );
  browserWindow.__axisTabBarLayout = layout;
  const horizontal = layout === 'top' || layout === 'bottom';
  let y = inset;
  if (layout === 'bottom') {
    /* Tabs live at the bottom; keep stoplights at the top (macOS convention). */
    y = inset;
  } else if (layout === 'top' && horizontal) {
    y = inset;
  }
  if (sidebarOnRight && !horizontal) {
    const x = Math.max(
      8,
      Math.round(width - MACOS_TRAFFIC_LIGHT_CLUSTER_WIDTH - inset)
    );
    browserWindow.setWindowButtonPosition({ x, y });
  } else {
    browserWindow.setWindowButtonPosition({ x: inset, y });
  }
}

function attachMacTrafficLightResize(browserWindow) {
  if (process.platform !== 'darwin' || !browserWindow) return;
  const schedule = () => {
    if (browserWindow.__axisTrafficReflowTimer) {
      clearTimeout(browserWindow.__axisTrafficReflowTimer);
    }
    browserWindow.__axisTrafficReflowTimer = setTimeout(() => {
      browserWindow.__axisTrafficReflowTimer = null;
      if (browserWindow.isDestroyed()) return;
      positionMacTrafficLights(
        browserWindow,
        !!browserWindow.__axisSidebarRight,
        browserWindow.__axisTabBarLayout
      );
    }, 16);
  };
  browserWindow.on('resize', schedule);
  browserWindow.on('enter-full-screen', schedule);
  browserWindow.on('leave-full-screen', schedule);
}

/**
 * macOS Electron 29+: uncapped live-resize events outrun the compositor; cap to ~60Hz so
 * shell layout and OOPIF webview guests stay in sync (see electron/electron#36280).
 */
function attachMacWindowResizePace(browserWindow) {
  if (process.platform !== 'darwin' || !browserWindow) return;
  let prev = 0;
  browserWindow.on('will-resize', (event, newBounds) => {
    event.preventDefault();
    const now = performance.now();
    if (now - prev < 1000 / 60) return;
    prev = now;
    try {
      if (!browserWindow.isDestroyed()) browserWindow.setBounds(newBounds);
    } catch (_) {}
  });
}

/** Shell: disable animated chrome during OS resize; one guest layout sync when the drag ends. */
function attachWebviewHostResizeSignals(browserWindow) {
  if (!browserWindow) return;
  let settleTimer = null;
  const sendActive = (active) => {
    if (browserWindow.isDestroyed()) return;
    try {
      browserWindow.webContents.send('axis-host-resize-active', !!active);
    } catch (_) {}
  };
  const sendSettled = () => {
    if (browserWindow.isDestroyed()) return;
    try {
      browserWindow.webContents.send('axis-host-resize-settled');
    } catch (_) {}
  };
  const finishResize = () => {
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    sendActive(false);
    sendSettled();
  };
  browserWindow.on('will-resize', () => sendActive(true));
  browserWindow.on('resize', () => {
    sendActive(true);
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(finishResize, 96);
  });
  browserWindow.on('resized', finishResize);
}

/** Tell the shell when OS fullscreen hides traffic lights so sidebar chrome can lift. */
function attachFullscreenShellSignals(browserWindow) {
  if (!browserWindow) return;
  const send = () => {
    if (browserWindow.isDestroyed()) return;
    try {
      browserWindow.webContents.send('axis-window-fullscreen', {
        fullscreen: !!browserWindow.isFullScreen()
      });
    } catch (_) {}
  };
  browserWindow.on('enter-full-screen', () => {
    send();
    const htmlFs = browserWindow.__axisHtmlFsPending
      || (browserWindow.__axisHtmlFsGuests && browserWindow.__axisHtmlFsGuests.size)
      || (browserWindow.__axisHtmlFsBlockUserUntil && Date.now() < browserWindow.__axisHtmlFsBlockUserUntil);
    if (htmlFs) {
      browserWindow.__axisHtmlFsPending = false;
      return;
    }
    browserWindow.__axisUserWantedFullscreen = true;
  });
  browserWindow.on('leave-full-screen', () => {
    send();
    if (!browserWindow.__axisHtmlFsGuests || browserWindow.__axisHtmlFsGuests.size === 0) {
      browserWindow.__axisUserWantedFullscreen = false;
      return;
    }
    browserWindow.__axisHtmlFsGuests.clear();
    browserWindow.__axisHtmlFsPending = false;
    try {
      browserWindow.webContents.send('axis-guest-html-fullscreen', {
        active: false,
        guestWebContentsId: 0
      });
    } catch (_) {}
    restoreHostAfterGuestHtmlFullscreen(browserWindow);
  });
  browserWindow.webContents.on('did-finish-load', send);
}

// ========== Keyboard Shortcuts (Global Functions) ==========

const AXIS_ARROW_KEY_ALIASES = {
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down'
};

const AXIS_SHORTCUT_MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Cmd'];

function normalizeShortcutKey(key) {
  if (!key || typeof key !== 'string') return key;
  if (AXIS_ARROW_KEY_ALIASES[key]) return AXIS_ARROW_KEY_ALIASES[key];
  if (key === ' ') return 'Space';
  if (key === 'Escape') return 'Esc';
  if (key.length === 1) return key.toUpperCase();
  return key;
}

/** Canonical Electron accelerator string (ArrowLeft → Left, sorted modifiers). */
function normalizeAccelerator(accel) {
  if (!accel || typeof accel !== 'string') return accel;
  const parts = accel
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  const mods = new Set();
  let key = null;
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'cmd' || lower === 'command') {
      mods.add('Cmd');
    } else if (lower === 'commandorcontrol') {
      mods.add(process.platform === 'darwin' ? 'Cmd' : 'Ctrl');
    } else if (lower === 'ctrl' || lower === 'control') {
      mods.add('Ctrl');
    } else if (lower === 'alt' || lower === 'option') {
      mods.add('Alt');
    } else if (lower === 'shift') {
      mods.add('Shift');
    } else {
      key = normalizeShortcutKey(part);
    }
  }
  const orderedMods = AXIS_SHORTCUT_MODIFIER_ORDER.filter((m) => mods.has(m));
  if (!key) return orderedMods.join('+');
  return [...orderedMods, key].join('+');
}

function shortcutUsesArrowKey(accel) {
  if (!accel || typeof accel !== 'string') return false;
  const parts = accel.split('+');
  const key = parts[parts.length - 1];
  return key === 'Left' || key === 'Right' || key === 'Up' || key === 'Down';
}

/** Per-profile shortcut maps - rebuilt only when shortcuts change. */
const axisShortcutCacheByProfile = new Map();

function broadcastShortcutMapToGuests(profileId = null) {
  const { webContents } = require('electron');
  const targetPid = profileId != null ? sanitizeProfileId(profileId) : null;
  for (const wc of webContents.getAllWebContents()) {
    if (!wc || wc.isDestroyed()) continue;
    if (!isAxisWebviewGuestContents(wc)) continue;
    const pid = getProfileIdForWebContents(wc);
    if (targetPid && pid !== targetPid) continue;
    try {
      wc.send('axis-shortcut-map', getShortcuts(pid));
    } catch (_) {}
  }
}

function invalidateShortcutCache(profileId = null) {
  if (profileId == null) {
    axisShortcutCacheByProfile.clear();
  } else {
    axisShortcutCacheByProfile.delete(sanitizeProfileId(profileId));
  }
  broadcastShortcutMapToGuests(profileId);
}

function sanitizeCustomUserShortcut(item) {
  if (!item || typeof item !== 'object') return null;
  const id =
    String(item.id || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 48) || `c${Date.now().toString(36)}`;
  const name = String(item.name || 'Shortcut').trim().slice(0, 80) || 'Shortcut';
  const allowed = getAllowedCustomShortcutActions();
  const { builderStepsToActions } = require('./axis-shortcut-builder.js');
  let builderSteps = Array.isArray(item.builderSteps) ? item.builderSteps : null;
  let steps = [];
  if (builderSteps && builderSteps.length) {
    steps = builderStepsToActions(builderSteps).filter((s) => allowed.has(s));
  }
  if (!steps.length && Array.isArray(item.steps)) {
    for (const step of item.steps) {
      if (typeof step === 'string' && allowed.has(step)) {
        steps.push(step);
        continue;
      }
      if (step && step.verb && step.target) {
        const actions = builderStepsToActions([step]).filter((s) => allowed.has(s));
        if (actions[0]) steps.push(actions[0]);
      }
    }
  }
  const legacy = String(item.command || item.action || '').trim();
  if (!steps.length && legacy && allowed.has(legacy)) steps = [legacy];
  if (!steps.length) return null;
  if (!builderSteps || !builderSteps.length) {
    const { actionToBuilderStep } = require('./axis-shortcut-builder.js');
    builderSteps = steps.map((s) => actionToBuilderStep(s));
  }
  const keysRaw = String(item.keys || item.accel || '').trim();
  const keys = keysRaw ? normalizeAccelerator(keysRaw) : '';
  return { id, name, kind: 'macro', steps, builderSteps, keys, command: steps[0] };
}

/** Safe atomic browser actions users may chain in custom shortcuts. */
function getAllowedCustomShortcutActions() {
  return new Set(AXIS_SHORTCUT_ALLOWED_IDS);
}

function axisGuestNavigationHistory(contents) {
  if (!contents || contents.isDestroyed?.()) return null;
  try {
    const nav = contents.navigationHistory;
    if (nav && typeof nav.canGoBack === 'function') return nav;
  } catch (_) {}
  return contents;
}

function axisGuestCanGoBack(contents) {
  const nav = axisGuestNavigationHistory(contents);
  if (!nav) return false;
  try {
    return !!nav.canGoBack();
  } catch (_) {
    return false;
  }
}

function axisGuestCanGoForward(contents) {
  const nav = axisGuestNavigationHistory(contents);
  if (!nav) return false;
  try {
    return !!nav.canGoForward();
  } catch (_) {
    return false;
  }
}

function axisGuestGoBack(contents) {
  const nav = axisGuestNavigationHistory(contents);
  if (!nav) return false;
  try {
    nav.goBack();
    return true;
  } catch (_) {
    return false;
  }
}

function axisGuestGoForward(contents) {
  const nav = axisGuestNavigationHistory(contents);
  if (!nav) return false;
  try {
    nav.goForward();
    return true;
  } catch (_) {
    return false;
  }
}

function axisNavigateGuestHistory(contents, direction) {
  if (!contents || contents.isDestroyed?.()) return false;
  if (direction !== 'back' && direction !== 'forward') return false;
  if (direction === 'back') {
    if (!axisGuestCanGoBack(contents)) return false;
    return axisGuestGoBack(contents);
  }
  if (!axisGuestCanGoForward(contents)) return false;
  return axisGuestGoForward(contents);
}

function axisNotifyNavGestureFeedback(contents, direction) {
  if (direction !== 'back' && direction !== 'forward') return;
  const win = getBrowserWindowForWebContents(contents);
  if (!win || win.isDestroyed()) return;
  try {
    win.webContents.send('axis-host-nav-gesture-feedback', direction);
  } catch (_) {}
}

function listCustomUserShortcuts(profileId) {
  const raw = getProfileStore(sanitizeProfileId(profileId)).get('keyboardCustomShortcuts', []);
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => sanitizeCustomUserShortcut(item)).filter(Boolean);
}

const CUSTOM_TRACKPAD_GESTURE_TYPES = new Set([
  'swipe-left',
  'swipe-right',
  'swipe-up',
  'swipe-down',
  'pinch-in',
  'pinch-out'
]);

function sanitizeCustomTrackpadGesture(item) {
  if (!item || typeof item !== 'object') return null;
  const id =
    String(item.id || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 48) || `g${Date.now().toString(36)}`;
  const name = String(item.name || 'Gesture').trim().slice(0, 80) || 'Gesture';
  let gesture = String(item.gesture || '').trim();
  const { sanitizeStoredTrace } = require('./axis-gesture-trace.js');
  const gestureTrace = sanitizeStoredTrace(item.gestureTrace, { minPoints: 2 });
  if (gestureTrace) {
    if (!gesture || !CUSTOM_TRACKPAD_GESTURE_TYPES.has(gesture)) {
      gesture = `trace:${id}`;
    }
  } else if (!CUSTOM_TRACKPAD_GESTURE_TYPES.has(gesture)) {
    return null;
  }
  const allowed = getAllowedCustomShortcutActions();
  const { builderStepsToActions } = require('./axis-shortcut-builder.js');
  let builderSteps = Array.isArray(item.builderSteps) ? item.builderSteps : null;
  let steps = [];
  if (builderSteps && builderSteps.length) {
    steps = builderStepsToActions(builderSteps).filter((s) => allowed.has(s));
  }
  if (!steps.length && Array.isArray(item.steps)) {
    for (const step of item.steps) {
      if (typeof step === 'string' && allowed.has(step)) {
        steps.push(step);
        continue;
      }
      if (step && step.verb && step.target) {
        const actions = builderStepsToActions([step]).filter((s) => allowed.has(s));
        if (actions[0]) steps.push(actions[0]);
      }
    }
  }
  const legacy = String(item.command || item.action || '').trim();
  if (!steps.length && legacy && allowed.has(legacy)) steps = [legacy];
  if (!steps.length) return null;
  if (!builderSteps || !builderSteps.length) {
    const { actionToBuilderStep } = require('./axis-shortcut-builder.js');
    builderSteps = steps.map((s) => actionToBuilderStep(s));
  }
  const out = { id, name, kind: 'macro', gesture, steps, builderSteps, command: steps[0] };
  if (gestureTrace) out.gestureTrace = gestureTrace;
  return out;
}

function listCustomTrackpadGestures(profileId) {
  const raw = getProfileStore(sanitizeProfileId(profileId)).get('customTrackpadGestures', []);
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => sanitizeCustomTrackpadGesture(item)).filter(Boolean);
}

function buildShortcutCacheEntry(profileId) {
  const pid = sanitizeProfileId(profileId || getActiveProfileId());
  const defaults = getDefaultShortcuts();
  const custom = getProfileStore(pid).get('keyboardShortcuts', null);
  const map = {};
  if (!custom) {
    for (const [action, val] of Object.entries(defaults)) {
      map[action] = normalizeAccelerator(val);
    }
  } else {
    for (const action of Object.keys(defaults)) {
      if (Object.prototype.hasOwnProperty.call(custom, action)) {
        const val = custom[action];
        if (val !== null && val !== '' && val !== '__disabled__') {
          map[action] = normalizeAccelerator(val);
        }
      } else {
        map[action] = normalizeAccelerator(defaults[action]);
      }
    }
    for (const [action, val] of Object.entries(custom)) {
      if (!defaults[action] && val !== null && val !== '' && val !== '__disabled__') {
        map[action] = normalizeAccelerator(val);
      }
    }
  }
  for (const cs of listCustomUserShortcuts(pid)) {
    if (cs.keys) map[`custom:${cs.id}`] = cs.keys;
  }
  const byAccel = new Map();
  for (const [action, binding] of Object.entries(map)) {
    if (binding) byAccel.set(binding, action);
  }
  const entry = { map, byAccel, customShortcuts: listCustomUserShortcuts(pid) };
  axisShortcutCacheByProfile.set(pid, entry);
  return entry;
}

function getShortcutCacheEntry(profileId) {
  const pid = sanitizeProfileId(profileId || getActiveProfileId());
  return axisShortcutCacheByProfile.get(pid) || buildShortcutCacheEntry(pid);
}

function acceleratorFromInputEvent(input) {
  if (!input || input.type !== 'keyDown') return null;
  const parts = [];
  if (input.control) parts.push('Ctrl');
  if (input.alt) parts.push('Alt');
  if (input.shift) parts.push('Shift');
  if (process.platform === 'darwin') {
    if (input.meta) parts.push('Cmd');
  } else if (input.meta) {
    parts.push('Ctrl');
  }
  const key = normalizeShortcutKey(input.key);
  if (!key || ['Control', 'Meta', 'Alt', 'Shift'].includes(input.key)) return null;
  parts.push(key);
  return normalizeAccelerator(parts.join('+'));
}

function findShortcutActionForAccelerator(accel, shortcutsOrProfileId) {
  const norm = normalizeAccelerator(accel);
  if (!norm) return null;
  if (typeof shortcutsOrProfileId === 'string' || shortcutsOrProfileId == null) {
    return getShortcutCacheEntry(shortcutsOrProfileId).byAccel.get(norm) || null;
  }
  const shortcuts = shortcutsOrProfileId;
  for (const [action, binding] of Object.entries(shortcuts || {})) {
    if (normalizeAccelerator(binding) === norm) return action;
  }
  return null;
}

function getBrowserWindowForWebContents(contents) {
  if (!contents || contents.isDestroyed?.()) return null;
  let win = BrowserWindow.fromWebContents(contents);
  if (win && !win.isDestroyed()) return win;
  try {
    const host = contents.hostWebContents;
    if (host && !host.isDestroyed()) {
      win = BrowserWindow.fromWebContents(host);
      if (win && !win.isDestroyed()) return win;
    }
  } catch (_) {}
  return getActiveAxisWindow();
}

function getProfileIdForWebContents(contents) {
  const win = getBrowserWindowForWebContents(contents);
  if (!win || win.isDestroyed()) return AXIS_DEFAULT_PROFILE_ID;
  if (win.__axisIsIncognito === true) return 'incognito';
  return sanitizeProfileId(win.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
}

function isAxisWebviewGuestContents(contents) {
  if (!contents) return false;
  try {
    const type = typeof contents.getType === 'function' ? contents.getType() : '';
    if (type === 'webview') return true;
    const host = contents.hostWebContents;
    if (host && !host.isDestroyed?.()) return true;
    const win = BrowserWindow.fromWebContents(contents);
    if (win && !win.isDestroyed() && contents !== win.webContents) return true;
  } catch (_) {}
  return false;
}

function claimBrowserShortcut(action) {
  const now = Date.now();
  const last = claimBrowserShortcut._last;
  if (last && last.action === action && now - last.at < 140) return false;
  claimBrowserShortcut._last = { action, at: now };
  return true;
}

function dispatchBrowserShortcutFromContents(contents, action) {
  const win = getBrowserWindowForWebContents(contents);
  if (!win || win.isDestroyed()) return;
  if (!claimBrowserShortcut(action)) return;
  win.webContents.send('browser-shortcut', action);
}

function attachAxisArrowShortcutHandler(contents) {
  if (!contents || contents.__axisArrowShortcutAttached) return;
  let type = '';
  try {
    type = typeof contents.getType === 'function' ? contents.getType() : '';
  } catch (_) {}
  const isWebviewGuest = isAxisWebviewGuestContents(contents);
  if (type !== 'window' && !isWebviewGuest) return;
  contents.__axisArrowShortcutAttached = true;

  if (isWebviewGuest) {
    const sendShortcutMap = () => {
      try {
        contents.send('axis-shortcut-map', getShortcuts(getProfileIdForWebContents(contents)));
      } catch (_) {}
    };
    contents.on('did-finish-load', sendShortcutMap);
    contents.on('focus', sendShortcutMap);
    try {
      contents.setIgnoreMenuShortcuts(false);
    } catch (_) {}
  }

  contents.on('before-input-event', (event, input) => {
    const hostWindow = !isAxisWebviewGuestContents(contents);
    if (
      input &&
      hostWindow &&
      (input.type === 'gestureScrollBegin' ||
        input.type === 'gestureScrollEnd' ||
        input.type === 'gestureFlingStart' ||
        input.type === 'gestureFlingCancel')
    ) {
      const phase =
        input.type === 'gestureScrollBegin'
          ? 'begin'
          : input.type === 'gestureScrollEnd'
            ? 'end'
            : input.type === 'gestureFlingStart'
              ? 'fling'
              : 'flingCancel';
      try {
        contents.send('axis-profile-gesture', phase);
      } catch (_) {}
    }
    if (!input || input.type !== 'keyDown') return;
    if (shortcutCaptureSenderId && contents.id === shortcutCaptureSenderId) {
      event.preventDefault();
      try {
        if (input.key === 'Escape') {
          contents.send('axis-shortcut-capture-key', { cancel: true });
          return;
        }
        const accelerator = acceleratorFromInputEvent(input);
        contents.send('axis-shortcut-capture-key', {
          accelerator: accelerator || null,
          key: input.key,
          code: input.code,
          control: !!input.control,
          alt: !!input.alt,
          shift: !!input.shift,
          meta: !!input.meta
        });
      } catch (_) {}
      return;
    }
    // Settings is recording / editing bindings — never steal chords there.
    if (axisShortcutCaptureSuspended) return;
    try {
      const win = BrowserWindow.fromWebContents(contents);
      if (win && !win.isDestroyed() && win.__axisIsSettingsWindow) return;
    } catch (_) {}
    if (isSettingsGuestWebContents(contents)) return;
    const accel = acceleratorFromInputEvent(input);
    if (!accel) return;
    const profileId = getProfileIdForWebContents(contents);
    const action = findShortcutActionForAccelerator(accel, profileId);
    // Only intercept keys that are explicitly bound (incl. single-key remaps like "T").
    if (!action) return;

    const shortcutFromGuest = isAxisWebviewGuestContents(contents);

    if (shortcutFromGuest) {
      if (action === 'recover-tab') {
        const win = getBrowserWindowForWebContents(contents);
        if (win && win.__axisUndoPending) {
          event.preventDefault();
          dispatchBrowserShortcutFromContents(contents, action);
        }
        return;
      }
      if (
        input.isAutoRepeat &&
        (action === 'next-profile' || action === 'previous-profile')
      ) {
        return;
      }
      event.preventDefault();
      dispatchBrowserShortcutFromContents(contents, action);
      return;
    }

    // Cmd+Z → Axis undo when the window has a pending sidebar/tab undo.
    if (action === 'recover-tab') {
      const win = getBrowserWindowForWebContents(contents);
      if (!win || !win.__axisUndoPending) {
        return;
      }
      event.preventDefault();
      dispatchBrowserShortcutFromContents(contents, action);
      return;
    }

    /* One profile step per keypress - key repeat must not queue another switch. */
    if (
      input.isAutoRepeat &&
      (action === 'next-profile' || action === 'previous-profile')
    ) {
      return;
    }

    event.preventDefault();
    dispatchBrowserShortcutFromContents(contents, action);
  });
}

// Register global shortcuts (works in all Axis windows, including incognito)
// Mapped Axis chords are handled in before-input (and guest preload capture); unmapped keys go to sites.
let axisShortcutCaptureSuspended = false;
let axisShortcutCaptureSuspendDepth = 0;
/** WebContents id currently recording a shortcut remap (0 = none). */
let shortcutCaptureSenderId = 0;
let shortcutCaptureEpoch = 0;
const shortcutCaptureEpochById = new Map();
/** When true, createMenu builds without accelerators so chords can be recorded. */
let axisMenuAcceleratorsSuspended = false;

function setMenuAcceleratorsSuspended(suspended) {
  const next = !!suspended;
  if (axisMenuAcceleratorsSuspended === next) return;
  axisMenuAcceleratorsSuspended = next;
  try {
    createMenu();
  } catch (_) {}
}

const registerShortcuts = () => {
  if (axisShortcutCaptureSuspended) return;
  unregisterShortcuts();
  const win = getActiveAxisWindow();
  if (!win || win.isDestroyed()) return;
  const map = getShortcuts(getActiveProfileId());
  const leaveForThePage = new Set(['select-all', 'recover-tab']);
  for (const [action, binding] of Object.entries(map || {})) {
    if (!binding || leaveForThePage.has(action)) continue;
    if (!/\b(Cmd|Ctrl|Alt)\b/.test(binding)) continue;
    const electronAccel = binding
      .split('+')
      .map((part) => {
        if (part === 'Cmd') return 'Command';
        if (part === 'Ctrl') return 'Control';
        if (part === '=') return 'Plus';
        if (part === '-') return 'Minus';
        return part;
      })
      .join('+');
    try {
      globalShortcut.register(electronAccel, () => {
        sendBrowserShortcut(action);
      });
    } catch (_) {}
  }
};

const unregisterShortcuts = () => {
  globalShortcut.unregisterAll();
};

// Default keyboard shortcuts
const getDefaultShortcuts = () => {
  const cmdOrCtrl = process.platform === 'darwin' ? 'Cmd' : 'Ctrl';
  return {
    'close-tab': `${cmdOrCtrl}+W`,
    'spotlight-search': `${cmdOrCtrl}+T`,
    'toggle-sidebar': `${cmdOrCtrl}+B`,
    'refresh': `${cmdOrCtrl}+R`,
    'focus-url': `${cmdOrCtrl}+L`,
    'print': `${cmdOrCtrl}+P`,
    // macOS: Shift+Cmd+P; Windows/Linux: avoid clashing with File → New Incognito (Ctrl+Shift+P)
    'pin-tab':
      process.platform === 'darwin' ? `${cmdOrCtrl}+Shift+P` : 'Ctrl+Alt+P',
    'new-tab': `${cmdOrCtrl}+N`,
    'duplicate-tab': `${cmdOrCtrl}+D`,
    'settings': `${cmdOrCtrl}+,`,
    'recover-tab': `${cmdOrCtrl}+Z`,
    'history': `${cmdOrCtrl}+Y`,
    'downloads': `${cmdOrCtrl}+J`,
    'toggle-chat': `${cmdOrCtrl}+Shift+E`,
    'toggle-mute-tab': `${cmdOrCtrl}+Shift+M`,
    'find': `${cmdOrCtrl}+F`,
    'select-all': `${cmdOrCtrl}+A`,
    'paste-match-style': `${cmdOrCtrl}+Shift+V`,
    'copy-url': `${cmdOrCtrl}+Shift+C`,
    'copy-url-markdown': `${cmdOrCtrl}+Shift+Alt+C`,
    'clear-history': `${cmdOrCtrl}+Shift+H`,
    'zoom-in': `${cmdOrCtrl}+=`,
    'zoom-out': `${cmdOrCtrl}+-`,
    'reset-zoom': `${cmdOrCtrl}+0`,
    'switch-tab-1': `${cmdOrCtrl}+1`,
    'switch-tab-2': `${cmdOrCtrl}+2`,
    'switch-tab-3': `${cmdOrCtrl}+3`,
    'switch-tab-4': `${cmdOrCtrl}+4`,
    'switch-tab-5': `${cmdOrCtrl}+5`,
    'switch-tab-6': `${cmdOrCtrl}+6`,
    'switch-tab-7': `${cmdOrCtrl}+7`,
    'switch-tab-8': `${cmdOrCtrl}+8`,
    'switch-tab-9': `${cmdOrCtrl}+9`,
    // Next / previous tab (macOS: Option+Cmd+arrows avoids clashing with Back/Forward on [ ] )
    'next-tab': process.platform === 'darwin' ? 'Alt+Cmd+Right' : 'Ctrl+Tab',
    'previous-tab': process.platform === 'darwin' ? 'Alt+Cmd+Left' : 'Ctrl+Shift+Tab',
    // Next / previous profile (Control+Cmd+arrows on macOS; Ctrl+Alt+arrows elsewhere)
    'next-profile': process.platform === 'darwin' ? 'Ctrl+Cmd+Right' : 'Ctrl+Alt+Right',
    'previous-profile': process.platform === 'darwin' ? 'Ctrl+Cmd+Left' : 'Ctrl+Alt+Left',
    'go-back': process.platform === 'darwin' ? 'Cmd+[' : 'Alt+Left',
    'go-forward': process.platform === 'darwin' ? 'Cmd+]' : 'Alt+Right',
    'hard-reload': `${cmdOrCtrl}+Shift+R`,
    'add-to-favorites': `${cmdOrCtrl}+Shift+D`,
    // Split view
    'split-view-new-pane': `${cmdOrCtrl}+Shift+S`,
    'split-view-with-previous': `${cmdOrCtrl}+Shift+Alt+S`,
    'split-view-unsplit': `${cmdOrCtrl}+Shift+U`,
    'split-view-next-pane':
      process.platform === 'darwin' ? 'Ctrl+Alt+Right' : 'Ctrl+Shift+Alt+Right',
    'split-view-prev-pane':
      process.platform === 'darwin' ? 'Ctrl+Alt+Left' : 'Ctrl+Shift+Alt+Left'
  };
};

/**
 * Merged active shortcuts for global registration and menus.
 * Store may set an action to null / '' / '__disabled__' to turn that shortcut off.
 */
function getActiveProfileId() {
  const win = getActiveAxisWindow();
  if (win && !win.isDestroyed() && win.__axisIsIncognito === true) {
    return 'incognito';
  }
  if (win && !win.isDestroyed() && win.__axisProfileId) {
    return sanitizeProfileId(win.__axisProfileId);
  }
  return AXIS_DEFAULT_PROFILE_ID;
}

const getShortcuts = (profileId) => getShortcutCacheEntry(profileId).map;

/** Raw user overrides (null = disabled for that action). */
const getShortcutOverrides = (profileId) =>
  getProfileStore(sanitizeProfileId(profileId || getActiveProfileId())).get('keyboardShortcuts', null) || {};

// Get the active Axis window (prefers focused, then main, then any)
function getActiveAxisWindow() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) return focused;
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  const all = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed());
  return all.length > 0 ? all[0] : null;
}

/** Route menu actions to the focused Axis browser window (main or incognito). */
function sendBrowserShortcut(action) {
  if (!claimBrowserShortcut(action)) return;
  const win = getActiveAxisWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send('browser-shortcut', action);
  }
}

function getFocusedProfileMenuContext() {
  const win = getActiveAxisWindow();
  if (!win || win.isDestroyed() || win.__axisIsIncognito === true) {
    return { isIncognito: true, profileId: null, profileName: null, canManage: false };
  }
  const profileId = sanitizeProfileId(win.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
  return {
    isIncognito: false,
    profileId,
    profileName: getProfileName(profileId),
    canManage: true
  };
}

function sendProfileMenuAction(action, payload = {}) {
  const win = getActiveAxisWindow();
  if (!win || win.isDestroyed()) return;
  win.webContents.send('profile-menu-action', { action, ...payload });
}

/**
 * Switch the given window to another profile in place (same window, no new BrowserWindow).
 * @param {import('electron').BrowserWindow} win
 * @param {string} profileId
 */
async function switchProfileInBrowserWindow(win, profileId) {
  if (!win || win.isDestroyed() || win.__axisIsIncognito === true) return false;
  const id = ensureAxisProfile(profileId || AXIS_DEFAULT_PROFILE_ID);
  const oldId = sanitizeProfileId(win.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
  if (oldId === id) return true;
  const prof = listAxisProfiles().find((p) => p.id === id);
  win.__axisProfileId = id;
  win.__axisProfileName = prof?.name || id;
  rememberLastActiveProfile(id);
  refreshProfileWindowTitles(id);
  syncAdBlockerForProfile(id);
  try {
    await migrateAxisExtensionPopupPagesIfNeeded(id);
    await loadStoredAxisExtensionsForProfile(id);
  } catch (e) {
    console.error('switchProfileInBrowserWindow extensions:', e);
  }
  try {
    createMenu(id);
  } catch (_) {}
  return true;
}

function openOrFocusProfileWindowById(profileId, senderWebContents = null) {
  const id = ensureAxisProfile(profileId || AXIS_DEFAULT_PROFILE_ID);
  let win = null;
  if (senderWebContents && !senderWebContents.isDestroyed()) {
    win = BrowserWindow.fromWebContents(senderWebContents);
  }
  if (!win || win.isDestroyed() || win.__axisIsIncognito === true || win.__axisIsSettingsWindow) {
    win = BrowserWindow.getFocusedWindow();
  }
  const normalWins = BrowserWindow.getAllWindows().filter(
    (w) => w && !w.isDestroyed() && w.__axisIsIncognito !== true && !w.__axisIsSettingsWindow
  );
  if (!win || win.isDestroyed() || win.__axisIsIncognito === true || win.__axisIsSettingsWindow) {
    win = normalWins[0] || null;
  }
  if (win && !win.isDestroyed()) {
    const cur = sanitizeProfileId(win.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
    if (cur !== id) {
      try {
        win.webContents.send('axis-switch-profile', { profileId: id, animate: true });
      } catch (_) {}
    }
    try {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    } catch (_) {}
    return win;
  }
  const created = createWindow({ profileId: id });
  if (created && !created.isDestroyed()) {
    try {
      if (created.isMinimized()) created.restore();
      created.show();
      created.focus();
    } catch (_) {}
  }
  return created;
}

function truncateProfileMenuLabel(name, max = 52) {
  const text = typeof name === 'string' && name.trim() ? name.trim() : 'Profile';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Menu bar: Profiles → switch, create, edit, delete. */
function buildProfilesSubmenu() {
  const profiles = listAxisProfiles();
  const ctx = getFocusedProfileMenuContext();
  /** @type {import('electron').MenuItemConstructorOptions[]} */
  const items = [];

  if (ctx.isIncognito) {
    items.push({ label: uiT('chrome.privateBrowsing'), enabled: false });
    items.push({ type: 'separator' });
  }

  for (const profile of profiles) {
    const isActive = !ctx.isIncognito && profile.id === ctx.profileId;
    items.push({
      label: truncateProfileMenuLabel(profile.name),
      type: 'checkbox',
      checked: isActive,
      click: () => openOrFocusProfileWindowById(profile.id)
    });
  }

  items.push({ type: 'separator' });
  items.push({
    label: uiT('menu.newProfileEllipsis'),
    click: () => sendProfileMenuAction('create')
  });

  if (ctx.canManage && ctx.profileId) {
    items.push({
      label: `Edit “${truncateProfileMenuLabel(ctx.profileName, 32)}”…`,
      click: () => {
        const rec = profiles.find((p) => p.id === ctx.profileId);
        sendProfileMenuAction('edit', {
          profileId: ctx.profileId,
          name: rec?.name || ctx.profileName,
          icon: rec?.icon || 'user'
        });
      }
    });
    if (ctx.profileId !== AXIS_DEFAULT_PROFILE_ID) {
      items.push({
        label: `Delete “${truncateProfileMenuLabel(ctx.profileName, 32)}”…`,
        click: () => {
          const rec = profiles.find((p) => p.id === ctx.profileId);
          sendProfileMenuAction('delete', {
            profileId: ctx.profileId,
            name: rec?.name || ctx.profileName,
            icon: rec?.icon || 'user'
          });
        }
      });
    }
  } else if (ctx.isIncognito) {
    items.push({ label: uiT('menu.editProfileEllipsis'), enabled: false });
    items.push({ label: uiT('menu.deleteProfileEllipsis'), enabled: false });
  }

  return items;
}

// Apply consolidated Chromium/Electron performance flags as early as possible
(function applyPerformanceFlags() {
  /* Ambient bed audio runs in the shell renderer; settings changes arrive via IPC
     (no user gesture in that frame), so allow autoplay without a click. */
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

  app.commandLine.appendSwitch('log-level', '3');
  app.commandLine.appendSwitch('disable-logging');

  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-oop-rasterization');
  app.commandLine.appendSwitch('enable-accelerated-2d-canvas');
  app.commandLine.appendSwitch('enable-partial-raster');
  app.commandLine.appendSwitch('enable-lcd-text');

  /* Allow Chromium to throttle timers/RAF when the window is occluded/minimized - lower idle CPU. */
  app.commandLine.appendSwitch('js-flags', '--max-old-space-size=512 --max-semi-space-size=8 --no-expose-gc');
  app.commandLine.appendSwitch('disk-cache-size', '104857600');

  app.commandLine.appendSwitch('renderer-process-limit', '24');
  app.commandLine.appendSwitch('max-active-webgl-contexts', '8');
  app.commandLine.appendSwitch('disable-hang-monitor');
  /* Leave background networking on so Chromium can fetch filter-list updates. */
  app.commandLine.appendSwitch('component-updater', 'initial-delay=120');
  app.commandLine.appendSwitch('disable-default-apps');
  /* Do not pass `disable-extensions`: it breaks `session.loadExtension` / user-installed extensions. */
  app.commandLine.appendSwitch('disable-sync');
  app.commandLine.appendSwitch('disable-translate');
  app.commandLine.appendSwitch('disable-breakpad');
  app.commandLine.appendSwitch('disable-client-side-phishing-detection');
  app.commandLine.appendSwitch('disable-domain-reliability');

  app.commandLine.appendSwitch('enable-tcp-fast-open');
  app.commandLine.appendSwitch('enable-quic');

  const enableFeatures = [
      'BackForwardCache',
      'CanvasOopRasterization',
      'Accelerated2dCanvas',
      'VaapiVideoDecoder',
      'WebGPU',
      'WebUIDarkMode',
      'VizDisplayCompositor',
      'UseSkiaRenderer'
  ];
  app.commandLine.appendSwitch('enable-features', enableFeatures.join(','));

  const disableFeatures = [
      'UseChromeOSDirectVideoDecoder',
      'CalculateNativeWinOcclusion',
      'AutoExpandDetailsElement',
      'AutofillEnableAccountWalletStorage',
      'ChromeWhatsNewUI',
      'DevicePosture',
      'FedCm',
      'InterestFeedContentSuggestions',
      'MediaRouter',
      'OptimizationHints',
      'Prerender2',
      'Translate',
      'BlinkGenPropertyTrees',
      'ThrottleForegroundTimers',
      'ViewportSegments',
      'ContentVisibility',
      'SpareRendererForSitePerProcess'
  ];
  app.commandLine.appendSwitch('disable-features', disableFeatures.join(','));
})();

/** Keep the shell on its own file and stop a webview from turning node integration back on. */
function hardenAxisShellWebContents(win) {
  if (!win || win.isDestroyed?.() || win.__axisShellHardened) return;
  win.__axisShellHardened = true;
  const contents = win.webContents;
  const keepFile = (event, navUrl) => {
    try {
      const u = new URL(String(navUrl || ''));
      if (u.protocol === 'file:' && u.pathname.endsWith('/index.html')) return;
    } catch (_) {}
    event.preventDefault();
  };
  contents.on('will-navigate', keepFile);
  contents.on('will-redirect', keepFile);
  contents.on('will-attach-webview', (_event, webPreferences) => {
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInWorker = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
  });
}

/** macOS: `BrowserWindow` `swipe` (Trackpad › Swipe between pages). `right`→forward, `left`→back. Win/Linux: `app-command` browser-backward/forward unchanged. */
function attachAxisHostNavigationGestures(browserWindow) {
  if (!browserWindow || typeof browserWindow.on !== 'function') return;
  browserWindow.on('swipe', (_event, direction) => {
    if (browserWindow.isDestroyed()) return;
    if (direction === 'right') browserWindow.webContents.send('axis-host-nav-gesture', 'back');
    else if (direction === 'left') browserWindow.webContents.send('axis-host-nav-gesture', 'forward');
  });

  browserWindow.on('app-command', (_event, cmd) => {
    if (browserWindow.isDestroyed()) return;
    const c = String(cmd || '').toLowerCase();
    if (c === 'browser-backward') browserWindow.webContents.send('axis-host-nav-gesture', 'back');
    else if (c === 'browser-forward') browserWindow.webContents.send('axis-host-nav-gesture', 'forward');
  });
}

function getWindowHash({ incognito = false, profileId = AXIS_DEFAULT_PROFILE_ID } = {}) {
  if (incognito) return 'incognito';
  const id = sanitizeProfileId(profileId);
  const rec = listAxisProfiles().find((p) => p.id === id);
  const icon = sanitizeProfileIcon(rec?.icon);
  return `profile=${encodeURIComponent(id)}&icon=${encodeURIComponent(icon)}`;
}

function getProfileName(profileId) {
  const id = sanitizeProfileId(profileId);
  const item = listAxisProfiles().find((p) => p.id === id);
  return item?.name || (id === AXIS_DEFAULT_PROFILE_ID ? 'Personal' : id);
}

function createWindow(options = {}) {
  let profileId = options.profileId;
  if (!profileId) {
    profileId = options.useNewWindowRules
      ? resolveNewWindowProfileId(BrowserWindow.getFocusedWindow())
      : resolveStartupProfileId();
  }
  profileId = ensureAxisProfile(profileId || AXIS_DEFAULT_PROFILE_ID);
  rememberLastActiveProfile(profileId);
  const profileName = getProfileName(profileId);
  // Create the browser window with optimized settings
  const win = new BrowserWindow(
    getAxisBrowserShellWindowOptions({
      title: profileName === 'Personal' ? 'Axis Browser' : `Axis - ${profileName}`
    })
  );

  attachAxisHostNavigationGestures(win);

  if (process.platform === 'darwin' && win) {
    win.__axisSidebarRight = false;
    attachMacTrafficLightResize(win);
  }
  attachMacWindowResizePace(win);
  attachWebviewHostResizeSignals(win);
  attachFullscreenShellSignals(win);
  attachWindowsTitleBarOverlayReflow(win);
  win.__axisIsIncognito = false;
  win.__axisProfileId = profileId;
  win.__axisProfileName = profileName;
  win.__axisUndoPending = false;

  // Load the app
  hardenAxisShellWebContents(win);
  win.loadFile('src/index.html', { hash: getWindowHash({ profileId }) });

  // Show window when ready
  win.once('ready-to-show', () => {
    if (process.platform === 'darwin' && win && !win.isDestroyed()) {
      const side = !!win.__axisSidebarRight;
      positionMacTrafficLights(win, side);
      setImmediate(() => {
        if (win && !win.isDestroyed()) positionMacTrafficLights(win, side);
      });
    }
    applyVibrancyToWindow(win);
    applyWindowsShellWindowPolicy(win);
    win.show();
    win.focus();
    if (process.platform === 'darwin') {
      // Show traffic lights by default (sidebar is visible)
      win.setWindowButtonVisibility(true);
    }
    if (process.platform === 'win32' && !win.isDestroyed()) {
      setTimeout(() => {
        if (!win.isDestroyed()) {
          applyVibrancyToWindow(win);
          applyWindowsTitleBarOverlay(win);
        }
      }, 150);
    }
    // Give the shell a beat to paint before adblock/extension work competes for CPU.
    setTimeout(() => {
      if (win.isDestroyed()) return;
      syncAdBlockerForProfile(profileId);
      void loadStoredAxisExtensionsForProfile(profileId);
    }, 250);
    // External http(s) links queued before the shell was ready.
    setTimeout(() => {
      if (!win.isDestroyed()) axisFlushPendingOpenUrls();
    }, 450);
  });

  // Handle window closed
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  // Intercept close - only show quit confirmation for actual quit actions, not window close
  win.on('close', (e) => {
    // On macOS, clicking X should just hide the window, not quit
    if (process.platform === 'darwin' && !isUserQuitting) {
      // Just hide the window instead of closing it
      e.preventDefault();
      win.hide();
      return;
    }
    
    if (!isQuitConfirmed && isUserQuitting) {
      e.preventDefault();
      if (process.platform === 'darwin' || process.platform === 'win32') {
        if (showNativeQuitDialog()) {
          void finishConfirmedQuit();
        } else {
          isUserQuitting = false;
        }
      } else if (win && !win.isDestroyed()) {
        win.webContents.send('request-quit');
      }
    }
  });

  // Handle new window requests with URL validation
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Validate URL before allowing new windows
    if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
      // Additional security checks - reject dangerous URL schemes
      const lowerUrl = url.toLowerCase();
      if (lowerUrl.startsWith('javascript:') || 
          lowerUrl.startsWith('data:') || 
          lowerUrl.startsWith('vbscript:') ||
          lowerUrl.startsWith('file:')) {
        return { action: 'deny' };
      }
      return { action: 'allow' };
    }
    return { action: 'deny' };
  });

  // Create application menu
  createMenu();

  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = win;
  }
  win.on('blur', () => {
    if (win.isDestroyed()) return;
    try { win.webContents.setBackgroundThrottling(true); } catch (_) {}
    try { win.webContents.send('axis-window-visibility', { focused: false }); } catch (_) {}
  });
  win.on('focus', () => {
    if (win.isDestroyed()) return;
    try { win.webContents.setBackgroundThrottling(false); } catch (_) {}
    try { win.webContents.send('axis-window-visibility', { focused: true }); } catch (_) {}
  });
  return win;
}

/** Resolve profile for a Settings popup (explicit hint, focused window, or main). */
function resolveProfileIdForSettings(profileIdHint = null) {
  if (profileIdHint != null && typeof profileIdHint === 'string') {
    return sanitizeProfileId(profileIdHint);
  }
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) {
    if (focused.__axisIsIncognito === true) return 'incognito';
    return sanitizeProfileId(focused.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
  }
  let win = mainWindow;
  if (!win || win.isDestroyed()) {
    win = BrowserWindow.getAllWindows().find(
      (w) => !w.isDestroyed() && w.__axisIsIncognito !== true
    );
  }
  if (win && !win.isDestroyed()) {
    return sanitizeProfileId(win.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
  }
  return AXIS_DEFAULT_PROFILE_ID;
}

function getSettingsWindowLoadUrl(profileId, section = null) {
  const filePath = path.join(__dirname, 'settings.html');
  const u = pathToFileURL(filePath);
  u.searchParams.set('profile', sanitizeProfileId(profileId));
  const safeSection = sanitizeSettingsSectionId(section);
  if (safeSection) u.hash = safeSection;
  return u.href;
}

function getSettingsWindowPartition(profileId) {
  const id = sanitizeProfileId(profileId);
  if (id === 'incognito') return AXIS_EXTENSION_SESSION_PARTITION;
  return getProfilePartition(id);
}

/** Open Settings as a tab in the browser window. */
function openSettingsWindow(section = null, profileIdHint = null) {
  const profileId = resolveProfileIdForSettings(profileIdHint);
  const safeSection = sanitizeSettingsSectionId(section);
  const focused = BrowserWindow.getFocusedWindow();
  let browser = null;
  if (focused && !focused.isDestroyed() && !focused.__axisIsSettingsWindow) browser = focused;
  if (!browser) {
    browser =
      BrowserWindow.getAllWindows().find(
        (w) =>
          !w.isDestroyed() &&
          !w.__axisIsSettingsWindow &&
          String(w.__axisProfileId || '') === String(profileId || '')
      ) ||
      (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
  }
  if (browser && !browser.isDestroyed()) {
    const popup = findSettingsWindow();
    if (popup && !popup.isDestroyed() && popup !== browser) {
      try { popup.close(); } catch (_) {}
    }
    if (browser.isMinimized()) browser.restore();
    browser.show();
    browser.focus();
    try { browser.webContents.send('open-settings-tab', safeSection || null); } catch (_) {}
    return browser;
  }
  return null;
}

/** Open Settings (native popup). Kept for menu handlers. */
function openSettingsInBrowserTab(section = null) {
  const focused = BrowserWindow.getFocusedWindow();
  let profileHint = null;
  let sectionHint = section;
  if (focused && !focused.isDestroyed() && focused.__axisIsIncognito === true) {
    profileHint = 'incognito';
    if (!sectionHint) sectionHint = 'customization';
  } else if (focused && !focused.isDestroyed() && focused.__axisProfileId) {
    profileHint = focused.__axisProfileId;
  }
  openSettingsWindow(sectionHint, profileHint);
}

function menuAccel(_key) {
  // Do not attach Menu accelerators for chrome shortcuts. They steal keys from
  // focused websites. Shortcuts are handled via before-input (shell) and guest fallback.
  return undefined;
}

/** Open a URL in a new tab in the main Axis window (not the system browser). */
function openUrlInAxisBrowser(url) {
  axisOpenExternalHttpUrl(url);
}

/**
 * Open a store/listing URL in a browser tab. If the focused window is the main shell (`index.html`),
 * use it (normal or incognito); otherwise fall back to the primary browser window so Settings/other
 * windows do not receive `open-url-in-browser`.
 */
function openStoreListingUrlFromMenu(url) {
  if (!url || typeof url !== 'string') return;
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) {
    try {
      const pageUrl = focused.webContents.getURL() || '';
      if (pageUrl.includes('index.html')) {
        if (focused.isMinimized()) focused.restore();
        focused.show();
        focused.focus();
        focused.webContents.send('open-url-in-browser', url);
        return;
      }
    } catch (_) {}
  }
  openUrlInAxisBrowser(url);
}

function isSafeHttpUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Block localhost / private / link-local / metadata hosts for privileged fetches. */
function isBlockedFetchHostname(hostname) {
  let host = String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!host) return true;

  // IPv4-mapped IPv6 → check the embedded IPv4 (blocks [::ffff:127.0.0.1], etc.).
  const v4MappedDotted = /(?:^|:)ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(host);
  if (v4MappedDotted) {
    return isBlockedFetchHostname(v4MappedDotted[1]);
  }
  const v4MappedHex = /(?:^|:)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    const lo = parseInt(v4MappedHex[2], 16);
    if (Number.isFinite(hi) && Number.isFinite(lo)) {
      const dotted = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isBlockedFetchHostname(dotted);
    }
    return true;
  }

  if (
    host === 'localhost' ||
    host === 'localhost.' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host === 'metadata' ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  // IPv4 literals (incl. decimal weirdness avoided - only dotted form).
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m) {
    const parts = m.slice(1).map((n) => Number(n));
    if (parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast / reserved
  }
  // IPv6 literals - block loopback / link-local / ULA / IPv4-mapped prefix.
  if (host.includes(':')) {
    if (
      host === '::1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80') ||
      host.includes('ffff:')
    ) {
      return true;
    }
  }
  return false;
}

/** HTTPS-only public URL for Axis privileged net.fetch (widgets / weather). */
function isSafePublicHttpsUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (isBlockedFetchHostname(u.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

/** Open http(s) URL in a new normal browser window (secondary window; does not replace mainWindow). */
function openUrlInNewBrowserWindow(url) {
  if (!isSafeHttpUrl(url)) return;
  const win = new BrowserWindow(
    getAxisBrowserShellWindowOptions({
      title: 'Axis Browser'
    })
  );

  attachAxisHostNavigationGestures(win);

  if (process.platform === 'darwin') {
    win.__axisSidebarRight = false;
    attachMacTrafficLightResize(win);
  }
  attachWebviewHostResizeSignals(win);
  attachFullscreenShellSignals(win);
  attachWindowsTitleBarOverlayReflow(win);

  win.webContents.once('did-finish-load', () => {
    setTimeout(() => {
      if (!win.isDestroyed()) {
        win.webContents.send('open-url-in-browser', url);
      }
    }, 400);
  });

  hardenAxisShellWebContents(win);
  win.loadFile('src/index.html');

  win.webContents.setWindowOpenHandler(({ url: openUrl }) => {
    if (openUrl && (openUrl.startsWith('http://') || openUrl.startsWith('https://'))) {
      const lowerUrl = openUrl.toLowerCase();
      if (
        lowerUrl.startsWith('javascript:') ||
        lowerUrl.startsWith('data:') ||
        lowerUrl.startsWith('vbscript:') ||
        lowerUrl.startsWith('file:')
      ) {
        return { action: 'deny' };
      }
      return { action: 'allow' };
    }
    return { action: 'deny' };
  });

  win.once('ready-to-show', () => {
    if (process.platform === 'darwin' && !win.isDestroyed()) {
      const side = !!win.__axisSidebarRight;
      positionMacTrafficLights(win, side);
      setImmediate(() => {
        if (!win.isDestroyed()) positionMacTrafficLights(win, side);
      });
    }
    applyVibrancyToWindow(win);
    applyWindowsShellWindowPolicy(win);
    win.show();
    if (process.platform === 'darwin') {
      win.setWindowButtonVisibility(true);
    }
    if (process.platform === 'win32' && !win.isDestroyed()) {
      setTimeout(() => {
        if (!win.isDestroyed()) applyVibrancyToWindow(win);
      }, 150);
    }
  });
}

/** Optional small icon for application-menu extension rows (`iconUrl` is usually a `file:` URL). */
function axisNativeImageForExtensionMenu(iconUrl) {
  if (!iconUrl || typeof iconUrl !== 'string') return undefined;
  try {
    let fp = '';
    if (iconUrl.startsWith('file:')) {
      fp = fileURLToPath(iconUrl);
    } else if (path.isAbsolute(iconUrl) && fs.existsSync(iconUrl)) {
      fp = iconUrl;
    }
    if (!fp || !fs.existsSync(fp)) return undefined;
    const target = process.platform === 'darwin' ? 18 : 16;
    let img = nativeImage.createFromPath(fp);
    if (!img || img.isEmpty()) return undefined;
    const sz = img.getSize();
    if (sz.width > target * 2 || sz.height > target * 2) {
      img = img.resize({ width: target, height: target, quality: 'good' });
    }
    return img;
  } catch (_) {
    return undefined;
  }
}

/** macOS menu bar (and other platforms): Extensions → installed items, store links, Settings. */
function buildExtensionsSubmenu() {
  const activeProfileId = getActiveProfileId();
  const exts = getStoredAxisExtensions(activeProfileId);
  /** @type {import('electron').MenuItemConstructorOptions[]} */
  const items = [];
  if (!exts.length) {
    items.push({ label: uiT('menu.noExtensions'), enabled: false });
  } else {
    for (const ext of exts) {
      const userDisabled = ext.enabled === false;
      const rawName = ext.name || 'Extension';
      const label = rawName.length > 64 ? `${rawName.slice(0, 61)}…` : rawName;
      const extId = ext.id;
      const menuIcon = axisNativeImageForExtensionMenu(ext.iconUrl);
      /** @type {import('electron').MenuItemConstructorOptions} */
      const row = {
        label,
        enabled: !userDisabled,
        ...(menuIcon ? { icon: menuIcon } : {}),
        click: async () => {
          try {
            const pid = getActiveProfileId();
            const win = getActiveAxisWindow();
            await openAxisExtensionPopupOrOptions(extId, pid, win || undefined);
          } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            const win = getActiveAxisWindow();
            void dialog.showMessageBox(win && !win.isDestroyed() ? win : BrowserWindow.getFocusedWindow() || undefined, {
              type: 'info',
              title: uiT('menu.extensionOpenFailTitle'),
              message: uiT('menu.extensionOpenFail'),
              detail: msg,
              buttons: [uiT('common.ok')]
            });
          }
        }
      };
      items.push(row);
    }
  }

  items.push({ type: 'separator' });
  items.push({
    label: uiT('menu.addExtensionCws'),
    click: () => openStoreListingUrlFromMenu('https://chromewebstore.google.com/')
  });
  items.push({
    label: uiT('menu.addExtensionAmo'),
    click: () => openStoreListingUrlFromMenu('https://addons.mozilla.org/firefox/extensions/')
  });
  items.push({
    label: uiT('menu.manageExtensions'),
    click: () => openSettingsInBrowserTab('extensions')
  });
  return items;
}

function createMenu(profileIdHint) {
  // Menu labels always follow the browsing (or dedicated Settings) profile —
  // never the Settings "editing" profile id passed as a write hint.
  syncMenuLocale(getMenuLocaleProfileId());
  const shortcuts = getShortcuts(profileIdHint || getMenuLocaleProfileId());
  const accelOk = !axisMenuAcceleratorsSuspended;
  const closeTabShortcut = accelOk ? menuAccel(shortcuts['close-tab']) : undefined;
  const settingsShortcut = accelOk ? menuAccel(shortcuts['settings']) : undefined;
  const newTabShortcut = accelOk ? menuAccel(shortcuts['new-tab']) : undefined;
  const refreshShortcut = accelOk ? menuAccel(shortcuts['refresh']) : undefined;
  const toggleSidebarShortcut = accelOk ? menuAccel(shortcuts['toggle-sidebar']) : undefined;
  const historyShortcut = accelOk ? menuAccel(shortcuts['history']) : undefined;
  const downloadsShortcut = accelOk ? menuAccel(shortcuts['downloads']) : undefined;
  const toggleChatShortcut = accelOk ? menuAccel(shortcuts['toggle-chat']) : undefined;
  const toggleMuteTabShortcut = accelOk ? menuAccel(shortcuts['toggle-mute-tab']) : undefined;
  const findShortcut = accelOk ? menuAccel(shortcuts['find']) : undefined;
  const selectAllShortcut = accelOk ? menuAccel(shortcuts['select-all']) : undefined;
  const pasteMatchStyleShortcut = accelOk ? menuAccel(shortcuts['paste-match-style']) : undefined;
  const printShortcut = accelOk ? menuAccel(shortcuts['print']) : undefined;
  const focusUrlShortcut = accelOk ? menuAccel(shortcuts['focus-url']) : undefined;
  const recoverTabShortcut = accelOk ? menuAccel(shortcuts['recover-tab']) : undefined;
  const zoomInShortcut = accelOk ? menuAccel(shortcuts['zoom-in']) : undefined;
  const zoomOutShortcut = accelOk ? menuAccel(shortcuts['zoom-out']) : undefined;
  const resetZoomShortcut = accelOk ? menuAccel(shortcuts['reset-zoom']) : undefined;
  const pinTabShortcut = accelOk ? menuAccel(shortcuts['pin-tab']) : undefined;
  const duplicateTabShortcut = accelOk ? menuAccel(shortcuts['duplicate-tab']) : undefined;
  const clearHistoryShortcut = accelOk ? menuAccel(shortcuts['clear-history']) : undefined;
  const copyUrlShortcut = accelOk ? menuAccel(shortcuts['copy-url']) : undefined;
  const copyUrlMarkdownShortcut = accelOk ? menuAccel(shortcuts['copy-url-markdown']) : undefined;
  const nextTabShortcut = accelOk ? menuAccel(shortcuts['next-tab']) : undefined;
  const previousTabShortcut = accelOk ? menuAccel(shortcuts['previous-tab']) : undefined;
  const goBackShortcut = accelOk ? menuAccel(shortcuts['go-back']) : undefined;
  const goForwardShortcut = accelOk ? menuAccel(shortcuts['go-forward']) : undefined;
  const hardReloadShortcut = accelOk ? menuAccel(shortcuts['hard-reload']) : undefined;

  const navBackAccel = undefined;
  const navForwardAccel = undefined;

  const newWinAccel = undefined;
  const newIncognitoAccel = undefined;

  const template = [];

  if (process.platform === 'darwin') {
    const appName = 'Axis';
    template.push({
      label: appName,
      submenu: [
        {
          label: uiT('app.about', { name: appName }),
          click: () => {
            void showMacAboutDialog();
          }
        },
        axisUpdateCheck.getCheckForUpdatesMenuItem(),
        { type: 'separator' },
        {
          label: uiT('menu.settingsEllipsis'),
          ...(settingsShortcut ? { accelerator: settingsShortcut } : {}),
          click: () => openSettingsInBrowserTab()
        },
        {
          label: uiT('menu.shortcutsEllipsis'),
          click: () => openSettingsInBrowserTab('shortcuts')
        },
        { type: 'separator' },
        { role: 'services', submenu: [] },
        { type: 'separator' },
        { role: 'hide', label: uiT('app.hide', { name: appName }) },
        { role: 'hideOthers', label: uiT('menu.hideOthers') },
        { role: 'unhide', label: uiT('menu.showAll') },
        { type: 'separator' },
        {
          label: uiT('app.quit', { name: appName }),
          ...(accelOk ? { accelerator: 'Cmd+Q' } : {}),
          click: () => {
            const win = getActiveAxisWindow();
            if (win && !win.isDestroyed()) {
              if (showNativeQuitDialog()) {
                void finishConfirmedQuit();
              }
            } else {
              app.quit();
            }
          }
        }
      ]
    });
  }

  const fileSubmenu = [
    {
      label: uiT('chrome.newTab'),
      ...(newTabShortcut ? { accelerator: newTabShortcut } : {}),
      click: () => sendBrowserShortcut('new-tab')
    },
    {
      label: uiT('chrome.newWindow'),
      click: () => createWindow({ useNewWindowRules: true })
    },
    {
      label: uiT('chrome.newIncognitoWindow'),
      click: () => createIncognitoWindow()
    },
    { type: 'separator' },
    {
      label: uiT('menu.focusUrl'),
      ...(focusUrlShortcut ? { accelerator: focusUrlShortcut } : {}),
      click: () => sendBrowserShortcut('focus-url')
    },
    { type: 'separator' },
    {
      label: uiT('menu.print'),
      ...(printShortcut ? { accelerator: printShortcut } : {}),
      click: () => sendBrowserShortcut('print')
    },
    {
      label: uiT('chrome.downloads'),
      ...(downloadsShortcut ? { accelerator: downloadsShortcut } : {}),
      click: () => sendBrowserShortcut('downloads')
    },
    ...(process.platform !== 'darwin'
      ? [
          { type: 'separator' },
          {
            label: uiT('menu.quit'),
            ...(accelOk ? { accelerator: 'Ctrl+Q' } : {}),
            click: () => axisQuitFromUserAction()
          }
        ]
      : [])
  ];

  const editSubmenu = [
    {
      label: uiT('menu.undo'),
      click: () => sendBrowserShortcut('recover-tab')
    },
    { role: 'redo' },
    { type: 'separator' },
    { role: 'cut' },
    { role: 'copy' },
    { role: 'paste' },
    {
      label: uiT('menu.pasteMatchStyle'),
      ...(pasteMatchStyleShortcut ? { accelerator: pasteMatchStyleShortcut } : {}),
      click: () => sendBrowserShortcut('paste-match-style')
    },
    {
      label: uiT('menu.copyPageUrl'),
      ...(copyUrlShortcut ? { accelerator: copyUrlShortcut } : {}),
      click: () => sendBrowserShortcut('copy-url')
    },
    {
      label: uiT('menu.copyUrlMarkdown'),
      ...(copyUrlMarkdownShortcut ? { accelerator: copyUrlMarkdownShortcut } : {}),
      click: () => sendBrowserShortcut('copy-url-markdown')
    },
    ...(process.platform === 'darwin' ? [{ role: 'delete' }] : []),
    {
      label: uiT('menu.selectAll'),
      ...(selectAllShortcut ? { accelerator: selectAllShortcut } : {}),
      click: () => sendBrowserShortcut('select-all')
    },
    ...(supportsNativeEmojiPanel()
      ? [
          { type: 'separator' },
          {
            label: uiT('menu.emoji'),
            click: () => {
              const win = BrowserWindow.getFocusedWindow();
              showNativeEmojiPanel(win && !win.isDestroyed() ? win.webContents : null);
            }
          }
        ]
      : []),
    { type: 'separator' },
    {
      label: uiT('menu.find'),
      ...(findShortcut ? { accelerator: findShortcut } : {}),
      click: () => sendBrowserShortcut('find')
    },
    ...(process.platform === 'darwin'
      ? [
          { type: 'separator' },
          { role: 'startSpeaking' },
          { role: 'stopSpeaking' }
        ]
      : []),
    ...(process.platform !== 'darwin'
      ? [
          { type: 'separator' },
          {
            label: uiT('menu.settingsEllipsis'),
            ...(settingsShortcut ? { accelerator: settingsShortcut } : {}),
            click: () => openSettingsInBrowserTab()
          }
        ]
      : [])
  ];

  const tabsSubmenu = [
    {
      label: uiT('chrome.newTab'),
      ...(newTabShortcut ? { accelerator: newTabShortcut } : {}),
      click: () => sendBrowserShortcut('new-tab')
    },
    {
      label: uiT('menu.closeTab'),
      ...(closeTabShortcut ? { accelerator: closeTabShortcut } : {}),
      click: () => sendBrowserShortcut('close-tab')
    },
    {
      label: uiT('menu.undoClose'),
      ...(recoverTabShortcut ? { accelerator: recoverTabShortcut } : {}),
      click: () => sendBrowserShortcut('recover-tab')
    },
    {
      label: uiT('menu.duplicateTab'),
      ...(duplicateTabShortcut ? { accelerator: duplicateTabShortcut } : {}),
      click: () => sendBrowserShortcut('duplicate-tab')
    },
    {
      label: uiT('menu.pinUnpin'),
      ...(pinTabShortcut ? { accelerator: pinTabShortcut } : {}),
      click: () => sendBrowserShortcut('pin-tab')
    },
    {
      label: uiT('menu.muteUnmute'),
      ...(toggleMuteTabShortcut ? { accelerator: toggleMuteTabShortcut } : {}),
      click: () => sendBrowserShortcut('toggle-mute-tab')
    },
    { type: 'separator' },
    {
      label: uiT('menu.nextTab'),
      ...(nextTabShortcut ? { accelerator: nextTabShortcut } : {}),
      click: () => sendBrowserShortcut('next-tab')
    },
    {
      label: uiT('menu.prevTab'),
      ...(previousTabShortcut ? { accelerator: previousTabShortcut } : {}),
      click: () => sendBrowserShortcut('previous-tab')
    }
  ];

  const viewSubmenu = [
    {
      label: uiT('menu.back'),
      click: () => sendBrowserShortcut('go-back')
    },
    {
      label: uiT('menu.forward'),
      click: () => sendBrowserShortcut('go-forward')
    },
    {
      label: uiT('menu.stop'),
      click: () => sendBrowserShortcut('stop-loading')
    },
    {
      label: uiT('menu.reloadPage'),
      ...(refreshShortcut ? { accelerator: refreshShortcut } : {}),
      click: () => sendBrowserShortcut('refresh')
    },
    {
      label: uiT('menu.forceReload'),
      ...(hardReloadShortcut ? { accelerator: hardReloadShortcut } : {}),
      click: () => sendBrowserShortcut('hard-reload')
    },
    { role: 'toggleDevTools', label: uiT('menu.devTools') },
    { type: 'separator' },
    {
      label: uiT('menu.actualSize'),
      ...(resetZoomShortcut ? { accelerator: resetZoomShortcut } : {}),
      click: () => sendBrowserShortcut('reset-zoom')
    },
    {
      label: uiT('menu.zoomIn'),
      ...(zoomInShortcut ? { accelerator: zoomInShortcut } : {}),
      click: () => sendBrowserShortcut('zoom-in')
    },
    {
      label: uiT('menu.zoomOut'),
      ...(zoomOutShortcut ? { accelerator: zoomOutShortcut } : {}),
      click: () => sendBrowserShortcut('zoom-out')
    },
    { type: 'separator' },
    {
      label: uiT('menu.toggleTabBar'),
      ...(toggleSidebarShortcut ? { accelerator: toggleSidebarShortcut } : {}),
      click: () => sendBrowserShortcut('toggle-sidebar')
    },
    {
      label: uiT('menu.toggleChat'),
      ...(toggleChatShortcut ? { accelerator: toggleChatShortcut } : {}),
      click: () => sendBrowserShortcut('toggle-chat')
    },
    { type: 'separator' },
    {
      id: 'axis-enter-fullscreen',
      label: uiT('menu.enterFullscreen'),
      ...(accelOk ? { accelerator: process.platform === 'darwin' ? 'Ctrl+Command+F' : 'F11' } : {}),
      // macOS: do not use `role: 'togglefullscreen'` - it duplicates the OS-injected View item.
      click: () => {
        const win = BrowserWindow.getFocusedWindow();
        if (win && !win.isDestroyed()) {
          win.setFullScreen(!win.isFullScreen());
        }
      }
    }
  ];

  const historySubmenu = [
    {
      label: uiT('menu.showHistory'),
      ...(historyShortcut ? { accelerator: historyShortcut } : {}),
      click: () => sendBrowserShortcut('history')
    },
    { type: 'separator' },
    {
      label: uiT('menu.clearHistoryEllipsis'),
      ...(clearHistoryShortcut ? { accelerator: clearHistoryShortcut } : {}),
      click: () => sendBrowserShortcut('clear-history')
    }
  ];

  const windowSubmenu = [
    ...(process.platform === 'darwin'
      ? [
          {
            label: uiT('chrome.newWindow'),
            click: () => createWindow({ useNewWindowRules: true })
          },
          {
            label: uiT('chrome.newIncognitoWindow'),
            click: () => createIncognitoWindow()
          },
          { type: 'separator' }
        ]
      : []),
    { role: 'minimize' },
    { role: 'zoom' },
    ...(process.platform === 'darwin' ? [{ type: 'separator' }, { role: 'front' }] : []),
    { type: 'separator' },
    {
      label: uiT('menu.closeWindow'),
      click: () => {
        const win = BrowserWindow.getFocusedWindow();
        if (win && !win.isDestroyed()) win.close();
      }
    },
    {
      label: uiT('menu.closeAllWindows'),
      click: () => {
        BrowserWindow.getAllWindows().forEach((w) => {
          if (!w.isDestroyed()) w.close();
        });
      }
    }
  ];

  const helpSubmenu = [
    axisUpdateCheck.getCheckForUpdatesMenuItem(),
    { type: 'separator' },
    {
      label: uiT('menu.visitWebsite'),
      click: () => openUrlInAxisBrowser('https://www.axis-browser.com/')
    },
    { type: 'separator' },
    {
      label: uiT('menu.viewLicense'),
      click: () =>
        openUrlInAxisBrowser('https://github.com/AbdelrahmanBerchan/Axis-Browser/blob/main/LICENSE.md')
    },
    {
      label: uiT('menu.reportIssue'),
      click: () => openUrlInAxisBrowser('https://github.com/AbdelrahmanBerchan/Axis-Browser/issues')
    },
    {
      label: uiT('menu.reportVulnerability'),
      click: () =>
        openUrlInAxisBrowser('https://github.com/AbdelrahmanBerchan/Axis-Browser/security')
    },
    {
      label: uiT('menu.donate'),
      click: () => openUrlInAxisBrowser('https://www.patreon.com/cw/AbdelrahmanBerchan')
    },
    {
      label: uiT('menu.visitGithub'),
      click: () => openUrlInAxisBrowser('https://github.com/AbdelrahmanBerchan/Axis-Browser')
    }
  ];

  template.push({ label: uiT('menu.file'), submenu: fileSubmenu });
  template.push({ label: uiT('menu.edit'), submenu: editSubmenu });
  template.push({ label: uiT('menu.tabs'), submenu: tabsSubmenu });
  template.push({ label: uiT('menu.view'), submenu: viewSubmenu });
  template.push({ label: uiT('menu.profiles'), submenu: buildProfilesSubmenu() });
  template.push({ label: uiT('menu.historyMenu'), submenu: historySubmenu });
  template.push({ label: uiT('menu.extensions'), submenu: buildExtensionsSubmenu() });
  template.push({ label: uiT('menu.window'), submenu: windowSubmenu });
  template.push({ label: uiT('menu.help'), submenu: helpSubmenu });

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

function countIncognitoWindows() {
  return BrowserWindow.getAllWindows().filter(
    (w) => w && !w.isDestroyed() && w.__axisIsIncognito === true
  ).length;
}

function clearIncognitoSessionIfIdle() {
  if (countIncognitoWindows() > 0) return;
  try {
    const incognitoSession = session.fromPartition('incognito');
    incognitoSession.clearStorageData();
    incognitoSession.clearCache();
    incognitoSession.clearAuthCache();
    incognitoSession.clearHostResolverCache();
  } catch (_) {}
}

function syncIncognitoChromeProportionsFromActiveProfile() {
  try {
    const dest = ensureIncognitoProfileStore();
    const srcId = getActiveProfileId();
    const src = getProfileStore(srcId);
    const zoom = src.get('sidebarZoom', 100);
    if (zoom != null) dest.set('sidebarZoom', zoom);
    const light = src.get('windowChromeLight', 50);
    if (light != null) dest.set('windowChromeLight', light);
  } catch (_) {}
}

function createIncognitoWindow(initialUrl = null) {
  // Create a new session for incognito mode
  const incognitoSession = session.fromPartition('incognito');
  syncIncognitoChromeProportionsFromActiveProfile();
  
  const incognitoWindow = new BrowserWindow(
    getAxisBrowserShellWindowOptions({
      title: 'Axis - Incognito'
      // Shell: default session (same as normal windows) so IPC e.g. set-window-title works
      // reliably; private browsing stays in <webview partition="incognito"> (renderer).
    })
  );
  incognitoWindow.__axisIsIncognito = true;
  incognitoWindow.__axisProfileId = 'incognito';
  incognitoWindow.__axisProfileName = 'Incognito';
  incognitoWindow.__axisUndoPending = false;

  attachAxisHostNavigationGestures(incognitoWindow);

  if (process.platform === 'darwin') {
    incognitoWindow.__axisSidebarRight = false;
    attachMacTrafficLightResize(incognitoWindow);
  }
  attachMacWindowResizePace(incognitoWindow);
  attachWebviewHostResizeSignals(incognitoWindow);
  attachFullscreenShellSignals(incognitoWindow);
  attachWindowsTitleBarOverlayReflow(incognitoWindow);

  if (initialUrl && isSafeHttpUrl(initialUrl)) {
    incognitoWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        if (!incognitoWindow.isDestroyed()) {
          incognitoWindow.webContents.send('open-url-in-browser', initialUrl);
        }
      }, 400);
    });
  }

  // Load the app with hash so renderer knows it's incognito (for indicator, theme lock, no history)
  hardenAxisShellWebContents(incognitoWindow);
  incognitoWindow.loadFile('src/index.html', { hash: 'incognito' });

  incognitoWindow.once('ready-to-show', () => {
    if (process.platform === 'darwin' && !incognitoWindow.isDestroyed()) {
      const side = !!incognitoWindow.__axisSidebarRight;
      positionMacTrafficLights(incognitoWindow, side);
      setImmediate(() => {
        if (!incognitoWindow.isDestroyed()) positionMacTrafficLights(incognitoWindow, side);
      });
    }
    applyVibrancyToWindow(incognitoWindow);
    applyWindowsShellWindowPolicy(incognitoWindow);
    incognitoWindow.show();
    if (process.platform === 'win32' && !incognitoWindow.isDestroyed()) {
      setTimeout(() => {
        if (!incognitoWindow.isDestroyed()) applyVibrancyToWindow(incognitoWindow);
      }, 150);
    }
    setTimeout(() => {
      if (incognitoWindow.isDestroyed()) return;
      try {
        configureAxisSessionInstance(incognitoSession);
      } catch (_) {}
      syncAdBlockerForIncognitoSession();
    }, 250);
  });

  incognitoWindow.on('closed', () => {
    clearIncognitoSessionIfIdle();
  });

  return incognitoWindow;
}

function focusExistingIncognitoWindow() {
  const all = BrowserWindow.getAllWindows().filter((w) => w && !w.isDestroyed());
  const existing = all.find((w) => w.__axisIsIncognito === true);
  if (!existing) return null;
  try {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
  } catch (_) {}
  return existing;
}

function focusExistingProfileWindow(profileId = AXIS_DEFAULT_PROFILE_ID) {
  const target = sanitizeProfileId(profileId);
  const all = BrowserWindow.getAllWindows().filter((w) => w && !w.isDestroyed());
  const existing = all.find(
    (w) => w.__axisIsIncognito !== true && sanitizeProfileId(w.__axisProfileId) === target
  );
  if (!existing) return null;
  try {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
  } catch (_) {}
  return existing;
}

function focusExistingPersonalWindow() {
  return focusExistingProfileWindow(AXIS_DEFAULT_PROFILE_ID);
}

function updateDockMenu() {
  if (process.platform !== 'darwin' || !app.dock) return;

  const dockMenu = Menu.buildFromTemplate([
    {
      label: uiT('chrome.newWindow'),
      click: () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          createWindow();
        } else {
          createWindow();
        }
      }
    },
    {
      label: uiT('chrome.newIncognitoWindow'),
      click: () => {
        createIncognitoWindow();
      }
    }
  ]);

  app.dock.setMenu(dockMenu);
}

// Filter noisy Chromium/Electron messages from stderr (JS path). Native NSLog is filtered in scripts/run-electron.js.
const SUPPRESSED_PATTERNS = require(path.join(__dirname, '..', 'scripts', 'suppress-stderr-patterns.js'));

function matchesSuppressed(text) {
  return typeof text === 'string' && SUPPRESSED_PATTERNS.some(p => text.includes(p));
}

function isSuppressedWarning(warning) {
  const msg = typeof warning === 'string' ? warning
    : (warning instanceof Error ? warning.message : '');
  if (matchesSuppressed(msg)) return true;
  return (
    msg.includes('Manifest version 2 is deprecated') &&
    msg.includes(`${path.sep}extension-runtime${path.sep}`)
  );
}

const _origStderrWrite = process.stderr.write.bind(process.stderr);
process.stderr.write = (chunk, ...rest) => {
  if (matchesSuppressed(typeof chunk === 'string' ? chunk : chunk?.toString?.())) return true;
  return _origStderrWrite(chunk, ...rest);
};

const _origStdoutWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  if (matchesSuppressed(typeof chunk === 'string' ? chunk : chunk?.toString?.())) return true;
  return _origStdoutWrite(chunk, ...rest);
};

const _origConsoleError = console.error;
console.error = (...args) => {
  const first = args[0];
  if (matchesSuppressed(typeof first === 'string' ? first : '')) return;
  if (first instanceof Error && (first.errno === -3 || matchesSuppressed(first.message))) return;
  _origConsoleError.apply(console, args);
};

const _origProcessEmitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
  if (isSuppressedWarning(warning)) return;
  _origProcessEmitWarning.call(process, warning, ...rest);
};

/** Prime clipboard, shortcut store read, and Menu so first context menu is not cold. */
function warmUpMainProcessNativePaths() {
  try {
    clipboard.readText();
  } catch (_) {}
  try {
    getShortcuts();
  } catch (_) {}
  try {
    Menu.buildFromTemplate([{ type: 'separator' }, { label: '_', enabled: false }]);
  } catch (_) {}
}

// App event handlers
process.on('unhandledRejection', (reason) => {
  const msg = String((reason && reason.message) || reason || '');
  if (msg.includes('Script failed to execute')) return;
  console.warn('Unhandled promise rejection:', reason);
});

try {
  const chromeMajor = String(process.versions.chrome || '140').split('.')[0];
  app.userAgentFallback = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;
} catch (_) {}

app.whenReady().then(async () => {
  app.setName('Axis');
  try {
    const { components } = require('electron');
    if (components && typeof components.whenReady === 'function') {
      await Promise.race([
        components.whenReady(),
        new Promise((resolve) => setTimeout(resolve, 20000))
      ]);
    }
  } catch (err) {
    console.warn('Chromium components wait failed', err && err.message ? err.message : err);
  }
  if (process.platform === 'darwin') {
    try { process.title = 'Axis'; } catch (_) {}
  }
  try {
    axisGuestPreloadBundleCache.clear();
    fs.rmSync(path.join(app.getPath('userData'), 'guest-preload'), { recursive: true, force: true });
  } catch (_) {}
  initAxisFileDragGhostIcon();
  axisSessionLastExitClean = wasLastAxisSessionCleanExit();
  markAxisSessionRunning();
  scheduleDailyActivePing(store);
  app.on('web-contents-created', (_event, contents) => {
    contents.setMaxListeners(0);
    attachAxisArrowShortcutHandler(contents);

    const isGuest = isAxisWebviewGuestContents(contents);

    // Cache the freshest `context-menu` params on EVERY webContents (guest or host).
    // The <webview> DOM `context-menu` event in the renderer can arrive with
    // `misspelledWord` / `dictionarySuggestions` stripped; reading them straight off
    // the native event in main always works. Installed unconditionally so it covers
    // any guest regardless of what `getType()` reports.
    contents.__axisLastContextMenuParams = null;
    contents.on('context-menu', (_e, params) => {
      const ps = params || {};
      contents.__axisLastContextMenuParams = {
        misspelledWord: typeof ps.misspelledWord === 'string' ? ps.misspelledWord : '',
        dictionarySuggestions: Array.isArray(ps.dictionarySuggestions)
          ? ps.dictionarySuggestions.slice()
          : [],
        isEditable: !!ps.isEditable,
        x: Number(ps.x) || 0,
        y: Number(ps.y) || 0,
        selectionText: typeof ps.selectionText === 'string' ? ps.selectionText : '',
        at: Date.now()
      };
    });

    // Ensure every dynamic profile partition gets handlers (cookies, downloads, permissions, spellcheck).
    // Permission handlers are re-bound every time - required because Electron auto-approves without them.
    try {
      installSessionPermissionHandlers(contents.session);
    } catch (_) {}
    try { configureAxisSessionInstance(contents.session); } catch (_) {}

    if (!isGuest) return;

    contents.once('destroyed', () => {
      axisParkedGuestIds.delete(contents.id);
    });

    try {
      installAxisPageSecurityOnWebContents(contents);
    } catch (_) {}

    try {
      attachDownloadActivityTracking(contents.session);
    } catch (_) {}

    try {
      contents.on('will-navigate', (_event, navUrl) => {
        if (axisIsLikelyDownloadUrl(navUrl)) axisSignalDownloadActivitySoon();
      });
    } catch (_) {}

    // <webview> guests: stop Electron from opening a blank Axis BrowserWindow
    // for window.open() / target=_blank. File downloads must not become guest tabs.
    contents.setWindowOpenHandler((details) => {
      const url = details && details.url;
      if (typeof url === 'string' && url) {
        const lower = url.toLowerCase();
        if (lower.startsWith('chrome-extension://')) {
          const pid = getProfileIdFromWebContents(contents);
          const owner =
            BrowserWindow.fromWebContents(contents) ||
            (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
          setImmediate(() => {
            void openAxisExtensionPageUrl(url, pid, owner || undefined).catch(() => {});
          });
          return { action: 'deny' };
        }
        if (axisShouldHandleAsDownloadNotNewTab(details)) {
          axisSignalDownloadActivitySoon();
          setImmediate(() => {
            try {
              if (contents && !contents.isDestroyed?.() && typeof contents.downloadURL === 'function') {
                contents.downloadURL(url);
                axisSignalDownloadActivitySoon();
              }
            } catch (_) {
              /* ignore */
            }
          });
          return { action: 'deny' };
        }
        const blocked =
          lower.startsWith('javascript:') ||
          lower.startsWith('data:') ||
          lower.startsWith('vbscript:') ||
          lower.startsWith('file:');
        let allowed = false;
        try {
          const u = new URL(url);
          allowed = u.protocol === 'http:' || u.protocol === 'https:';
        } catch (_) {
          allowed = false;
        }
        if (!blocked && allowed) {
          const hostWin = getWindowFromSender(contents);
          const sourceWebContentsId = contents && typeof contents.id === 'number' ? contents.id : 0;
          setImmediate(() => {
            if (hostWin && !hostWin.isDestroyed()) {
              hostWin.webContents.send('guest-open-url-in-new-tab', { url, sourceWebContentsId });
            }
          });
        }
      }
      return { action: 'deny' };
    });

    const notifyGuestHtmlFullscreen = (active) => {
      sendGuestHtmlFullscreenToShell(contents, active);
    };
    contents.on('enter-html-full-screen', () => notifyGuestHtmlFullscreen(true));
    contents.on('leave-html-full-screen', () => notifyGuestHtmlFullscreen(false));
  });

  configureSession();
  createWindow();
  updateDockMenu();

  // After first window is up - spellcheck, clipboard/menu warm, other profiles, dock art, updates.
  setTimeout(() => {
    warmUpMainProcessNativePaths();
  }, 400);
  setTimeout(() => {
    void applyMacDockIcon();
  }, 1200);
  setTimeout(() => {
    try {
      axisUpdateCheck.install({
        getParentWindow: () => {
          const focused = BrowserWindow.getFocusedWindow();
          if (focused && !focused.isDestroyed()) return focused;
          if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
          return null;
        },
        quitForUpdate: async () => {
          await finishConfirmedQuitForUpdate();
        },
        getDismissedUpdateVersion: () => store.get('updateDismissedVersion', ''),
        setDismissedUpdateVersion: (version) => {
          store.set('updateDismissedVersion', String(version || '').trim());
        },
        automaticUpdateChecks: () => store.get('automaticUpdateChecks', true) !== false,
        getLastUpdateCheckAt: () => Number(store.get('lastUpdateCheckAt')) || 0,
        setLastUpdateCheckAt: (when) => {
          store.set('lastUpdateCheckAt', Number(when) || 0);
        }
      });
    } catch (_) {}
  }, 2500);

  // Ensure shortcuts are active whenever any Axis window has focus
  app.on('browser-window-focus', () => {
    unregisterShortcuts();
    registerShortcuts();
    try {
      createMenu();
    } catch (_) {}
  });
  // When no Axis window is focused (app in background), remove global shortcuts
  app.on('browser-window-blur', () => {
    if (!BrowserWindow.getFocusedWindow()) {
      unregisterShortcuts();
    }
  });
});

// Clean up global shortcuts on quit
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (isQuitConfirmed) markAxisSessionCleanExit();
});

app.on('window-all-closed', () => {
  // Don't quit on macOS, keep the app running even when all windows are closed
  // This prevents the app from closing when the last tab is closed
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Native macOS quit confirmation (Cmd+Q or when quit is requested)
function showNativeQuitDialog() {
  const win = getActiveAxisWindow();
  if (!win || win.isDestroyed()) return false;
  try {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  } catch (_) {}
  const response = dialog.showMessageBoxSync(win, {
    type: 'question',
    buttons: [uiT('common.cancel'), uiT('menu.quit')],
    defaultId: 0,
    cancelId: 0,
    message: uiT('app.quitAsk'),
    detail: uiT('app.quitDetail'),
    noLink: true,
    normalizeAccessKeys: true
  });
  return response === 1;
}

/** Persist tab groups / pinned tabs from a personal window before app.quit (async, not during unload). */
async function persistSessionBeforeQuit() {
  const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
  for (const win of wins) {
    try {
      const payload = await win.webContents.executeJavaScript(
        `(function () {
          try {
            return window.__axisBrowser && typeof window.__axisBrowser.flushSessionStatePayload === 'function'
              ? window.__axisBrowser.flushSessionStatePayload()
              : null;
          } catch (err) {
            return null;
          }
        })()`,
        true
      );
      if (payload && payload.incognito === false) {
        const profileId = sanitizeProfileId(
          payload.profileId || win.__axisProfileId || AXIS_DEFAULT_PROFILE_ID
        );
        const s = getProfileStore(profileId);
        if (payload.tabGroups != null) s.set('tabGroups', payload.tabGroups);
        if (payload.pinnedTabs != null) s.set('pinnedTabs', payload.pinnedTabs);
        if (payload.unpinnedTabs != null) s.set('unpinnedTabs', payload.unpinnedTabs);
        if (payload.pinnedSidebarOrder != null) {
          s.set('pinnedSidebarOrder', payload.pinnedSidebarOrder);
        }
        s.set('unpinnedTabsRecovery', []);

        const parked = Array.isArray(payload.parkedProfiles) ? payload.parkedProfiles : [];
        for (const row of parked) {
          try {
            const pid = sanitizeProfileId(row && row.profileId);
            if (!pid || pid === profileId) continue;
            persistOutgoingProfileStore(pid, {
              sessionPayload: {
                incognito: false,
                tabGroups: row.tabGroups,
                pinnedTabs: row.pinnedTabs,
                unpinnedTabs: row.unpinnedTabs,
                pinnedSidebarOrder: row.pinnedSidebarOrder,
                clearUnpinnedRecovery: true
              },
              pinnedTabs: row.pinnedTabs,
              tabGroups: row.tabGroups,
              unpinnedTabs: row.unpinnedTabs,
              pinnedSidebarOrder: row.pinnedSidebarOrder,
              favoritesPayload: row.favoritesPayload
            });
          } catch (parkErr) {
            console.error('persistSessionBeforeQuit parked profile:', parkErr);
          }
        }
      }
    } catch (err) {
      console.error('persistSessionBeforeQuit:', err);
    }
  }
}

async function finishConfirmedQuit() {
  isQuitConfirmed = true;
  isUserQuitting = true;
  try {
    for (const vault of axisVaultByProfile.values()) {
      vault.flushUnlocked();
    }
  } catch (_) {}
  await persistSessionBeforeQuit();
  app.quit();
}

/** Quit for in-app update: bounded session save, then force exit so the apply helper can replace the app. */
async function finishConfirmedQuitForUpdate() {
  isQuitConfirmed = true;
  isUserQuitting = true;
  try {
    for (const vault of axisVaultByProfile.values()) {
      vault.flushUnlocked();
    }
  } catch (_) {}
  try {
    await Promise.race([persistSessionBeforeQuit(), new Promise((resolve) => setTimeout(resolve, 8000))]);
  } catch (_) {}
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (win && !win.isDestroyed()) win.destroy();
    } catch (_) {}
  }
  app.exit(0);
}

// Handle Cmd+Q on macOS (before-quit fires before window close)
app.on('before-quit', (e) => {
  if (process.platform === 'darwin' && !isQuitConfirmed) {
    e.preventDefault();
    isUserQuitting = true;
    if (showNativeQuitDialog()) {
      void finishConfirmedQuit();
    } else {
      isUserQuitting = false;
    }
  }
});

app.on('activate', () => {
  // On macOS, show the window if it exists but is hidden
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
  } else if (BrowserWindow.getAllWindows().length === 0) {
    createWindow({ profileId: AXIS_DEFAULT_PROFILE_ID });
  }
});

function axisAuthErrorLooksLikeCancel(err) {
  const msg = String(err?.message || err || err?.stderr || '').toLowerCase();
  return /cancel|cancelled|canceled|user cancel|authentication canceled|errsecusercanceled|code\s*=?\s*-2\b/.test(
    msg
  );
}

/**
 * macOS LocalAuthentication with deviceOwnerAuthentication (Touch ID / Apple Watch / login password).
 * Used when Electron's Touch ID helper is unavailable or refuses to present.
 */
async function axisVerifyMacDeviceOwnerPolicy(reason) {
  const text = String(reason || 'Authenticate').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const script = `
import LocalAuthentication
import Foundation
let ctx = LAContext()
var err: NSError?
guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else {
  FileHandle.standardError.write(Data((err?.localizedDescription ?? "unavailable").utf8))
  exit(2)
}
let sem = DispatchSemaphore(value: 0)
var ok = false
var fail = ""
ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "${text}") { success, error in
  ok = success
  if let error = error { fail = error.localizedDescription }
  sem.signal()
}
_ = sem.wait(timeout: .now() + 120)
if ok { exit(0) }
FileHandle.standardError.write(Data(fail.utf8))
exit(1)
`;
  try {
    await execFileAsync('/usr/bin/swift', ['-e', script], {
      timeout: 130000,
      maxBuffer: 1024 * 1024
    });
    return true;
  } catch (err) {
    if (Number(err?.code) === 2) return false;
    return false;
  }
}

/** Windows Hello via UserConsentVerifier when available. */
async function axisVerifyWindowsHello(reason) {
  const text = String(reason || 'Authenticate')
    .replace(/'/g, "''")
    .slice(0, 120);
  const ps = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Security.Credentials.UI.UserConsentVerifier,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1
})[0]
Function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
$r = Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync('${text}')) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
if ($r -eq [Windows.Security.Credentials.UI.UserConsentVerificationResult]::Verified) { exit 0 }
exit 1
`;
  try {
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { timeout: 130000, windowsHide: true }
    );
    return true;
  } catch (_) {
    return false;
  }
}

/** Per-profile/site grace after a successful autofill auth (5 minutes). */
const vaultFillAuthGraceUntil = new Map();

function vaultFillAuthGraceKey(profileId, originLike) {
  const pid = sanitizeProfileId(profileId);
  let host = '*';
  if (originLike) {
    try {
      const raw = String(originLike).trim();
      host = (raw.includes('://') ? new URL(raw).hostname : raw.split('/')[0])
        .replace(/^www\./i, '')
        .toLowerCase();
    } catch (_) {
      host = String(originLike || '*')
        .replace(/^www\./i, '')
        .toLowerCase();
    }
  }
  if (!host) host = '*';
  return `${pid}:${host}`;
}

function vaultFillAuthRecentlyGranted(profileId, originLike) {
  const key = vaultFillAuthGraceKey(profileId, originLike);
  const until = vaultFillAuthGraceUntil.get(key);
  if (!until) return false;
  if (Date.now() >= until) {
    vaultFillAuthGraceUntil.delete(key);
    return false;
  }
  return true;
}

function markVaultFillAuthGranted(profileId, originLike) {
  vaultFillAuthGraceUntil.set(
    vaultFillAuthGraceKey(profileId, originLike),
    Date.now() + 5 * 60 * 1000
  );
}

async function axisVerifyDeviceOwnerForAutofill(profileId, originLike, reason) {
  if (vaultFillAuthRecentlyGranted(profileId, originLike)) return true;
  const ok = await axisVerifyDeviceOwner(reason);
  if (ok) markVaultFillAuthGranted(profileId, originLike);
  return ok;
}

/**
 * Require real OS owner verification for vault secrets.
 * Never accept a bare "Continue" click as authentication.
 * Settings / reveal paths always authenticate — autofill uses axisVerifyDeviceOwnerForAutofill.
 */
async function axisVerifyDeviceOwner(reason) {
  const text =
    typeof reason === 'string' && reason.trim()
      ? reason.trim()
      : 'Authenticate to access saved vault data';

  let ok = false;
  if (process.platform === 'darwin') {
    // Prefer Electron's prompt when present - do not gate on canPromptTouchID()
    // (that check is Touch-ID-sensor-only and falsely skips Watch / passcode unlock).
    if (typeof systemPreferences.promptTouchID === 'function') {
      try {
        await systemPreferences.promptTouchID(text);
        ok = true;
      } catch (err) {
        if (axisAuthErrorLooksLikeCancel(err)) {
          ok = false;
        } else {
          ok = await axisVerifyMacDeviceOwnerPolicy(text);
        }
      }
    } else {
      ok = await axisVerifyMacDeviceOwnerPolicy(text);
    }
  } else if (process.platform === 'win32') {
    ok = await axisVerifyWindowsHello(text);
    if (!ok) {
      await dialog.showMessageBox({
        type: 'warning',
        message: text,
        detail: uiT('vault.windowsHelloFail'),
        buttons: [uiT('common.ok')],
        defaultId: 0
      });
    }
  } else {
    await dialog.showMessageBox({
      type: 'warning',
      message: text,
      detail: uiT('vault.noDeviceAuth'),
      buttons: [uiT('common.ok')],
      defaultId: 0
    });
    ok = false;
  }

  return ok;
}

let axisTouchIdAvailableCache = null;

/** canPromptTouchID is a ~150ms LocalAuthentication round trip; vault status is polled on every tab/profile switch. */
function axisTouchIdAvailable() {
  if (process.platform !== 'darwin') return false;
  const now = Date.now();
  if (axisTouchIdAvailableCache && now - axisTouchIdAvailableCache.at < 60000) {
    return axisTouchIdAvailableCache.value;
  }
  let value = false;
  try {
    value =
      typeof systemPreferences.canPromptTouchID === 'function' &&
      systemPreferences.canPromptTouchID();
  } catch (_) {}
  axisTouchIdAvailableCache = { at: now, value };
  return value;
}

async function vaultStatusPayload(profileId = AXIS_DEFAULT_PROFILE_ID) {
  const pid = sanitizeProfileId(profileId);
  ensureAxisVaultForProfile(pid).ensureLoaded();
  const touchIdAvailable = axisTouchIdAvailable();
  let encrypted = false;
  try {
    encrypted = (await ensureAxisVaultForProfile(pid).secretsEncryptedAtRest?.()) === true;
  } catch (_) {}
  return {
    configured: true,
    unlocked: true,
    autofillEnabled: getProfileStore(pid).get('vaultAutofillEnabled', true) !== false,
    touchIdAvailable,
    secretsEncryptedAtRest: encrypted
  };
}

ipcMain.handle('axis-vault-get-page-scan-js', (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return '';
  return AXIS_VAULT_PAGE_SCAN_JS;
});

ipcMain.handle('axis-vault-get-autofill-inject-js', (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { bootstrap: '', probe: '', hide: '' };
  return {
    bootstrap: AXIS_VAULT_AUTOFILL_BOOTSTRAP_JS,
    probe: AXIS_VAULT_AUTOFILL_PROBE_JS,
    hide: AXIS_VAULT_AUTOFILL_HIDE_JS
  };
});

ipcMain.handle('axis-vault-build-autofill-show-js', (event, payload) => {
  if (!assertTrustedAxisIpcOrNull(event)) return '(function(){})()';
  const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : { items: payload };
  const items = Array.isArray(data.items) ? data.items : [];
  const theme = data.theme === 'light' ? 'light' : 'dark';
  const kind = data.kind === 'card' || data.kind === 'address' ? data.kind : 'login';
  return buildVaultAutofillShowMenuJs(items, theme, kind);
});

/** Fetch a site favicon as a data URL (avoids guest-page CSP blocking images). */
ipcMain.handle('axis-vault-fetch-favicon', async (_e, rawOrigin) => {
  const origin = typeof rawOrigin === 'string' ? rawOrigin.trim() : '';
  let host = '';
  try {
    host = new URL(origin).hostname.replace(/^www\./i, '');
  } catch (_) {
    host = String(origin || '')
      .replace(/^https?:\/\//i, '')
      .split('/')[0]
      .replace(/^www\./i, '');
  }
  if (!host || host.length > 253) return { ok: false, dataUrl: '' };

  const candidates = [
    `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`,
    `https://icons.duckduckgo.com/ip3/${encodeURIComponent(host)}.ico`
  ];
  try {
    const originUrl = origin.includes('://') ? origin : `https://${host}/`;
    candidates.push(new URL('/favicon.ico', originUrl).href);
  } catch (_) {}

  for (const url of candidates) {
    if (!isSafePublicHttpsUrl(url)) continue;
    try {
      const res = await net.fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          Accept: 'image/*,*/*',
          'User-Agent': 'Mozilla/5.0 (compatible; AxisBrowser/1.0)'
        }
      });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 16 || buf.length > 200000) continue;
      let mime = String(res.headers.get('content-type') || 'image/png')
        .split(';')[0]
        .trim();
      if (!mime.startsWith('image/')) mime = 'image/png';
      return { ok: true, dataUrl: `data:${mime};base64,${buf.toString('base64')}` };
    } catch (_) {}
  }
  return { ok: false, dataUrl: '' };
});

ipcMain.handle('axis-vault-build-autofill-fill-js', (event, cred) => {
  if (!assertTrustedAxisIpcOrNull(event)) return '(function(){})()';
  if (!cred || typeof cred !== 'object') return '(function(){})()';
  if (cred.__axisFillKind === 'card' || cred.number) {
    // Never embed CVV into guest-executed fill scripts — user types it on the form.
    return buildVaultAutofillFillCardJs({ ...cred, cvv: '' });
  }
  if (cred.__axisFillKind === 'address' || cred.addressLine1) {
    return buildVaultAutofillFillAddressJs(cred);
  }
  return buildVaultAutofillFillLoginJs(cred);
});

ipcMain.handle('axis-vault-status', (event) => vaultStatusPayload(getProfileIdForEvent(event)));

ipcMain.handle('axis-vault-verify-device', async (_e, reason) => axisVerifyDeviceOwner(reason));

ipcMain.handle('axis-vault-reveal-login', async (event, id) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, cancelled: true };
  const ok = await axisVerifyDeviceOwner('Show saved login');
  if (!ok) return { ok: false, cancelled: true };
  const login = await ensureAxisVaultFromEvent(event).getLogin(id);
  return {
    ok: true,
    id: login.id,
    origin: login.origin,
    username: login.username,
    password: login.password,
    title: login.title,
    notes: login.notes,
    updatedAt: login.updatedAt
  };
});

ipcMain.handle('axis-vault-reveal-card', async (event, id) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, cancelled: true };
  const ok = await axisVerifyDeviceOwner('Show saved card');
  if (!ok) return { ok: false, cancelled: true };
  const card = await ensureAxisVaultFromEvent(event).getCard(id);
  return {
    ok: true,
    id: card.id,
    label: card.label,
    cardholder: card.cardholder,
    number: card.number,
    cvv: card.cvv,
    expMonth: card.expMonth,
    expYear: card.expYear,
    billingZip: card.billingZip
  };
});

ipcMain.handle('axis-vault-list-logins', (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, items: [] };
  return {
    ok: true,
    items: ensureAxisVaultFromEvent(event).listLogins()
  };
});

ipcMain.handle('axis-vault-get-login', async (event, id) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const ok = await axisVerifyDeviceOwner('View saved login');
  if (!ok) return null;
  const login = await ensureAxisVaultFromEvent(event).getLogin(id);
  return {
    id: login.id,
    origin: login.origin,
    username: login.username,
    title: login.title,
    notes: login.notes,
    updatedAt: login.updatedAt
  };
});

ipcMain.handle('axis-vault-save-login', async (event, entry) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const ok = await axisVerifyDeviceOwner('Save password to vault');
  if (!ok) {
    const err = new Error('Authentication cancelled');
    err.cancelled = true;
    throw err;
  }
  return ensureAxisVaultFromEvent(event).saveLogin(entry || {});
});

ipcMain.handle('axis-vault-delete-login', async (event, id) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const ok = await axisVerifyDeviceOwner('Delete saved password');
  if (!ok) return false;
  await ensureAxisVaultFromEvent(event).deleteLogin(id);
  return true;
});

function isGuestWebContents(webContents) {
  if (!webContents || webContents.isDestroyed()) return false;
  try {
    return typeof webContents.getType === 'function' && webContents.getType() === 'webview';
  } catch (_) {
    return false;
  }
}

function getWebContentsPageOrigin(webContents) {
  if (!webContents || webContents.isDestroyed()) return null;
  try {
    return normalizePermissionOrigin(webContents.getURL());
  } catch (_) {
    return null;
  }
}

/**
 * Axis shell / Settings may call privileged IPC.
 * Website guests, extension pages, and other webviews must not.
 * (Do not trust BrowserWindow.fromWebContents alone — guest webviews can resolve to the host window.)
 */
function isTrustedAxisIpcSender(webContents) {
  if (!webContents || webContents.isDestroyed()) return false;
  let url = '';
  try {
    url = String(webContents.getURL?.() || '');
  } catch (_) {
    url = '';
  }
  if (isAxisSettingsGuestUrl(url)) return true;
  if (isWebsiteGuestUrl(url) || isExtensionPageUrl(url)) return false;
  if (isGuestWebContents(webContents)) return false;
  try {
    const win = BrowserWindow.fromWebContents(webContents);
    if (!win || win.isDestroyed()) return false;
    return isAxisShellFileUrl(url);
  } catch (_) {
    return false;
  }
}

function assertTrustedAxisIpc(event) {
  if (!isTrustedAxisIpcSender(event?.sender)) {
    const err = new Error('IPC denied');
    err.code = 'AXIS_IPC_DENIED';
    throw err;
  }
}

function assertTrustedAxisIpcOrNull(event) {
  try {
    assertTrustedAxisIpc(event);
    return true;
  } catch (_) {
    return false;
  }
}

/** Short-lived guest session after autofill UI is shown (card/address fill gate). */
const guestVaultFillSessions = new WeakMap();

function markGuestVaultFillSession(webContents, allowedIds) {
  if (!webContents || webContents.isDestroyed()) return;
  try {
    const ids = Array.isArray(allowedIds)
      ? new Set(allowedIds.map((id) => String(id)))
      : null;
    guestVaultFillSessions.set(webContents, { at: Date.now(), ids });
  } catch (_) {}
}

function guestVaultFillSessionAllows(webContents, id) {
  if (!webContents || webContents.isDestroyed()) return false;
  try {
    const sess = guestVaultFillSessions.get(webContents);
    if (!sess) return false;
    if (Date.now() - Number(sess.at || 0) >= 5 * 60 * 1000) return false;
    if (sess.ids && id != null && !sess.ids.has(String(id))) return false;
    return true;
  } catch (_) {
    return false;
  }
}

function isMaskedOrEmptyApiKey(key) {
  const k = typeof key === 'string' ? key.trim() : '';
  if (!k) return true;
  if (k === '••••••' || k === '********' || /^[•*·.\s]+$/.test(k)) return true;
  return false;
}

async function mergeAiProvidersKeysForDisk(existingSealed, incoming, replace = false) {
  const existing = await openAiProvidersForTrustedUi(
    Array.isArray(existingSealed) ? existingSealed : []
  );
  const prevById = new Map(
    existing.map((p) => [String(p?.id || '').trim(), p]).filter(([id]) => id)
  );
  const out = [];
  for (const raw of Array.isArray(incoming) ? incoming : []) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id || '').trim();
    const prev = id ? prevById.get(id) : null;
    let apiKey =
      typeof raw.apiKey === 'string'
        ? raw.apiKey.trim()
        : typeof raw.apiKey === 'object' && raw.apiKey?.apiKey
          ? String(raw.apiKey.apiKey).trim()
          : '';
    if (isMaskedOrEmptyApiKey(apiKey)) {
      if (prev?.apiKey) apiKey = String(prev.apiKey).trim();
      else if (id && isAxisSealedSecret(String(raw.apiKey || '').trim())) {
        apiKey = String(raw.apiKey).trim();
      }
    }
    out.push({ ...(prev && typeof prev === 'object' ? prev : {}), ...raw, apiKey });
  }
  if (!out.length && existing.length && !replace) return existing;
  return out;
}

async function sealAiProvidersForDisk(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') {
      out.push(entry);
      continue;
    }
    const next = { ...entry };
    let keyRaw = next.apiKey;
    if (keyRaw && typeof keyRaw === 'object' && typeof keyRaw.apiKey === 'string') keyRaw = keyRaw.apiKey;
    const key = typeof keyRaw === 'string' ? keyRaw.trim() : '';
    if (isMaskedOrEmptyApiKey(key) && isAxisSealedSecret(String(next.apiKey || '').trim())) {
      out.push(next);
      continue;
    }
    if (!key || key === '[object Object]') {
      if (isAxisSealedSecret(String(next.apiKey || '').trim())) out.push(next);
      continue;
    }
    if (key && key !== '[object Object]' && !isAxisSealedSecret(key)) {
      try {
        next.apiKey = await sealAxisSecret(key);
      } catch (_) {
        next.apiKey = key;
      }
    }
    out.push(next);
  }
  return out;
}

function axisAiKeyFilePath() {
  return path.join(app.getPath('userData'), 'axis-ai-keys.json');
}

function readAxisAiKeyFile() {
  try {
    const raw = fs.readFileSync(axisAiKeyFilePath(), 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (_) {
    return {};
  }
}

function writeAxisAiKeyFile(data) {
  try {
    const file = axisAiKeyFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  } catch (err) {
    console.warn('axis-ai-keys write failed', err && err.message ? err.message : err);
  }
}

function plainAiProviderKey(value) {
  let key = value;
  if (key && typeof key === 'object' && typeof key.apiKey === 'string') key = key.apiKey;
  key = typeof key === 'string' ? key.trim() : '';
  if (!key || isMaskedOrEmptyApiKey(key) || isAxisSealedSecret(key) || key === '[object Object]') return '';
  return key;
}

/** Plaintext backup so a sealed blob that will not open cannot erase the key. */
function rememberAiProviders(profileId, list, allowEmpty = false) {
  const pid = sanitizeProfileId(profileId);
  const next = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id || '').trim();
    const provider = String(raw.provider || '').trim();
    const apiKey = plainAiProviderKey(raw.apiKey);
    if (!id || !provider || !apiKey) continue;
    next.push({
      id,
      provider,
      label: String(raw.label || '').trim().slice(0, 64),
      model: String(raw.model || '').trim().slice(0, 120),
      apiKey
    });
  }
  if (!next.length && !allowEmpty) return;
  const data = readAxisAiKeyFile();
  if (!next.length) delete data[pid];
  else data[pid] = next;
  writeAxisAiKeyFile(data);
}

function hydrateAiProvidersFromKeyFile(profileId, list, restoreMissing = true) {
  const pid = sanitizeProfileId(profileId);
  const savedRaw = readAxisAiKeyFile()[pid];
  const saved = Array.isArray(savedRaw) ? savedRaw : [];
  const byId = new Map(saved.map((p) => [String(p?.id || '').trim(), p]).filter(([id]) => id));
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id || '').trim();
    const backup = id ? byId.get(id) : null;
    let key = plainAiProviderKey(raw.apiKey);
    if (!key && backup) key = plainAiProviderKey(backup.apiKey);
    if (!key) {
      out.push(raw);
      continue;
    }
    out.push({
      ...(backup && typeof backup === 'object' ? backup : {}),
      ...raw,
      id: id || String(backup?.id || ''),
      provider: String(raw.provider || backup?.provider || '').trim(),
      label: String(raw.label || backup?.label || '').trim(),
      model: String(raw.model || backup?.model || '').trim(),
      apiKey: key
    });
  }
  if (!out.length && restoreMissing) {
    for (const backup of saved) {
      const id = String(backup?.id || '').trim();
      const apiKey = plainAiProviderKey(backup.apiKey);
      if (!id || !apiKey) continue;
      out.push({ ...backup, apiKey });
    }
  }
  return out;
}

async function openAiProvidersForTrustedUi(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') {
      out.push(entry);
      continue;
    }
    const next = { ...entry };
    let keyRaw = next.apiKey;
    if (keyRaw && typeof keyRaw === 'object' && typeof keyRaw.apiKey === 'string') keyRaw = keyRaw.apiKey;
    const keyStr = typeof keyRaw === 'string' ? keyRaw.trim() : '';
    if (keyStr && isAxisSealedSecret(keyStr)) {
      const opened = await openAxisSecret(keyStr);
      next.apiKey = opened || keyStr;
    } else if (keyStr) {
      next.apiKey = keyStr;
    } else {
      next.apiKey = '';
    }
    out.push(next);
  }
  return out;
}

async function mapShoppingKeys(layout, mapKey) {
  if (!Array.isArray(layout)) return layout;
  const out = [];
  for (const w of layout) {
    if (!w || w.type !== 'shopping' || !w.config || typeof w.config !== 'object') {
      out.push(w);
      continue;
    }
    const config = { ...w.config };
    delete config.searchApiKey;
    delete config.searchKeySet;
    const key = config.aiKey;
    if (key && typeof key === 'object' && typeof key.apiKey === 'string' && key.apiKey) {
      const next = await mapKey(key.apiKey);
      if (next !== key.apiKey) config.aiKey = { ...key, apiKey: next };
    }
    out.push({ ...w, config });
  }
  return out;
}

async function sealShoppingKeysInLayout(layout) {
  return mapShoppingKeys(layout, async (key) => {
    if (!key || isAxisSealedSecret(key)) return key;
    try {
      return await sealAxisSecret(key);
    } catch (_) {
      return key;
    }
  });
}

async function openShoppingKeysInLayout(layout) {
  return mapShoppingKeys(layout, async (key) => (key ? await openAxisSecret(key) : key));
}

async function redactSettingsSecretsForExport(raw) {
  const out =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  if (Array.isArray(out.aiProviders)) {
    out.aiProviders = await openAiProvidersForTrustedUi(out.aiProviders);
  }
  if (typeof out.groqApiKey === 'string' && out.groqApiKey) {
    out.groqApiKey = await openAxisSecret(out.groqApiKey);
  }
  if (Array.isArray(out.ntpWidgetLayout)) {
    out.ntpWidgetLayout = await openShoppingKeysInLayout(out.ntpWidgetLayout);
  }
  return out;
}

/**
 * Guest pages may only fill credentials that match the page origin.
 * The Axis shell (non-guest) may fill after an explicit UI choice.
 */
function assertVaultFillAllowedForSender(event, savedOrigin) {
  if (!isGuestWebContents(event?.sender)) return true;
  const pageOrigin = getWebContentsPageOrigin(event.sender);
  if (!pageOrigin || !savedOrigin) return false;
  try {
    const vault = ensureAxisVaultFromEvent(event);
    return typeof vault.originsMatch === 'function'
      ? vault.originsMatch(pageOrigin, savedOrigin)
      : pageOrigin === savedOrigin;
  } catch (_) {
    return false;
  }
}

ipcMain.handle('axis-vault-get-login-for-fill', async (event, id, opts) => {
  try {
    const profileId = getProfileIdFromWebContents(event?.sender);
    const login = await ensureAxisVaultFromEvent(event).getLogin(id);
    if (!isGuestWebContents(event?.sender)) {
      const graceOrigin =
        (opts && opts.pageOrigin) || login.origin || getWebContentsPageOrigin(event?.sender);
      const ok = await axisVerifyDeviceOwnerForAutofill(
        profileId,
        graceOrigin || login.origin,
        'Fill saved login'
      );
      if (!ok) return null;
    }
    if (!assertVaultFillAllowedForSender(event, login.origin)) {
      return null;
    }
    return {
      id: login.id,
      origin: login.origin,
      username: login.username,
      password: login.password,
      title: login.title
    };
  } catch (_) {
    return null;
  }
});

ipcMain.handle('axis-vault-get-card-for-fill', async (event, id, opts) => {
  try {
    if (!event?.sender || event.sender.isDestroyed()) return null;
    const isGuest = isGuestWebContents(event.sender);
    const profileId = getProfileIdFromWebContents(event.sender);
    if (!isGuest) {
      const graceOrigin =
        (opts && opts.pageOrigin) ||
        getWebContentsPageOrigin(event.sender) ||
        getWindowFromSender(event.sender)?.webContents?.getURL?.();
      const ok = await axisVerifyDeviceOwnerForAutofill(
        profileId,
        graceOrigin,
        'Fill saved card'
      );
      if (!ok) return null;
    } else {
      // Guests may only fill after autofill listed this card id for this page.
      if (!guestVaultFillSessionAllows(event.sender, id)) return null;
      const pageOrigin = getWebContentsPageOrigin(event.sender);
      if (!pageOrigin || !/^https:/i.test(pageOrigin)) return null;
    }
    const card = await ensureAxisVaultFromEvent(event).getCard(id);
    return {
      id: card.id,
      label: card.label,
      cardholder: card.cardholder,
      number: card.number,
      expMonth: card.expMonth,
      expYear: card.expYear,
      // Never auto-fill CVV into pages (type it yourself). Settings reveal uses a separate path.
      cvv: '',
      billingZip: card.billingZip
    };
  } catch (_) {
    return null;
  }
});

ipcMain.handle('axis-vault-list-cards', async (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, items: [] };
  return {
    ok: true,
    items: await ensureAxisVaultFromEvent(event).listCards()
  };
});

ipcMain.handle('axis-vault-get-card', async (event, id) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const ok = await axisVerifyDeviceOwner('View saved card');
  if (!ok) return null;
  const card = await ensureAxisVaultFromEvent(event).getCard(id);
  return {
    id: card.id,
    label: card.label,
    cardholder: card.cardholder,
    masked: card.number ? `•••• ${String(card.number).replace(/\D/g, '').slice(-4)}` : '••••',
    expMonth: card.expMonth,
    expYear: card.expYear,
    billingZip: card.billingZip
  };
});

ipcMain.handle('axis-vault-save-card', async (event, entry) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const ok = await axisVerifyDeviceOwner('Save card to vault');
  if (!ok) {
    const err = new Error('Authentication cancelled');
    err.cancelled = true;
    throw err;
  }
  return ensureAxisVaultFromEvent(event).saveCard(entry || {});
});

ipcMain.handle('axis-vault-delete-card', async (event, id) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const ok = await axisVerifyDeviceOwner('Delete saved card');
  if (!ok) return false;
  await ensureAxisVaultFromEvent(event).deleteCard(id);
  return true;
});

ipcMain.handle('axis-vault-list-addresses', (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, items: [] };
  return {
    ok: true,
    items: ensureAxisVaultFromEvent(event).listAddresses()
  };
});

ipcMain.handle('axis-vault-get-address', async (event, id) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const ok = await axisVerifyDeviceOwner('View saved address');
  if (!ok) return null;
  const addr = ensureAxisVaultFromEvent(event).getAddress(id);
  return {
    id: addr.id,
    label: addr.label,
    fullName: addr.fullName,
    organization: addr.organization,
    addressLine1: addr.addressLine1,
    addressLine2: addr.addressLine2,
    city: addr.city,
    state: addr.state,
    postalCode: addr.postalCode,
    country: addr.country,
    phone: addr.phone,
    email: addr.email,
    updatedAt: addr.updatedAt
  };
});

ipcMain.handle('axis-vault-save-address', async (event, entry) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const ok = await axisVerifyDeviceOwner('Save address to vault');
  if (!ok) {
    const err = new Error('Authentication cancelled');
    err.cancelled = true;
    throw err;
  }
  return ensureAxisVaultFromEvent(event).saveAddress(entry || {});
});

ipcMain.handle('axis-vault-delete-address', async (event, id) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const ok = await axisVerifyDeviceOwner('Delete saved address');
  if (!ok) return false;
  ensureAxisVaultFromEvent(event).deleteAddress(id);
  return true;
});

ipcMain.handle('axis-vault-get-address-for-fill', async (event, id, opts) => {
  try {
    if (!event?.sender || event.sender.isDestroyed()) return null;
    const isGuest = isGuestWebContents(event.sender);
    const profileId = getProfileIdFromWebContents(event.sender);
    if (!isGuest) {
      const graceOrigin =
        (opts && opts.pageOrigin) ||
        getWebContentsPageOrigin(event.sender) ||
        getWindowFromSender(event.sender)?.webContents?.getURL?.();
      const ok = await axisVerifyDeviceOwnerForAutofill(
        profileId,
        graceOrigin,
        'Fill saved address'
      );
      if (!ok) return null;
    } else {
      if (!guestVaultFillSessionAllows(event.sender, id)) return null;
      const pageOrigin = getWebContentsPageOrigin(event.sender);
      if (!pageOrigin || !/^https:/i.test(pageOrigin)) return null;
    }
    const addr = ensureAxisVaultFromEvent(event).getAddress(id);
    return {
      id: addr.id,
      label: addr.label,
      fullName: addr.fullName,
      organization: addr.organization,
      addressLine1: addr.addressLine1,
      addressLine2: addr.addressLine2,
      city: addr.city,
      state: addr.state,
      postalCode: addr.postalCode,
      country: addr.country,
      phone: addr.phone,
      email: addr.email,
      summary: formatAddressSummary(addr)
    };
  } catch (_) {
    return null;
  }
});

ipcMain.handle('axis-vault-should-offer-address-save', (event, payload) => ({
  offer: ensureAxisVaultFromEvent(event).shouldOfferAddressSave(payload || {})
}));

ipcMain.handle('axis-vault-should-offer-card-save', async (event, payload) => ({
  offer: await ensureAxisVaultFromEvent(event).shouldOfferCardSave(payload || {})
}));

ipcMain.handle('axis-vault-capture-login', (event, payload) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  return ensureAxisVaultFromEvent(event).captureLogin(payload || {});
});

ipcMain.handle('axis-vault-should-offer-login-save', async (event, payload) => ({
  offer: await ensureAxisVaultFromEvent(event).shouldOfferLoginSave(payload || {})
}));

function forwardVaultGuestMessageToShell(event, channel, payload) {
  if (!channel || !event.sender || event.sender.isDestroyed()) return;
  const out = { channel, payload, guestWebContentsId: event.sender.id };
  try {
    const host = event.sender.hostWebContents;
    if (host && !host.isDestroyed()) {
      host.send('axis-vault-guest-ipc', out);
      return;
    }
  } catch (_) {}
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && !focused.isDestroyed()) {
    focused.webContents.send('axis-vault-guest-ipc', out);
    return;
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('axis-vault-guest-ipc', out);
      break;
    }
  }
}

async function vaultAutofillCandidates(profileId, payload, pageOriginOverride = null) {
  const pid = sanitizeProfileId(profileId);
  const v = ensureAxisVaultForProfile(pid);
  const status = await vaultStatusPayload(pid);
  if (status.autofillEnabled === false) {
    return { ok: true, kind: 'login', items: [] };
  }
  const kind =
    payload && payload.kind === 'card'
      ? 'card'
      : payload && payload.kind === 'address'
        ? 'address'
        : 'login';
  // Cards and addresses are not site-scoped - don't require a page origin.
  if (kind === 'card') {
    const cards = (await v.matchCards()).map((c) => ({
      id: c.id,
      label: c.label || '',
      masked: c.masked,
      brand: /^4/.test(String(c.number || '').replace(/\D/g, ''))
        ? 'visa'
        : /^(5[1-5]|2(2[2-9]|[3-6]|7[01]|720))/.test(
              String(c.number || '').replace(/\D/g, '')
            )
          ? 'mastercard'
          : /^3[47]/.test(String(c.number || '').replace(/\D/g, ''))
            ? 'amex'
            : 'card'
      // number/cvv/cardholder/exp/billingZip omitted — fetch via get-card-for-fill on choose
    }));
    return { ok: true, kind: 'card', items: cards };
  }
  if (kind === 'address') {
    // Candidates are picker-only: city/region/postal — full address via get-address-for-fill.
    const addresses = v.matchAddresses().map((a) => ({
      id: a.id,
      label: a.label || '',
      summary: formatAddressCandidateSummary(a)
    }));
    return { ok: true, kind: 'address', items: addresses };
  }
  let origin =
    (pageOriginOverride && v.normalizeVaultOrigin(pageOriginOverride)) ||
    v.normalizeVaultOrigin(payload && payload.origin);
  if (!origin && payload && payload.pageUrl) {
    origin = v.normalizeVaultOrigin(payload.pageUrl);
  }
  if (!origin) return { ok: true, kind: 'login', items: [] };
  const logins = (await v.matchLogins(origin, payload && payload.usernameHint, payload && payload.pageUrl)).map((e) => ({
      id: e.id,
      // Keep the *saved* origin so the shell can re-check site match (never rewrite to page).
      origin: e.origin || origin,
      username: e.username,
      title: e.title,
      passwordHint: typeof v.passwordHint === 'function' ? v.passwordHint(e.password) : ''
      // password intentionally omitted - fetch via get-login-for-fill on choose
    }));
  return { ok: true, kind: 'login', items: logins };
}

/** Guest preload: autofill menu data (invoke - reliable in webview). */
ipcMain.handle('axis-vault-autofill-query', async (event, payload) => {
  // Prefer the real guest URL so a page cannot spoof another site's saved logins.
  const pageOrigin = isGuestWebContents(event.sender)
    ? getWebContentsPageOrigin(event.sender)
    : null;
  const res = await vaultAutofillCandidates(
    getProfileIdFromWebContents(event.sender),
    payload,
    pageOrigin
  );
  if (isGuestWebContents(event.sender) && res && Array.isArray(res.items)) {
    markGuestVaultFillSession(
      event.sender,
      res.items.map((item) => item && item.id).filter((id) => id != null)
    );
  }
  return res;
});

/** Guest preload → shell (invoke - reliable in sandboxed guests). */
ipcMain.handle('axis-vault-report-credentials', (event, payload) => {
  if (!payload || typeof payload !== 'object') return false;
  forwardVaultGuestMessageToShell(event, 'axis-vault-save-offer', payload);
  return true;
});

/** Guest preload → shell: show autofill menu (invoke; sendToHost backup). */
ipcMain.handle('axis-vault-autofill-present', async (event, payload) => {
  if (!payload || typeof payload !== 'object') return false;
  if (isGuestWebContents(event.sender)) {
    const pageOrigin = getWebContentsPageOrigin(event.sender);
    const res = await vaultAutofillCandidates(
      getProfileIdFromWebContents(event.sender),
      payload,
      pageOrigin
    );
    markGuestVaultFillSession(
      event.sender,
      (res && Array.isArray(res.items) ? res.items : [])
        .map((item) => item && item.id)
        .filter((id) => id != null)
    );
  }
  forwardVaultGuestMessageToShell(event, 'axis-vault-autofill-request', payload);
  return true;
});

/** Guest `<webview>` → shell: vault save/autofill (sendToHost backup). */
ipcMain.on('axis-vault-guest-ipc', (event, msg) => {
  const data = msg && typeof msg === 'object' ? msg : {};
  const { channel, payload } = data;
  forwardVaultGuestMessageToShell(event, channel, payload);
});

ipcMain.handle('axis-vault-fill-candidates', async (event, payload) => {
  if (!assertTrustedAxisIpcOrNull(event)) {
    return { ok: true, logins: [], cards: [], addresses: [] };
  }
  const res = await vaultAutofillCandidates(getProfileIdForEvent(event), payload || {});
  if (!res.ok) return { ok: true, logins: [], cards: [], addresses: [] };
  if (res.kind === 'card') {
    return { ok: true, logins: [], cards: res.items, addresses: [] };
  }
  if (res.kind === 'address') {
    return { ok: true, logins: [], cards: [], addresses: res.items };
  }
  return { ok: true, logins: res.items, cards: [], addresses: [] };
});

// IPC handlers
ipcMain.handle('open-settings-window', (event, tab) => {
  openSettingsWindow(tab || null, getProfileIdForEvent(event));
  return true;
});

ipcMain.handle('axis-close-settings-window', (event) => {
  const win = getWindowFromSender(event?.sender);
  if (win && win.__axisIsSettingsWindow && !win.isDestroyed()) {
    win.close();
  }
  return true;
});

/** Close this browser window only (used by Cmd+W when no website tab is open). */
ipcMain.handle('close-browser-window', (event) => {
  const win = getWindowFromSender(event?.sender) || BrowserWindow.getFocusedWindow() || getActiveAxisWindow();
  if (!win || win.isDestroyed()) return false;
  if (win.__axisIsSettingsWindow) {
    win.close();
    return true;
  }
  win.close();
  return true;
});

const AXIS_SETTINGS_SECTION_IDS = new Set([
  'customization',
  'tabbar',
  'ai',
  'history',
  'shortcuts',
  'gestures',
  'permissions',
  'cookies',
  'memory',
  'extensions',
  'profiles',
  'vault',
  'screentime',
  'incognito',
  'about'
]);

const AXIS_INCOGNITO_WRITABLE_SETTINGS = new Set([
  'adBlockerEnabled',
  'blockTrackers',
  'blockAds',
  'javascriptEnabled',
  'linkPreview',
  'navGestureEnabled',
  'navGestureSensitivity',
  'navPinchZoomEnabled',
  'profileSwipeEnabled',
  'searchEngine',
  'httpsOnlyMode',
  'alwaysShowFullUrl',
  'urlBarStyle',
  'pageFill',
  'showTabBarTidy',
  'showTabBarClear',
  'sleepTabsEnabled',
  'sleepTabsMinutes',
  'sleepTabsUnit',
  'sleepTabsExceptions',
  'uiTheme',
  'theme',
  'accentColor',
  'themeColor',
  'gradientEnabled',
  'gradientColor',
  'gradientDirection',
  'transparentSites',
  'siteThemeColor',
  'windowChromeLight',
  'sidebarZoom',
  'tabBarLayout',
  'speechEnabled',
  'speechRate',
  'speechPitch',
  'speechVoice',
  'ambientAudioEnabled',
  'ambientMuteWhenTabAudio',
  'ambientAudioPreset',
  'ambientAudioVolume',
  'ntpWelcomeEnabled',
  'ntpWelcomeGreeting',
  'ntpGreetingName',
  'ntpAiSearchEnabled',
  'ntpShowSettingsShortcut',
  'ntpWidgetsEnabled',
  'ntpWidgetBackgrounds',
  'ntpShowWidgetsEditButton',
  'ntpWidgetLayout',
  'aiFeaturesEnabled',
  'aiProviders',
  'activeAiProviderId',
  'uiLanguage',
  'uiFont'
]);

function sanitizeSettingsSectionId(section) {
  if (section == null || typeof section !== 'string') return null;
  const id = section.replace(/^#/, '').trim();
  return AXIS_SETTINGS_SECTION_IDS.has(id) ? id : null;
}

function getWindowFromSender(webContents) {
  if (!webContents || webContents.isDestroyed()) return null;
  const direct = BrowserWindow.fromWebContents(webContents);
  if (direct && !direct.isDestroyed()) return direct;
  try {
    const host = webContents.hostWebContents;
    if (host && !host.isDestroyed()) {
      const hostWin = BrowserWindow.fromWebContents(host);
      if (hostWin && !hostWin.isDestroyed()) return hostWin;
    }
  } catch (_) {}
  return null;
}

function getProfileIdForEvent(event) {
  const sender = event?.sender;
  // In-window profile switching updates `win.__axisProfileId` but the shell keeps the
  // default `persist:main` session - always prefer the window's active profile first.
  const win = getWindowFromSender(sender);
  if (win && !win.isDestroyed() && win.__axisIsIncognito === true) {
    return 'incognito';
  }
  if (win && !win.isDestroyed()) {
    const editingId = getSettingsEditingProfileIdForWindow(win);
    if (editingId && sender && !sender.isDestroyed() && isSettingsGuestWebContents(sender)) {
      return editingId;
    }
    if (win.__axisProfileId) {
      return sanitizeProfileId(win.__axisProfileId);
    }
  }
  if (sender && !sender.isDestroyed()) {
    try {
      const part =
        sender.session && typeof sender.session.getPartition === 'function'
          ? sender.session.getPartition()
          : '';
      if (part && part !== 'incognito') {
        return getProfileIdFromSession(sender.session);
      }
    } catch (_) {}
  }
  return AXIS_DEFAULT_PROFILE_ID;
}

function getSettingsStoreForEvent(event) {
  return getProfileStore(getProfileIdForEvent(event));
}

ipcMain.handle('get-settings-tab-load-url', (event, section) => {
  const win = getWindowFromSender(event?.sender);
  if (win && !win.isDestroyed() && !win.__axisIsSettingsWindow) {
    win.__axisSettingsUiActive = true;
  }
  const filePath = path.join(__dirname, 'settings.html');
  const u = pathToFileURL(filePath);
  u.searchParams.set('embedded', '1');
  u.searchParams.set('profile', getProfileIdForEvent(event));
  const safeSection = sanitizeSettingsSectionId(section);
  if (safeSection) {
    u.hash = safeSection;
  }
  return u.href;
});

ipcMain.handle('get-settings-webview-preload-path', () =>
  path.join(__dirname, 'webview-preload-settings.js')
);

ipcMain.handle('set-window-title', (event, title) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) {
    const safeTitle = (title && typeof title === 'string' && title.trim().length > 0)
      ? title.trim()
      : 'Axis Browser';
    win.setTitle(safeTitle);
  }
  return true;
});

ipcMain.on('settings-updated', (event) => {
  broadcastSettingsUpdated(getProfileIdForEvent(event));
});

ipcMain.handle('print-page', (event, webContentsId) => {
  const { webContents } = require('electron');
  const guest = webContents.fromId(webContentsId);
  if (!guest || guest.isDestroyed()) return false;
  try {
    const url = guest.getURL();
    if (!url || url === 'about:blank') return false;
    guest.print({ silent: false, printBackground: true });
    return true;
  } catch (_) {
    return false;
  }
});

ipcMain.handle('open-url-in-browser', (event, url) => {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || !isSafeHttpUrl(trimmed)) return false;

  const sendToBrowserWindow = (win) => {
    if (!win || win.isDestroyed()) return false;
    try {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send('open-url-in-browser', trimmed);
      return true;
    } catch (_) {
      return false;
    }
  };

  const senderWin = getWindowFromSender(event.sender);
  // Settings (and other non-shell) windows have no tabs - never send the URL there.
  if (senderWin && !senderWin.isDestroyed() && !senderWin.__axisIsSettingsWindow) {
    try {
      const pageUrl = senderWin.webContents.getURL() || '';
      if (pageUrl.includes('index.html') && sendToBrowserWindow(senderWin)) {
        return true;
      }
    } catch (_) {}
  }

  const profileId = getProfileIdForEvent(event);
  const all = BrowserWindow.getAllWindows().filter(
    (w) => w && !w.isDestroyed() && !w.__axisIsSettingsWindow
  );
  if (profileId === 'incognito') {
    const incogWin =
      (senderWin && senderWin.__axisIsIncognito === true && senderWin) ||
      all.find((w) => w.__axisIsIncognito === true);
    if (sendToBrowserWindow(incogWin)) {
      return true;
    }
    createIncognitoWindow(trimmed);
    return true;
  }

  const safeProfileId = sanitizeProfileId(profileId || AXIS_DEFAULT_PROFILE_ID);
  const sameProfile = all.find(
    (w) =>
      w.__axisIsIncognito !== true &&
      sanitizeProfileId(w.__axisProfileId || AXIS_DEFAULT_PROFILE_ID) === safeProfileId
  );
  const anyBrowser = all.find((w) => w.__axisIsIncognito !== true) || all[0];
  if (sendToBrowserWindow(sameProfile || anyBrowser || mainWindow)) {
    return true;
  }
  openUrlInAxisBrowser(trimmed);
  return true;
});

function getIncognitoSettingsDefaults() {
  return {
    uiTheme: 'dark',
    theme: 'dark',
    accentColor: '#555',
    adBlockerEnabled: true,
    adBlockerSiteExceptions: {},
    blockTrackers: true,
    blockAds: true,
    javascriptEnabled: true,
    transparentSites: false,
    siteThemeColor: false,
    linkPreview: true,
    navGestureEnabled: true,
    navGestureSensitivity: 100,
    navPinchZoomEnabled: true,
    profileSwipeEnabled: true,
    vaultAutofillEnabled: false,
    windowChromeLight: 50,
    sidebarZoom: 100,
    gradientEnabled: false,
    gradientColor: '#2a2a2a',
    themeColor: '#1a1a1a',
    themeScheduleEnabled: false,
    themeSchedule: [],
    searchEngine: 'google',
    httpsOnlyMode: false,
    alwaysShowFullUrl: false,
    urlBarStyle: 'standard',
    pageFill: false,
    showTabBarTidy: false,
    showTabBarClear: true,
    sleepTabsEnabled: true,
    sleepTabsMinutes: 10,
    sleepTabsUnit: 'minutes',
    sleepTabsExceptions: [],
    speechEnabled: true,
    speechRate: 1,
    speechPitch: 1,
    ntpWelcomeEnabled: true,
    ntpWelcomeGreeting: true,
    ntpGreetingName: 'User',
    ntpAiSearchEnabled: true,
    ntpShowSettingsShortcut: true,
    ntpWidgetsEnabled: false,
    ntpWidgetBackgrounds: true,
    ntpShowWidgetsEditButton: true,
    ntpWidgetLayout: null,
    ambientAudioEnabled: false,
    ambientMuteWhenTabAudio: true,
    ambientAudioPreset: 'rain',
    ambientAudioVolume: 48,
    aiFeaturesEnabled: false,
    aiProviders: [],
    activeAiProviderId: null,
    uiLanguage: (() => {
      try {
        return AxisI18n.sanitizeLocale(app.getLocale()) || 'en';
      } catch (_) {
        return 'en';
      }
    })(),
    uiFont: 'default'
  };
}

function getIncognitoSettingsExport(store) {
  const s = store || ensureIncognitoProfileStore();
  const out = { ...getIncognitoSettingsDefaults() };
  for (const key of Object.keys(out)) {
    const val = s.get(key);
    if (val !== undefined) out[key] = val;
  }
  for (const key of AXIS_INCOGNITO_WRITABLE_SETTINGS) {
    const val = s.get(key);
    if (val !== undefined) out[key] = val;
  }
  delete out.sitePermissionOverrides;
  return out;
}

function ensureIncognitoProfileStore() {
  const store = getProfileStore('incognito');
  if (!store.get('__incognitoSeeded', false)) {
    const defaults = getIncognitoSettingsDefaults();
    for (const [key, value] of Object.entries(defaults)) {
      if (store.get(key) === undefined) store.set(key, value);
    }
    store.set('__incognitoSeeded', true);
    store.set('__incognitoChromeV2', true);
  } else if (!store.get('__incognitoChromeV2', false)) {
    const defaults = getIncognitoSettingsDefaults();
    for (const [key, value] of Object.entries(defaults)) {
      if (store.get(key) === undefined) store.set(key, value);
    }
    if (store.get('windowChromeLight') === 0) store.set('windowChromeLight', defaults.windowChromeLight);
    if (store.get('themeColor') === '#000000') store.set('themeColor', defaults.themeColor);
    if (store.get('gradientColor') === '#111111') store.set('gradientColor', defaults.gradientColor);
    store.set('__incognitoChromeV2', true);
  }
  return store;
}

function syncAdBlockerForIncognitoSession() {
  try {
    const sess = session.fromPartition('incognito');
    const key = getAxisSessionKey(sess);
    if (key) axisAdblockSessionToProfile.set(key, 'incognito');
    const enabled = ensureIncognitoProfileStore().get('adBlockerEnabled', true) !== false;
    void applyAxisAdBlockerToSession(sess, enabled);
  } catch (_) {}
}

ipcMain.handle('axis-get-ai-chat-credentials', async (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  await axisEncryptionReady();
  const s = getSettingsStoreForEvent(event);
  const raw = s.get('aiProviders', []);
  const list = Array.isArray(raw) ? raw : [];
  const opened = await openAiProvidersForTrustedUi(list);
  const pid = getProfileIdForEvent(event);
  const aiProviders = hydrateAiProvidersFromKeyFile(pid, opened);
  if (aiProviders.some((p) => plainAiProviderKey(p?.apiKey))) {
    rememberAiProviders(pid, aiProviders);
  }
  return {
    aiProviders,
    activeAiProviderId: s.get('activeAiProviderId', null) || null
  };
});

ipcMain.handle('get-settings', async (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return {};
  await axisEncryptionReady();
  const pid = getProfileIdForEvent(event);
  if (pid === 'incognito') {
    return redactSettingsSecretsForExport(
      mergeGlobalSettingsIntoProfileSettings(
        getIncognitoSettingsExport(ensureIncognitoProfileStore())
      )
    );
  }
  const s = getSettingsStoreForEvent(event);
  const raw =
    s && typeof s.store === 'object' && s.store && !Array.isArray(s.store) ? { ...s.store } : {};
  const merged = mergeGlobalSettingsIntoProfileSettings(raw);
  // Migrate plaintext AI keys to OS-sealed storage when possible.
  try {
    if (Array.isArray(merged.aiProviders) && merged.aiProviders.some((p) => p?.apiKey && !isAxisSealedSecret(p.apiKey))) {
      const sealed = await sealAiProvidersForDisk(merged.aiProviders);
      s.set('aiProviders', sealed);
      merged.aiProviders = sealed;
    }
    if (typeof merged.groqApiKey === 'string' && merged.groqApiKey && !isAxisSealedSecret(merged.groqApiKey)) {
      try {
        const sealedKey = await sealAxisSecret(merged.groqApiKey);
        s.set('groqApiKey', sealedKey);
        merged.groqApiKey = sealedKey;
      } catch (_) {}
    }
  } catch (_) {}
  const exported = await redactSettingsSecretsForExport(merged);
  if (pid !== 'incognito') {
    exported.aiProviders = hydrateAiProvidersFromKeyFile(pid, exported.aiProviders);
    if (Array.isArray(exported.aiProviders) && exported.aiProviders.some((p) => plainAiProviderKey(p?.apiKey))) {
      rememberAiProviders(pid, exported.aiProviders);
    }
  }
  return exported;
});

ipcMain.handle('get-settings-editing-context', (event) => {
  return getSettingsEditingContextPayload(event);
});

ipcMain.on('axis-settings-profile-bootstrap', (event) => {
  event.returnValue = getSettingsEditingContextPayload(event);
});

function getSettingsEditingContextPayload(event) {
  const profileId = getProfileIdForEvent(event);
  const win = getWindowFromSender(event?.sender);
  return {
    profileId,
    profiles: listAxisProfiles().map((p) => ({
      id: p.id,
      name: p.name,
      icon: p.icon
    })),
    incognitoProfile: { id: 'incognito', name: 'Incognito', icon: 'mask' },
    fromIncognitoWindow: !!(win && !win.isDestroyed() && win.__axisIsIncognito === true)
  };
}

ipcMain.handle('set-settings-editing-profile', (event, profileId) => {
  const win = getWindowFromSender(event?.sender);
  if (!win || win.isDestroyed()) return { ok: false, error: 'No window' };
  const id = setSettingsEditingProfileOnWindow(win, profileId);
  if (!id) return { ok: false, error: 'Profile not found' };
  const meta =
    id === 'incognito'
      ? { id: 'incognito', name: 'Incognito', icon: 'mask' }
      : listAxisProfiles().find((p) => p.id === id);
  try {
    createMenu(id);
  } catch (err) {
    console.error('createMenu after set-settings-editing-profile failed', err);
  }
  return { ok: true, profileId: id, profileName: meta?.name || id };
});

ipcMain.handle('set-settings-ui-active', (event, active) => {
  const win = getWindowFromSender(event?.sender);
  if (!win || win.isDestroyed()) return false;
  win.__axisSettingsUiActive = !!active;
  try {
    if (active) {
      const id =
        getSettingsEditingProfileIdForWindow(win) ||
        getProfileIdForEvent(event) ||
        win.__axisProfileId;
      createMenu(id);
    } else {
      createMenu(win.__axisProfileId || getActiveProfileId());
    }
  } catch (_) {}
  return true;
});

ipcMain.on('axis-get-sidebar-position', (event) => {
  event.returnValue = getGlobalSidebarPosition();
});

ipcMain.on('axis-get-ui-language', (event) => {
  try {
    const pid = getProfileIdFromWebContents(event.sender);
    event.returnValue = resolveUiLanguageForProfile(pid);
  } catch (_) {
    event.returnValue = 'en';
  }
});

ipcMain.on('axis-get-tab-bar-layout', (event) => {
  event.returnValue = getGlobalTabBarLayout();
});

/** Sync payload for `settings.html` first paint - `uiTheme` from the store only, never the OS. */
ipcMain.on('axis-settings-window-bootstrap', (event) => {
  try {
    const s = getSettingsStoreForEvent(event);
    const stored = s.get('uiTheme', 'dark');
    const uiTheme =
      stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'dark';
    const effectiveUiTheme =
      uiTheme === 'system'
        ? getSystemUiThemePreference()
        : uiTheme === 'light'
          ? 'light'
          : 'dark';
    const wclRaw = Number(s.get('windowChromeLight', 50));
    const windowChromeLight = Number.isFinite(wclRaw)
      ? Math.max(0, Math.min(100, wclRaw))
      : 50;
    const merged = mergeGlobalSettingsIntoProfileSettings(s.store || {});
    event.returnValue = {
      uiTheme,
      effectiveUiTheme,
      windowChromeLight,
      uiLanguage: merged.uiLanguage || 'en',
      uiFont: merged.uiFont || 'default',
      settings: merged
    };
  } catch (_) {
    event.returnValue = {
      uiTheme: 'dark',
      effectiveUiTheme: 'dark',
      windowChromeLight: 50,
      uiLanguage: 'en',
      uiFont: 'default',
      settings: {}
    };
  }
});

ipcMain.handle('get-system-ui-theme', () => getSystemUiThemePreference());

ipcMain.handle('get-site-permission-overrides', (event) => {
  if (getProfileIdForEvent(event) === 'incognito') return {};
  const s = getSettingsStoreForEvent(event);
  return s.get('sitePermissionOverrides', {});
});

ipcMain.handle('set-site-permission-overrides', (event, obj) => {
  const pid = getProfileIdForEvent(event);
  if (pid === 'incognito') return {};
  const s = getSettingsStoreForEvent(event);
  const cleaned = cleanSitePermissionOverrides(obj);
  s.set('sitePermissionOverrides', cleaned);
  broadcastSettingsUpdated(pid);
  return cleaned;
});

function cookieDomainKey(domain) {
  return String(domain || '')
    .trim()
    .toLowerCase()
    .replace(/^\./, '');
}

function cookieMatchesDomain(cookieDomain, siteDomain) {
  const cd = cookieDomainKey(cookieDomain);
  const sd = cookieDomainKey(siteDomain);
  if (!cd || !sd) return false;
  return cd === sd || cd.endsWith(`.${sd}`) || sd.endsWith(`.${cd}`);
}

function cookieRemovalUrl(cookie) {
  const host = cookieDomainKey(cookie.domain);
  const path = cookie.path || '/';
  const scheme = cookie.secure ? 'https' : 'http';
  return `${scheme}://${host}${path.startsWith('/') ? path : `/${path}`}`;
}

async function listProfileCookieSites(profileId) {
  const pid = sanitizeProfileId(profileId);
  if (!pid || pid === 'incognito') return [];
  const sess = getAxisExtensionSession(pid);
  const cookies = await sess.cookies.get({});
  const map = new Map();
  for (const c of cookies) {
    const dom = cookieDomainKey(c.domain);
    if (!dom) continue;
    map.set(dom, (map.get(dom) || 0) + 1);
  }
  return Array.from(map.entries())
    .map(([domain, count]) => ({ domain, count }))
    .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))
    .slice(0, 400);
}

function serializeProfileCookie(c) {
  if (!c || typeof c.name !== 'string') return null;
  const exp = Number(c.expirationDate);
  return {
    name: c.name,
    value: typeof c.value === 'string' ? c.value : '',
    domain: c.domain || '',
    path: c.path || '/',
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
    sameSite: c.sameSite || 'unspecified',
    session: !exp || exp <= 0,
    expirationDate: exp > 0 ? exp : null,
  };
}

async function listProfileCookiesForDomain(profileId, domain) {
  const pid = sanitizeProfileId(profileId);
  if (!pid || pid === 'incognito') return [];
  const sess = getAxisExtensionSession(pid);
  const target = cookieDomainKey(domain);
  if (!target) return [];
  const cookies = await sess.cookies.get({});
  return cookies
    .filter((c) => cookieMatchesDomain(c.domain, target))
    .map(serializeProfileCookie)
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

async function clearProfileCookiesForDomain(profileId, domain) {
  const pid = sanitizeProfileId(profileId);
  if (!pid || pid === 'incognito') return { removed: 0 };
  const sess = getAxisExtensionSession(pid);
  const target = cookieDomainKey(domain);
  if (!target) return { removed: 0 };
  const cookies = await sess.cookies.get({});
  let removed = 0;
  for (const c of cookies) {
    if (!cookieMatchesDomain(c.domain, target)) continue;
    try {
      await sess.cookies.remove(cookieRemovalUrl(c), c.name);
      removed += 1;
    } catch (_) {}
  }
  return { removed };
}

ipcMain.handle('get-profile-cookie-sites', async (event) => {
  const pid = getProfileIdForEvent(event);
  if (pid === 'incognito') return [];
  try {
    return await listProfileCookieSites(pid);
  } catch (_) {
    return [];
  }
});

ipcMain.handle('get-profile-cookies-for-domain', async (event, domain) => {
  const pid = getProfileIdForEvent(event);
  if (pid === 'incognito') return [];
  try {
    return await listProfileCookiesForDomain(pid, domain);
  } catch (_) {
    return [];
  }
});

ipcMain.handle('clear-profile-cookies-for-domain', async (event, domain) => {
  const pid = getProfileIdForEvent(event);
  if (pid === 'incognito') return { removed: 0 };
  try {
    return await clearProfileCookiesForDomain(pid, domain);
  } catch (_) {
    return { removed: 0 };
  }
});

ipcMain.handle('clear-profile-cookies-all', async (event) => {
  const pid = getProfileIdForEvent(event);
  if (pid === 'incognito') return { ok: false };
  try {
    const sess = getAxisExtensionSession(pid);
    await sess.clearStorageData({ storages: ['cookies'] });
    return { ok: true };
  } catch (_) {
    return { ok: false };
  }
});

ipcMain.on('axis-site-permission-response', (_event, payload) => {
  const requestId = payload && typeof payload.requestId === 'string' ? payload.requestId : '';
  const pending = requestId ? pendingSitePermissionPrompts.get(requestId) : null;
  if (!pending) return;
  pending.finish(payload && payload.allowed === true);
});

function normalizeFavoritesStoreList(items) {
  if (!Array.isArray(items)) return [];
  return items
    .map((fav, order) => {
      const url = typeof fav?.url === 'string' ? fav.url.trim() : '';
      if (!url) return null;
      return {
        id: typeof fav?.id === 'string' && fav.id.trim() ? fav.id.trim() : `fav-${Date.now()}-${order}`,
        url,
        title:
          typeof fav?.title === 'string' && fav.title.trim() ? fav.title.trim().slice(0, 200) : 'Favorite',
        favicon: fav?.favicon || null,
        customIcon: fav?.customIcon || null,
        customIconType: fav?.customIconType || null,
        order: typeof fav?.order === 'number' ? fav.order : order
      };
    })
    .filter(Boolean);
}

ipcMain.handle('get-favorites', (event, profileId) => {
  if (!assertTrustedAxisIpcOrNull(event)) return [];
  const pid = sanitizeProfileId(profileId || AXIS_DEFAULT_PROFILE_ID);
  const raw = getProfileStore(pid).get('favorites', []);
  return Array.isArray(raw) ? raw : [];
});

ipcMain.handle('set-favorites', (event, items, profileId) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, error: 'IPC denied' };
  const pid = sanitizeProfileId(profileId);
  if (!profileId) return { ok: false, error: 'profileId required' };
  getProfileStore(pid).set('favorites', normalizeFavoritesStoreList(items));
  broadcastSettingsUpdated(pid);
  return { ok: true };
});

/** Write outgoing profile sidebar data to an explicit store (safe while the window profile is changing). */
function persistOutgoingProfileStore(profileId, captured) {
  const pid = sanitizeProfileId(profileId);
  if (!captured) return { ok: false, error: 'payload required' };
  const store = getProfileStore(pid);
  const {
    sessionPayload,
    pinnedTabs,
    tabGroups,
    unpinnedTabs,
    favoritesPayload,
    pinnedSidebarOrder
  } = captured;
  const existingPinned = store.get('pinnedTabs');
  const existingGroups = store.get('tabGroups');
  const existingUnpinned = store.get('unpinnedTabs');
  const existingFavorites = store.get('favorites');
  const hadSidebarData =
    (Array.isArray(existingPinned) && existingPinned.length > 0) ||
    (Array.isArray(existingGroups) && existingGroups.length > 0) ||
    (Array.isArray(existingUnpinned) && existingUnpinned.length > 0) ||
    (Array.isArray(existingFavorites) && existingFavorites.length > 0);
  const incomingPinned = Array.isArray(pinnedTabs) ? pinnedTabs.length : null;
  const incomingGroups = Array.isArray(tabGroups) ? tabGroups.length : null;
  const incomingUnpinned = Array.isArray(unpinnedTabs) ? unpinnedTabs.length : null;
  const incomingFavorites = Array.isArray(favoritesPayload) ? favoritesPayload.length : null;
  const incomingEmpty =
    (incomingPinned === 0 || incomingPinned == null) &&
    (incomingGroups === 0 || incomingGroups == null) &&
    (incomingUnpinned === 0 || incomingUnpinned == null) &&
    (incomingFavorites === 0 || incomingFavorites == null);
  if (hadSidebarData && incomingEmpty) {
    console.warn('persist-outgoing-profile: refusing empty overwrite for profile', pid);
    return { ok: false, error: 'refusing empty overwrite' };
  }
  const patch = {};
  if (sessionPayload && !sessionPayload.incognito) {
    if (sessionPayload.tabGroups != null) patch.tabGroups = sessionPayload.tabGroups;
    if (sessionPayload.pinnedTabs != null) patch.pinnedTabs = sessionPayload.pinnedTabs;
    if (sessionPayload.unpinnedTabs != null) patch.unpinnedTabs = sessionPayload.unpinnedTabs;
    if (sessionPayload.pinnedSidebarOrder != null) {
      patch.pinnedSidebarOrder = sessionPayload.pinnedSidebarOrder;
    }
    if (sessionPayload.clearUnpinnedRecovery === true) patch.unpinnedTabsRecovery = [];
  }
  if (pinnedTabs != null) patch.pinnedTabs = pinnedTabs;
  if (tabGroups != null) patch.tabGroups = tabGroups;
  if (unpinnedTabs != null) patch.unpinnedTabs = unpinnedTabs;
  if (pinnedSidebarOrder != null) patch.pinnedSidebarOrder = pinnedSidebarOrder;
  if (favoritesPayload != null) {
    patch.favorites = normalizeFavoritesStoreList(favoritesPayload);
  }
  if (Object.keys(patch).length) store.set(patch);
  /* Do not broadcast settings-updated here: the window is mid profile-switch and still
     reports the outgoing profile id, which can race and reload partial sidebar state. */
  return { ok: true };
}

ipcMain.handle('persist-outgoing-profile', (event, profileId, captured) => {
  try {
    if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, error: 'IPC denied' };
    return persistOutgoingProfileStore(profileId, captured);
  } catch (e) {
    console.error('persist-outgoing-profile failed:', e);
    return { ok: false, error: String(e?.message || e) };
  }
});

const axisFrozenGuestIds = new Set();
/** Guests with background throttling / 0×0 surface (not asleep). */
const axisParkedGuestIds = new Set();
/** Tabs marked asleep in the shell but with no live guest (hibernated for memory). */
let axisAsleepGuestSnapshot = [];

ipcMain.handle('axis-sync-sleep-tabs', (event, payload) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const list = Array.isArray(payload && payload.tabs) ? payload.tabs : [];
  axisAsleepGuestSnapshot = list
    .map((t) => ({
      title: String(t?.title || t?.host || 'Tab'),
      host: String(t?.host || ''),
      url: String(t?.url || ''),
      hibernated: !!t?.hibernated
    }))
    .filter((t) => t.url && !t.url.startsWith('devtools:'));
  return true;
});

ipcMain.handle('axis-refresh-shell-tint', async (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const host = getWindowFromSender(event.sender);
  if (!host || host.isDestroyed()) return false;
  scheduleAxisVibrancy(host);
  return true;
});

ipcMain.handle('axis-capture-guest', async (event, payload) => {
  if (!assertTrustedAxisIpcOrNull(event)) return '';
  const host = getWindowFromSender(event.sender);
  if (!host || host.isDestroyed()) return '';
  const id = Number(payload && payload.webContentsId) || 0;
  if (!id) return '';
  const { webContents } = require('electron');
  const guest = webContents.fromId(id);
  if (!guest || guest.isDestroyed()) return '';
  const embedder = guest.hostWebContents;
  if (!embedder || embedder.isDestroyed() || embedder.id !== host.webContents.id) return '';
  try {
    const image = await guest.capturePage();
    if (!image || image.isEmpty()) return '';
    const size = image.getSize();
    const maxW = 1100;
    const scaled = size.width > maxW ? image.resize({ width: maxW }) : image;
    return `data:image/jpeg;base64,${scaled.toJPEG(62).toString('base64')}`;
  } catch (_) {
    return '';
  }
});

ipcMain.handle('axis-set-guest-background', async (event, payload) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const host = getWindowFromSender(event.sender);
  if (!host || host.isDestroyed()) return false;
  const id = Number(payload && payload.webContentsId) || 0;
  const color = String((payload && payload.color) || '');
  if (!id || !/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(color)) return false;
  const { webContents } = require('electron');
  const guest = webContents.fromId(id);
  if (!guest || guest.isDestroyed()) return false;
  const embedder = guest.hostWebContents;
  if (!embedder || embedder.isDestroyed() || embedder.id !== host.webContents.id) return false;
  try {
    guest.backgroundColor = color;
    return true;
  } catch (_) {
    return false;
  }
});

ipcMain.handle('axis-discard-guest', async (event, payload) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const host = getWindowFromSender(event.sender);
  if (!host || host.isDestroyed()) return false;
  const id = Number(payload && payload.webContentsId) || 0;
  if (!id) return false;
  const { webContents } = require('electron');
  const guest = webContents.fromId(id);
  if (!guest || guest.isDestroyed()) return false;
  const embedder = guest.hostWebContents;
  if (!embedder || embedder.isDestroyed() || embedder.id !== host.webContents.id) return false;
  try {
    await guest.close();
    return true;
  } catch (_) {
    return false;
  }
});

function axisActiveFrameRate() {
  return process.platform === 'darwin' ? 120 : 60;
}

function axisGuestOwnedByHost(event, webContentsId) {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const host = getWindowFromSender(event.sender);
  if (!host || host.isDestroyed()) return null;
  const id = Number(webContentsId) || 0;
  if (!id) return null;
  const { webContents } = require('electron');
  const guest = webContents.fromId(id);
  if (!guest || guest.isDestroyed()) return null;
  const embedder = guest.hostWebContents;
  if (!embedder || embedder.isDestroyed() || embedder.id !== host.webContents.id) return null;
  return { host, guest };
}

/** Drop or restore a hidden guest's compositor surface without unloading the page. */
function applyGuestPresence(host, guest, parked, frame) {
  try { guest.setBackgroundThrottling(!!parked); } catch (_) {}
  try {
    if (typeof guest.setFrameRate === 'function') {
      guest.setFrameRate(parked ? 1 : axisActiveFrameRate());
    }
  } catch (_) {}
  try {
    if (parked) axisParkedGuestIds.add(guest.id);
    else axisParkedGuestIds.delete(guest.id);
  } catch (_) {}
  const view = findGuestView(host, guest.id);
  if (parked) {
    if (view) {
      try { view.setBounds({ x: 0, y: 0, width: 0, height: 0 }); } catch (_) {}
    }
    return true;
  }
  if (view && frame && Number(frame.width) >= 40 && Number(frame.height) >= 40) {
    try {
      view.setBounds({
        x: Math.round(Number(frame.x) || 0),
        y: Math.round(Number(frame.y) || 0),
        width: Math.round(Number(frame.width)),
        height: Math.round(Number(frame.height))
      });
    } catch (_) {}
  }
  return true;
}

ipcMain.on('axis-set-guest-presence', (event, payload) => {
  const owned = axisGuestOwnedByHost(event, payload && payload.webContentsId);
  if (!owned) {
    event.returnValue = false;
    return;
  }
  event.returnValue = applyGuestPresence(
    owned.host,
    owned.guest,
    !!(payload && payload.parked),
    payload && payload.frame
  );
});

ipcMain.on('axis-trim-guest-memory', (event, payload) => {
  const owned = axisGuestOwnedByHost(event, payload && payload.webContentsId);
  if (!owned) {
    event.returnValue = false;
    return;
  }
  try { owned.guest.send('axis-trim-memory'); } catch (_) {}
  event.returnValue = true;
});

ipcMain.handle('axis-set-tab-lifecycle', async (event, payload) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const host = getWindowFromSender(event.sender);
  if (!host || host.isDestroyed()) return false;
  const id = Number(payload && payload.webContentsId) || 0;
  const { webContents } = require('electron');
  const guest = webContents.fromId(id);
  if (!guest || guest.isDestroyed()) return false;
  const embedder = guest.hostWebContents;
  if (!embedder || embedder.isDestroyed() || embedder.id !== host.webContents.id) return false;
  const frozen = !!(payload && payload.state === 'frozen');
  try { guest.setBackgroundThrottling(!!frozen); } catch (_) {}
  /* Do not attach the debugger here. Page.setWebLifecycleState throws and leaves the page dead. */
  try {
    /* 0 fps blanks the compositor and the page looks unloaded when you come back. */
    if (typeof guest.setFrameRate === 'function') guest.setFrameRate(frozen ? 1 : axisActiveFrameRate());
  } catch (_) {}
  try {
    if (typeof guest.setAudioMuted === 'function') guest.setAudioMuted(!!frozen);
  } catch (_) {}
  try {
    if (frozen && typeof guest.backgroundColor === 'string') {
      guest.__axisSleepPrevBg = guest.backgroundColor;
      guest.backgroundColor = '#00000000';
    } else if (!frozen && guest.__axisSleepPrevBg) {
      guest.backgroundColor = guest.__axisSleepPrevBg;
      delete guest.__axisSleepPrevBg;
    }
  } catch (_) {}
  if (!guest.__axisFrozenCleanup) {
    guest.__axisFrozenCleanup = true;
    guest.once('destroyed', () => axisFrozenGuestIds.delete(guest.id));
  }
  if (frozen) {
    axisFrozenGuestIds.add(guest.id);
    void axisTrimFrozenGuest(guest);
  } else {
    axisFrozenGuestIds.delete(guest.id);
  }
  return true;
});

/** Pause a frozen tab and drop its image cache. The document stays loaded. */
async function axisTrimFrozenGuest(guest) {
  if (!guest || guest.isDestroyed()) return;
  try {
    await guest.executeJavaScript(
      `(function(){try{document.querySelectorAll('video,audio').forEach(function(el){try{el.pause();}catch(e){}});if(window.gc)window.gc();}catch(e){}})();`,
      true
    );
  } catch (_) {}
  try {
    guest.send('axis-trim-memory');
  } catch (_) {}
}

let axisSpeechChild = null;
function axisStopSpeech() {
  if (!axisSpeechChild) return;
  try { axisSpeechChild.kill(); } catch (_) {}
  axisSpeechChild = null;
}

ipcMain.handle('axis-list-speech-voices', async () => {
  const { execFile } = require('child_process');
  if (process.platform === 'darwin') {
    return await new Promise((resolve) => {
      execFile('say', ['-v', '?'], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        if (err) return resolve([]);
        const voices = [];
        String(stdout || '').split('\n').forEach((line) => {
          const m = line.match(/^(.+?)\s{2,}(\S+)\s+#/);
          if (!m) return;
          voices.push({ name: m[1].trim(), lang: m[2], voiceURI: m[1].trim() });
        });
        resolve(voices);
      });
    });
  }
  return [];
});

ipcMain.handle('axis-speak-text', (event, payload) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const text = String((payload && payload.text) || '').replace(/[\u0000-\u0008]/g, '').slice(0, 5000);
  if (!text) return false;
  const rate = Math.min(2, Math.max(0.5, Number(payload && payload.rate) || 1));
  const pitch = Math.min(2, Math.max(0, Number(payload && payload.pitch) || 1));
  const voice = String((payload && payload.voice) || '').replace(/[^\w .'-]/g, '').slice(0, 80);
  const { spawn } = require('child_process');
  axisStopSpeech();
  try {
    if (process.platform === 'darwin') {
      const wpm = String(Math.round(175 * rate));
      const pbas = Math.round(30 + pitch * 25);
      const spoken = `[[pbas ${pbas}]] ${text}`;
      const args = ['-r', wpm];
      if (voice) args.push('-v', voice);
      args.push(spoken);
      axisSpeechChild = spawn('say', args);
    } else if (process.platform === 'win32') {
      const sysRate = Math.round((rate - 1) * 8);
      const safe = text.replace(/'/g, "''");
      const voiceLine = voice ? `$s.SelectVoice('${voice.replace(/'/g, "''")}');` : '';
      axisSpeechChild = spawn('powershell', [
        '-NoProfile',
        '-Command',
        `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Rate = ${sysRate}; ${voiceLine} $s.Speak('${safe}');`
      ]);
    } else {
      const args = ['-s', String(Math.round(150 * rate)), text];
      if (voice) args.unshift('-v', voice);
      axisSpeechChild = spawn('espeak-ng', args);
    }
    axisSpeechChild.on('exit', () => {
      if (axisSpeechChild) axisSpeechChild = null;
    });
    return true;
  } catch (_) {
    return false;
  }
});

ipcMain.handle('axis-stop-speech', () => {
  axisStopSpeech();
  return true;
});

ipcMain.handle('axis-pin-guest-frame', (event, payload) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const host = getWindowFromSender(event.sender);
  if (!host || host.isDestroyed()) return false;
  const id = Number(payload && payload.webContentsId) || 0;
  if (!id) return false;
  pinGuestViewToFrame(host, id, payload || {});
  return true;
});

function axisMetricWorkingSetKB(metric) {
  const mem = (metric && metric.memory) || {};
  let kb = Number(mem.workingSetSize);
  if (!Number.isFinite(kb) || kb <= 0) kb = Number(mem.privateBytes) || 0;
  /* Electron documents KB; guard against byte values on odd builds. */
  if (kb > 8 * 1024 * 1024) kb = Math.round(kb / 1024);
  return Math.max(0, Math.round(kb));
}

function axisBucketProcessMemory(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'gpu') return 'gpu';
  if (t === 'tab') return 'tabs';
  if (t === 'browser' || t === 'window') return 'browser';
  return 'other';
}

function axisGuestMemoryKind(url) {
  const u = String(url || '').trim();
  if (!u || u === 'about:blank') return 'blank';
  if (u.startsWith('devtools:')) return 'skip';
  if (u.startsWith('chrome-extension:')) return 'extension';
  if (/settings\.html/i.test(u) || /^axis:\/\/settings/i.test(u)) return 'settings';
  if (/^axis:/i.test(u) || /^file:/i.test(u)) return 'app';
  if (/^https?:/i.test(u)) return 'site';
  return 'app';
}

ipcMain.handle('axis-memory-stats', async (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const metrics = typeof app.getAppMetrics === 'function' ? app.getAppMetrics() : [];
  const byPid = new Map();
  const parts = { browser: 0, gpu: 0, tabs: 0, other: 0 };
  for (const metric of metrics) {
    const pid = metric && metric.pid;
    if (pid == null) continue;
    const kb = axisMetricWorkingSetKB(metric);
    const prev = byPid.get(pid);
    if (!prev || kb >= prev.kb) {
      byPid.set(pid, { kb, type: metric.type });
    }
  }
  const { webContents } = require('electron');
  const guests = [];
  const pidGuestCount = new Map();
  const openTabPidSet = new Set();
  for (const wc of webContents.getAllWebContents()) {
    if (!wc || wc.isDestroyed()) continue;
    let type = '';
    try { type = wc.getType(); } catch (_) { type = ''; }
    if (type !== 'webview') continue;
    let url = '';
    try { url = wc.getURL() || ''; } catch (_) {}
    const kind = axisGuestMemoryKind(url);
    if (kind === 'skip') continue;
    let pid = 0;
    try { pid = wc.getOSProcessId(); } catch (_) { pid = 0; }
    if (pid && kind !== 'blank') {
      pidGuestCount.set(pid, (pidGuestCount.get(pid) || 0) + 1);
      openTabPidSet.add(pid);
    }
    guests.push({ wc, pid, url, kind });
  }

  let totalKB = 0;
  parts.browser = 0;
  parts.gpu = 0;
  parts.tabs = 0;
  parts.other = 0;
  for (const [pid, entry] of byPid) {
    totalKB += entry.kb;
    if (openTabPidSet.has(pid)) {
      parts.tabs += entry.kb;
    } else if (String(entry.type || '').toLowerCase() === 'tab') {
      /* Orphan renderer with no live guest (shell idle). */
      parts.other += entry.kb;
    } else {
      parts[axisBucketProcessMemory(entry.type)] += entry.kb;
    }
  }
  const partsSumKB = parts.browser + parts.gpu + parts.tabs + parts.other;
  if (partsSumKB > totalKB) totalKB = partsSumKB;

  const tabs = [];
  let asleep = 0;
  const seenHosts = new Set();
  let openTabCount = 0;
  for (const { wc, pid, url, kind } of guests) {
    if (kind === 'blank') continue;
    const frozen = axisFrozenGuestIds.has(wc.id);
    if (frozen && (kind === 'site' || kind === 'settings' || kind === 'app')) asleep += 1;
    let title = '';
    try { title = wc.getTitle() || ''; } catch (_) {}
    let host = '';
    try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (_) { host = ''; }
    if (kind === 'settings') {
      title = title || 'Settings';
      host = host || 'settings';
    } else if (kind === 'extension') {
      title = title || 'Extension';
    } else if (kind === 'app') {
      title = title || 'Axis';
    }
    const shareCount = pid ? pidGuestCount.get(pid) || 1 : 1;
    const pidKb = pid ? (byPid.get(pid)?.kb || 0) : 0;
    const kb = shareCount > 1 ? Math.round(pidKb / shareCount) : pidKb;
    openTabCount += 1;
    tabs.push({
      title: title || host || 'Tab',
      url,
      host,
      kind,
      kb,
      pidKb: shareCount > 1 ? pidKb : 0,
      sharedRenderer: shareCount > 1,
      asleep: frozen && (kind === 'site' || kind === 'settings' || kind === 'app')
    });
    if (host) seenHosts.add(host);
    else if (url) seenHosts.add(url);
  }
  for (const snap of axisAsleepGuestSnapshot) {
    if (!snap?.hibernated) continue;
    const key = snap.host || snap.url;
    if (key && seenHosts.has(key)) continue;
    asleep += 1;
    tabs.push({
      title: snap.title || snap.host || 'Tab',
      url: snap.url || '',
      host: snap.host || '',
      kb: 0,
      asleep: true
    });
  }
  tabs.sort((a, b) => (b.kb || 0) - (a.kb || 0));
  return {
    totalKB,
    parts,
    partsSumKB,
    processCount: byPid.size,
    tabCount: openTabCount,
    guestCount: tabs.length,
    asleep,
    tabs
  };
});

ipcMain.handle('set-setting', async (event, key, value) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const pid = getProfileIdForEvent(event);
  let storeValue = value;
  let broadcastValue = value;
  if (key === 'aiProviders') {
    await axisEncryptionReady();
    const s = getSettingsStoreForEvent(event);
    const onDisk = s.get('aiProviders', []);
    const merged = await mergeAiProvidersKeysForDisk(onDisk, value, true);
    const hydrated = hydrateAiProvidersFromKeyFile(
      pid,
      await openAiProvidersForTrustedUi(merged),
      false
    );
    rememberAiProviders(pid, hydrated, true);
    storeValue = await sealAiProvidersForDisk(hydrated);
    broadcastValue = hydrateAiProvidersFromKeyFile(
      pid,
      await openAiProvidersForTrustedUi(storeValue),
      false
    );
  } else if (key === 'groqApiKey' && typeof value === 'string' && value) {
    try {
      storeValue = isAxisSealedSecret(value) ? value : await sealAxisSecret(value);
    } catch (_) {
      storeValue = value;
    }
    broadcastValue = await openAxisSecret(storeValue);
  } else if (key === 'ntpWidgetLayout' && Array.isArray(value)) {
    storeValue = await sealShoppingKeysInLayout(value);
    broadcastValue = await openShoppingKeysInLayout(storeValue);
  }
  if (key === 'sidebarPosition') {
    const next = setGlobalSidebarPosition(value);
    broadcastSettingsUpdated(null, { key, value: next });
    return true;
  }
  if (key === 'tabBarLayout') {
    const next = setGlobalTabBarLayout(value);
    broadcastSettingsUpdated(null, { key, value: next });
    return true;
  }
  if (key === 'universalBrowserLanguage') {
    const enabledFlag =
      typeof value === 'object' && value && typeof value.enabled === 'boolean'
        ? value.enabled
        : !!value;
    const seed =
      (typeof value === 'object' &&
        value &&
        (value.universalUiLanguage || value.uiLanguage)) ||
      store.get(AXIS_UNIVERSAL_LANG_CODE_KEY, '') ||
      (() => {
        try {
          return getSettingsStoreForEvent(event).get('uiLanguage', '');
        } catch (_) {
          return '';
        }
      })();
    const result = setUniversalBrowserLanguageEnabled(enabledFlag, seed);
    broadcastSettingsUpdated(null, {
      key: 'universalBrowserLanguage',
      value: result.enabled,
      uiLanguage: result.enabled ? result.uiLanguage : undefined,
      universalUiLanguage: result.universalUiLanguage,
      includeIncognito: true
    });
    broadcastSettingsUpdated(null, {
      key: 'universalUiLanguage',
      value: result.universalUiLanguage,
      includeIncognito: true
    });
    if (result.enabled) {
      // Same effective language everywhere while Universal is on.
      broadcastSettingsUpdated(null, {
        key: 'uiLanguage',
        value: result.uiLanguage,
        includeIncognito: true
      });
    }
    // When turning Universal off, do not broadcast a single uiLanguage - each
    // window/profile reloads its own stored language via get-settings.
    try {
      createMenu(pid);
    } catch (err) {
      console.error('createMenu after universalBrowserLanguage failed', err);
    }
    return true;
  }
  if (key === 'universalUiLanguage') {
    const loc = setUniversalUiLanguageCode(value);
    broadcastSettingsUpdated(null, {
      key: 'universalUiLanguage',
      value: loc,
      includeIncognito: true
    });
    if (isUniversalBrowserLanguageEnabled()) {
      broadcastSettingsUpdated(null, {
        key: 'uiLanguage',
        value: loc,
        includeIncognito: true
      });
      try {
        createMenu(pid);
      } catch (err) {
        console.error('createMenu after universalUiLanguage failed', err);
      }
    }
    return true;
  }
  if (key === 'uiLanguage') {
    // Per-profile language only. While Universal is on, the profile picker is disabled
    // and writes go nowhere (effective language comes from universalUiLanguage).
    if (isUniversalBrowserLanguageEnabled()) {
      return true;
    }
    let loc = 'en';
    try {
      loc = AxisI18n.sanitizeLocale(value) || 'en';
    } catch (_) {}
    if (pid === 'incognito') {
      if (!AXIS_INCOGNITO_WRITABLE_SETTINGS.has(key)) return true;
      ensureIncognitoProfileStore().set(key, loc);
      broadcastSettingsUpdated('incognito', { key, value: loc });
    } else {
      getSettingsStoreForEvent(event).set(key, loc);
      broadcastSettingsUpdated(pid, { key, value: loc });
    }
    try {
      createMenu(pid);
    } catch (err) {
      console.error('createMenu after uiLanguage failed', err);
    }
    return true;
  }
  if (key === 'universalBrowserFont') {
    const enabledFlag =
      typeof value === 'object' && value && typeof value.enabled === 'boolean'
        ? value.enabled
        : !!value;
    const seed =
      (typeof value === 'object' && value && (value.universalUiFont || value.uiFont)) ||
      store.get(AXIS_UNIVERSAL_FONT_CODE_KEY, '') ||
      (() => {
        try {
          return getSettingsStoreForEvent(event).get('uiFont', 'default');
        } catch (_) {
          return 'default';
        }
      })();
    const result = setUniversalBrowserFontEnabled(enabledFlag, seed);
    broadcastSettingsUpdated(null, {
      key: 'universalBrowserFont',
      value: result.enabled,
      uiFont: result.enabled ? result.uiFont : undefined,
      universalUiFont: result.universalUiFont,
      includeIncognito: true
    });
    broadcastSettingsUpdated(null, {
      key: 'universalUiFont',
      value: result.universalUiFont,
      includeIncognito: true
    });
    if (result.enabled) {
      broadcastSettingsUpdated(null, {
        key: 'uiFont',
        value: result.uiFont,
        includeIncognito: true
      });
    }
    return true;
  }
  if (key === 'universalUiFont') {
    const font = setUniversalUiFontId(value);
    broadcastSettingsUpdated(null, {
      key: 'universalUiFont',
      value: font,
      includeIncognito: true
    });
    if (isUniversalBrowserFontEnabled()) {
      broadcastSettingsUpdated(null, {
        key: 'uiFont',
        value: font,
        includeIncognito: true
      });
    }
    return true;
  }
  if (key === 'uiFont') {
    if (isUniversalBrowserFontEnabled()) {
      return true;
    }
    const font = sanitizeUiFontId(value);
    if (pid === 'incognito') {
      if (!AXIS_INCOGNITO_WRITABLE_SETTINGS.has(key)) return true;
      ensureIncognitoProfileStore().set(key, font);
      broadcastSettingsUpdated('incognito', { key, value: font });
    } else {
      getSettingsStoreForEvent(event).set(key, font);
      broadcastSettingsUpdated(pid, { key, value: font });
    }
    return true;
  }
  if (pid === 'incognito') {
    if (!AXIS_INCOGNITO_WRITABLE_SETTINGS.has(key)) return true;
    const s = ensureIncognitoProfileStore();
    s.set(key, storeValue);
    if (key === 'adBlockerEnabled') syncAdBlockerForIncognitoSession();
    broadcastSettingsUpdated('incognito', { key, value: broadcastValue });
    return true;
  }
  const s = getSettingsStoreForEvent(event);
  s.set(key, storeValue);
  if (key === 'adBlockerEnabled') {
    syncAdBlockerForProfile(pid);
  }
  broadcastSettingsUpdated(pid, { key, value: broadcastValue });
  return true;
});

/** Write several profile settings in one store flush + one settings-updated broadcast. */
ipcMain.handle('set-settings-batch', async (event, patch) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
  const pid = getProfileIdForEvent(event);
  // Language / font / Universal keys have dedicated set-setting logic (guards + broadcasts).
  const AXIS_BATCH_SKIP_KEYS = new Set([
    'uiLanguage',
    'universalBrowserLanguage',
    'universalUiLanguage',
    'uiFont',
    'universalBrowserFont',
    'universalUiFont'
  ]);
  if (pid === 'incognito') {
    const s = ensureIncognitoProfileStore();
    let adBlockChanged = false;
    for (const [key, value] of Object.entries(patch)) {
      if (!AXIS_INCOGNITO_WRITABLE_SETTINGS.has(key)) continue;
      if (AXIS_BATCH_SKIP_KEYS.has(key)) continue;
      const storeValue = key === 'aiProviders' ? await sealAiProvidersForDisk(value) : value;
      s.set(key, storeValue);
      if (key === 'adBlockerEnabled') adBlockChanged = true;
    }
    if (adBlockChanged) syncAdBlockerForIncognitoSession();
    broadcastSettingsUpdated('incognito');
    return true;
  }
  const s = getSettingsStoreForEvent(event);
  let touchedAdblock = false;
  let sidebarNext = null;
  const existingPinned = s.get('pinnedTabs');
  const existingGroups = s.get('tabGroups');
  const hadSidebarPins =
    (Array.isArray(existingPinned) && existingPinned.length > 0) ||
    (Array.isArray(existingGroups) && existingGroups.length > 0);
  for (const [key, value] of Object.entries(patch)) {
    if (AXIS_BATCH_SKIP_KEYS.has(key)) continue;
    if (key === 'sidebarPosition') {
      sidebarNext = setGlobalSidebarPosition(value);
      continue;
    }
    if (key === 'tabBarLayout') {
      setGlobalTabBarLayout(value);
      broadcastSettingsUpdated(null, { key: 'tabBarLayout', value: getGlobalTabBarLayout() });
      continue;
    }
    if (
      hadSidebarPins &&
      (key === 'pinnedTabs' || key === 'tabGroups') &&
      Array.isArray(value) &&
      value.length === 0
    ) {
      console.warn('set-settings-batch: refusing empty overwrite of', key, 'for profile', pid);
      continue;
    }
    let storeValue = value;
    if (key === 'aiProviders') {
      await axisEncryptionReady();
      const merged = await mergeAiProvidersKeysForDisk(s.get('aiProviders', []), value, true);
      const hydrated = hydrateAiProvidersFromKeyFile(
        pid,
        await openAiProvidersForTrustedUi(merged),
        false
      );
      rememberAiProviders(pid, hydrated, true);
      storeValue = await sealAiProvidersForDisk(hydrated);
    }
    s.set(key, storeValue);
    if (key === 'adBlockerEnabled') touchedAdblock = true;
  }
  if (touchedAdblock) syncAdBlockerForProfile(pid);
  if (sidebarNext != null) {
    broadcastSettingsUpdated(null, { key: 'sidebarPosition', value: sidebarNext });
  } else {
    broadcastSettingsUpdated(pid);
  }
  return true;
});

function applyAxisSessionFlushPayload(event, payload) {
  if (!payload || payload.incognito) return;
  const s = getSettingsStoreForEvent(event);
  if (payload.tabGroups != null) s.set('tabGroups', payload.tabGroups);
  if (payload.pinnedTabs != null) s.set('pinnedTabs', payload.pinnedTabs);
  if (payload.unpinnedTabs != null) s.set('unpinnedTabs', payload.unpinnedTabs);
  if (payload.pinnedSidebarOrder != null) s.set('pinnedSidebarOrder', payload.pinnedSidebarOrder);
  if (payload.clearUnpinnedRecovery === true) s.set('unpinnedTabsRecovery', []);
}

/** Synchronous session flush before window teardown (tab groups, pinned tabs). */
ipcMain.on('axis-flush-session-sync', (event, payload) => {
  try {
    applyAxisSessionFlushPayload(event, payload);
  } catch (e) {
    console.error('axis-flush-session-sync failed:', e);
  }
});

/** Async flush during in-window profile switch (avoids blocking the renderer). */
ipcMain.handle('axis-flush-session-async', async (event, payload) => {
  try {
    applyAxisSessionFlushPayload(event, payload);
    return true;
  } catch (e) {
    console.error('axis-flush-session-async failed:', e);
    return false;
  }
});

ipcMain.handle('get-extensions', async (event) => {
  const pid = getProfileIdForEvent(event);
  await migrateAxisExtensionPopupPagesIfNeeded(pid);
  return await listAxisExtensions(pid);
});

ipcMain.handle('axis-get-adblock-stats', (event, opts = {}) => {
  const pid = getProfileIdForEvent(event);
  const bucket = getAdblockStatsBucket(pid);
  const enabled = isPrivacyProtectionEnabledForProfile(pid);
  const webContentsId = Number(opts.webContentsId) || 0;
  const pageHostname = typeof opts.pageHostname === 'string' ? opts.pageHostname.trim() : '';
  const siteDisabled = pageHostname ? isAdblockDisabledForSite(pid, pageHostname) : false;
  const page = webContentsId > 0 ? bucket.byWebContents.get(webContentsId) : null;
  const pageBlocked = page ? Number(page.count) || 0 : 0;
  const byCategory = page?.byCategory || { ads: 0, trackers: 0, other: 0 };
  const byType = page?.byType && typeof page.byType === 'object' ? page.byType : {};
  const byOtherType = page?.byOtherType && typeof page.byOtherType === 'object' ? page.byOtherType : {};
  const recentHosts = Array.isArray(page?.recentHosts) ? page.recentHosts : [];
  const recentOtherHosts = Array.isArray(page?.recentOtherHosts) ? page.recentOtherHosts : [];
  const blockedItems = Array.isArray(page?.blockedItems) ? page.blockedItems : [];
  const toTypeRows = (obj) =>
    Object.entries(obj || {})
      .map(([type, count]) => ({ type, count: Number(count) || 0 }))
      .filter((row) => row.count > 0)
      .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type))
      .slice(0, 10);
  return {
    enabled,
    siteDisabled,
    active: enabled && !siteDisabled,
    fingerprintProtection: enabled && !siteDisabled,
    fingerprintProtected: !!(page && page.fingerprintProtected),
    totalBlocked: bucket.totalBlocked,
    sessionByCategory: bucket.byCategory || { ads: 0, trackers: 0, other: 0 },
    pageBlocked,
    pageByCategory: {
      ads: Number(byCategory.ads) || 0,
      trackers: Number(byCategory.trackers) || 0,
      other: Number(byCategory.other) || 0,
    },
    pageByType: toTypeRows(byType),
    pageByOtherType: toTypeRows(byOtherType),
    recentHosts: recentHosts.slice(0, 10),
    recentOtherHosts: recentOtherHosts.slice(0, 8),
    blockedItems: blockedItems.slice(0, 250).map((row) => ({
      host: String(row.host || ''),
      category: row.category === 'ads' || row.category === 'trackers' ? row.category : 'other',
      type: String(row.type || 'misc'),
      count: Number(row.count) || 0,
    })),
    pageHostname,
    engineReady: !!axisAdblockBlocker,
  };
});

/** Sync: guest fingerprint preload asks whether to inject for this URL. */
ipcMain.on('axis-privacy-fp-enabled', (event, pageUrl) => {
  try {
    const pid = getProfileIdFromWebContents(event.sender);
    if (!isPrivacyProtectionEnabledForProfile(pid)) {
      event.returnValue = false;
      return;
    }
    const host = axisHostFromUrl(typeof pageUrl === 'string' ? pageUrl : '');
    if (host && isAdblockDisabledForSite(pid, host)) {
      event.returnValue = false;
      return;
    }
    event.returnValue = true;
  } catch (_) {
    event.returnValue = false;
  }
});

ipcMain.on('axis-privacy-fp-applied', (event, pageUrl) => {
  try {
    axisRecordFingerprintProtection(event.sender, pageUrl);
  } catch (_) {}
});

ipcMain.handle('axis-reset-adblock-page-stats', (event, payload = {}) => {
  const pid = getProfileIdForEvent(event);
  const webContentsId = Number(payload.webContentsId) || 0;
  const pageUrl = typeof payload.pageUrl === 'string' ? payload.pageUrl : '';
  axisResetAdblockPageStats(pid, webContentsId, pageUrl);
  return { ok: true };
});

ipcMain.handle('axis-set-adblock-site-exception', (event, payload = {}) => {
  const pid = getProfileIdForEvent(event);
  const hostname = typeof payload.hostname === 'string' ? payload.hostname : '';
  const disabled = payload.disabled !== false;
  const ok = setAdblockSiteException(pid, hostname, disabled);
  return { ok };
});

ipcMain.handle('axis-get-page-security-info', async (event, opts = {}) => {
  const webContentsId = Number(opts.webContentsId) || 0;
  const pageUrl = typeof opts.pageUrl === 'string' ? opts.pageUrl : '';
  try {
    return await getPageSecurityInfo(webContentsId, pageUrl);
  } catch (_) {
    return { state: 'unknown', hostname: '', protocol: '', origin: '', chain: [] };
  }
});

/** Fetch remote text (RSS feeds, weather, etc.) without renderer CORS limits. */
ipcMain.handle('axis-fetch-text', async (event, rawUrl) => {
  if (!assertTrustedAxisIpcOrNull(event)) {
    return { ok: false, text: '', error: 'ipc-denied' };
  }
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!isSafePublicHttpsUrl(url)) {
    return { ok: false, text: '', error: 'invalid-url' };
  }
  try {
    const res = await net.fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        Accept: 'application/json,text/plain,*/*',
        'User-Agent': 'Mozilla/5.0 (compatible; AxisBrowser/1.0)'
      }
    });
    if (!res.ok) return { ok: false, text: '', error: `http-${res.status}` };
    // Reject redirects onto non-public targets when the final URL is visible.
    try {
      const finalUrl = typeof res.url === 'string' ? res.url : url;
      if (finalUrl && finalUrl !== url && !isSafePublicHttpsUrl(finalUrl)) {
        return { ok: false, text: '', error: 'redirect-blocked' };
      }
    } catch (_) {}
    const text = await res.text();
    return { ok: true, text: String(text || '').slice(0, 2_000_000) };
  } catch (err) {
    return { ok: false, text: '', error: String(err?.message || err || 'fetch-failed') };
  }
});

/** Geocode cities for Settings weather picker (Open-Meteo, no API key). */
ipcMain.handle('axis-search-weather-cities', async (_event, rawQuery, rawLimit) => {
  const q = String(rawQuery || '').trim();
  if (q.length < 2) return { ok: true, results: [] };
  const limit = Math.min(20, Math.max(1, Number(rawLimit) || 12));
  const url =
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}` +
    `&count=${limit}&language=en&format=json`;
  try {
    const res = await net.fetch(url, { method: 'GET', redirect: 'follow' });
    if (!res.ok) return { ok: false, results: [], error: `http-${res.status}` };
    const data = await res.json();
    const rows = Array.isArray(data?.results) ? data.results : [];
    const results = rows.map((hit) => {
      const name = hit.name || '';
      const admin1 = hit.admin1 || '';
      const country = hit.country || '';
      const countryCode = hit.country_code || '';
      const labelParts = [name];
      if (admin1) labelParts.push(admin1);
      if (country) labelParts.push(country);
      else if (countryCode) labelParts.push(String(countryCode).toUpperCase());
      const short = countryCode
        ? `${name}, ${String(countryCode).toUpperCase()}`
        : country
          ? `${name}, ${country}`
          : name;
      return {
        name,
        admin1,
        country,
        countryCode,
        timezone: hit.timezone || '',
        latitude: hit.latitude,
        longitude: hit.longitude,
        label: labelParts.filter(Boolean).join(', '),
        short
      };
    });
    return { ok: true, results };
  } catch (err) {
    return { ok: false, results: [], error: String(err?.message || err || 'search-failed') };
  }
});

/** Ticker / symbol search for Markets widget settings (Yahoo Finance, no API key). */
ipcMain.handle('axis-search-tickers', async (_event, rawQuery, rawLimit) => {
  const q = String(rawQuery || '').trim();
  if (q.length < 1) return { ok: true, results: [] };
  const limit = Math.min(12, Math.max(1, Number(rawLimit) || 8));
  const url =
    `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}` +
    `&quotesCount=${limit}&newsCount=0&listsCount=0`;
  try {
    const res = await net.fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; AxisBrowser/1.0)'
      }
    });
    if (!res.ok) return { ok: false, results: [], error: `http-${res.status}` };
    const data = await res.json();
    const quotes = Array.isArray(data?.quotes) ? data.quotes : [];
    const results = quotes
      .map((hit) => {
        const symbol = String(hit.symbol || '').toUpperCase();
        if (!symbol) return null;
        return {
          symbol,
          name: hit.shortname || hit.longname || hit.name || symbol,
          type: hit.quoteType || hit.typeDisp || '',
          exch: hit.exchDisp || hit.exchange || ''
        };
      })
      .filter(Boolean)
      .slice(0, limit);
    return { ok: true, results };
  } catch (err) {
    return { ok: false, results: [], error: String(err?.message || err || 'search-failed') };
  }
});

const SHOP_PRICE_RE =
  /(?:(?:USD|EUR|GBP|KWD|KD|SAR|AED|QAR|BHD|OMR|EGP|INR|JPY)\s?\d{1,3}(?:[, ]\d{3})*(?:\.\d{1,3})?)|(?:[$€£]\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?)|(?:\d{1,3}(?:[, ]\d{3})*(?:\.\d{1,3})?\s?(?:USD|EUR|GBP|KWD|KD|SAR|AED|QAR|BHD|OMR))/gi;

function shopDecodeHtml(value) {
  return String(value || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&#x27;|&apos;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;|&#\d+;|&#x[0-9a-f]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function shopParseBrave(html) {
  const out = [];
  const re = /<a href="(https?:\/\/[^"]+)"[^>]*class="[^"]*\bl1\b[^"]*"([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = re.exec(html))) {
    const url = match[1].replace(/&amp;/g, '&');
    if (/search\.brave\.com|brave\.com\/search/i.test(url)) continue;
    let host = '';
    try {
      host = new URL(url).hostname.replace(/^www\./, '');
    } catch (_) {
      continue;
    }
    const inner = match[2];
    const site = shopDecodeHtml((inner.match(/desktop-small-semibold[^"]*">([^<]+)/) || [])[1] || '');
    const titleAttr = (inner.match(/search-snippet-title[^>]*title="([^"]+)"/) || [])[1];
    const title = shopDecodeHtml(
      titleAttr || (inner.match(/search-snippet-title[^>]*>([^<]+)/) || [])[1] || ''
    );
    if (!title) continue;
    const after = html.slice(match.index + match[0].length, match.index + match[0].length + 1800);
    const snippet = shopDecodeHtml(
      (after.match(/class="[^"]*\bcontent\b[^"]*"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || ''
    );
    out.push({ url, host, site: site || host, title, snippet });
    if (out.length >= 8) break;
  }
  return out;
}

function shopProductTokens(product) {
  const stop = new Set(['the', 'and', 'with', 'for', 'new', 'buy', 'price', 'from', 'inch', 'online', 'shop']);
  return String(product || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2 && !stop.has(token));
}

function shopHits(product, title, snippet) {
  const tokens = shopProductTokens(product);
  const blob = `${title} ${snippet}`.toLowerCase();
  let hit = 0;
  for (const token of tokens) if (blob.includes(token)) hit += 1;
  return hit;
}

function shopRelevant(product, title, snippet) {
  const tokens = shopProductTokens(product);
  if (!tokens.length) return false;
  const hits = shopHits(product, title, snippet);
  return tokens.length <= 2 ? hits >= 1 : hits >= 2;
}

function shopTextHits(needle, blob) {
  const name = String(needle || '').toLowerCase().trim();
  if (name.length < 2) return false;
  const hay = String(blob || '').toLowerCase();
  if (hay.includes(name)) return true;
  const compact = name.replace(/[^a-z0-9]+/g, '');
  if (compact.length < 3) return false;
  return hay.replace(/[^a-z0-9]+/g, '').includes(compact);
}

function shopAvoided(notes) {
  const out = [];
  const re =
    /\b(?:avoid|skip|ignore|except|without|don'?t use|do not use)\s+(?:the\s+)?(?:store\s+)?["“']?([A-Za-z0-9][A-Za-z0-9&.'’ -]{1,32})/gi;
  let match;
  const text = String(notes || '');
  while ((match = re.exec(text))) {
    let name = match[1].replace(/\b(?:with|when|if|and|or|because|for|on|at|card)\b[\s\S]*$/i, '').trim();
    name = name.replace(/[.,;:]+$/, '').trim();
    if (name.length >= 2) out.push(name);
    if (out.length >= 8) break;
  }
  return out;
}

function shopNoteFor(notes, store) {
  const text = String(notes || '').trim();
  if (!text || !store) return '';
  const parts = text.split(/[\n.;]+/);
  for (const part of parts) {
    const line = part.trim();
    if (!line || /\b(?:avoid|skip|ignore|don'?t use|do not use)\b/i.test(line)) continue;
    if (shopTextHits(store, line)) return line.slice(0, 140);
  }
  return '';
}

function shopPriceFrom(text) {
  const matches = String(text || '').match(SHOP_PRICE_RE) || [];
  let best = null;
  for (const raw of matches) {
    const label = raw.replace(/\s+/g, ' ').trim();
    const amount = Number.parseFloat(label.replace(/[^0-9.,]/g, '').replace(/,/g, ''));
    if (!Number.isFinite(amount) || amount < 1) continue;
    const currency = (label.match(/USD|EUR|GBP|KWD|KD|SAR|AED|QAR|BHD|OMR|EGP|INR|JPY|[$€£]/i) || [''])[0].toUpperCase();
    if (!best || amount < best.amount) best = { label, amount, currency };
  }
  return best;
}

function shopQuery(product, store, place) {
  return [product, store, place, 'price'].filter(Boolean).join(' ').slice(0, 240);
}

function shopPick(rows) {
  const list = rows.slice();
  list.sort((a, b) => {
    if ((b.hits || 0) !== (a.hits || 0)) return (b.hits || 0) - (a.hits || 0);
    if (a.amount != null && b.amount != null && a.currency === b.currency) return a.amount - b.amount;
    if (a.amount != null && b.amount == null) return -1;
    if (a.amount == null && b.amount != null) return 1;
    return 0;
  });
  return list[0] || null;
}

function shopDecorate(product, row) {
  const price = shopPriceFrom(`${row.title} ${row.snippet}`);
  return {
    ...row,
    hits: shopHits(product, row.title, row.snippet),
    price: price?.label || '',
    amount: price ? price.amount : null,
    currency: price?.currency || ''
  };
}

async function shopFetchBrave(query) {
  const url = `https://search.brave.com/search?q=${encodeURIComponent(query)}&source=web`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await net.fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
      }
    });
    if (!res.ok) throw new Error('search-http-' + res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function shopMapPool(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      out[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

function shopLowest(rows) {
  const priced = rows.filter((row) => row && row.amount != null);
  if (!priced.length) return null;
  const same = priced.filter((row) => row.currency && row.currency === priced[0].currency);
  const pool = same.length ? same : priced;
  const low = pool.slice().sort((a, b) => a.amount - b.amount)[0];
  return { price: low.price, store: low.site || low.host || '' };
}

/** Shopping Assistant deals. Searches the web for the product, no API key. */
ipcMain.handle('axis-search-shopping-deals', async (_event, payload) => {
  const product = String(payload?.product || '').trim().slice(0, 160);
  const place = String(payload?.place || '').trim().slice(0, 80);
  const notes = String(payload?.notes || '').trim().slice(0, 500);
  const stores = [];
  const seen = new Set();
  for (const item of Array.isArray(payload?.stores) ? payload.stores : []) {
    const name = String(item || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (name.length < 2) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    stores.push(name);
    if (stores.length >= 8) break;
  }
  if (!product) return { ok: false, error: 'empty' };
  const avoided = shopAvoided(notes);
  const blocked = (blob) => avoided.some((name) => shopTextHits(name, blob));
  try {
    if (!stores.length) {
      const html = await shopFetchBrave(shopQuery(product, '', place));
      const rows = shopParseBrave(html)
        .filter((row) => shopRelevant(product, row.title, row.snippet))
        .filter((row) => !blocked(`${row.site} ${row.host} ${row.title}`))
        .map((row) => shopDecorate(product, row));
      const byHost = new Map();
      for (const row of rows) {
        const prev = byHost.get(row.host);
        if (!prev || shopPick([prev, row]) === row) byHost.set(row.host, row);
      }
      const picked = [...byHost.values()]
        .sort((a, b) => {
          if (a.amount != null && b.amount != null && a.currency === b.currency) return a.amount - b.amount;
          if (a.amount != null && b.amount == null) return -1;
          if (a.amount == null && b.amount != null) return 1;
          return (b.hits || 0) - (a.hits || 0);
        })
        .slice(0, 6);
      const deals = picked.map((row) => ({
        store: row.site || row.host,
        price: row.price,
        note: shopNoteFor(notes, row.site || row.host) || (row.price ? '' : 'no-price'),
        url: row.url
      }));
      if (!deals.length) return { ok: false, error: 'empty' };
      return { ok: true, deals, lowest: shopLowest(picked), place };
    }

    let failed = 0;
    const found = await shopMapPool(stores, 3, async (store) => {
      if (blocked(store)) return null;
      try {
        const html = await shopFetchBrave(shopQuery(product, store, place));
        const rows = shopParseBrave(html)
          .filter((row) => shopRelevant(product, row.title, row.snippet))
          .filter((row) => shopTextHits(store, `${row.site} ${row.host} ${row.title} ${row.url}`))
          .filter((row) => !blocked(`${row.site} ${row.host} ${row.title}`))
          .map((row) => shopDecorate(product, row));
        return shopPick(rows);
      } catch (_) {
        failed += 1;
        return null;
      }
    });
    if (failed === stores.length) return { ok: false, error: 'offline' };
    const deals = [];
    for (let i = 0; i < stores.length; i++) {
      const store = stores[i];
      if (blocked(store)) continue;
      const row = found[i];
      if (!row) {
        deals.push({ store, price: '', note: 'missing', url: '' });
        continue;
      }
      const userNote = shopNoteFor(notes, store);
      deals.push({
        store: row.site || store,
        price: row.price,
        note: userNote || (row.price ? '' : 'no-price'),
        url: row.url
      });
    }
    if (!deals.length) return { ok: false, error: 'empty' };
    return { ok: true, deals, lowest: shopLowest(found.filter(Boolean)), place };
  } catch (_) {
    return { ok: false, error: 'offline' };
  }
});

ipcMain.handle('get-store-listing-install-status', async (event, rawUrl) => {
  const pid = getProfileIdForEvent(event);
  await migrateAxisExtensionPopupPagesIfNeeded(pid);
  return await resolveStoreListingInstallStatus(pid, rawUrl);
});

ipcMain.handle('install-extension', async (event) => {
  const pid = getProfileIdForEvent(event);
  const win = BrowserWindow.fromWebContents(event.sender);
  return installAxisExtensionFromFolder(win && !win.isDestroyed() ? win : undefined, pid);
});

ipcMain.handle('install-extension-from-web-store', async (event, rawInput) => {
  const out = await installExtensionFromStoreUrlOrId(rawInput, getProfileIdForEvent(event));
  return { canceled: false, ...out };
});

const AXIS_GUEST_PRELOAD_MODULES = [
  'axis-gesture-physics.js',
  'webview-preload-nav-gestures.js',
  'webview-preload-fullscreen.js',
  'webview-preload-media-recovery.js',
  'webview-preload-link-preview.js',
  'webview-preload-perf.js',
  'webview-preload-url-theme.js',
  'webview-preload-cws.js',
  'webview-preload-vault.js',
  'webview-preload-shortcuts.js'
];
const axisGuestPreloadBundleCache = new Map();

/**
 * Guest tabs run with sandbox=true, where preload `require()` only resolves built-in
 * modules — `require('./x.js')` throws and kills the whole preload. Flatten every
 * module into one file so each runs in its own scope with only `require('electron')`.
 */
function getAxisGuestPreloadBundlePath(name, { includeVault }) {
  const fallback = path.join(__dirname, `${name}.js`);
  try {
    const parts = ["'use strict';"];
    for (const file of AXIS_GUEST_PRELOAD_MODULES) {
      if (!includeVault && file === 'webview-preload-vault.js') continue;
      let src;
      try {
        src = fs.readFileSync(path.join(__dirname, file), 'utf8');
      } catch (_) {
        continue;
      }
      parts.push(`// ${file}\n;(function () {\ntry {\n${src}\n} catch (e) { console.warn('[axis preload] ${file}', e); }\n})();`);
    }
    const dir = path.join(app.getPath('userData'), 'guest-preload');
    fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, `${name}.js`);
    fs.writeFileSync(out, parts.join('\n\n'), 'utf8');
    axisGuestPreloadBundleCache.set(name, out);
    return out;
  } catch (err) {
    console.warn('Failed to build guest preload bundle', err);
    return fallback;
  }
}

/** Absolute path for `<webview preload>` - Chrome Web Store click bridge. */
ipcMain.handle('get-webview-cws-preload-path', () =>
  getAxisGuestPreloadBundlePath('webview-preload-bundle', { includeVault: true })
);

/** Lighter guest preload without vault credential listeners (saves RAM on normal pages). */
ipcMain.handle('get-webview-light-preload-path', () =>
  getAxisGuestPreloadBundlePath('webview-preload-light', { includeVault: false })
);

ipcMain.handle('install-extension-crx', async (event) => {
  const pid = getProfileIdForEvent(event);
  const win = BrowserWindow.fromWebContents(event.sender);
  return installAxisExtensionFromCrxFile(win && !win.isDestroyed() ? win : undefined, pid);
});

ipcMain.handle('set-extension-enabled', async (event, id, enabled) => {
  return setAxisExtensionEnabled(id, enabled, getProfileIdForEvent(event));
});

ipcMain.handle('remove-extension', async (event, id) => {
  return removeAxisExtension(id, getProfileIdForEvent(event));
});

ipcMain.handle('open-extension-options', async (event, id) => {
  return openAxisExtensionOptions(id, getProfileIdForEvent(event));
});

ipcMain.handle('open-extension-popup', async (event, id) => {
  const pid = getProfileIdForEvent(event);
  const win = getWindowFromSender(event.sender);
  return openAxisExtensionPopup(id, pid, win || undefined);
});

ipcMain.handle('open-extension-page', async (event, url) => {
  const pid = getProfileIdForEvent(event);
  const win = getWindowFromSender(event.sender);
  return openAxisExtensionPageUrl(url, pid, win || undefined);
});

// Keyboard shortcuts management
ipcMain.handle('get-shortcuts', (event) => {
  return getShortcuts(getProfileIdForEvent(event));
});

ipcMain.handle('get-default-shortcuts', () => {
  return getDefaultShortcuts();
});

ipcMain.handle('get-shortcut-overrides', (event) => {
  return getShortcutOverrides(getProfileIdForEvent(event));
});

ipcMain.handle('set-shortcuts', (event, shortcuts) => {
  const pid = getProfileIdForEvent(event);
  getProfileStore(pid).set('keyboardShortcuts', shortcuts);
  invalidateShortcutCache(pid);
  unregisterShortcuts();
  registerShortcuts();
  createMenu();
  broadcastSettingsUpdated(pid);
  return shortcuts;
});

ipcMain.handle('reset-shortcuts', (event) => {
  const pid = getProfileIdForEvent(event);
  getProfileStore(pid).delete('keyboardShortcuts');
  invalidateShortcutCache(pid);
  unregisterShortcuts();
  registerShortcuts();
  broadcastSettingsUpdated(pid);
  return getDefaultShortcuts();
});

ipcMain.handle('axis-guest-history-nav', (event, direction) => {
  const contents = event.sender;
  if (!isAxisWebviewGuestContents(contents)) return false;
  const ok = axisNavigateGuestHistory(contents, direction);
  if (ok) axisNotifyNavGestureFeedback(contents, direction);
  return ok;
});

ipcMain.handle('axis-active-tab-history-nav', (event, direction, guestWebContentsId) => {
  if (direction !== 'back' && direction !== 'forward') return false;
  const id = Number(guestWebContentsId) || 0;
  if (id <= 0) return false;
  let contents = null;
  try {
    const { webContents } = require('electron');
    contents = webContents.fromId(id);
  } catch (_) {}
  if (!contents || contents.isDestroyed?.()) return false;
  const ok = axisNavigateGuestHistory(contents, direction);
  if (ok) axisNotifyNavGestureFeedback(contents, direction);
  return ok;
});

ipcMain.handle('get-custom-shortcuts', (event) => listCustomUserShortcuts(getProfileIdForEvent(event)));

ipcMain.handle('set-custom-shortcuts', (event, list) => {
  const pid = getProfileIdForEvent(event);
  const next = (Array.isArray(list) ? list : [])
    .map((item) => sanitizeCustomUserShortcut(item))
    .filter(Boolean);
  getProfileStore(pid).set('keyboardCustomShortcuts', next);
  invalidateShortcutCache(pid);
  broadcastSettingsUpdated(pid);
  return next;
});

ipcMain.handle('get-custom-gestures', (event) => listCustomTrackpadGestures(getProfileIdForEvent(event)));

ipcMain.handle('set-custom-gestures', (event, list) => {
  const pid = getProfileIdForEvent(event);
  const next = (Array.isArray(list) ? list : [])
    .map((item) => sanitizeCustomTrackpadGesture(item))
    .filter(Boolean);
  getProfileStore(pid).set('customTrackpadGestures', next);
  broadcastSettingsUpdated(pid);
  return next;
});

ipcMain.handle('begin-shortcut-capture', (event) => {
  const epoch = ++shortcutCaptureEpoch;
  const sender = event.sender;
  shortcutCaptureEpochById.set(sender.id, epoch);
  shortcutCaptureSenderId = sender.id;
  axisShortcutCaptureSuspended = true;
  setMenuAcceleratorsSuspended(true);
  try {
    sender.setIgnoreMenuShortcuts(true);
  } catch (_) {}
  return epoch;
});

ipcMain.handle('end-shortcut-capture', (event, epoch) => {
  if (epoch == null) return false;
  const sender = event.sender;
  const current = shortcutCaptureEpochById.get(sender.id);
  if (current !== epoch) return false;
  shortcutCaptureEpochById.delete(sender.id);
  try {
    sender.setIgnoreMenuShortcuts(false);
  } catch (_) {}
  if (sender.id === shortcutCaptureSenderId) shortcutCaptureSenderId = 0;
  if (!shortcutCaptureSenderId) {
    axisShortcutCaptureSuspended = false;
    setMenuAcceleratorsSuspended(false);
  }
  return true;
});

// Temporarily disable/enable shortcuts (e.g., when recording a new shortcut)
ipcMain.handle('disable-shortcuts', () => {
  axisShortcutCaptureSuspendDepth += 1;
  axisShortcutCaptureSuspended = true;
  unregisterShortcuts();
  return true;
});

ipcMain.handle('enable-shortcuts', () => {
  axisShortcutCaptureSuspendDepth = Math.max(0, axisShortcutCaptureSuspendDepth - 1);
  if (axisShortcutCaptureSuspendDepth === 0) {
    axisShortcutCaptureSuspended = false;
    registerShortcuts();
  }
  return true;
});

function axisScreenTimeDateKey(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function pruneScreenTimeLog(log) {
  const out = log && typeof log === 'object' && !Array.isArray(log) ? { ...log } : {};
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  for (const key of Object.keys(out)) {
    const t = Date.parse(`${key}T12:00:00`);
    if (!Number.isFinite(t) || t < cutoff) delete out[key];
  }
  return out;
}

function recordScreenTimeTick(profileId, domain, seconds) {
  const pid = sanitizeProfileId(profileId);
  if (!pid || pid === 'incognito') return false;
  const dom = String(domain || '').trim().toLowerCase().replace(/^www\./, '');
  const sec = Math.max(0, Math.min(3600, Math.floor(Number(seconds) || 0)));
  if (!dom || sec <= 0) return false;
  const store = getProfileStore(pid);
  const log = pruneScreenTimeLog(store.get('screenTimeLog') || {});
  const dayKey = axisScreenTimeDateKey();
  if (!log[dayKey]) log[dayKey] = { total: 0, domains: {}, hours: {} };
  if (!log[dayKey].hours || typeof log[dayKey].hours !== 'object') log[dayKey].hours = {};
  log[dayKey].total = (Number(log[dayKey].total) || 0) + sec;
  log[dayKey].domains[dom] = (Number(log[dayKey].domains[dom]) || 0) + sec;
  const hourKey = String(new Date().getHours());
  log[dayKey].hours[hourKey] = (Number(log[dayKey].hours[hourKey]) || 0) + sec;
  store.set('screenTimeLog', log);
  return true;
}

const SCREEN_TIME_LIMIT_MAX_SEC = 24 * 3600;

function migrateScreenTimeLimitsToSeconds(store) {
  if (!store || store.get('screenTimeLimitsInSeconds')) return;
  const limits = store.get('screenTimeLimits') || {};
  const out = {};
  for (const [domain, value] of Object.entries(limits)) {
    const dom = String(domain || '')
      .trim()
      .toLowerCase()
      .replace(/^www\./, '');
    const min = Math.floor(Number(value) || 0);
    if (!dom || min <= 0) continue;
    out[dom] = Math.min(SCREEN_TIME_LIMIT_MAX_SEC, min * 60);
  }
  store.set('screenTimeLimits', out);
  store.set('screenTimeLimitsInSeconds', true);
}

function normalizeScreenTimeLimits(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [domain, seconds] of Object.entries(raw)) {
    const dom = String(domain || '')
      .trim()
      .toLowerCase()
      .replace(/^www\./, '');
    const sec = Math.floor(Number(seconds) || 0);
    if (!dom || sec <= 0) continue;
    out[dom] = Math.min(SCREEN_TIME_LIMIT_MAX_SEC, sec);
  }
  return out;
}

function axisTopDomains(counts, limit) {
  const rows = counts && typeof counts === 'object' ? counts : {};
  return Object.entries(rows)
    .map(([domain, total]) => ({ domain, total: Number(total) || 0 }))
    .sort((a, b) => b.total - a.total)
    .slice(0, limit);
}

ipcMain.handle('get-screen-time-stats', (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { enabled: false, days: [], topDomains: [] };
  const pid = getProfileIdForEvent(event);
  if (pid === 'incognito') return { enabled: false, days: [], topDomains: [] };
  const store = getProfileStore(pid);
  const enabled = !!store.get('screenTimeEnabled');
  const log = pruneScreenTimeLog(store.get('screenTimeLog') || {});
  const days = [];
  const now = new Date();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const key = axisScreenTimeDateKey(d.getTime());
    const entry = log[key] || { total: 0, domains: {} };
    const dayDomains = entry.domains && typeof entry.domains === 'object' ? entry.domains : {};
    const dayTop = axisTopDomains(dayDomains, 8);
    days.push({
      date: key,
      total: Number(entry.total) || 0,
      topDomains: dayTop
    });
  }
  const todayKey = axisScreenTimeDateKey();
  const todayEntry = log[todayKey] || { total: 0, domains: {}, hours: {} };
  const todayDomains = todayEntry.domains || {};
  const topDomains = axisTopDomains(todayDomains, 8);
  const hours = [];
  const hourMap = todayEntry.hours && typeof todayEntry.hours === 'object' ? todayEntry.hours : {};
  for (let h = 0; h < 24; h++) {
    hours.push(Number(hourMap[String(h)]) || 0);
  }
  migrateScreenTimeLimitsToSeconds(store);
  const limits = normalizeScreenTimeLimits(store.get('screenTimeLimits') || {});
  const rawBaselines = store.get('screenTimeLimitBaselines') || {};
  const limitBaselines = {};
  if (rawBaselines && typeof rawBaselines === 'object') {
    for (const [domain, seconds] of Object.entries(rawBaselines)) {
      const dom = String(domain || '')
        .trim()
        .toLowerCase()
        .replace(/^www\./, '');
      const sec = Math.max(0, Math.floor(Number(seconds) || 0));
      if (dom) limitBaselines[dom] = sec;
    }
  }
  const domainUsage = {};
  for (const [domain, total] of Object.entries(todayDomains)) {
    domainUsage[domain] = Number(total) || 0;
  }
  return {
    enabled,
    days,
    hours,
    topDomains,
    todayTotal: Number(todayEntry.total) || 0,
    limits,
    limitBaselines,
    domainUsage
  };
});

ipcMain.handle('record-screen-time-tick', (event, payload) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const pid = getProfileIdForEvent(event);
  if (pid === 'incognito') return false;
  const domain = payload?.domain;
  const seconds = payload?.seconds;
  return recordScreenTimeTick(pid, domain, seconds);
});

ipcMain.handle('clear-screen-time-data', (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const store = getProfileStore(getProfileIdForEvent(event));
  store.set('screenTimeLog', {});
  store.set('screenTimeLimitBaselines', {});
  return true;
});

// History management
ipcMain.handle('get-history', (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return [];
  return getHistoryItems(getProfileIdForEvent(event));
});

ipcMain.handle('filter-history', (event, query) => {
  if (!assertTrustedAxisIpcOrNull(event)) return [];
  const items = getHistoryItems(getProfileIdForEvent(event));
  const q = String(query || '').trim();
  if (!q) return items;
  const needle = q.toLowerCase();
  return items.filter((item) => {
    const title = String(item?.title || '').toLowerCase();
    const url = String(item?.url || '').toLowerCase();
    return title.includes(needle) || url.includes(needle);
  });
});

ipcMain.handle('add-history-item', (event, item) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const pid = getProfileIdForEvent(event);
  if (pid === 'incognito') return null;
  const history = getHistoryItems(pid);
  const newItem = {
    id: Date.now(),
    url: item.url,
    title: item.title,
    timestamp: new Date().toISOString(),
    favicon: item.favicon || ''
  };
  
  // Remove duplicate if exists
  const existingIndex = history.findIndex(h => h.url === item.url);
  if (existingIndex !== -1) {
    history.splice(existingIndex, 1);
  }
  
  // Add to beginning and cap at profile limit
  history.unshift(newItem);
  setHistoryItems(pid, history);
  return newItem;
});

ipcMain.handle('clear-history', (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  setHistoryItems(getProfileIdForEvent(event), []);
  return true;
});

ipcMain.handle('delete-history-item', (event, id) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const pid = getProfileIdForEvent(event);
  const history = getHistoryItems(pid);
  const filtered = history.filter((item) => item.id !== id);
  setHistoryItems(pid, filtered);
  return true;
});

// Downloads management (history of browser downloads)
ipcMain.handle('get-downloads', (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return [];
  return getDownloadItems(getProfileIdForEvent(event));
});

ipcMain.handle('get-active-downloads', () => {
  return listAxisActiveDownloads();
});

ipcMain.handle('cancel-active-download', (_event, axisId) => {
  const id = Number(axisId);
  if (!Number.isFinite(id) || id <= 0) return { ok: false, error: 'bad-id' };
  for (const item of axisActiveDownloadItems) {
    const meta = axisDownloadItemMeta.get(item);
    if (meta && meta.axisId === id) {
      try {
        item.cancel();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: String(err?.message || err) };
      }
    }
  }
  return { ok: false, error: 'not-found' };
});

ipcMain.handle('add-download', (event, downloadInfo) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const pid = getProfileIdForEvent(event);
  const downloads = getDownloadItems(pid);
  const newDownload = {
    id: Date.now(),
    url: downloadInfo.url,
    filename: downloadInfo.filename,
    path: downloadInfo.path,
    size: downloadInfo.size || 0,
    receivedBytes: 0,
    status: 'downloading',
    timestamp: new Date().toISOString()
  };
  
  downloads.unshift(newDownload);
  setDownloadItems(pid, downloads);
  return newDownload;
});

ipcMain.handle('update-download-progress', (event, id, progress) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const pid = getProfileIdForEvent(event);
  const downloads = getDownloadItems(pid);
  const download = downloads.find((d) => d.id === id);
  if (download) {
    download.receivedBytes = progress.receivedBytes;
    download.status = progress.status || download.status;
    setDownloadItems(pid, downloads);
  }
  return download;
});

ipcMain.handle('clear-downloads', (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  setDownloadItems(getProfileIdForEvent(event), []);
  return true;
});

ipcMain.handle('delete-download', (event, id) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const pid = getProfileIdForEvent(event);
  const downloads = getDownloadItems(pid);
  const filtered = downloads.filter((item) => item.id !== id);
  setDownloadItems(pid, filtered);
  return true;
});

// Library management - show files from common user folders (Downloads, Desktop, Documents, Pictures)
ipcMain.handle('get-library-items', async (event, locationKey = 'all') => {
  try {
    if (!assertTrustedAxisIpcOrNull(event)) return { baseDir: null, items: [] };
    const home = os.homedir();
    const locations = {
      downloads: path.join(home, 'Downloads'),
      desktop: path.join(home, 'Desktop'),
      documents: path.join(home, 'Documents'),
      pictures: path.join(home, 'Pictures')
    };

    const keys = locationKey === 'all' ? Object.keys(locations) : [locationKey];
    const items = [];
    let defaultBaseDir = null;

    // Prioritize desktop as default baseDir
    if (locationKey === 'all' || locationKey === 'desktop') {
      const desktopDir = locations.desktop;
      if (desktopDir) {
        try {
          await fs.promises.access(desktopDir, fs.constants.R_OK);
          defaultBaseDir = desktopDir;
        } catch {
          // Desktop not accessible, will use first available
        }
      }
    }

    for (const key of keys) {
      const baseDir = locations[key];
      if (!baseDir) continue;

      try {
        await fs.promises.access(baseDir, fs.constants.R_OK);
      } catch {
        continue;
      }

      if (!defaultBaseDir) defaultBaseDir = baseDir;

      const dirEntries = await fs.promises.readdir(baseDir, { withFileTypes: true });

      const folderItems = await Promise.all(
        dirEntries
          .filter(entry => !entry.name.startsWith('.')) // hide hidden files
          .map(async (entry) => {
            const fullPath = path.join(baseDir, entry.name);
            const stat = await fs.promises.stat(fullPath);
            const isDirectory = entry.isDirectory();
            const ext = path.extname(entry.name).toLowerCase();

            let kind = 'file';
            if (isDirectory) {
              kind = 'folder';
            } else if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.heic'].includes(ext)) {
              kind = 'image';
            } else if (['.mp4', '.mov', '.mkv', '.avi', '.webm'].includes(ext)) {
              kind = 'video';
            } else if (['.mp3', '.wav', '.flac', '.aac', '.ogg'].includes(ext)) {
              kind = 'audio';
            } else if (ext === '.pdf') {
              kind = 'pdf';
            } else if (['.doc', '.docx', '.pages', '.txt', '.md'].includes(ext)) {
              kind = 'document';
            }

            return {
              name: entry.name,
              path: fullPath,
              isDirectory,
              kind,
              size: stat.size,
              mtime: stat.mtimeMs,
              source: key
            };
          })
      );

      items.push(...folderItems);
    }

    // Sort by most recently modified first
    items.sort((a, b) => b.mtime - a.mtime);

    return { baseDir: defaultBaseDir, items };
  } catch (error) {
    console.error('get-library-items failed:', error);
    return { baseDir: null, items: [] };
  }
});

ipcMain.handle('open-library-item', async (event, fullPath) => {
  try {
    if (!assertTrustedAxisIpcOrNull(event)) return false;
    if (!fullPath || !isPathInsideAxisLibraryRoots(fullPath)) return false;
    await shell.openPath(path.resolve(fullPath));
    return true;
  } catch (error) {
    console.error('open-library-item failed:', error);
    return false;
  }
});

ipcMain.handle('show-item-in-folder', async (event, filePath) => {
  try {
    if (!assertTrustedAxisIpcOrNull(event)) return false;
    if (!filePath || !isPathInsideAxisLibraryRoots(filePath)) return false;
    shell.showItemInFolder(path.resolve(filePath));
    return true;
  } catch (error) {
    console.error('show-item-in-folder failed:', error);
    return false;
  }
});

function axisGuessMimeFromName(fileName = '') {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  const map = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.heic': 'image/heic',
    '.heif': 'image/heif',
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.json': 'application/json',
    '.csv': 'text/csv',
  };
  return map[ext] || 'application/octet-stream';
}

function axisIsAiChatImagePath(fileName = '') {
  return /\.(jpe?g|png|gif|webp|bmp|svg|ico|tiff?|tif|avif|heic|heif|jfif|pjpeg|apng)$/i.test(
    String(fileName || '')
  );
}

function axisIsAiChatTextPath(fileName = '') {
  return /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|ya?ml|toml|ini|cfg|conf|config|log|env|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|php|sh|zsh|bash|sql|lua|r|dart|vue|svelte|graphql|gql|proto|tf|hcl|dockerfile|makefile|cmake|tex|bib|rst|properties|gradle|plist|zig|v|sv|asm|s|patch|diff|ipynb|lock|gitignore|editorconfig|prettierrc|eslintrc|npmrc|nvmrc|rtf)$/i.test(
    String(fileName || '')
  );
}

function axisIsTrustedAiChatAttachmentPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  let resolved;
  try {
    resolved = path.resolve(filePath);
  } catch (_) {
    return false;
  }
  if (isPathInsideAxisLibraryRoots(resolved)) return true;
  try {
    const dl = path.resolve(app.getPath('downloads'));
    if (resolved === dl || resolved.startsWith(dl + path.sep)) return true;
  } catch (_) {}
  return false;
}

ipcMain.handle('read-ai-chat-attachment-path', async (event, filePath) => {
  try {
    if (!assertTrustedAxisIpcOrNull(event)) return null;
    if (!filePath || typeof filePath !== 'string') return null;
    const resolved = path.resolve(filePath);
    if (!axisIsTrustedAiChatAttachmentPath(resolved)) return null;
    const st = await fs.promises.stat(resolved).catch(() => null);
    if (!st || !st.isFile()) return null;
    const name = path.basename(resolved).slice(0, 120);
    if (axisIsAiChatImagePath(name)) {
      if (st.size > 15 * 1024 * 1024) return { ok: false, error: 'Image too large (max 15 MB).' };
      const buf = await fs.promises.readFile(resolved);
      const mimeType = axisGuessMimeFromName(name);
      return { ok: true, kind: 'blob', name, mimeType, base64: buf.toString('base64') };
    }
    if (axisIsAiChatTextPath(name)) {
      if (st.size > 2 * 1024 * 1024) return { ok: false, error: 'File too large (max 2 MB).' };
      const text = await fs.promises.readFile(resolved, 'utf8');
      if (text.includes('\u0000')) return { ok: false, error: `${name} is not a text file.` };
      return { ok: true, kind: 'text', name, text };
    }
    return { ok: false, error: 'Unsupported file type.' };
  } catch (error) {
    console.error('read-ai-chat-attachment-path failed:', error);
    return { ok: false, error: 'Could not read file.' };
  }
});

// Incognito window (optional initial URL to open in a new tab)
ipcMain.handle('open-incognito-window', (event, url) => {
  createIncognitoWindow(typeof url === 'string' && url.length > 0 ? url : null);
  return true;
});

ipcMain.handle('open-or-focus-incognito-window', () => {
  const focused = focusExistingIncognitoWindow();
  if (!focused) createIncognitoWindow();
  return true;
});

ipcMain.handle('open-or-focus-personal-window', () => {
  const focused = focusExistingPersonalWindow();
  if (!focused) createWindow({ profileId: AXIS_DEFAULT_PROFILE_ID });
  return true;
});

ipcMain.handle('check-for-updates', async (event) => {
  if (!isTrustedAxisIpcSender(event.sender)) return { ok: false };
  const win = getWindowFromSender(event.sender);
  syncMenuLocale(getProfileIdForEvent(event));
  return axisUpdateCheck.checkForUpdates({
    parentWindow: win && !win.isDestroyed() ? win : undefined
  });
});

ipcMain.handle('axis-update-get-status', (event) => {
  if (!isTrustedAxisIpcSender(event.sender)) return { available: false };
  return axisUpdateCheck.getUpdateStatus();
});

ipcMain.handle('axis-about-info', (event) => {
  if (!isTrustedAxisIpcSender(event.sender)) return null;
  const platformName =
    process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux';
  const version = app.getVersion();
  const electron = process.versions.electron || '';
  const chrome = process.versions.chrome || '';
  const arch = process.arch;
  const system = `${platformName} ${os.release()}`;
  const info = {
    name: 'Axis',
    version,
    electron,
    chrome,
    platform: process.platform,
    arch,
    system
  };
  return info;
});

ipcMain.handle('axis-update-restart', async (event) => {
  if (!isTrustedAxisIpcSender(event.sender)) return { ok: false };
  return axisUpdateCheck.applyAvailableUpdate();
});

ipcMain.handle('axis-set-auto-updates', (event, enabled) => {
  if (!isTrustedAxisIpcSender(event.sender)) return false;
  store.set('automaticUpdateChecks', enabled !== false);
  return store.get('automaticUpdateChecks', true) !== false;
});

ipcMain.handle('axis-update-dismiss', (event) => {
  if (!axisUpdateCheck.isShellIpc(event)) return { available: false };
  return axisUpdateCheck.dismissUpdateBanner();
});

ipcMain.handle('axis-window-get-fullscreen', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return false;
  return !!win.isFullScreen();
});

ipcMain.handle('open-external-url', async (event, url) => {
  if (!event?.sender || event.sender.isDestroyed()) return false;
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!/^https:\/\/[^\s<>"']+$/i.test(trimmed)) return false;
  try {
    await shell.openExternal(trimmed);
    return true;
  } catch (e) {
    console.error('open-external-url failed:', e);
    return false;
  }
});

ipcMain.handle('get-axis-session-recovery', () => ({
  lastExitClean: axisSessionLastExitClean
}));

function collectProfileTabRows(rows) {
  const out = [];
  const seen = new Set();
  for (const tab of rows) {
    const url = String(tab?.savedLinkUrl || tab?.url || '').trim();
    if (!/^https?:/i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const title = String(tab?.customTitle || tab?.title || url);
    out.push({ url, title: title.length > 48 ? `${title.slice(0, 47)}…` : title });
    if (out.length >= 12) break;
  }
  return out;
}

ipcMain.handle('list-foreign-profile-tabs', async (event, profileId) => {
  const id = sanitizeProfileId(profileId);
  if (!id || id === 'incognito') return [];
  const live = BrowserWindow.getAllWindows().find(
    (w) =>
      w &&
      !w.isDestroyed() &&
      w.webContents &&
      w.webContents !== event.sender &&
      sanitizeProfileId(w.__axisProfileId || AXIS_DEFAULT_PROFILE_ID) === id
  );
  if (live) {
    try {
      const tabs = await live.webContents.executeJavaScript(
        `(() => {
          try {
            const b = window.browser;
            if (!b || !b.tabs || typeof b.tabs.values !== 'function') return null;
            const out = [];
            const seen = new Set();
            for (const tab of b.tabs.values()) {
              if (!tab || tab.isFavoriteTab || tab.isSettings) continue;
              const url = String((tab.pinned && tab.savedLinkUrl) || tab.url || '').trim();
              if (!/^https?:/i.test(url) || seen.has(url)) continue;
              seen.add(url);
              const title = String(tab.customTitle || tab.title || url);
              out.push({ url, title: title.length > 48 ? title.slice(0, 47) + '\\u2026' : title });
              if (out.length >= 12) break;
            }
            return out;
          } catch (e) {
            return null;
          }
        })()`,
        true
      );
      if (Array.isArray(tabs)) return { tabs, live: true };
    } catch (_) {}
  }
  try {
    const store = getProfileStore(id);
    return {
      tabs: collectProfileTabRows(
        [].concat(store.get('pinnedTabs', []) || [], store.get('unpinnedTabs', []) || [])
      ),
      live: false
    };
  } catch (_) {
    return { tabs: [], live: false };
  }
});

ipcMain.handle('get-profile-bootstrap', async (_event, profileId) => {
  const id = sanitizeProfileId(profileId || AXIS_DEFAULT_PROFILE_ID);
  const profileStore = getProfileStore(id);
  const settings = await redactSettingsSecretsForExport(
    mergeGlobalSettingsIntoProfileSettings(profileStore.store)
  );
  return {
    settings,
    pinnedTabs: profileStore.get('pinnedTabs', []),
    tabGroups: profileStore.get('tabGroups', []),
    unpinnedTabs: profileStore.get('unpinnedTabs', []),
    unpinnedTabsRecovery: profileStore.get('unpinnedTabsRecovery', []),
    pinnedSidebarOrder: profileStore.get('pinnedSidebarOrder', []),
    favorites: profileStore.get('favorites', [])
  };
});

ipcMain.handle('get-profiles', () => {
  return listAxisProfiles();
});

ipcMain.handle('create-profile', (_event, payload) => {
  const { id, name } = allocateProfileId(payload?.name || payload?.id || 'New Profile');
  const icon = sanitizeProfileIcon(payload?.icon);
  ensureAxisProfile(id, name, icon);
  broadcastProfilesUpdated();
  return { id, name, icon };
});

ipcMain.handle('update-profile', (_event, payload) => {
  const id = sanitizeProfileId(payload?.id || payload?.profileId);
  const updates = {};
  if (payload?.name != null) updates.name = payload.name;
  if (payload?.icon != null) updates.icon = payload.icon;
  return updateAxisProfile(id, updates);
});

ipcMain.handle('reorder-profiles', (_event, orderedIds) => reorderAxisProfiles(orderedIds));

ipcMain.handle('delete-profile', async (_event, payload) => {
  const id = sanitizeProfileId(payload?.id || payload?.profileId);
  if (id === AXIS_DEFAULT_PROFILE_ID) {
    return { ok: false, error: 'The Personal profile cannot be deleted.' };
  }
  const profileName = getProfileName(id);
  if (payload?.skipChecks !== true) {
    const authed = await axisVerifyDeviceOwner(uiT('profile.deleteAuthReason'));
    if (!authed) return { ok: false, cancelled: true };
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message: uiT('profile.deleteNamed', { name: profileName }),
      detail: uiT('profile.deleteBodyNamed', { name: profileName }),
      buttons: [uiT('common.cancel'), uiT('profile.deleteConfirm')],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    });
    if (response !== 1) return { ok: false, cancelled: true };
  }
  try {
    const result = await deleteAxisProfile(id);
    return result;
  } catch (err) {
    return { ok: false, error: err?.message || 'Could not delete profile' };
  }
});

ipcMain.handle('list-trashed-profiles', () => profileTrash.listTrashedProfiles());

ipcMain.handle('restore-trashed-profile', async (_event, payload) => {
  try {
    const trashId = payload?.trashId || payload?.id;
    const restored = await profileTrash.restoreTrashedProfile(trashId);
    broadcastProfilesUpdated();
    return restored;
  } catch (err) {
    return { ok: false, error: err?.message || 'Could not restore profile' };
  }
});

ipcMain.handle('permanently-delete-trashed-profile', async (_event, payload) => {
  try {
    const trashId = payload?.trashId || payload?.id;
    return await profileTrash.permanentlyDeleteTrashedProfile(trashId);
  } catch (err) {
    return { ok: false, error: err?.message || 'Could not delete profile from trash' };
  }
});

ipcMain.handle('open-or-focus-profile-window', (event, profileId) => {
  openOrFocusProfileWindowById(profileId, event?.sender);
  return true;
});

ipcMain.handle('switch-profile-in-window', async (event, profileId) => {
  const win = getWindowFromSender(event?.sender);
  if (!win || win.isDestroyed() || win.__axisIsIncognito === true) {
    return { ok: false };
  }
  const fromProfileId = sanitizeProfileId(win.__axisProfileId || AXIS_DEFAULT_PROFILE_ID);
  const id = ensureAxisProfile(profileId || AXIS_DEFAULT_PROFILE_ID);
  const ok = await switchProfileInBrowserWindow(win, id);
  return { ok: !!ok, profileId: id, fromProfileId };
});

ipcMain.handle('get-current-profile-id', (event) => {
  return getProfileIdForEvent(event);
});

ipcMain.handle('axis-read-license-markdown', () => {
  const candidates = [
    path.join(__dirname, '..', 'LICENSE.md'),
    path.join(process.resourcesPath || '', 'LICENSE.md')
  ];
  for (const filePath of candidates) {
    if (!filePath) continue;
    try {
      if (fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf8');
    } catch (_) {}
  }
  return '';
});

ipcMain.handle('axis-read-changelog-markdown', () => {
  const candidates = [
    path.join(__dirname, '..', 'changelog.md'),
    path.join(process.resourcesPath || '', 'changelog.md')
  ];
  for (const filePath of candidates) {
    if (!filePath) continue;
    try {
      if (fs.existsSync(filePath)) return fs.readFileSync(filePath, 'utf8');
    } catch (_) {}
  }
  return '';
});

ipcMain.handle('get-whats-new-tab-load-url', (event) => {
  const filePath = path.join(__dirname, 'whats-new.html');
  const u = pathToFileURL(filePath);
  u.searchParams.set('embedded', '1');
  u.searchParams.set('profile', getProfileIdForEvent(event));
  return u.href;
});

ipcMain.handle('list-importable-browsers', () => listImportableBrowsers());

ipcMain.handle('list-importable-browsers-discovered', () => discoverImportableBrowsersAsync());

ipcMain.handle('list-browser-import-profiles', (_event, browserId) => {
  return listBrowserImportProfiles(browserId);
});

function axisIsDefaultBrowser() {
  try {
    const httpOk = app.isDefaultProtocolClient('http');
    const httpsOk = app.isDefaultProtocolClient('https');
    return !!(httpOk && httpsOk);
  } catch (_) {
    return false;
  }
}

ipcMain.handle('axis-get-default-browser-status', () => {
  return {
    isDefault: axisIsDefaultBrowser(),
    platform: process.platform
  };
});

ipcMain.handle('axis-set-as-default-browser', async () => {
  let registered = false;
  try {
    axisRegisterDefaultBrowserProtocolClients();
    registered = !!(app.isDefaultProtocolClient('http') || app.isDefaultProtocolClient('https'));
  } catch (_) {
    registered = false;
  }
  const isDefault = axisIsDefaultBrowser();
  return { ok: registered || isDefault, isDefault, registered };
});

ipcMain.handle('axis-open-default-browser-settings', async () => {
  try {
    if (process.platform === 'darwin') {
      await new Promise((resolve) => {
        exec('open "x-apple.systempreferences:com.apple.Default-Browser"', () => {
          exec(
            'open "x-apple.systempreferences:com.apple.preference.general"',
            () => resolve()
          );
        });
      });
      return { ok: true };
    }
    if (process.platform === 'win32') {
      await shell.openExternal('ms-settings:defaultapps');
      return { ok: true };
    }
    // Linux: best-effort; desktops vary.
    try {
      await shell.openExternal('xdg-settings');
    } catch (_) {}
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/** Folders the user explicitly chose via `pick-browser-profile-folder` this session. */
const axisAllowedImportFolders = new Set();

function rememberAxisAllowedImportFolder(folderPath) {
  try {
    const resolved = path.resolve(String(folderPath || ''));
    if (resolved) axisAllowedImportFolders.add(resolved);
    return resolved;
  } catch (_) {
    return '';
  }
}

function isAxisAllowedImportFolder(folderPath) {
  try {
    const resolved = path.resolve(String(folderPath || ''));
    return !!(resolved && axisAllowedImportFolders.has(resolved));
  } catch (_) {
    return false;
  }
}

ipcMain.handle('inspect-import-profile-folder', (event, folderPath) => {
  try {
    if (!assertTrustedAxisIpcOrNull(event)) {
      return { ok: false, error: 'IPC denied' };
    }
    if (!isAxisAllowedImportFolder(folderPath)) {
      return {
        ok: false,
        error: 'Choose a profile folder with the folder picker first.'
      };
    }
    return inspectCustomProfileFolder(path.resolve(String(folderPath || '')));
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
});

ipcMain.handle('pick-browser-profile-folder', async (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, cancelled: true };
  const win = getWindowFromSender(event?.sender);
  const result = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
    title: 'Choose a browser profile folder',
    properties: ['openDirectory']
  });
  if (result.canceled || !result.filePaths?.[0]) return { ok: false, cancelled: true };
  const picked = rememberAxisAllowedImportFolder(result.filePaths[0]);
  return { ok: true, path: picked };
});

ipcMain.handle('pick-browser-application', async (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, cancelled: true };
  const win = getWindowFromSender(event?.sender);
  if (process.platform !== 'darwin') {
    return { ok: false, error: 'Application picker is available on macOS only.' };
  }
  const result = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
    title: 'Choose a browser',
    defaultPath: '/Applications',
    properties: ['openFile'],
    filters: [{ name: 'Applications', extensions: ['app'] }]
  });
  if (result.canceled || !result.filePaths?.[0]) return { ok: false, cancelled: true };
  try {
    return resolveImportBrowserFromApplication(result.filePaths[0]);
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
});

ipcMain.handle('import-browser-profile', async (event, payload) => {
  try {
    if (!assertTrustedAxisIpcOrNull(event)) {
      return { ok: false, error: 'IPC denied' };
    }
    const body = payload && typeof payload === 'object' ? payload : {};
    const customPath = body.customProfilePath || body.customFolderPath || body.folderPath || body.profilePath || '';
    if (customPath && !isAxisAllowedImportFolder(customPath)) {
      return {
        ok: false,
        error: 'Choose a profile folder with the folder picker before importing.'
      };
    }
    return await importBrowserProfileData(
      {
        allocateProfileId,
        ensureAxisProfile,
        getProfileStore,
        normalizeFavoritesStoreList,
        broadcastProfilesUpdated,
        broadcastSettingsUpdated,
        sanitizeProfileIcon,
        ensureAxisVaultForProfile,
        cleanSitePermissionOverrides,
        broadcastExtensionsReady,
        installExtensionForProfileImport: async (profileId, spec) => {
          const pid = sanitizeProfileId(profileId);
          if (spec.folder) {
            return commitAxisExtensionInstall(spec.folder, pid);
          }
          if (spec.url) {
            return installExtensionFromStoreUrlOrId(spec.url, pid);
          }
          if (spec.id) {
            return installExtensionFromStoreUrlOrId(spec.id, pid);
          }
          throw new Error('Invalid extension import spec');
        }
      },
      body
    );
  } catch (e) {
    console.error('import-browser-profile failed:', e);
    return { ok: false, error: String(e?.message || e) };
  }
});

ipcMain.handle('preview-browser-import', (_event, payload) => {
  try {
    if (!assertTrustedAxisIpcOrNull(_event)) {
      return { ok: false, error: 'IPC denied' };
    }
    const body = payload && typeof payload === 'object' ? payload : {};
    const customPath =
      body.customProfilePath || body.customFolderPath || body.folderPath || body.profilePath || '';
    if (customPath && !isAxisAllowedImportFolder(customPath)) {
      return {
        ok: false,
        error: 'Choose a profile folder with the folder picker before previewing.'
      };
    }
    return previewBrowserImport(body);
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
});

ipcMain.handle('get-profile-global-settings', () => getProfileGlobalSettings());

ipcMain.handle('set-profile-global-setting', (_event, key, value) => {
  const result = setProfileGlobalSetting(key, value);
  if (result == null) return { ok: false };
  broadcastSettingsUpdated(null);
  return { ok: true, value: result };
});

ipcMain.handle('get-profiles-overview-for-window', (event) => ({
  profiles: getProfilesOverview(),
  currentProfileId: getProfileIdForEvent(event)
}));

ipcMain.handle('export-axis-profile', async (event, profileId) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, error: 'IPC denied' };
  const pid = sanitizeProfileId(profileId || getProfileIdForEvent(event));
  const meta = listAxisProfiles().find((p) => p.id === pid);
  const vault = ensureAxisVaultForProfile(pid).ensureLoaded();
  const payload = buildAxisProfileExportPayload(getProfileStore(pid), meta, vault);
  const win = getWindowFromSender(event?.sender);
  const safeName = String(meta?.name || pid).replace(/[^\w\s-]/g, '').trim() || 'profile';
  const result = await dialog.showSaveDialog(win && !win.isDestroyed() ? win : undefined, {
    title: 'Export Axis profile',
    defaultPath: `${safeName}-axis-profile.json`,
    filters: [{ name: 'Axis Profile', extensions: ['json'] }]
  });
  if (result.canceled || !result.filePath) return { ok: false, cancelled: true };
  await fs.promises.writeFile(result.filePath, JSON.stringify(payload, null, 2), 'utf8');
  return { ok: true, path: result.filePath };
});

ipcMain.handle('import-axis-profile-backup', async (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, error: 'IPC denied' };
  const win = getWindowFromSender(event?.sender);
  const result = await dialog.showOpenDialog(win && !win.isDestroyed() ? win : undefined, {
    title: 'Import Axis profile backup',
    properties: ['openFile'],
    filters: [{ name: 'Axis Profile', extensions: ['json'] }]
  });
  if (result.canceled || !result.filePaths?.[0]) return { ok: false, cancelled: true };
  try {
    const raw = await fs.promises.readFile(result.filePaths[0], 'utf8');
    const payload = JSON.parse(raw);
    const imported = importAxisProfileBackup(
      {
        allocateProfileId,
        ensureAxisProfile,
        getProfileStore,
        normalizeFavoritesStoreList,
        broadcastProfilesUpdated,
        sanitizeProfileIcon,
        ensureAxisVaultForProfile,
        cleanSitePermissionOverrides
      },
      payload
    );
    return imported;
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
});

ipcMain.handle('open-url-in-new-window', (event, url) => {
  if (typeof url === 'string' && isSafeHttpUrl(url)) {
    openUrlInNewBrowserWindow(url);
  }
  return true;
});

// Notes management
ipcMain.handle('get-notes', (event) => {
  if (!assertTrustedAxisIpcOrNull(event)) return [];
  return getNoteItems(getProfileIdForEvent(event));
});

ipcMain.handle('save-note', (event, note) => {
  if (!assertTrustedAxisIpcOrNull(event)) return null;
  const pid = getProfileIdForEvent(event);
  const notes = getNoteItems(pid);
  const existingIndex = notes.findIndex(n => n.id === note.id);
  
  if (existingIndex !== -1) {
    // Update existing note
    notes[existingIndex] = {
      ...notes[existingIndex],
      title: note.title,
      content: note.content,
      updatedAt: new Date().toISOString()
    };
  } else {
    // Add new note
    const newNote = {
      id: note.id || Date.now(),
      title: note.title || 'Untitled Note',
      content: note.content || '',
      createdAt: note.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    notes.unshift(newNote);
  }
  
  setNoteItems(pid, notes);
  return notes[existingIndex !== -1 ? existingIndex : 0];
});

ipcMain.handle('delete-note', (event, id) => {
  if (!assertTrustedAxisIpcOrNull(event)) return false;
  const pid = getProfileIdForEvent(event);
  const notes = getNoteItems(pid);
  const filtered = notes.filter((note) => note.id !== id);
  setNoteItems(pid, filtered);
  return true;
});

/** Native emoji / character picker (macOS Character Viewer, Windows emoji panel). */
function supportsNativeEmojiPanel() {
  return process.platform === 'darwin' || process.platform === 'win32';
}

/**
 * Open the system emoji panel after restoring focus to the field that opened the menu.
 * Without this, the context menu leaves focus on the wrong target and macOS IMK logs
 * `IMKCFRunLoopWakeUpReliable` (and insertion can miss the text box).
 */
function showNativeEmojiPanel(targetWebContents = null) {
  const run = () => {
    try {
      let wc =
        targetWebContents && !targetWebContents.isDestroyed() ? targetWebContents : null;
      if (!wc) {
        const focused = BrowserWindow.getFocusedWindow();
        wc = focused && !focused.isDestroyed() ? focused.webContents : null;
      }
      if (wc && !wc.isDestroyed()) {
        let hostWin = BrowserWindow.fromWebContents(wc);
        if (
          (!hostWin || hostWin.isDestroyed()) &&
          wc.hostWebContents &&
          !wc.hostWebContents.isDestroyed()
        ) {
          hostWin = BrowserWindow.fromWebContents(wc.hostWebContents);
        }
        if (hostWin && !hostWin.isDestroyed()) {
          try {
            hostWin.focus();
          } catch (_) {}
        }
        try {
          wc.focus();
        } catch (_) {}
        const hostWc =
          wc.hostWebContents && !wc.hostWebContents.isDestroyed()
            ? wc.hostWebContents
            : wc;
        try {
          if (hostWc && !hostWc.isDestroyed()) {
            hostWc.send('axis-refocus-editable-for-emoji');
          }
        } catch (_) {}
      }
      if (typeof app.showEmojiPanel === 'function') app.showEmojiPanel();
    } catch (_) {}
  };
  // Menu teardown runs after the click handler; wait so IMK attaches to the field.
  setTimeout(run, 30);
}

/** Append “Emoji and Symbols” for editable text fields (same idea as Chrome / Safari). */
function appendEmojiAndSymbolsMenuItems(template, targetWebContents = null) {
  if (!supportsNativeEmojiPanel() || !Array.isArray(template)) return;
  const last = template[template.length - 1];
  if (!last || last.type !== 'separator') {
    template.push({ type: 'separator' });
  }
  template.push({
    label: uiT('menu.emoji'),
    click: () => showNativeEmojiPanel(targetWebContents)
  });
}

// Sidebar context menu - creation actions, then chrome (toggle / position)
ipcMain.handle('show-sidebar-context-menu', async (event, x, y, chromeOpts) => {
  syncMenuLocale(getProfileIdForEvent(event));
  const opts =
    chromeOpts && typeof chromeOpts === 'object'
      ? chromeOpts
      : {
          isRight: !!chromeOpts,
          tabBarLayout: 'side',
          sidebarHidden: false
        };
  const { isRight, tabBarLayout } = opts;
  const layout = normalizeGlobalTabBarLayout(tabBarLayout);
  const horizontal = layout === 'top' || layout === 'bottom';
  const toggleLabel = uiT('menu.toggleTabBar');
  const placementSubmenu = horizontal
    ? [
        {
          label: uiT('settings.tabBarLayout.top'),
          type: 'checkbox',
          checked: layout === 'top',
          click: () => {
            if (layout !== 'top') {
              event.sender.send('sidebar-context-menu-action', 'tab-bar-layout-top');
            }
          }
        },
        {
          label: uiT('settings.tabBarLayout.bottom'),
          type: 'checkbox',
          checked: layout === 'bottom',
          click: () => {
            if (layout !== 'bottom') {
              event.sender.send('sidebar-context-menu-action', 'tab-bar-layout-bottom');
            }
          }
        },
        { type: 'separator' },
        {
          label: uiT('settings.tabBarLayout.side'),
          type: 'checkbox',
          checked: false,
          click: () => {
            event.sender.send('sidebar-context-menu-action', 'tab-bar-layout-side');
          }
        }
      ]
    : [
        {
          label: uiT('menu.tabBarOnLeft'),
          type: 'checkbox',
          checked: !isRight,
          click: () => {
            if (isRight) {
              event.sender.send('sidebar-context-menu-action', 'tab-bar-side-left');
            }
          }
        },
        {
          label: uiT('menu.tabBarOnRight'),
          type: 'checkbox',
          checked: isRight,
          click: () => {
            if (!isRight) {
              event.sender.send('sidebar-context-menu-action', 'tab-bar-side-right');
            }
          }
        },
        { type: 'separator' },
        {
          label: uiT('settings.tabBarLayout.top'),
          type: 'checkbox',
          checked: false,
          click: () => {
            event.sender.send('sidebar-context-menu-action', 'tab-bar-layout-top');
          }
        },
        {
          label: uiT('settings.tabBarLayout.bottom'),
          type: 'checkbox',
          checked: false,
          click: () => {
            event.sender.send('sidebar-context-menu-action', 'tab-bar-layout-bottom');
          }
        }
      ];
  const template = [
    {
      label: uiT('chrome.newTab'),
      click: () => {
        event.sender.send('sidebar-context-menu-action', 'new-tab');
      }
    },
    {
      label: uiT('chrome.newTabGroup'),
      click: () => {
        event.sender.send('sidebar-context-menu-action', 'new-tab-group');
      }
    },
    {
      label: uiT('chrome.newIncognito'),
      click: () => {
        event.sender.send('sidebar-context-menu-action', 'new-incognito-tab');
      }
    },
    { type: 'separator' },
    ...(Array.isArray(opts.foreignTabs) && opts.foreignTabs.length
      ? [
          {
            label: uiT('menu.openFromProfile'),
            submenu: opts.foreignTabs.map((p) => ({
              label: p.name,
              submenu: (Array.isArray(p.tabs) ? p.tabs : []).map((t) => ({
                label: t.title || t.url,
                click: () => {
                  event.sender.send('sidebar-context-menu-action', 'open-foreign-tab', {
                    url: t.url,
                    profileId: p.id
                  });
                }
              }))
            }))
          },
          { type: 'separator' }
        ]
      : []),
    {
      label: toggleLabel,
      click: () => {
        event.sender.send('sidebar-context-menu-action', 'toggle-sidebar');
      }
    },
    {
      label: uiT('menu.tabBarPlacement'),
      submenu: placementSubmenu
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  const window = BrowserWindow.fromWebContents(event.sender);

  menu.popup({ window });

  return true;
});

// Persist a custom dictionary word across every Axis session so it survives restarts and
// applies to both normal and incognito windows.
ipcMain.handle('add-to-spellcheck-dictionary', async (_event, word) => {
  return addWordToAllSpellCheckerDictionaries(word);
});

// Webpage context menu - spelling (editable) → link → image → navigation → edit → selection tools → page
ipcMain.handle('show-webpage-context-menu', async (event, x, y, contextInfo) => {
  syncMenuLocale(getProfileIdForEvent(event));
  const ctx = contextInfo || {};
  const template = [];

  // Pull the freshest cached `context-menu` params from any guest <webview> that
  // belongs to the caller. Electron's `context-menu` event on macOS webview guests
  // returns empty `misspelledWord` / `dictionarySuggestions` even when Chromium is
  // flagging a word, so we also run our own nspell check below.
  let guest = null;
  let cached = null;
  try {
    const { webContents } = require('electron');
    const guestId = Number(ctx.guestWebContentsId || 0);
    if (guestId > 0) {
      const specific = webContents.fromId(guestId);
      if (specific && !specific.isDestroyed()) {
        guest = specific;
        if (specific.__axisLastContextMenuParams) cached = specific.__axisLastContextMenuParams;
      }
    }
    if (!guest || !cached) {
      const all = webContents.getAllWebContents();
      let bestWc = null;
      let bestAt = 0;
      for (const wc of all) {
        if (!wc || wc.isDestroyed() || !wc.__axisLastContextMenuParams) continue;
        const host = wc.hostWebContents;
        if (host && host.id === event.sender.id) {
          const at = wc.__axisLastContextMenuParams.at || 0;
          if (at > bestAt) { bestWc = wc; bestAt = at; }
        }
      }
      if (bestWc) {
        guest = guest || bestWc;
        cached = cached || bestWc.__axisLastContextMenuParams;
      }
    }
    if (cached && Date.now() - (cached.at || 0) < 2500) {
      if (cached.isEditable) ctx.isEditable = true;
      if (!ctx.misspelledWord && cached.misspelledWord) ctx.misspelledWord = cached.misspelledWord;
      if ((!Array.isArray(ctx.dictionarySuggestions) || ctx.dictionarySuggestions.length === 0)
          && Array.isArray(cached.dictionarySuggestions) && cached.dictionarySuggestions.length) {
        ctx.dictionarySuggestions = cached.dictionarySuggestions.slice();
      }
      if (typeof cached.x === 'number') ctx.x = cached.x;
      if (typeof cached.y === 'number') ctx.y = cached.y;
      if (!ctx.selectionText && cached.selectionText) ctx.selectionText = cached.selectionText;
    }
  } catch (_) {}

  // Manual spellcheck fallback: when editable + no flagged word from Chromium, extract
  // the word under the cursor from the guest and check it with nspell + dictionary-en.
  // `__axisReplaceWord` is carried along so `replace-misspelling` knows which word to
  // swap if the menu item is clicked.
  ctx.__axisReplaceWord = '';
  try {
    if (ctx.isEditable && guest && !guest.isDestroyed()) {
      const haveNativeMisspell = typeof ctx.misspelledWord === 'string' && ctx.misspelledWord.trim().length > 0;
      if (!haveNativeMisspell) {
        await ensureSpellEngineLoaded();
        if (axisSpellEngine) {
          const cx = Number(ctx.x) || 0;
          const cy = Number(ctx.y) || 0;
          let candidate = (typeof ctx.selectionText === 'string' ? ctx.selectionText.trim() : '');
          if (!candidate || /\s/.test(candidate)) {
            candidate = await getWordAtGuestPoint(guest, cx, cy);
          }
          const cleaned = String(candidate || '').replace(/^[^A-Za-z'\-]+|[^A-Za-z'\-]+$/g, '');
          if (cleaned && /[A-Za-z]/.test(cleaned) && isWordMisspelled(cleaned)) {
            ctx.misspelledWord = cleaned;
            ctx.dictionarySuggestions = getSpellSuggestions(cleaned, 6);
            ctx.__axisReplaceWord = cleaned;
          }
        }
      }
    }
  } catch (error) {
    console.warn('[axis:spell] manual check failed:', error);
  }

  // --- Spelling suggestions (editable field + misspelled word)
  const misspelled = typeof ctx.misspelledWord === 'string' ? ctx.misspelledWord.trim() : '';
  const suggestions = Array.isArray(ctx.dictionarySuggestions) ? ctx.dictionarySuggestions : [];
  const manualReplaceWord = typeof ctx.__axisReplaceWord === 'string' ? ctx.__axisReplaceWord : '';
  if (ctx.isEditable && misspelled) {
    if (suggestions.length > 0) {
      const MAX_SUGGESTIONS = 6;
      for (const suggestion of suggestions.slice(0, MAX_SUGGESTIONS)) {
        const replacement = String(suggestion || '');
        if (!replacement) continue;
        template.push({
          label: replacement,
          click: () => {
            event.sender.send('webpage-context-menu-action', 'replace-misspelling', {
              replacement,
              manualReplaceWord
            });
          }
        });
      }
    } else {
      template.push({ label: uiT('menu.noSpelling'), enabled: false });
    }
    template.push({
      label: uiT('menu.addToDictionary'),
      click: () => {
        event.sender.send('webpage-context-menu-action', 'add-to-dictionary', { word: misspelled });
      }
    });
    template.push({ type: 'separator' });
  }

  // --- Link (target hit is a link)
  if (ctx.linkURL && ctx.linkURL.length > 0) {
    template.push({
      label: uiT('menu.openLinkNewTab'),
      click: () => {
        event.sender.send('webpage-context-menu-action', 'open-link-new-tab', { linkURL: ctx.linkURL });
      }
    });
    if (ctx.split && ctx.split.canAddPane) {
      const profiles = Array.isArray(ctx.split.profiles) ? ctx.split.profiles : [];
      template.push({
        label: uiT('menu.splitOpenLink'),
        click: () => {
          event.sender.send('webpage-context-menu-action', 'open-link-split', { linkURL: ctx.linkURL });
        }
      });
      if (profiles.length > 0) {
        template.push({
          label: uiT('menu.splitOpenLinkAs'),
          submenu: profiles.map((p) => ({
            label: p.name,
            click: () => {
              event.sender.send('webpage-context-menu-action', 'open-link-split', {
                linkURL: ctx.linkURL,
                profileId: p.id
              });
            }
          }))
        });
      }
    }
    if (isSafeHttpUrl(ctx.linkURL)) {
      template.push({
        label: uiT('menu.openLinkNewWindow'),
        click: () => {
          openUrlInNewBrowserWindow(ctx.linkURL);
        }
      });
      template.push({
        label: uiT('menu.openLinkIncognito'),
        click: () => {
          createIncognitoWindow(ctx.linkURL);
        }
      });
    }
    template.push({
      label: uiT('menu.copyLink'),
      click: () => {
        event.sender.send('webpage-context-menu-action', 'copy-link', { linkURL: ctx.linkURL });
      }
    });
    template.push({ type: 'separator' });
  }

  // --- Image
  if (ctx.mediaType === 'image' && ctx.srcURL) {
    template.push({
      label: uiT('menu.openImageNewTab'),
      click: () => {
        event.sender.send('webpage-context-menu-action', 'open-image-new-tab', {
          srcURL: ctx.srcURL,
          pageURL: typeof ctx.pageURL === 'string' ? ctx.pageURL : ''
        });
      }
    });
    template.push({
      label: uiT('menu.saveImage'),
      click: () => {
        event.sender.send('webpage-context-menu-action', 'save-image', {
          srcURL: ctx.srcURL,
          guestWebContentsId: Number(ctx.guestWebContentsId) || 0
        });
      }
    });
    template.push({
      label: uiT('menu.copyImage'),
      click: () => {
        event.sender.send('webpage-context-menu-action', 'copy-image', {
          x: ctx.x || 0,
          y: ctx.y || 0,
          guestWebContentsId: Number(ctx.guestWebContentsId) || 0
        });
      }
    });
    template.push({
      label: uiT('menu.copyImageUrl'),
      click: () => {
        event.sender.send('webpage-context-menu-action', 'copy-image-url', {
          srcURL: ctx.srcURL,
          pageURL: typeof ctx.pageURL === 'string' ? ctx.pageURL : ''
        });
      }
    });
    template.push({ type: 'separator' });
  }

  // --- Navigation
  template.push({
    label: uiT('menu.back'),
    enabled: ctx.canGoBack || false,
    click: () => {
      event.sender.send('webpage-context-menu-action', 'back');
    }
  });
  template.push({
    label: uiT('menu.forward'),
    enabled: ctx.canGoForward || false,
    click: () => {
      event.sender.send('webpage-context-menu-action', 'forward');
    }
  });
  template.push({
    label: uiT('menu.reload'),
    click: () => {
      event.sender.send('webpage-context-menu-action', 'reload');
    }
  });
  template.push({ type: 'separator' });

  // --- Split view (page-level)
  if (ctx.split && typeof ctx.split === 'object') {
    const sp = ctx.split;
    const profiles = Array.isArray(sp.profiles) ? sp.profiles : [];
    const sub = [];
    const foreignTabs = Array.isArray(sp.foreignTabs) ? sp.foreignTabs : [];
    if (foreignTabs.length && sp.canAddPane) {
      sub.push({
        label: uiT('menu.splitWithForeign'),
        submenu: foreignTabs.map((p) => ({
          label: p.name,
          submenu: (Array.isArray(p.tabs) ? p.tabs : []).map((t) => ({
            label: t.title || t.url,
            click: () => {
              event.sender.send('webpage-context-menu-action', 'open-page-split', {
                pageURL: t.url,
                profileId: p.id
              });
            }
          }))
        }))
      });
    }
    if (sp.pageURL && /^https?:/i.test(sp.pageURL)) {
      sub.push({
        label: uiT('menu.splitOpenPage'),
        enabled: !!sp.canAddPane,
        click: () => {
          event.sender.send('webpage-context-menu-action', 'open-page-split', { pageURL: sp.pageURL });
        }
      });
      if (profiles.length > 0) {
        sub.push({
          label: uiT('menu.splitOpenPageAs'),
          enabled: !!sp.canAddPane,
          submenu: profiles.map((p) => ({
            label: p.name,
            click: () => {
              event.sender.send('webpage-context-menu-action', 'open-page-split', {
                pageURL: sp.pageURL,
                profileId: p.id
              });
            }
          }))
        });
      }
    }
    if (sp.inSplit) {
      if (sub.length) sub.push({ type: 'separator' });
      sub.push({
        label: uiT('menu.splitMoveLeft'),
        enabled: !!sp.canMoveLeft,
        click: () => event.sender.send('webpage-context-menu-action', 'split-move-left')
      });
      sub.push({
        label: uiT('menu.splitMoveRight'),
        enabled: !!sp.canMoveRight,
        click: () => event.sender.send('webpage-context-menu-action', 'split-move-right')
      });
      sub.push({ type: 'separator' });
      sub.push({
        label: uiT('menu.splitRemove'),
        click: () => event.sender.send('webpage-context-menu-action', 'split-remove')
      });
      sub.push({
        label: uiT('menu.splitUnsplitAll'),
        click: () => event.sender.send('webpage-context-menu-action', 'split-unsplit-all')
      });
      sub.push({
        label: uiT('menu.splitClose', { n: sp.splitCount || 0 }),
        click: () => event.sender.send('webpage-context-menu-action', 'split-close')
      });
    }
    if (sub.length) {
      template.push({ label: uiT('menu.splitView'), submenu: sub });
      template.push({ type: 'separator' });
    }
  }

  // --- Edit
  template.push({
    label: uiT('menu.cut'),
    enabled: ctx.canCut || ctx.isEditable || false,
    click: () => {
      event.sender.send('webpage-context-menu-action', 'cut');
    }
  });
  template.push({
    label: uiT('menu.copy'),
    enabled: ctx.canCopy || (ctx.hasSelection && ctx.selectionText && ctx.selectionText.length > 0) || false,
    click: () => {
      event.sender.send('webpage-context-menu-action', 'copy');
    }
  });
  template.push({
    label: uiT('menu.paste'),
    enabled: ctx.canPaste || ctx.isEditable || false,
    click: () => {
      event.sender.send('webpage-context-menu-action', 'paste');
    }
  });
  template.push({
    label: uiT('menu.pasteMatchStyle'),
    enabled: ctx.canPaste || ctx.isEditable || false,
    click: () => {
      event.sender.send('webpage-context-menu-action', 'paste-match-style');
    }
  });
  template.push({
    label: uiT('menu.selectAll'),
    click: () => {
      event.sender.send('webpage-context-menu-action', 'select-all');
    }
  });

  if (ctx.isEditable) {
    appendEmojiAndSymbolsMenuItems(template, guest && !guest.isDestroyed() ? guest : event.sender);
  }

  // --- Selection (search + speech)
  if (ctx.hasSelection && ctx.selectionText && ctx.selectionText.length > 0) {
    template.push({ type: 'separator' });
    let displayText = ctx.selectionText.trim();
    if (displayText.length > 20) {
      displayText = displayText.substring(0, 20) + '...';
    }
    template.push({
      label: uiT('menu.searchFor', { text: displayText }),
      click: () => {
        event.sender.send('webpage-context-menu-action', 'search-selection', { selectionText: ctx.selectionText });
      }
    });

    if (ctx.speechEnabled !== false) {
      template.push({
        label: uiT('menu.speech'),
        enabled: !!ctx.selectionText && ctx.selectionText.trim().length > 0,
        submenu: [
          {
            label: uiT('menu.startSpeaking'),
            enabled: !ctx.isSpeaking,
            click: () => {
              event.sender.send('webpage-context-menu-action', 'speech-start', {
                selectionText: ctx.selectionText
              });
            }
          },
          {
            label: uiT('menu.stopSpeaking'),
            enabled: !!ctx.isSpeaking,
            click: () => {
              event.sender.send('webpage-context-menu-action', 'speech-stop');
            }
          }
        ]
      });
    }
  }

  template.push({ type: 'separator' });

  // --- Page
  if (ctx.canUpdateSavedLink) {
    const updateLabel = ctx.savedLinkKind === 'favorite'
      ? 'Update Favorite to This Page'
      : 'Update Pinned Link to This Page';
    template.push({
      label: updateLabel,
      click: () => {
        event.sender.send('webpage-context-menu-action', 'update-saved-link');
      }
    });
    template.push({ type: 'separator' });
  }

  template.push({
    label: uiT('menu.copyPageUrl'),
    click: () => {
      event.sender.send('webpage-context-menu-action', 'copy-url');
    }
  });
  template.push({
    label: uiT('menu.copyUrlMarkdown'),
    click: () => {
      event.sender.send('webpage-context-menu-action', 'copy-url-markdown');
    }
  });
  template.push({
    label: uiT('menu.print'),
    click: () => {
      event.sender.send('webpage-context-menu-action', 'print');
    }
  });
  template.push({
    label: uiT('menu.inspect'),
    click: () => {
      const hasXY =
        typeof ctx.x === 'number' &&
        !Number.isNaN(ctx.x) &&
        typeof ctx.y === 'number' &&
        !Number.isNaN(ctx.y);
      event.sender.send('webpage-context-menu-action', 'inspect', hasXY ? { x: ctx.x, y: ctx.y } : {});
    }
  });
  
  const menu = Menu.buildFromTemplate(template);
  const window = BrowserWindow.fromWebContents(event.sender);

  menu.popup({ window });

  return true;
});

/** Save image from guest context menu - uses webview session (cookies) via `downloadURL`. */
ipcMain.handle('save-image-from-url', async (event, payload) => {
  const { webContents } = require('electron');
  const url = typeof payload?.url === 'string' ? payload.url.trim() : '';
  const guestId = Number(payload?.guestWebContentsId) || 0;
  if (!url) return { ok: false, error: 'no-url' };
  try {
    const guest = guestId > 0 ? webContents.fromId(guestId) : null;
    if (guest && !guest.isDestroyed()) {
      axisSignalDownloadActivitySoon();
      guest.downloadURL(url);
      axisSignalDownloadActivitySoon();
      return { ok: true };
    }
    const win = BrowserWindow.fromWebContents(event.sender);
    const wc = win && !win.isDestroyed() ? win.webContents : null;
    if (wc && !wc.isDestroyed()) {
      axisSignalDownloadActivitySoon();
      wc.downloadURL(url);
      axisSignalDownloadActivitySoon();
      return { ok: true };
    }
    return { ok: false, error: 'no-webcontents' };
  } catch (err) {
    console.error('save-image-from-url:', err);
    return { ok: false, error: String(err?.message || err) };
  }
});

/** Copy image at (x,y) in a guest webview - more reliable than `<webview>.copyImageAt` in some cases. */
ipcMain.handle('copy-image-at-guest', async (_event, payload) => {
  const { webContents } = require('electron');
  const guestId = Number(payload?.guestWebContentsId) || 0;
  const x = Math.round(Number(payload?.x) || 0);
  const y = Math.round(Number(payload?.y) || 0);
  if (guestId <= 0) return { ok: false, error: 'no-guest' };
  try {
    const guest = webContents.fromId(guestId);
    if (!guest || guest.isDestroyed()) return { ok: false, error: 'destroyed' };
    guest.copyImageAt(x, y);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

/** When `navigator.clipboard` / `execCommand` fail (common right after a native context menu). */
ipcMain.handle('write-clipboard-text', (event, text) => {
  try {
    if (!assertTrustedAxisIpcOrNull(event)) return { ok: false, error: 'IPC denied' };
    if (typeof text !== 'string') return { ok: false, error: 'not-string' };
    clipboard.writeText(text);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
});

// URL bar - standard edit cluster, then navigation (paste and go)
ipcMain.handle('show-urlbar-context-menu', async (event, x, y, contextInfo) => {
  syncMenuLocale(getProfileIdForEvent(event));
  const ctx = contextInfo || {};
  const clipText = (clipboard.readText() || '').trim();
  const canPasteAndGo = clipText.length > 0;
  const template = [
    {
      label: uiT('menu.cut'),
      enabled: !!ctx.isEditable,
      click: () => {
        event.sender.send('urlbar-context-menu-action', 'cut');
      }
    },
    {
      label: uiT('menu.copy'),
      enabled: !!ctx.hasSelection,
      click: () => {
        event.sender.send('urlbar-context-menu-action', 'copy');
      }
    },
    {
      label: uiT('menu.paste'),
      enabled: canPasteAndGo,
      click: () => {
        event.sender.send('urlbar-context-menu-action', 'paste', { text: clipboard.readText() || '' });
      }
    },
    {
      label: uiT('menu.pasteMatchStyle'),
      enabled: canPasteAndGo,
      click: () => {
        event.sender.send('urlbar-context-menu-action', 'paste-match-style');
      }
    },
    {
      label: uiT('menu.selectAll'),
      click: () => {
        event.sender.send('urlbar-context-menu-action', 'select-all');
      }
    }
  ];
  appendEmojiAndSymbolsMenuItems(template, event.sender);
  template.push(
    { type: 'separator' },
    {
      label: uiT('menu.pasteAndGo'),
      enabled: canPasteAndGo,
      click: () => {
        event.sender.send('urlbar-context-menu-action', 'paste-and-go', { text: clipboard.readText() || '' });
      }
    }
  );
  
  const menu = Menu.buildFromTemplate(template);
  const window = BrowserWindow.fromWebContents(event.sender);
  menu.popup({ window });
  return true;
});

/** Shell text fields (search, chat, find, rename, etc.) - standard edit + emoji. */
ipcMain.handle('show-editable-context-menu', async (event, _x, _y, contextInfo) => {
  syncMenuLocale(getProfileIdForEvent(event));
  const ctx = contextInfo || {};
  const template = [
    {
      label: uiT('menu.cut'),
      enabled: ctx.canCut !== false && !!ctx.isEditable,
      role: 'cut'
    },
    {
      label: uiT('menu.copy'),
      enabled: ctx.canCopy !== false && (!!ctx.hasSelection || !!ctx.isEditable),
      role: 'copy'
    },
    {
      label: uiT('menu.paste'),
      enabled: ctx.canPaste !== false && !!ctx.isEditable,
      role: 'paste'
    },
    {
      label: uiT('menu.selectAll'),
      role: 'selectAll'
    }
  ];
  appendEmojiAndSymbolsMenuItems(template, event.sender);
  const menu = Menu.buildFromTemplate(template);
  const window = BrowserWindow.fromWebContents(event.sender);
  menu.popup({ window });
  return true;
});

// Tab - identity & tab actions, grouping, then destructive close
ipcMain.handle('show-tab-context-menu', async (event, x, y, tabInfo) => {
  syncMenuLocale(getProfileIdForEvent(event));
  const info = tabInfo || {};
  const template = [
    {
      label: uiT('menu.renameTab'),
      click: () => {
        event.sender.send('tab-context-menu-action', 'rename');
      }
    },
    {
      label: uiT('menu.duplicateTab'),
      click: () => {
        event.sender.send('tab-context-menu-action', 'duplicate');
      }
    }
  ];
  if (!info.isIncognito) {
    template.push({
      label: info.isPinned ? uiT('menu.unpinTab') : uiT('menu.pinTab'),
      click: () => {
        event.sender.send('tab-context-menu-action', 'toggle-pin');
      }
    });
  }
  template.push(
    {
      label: info.isMuted ? uiT('menu.unmuteTab') : uiT('menu.muteTab'),
      click: () => {
        event.sender.send('tab-context-menu-action', 'toggle-mute');
      }
    },
    {
      label: uiT('menu.changeIcon'),
      click: () => {
        event.sender.send('tab-context-menu-action', 'change-icon');
      }
    },
    {
      label: uiT('menu.resetIcon'),
      enabled: !!info.hasCustomIcon,
      click: () => {
        event.sender.send('tab-context-menu-action', 'reset-icon');
      }
    }
  );
  if (!info.isIncognito) {
    template.push({
      label: uiT('menu.addFavorite'),
      click: () => {
        event.sender.send('tab-context-menu-action', 'add-to-favorites');
      }
    });
  }
  if (info.canUpdateSavedLink) {
    const updateLabel = info.savedLinkKind === 'favorite'
      ? 'Update Favorite to This Page'
      : 'Update Pinned Link to This Page';
    template.push({
      label: updateLabel,
      click: () => {
        event.sender.send('tab-context-menu-action', 'update-saved-link');
      }
    });
  }

  const tabGroups = info.tabGroups || [];
  const inGroupId = info.tabGroupId;
  const inGroup = inGroupId != null && inGroupId !== '';

  if (inGroup) {
    template.push({
      label: uiT('menu.removeFromGroup'),
      click: () => {
        event.sender.send('tab-context-menu-action', 'remove-from-tab-group', { tabGroupId: inGroupId });
      }
    });
    const otherGroups = tabGroups.filter((g) => String(g.id) !== String(inGroupId));
    if (otherGroups.length > 0) {
      template.push({
        label: uiT('menu.moveToGroup'),
        submenu: otherGroups.map((g) => ({
          label: g.name,
          click: () => {
            event.sender.send('tab-context-menu-action', 'move-to-tab-group', { tabGroupId: g.id });
          }
        }))
      });
    }
  } else if (tabGroups.length > 0) {
    template.push({
      label: uiT('menu.addToGroup'),
      submenu: tabGroups.map((g) => ({
        label: g.name,
        click: () => {
          event.sender.send('tab-context-menu-action', 'add-to-tab-group', { tabGroupId: g.id });
        }
      }))
    });
  }

  template.push({ type: 'separator' });
  // --- Split view
  {
    const sp = info.split && typeof info.split === 'object' ? info.split : null;
    const sendSplit = (action, data) => () => {
      event.sender.send('tab-context-menu-action', action, data || {});
    };
    if (sp) {
      const splitSub = [];
      if (!sp.isCurrent) {
        splitSub.push({
          label: uiT('menu.splitWithCurrent'),
          enabled: !!sp.canSplitWithCurrent,
          click: sendSplit('split-with-current')
        });
      }
      const foreignTabs = Array.isArray(sp.foreignTabs) ? sp.foreignTabs : [];
      if (foreignTabs.length && sp.canAddPane) {
        splitSub.push({
          label: uiT('menu.splitWithForeign'),
          submenu: foreignTabs.map((p) => ({
            label: p.name,
            submenu: (Array.isArray(p.tabs) ? p.tabs : []).map((t) => ({
              label: t.title || t.url,
              click: sendSplit('split-with-foreign-tab', { profileId: p.id, url: t.url })
            }))
          }))
        });
      }
      const profiles = Array.isArray(sp.profiles) ? sp.profiles : [];
      if (profiles.length > 0) {
        splitSub.push({
          label: uiT('menu.splitOpenAs'),
          enabled: !!sp.canAddPane,
          submenu: profiles.map((p) => ({
            label: p.name,
            click: sendSplit('split-open-as', { profileId: p.id })
          }))
        });
      }
      if (sp.inSplit) {
        splitSub.push({ type: 'separator' });
        splitSub.push({
          label: uiT('menu.splitMoveLeft'),
          enabled: !!sp.canMoveLeft,
          click: sendSplit('split-move-left')
        });
        splitSub.push({
          label: uiT('menu.splitMoveRight'),
          enabled: !!sp.canMoveRight,
          click: sendSplit('split-move-right')
        });
        splitSub.push({ type: 'separator' });
        splitSub.push({ label: uiT('menu.splitRemove'), click: sendSplit('split-remove') });
        splitSub.push({ label: uiT('menu.splitUnsplitAll'), click: sendSplit('split-unsplit-all') });
        splitSub.push({
          label: uiT('menu.splitClose', { n: sp.splitCount || 0 }),
          click: sendSplit('split-close')
        });
      }
      template.push({ label: uiT('menu.splitView'), submenu: splitSub });
      template.push({ type: 'separator' });
    }
  }
  template.push({
    label: uiT('menu.tabAncestry'),
    click: () => {
      event.sender.send('tab-context-menu-action', 'show-ancestry');
    }
  });
  template.push({
    label: 'Audio mixer',
    click: () => {
      event.sender.send('tab-context-menu-action', 'show-audio-mixer');
    }
  });
  template.push({
    label: uiT('menu.siteStyle'),
    click: () => {
      event.sender.send('tab-context-menu-action', 'site-style');
    }
  });
  template.push({ type: 'separator' });
  template.push({
    label: uiT('menu.closeTab'),
    click: () => {
      event.sender.send('tab-context-menu-action', 'close');
    }
  });

  const menu = Menu.buildFromTemplate(template);
  const window = BrowserWindow.fromWebContents(event.sender);

  menu.popup({ window });

  return true;
});

// Sidebar favorites - navigation, icon, remove (no instant delete on right-click)
ipcMain.handle('show-favorite-context-menu', async (event, _x, _y, info) => {
  syncMenuLocale(getProfileIdForEvent(event));
  const meta = info || {};
  const template = [
    {
      label: uiT('common.open'),
      click: () => {
        event.sender.send('favorite-context-menu-action', 'open');
      }
    },
    {
      label: uiT('menu.openLinkNewTab'),
      click: () => {
        event.sender.send('favorite-context-menu-action', 'open-new-tab');
      }
    }
  ];
  if (meta.canUpdateSavedLink) {
    template.push({
      label: uiT('menu.updateLinkCurrent'),
      click: () => {
        event.sender.send('favorite-context-menu-action', 'update-saved-link');
      }
    });
  }
  template.push(
    { type: 'separator' },
    {
      label: uiT('menu.tabAncestry'),
      click: () => {
        event.sender.send('favorite-context-menu-action', 'show-ancestry');
      }
    },
    {
      label: uiT('menu.siteStyle'),
      click: () => {
        event.sender.send('favorite-context-menu-action', 'site-style');
      }
    },
    { type: 'separator' }
  );
  template.push(
    {
      label: uiT('menu.duplicateFavorite'),
      click: () => {
        event.sender.send('favorite-context-menu-action', 'duplicate');
      }
    },
    {
      label: uiT('menu.moveFavoriteLeft'),
      enabled: meta.canMoveLeft !== false,
      click: () => {
        event.sender.send('favorite-context-menu-action', 'move-left');
      }
    },
    {
      label: uiT('menu.moveFavoriteRight'),
      enabled: meta.canMoveRight !== false,
      click: () => {
        event.sender.send('favorite-context-menu-action', 'move-right');
      }
    },
    { type: 'separator' },
    {
      label: uiT('menu.changeIcon'),
      click: () => {
        event.sender.send('favorite-context-menu-action', 'change-icon');
      }
    },
    {
      label: uiT('menu.resetIcon'),
      enabled: !!meta.hasCustomIcon,
      click: () => {
        event.sender.send('favorite-context-menu-action', 'reset-icon');
      }
    },
    { type: 'separator' },
    {
      label: uiT('menu.removeFavorite'),
      click: () => {
        event.sender.send('favorite-context-menu-action', 'remove');
      }
    }
  );
  const menu = Menu.buildFromTemplate(template);
  const window = BrowserWindow.fromWebContents(event.sender);
  menu.popup({ window });
  return true;
});

// Tab group - edit & appearance, then destructive delete
ipcMain.handle('show-tab-group-context-menu', async (event, _x, _y, info) => {
  syncMenuLocale(getProfileIdForEvent(event));
  const meta = info || {};
  const template = [
    {
      label: uiT('menu.renameGroup'),
      click: () => {
        event.sender.send('tab-group-context-menu-action', 'rename');
      }
    },
    {
      label: uiT('menu.duplicateGroup'),
      click: () => {
        event.sender.send('tab-group-context-menu-action', 'duplicate');
      }
    },
    {
      label: uiT('menu.changeIcon'),
      click: () => {
        event.sender.send('tab-group-context-menu-action', 'change-icon');
      }
    },
    {
      label: uiT('menu.resetIcon'),
      enabled: !!meta.hasCustomIcon,
      click: () => {
        event.sender.send('tab-group-context-menu-action', 'reset-icon');
      }
    },
    { type: 'separator' },
    {
      label: uiT('menu.deleteGroup'),
      click: () => {
        event.sender.send('tab-group-context-menu-action', 'delete');
      }
    }
  ];
  
  const menu = Menu.buildFromTemplate(template);
  const window = BrowserWindow.fromWebContents(event.sender);

  menu.popup({ window });

  return true;
});

// Helper function to format time ago
function formatTimeAgo(timestamp) {
  const now = new Date();
  const time = new Date(timestamp);
  const diffMs = now - time;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;
  return time.toLocaleDateString();
}

// Get downloads from folder for custom popup
ipcMain.handle('get-downloads-from-folder', async (event) => {
  try {
    if (!assertTrustedAxisIpcOrNull(event)) return [];
    const home = os.homedir();
    const downloadsPath = path.join(home, 'Downloads');
    
    let files = [];
    try {
      const dirFiles = await fs.promises.readdir(downloadsPath, { withFileTypes: true });
      const entries = await Promise.all(
        dirFiles
          .filter((file) => !file.name.startsWith('.') && !file.isDirectory())
          .map(async (file) => {
            const fullPath = path.join(downloadsPath, file.name);
            try {
              const stats = await fs.promises.stat(fullPath);
              if (stats.isDirectory()) return null;
              return { name: file.name, path: fullPath, mtime: stats.mtime, size: stats.size };
            } catch (_) {
              return null;
            }
          })
      );
      files = entries.filter(Boolean);
    } catch (readError) {
      console.error('Failed to read Downloads folder:', readError);
    }
    
    files.sort((a, b) => new Date(b.mtime) - new Date(a.mtime));
    return files;
  } catch (error) {
    console.error('Failed to get downloads from folder:', error);
    return [];
  }
});

/** Images dragged out of a web page arrive as URLs; the shell origin cannot read them cross-origin. */
ipcMain.handle('fetch-ai-chat-image-url', async (event, rawUrl) => {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false };
  let u;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch (_) {
    return { ok: false };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false };
  if (u.username || u.password || isBlockedFetchHostname(u.hostname)) return { ok: false };
  try {
    const res = await net.fetch(u.href, { method: 'GET', redirect: 'follow', headers: { Accept: 'image/*' } });
    if (!res.ok) return { ok: false };
    const mimeType = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!mimeType.startsWith('image/')) return { ok: false };
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 8 * 1024 * 1024) return { ok: false };
    const name = decodeURIComponent(u.pathname.split('/').pop() || '') || 'image';
    return { ok: true, mimeType, base64: buf.toString('base64'), name: name.slice(0, 120) };
  } catch (_) {
    return { ok: false };
  }
});

// Real file previews (HEIC, PDF, video, etc.) via OS thumbnail APIs - not <img src=file://>
ipcMain.handle('get-file-thumbnail-data-url', async (event, filePath, maxSize = 128) => {
  try {
    if (!assertTrustedAxisIpcOrNull(event)) return null;
    if (!filePath || typeof filePath !== 'string') return null;
    const resolved = path.resolve(filePath);
    if (!isPathInsideAxisLibraryRoots(resolved)) return null;
    const st = await fs.promises.stat(resolved).catch(() => null);
    if (!st || !st.isFile()) return null;
    const dim = Math.min(Math.max(64, Number(maxSize) || 128), 512);
    const thumb = await nativeImage.createThumbnailFromPath(resolved, { width: dim, height: dim });
    if (!thumb || thumb.isEmpty()) return null;

    const dragScaled = scaleNativeImageToMax(thumb, DRAG_ICON_MAX_PX);
    if (dragScaled && !dragScaled.isEmpty()) {
      dragIconCache.set(filePath, dragScaled);
      trimDragIconCache();
    }

    return thumb.toDataURL();
  } catch (error) {
    return null;
  }
});

// Context menu for downloads items
ipcMain.handle('show-downloads-item-context-menu', async (event, x, y, filePath) => {
  syncMenuLocale(getProfileIdForEvent(event));
  const template = [
    {
      label: uiT('common.open'),
      click: () => {
        event.sender.send('downloads-popup-action', 'open', { path: filePath });
      }
    },
    {
      label: uiT('menu.showInFolder'),
      click: () => {
        event.sender.send('downloads-popup-action', 'show-in-folder', { path: filePath });
      }
    }
  ];
  
  const menu = Menu.buildFromTemplate(template);
  const window = BrowserWindow.fromWebContents(event.sender);
  menu.popup({ window });

  return true;
});

// Open the user's Downloads folder in Finder
ipcMain.handle('open-downloads-folder', async () => {
  const downloadsPath = path.join(os.homedir(), 'Downloads');
  return shell.openPath(downloadsPath).catch((err) => {
    console.error('Failed to open Downloads folder:', err);
    return Promise.reject(err);
  });
});

// Return a 16x16 fallback icon so menu items always show an icon
function getFallbackFileIcon() {
  if (process.platform === 'darwin') {
    const systemPath = '/System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/GenericDocumentIcon.icns';
    try {
      const img = nativeImage.createFromPath(systemPath);
      if (img && !img.isEmpty()) return img.resize({ width: 16, height: 16 });
    } catch (e) {}
  }
  // Minimal 16x16 gray document icon as PNG data URL (always works)
  const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAOklEQVQ4T2NkYGD4z0ABYBzVMKoBBg0MBv8ZGP4zMPxnYPjPwPD/PwPDfwYGhv8MDP8ZGP4zMPxnYPgPALmJCm0bicgAAAAASUVORK5CYII=';
  try {
    const img = nativeImage.createFromDataURL(dataUrl);
    if (img && !img.isEmpty()) return img.resize({ width: 16, height: 16 });
  } catch (e) {}
  return nativeImage.createEmpty();
}

/** Max longest side (px) for drag ghost - full-size file previews cover the entire screen */
const DRAG_ICON_MAX_PX = 32;
/** Drag ghost bitmaps (OS thumbnails when possible - matches downloads popup previews) */
const dragIconCache = new Map();
const DRAG_ICON_CACHE_MAX = 40;

function trimDragIconCache() {
  while (dragIconCache.size > DRAG_ICON_CACHE_MAX) {
    const first = dragIconCache.keys().next().value;
    dragIconCache.delete(first);
  }
}

function scaleNativeImageToMax(icon, maxDim) {
  if (!icon || icon.isEmpty()) return null;
  const { width, height } = icon.getSize();
  if (width <= 0 || height <= 0) return null;
  if (width <= maxDim && height <= maxDim) return icon;
  const scale = Math.min(maxDim / width, maxDim / height);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  try {
    return icon.resize({ width: w, height: h, quality: 'best' });
  } catch (e) {
    try {
      return icon.resize({ width: w, height: h });
    } catch (e2) {
      return null;
    }
  }
}

/** Small on-disk drag ghost (32px) — created once; never use the app logo or dragged file. */
let axisFileDragGhostIconPath = null;

function initAxisFileDragGhostIcon() {
  if (axisFileDragGhostIconPath) {
    try {
      if (fs.existsSync(axisFileDragGhostIconPath)) return axisFileDragGhostIconPath;
    } catch (_) {}
  }
  const icon = getGuaranteedDragFallbackIcon();
  if (!icon || icon.isEmpty()) return null;
  try {
    const dir = path.join(app.getPath('userData'), 'axis-cache');
    fs.mkdirSync(dir, { recursive: true });
    axisFileDragGhostIconPath = path.join(dir, 'file-drag-ghost.png');
    fs.writeFileSync(axisFileDragGhostIconPath, icon.toPNG());
    return axisFileDragGhostIconPath;
  } catch (_) {
    return null;
  }
}

function getAxisFileDragGhostIconPath() {
  return axisFileDragGhostIconPath || initAxisFileDragGhostIcon();
}

/** Never empty - startDrag with an empty icon is skipped and looks like drag is broken */
function getGuaranteedDragFallbackIcon() {
  const dataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAOklEQVQ4T2NkYGD4z0ABYBzVMKoBBg0MBv8ZGP4zMPxnYPjPwPD/PwPDfwYGhv8MDP8ZGP4zMPxnYPgPALmJCm0bicgAAAAASUVORK5CYII=';
  try {
    const img = nativeImage.createFromDataURL(dataUrl);
    if (img && !img.isEmpty()) {
      const scaled = scaleNativeImageToMax(img, DRAG_ICON_MAX_PX);
      if (scaled && !scaled.isEmpty()) return scaled;
      try {
        const r = img.resize({ width: 32, height: 32 });
        if (r && !r.isEmpty()) return r;
      } catch (e) {}
      return img;
    }
  } catch (e) {}
  try {
    return nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    );
  } catch (e2) {
    return nativeImage.createEmpty();
  }
}

function getDragPreviewIconSync(filePath) {
  const cached = dragIconCache.get(filePath);
  if (cached && !cached.isEmpty()) return cached;

  let icon = nativeImage.createFromPath(filePath);
  if (icon && !icon.isEmpty()) {
    const scaled = scaleNativeImageToMax(icon, DRAG_ICON_MAX_PX);
    if (scaled && !scaled.isEmpty()) return scaled;
  }

  const fallback = getFallbackFileIcon();
  if (fallback && !fallback.isEmpty()) {
    const scaledFb = scaleNativeImageToMax(fallback, DRAG_ICON_MAX_PX);
    if (scaledFb && !scaledFb.isEmpty()) return scaledFb;
    try {
      const r = fallback.resize({ width: 32, height: 32 });
      if (r && !r.isEmpty()) return r;
    } catch (e) {}
    return fallback;
  }

  return getGuaranteedDragFallbackIcon();
}

ipcMain.handle('cache-drag-icons', async (event, paths) => {
  if (!assertTrustedAxisIpcOrNull(event)) return;
  if (!Array.isArray(paths)) return;

  const storeForPath = (p, nativeImg) => {
    if (!nativeImg || nativeImg.isEmpty()) return;
    const scaled = scaleNativeImageToMax(nativeImg, DRAG_ICON_MAX_PX);
    if (scaled && !scaled.isEmpty()) {
      dragIconCache.set(p, scaled);
      trimDragIconCache();
    }
  };

  await Promise.all(
    paths.map(async (p) => {
      if (!p || typeof p !== 'string') return;
      let resolved;
      try {
        resolved = path.resolve(p);
        if (!isPathInsideAxisLibraryRoots(resolved)) return;
        const st = await fs.promises.stat(resolved).catch(() => null);
        if (!st || !st.isFile()) return;
      } catch (e) {
        return;
      }

      try {
        const thumb = await nativeImage.createThumbnailFromPath(resolved, { width: 128, height: 128 });
        if (thumb && !thumb.isEmpty()) {
          storeForPath(p, thumb);
          return;
        }
      } catch (e) {}

      try {
        const icon = await app.getFileIcon(p, { size: 'normal' });
        if (icon && !icon.isEmpty()) {
          storeForPath(p, icon);
          return;
        }
      } catch (e) {}

      try {
        const fromFile = nativeImage.createFromPath(resolved);
        if (fromFile && !fromFile.isEmpty()) storeForPath(p, fromFile);
      } catch (e2) {}
    })
  );
});

function axisNotifyDownloadsFileDragComplete(sender, filePath) {
  try {
    if (!sender || sender.isDestroyed()) return;
    const payload = { filePath: filePath || null };
    const win = BrowserWindow.fromWebContents(sender);
    if (win && !win.isDestroyed()) {
      try {
        const pt = screen.getCursorScreenPoint();
        const bounds = win.getContentBounds();
        payload.clientX = pt.x - bounds.x;
        payload.clientY = pt.y - bounds.y;
      } catch (_) {}
    }
    sender.send('axis-downloads-file-drag-complete', payload);
  } catch (_) {}
}

function axisRunTrustedFileDrag(event, filePath) {
  if (!assertTrustedAxisIpcOrNull(event)) return { ok: false };
  const sender = event.sender;
  if (!filePath || typeof filePath !== 'string') {
    axisNotifyDownloadsFileDragComplete(sender, null);
    return { ok: false };
  }
  let resolved;
  try {
    resolved = path.resolve(filePath);
  } catch (_) {
    axisNotifyDownloadsFileDragComplete(sender, null);
    return { ok: false };
  }
  if (!isPathInsideAxisLibraryRoots(resolved) && !axisIsTrustedAiChatAttachmentPath(resolved)) {
    axisNotifyDownloadsFileDragComplete(sender, resolved);
    return { ok: false };
  }

  const cached = dragIconCache.get(filePath) || dragIconCache.get(resolved);
  const icon = cached && !cached.isEmpty() ? cached : getAxisFileDragGhostIconPath();
  if (!icon) {
    axisNotifyDownloadsFileDragComplete(sender, resolved);
    return { ok: false };
  }

  try {
    if (!sender.isDestroyed()) sender.send('axis-file-drag-began', resolved);
  } catch (_) {}
  // Blocks the main process until drop on macOS; renderer uses IPC complete to restore UI.
  sender.startDrag({ file: resolved, icon });
  axisNotifyDownloadsFileDragComplete(sender, resolved);
  const win = BrowserWindow.fromWebContents(sender);
  if (win && !win.isDestroyed()) {
    setImmediate(() => {
      try {
        if (!win.isDestroyed()) win.focus();
      } catch (_) {}
    });
  }
  return { ok: true };
}

ipcMain.handle('start-file-drag', (event, filePath) => axisRunTrustedFileDrag(event, filePath));
ipcMain.on('start-file-drag', (event, filePath) => {
  axisRunTrustedFileDrag(event, filePath);
});

// Downloads popup - native macOS menu showing recent files from Downloads folder
ipcMain.handle('show-downloads-popup', async (event, buttonX, buttonY, buttonWidth, buttonHeight) => {
  syncMenuLocale(getProfileIdForEvent(event));
  try {
    // Get files from Downloads folder
    const home = os.homedir();
    const downloadsPath = path.join(home, 'Downloads');
    
    let files = [];
    try {
      const dirFiles = await fs.promises.readdir(downloadsPath, { withFileTypes: true });
      
      for (const file of dirFiles) {
        // Skip hidden files
        if (file.name.startsWith('.')) continue;
        
        const fullPath = path.join(downloadsPath, file.name);
        
        try {
          const stats = await fs.promises.stat(fullPath);
          if (!file.isDirectory()) {
            files.push({
              name: file.name,
              path: fullPath,
              mtime: stats.mtime
            });
          }
        } catch (statError) {
          // Skip files we can't stat
          continue;
        }
      }
    } catch (readError) {
      console.error('Failed to read Downloads folder:', readError);
    }
    
    // Sort by modification time (newest first) and take top 5
    files.sort((a, b) => new Date(b.mtime) - new Date(a.mtime));
    files = files.slice(0, 5);
    
    const template = [];
    
    if (files.length === 0) {
      template.push({
        label: uiT('menu.noDownloads'),
        enabled: false
      });
    } else {
      for (const file of files) {
        // Format filename (truncate if too long)
        let label = file.name;
        if (label.length > 50) {
          label = label.substring(0, 47) + '...';
        }
        
        const timeAgo = formatTimeAgo(file.mtime);
        const displayLabel = `${label}   ${timeAgo}`;
        
        // Always get an icon: try app.getFileIcon, then createFromPath, then fallback
        let icon = null;
        try {
          icon = await app.getFileIcon(file.path, { size: 'small' });
        } catch (e) {}
        if (!icon || icon.isEmpty()) {
          try {
            icon = nativeImage.createFromPath(file.path);
            if (icon && !icon.isEmpty()) icon = icon.resize({ width: 16, height: 16 });
            else icon = null;
          } catch (e) {
            icon = null;
          }
        }
        if (!icon || icon.isEmpty()) {
          icon = getFallbackFileIcon();
        } else {
          icon = icon.resize({ width: 16, height: 16 });
        }
        
        const filePath = file.path;
        // Native macOS: one row per file; click opens file; submenu (>) has "Reveal in Finder"
        template.push({
          label: displayLabel,
          icon,
          click: () => {
            event.sender.send('downloads-popup-action', 'open', { path: filePath });
          },
          submenu: [
            {
              label: uiT('menu.showInFolder'),
              click: () => {
                event.sender.send('downloads-popup-action', 'show-in-folder', { path: filePath });
              }
            }
          ]
        });
      }
    }
    
    // Separator and "Open Downloads" button at the bottom
    template.push({ type: 'separator' });
    
    let folderIcon = null;
    try {
      folderIcon = await app.getFileIcon(downloadsPath, { size: 'small' });
    } catch (e) {}
    if (!folderIcon || folderIcon.isEmpty()) {
      try {
        folderIcon = nativeImage.createFromPath(downloadsPath);
        if (folderIcon && !folderIcon.isEmpty()) folderIcon = folderIcon.resize({ width: 16, height: 16 });
        else folderIcon = null;
      } catch (e) {
        folderIcon = null;
      }
    }
    if (!folderIcon || folderIcon.isEmpty()) {
      folderIcon = getFallbackFileIcon();
    } else {
      folderIcon = folderIcon.resize({ width: 16, height: 16 });
    }
    
    template.push({
      label: uiT('sidebar.openDownloads'),
      icon: folderIcon,
      click: () => {
        shell.openPath(downloadsPath).catch((err) => console.error('Failed to open Downloads:', err));
      }
    });
    
    const menu = Menu.buildFromTemplate(template);
    const window = BrowserWindow.fromWebContents(event.sender);
    
    // Position native macOS menu relative to button
    if (buttonX !== undefined && buttonY !== undefined && buttonWidth !== undefined && buttonHeight !== undefined &&
        typeof buttonX === 'number' && typeof buttonY === 'number' && 
        typeof buttonWidth === 'number' && typeof buttonHeight === 'number' &&
        !isNaN(buttonX) && !isNaN(buttonY) && !isNaN(buttonWidth) && !isNaN(buttonHeight)) {
      try {
        // Convert button position from client coordinates to screen coordinates
        const contentBounds = window.getContentBounds();
        if (contentBounds && typeof contentBounds.x === 'number' && typeof contentBounds.y === 'number') {
          const screenX = contentBounds.x + buttonX;
          const screenY = contentBounds.y + buttonY;
          
          // Calculate button center for arrow positioning
          const buttonCenterX = screenX + (buttonWidth / 2);
          
          // Estimate menu height: ~22px per item + padding
          const estimatedMenuHeight = Math.min(300, (template.length * 22) + 16);
          
          // Position menu above the button, centered horizontally for arrow alignment
          // macOS native menus automatically show the arrow when positioned correctly
          const estimatedMenuWidth = 280;
          const menuX = Math.round(buttonCenterX - (estimatedMenuWidth / 2));
          let menuY = Math.round(screenY - estimatedMenuHeight - 8); // 8px gap above button
          
          // Ensure menu doesn't go above screen
          const display = screen.getDisplayNearestPoint({ x: menuX, y: menuY });
          if (display) {
            if (menuY < display.bounds.y) {
              // If menu would go above screen, position it below the button instead
              menuY = Math.round(screenY + buttonHeight + 8);
            }
            // Ensure menu doesn't go off screen edges
            let finalX = menuX;
            if (finalX + estimatedMenuWidth > display.bounds.x + display.bounds.width) {
              finalX = display.bounds.x + display.bounds.width - estimatedMenuWidth - 8;
            }
            if (finalX < display.bounds.x) {
              finalX = display.bounds.x + 8;
            }
            
            // Use native macOS menu popup - it will automatically show the arrow
            menu.popup({
              window: window,
              x: finalX,
              y: menuY,
              positioningItem: 0 // This helps macOS position the arrow correctly
            });
            return true;
          }
          
          // Fallback with calculated position
          if (!isNaN(menuX) && !isNaN(menuY) && isFinite(menuX) && isFinite(menuY) && menuX >= 0 && menuY >= 0) {
            menu.popup({
              window: window,
              x: menuX,
              y: menuY
            });
            return true;
          }
        }
      } catch (error) {
        console.error('Error calculating menu position:', error);
      }
    }
    
    // Fallback: position at cursor or let Electron position automatically
    // macOS will automatically add the arrow when positioned near a UI element
    try {
      const cursorPoint = screen.getCursorScreenPoint();
      menu.popup({
        window: window,
        x: cursorPoint.x,
        y: cursorPoint.y
      });
    } catch (error) {
      // Last resort: let Electron position it automatically
      menu.popup({
        window: window
      });
    }
    
    return true;
  } catch (error) {
    console.error('Failed to show downloads popup:', error);
    return false;
  }
});

// Icon picker - in-renderer macOS-style popover (renderer owns UI)
ipcMain.handle('show-icon-picker', async () => true);

ipcMain.on('axis-undo-pending', (event, pending) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) {
    win.__axisUndoPending = !!pending;
  }
});

ipcMain.on('confirm-quit', () => {
  void finishConfirmedQuit();
});

ipcMain.handle('axis-quit-application', () => {
  app.exit(0);
});

ipcMain.on('cancel-quit', () => {
  // Reset flags when user cancels quit confirmation
  isQuitConfirmed = false;
  isUserQuitting = false;
});

// Toggle window button visibility (macOS traffic lights) - per-window (main + incognito).
ipcMain.handle('set-window-button-visibility', (event, visible) => {
  if (process.platform !== 'darwin') return;
  const win = getWindowFromSender(event?.sender) || BrowserWindow.fromWebContents(event?.sender);
  if (!win || win.isDestroyed()) return;
  try {
    win.setWindowButtonVisibility(!!visible);
  } catch (_) {}
  if (visible) {
    positionMacTrafficLights(win, !!win.__axisSidebarRight, win.__axisTabBarLayout);
  }
});

// Mirror stoplights to top-right when sidebar is docked on the right (per-window; respects resize)
ipcMain.handle('set-sidebar-traffic-layout', (event, sidebarOnRight, tabBarLayout) => {
  if (process.platform !== 'darwin') return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return;
  win.__axisSidebarRight = !!sidebarOnRight;
  if (tabBarLayout != null) {
    win.__axisTabBarLayout = normalizeGlobalTabBarLayout(tabBarLayout);
  }
  positionMacTrafficLights(win, win.__axisSidebarRight, win.__axisTabBarLayout);
});

