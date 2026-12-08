/**
 * Cmd+Z undo for sidebar tab actions (close, clear, pin, rename, icon, favorites, groups).
 * Attached to AxisBrowser.prototype from renderer.js.
 */
(function (global) {
  'use strict';

  const UNDO_MAX = 20;

  const undoMethods = {
    _syncUndoShortcutState() {
      const pending =
        (Array.isArray(this.tabUndoStack) && this.tabUndoStack.length > 0) ||
        (Array.isArray(this.closedTabs) && this.closedTabs.length > 0);
      try {
        window.electronAPI?.setAxisUndoPending?.(pending);
      } catch (_) {}
    },

    _isNativeUndoField(el) {
      if (!el || el.nodeType !== 1) return false;
      if (
        el.closest?.(
          '#url-bar-input, #url-bar-display, .url-bar-field, .url-bar-center, .axis-split-pane-urlbar, .axis-split-pane-urlbar .url-bar-input, .axis-split-pane-urlbar .url-bar-field'
        )
      ) {
        return false;
      }
      if (el.tagName === 'INPUT') {
        if (el.readOnly || el.disabled) return false;
        const type = String(el.type || 'text').toLowerCase();
        if (
          [
            'button',
            'checkbox',
            'radio',
            'file',
            'submit',
            'reset',
            'hidden',
            'range',
            'color',
            'image'
          ].includes(type)
        ) {
          return false;
        }
        return true;
      }
      if (el.tagName === 'TEXTAREA') return !el.readOnly && !el.disabled;
      if (el.tagName === 'SELECT') return false;
      return !!el.isContentEditable;
    },

    _forgetClosedTabMatch(oldTabId, snapshot) {
      if (!Array.isArray(this.closedTabs) || this.closedTabs.length === 0) return;
      let idx = -1;
      if (oldTabId != null) {
        const want = this._normalizeTabMapKey(oldTabId);
        idx = this.closedTabs.findIndex((t) => {
          const id = this._normalizeTabMapKey(t.id ?? t.oldTabId);
          return want != null && id === want;
        });
      }
      if (idx < 0 && snapshot?.url) {
        const title = snapshot.customTitle || snapshot.title;
        idx = this.closedTabs.findIndex(
          (t) => t.url === snapshot.url && (t.customTitle || t.title) === title
        );
      }
      if (idx >= 0) this.closedTabs.splice(idx, 1);
    },

    _forgetUndoCloseForTab(oldTabId, snapshot) {
      if (!Array.isArray(this.tabUndoStack) || this.tabUndoStack.length === 0) return;
      const want = this._normalizeTabMapKey(oldTabId);
      const title = snapshot?.customTitle || snapshot?.title;
      for (let i = this.tabUndoStack.length - 1; i >= 0; i--) {
        const action = this.tabUndoStack[i];
        if (action?.type !== 'close_tab') continue;
        const data = action.data || action.snapshot;
        const actionId = this._normalizeTabMapKey(action.oldTabId);
        const sameId = want != null && actionId === want;
        const samePage =
          !!snapshot?.url &&
          data?.url === snapshot.url &&
          (data?.customTitle || data?.title) === title;
        if (sameId || samePage) {
          this.tabUndoStack.splice(i, 1);
          break;
        }
      }
      this._syncUndoShortcutState();
    },

    _ensureGroupFromUndoSnapshot(groupSnapshot, tabGroupId) {
      const existingKey = this.findTabGroupKey(tabGroupId ?? groupSnapshot?.id);
      if (existingKey != null && this.tabGroups.has(existingKey)) return existingKey;
      if (!groupSnapshot?.id) return null;
      this.tabGroups.set(groupSnapshot.id, {
        id: groupSnapshot.id,
        name: groupSnapshot.name,
        icon: groupSnapshot.icon,
        iconType: groupSnapshot.iconType,
        color: groupSnapshot.color,
        pinned: groupSnapshot.pinned === true,
        open: groupSnapshot.open !== false,
        hadTabs: true,
        tabIds: []
      });
      return groupSnapshot.id;
    },

    _pushUndo(action) {
      if (this._suppressUndo || !action?.type) return;
      if (!Array.isArray(this.tabUndoStack)) this.tabUndoStack = [];
      this.tabUndoStack.push(action);
      if (this.tabUndoStack.length > UNDO_MAX) {
        this.tabUndoStack = this.tabUndoStack.slice(-UNDO_MAX);
      }
      this._syncUndoShortcutState();
    },

    _sidebarSectionNodesForUndo(container, separator, newTabBtn, pinnedSection) {
      const children = Array.from(container?.children || []);
      const sepIdx = separator ? children.indexOf(separator) : children.length;
      const nodes = [];
        const live = (c) =>
        c &&
        c.classList &&
        !c.classList.contains('closing') &&
        c.dataset?.axisClosing !== '1';
      if (pinnedSection) {
        for (let i = 0; i < sepIdx; i++) {
          const c = children[i];
          if (!live(c)) continue;
          if (c.classList.contains('tab') || c.classList.contains('tab-group')) nodes.push(c);
        }
      } else {
        for (let i = sepIdx + 1; i < children.length; i++) {
          const c = children[i];
          if (c === newTabBtn || !live(c)) continue;
          if (c.classList.contains('tab')) nodes.push(c);
        }
      }
      return nodes;
    },

    _getUndoTabSidebarIndex(tabId) {
      const tid = this._normalizeTabMapKey(tabId);
      if (tid == null) return { inGroup: false, indexAmongSiblings: -1, indexInSection: -1 };
      let el = document.querySelector(`[data-tab-id="${tid}"]`);
      const tabsContainer = this.elements?.tabsContainer;
      if (el?.classList?.contains('axis-split-hidden')) {
        const sid = this.tabs.get(tid)?.splitViewId;
        const pill =
          sid && tabsContainer
            ? tabsContainer.querySelector(`.axis-split-tab[data-split-id="${sid}"]`)
            : null;
        if (pill?.isConnected) el = pill;
      }
      if (!el?.parentNode) return { inGroup: false, indexAmongSiblings: -1, indexInSection: -1 };

      const parent = el.parentNode;
      if (parent.classList?.contains('tab-group-content')) {
        const groupEl = parent.closest('.tab-group');
        return {
          inGroup: true,
          groupId: groupEl?.dataset?.tabGroupId ?? null,
          indexInGroup: Array.from(parent.children).indexOf(el)
        };
      }

      const separator = this.elements?.tabsSeparator;
      const newTabBtn = this.elements?.sidebarNewTabBtn;
      if (parent === tabsContainer) {
        const children = Array.from(tabsContainer.children);
        const sepIdx = separator ? children.indexOf(separator) : children.length;
        const rawIdx = children.indexOf(el);
        const pinnedSection = sepIdx < 0 || rawIdx < sepIdx;
        const sectionNodes = this._sidebarSectionNodesForUndo(
          tabsContainer,
          separator,
          newTabBtn,
          pinnedSection
        );
        const indexInSection = sectionNodes.indexOf(el);
        const refOf = (node) => {
          if (!node) return null;
          if (node.classList?.contains('axis-split-tab') && node.dataset?.splitId) {
            return { splitId: String(node.dataset.splitId) };
          }
          if (node.dataset?.tabId) return { tabId: String(node.dataset.tabId) };
          return null;
        };
        return {
          inGroup: false,
          pinnedSection,
          indexAmongSiblings: rawIdx,
          indexInSection,
          before: refOf(sectionNodes[indexInSection - 1]),
          after: refOf(sectionNodes[indexInSection + 1])
        };
      }
      return { inGroup: false, indexAmongSiblings: -1, indexInSection: -1 };
    },

    _snapshotTabForUndo(tabId) {
      const tid = this._normalizeTabMapKey(tabId);
      if (tid == null) return null;
      const tab = this.tabs.get(tid);
      if (!tab || tab.isFavoriteTab) return null;

      const cur = this._normalizeTabMapKey(this.currentTab);
      const isCurrent = cur === tid;
      if (isCurrent && tab.url === this.NEWTAB_URL) {
        this.saveNewTabPageStateToTab(tid);
      }

      let url = tab.url;
      try {
        if (tab.webview && typeof tab.webview.getURL === 'function') {
          const live = tab.webview.getURL();
          if (live && live !== 'about:blank') url = live;
        }
      } catch (_) {}

      let newTabPageState;
      if (tab.newTabPageState) {
        try {
          newTabPageState = JSON.parse(JSON.stringify(tab.newTabPageState));
        } catch (_) {
          newTabPageState = { ...tab.newTabPageState };
        }
      }

      const tabGroupId = tab.tabGroupId ?? null;
      const splitViewId = tab.splitViewId ? String(tab.splitViewId) : null;
      let splitPeerIds = [];
      let splitSizes = null;
      if (splitViewId && typeof this._splitMembers === 'function') {
        splitPeerIds = this._splitMembers(splitViewId).filter((id) => id !== tid);
        try {
          const liveSizes = this._splitSizes?.get?.(splitViewId);
          if (liveSizes) splitSizes = JSON.parse(JSON.stringify(liveSizes));
        } catch (_) {}
      }
      return {
        url,
        title: tab.title || 'Untitled',
        customTitle: tab.customTitle || null,
        customIcon: tab.customIcon || null,
        customIconType: tab.customIconType || null,
        favicon: tab.favicon || null,
        pinned: !!tab.pinned,
        savedLinkUrl: tab.savedLinkUrl || null,
        tabGroupId,
        groupSnapshot: tabGroupId != null ? this._snapshotTabGroupForUndo(tabGroupId) : null,
        newTabPageState,
        sidebarIndex: this._getUndoTabSidebarIndex(tid),
        wasActive: isCurrent,
        splitViewId,
        splitOrder: Number.isFinite(tab.splitOrder) ? tab.splitOrder : null,
        splitPeerIds,
        splitSizes
      };
    },

    _snapshotTabGroupForUndo(groupId) {
      const gKey = this.findTabGroupKey(groupId);
      if (gKey == null) return null;
      const g = this.tabGroups.get(gKey);
      if (!g) return null;
      const el = document.querySelector(`[data-tab-group-id="${gKey}"]`);
      const tabsContainer = this.elements?.tabsContainer;
      let indexAmongSiblings = -1;
      if (el && tabsContainer && el.parentNode === tabsContainer) {
        indexAmongSiblings = Array.from(tabsContainer.children).indexOf(el);
      }
      return {
        id: g.id,
        name: g.name,
        icon: g.icon,
        iconType: g.iconType,
        color: g.color,
        pinned: g.pinned,
        open: g.open,
        hadTabs: g.hadTabs,
        tabIds: Array.isArray(g.tabIds) ? g.tabIds.slice() : [],
        sidebarIndex: indexAmongSiblings
      };
    },

    _insertGroupElementAtUndoIndex(groupId, sidebarIndex) {
      const idx =
        sidebarIndex?.indexInSection >= 0
          ? sidebarIndex.indexInSection
          : sidebarIndex?.indexAmongSiblings;
      if (idx == null || idx < 0) return;
      const container = this.elements?.tabsContainer;
      const separator = this.elements?.tabsSeparator;
      if (!container) return;
      const gKey = this.findTabGroupKey?.(groupId) ?? groupId;
      const el = document.querySelector(`[data-tab-group-id="${gKey}"]`);
      if (!el) return;
      const sectionNodes = this._sidebarSectionNodesForUndo(
        container,
        separator,
        this.elements?.sidebarNewTabBtn,
        true
      );
      const target = sectionNodes[idx];
      if (target && target !== el) {
        container.insertBefore(el, target);
      } else if (!target && separator) {
        container.insertBefore(el, separator);
      }
    },

    _undoNeighborNode(ref) {
      if (!ref) return null;
      const container = this.elements?.tabsContainer;
      if (!container) return null;
      if (ref.splitId) {
        return container.querySelector(`.axis-split-tab[data-split-id="${ref.splitId}"]`);
      }
      if (!ref.tabId) return null;
      const node = container.querySelector(`[data-tab-id="${ref.tabId}"]`);
      if (!node) return null;
      if (node.classList.contains('axis-split-hidden')) {
        const sid = this.tabs.get(this._normalizeTabMapKey(ref.tabId))?.splitViewId;
        if (sid) return container.querySelector(`.axis-split-tab[data-split-id="${sid}"]`) || node;
      }
      return node;
    },

    _placeNodeBesideUndoNeighbors(el, sidebarIndex) {
      if (!el || !sidebarIndex) return false;
      const after = this._undoNeighborNode(sidebarIndex.after);
      if (after && after !== el && after.parentNode) {
        after.parentNode.insertBefore(el, after);
        return true;
      }
      const before = this._undoNeighborNode(sidebarIndex.before);
      if (before && before !== el && before.parentNode) {
        before.parentNode.insertBefore(el, before.nextSibling);
        return true;
      }
      return false;
    },

    _insertTabElementAtUndoIndex(tabId, sidebarIndex) {
      if (!sidebarIndex || sidebarIndex.inGroup) return;
      const el = document.querySelector(`[data-tab-id="${tabId}"]`);
      const container = this.elements?.tabsContainer;
      const separator = this.elements?.tabsSeparator;
      const newTabBtn = this.elements?.sidebarNewTabBtn;
      if (!el || !container) return;

      if (this._placeNodeBesideUndoNeighbors(el, sidebarIndex)) {
        container.scrollTop = container.scrollTop;
        return;
      }

      const tab = this.tabs.get(this._normalizeTabMapKey(tabId));
      let pinnedSection = sidebarIndex.pinnedSection;
      if (pinnedSection !== true && pinnedSection !== false) {
        pinnedSection = !!(tab?.pinned || tab?.tabGroupId);
      }
      const idx =
        sidebarIndex.indexInSection >= 0
          ? sidebarIndex.indexInSection
          : sidebarIndex.indexAmongSiblings;
      if (idx < 0) return;

      const sectionNodes = this._sidebarSectionNodesForUndo(
        container,
        separator,
        newTabBtn,
        pinnedSection
      ).filter((node) => node !== el);
      const target = sectionNodes[idx];
      if (target && target !== el) {
        container.insertBefore(el, target);
      } else if (pinnedSection && separator) {
        container.insertBefore(el, separator);
      }
    },

    _restoreUndoSidebarDomPlacement(tabId, snapshot) {
      if (!snapshot) return;
      if (snapshot.groupSnapshot?.sidebarIndex >= 0 && snapshot.tabGroupId != null) {
        this._insertGroupElementAtUndoIndex(snapshot.tabGroupId, {
          indexInSection: snapshot.groupSnapshot.sidebarIndex,
          pinnedSection: true
        });
      }
      if (snapshot.sidebarIndex && !snapshot.sidebarIndex.inGroup) {
        const index = { ...snapshot.sidebarIndex };
        if (index.anchorTabId == null && Array.isArray(snapshot.splitPeerIds) && snapshot.splitPeerIds.length) {
          index.anchorTabId = snapshot.splitPeerIds[0];
        }
        this._insertTabElementAtUndoIndex(tabId, index);
      }
    },

    _pinUndoTabPlacement(tabId, snapshot) {
      const place = () => {
        try {
          this._restoreUndoSidebarDomPlacement(tabId, snapshot);
        } catch (_) {}
      };
      place();
      requestAnimationFrame(() => {
        place();
        requestAnimationFrame(place);
      });
      setTimeout(place, 420);
    },

    _applyFullTabSnapshot(tabId, snapshot) {
      const tab = this.tabs.get(tabId);
      if (!tab || !snapshot) return;

      tab.title = snapshot.title;
      tab.customTitle = snapshot.customTitle;
      tab.customIcon = snapshot.customIcon;
      tab.customIconType = snapshot.customIconType;
      tab.favicon = snapshot.favicon;
      if (snapshot.savedLinkUrl) tab.savedLinkUrl = snapshot.savedLinkUrl;
      if (snapshot.newTabPageState) tab.newTabPageState = snapshot.newTabPageState;
      this.tabs.set(tabId, tab);

      const tabElement = document.querySelector(`[data-tab-id="${tabId}"]`);
      if (tabElement) {
        const titleEl = tabElement.querySelector('.tab-title');
        if (titleEl) titleEl.textContent = snapshot.customTitle || snapshot.title;
        if (snapshot.customIcon) {
          this.updateTabIcon(tabElement, tabId);
        } else if (snapshot.favicon) {
          this.updateTabFavicon(tabId, tabElement);
        }
      }

      this._applyRecoveredTabState(tabId, snapshot);
    },

    _syncActiveTabHighlight() {
      const cur = this._normalizeTabMapKey(this.currentTab);
      const curTab = cur != null ? this.tabs.get(cur) : null;
      document.querySelectorAll('.tab.active').forEach((el) => el.classList.remove('active'));
      if (cur == null) return;
      document.querySelector(`[data-tab-id="${cur}"]`)?.classList.add('active');
      if (curTab?.splitViewId) {
        document
          .querySelector(`.axis-split-tab[data-split-id="${curTab.splitViewId}"]`)
          ?.classList.add('active');
      }
    },

    _restoreTabFromSnapshot(snapshot, options = {}) {
      if (!snapshot?.url) return null;

      const urlToLoad = this.sanitizeUrl(snapshot.url) || snapshot.url;
      /* Undo puts the tab back. It does not become the page you are looking at. */
      const shouldActivate = options.activate === true;
      /* Place the row before any switch. Activating first lets a later sync park the tab at the end. */
      const newTabId = this.createNewTab(urlToLoad, {
        skipActivate: true,
        preserveNewTabState: !!snapshot.newTabPageState,
        skipEnterAnimation: true,
        undoSidebarIndex: snapshot.sidebarIndex || null
      });
      const tab = this.tabs.get(newTabId);
      if (!tab) return null;

      if (tab.webview && this._normalizeTabMapKey(this.currentTab) !== newTabId) {
        try { this._styleInactiveTabWebview(tab.webview, newTabId); } catch (_) {}
      }

      this._applyFullTabSnapshot(newTabId, snapshot);

      if (snapshot.newTabPageState) {
        this._resetNewTabPageOnShow = false;
      }

      const tabElement = document.querySelector(`[data-tab-id="${newTabId}"]`);
      if (snapshot.pinned && tabElement) {
        tab.pinned = true;
        this.tabs.set(newTabId, tab);
        tabElement.classList.add('pinned');
        this.setupPinnedTabCloseButton(tabElement, newTabId);
        this.organizeTabsByPinnedState();
      }

      if (!options.skipGroupAssign && snapshot.tabGroupId != null) {
        const gKey = this._ensureGroupFromUndoSnapshot(snapshot.groupSnapshot, snapshot.tabGroupId);
        if (gKey != null && this.tabGroups.has(gKey)) {
          const idx = snapshot.sidebarIndex?.inGroup ? snapshot.sidebarIndex.indexInGroup : undefined;
          this.addTabToTabGroup(newTabId, gKey, true, idx);
        }
      }

      this._pinUndoTabPlacement(newTabId, snapshot);

      if (Array.isArray(snapshot.splitPeerIds) && snapshot.splitPeerIds.length) {
        const peers = snapshot.splitPeerIds
          .map((id) => this._normalizeTabMapKey(id))
          .filter((id) => id != null && this.tabs.has(id));
        if (peers.length) {
          const peerSplit = this.tabs.get(peers[0])?.splitViewId;
          const allInSameSplit =
            peerSplit && peers.every((id) => this.tabs.get(id)?.splitViewId === peerSplit);
          try {
            if (allInSameSplit && typeof this.addTabToSplit === 'function') {
              const idx =
                Number.isFinite(snapshot.splitOrder) ? Math.max(0, snapshot.splitOrder) : peers.length;
              this.addTabToSplit(peerSplit, newTabId, {
                index: idx,
                focus: false,
                preserveSizes: true
              });
            } else if (typeof this.createSplitView === 'function') {
              const order = peers.slice();
              const insertAt =
                Number.isFinite(snapshot.splitOrder)
                  ? Math.max(0, Math.min(order.length, snapshot.splitOrder))
                  : order.length;
              order.splice(insertAt, 0, newTabId);
              this.createSplitView(order, {
                noFocus: true,
                sizes: snapshot.splitSizes || null
              });
            }
          } catch (_) {}
          this._pinUndoTabPlacement(newTabId, snapshot);
          try {
            this._applySplitLayout?.();
          } catch (_) {}
        }
      }

      requestAnimationFrame(() => {
        try { this._splitSyncSidebar?.(); } catch (_) {}
        this._pinUndoTabPlacement(newTabId, snapshot);
        const hidden = document.querySelector(`[data-tab-id="${newTabId}"]`);
        if (hidden?.classList.contains('axis-split-hidden')) {
          const sid = this.tabs.get(newTabId)?.splitViewId;
          const pill = sid
            ? document.querySelector(`.axis-split-tab[data-split-id="${sid}"]`)
            : null;
          if (pill) this._placeNodeBesideUndoNeighbors(pill, snapshot.sidebarIndex);
        }
        const stay = this._normalizeTabMapKey(this.currentTab);
        if (stay !== newTabId) {
          const live = this.tabs.get(newTabId);
          if (live?.webview) {
            try { this._styleInactiveTabWebview(live.webview, newTabId); } catch (_) {}
          }
        }
        this._syncActiveTabHighlight?.();
        const placed = document.querySelector(`[data-tab-id="${newTabId}"]`);
        if (
          placed &&
          placed.dataset.axisEnterPlayed !== '1' &&
          !placed.classList.contains('axis-split-hidden')
        ) {
          placed.dataset.axisEnterPlayed = '1';
          this._animateTabEnter?.(placed, { animateEnter: true });
        }
        this._refreshTabsScrollEdges?.();
      });

      if (!this.isIncognitoWindow) this.savePinnedTabs();

      if (shouldActivate) {
        const cur = this._normalizeTabMapKey(this.currentTab);
        if (cur !== newTabId) this.switchToTab(newTabId);
        const live = this.tabs.get(newTabId);
        if (live && urlToLoad && urlToLoad !== this.NEWTAB_URL && urlToLoad !== 'axis://settings') {
          if (!live.webview) {
            live.webview = this.createTabWebview(newTabId, this._settingsWebviewOptionsForTab(live));
            this.tabs.set(newTabId, live);
          }
          if (live.webview && !live.webview.src) {
            live.webview.src = urlToLoad;
          }
        }
      }

      return newTabId;
    },

    _snapshotClearUnpinnedBatch() {
      const tabIds = this._collectUnpinnedTabIdsForClear();
      const tabs = tabIds
        .map((id) => {
          const snapshot = this._snapshotTabForUndo(id);
          return snapshot ? { oldTabId: id, snapshot } : null;
        })
        .filter(Boolean);

      const groups = Array.from(this.tabGroups.values())
        .filter((g) => g.pinned === false)
        .map((g) => this._snapshotTabGroupForUndo(g.id))
        .filter(Boolean);

      return {
        tabs,
        groups,
        activeTabId: this.currentTab
      };
    },

    _undoClearUnpinnedBatch(data) {
      if (!data?.tabs?.length && !data?.groups?.length) return;

      const tabIdMap = new Map();
      this._suppressUndo = true;
      try {
        for (const g of data.groups || []) {
          this.tabGroups.set(g.id, {
            id: g.id,
            name: g.name,
            icon: g.icon,
            iconType: g.iconType,
            color: g.color,
            pinned: g.pinned,
            open: g.open,
            hadTabs: g.hadTabs,
            tabIds: []
          });
        }

        for (const entry of data.tabs || []) {
          const newId = this._restoreTabFromSnapshot(entry.snapshot, {
            activate: false,
            skipGroupAssign: true
          });
          if (newId != null) tabIdMap.set(entry.oldTabId, newId);
        }

        for (const g of data.groups || []) {
          const group = this.tabGroups.get(g.id);
          if (!group) continue;
          group.tabIds = (g.tabIds || [])
            .map((oldId) => {
              const key = this._normalizeTabMapKey(oldId);
              return tabIdMap.get(oldId) ?? (key != null ? tabIdMap.get(key) : undefined);
            })
            .filter((id) => id != null);
          group.open = g.open;
          group.hadTabs = group.tabIds.length > 0;
          group.pinned = g.pinned === true;
          this.tabGroups.set(g.id, group);
          for (const newId of group.tabIds) {
            const tab = this.tabs.get(newId);
            if (!tab) continue;
            tab.tabGroupId = group.id;
            tab.pinned = true;
            this.tabs.set(newId, tab);
          }
        }

        this.syncSidebarFromTabGroups();

        for (const entry of data.tabs || []) {
          const newId = tabIdMap.get(entry.oldTabId);
          if (newId != null && entry.snapshot) {
            this._restoreUndoSidebarDomPlacement(newId, entry.snapshot);
          }
        }
        for (const g of data.groups || []) {
          if (g.sidebarIndex >= 0) {
            this._insertGroupElementAtUndoIndex(g.id, {
              indexInSection: g.sidebarIndex,
              pinnedSection: true
            });
          }
        }
        requestAnimationFrame(() => {
          for (const entry of data.tabs || []) {
            const newId = tabIdMap.get(entry.oldTabId);
            if (newId != null && entry.snapshot) {
              this._restoreUndoSidebarDomPlacement(newId, entry.snapshot);
            }
          }
          for (const g of data.groups || []) {
            if (g.sidebarIndex >= 0) {
              this._insertGroupElementAtUndoIndex(g.id, {
                indexInSection: g.sidebarIndex,
                pinnedSection: true
              });
            }
          }
        });

        const activeOld = data.activeTabId;
        if (activeOld != null) {
          const key = this._normalizeTabMapKey(activeOld);
          const mapped = tabIdMap.get(activeOld) ?? (key != null ? tabIdMap.get(key) : undefined);
          if (mapped != null) this.switchToTab(mapped);
        } else if (this.currentTab == null && this.tabs.size > 0) {
          const first = Array.from(this.tabs.keys()).find((id) => this._canFocusTabAsActive?.(id));
          if (first != null) this.switchToTab(first);
        }

        this.updatePinnedSeparatorVisibility?.();
        this.updateEmptyState?.();
        this._refreshTabsScrollEdges?.();
        void this.savePinnedTabs();
        void this.saveTabGroups();
        void this.saveUnpinnedTabs();
        this._scheduleUnpinnedTabsRecoverySave?.();
      } finally {
        this._suppressUndo = false;
      }
    },

    _undoPinState(tabId, shouldPin, savedLinkUrl) {
      const tid = this._normalizeTabMapKey(tabId);
      if (tid == null) return;
      const tab = this.tabs.get(tid);
      const tabElement = this._resolveLooseSidebarTabElement?.(tid) ||
        document.querySelector(`[data-tab-id="${tid}"]`);
      if (!tab || !tabElement) return;

      const isPinned = !!shouldPin;
      tab.pinned = isPinned;
      tab.savedLinkUrl = isPinned ? (savedLinkUrl || null) : null;
      this.tabs.set(tid, tab);

      if (isPinned) {
        tabElement.classList.add('pinned');
        this.setupPinnedTabCloseButton(tabElement, tid);
        this.updatePinnedTabClosedState(tid);
      } else {
        tabElement.classList.remove('pinned', 'closed');
        this.removePinnedTabCloseButton(tabElement);
      }

      this.organizeTabsByPinnedState();
      this.savePinnedTabs();
    },

    _undoRenameTab(tabId, previousTitle, previousCustomTitle) {
      const tid = this._normalizeTabMapKey(tabId);
      if (tid == null) return;
      const tab = this.tabs.get(tid);
      if (!tab) return;
      tab.title = previousTitle;
      tab.customTitle = previousCustomTitle;
      this.tabs.set(tid, tab);
      const el = document.querySelector(`[data-tab-id="${tid}"]`);
      const titleEl = el?.querySelector('.tab-title');
      if (titleEl) titleEl.textContent = previousCustomTitle || previousTitle;
    },

    _undoRenameTabGroup(groupId, previousName) {
      const gKey = this.findTabGroupKey(groupId);
      if (gKey == null) return;
      const tabGroup = this.tabGroups.get(gKey);
      if (!tabGroup) return;
      tabGroup.name = previousName;
      this.tabGroups.set(gKey, tabGroup);
      const el = document.querySelector(`[data-tab-group-id="${gKey}"]`);
      const titleEl = el?.querySelector('.tab-title');
      if (titleEl && titleEl.tagName === 'SPAN') titleEl.textContent = previousName;
      this.saveTabGroups();
    },

    _undoTabIcon(tabId, previousIcon, previousIconType) {
      const tid = this._normalizeTabMapKey(tabId);
      if (tid == null) return;
      const tab = this.tabs.get(tid);
      if (!tab) return;
      tab.customIcon = previousIcon;
      tab.customIconType = previousIconType;
      this.tabs.set(tid, tab);
      const el = document.querySelector(`[data-tab-id="${tid}"]`);
      if (el) this.updateTabIcon(el, tid);
    },

    _undoTabGroupIcon(groupId, previousIcon, previousIconType) {
      const gKey = this.findTabGroupKey(groupId);
      if (gKey == null) return;
      const tabGroup = this.tabGroups.get(gKey);
      if (!tabGroup) return;
      tabGroup.icon = previousIcon;
      tabGroup.iconType = previousIconType;
      this.tabGroups.set(gKey, tabGroup);
      this.saveTabGroups();
      this.renderTabGroups();
    },

    async _undoFavoriteIcon(favoriteId, previousIcon, previousIconType) {
      const fav = this.favorites.find((f) => f.id === favoriteId);
      if (!fav) return;
      fav.customIcon = previousIcon;
      fav.customIconType = previousIconType;
      const rt = this._normalizeTabMapKey(fav.runtimeTabId);
      if (rt != null && this.tabs.has(rt)) {
        const tab = this.tabs.get(rt);
        tab.customIcon = previousIcon;
        tab.customIconType = previousIconType;
        this.tabs.set(rt, tab);
        const el = document.querySelector(`[data-tab-id="${rt}"]`);
        if (el) this.updateTabIcon(el, rt);
      }
      await this.saveFavorites();
      this.renderFavorites();
    },

    async _undoAddFavorite(favoriteId) {
      this._suppressUndo = true;
      try {
        const before = this.favorites.length;
        this.favorites = this.favorites.filter((f) => f.id !== favoriteId);
        if (this.favorites.length === before) return;
        await this.saveFavorites();
        this.renderFavorites();
      } finally {
        this._suppressUndo = false;
      }
    },

    async _undoRemoveFavorite(favoriteSnapshot, index) {
      if (!favoriteSnapshot?.id) return;
      this._suppressUndo = true;
      try {
        const copy = JSON.parse(JSON.stringify(favoriteSnapshot));
        copy.runtimeTabId = null;
        const idx = Number.isFinite(index) && index >= 0 ? index : this.favorites.length;
        this.favorites.splice(idx, 0, copy);
        await this.saveFavorites();
        this.renderFavorites();
      } finally {
        this._suppressUndo = false;
      }
    },

    performTabUndo() {
      return this.performUndo();
    },

    performUndo() {
      if (!Array.isArray(this.tabUndoStack)) this.tabUndoStack = [];
      if (!Array.isArray(this.closedTabs)) this.closedTabs = [];

      const hasAxisUndo = this.tabUndoStack.length > 0 || this.closedTabs.length > 0;
      const active = document.activeElement;
      if (!hasAxisUndo && this._isNativeUndoField(active)) {
        const before = active.value ?? active.innerHTML;
        try {
          document.execCommand('undo');
        } catch (_) {}
        const after = active.value ?? active.innerHTML;
        if (before !== after) return true;
      }

      if (this.tabUndoStack.length === 0) {
        if (this.closedTabs.length > 0) {
          this.recoverClosedTab();
          this._syncUndoShortcutState();
          return true;
        }
        return false;
      }

      const action = this.tabUndoStack.pop();
      this._suppressUndo = true;
      try {
        if (!action?.type) {
          if (this.closedTabs.length > 0) {
            this.recoverClosedTab();
            return true;
          }
          return false;
        }
        switch (action.type) {
          case 'close_tab': {
            const data = action.data || action.snapshot;
            const newTabId = this._restoreTabFromSnapshot(data, { activate: false });
            this._forgetClosedTabMatch(action.oldTabId, data);
            if (newTabId != null) {
              this.showNotification(`Undo: Restored ${data.customTitle || data.title}`, 'success');
            } else if (this.closedTabs.length > 0) {
              this.recoverClosedTab();
            }
            break;
          }
          case 'split_membership':
            this.restoreSplitMembership?.(action.before);
            this.showNotification('Undo: Split restored', 'success');
            break;
          case 'clear_unpinned_batch':
            this._undoClearUnpinnedBatch(action.data);
            this.showNotification('Undo: Restored cleared tabs', 'success');
            break;
          case 'pin_tab':
            this._undoPinState(action.tabId, false, null);
            this.showNotification('Undo: Tab unpinned', 'success');
            break;
          case 'unpin_tab':
            this._undoPinState(action.tabId, true, action.savedLinkUrl);
            this.showNotification('Undo: Tab pinned', 'success');
            break;
          case 'add_favorite':
            void this._undoAddFavorite(action.favoriteId);
            this.showNotification('Undo: Removed from Favorites', 'success');
            break;
          case 'remove_favorite':
            void this._undoRemoveFavorite(action.favorite, action.index);
            this.showNotification('Undo: Restored Favorite', 'success');
            break;
          case 'rename_tab':
            this._undoRenameTab(action.tabId, action.previousTitle, action.previousCustomTitle);
            this.showNotification('Undo: Tab name restored', 'success');
            break;
          case 'rename_tab_group':
            this._undoRenameTabGroup(action.groupId, action.previousName);
            this.showNotification('Undo: Tab group name restored', 'success');
            break;
          case 'change_icon_tab':
            this._undoTabIcon(action.tabId, action.previousIcon, action.previousIconType);
            this.showNotification('Undo: Tab icon restored', 'success');
            break;
          case 'change_icon_tab_group':
            this._undoTabGroupIcon(action.groupId, action.previousIcon, action.previousIconType);
            this.showNotification('Undo: Tab group icon restored', 'success');
            break;
          case 'change_icon_favorite':
            void this._undoFavoriteIcon(action.favoriteId, action.previousIcon, action.previousIconType);
            this.showNotification('Undo: Favorite icon restored', 'success');
            break;
          case 'split_close_batch': {
            const data = action.data || {};
            const snaps = Array.isArray(data.snapshots) ? data.snapshots : [];
            const memberIds = [];
            for (const snap of snaps) {
              const newId = this._restoreTabFromSnapshot(snap, { activate: false, skipGroupAssign: true });
              if (newId != null) memberIds.push(newId);
            }
            if (memberIds.length >= 2 && typeof this.createSplitView === 'function') {
              this.createSplitView(memberIds, {
                focusTabId: memberIds[0],
                vertical: !!data.vertical
              });
            } else if (memberIds.length === 1) {
              this.switchToTab(memberIds[0]);
            }
            this.showNotification('Undo: Restored split', 'success');
            break;
          }
          case 'tidy_sections': {
            const moves = Array.isArray(action.moves) ? action.moves : [];
            for (let i = moves.length - 1; i >= 0; i--) {
              const move = moves[i];
              const key = this._normalizeTabMapKey(move.tabId);
              const tab = key != null ? this.tabs.get(key) : null;
              if (!tab) continue;
              tab.tidySectionKey = move.prevSection || null;
              tab.tidySectionLabel = null;
              this.tabs.set(key, tab);
            }
            this._syncTidySectionDom?.();
            this._reorderLooseTabsByTidySections?.();
            this.showNotification('Undo: Tidy sections reverted', 'success');
            break;
          }
          case 'tidy_tabs': {
            const moves = Array.isArray(action.moves) ? action.moves : [];
            for (let i = moves.length - 1; i >= 0; i--) {
              const move = moves[i];
              this.removeTabFromTabGroup(move.tabId, move.tabGroupId, true);
              const key = this._normalizeTabMapKey(move.tabId);
              const tab = key != null ? this.tabs.get(key) : null;
              if (tab) {
                tab.pinned = false;
                tab.tabGroupId = undefined;
                this.tabs.set(key, tab);
              }
              const el = this._getTabElement?.(move.tabId);
              el?.classList.remove('pinned');
              if (move.sidebarIndex) {
                this._restoreUndoSidebarDomPlacement(move.tabId, { sidebarIndex: move.sidebarIndex });
              }
            }
            try { this.syncSidebarFromTabGroups?.({ force: true }); } catch (_) {}
            this.showNotification('Undo: Tidy', 'success');
            break;
          }
          case 'add_to_group':
            this.removeTabFromTabGroup(action.tabId, action.tabGroupId, true);
            if (action.sidebarIndex) {
              this._restoreUndoSidebarDomPlacement(action.tabId, {
                sidebarIndex: action.sidebarIndex
              });
              requestAnimationFrame(() => {
                this._restoreUndoSidebarDomPlacement(action.tabId, {
                  sidebarIndex: action.sidebarIndex
                });
              });
            }
            this.showNotification('Undo: Tab removed from group', 'success');
            break;
          case 'remove_from_group':
            this.addTabToTabGroup(action.tabId, action.tabGroupId, true, action.indexInGroup);
            this._restoreUndoSidebarDomPlacement(action.tabId, {
              sidebarIndex: action.sidebarIndex,
              tabGroupId: action.tabGroupId,
              groupSnapshot:
                action.groupSidebarIndex >= 0
                  ? { sidebarIndex: action.groupSidebarIndex }
                  : null
            });
            requestAnimationFrame(() => {
              this._restoreUndoSidebarDomPlacement(action.tabId, {
                sidebarIndex: action.sidebarIndex,
                tabGroupId: action.tabGroupId,
                groupSnapshot:
                  action.groupSidebarIndex >= 0
                    ? { sidebarIndex: action.groupSidebarIndex }
                    : null
              });
            });
            this.showNotification('Undo: Tab put back in group', 'success');
            break;
          case 'delete_tab_group': {
            const g = action.group;
            if (g?.id != null) {
              this._ensureGroupFromUndoSnapshot(g, g.id);
              const key = this.findTabGroupKey(g.id);
              const group = key != null ? this.tabGroups.get(key) : null;
              if (group) {
                const ids = (Array.isArray(action.memberIds) ? action.memberIds : [])
                  .map((id) => this._normalizeTabMapKey(id))
                  .filter((id) => id != null && this.tabs.has(id));
                group.tabIds = ids;
                group.open = g.open !== false;
                group.name = g.name || group.name;
                ids.forEach((id) => {
                  const tab = this.tabs.get(id);
                  if (!tab) return;
                  tab.tabGroupId = group.id;
                  tab.pinned = true;
                  this.tabs.set(id, tab);
                });
                this.tabGroups.set(group.id, group);
              }
              try { this.syncSidebarFromTabGroups?.({ force: true }); } catch (_) {}
              try { void this.saveTabGroups?.(); } catch (_) {}
            }
            this.showNotification('Undo: Tab group restored', 'success');
            break;
          }
          case 'delete_profile': {
            void (async () => {
              try {
                const restored = await window.electronAPI.restoreTrashedProfile(action.trashId);
                if (!restored?.ok) return;
                await this.refreshProfilesMenu();
                this.showNotification(`Undo: Restored “${restored.profileName || 'profile'}”`, 'success');
              } catch (_) {}
            })();
            break;
          }
          default:
            break;
        }
        return true;
      } finally {
        this._suppressUndo = false;
        this._syncUndoShortcutState();
        this._refreshTabsScrollEdges?.();
      }
    },
  };

  function attach(AxisBrowserPrototype) {
    if (!AxisBrowserPrototype) return;
    Object.assign(AxisBrowserPrototype, undoMethods);
  }

  global.AxisUndo = { attach, undoMethods };
})(typeof window !== 'undefined' ? window : global);
