const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  /**
   * Home dir for `~/…` paths in the address bar.
   * Sandboxed preload cannot `require('os')` — that crashed the whole preload and left a blank window.
   */
  homedir: process.env.HOME || process.env.USERPROFILE || '',

  // Settings
  getSettings: () => ipcRenderer.invoke('get-settings'),
  getAiChatCredentials: () => ipcRenderer.invoke('axis-get-ai-chat-credentials'),
  /** Window-wide sidebar side (left/right) - same for every profile. */
  getSidebarPosition: () => ipcRenderer.sendSync('axis-get-sidebar-position'),
  getUiLanguageSync: () => ipcRenderer.sendSync('axis-get-ui-language'),
  getTabBarLayout: () => ipcRenderer.sendSync('axis-get-tab-bar-layout'),
  /** Sync; used by standalone `settings.html` before first paint so theme never follows the OS. */
  getSettingsWindowBootstrap: () => ipcRenderer.sendSync('axis-settings-window-bootstrap'),
  getSystemUiTheme: () => ipcRenderer.invoke('get-system-ui-theme'),
  onSystemUiThemeChanged: (callback) => {
    const handler = (_event, theme) => callback(theme);
    ipcRenderer.on('system-ui-theme-changed', handler);
    return () => ipcRenderer.removeListener('system-ui-theme-changed', handler);
  },
  setSetting: (key, value) => ipcRenderer.invoke('set-setting', key, value),
  setTabLifecycle: (payload) => ipcRenderer.invoke('axis-set-tab-lifecycle', payload),
  setGuestPresenceSync: (payload) => ipcRenderer.sendSync('axis-set-guest-presence', payload),
  trimGuestMemorySync: (payload) => ipcRenderer.sendSync('axis-trim-guest-memory', payload),
  setGuestBackground: (payload) => ipcRenderer.invoke('axis-set-guest-background', payload),
  listSpeechVoices: () => ipcRenderer.invoke('axis-list-speech-voices'),
  speakText: (payload) => ipcRenderer.invoke('axis-speak-text', payload),
  stopSpeech: () => ipcRenderer.invoke('axis-stop-speech'),
  discardGuest: (payload) => ipcRenderer.invoke('axis-discard-guest', payload),
  captureGuest: (payload) => ipcRenderer.invoke('axis-capture-guest', payload),
  refreshShellTint: () => ipcRenderer.invoke('axis-refresh-shell-tint'),
  getMemoryStats: () => ipcRenderer.invoke('axis-memory-stats'),
  syncSleepTabs: (payload) => ipcRenderer.invoke('axis-sync-sleep-tabs', payload),
  pinGuestFrame: (payload) => ipcRenderer.invoke('axis-pin-guest-frame', payload),
  onPinPageFrame: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('axis-pin-page-frame', handler);
    return () => ipcRenderer.removeListener('axis-pin-page-frame', handler);
  },
  setSettingsBatch: (patch) => ipcRenderer.invoke('set-settings-batch', patch),
  /** Sync write before quit - avoids losing tab groups when async setSetting does not finish. */
  flushSessionSync: (payload) => ipcRenderer.sendSync('axis-flush-session-sync', payload),
  flushSessionAsync: (payload) => ipcRenderer.invoke('axis-flush-session-async', payload),
  getSitePermissionOverrides: () => ipcRenderer.invoke('get-site-permission-overrides'),
  setSitePermissionOverrides: (obj) => ipcRenderer.invoke('set-site-permission-overrides', obj),
  getProfileCookieSites: () => ipcRenderer.invoke('get-profile-cookie-sites'),
  getProfileCookiesForDomain: (domain) => ipcRenderer.invoke('get-profile-cookies-for-domain', domain),
  clearProfileCookiesForDomain: (domain) => ipcRenderer.invoke('clear-profile-cookies-for-domain', domain),
  clearProfileCookiesAll: () => ipcRenderer.invoke('clear-profile-cookies-all'),
  respondSitePermissionPrompt: (payload) => ipcRenderer.send('axis-site-permission-response', payload),
  onSitePermissionPrompt: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('axis-site-permission-prompt', handler);
    return () => ipcRenderer.removeListener('axis-site-permission-prompt', handler);
  },
  sendSettingsUpdated: () => ipcRenderer.send('settings-updated'),
  openSettingsWindow: (tab) => ipcRenderer.invoke('open-settings-window', tab),
  setSettingsUiActive: (active) => ipcRenderer.invoke('set-settings-ui-active', !!active),
  setSettingsEditingProfile: (profileId) =>
    ipcRenderer.invoke('set-settings-editing-profile', profileId),
  readLicenseMarkdown: () => ipcRenderer.invoke('axis-read-license-markdown'),
  readChangelogMarkdown: () => ipcRenderer.invoke('axis-read-changelog-markdown'),
  getWhatsNewTabLoadUrl: () => ipcRenderer.invoke('get-whats-new-tab-load-url'),
  listImportableBrowsers: () => ipcRenderer.invoke('list-importable-browsers'),
  listImportableBrowsersDiscovered: () => ipcRenderer.invoke('list-importable-browsers-discovered'),
  pickBrowserProfileFolder: () => ipcRenderer.invoke('pick-browser-profile-folder'),
  pickBrowserApplication: () => ipcRenderer.invoke('pick-browser-application'),
  inspectImportProfileFolder: (folderPath) =>
    ipcRenderer.invoke('inspect-import-profile-folder', folderPath),
  listBrowserImportProfiles: (browserId) => ipcRenderer.invoke('list-browser-import-profiles', browserId),
  previewBrowserImport: (payload) => ipcRenderer.invoke('preview-browser-import', payload),
  importBrowserProfile: (payload) => ipcRenderer.invoke('import-browser-profile', payload),
  getDefaultBrowserStatus: () => ipcRenderer.invoke('axis-get-default-browser-status'),
  setAsDefaultBrowser: () => ipcRenderer.invoke('axis-set-as-default-browser'),
  openDefaultBrowserSettings: () => ipcRenderer.invoke('axis-open-default-browser-settings'),
  getSettingsTabLoadUrl: (section) => ipcRenderer.invoke('get-settings-tab-load-url', section),
  getSettingsWebviewPreloadPath: () => ipcRenderer.invoke('get-settings-webview-preload-path'),
  openUrlInBrowser: (url) => ipcRenderer.invoke('open-url-in-browser', url),
  openExternalUrl: (url) => ipcRenderer.invoke('open-external-url', url),
  quitApplication: () => ipcRenderer.invoke('axis-quit-application'),
  printPage: (webContentsId) => ipcRenderer.invoke('print-page', webContentsId),
  getExtensions: () => ipcRenderer.invoke('get-extensions'),
  getAdblockStats: (opts) => ipcRenderer.invoke('axis-get-adblock-stats', opts || {}),
  resetAdblockPageStats: (webContentsId, pageUrl) =>
    ipcRenderer.invoke('axis-reset-adblock-page-stats', { webContentsId, pageUrl }),
  setAdblockSiteException: (hostname, disabled) =>
    ipcRenderer.invoke('axis-set-adblock-site-exception', { hostname, disabled: !!disabled }),
  getPageSecurityInfo: (opts) => ipcRenderer.invoke('axis-get-page-security-info', opts || {}),
  onAdblockStatsUpdated: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('axis-adblock-stats-updated', handler);
    return () => ipcRenderer.removeListener('axis-adblock-stats-updated', handler);
  },
  getStoreListingInstallStatus: (rawUrl) =>
    ipcRenderer.invoke('get-store-listing-install-status', rawUrl),
  installExtension: () => ipcRenderer.invoke('install-extension'),
  installExtensionFromWebStore: (rawInput) =>
    ipcRenderer.invoke('install-extension-from-web-store', rawInput),
  installExtensionCrx: () => ipcRenderer.invoke('install-extension-crx'),
  getWebviewCwsPreloadPath: () => ipcRenderer.invoke('get-webview-cws-preload-path'),
  getWebviewLightPreloadPath: () => ipcRenderer.invoke('get-webview-light-preload-path'),
  setExtensionEnabled: (id, enabled) => ipcRenderer.invoke('set-extension-enabled', id, enabled),
  removeExtension: (id) => ipcRenderer.invoke('remove-extension', id),
  openExtensionOptions: (id) => ipcRenderer.invoke('open-extension-options', id),
  openExtensionPopup: (id) => ipcRenderer.invoke('open-extension-popup', id),
  openExtensionPage: (url) => ipcRenderer.invoke('open-extension-page', url),
  
  // History management
  getHistory: () => ipcRenderer.invoke('get-history'),
  filterHistory: (query) => ipcRenderer.invoke('filter-history', query),
  addHistoryItem: (item) => ipcRenderer.invoke('add-history-item', item),
  getScreenTimeStats: () => ipcRenderer.invoke('get-screen-time-stats'),
  recordScreenTimeTick: (payload) => ipcRenderer.invoke('record-screen-time-tick', payload),
  clearScreenTimeData: () => ipcRenderer.invoke('clear-screen-time-data'),
  clearHistory: () => ipcRenderer.invoke('clear-history'),
  deleteHistoryItem: (id) => ipcRenderer.invoke('delete-history-item', id),
  
  // Downloads management
  getDownloads: () => ipcRenderer.invoke('get-downloads'),
  getActiveDownloads: () => ipcRenderer.invoke('get-active-downloads'),
  cancelActiveDownload: (axisId) => ipcRenderer.invoke('cancel-active-download', axisId),
  addDownload: (downloadInfo) => ipcRenderer.invoke('add-download', downloadInfo),
  updateDownloadProgress: (id, progress) => ipcRenderer.invoke('update-download-progress', id, progress),
  clearDownloads: () => ipcRenderer.invoke('clear-downloads'),
  deleteDownload: (id) => ipcRenderer.invoke('delete-download', id),
  
  // Library (local files) management
  getLibraryItems: (locationKey) => ipcRenderer.invoke('get-library-items', locationKey),
  openLibraryItem: (fullPath) => ipcRenderer.invoke('open-library-item', fullPath),
  showItemInFolder: (filePath) => ipcRenderer.invoke('show-item-in-folder', filePath),
  // Must be fire-and-forget: invoke blocks the renderer until macOS drop completes.
  startFileDrag: (filePath) => {
    ipcRenderer.send('start-file-drag', filePath);
  },
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch (_) {
      return '';
    }
  },
  readAiChatAttachmentPath: (filePath) => ipcRenderer.invoke('read-ai-chat-attachment-path', filePath),
  onDownloadsFileDragComplete: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('axis-downloads-file-drag-complete', handler);
    return () => ipcRenderer.removeListener('axis-downloads-file-drag-complete', handler);
  },
  onFileDragBegan: (callback) => {
    const handler = (_event, filePath) => callback(filePath);
    ipcRenderer.on('axis-file-drag-began', handler);
    return () => ipcRenderer.removeListener('axis-file-drag-began', handler);
  },
  cacheDragIcons: (paths) => ipcRenderer.invoke('cache-drag-icons', paths),
  showDownloadsPopup: (x, y, width, height) => ipcRenderer.invoke('show-downloads-popup', x, y, width, height),
  getDownloadsFromFolder: () => ipcRenderer.invoke('get-downloads-from-folder'),
  getFileThumbnailDataUrl: (filePath, maxSize) => ipcRenderer.invoke('get-file-thumbnail-data-url', filePath, maxSize),
  fetchAiChatImageUrl: (url) => ipcRenderer.invoke('fetch-ai-chat-image-url', url),
  openDownloadsFolder: () => ipcRenderer.invoke('open-downloads-folder'),
  onDownloadsPopupAction: (callback) => ipcRenderer.on('downloads-popup-action', (event, action, data) => callback(action, data)),
  onAxisDownloadActivity: (callback) =>
    ipcRenderer.on('axis-download-activity', (_event, payload) => callback(payload)),
  showDownloadsItemContextMenu: (x, y, filePath) => ipcRenderer.invoke('show-downloads-item-context-menu', x, y, filePath),
  
  // Event listeners
  onNewTab: (callback) => ipcRenderer.on('new-tab', callback),
  onCloseTab: (callback) => ipcRenderer.on('close-tab', callback),
  closeBrowserWindow: () => ipcRenderer.invoke('close-browser-window'),
  onRequestQuit: (callback) => ipcRenderer.on('request-quit', callback),
  onBrowserShortcut: (callback) => ipcRenderer.on('browser-shortcut', (event, action) => callback(action)),
  setAxisUndoPending: (pending) => ipcRenderer.send('axis-undo-pending', !!pending),
  navigateActiveTabHistory: (direction, guestWebContentsId) =>
    ipcRenderer.invoke('axis-active-tab-history-nav', direction, guestWebContentsId),
  onAxisProfileGesture: (callback) => {
    const handler = (_event, phase) => {
      if (phase === 'begin' || phase === 'end' || phase === 'fling' || phase === 'flingCancel') {
        callback(phase);
      }
    };
    ipcRenderer.on('axis-profile-gesture', handler);
    return () => ipcRenderer.removeListener('axis-profile-gesture', handler);
  },
  onAxisHostNavGesture: (callback) => {
    const handler = (_event, action) => {
      if (action === 'back' || action === 'forward') callback(action);
    };
    ipcRenderer.on('axis-host-nav-gesture', handler);
    return () => ipcRenderer.removeListener('axis-host-nav-gesture', handler);
  },
  onAxisHostNavGestureFeedback: (callback) => {
    const handler = (_event, action) => {
      if (action === 'back' || action === 'forward') callback(action);
    };
    ipcRenderer.on('axis-host-nav-gesture-feedback', handler);
    return () => ipcRenderer.removeListener('axis-host-nav-gesture-feedback', handler);
  },
  onAxisGuestLinkPreviewInput: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('axis-guest-link-preview-input', handler);
    return () => ipcRenderer.removeListener('axis-guest-link-preview-input', handler);
  },
  onAxisGuestSwipeNav: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('axis-guest-swipe-nav', handler);
    return () => ipcRenderer.removeListener('axis-guest-swipe-nav', handler);
  },
  onThemeColorHeader: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('axis-theme-color-header', handler);
    return () => ipcRenderer.removeListener('axis-theme-color-header', handler);
  },
  onWindowVisibility: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('axis-window-visibility', handler);
    return () => ipcRenderer.removeListener('axis-window-visibility', handler);
  },
  onHostResizeActive: (callback) => {
    const handler = (_event, active) => callback(!!active);
    ipcRenderer.on('axis-host-resize-active', handler);
    return () => ipcRenderer.removeListener('axis-host-resize-active', handler);
  },
  onHostResizeSettled: (callback) => ipcRenderer.on('axis-host-resize-settled', () => callback()),
  onOpenUrlInBrowser: (callback) => ipcRenderer.on('open-url-in-browser', (event, url) => callback(url)),
  onGuestOpenUrlInNewTab: (callback) => {
    const handler = (_event, payload) => {
      if (payload && typeof payload === 'object' && payload.url) {
        callback(payload);
        return;
      }
      callback({ url: payload, sourceWebContentsId: 0 });
    };
    ipcRenderer.on('guest-open-url-in-new-tab', handler);
    return () => ipcRenderer.removeListener('guest-open-url-in-new-tab', handler);
  },
  onOpenSettingsTab: (callback) => ipcRenderer.on('open-settings-tab', (event, section) => callback(section)),
  onSettingsUpdated: (callback) =>
    ipcRenderer.on('settings-updated', (_event, data) => callback(data)),
  onExtensionsReady: (callback) =>
    ipcRenderer.on('axis-extensions-ready', (_event, data) => callback(data)),
  onProfilesUpdated: (callback) =>
    ipcRenderer.on('profiles-updated', (_event, payload) => callback(payload)),
  onProfileMenuAction: (callback) =>
    ipcRenderer.on('profile-menu-action', (_event, payload) => callback(payload)),
  onSwitchSettingsTab: (callback) => ipcRenderer.on('switch-settings-tab', (event, tab) => callback(tab)),
  onOpenPopupUrl: (callback) => ipcRenderer.on('open-popup-url', (event, url) => callback(url)),
  confirmQuit: () => ipcRenderer.send('confirm-quit'),
  cancelQuit: () => ipcRenderer.send('cancel-quit'),
  removeAllListeners: (channel) => ipcRenderer.removeAllListeners(channel),
  
  // Incognito window (optional URL to open in a new tab)
  openIncognitoWindow: (url) => ipcRenderer.invoke('open-incognito-window', url),
  openOrFocusIncognitoWindow: () => ipcRenderer.invoke('open-or-focus-incognito-window'),
  openOrFocusPersonalWindow: () => ipcRenderer.invoke('open-or-focus-personal-window'),
  getProfiles: () => ipcRenderer.invoke('get-profiles'),
  getProfileBootstrap: (profileId) => ipcRenderer.invoke('get-profile-bootstrap', profileId),
  listForeignProfileTabs: (profileId) => ipcRenderer.invoke('list-foreign-profile-tabs', profileId),
  getAxisSessionRecovery: () => ipcRenderer.invoke('get-axis-session-recovery'),
  createProfile: (payload) => ipcRenderer.invoke('create-profile', payload),
  updateProfile: (payload) => ipcRenderer.invoke('update-profile', payload),
  reorderProfiles: (orderedIds) => ipcRenderer.invoke('reorder-profiles', orderedIds),
  deleteProfile: (profileId) =>
    ipcRenderer.invoke(
      'delete-profile',
      typeof profileId === 'object' ? profileId : { id: profileId }
    ),
  listTrashedProfiles: () => ipcRenderer.invoke('list-trashed-profiles'),
  restoreTrashedProfile: (payload) =>
    ipcRenderer.invoke(
      'restore-trashed-profile',
      typeof payload === 'object' ? payload : { trashId: payload }
    ),
  permanentlyDeleteTrashedProfile: (payload) =>
    ipcRenderer.invoke(
      'permanently-delete-trashed-profile',
      typeof payload === 'object' ? payload : { trashId: payload }
    ),
  openOrFocusProfileWindow: (profileId) => ipcRenderer.invoke('open-or-focus-profile-window', profileId),
  switchProfileInWindow: (profileId) => ipcRenderer.invoke('switch-profile-in-window', profileId),
  getCurrentProfileId: () => ipcRenderer.invoke('get-current-profile-id'),
  onAxisSwitchProfile: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('axis-switch-profile', handler);
    return () => ipcRenderer.removeListener('axis-switch-profile', handler);
  },
  openUrlInNewWindow: (url) => ipcRenderer.invoke('open-url-in-new-window', url),
  
  // Sidebar favorites
  getFavorites: (profileId) => ipcRenderer.invoke('get-favorites', profileId),
  setFavorites: (items, profileId) => ipcRenderer.invoke('set-favorites', items, profileId),
  persistOutgoingProfile: (profileId, captured) =>
    ipcRenderer.invoke('persist-outgoing-profile', profileId, captured),
  fetchFaviconBytes: (url) => ipcRenderer.invoke('axis-fetch-favicon-bytes', url),
  fetchText: (url) => ipcRenderer.invoke('axis-fetch-text', url),
  searchWeatherCities: (query, limit) =>
    ipcRenderer.invoke('axis-search-weather-cities', query, limit),
  searchTickers: (query, limit) => ipcRenderer.invoke('axis-search-tickers', query, limit),
  searchShoppingDeals: (payload) => ipcRenderer.invoke('axis-search-shopping-deals', payload),
  showFavoriteContextMenu: (x, y, info) => ipcRenderer.invoke('show-favorite-context-menu', x, y, info),
  onFavoriteContextMenuAction: (callback) =>
    ipcRenderer.on('favorite-context-menu-action', (event, action, data) => callback(action, data)),

  // Password & card vault (OS-encrypted at rest when available)
  vaultStatus: () => ipcRenderer.invoke('axis-vault-status'),
  vaultGetPageScanJs: () => ipcRenderer.invoke('axis-vault-get-page-scan-js'),
  vaultGetAutofillInjectJs: () => ipcRenderer.invoke('axis-vault-get-autofill-inject-js'),
  vaultBuildAutofillShowJs: (items, theme, kind) =>
    ipcRenderer.invoke('axis-vault-build-autofill-show-js', { items, theme, kind }),
  vaultFetchFavicon: (origin) => ipcRenderer.invoke('axis-vault-fetch-favicon', origin),
  vaultBuildAutofillFillJs: (cred) => ipcRenderer.invoke('axis-vault-build-autofill-fill-js', cred),
  vaultReportCredentials: (payload) => ipcRenderer.invoke('axis-vault-report-credentials', payload),
  vaultVerifyDevice: (reason) => ipcRenderer.invoke('axis-vault-verify-device', reason),
  vaultRevealLogin: (id) => ipcRenderer.invoke('axis-vault-reveal-login', id),
  vaultRevealCard: (id) => ipcRenderer.invoke('axis-vault-reveal-card', id),
  vaultGetLoginForFill: (id, opts) => ipcRenderer.invoke('axis-vault-get-login-for-fill', id, opts),
  vaultGetCardForFill: (id, opts) => ipcRenderer.invoke('axis-vault-get-card-for-fill', id, opts),
  vaultListLogins: () => ipcRenderer.invoke('axis-vault-list-logins'),
  vaultGetLogin: (id) => ipcRenderer.invoke('axis-vault-get-login', id),
  vaultSaveLogin: (entry) => ipcRenderer.invoke('axis-vault-save-login', entry),
  vaultDeleteLogin: (id) => ipcRenderer.invoke('axis-vault-delete-login', id),
  vaultListCards: () => ipcRenderer.invoke('axis-vault-list-cards'),
  vaultGetCard: (id) => ipcRenderer.invoke('axis-vault-get-card', id),
  vaultSaveCard: (entry) => ipcRenderer.invoke('axis-vault-save-card', entry),
  vaultDeleteCard: (id) => ipcRenderer.invoke('axis-vault-delete-card', id),
  vaultListAddresses: () => ipcRenderer.invoke('axis-vault-list-addresses'),
  vaultGetAddress: (id) => ipcRenderer.invoke('axis-vault-get-address', id),
  vaultSaveAddress: (entry) => ipcRenderer.invoke('axis-vault-save-address', entry),
  vaultDeleteAddress: (id) => ipcRenderer.invoke('axis-vault-delete-address', id),
  vaultGetAddressForFill: (id, opts) => ipcRenderer.invoke('axis-vault-get-address-for-fill', id, opts),
  vaultShouldOfferAddressSave: (payload) => ipcRenderer.invoke('axis-vault-should-offer-address-save', payload),
  vaultShouldOfferCardSave: (payload) => ipcRenderer.invoke('axis-vault-should-offer-card-save', payload),
  vaultCaptureLogin: (payload) => ipcRenderer.invoke('axis-vault-capture-login', payload),
  vaultShouldOfferLoginSave: (payload) => ipcRenderer.invoke('axis-vault-should-offer-login-save', payload),
  vaultFillCandidates: (payload) => ipcRenderer.invoke('axis-vault-fill-candidates', payload),
  onVaultGuestIpc: (callback) => {
    const handler = (_event, msg) => callback(msg);
    ipcRenderer.on('axis-vault-guest-ipc', handler);
    return () => ipcRenderer.removeListener('axis-vault-guest-ipc', handler);
  },

  // Notes management
  getNotes: () => ipcRenderer.invoke('get-notes'),
  saveNote: (note) => ipcRenderer.invoke('save-note', note),
  deleteNote: (id) => ipcRenderer.invoke('delete-note', id),
  
  // Window controls
  setWindowButtonVisibility: (visible) => ipcRenderer.invoke('set-window-button-visibility', visible),
  setSidebarTrafficLayout: (sidebarOnRight, tabBarLayout) =>
    ipcRenderer.invoke('set-sidebar-traffic-layout', sidebarOnRight, tabBarLayout),
  setWindowTitle: (title) => ipcRenderer.invoke('set-window-title', title),
  
  // Keyboard shortcuts
  getShortcuts: () => ipcRenderer.invoke('get-shortcuts'),
  getShortcutOverrides: () => ipcRenderer.invoke('get-shortcut-overrides'),
  getDefaultShortcuts: () => ipcRenderer.invoke('get-default-shortcuts'),
  setShortcuts: (shortcuts) => ipcRenderer.invoke('set-shortcuts', shortcuts),
  resetShortcuts: () => ipcRenderer.invoke('reset-shortcuts'),
  getCustomShortcuts: () => ipcRenderer.invoke('get-custom-shortcuts'),
  setCustomShortcuts: (list) => ipcRenderer.invoke('set-custom-shortcuts', list),
  getCustomGestures: () => ipcRenderer.invoke('get-custom-gestures'),
  setCustomGestures: (list) => ipcRenderer.invoke('set-custom-gestures', list),
  disableShortcuts: () => ipcRenderer.invoke('disable-shortcuts'),
  enableShortcuts: () => ipcRenderer.invoke('enable-shortcuts'),
  beginShortcutCapture: () => ipcRenderer.invoke('begin-shortcut-capture'),
  endShortcutCapture: (epoch) => ipcRenderer.invoke('end-shortcut-capture', epoch),
  onShortcutCaptureKey: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('axis-shortcut-capture-key', handler);
    return () => ipcRenderer.removeListener('axis-shortcut-capture-key', handler);
  },
  
  // Performance monitoring
  getPerformanceMetrics: () => ipcRenderer.invoke('get-performance-metrics'),
  
  // Sidebar context menu
  showSidebarContextMenu: (x, y, chromeOpts) =>
    ipcRenderer.invoke('show-sidebar-context-menu', x, y, chromeOpts),
  onSidebarContextMenuAction: (callback) => ipcRenderer.on('sidebar-context-menu-action', (event, action, extra) => callback(action, extra)),
  
  // Webpage context menu
  showWebpageContextMenu: (x, y, contextInfo) => ipcRenderer.invoke('show-webpage-context-menu', x, y, contextInfo),
  copyImageAtGuest: (guestWebContentsId, x, y) =>
    ipcRenderer.invoke('copy-image-at-guest', { guestWebContentsId, x, y }),
  writeClipboardText: (text) => ipcRenderer.invoke('write-clipboard-text', text),
  saveImageFromUrl: (url, guestWebContentsId) =>
    ipcRenderer.invoke('save-image-from-url', { url, guestWebContentsId }),
  onWebpageContextMenuAction: (callback) => ipcRenderer.on('webpage-context-menu-action', (event, action, data) => callback(action, data)),
  addToSpellCheckerDictionary: (word) => ipcRenderer.invoke('add-to-spellcheck-dictionary', word),
  
  // URL bar context menu
  showUrlBarContextMenu: (x, y, contextInfo) => ipcRenderer.invoke('show-urlbar-context-menu', x, y, contextInfo),
  onUrlBarContextMenuAction: (callback) => ipcRenderer.on('urlbar-context-menu-action', (event, action, data) => callback(action, data)),

  // Shell text fields (search, chat, find, rename, …)
  showEditableContextMenu: (x, y, contextInfo) =>
    ipcRenderer.invoke('show-editable-context-menu', x, y, contextInfo),
  onRefocusEditableForEmoji: (callback) =>
    ipcRenderer.on('axis-refocus-editable-for-emoji', () => callback()),
  
  // Tab context menu
  showTabContextMenu: (x, y, tabInfo) => ipcRenderer.invoke('show-tab-context-menu', x, y, tabInfo),
  onTabContextMenuAction: (callback) => ipcRenderer.on('tab-context-menu-action', (event, action, data) => callback(action, data)),
  
  // Tab group context menu
  showTabGroupContextMenu: (x, y, info) => ipcRenderer.invoke('show-tab-group-context-menu', x, y, info),
  onTabGroupContextMenuAction: (callback) => ipcRenderer.on('tab-group-context-menu-action', (event, action, data) => callback(action, data)),
  
  // Icon picker
  showIconPicker: (type) => ipcRenderer.invoke('show-icon-picker', type),
  onTriggerNativeEmojiPicker: (callback) => ipcRenderer.on('trigger-native-emoji-picker', (event, type) => callback(type)),

  getAboutInfo: () => ipcRenderer.invoke('axis-about-info'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  getUpdateStatus: () => ipcRenderer.invoke('axis-update-get-status'),
  restartToUpdate: () => ipcRenderer.invoke('axis-update-restart'),
  setAutomaticUpdateChecks: (enabled) => ipcRenderer.invoke('axis-set-auto-updates', enabled !== false),
  dismissUpdateBanner: () => ipcRenderer.invoke('axis-update-dismiss'),
  onAxisUpdateStatus: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('axis-update-status', handler);
    return () => ipcRenderer.removeListener('axis-update-status', handler);
  },
  getWindowFullscreen: () => ipcRenderer.invoke('axis-window-get-fullscreen'),
  onWindowFullscreen: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('axis-window-fullscreen', handler);
    return () => ipcRenderer.removeListener('axis-window-fullscreen', handler);
  },
  onGuestHtmlFullscreen: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('axis-guest-html-fullscreen', handler);
    return () => ipcRenderer.removeListener('axis-guest-html-fullscreen', handler);
  }
});
