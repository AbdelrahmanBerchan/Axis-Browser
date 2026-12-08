/**
 * Split view: 2–6 tabs side by side in the content area (each pane has its own URL bar),
 * merged into one sidebar pill - like Arc. Supports panes from other profiles (own session
 * partition, small profile badge), drag-a-tab-onto-the-page to split, dividers, shortcuts,
 * context menus and per-profile persistence.
 *
 * Membership lives on the tab record: `tab.splitViewId` + `tab.splitOrder`. Everything else
 * (sizes, foreign-profile ids) is persisted in `settings.splitViews`.
 * Attached to AxisBrowser.prototype from renderer.js (like axis-undo.js).
 */
(function (global) {
  'use strict';

  const MAX_PANES = 6;
  const PAD = 0;
  const GAP = 0;
  const SEAM = 1;
  const MIN_FRAC = 0.14;
  const COLLAPSE_AT = 0.085;
  const STRIP_PX = 28;

  const rowsFor = (n, vertical) => {
    if (n <= 1) return [1];
    if (n === 2) return vertical ? [1, 1] : [2];
    if (n === 3) return vertical ? [1, 1, 1] : [3];
    if (n === 4) return [2, 2];
    if (n === 5) return [3, 2];
    return [3, 3];
  };
  const equalWeights = (n) => Array.from({ length: n }, () => 1 / n);
  const normalize = (arr) => {
    const sum = arr.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0) || 1;
    return arr.map((v) => (Number.isFinite(v) ? v : 0) / sum);
  };
  /** Integer pixels that add up to `total`, so panes share an edge with no gutter. */
  const packPixels = (total, weights) => {
    const n = weights.length;
    const px = Math.max(0, Math.round(total));
    if (!n) return [];
    if (n === 1) return [px];
    const sum = weights.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0) || 1;
    const raw = weights.map((w) => (px * (Number.isFinite(w) ? w : 0)) / sum);
    const out = raw.map((v) => Math.floor(v));
    let used = out.reduce((a, b) => a + b, 0);
    const order = raw
      .map((v, i) => ({ i, frac: v - Math.floor(v) }))
      .sort((a, b) => b.frac - a.frac);
    let k = 0;
    while (used < px && order.length) {
      out[order[k % order.length].i] += 1;
      used += 1;
      k += 1;
    }
    return out;
  };
  const uid = () => `sv${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const strip = (url) => {
    const s = String(url || '');
    return s.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
  };

  const methods = {
    /* ------------------------------------------------------------------ setup */

    _splitSetup() {
      if (this._splitReady) return;
      this._splitReady = true;
      this.splitView = null;
      this._splitSizes = new Map();
      this._splitPills = new Map();
      this._splitPersistTimer = null;
      this._splitRefreshRaf = null;
      this._splitSidebarRaf = null;
      this._splitHydratedKey = null;
      this._splitEnsureChrome();
      const tabs = this.elements?.tabsContainer || document.getElementById('tabs-container');
      if (tabs && !this._splitSidebarMo) {
        this._splitSidebarMo = new MutationObserver(() => this._splitScheduleSidebarSync());
        this._splitSidebarMo.observe(tabs, { childList: true, subtree: true });
      }
      window.addEventListener('resize', () => {
        if (document.body.classList.contains('axis-split-resizing')) return;
        if (this.splitView || this._splitOf?.(this.currentTab)) this._splitScheduleRefresh();
      });
      const container = document.getElementById('webviews-container');
      if (container && !this._splitCollapseClickBound) {
        this._splitCollapseClickBound = true;
        container.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          const stripEl = e.target?.closest?.('.axis-split-strip');
          if (stripEl && container.contains(stripEl)) {
            e.preventDefault();
            e.stopPropagation();
            this._splitExpandPane(stripEl.dataset.tabId);
            return;
          }
          if (e.target?.closest?.('.axis-split-divider')) return;
          const stage = e.target?.closest?.('.axis-split-pane');
          if (!stage || !container.contains(stage)) return;
          const rawTid =
            stage.dataset.tabId ||
            stage.querySelector(':scope > webview')?.dataset?.tabId;
          if (stage.classList.contains('axis-split-pane--collapsed')) {
            e.preventDefault();
            e.stopPropagation();
            this._splitExpandPane(rawTid);
            return;
          }
          const id = this._splitKey(rawTid);
          if (id != null && this._splitKey(this.currentTab) !== id) this.switchToTab(id);
        }, true);
      }
      if (container && !this._splitBoxRo && typeof ResizeObserver !== 'undefined') {
        this._splitBoxRo = new ResizeObserver(() => {
          if (document.body.classList.contains('axis-split-resizing')) return;
          if (!this.splitView && !this._splitOf?.(this.currentTab)) return;
          this._splitLayoutTries = 0;
          this._splitScheduleRefresh();
        });
        this._splitBoxRo.observe(container);
      }
      const bar = document.getElementById('webview-url-bar');
      if (bar && !this._splitSeamObs) {
        this._splitSeamObs = new MutationObserver(() => this._splitSyncSeamColor());
        this._splitSeamObs.observe(bar, { attributes: true, attributeFilter: ['style', 'class'] });
      }
      this._splitSyncSeamColor();
    },

    _splitEnsureChrome() {
      const container = document.getElementById('webviews-container');
      if (!container) return null;
      let layer = document.getElementById('axis-split-chrome');
      if (layer && layer.parentElement !== container) {
        layer.remove();
        layer = null;
      }
      if (!layer) {
        layer = document.createElement('div');
        layer.id = 'axis-split-chrome';
        layer.className = 'axis-split-chrome';
        layer.setAttribute('aria-hidden', 'true');
        container.appendChild(layer);
      }
      layer.style.top = '0px';
      layer.style.left = '0px';
      layer.style.width = '0px';
      layer.style.height = '0px';
      let drop = document.getElementById('axis-split-drop-layer');
      if (drop && drop.parentElement !== container) {
        drop.remove();
        drop = null;
      }
      if (!drop) {
        drop = document.createElement('div');
        drop.id = 'axis-split-drop-layer';
        drop.className = 'axis-split-drop-layer hidden';
        drop.setAttribute('aria-hidden', 'true');
        drop.innerHTML =
          '<div class="axis-split-drop-zone"><div class="axis-split-drop-card">' +
          '<i class="fas fa-table-columns" aria-hidden="true"></i>' +
          '<span class="axis-split-drop-label"></span></div></div>';
        container.appendChild(drop);
      }
      drop.style.top = '0px';
      drop.style.left = '0px';
      drop.style.width = '0px';
      drop.style.height = '0px';
      return layer;
    },

    _splitRemovePaneUrlBars(container) {
      if (!container) return;
      container.querySelectorAll('.axis-split-pane-urlbar, .axis-split-pane-bar').forEach((el) => el.remove());
    },

    /* ------------------------------------------------------------- membership */

    _splitKey(tabId) {
      return this._normalizeTabMapKey(tabId);
    },

    /** Map splitId -> { id, tabIds[] } built from tab records (source of truth). */
    _splitIndex() {
      const map = new Map();
      for (const [raw, tab] of this.tabs.entries()) {
        const sid = tab?.splitViewId;
        if (!sid) continue;
        const tid = this._splitKey(raw);
        if (tid == null) continue;
        let s = map.get(sid);
        if (!s) {
          s = { id: sid, tabIds: [] };
          map.set(sid, s);
        }
        s.tabIds.push(tid);
      }
      for (const s of map.values()) {
        s.tabIds.sort(
          (a, b) => (this.tabs.get(a)?.splitOrder ?? 0) - (this.tabs.get(b)?.splitOrder ?? 0)
        );
      }
      return map;
    },

    _splitMembers(splitId) {
      if (!splitId) return [];
      const out = [];
      for (const [raw, tab] of this.tabs.entries()) {
        if (tab?.splitViewId !== splitId) continue;
        const tid = this._splitKey(raw);
        if (tid != null) out.push(tid);
      }
      out.sort((a, b) => (this.tabs.get(a)?.splitOrder ?? 0) - (this.tabs.get(b)?.splitOrder ?? 0));
      return out;
    },

    /** Live split (>= 2 members) containing this tab, else null. */
    _splitOf(tabId) {
      const tid = this._splitKey(tabId);
      const tab = tid != null ? this.tabs.get(tid) : null;
      if (!tab?.splitViewId) return null;
      const tabIds = this._splitMembers(tab.splitViewId);
      return tabIds.length >= 2 ? { id: tab.splitViewId, tabIds } : null;
    },

    _isSplitSibling(a, b) {
      const ta = this._splitKey(a);
      const tb = this._splitKey(b);
      if (ta == null || tb == null || ta === tb) return false;
      const sa = this.tabs.get(ta)?.splitViewId;
      if (!sa) return false;
      return sa === this.tabs.get(tb)?.splitViewId;
    },

    _tabInActiveSplit(tabId) {
      const tid = this._splitKey(tabId);
      if (tid == null || !this.splitView?.tabIds?.length) return false;
      return this.splitView.tabIds.some((id) => this._splitKey(id) === tid);
    },

    _splitTabIsEmpty(tab) {
      if (!tab) return true;
      const url = String((tab.pinned && tab.savedLinkUrl) || tab.url || '').trim();
      if (!url || url === 'about:blank' || url === this.NEWTAB_URL) return true;
      if (/^axis:/i.test(url)) return true;
      return false;
    },

    _splitCanHold(tab) {
      if (!tab) return false;
      if (this._isSettingsTab?.(tab)) return false;
      if (tab.isFavoriteTab) return false;
      if (this._splitTabIsEmpty(tab)) return false;
      return true;
    },

    /** Drop blank new-tab panes out of any split and close them. */
    _splitPruneEmptyPanes() {
      if (this._splitPruning) return false;
      const empty = [];
      for (const [raw, tab] of this.tabs.entries()) {
        if (!tab?.splitViewId || !this._splitTabIsEmpty(tab)) continue;
        const id = this._splitKey(raw);
        if (id != null) empty.push(id);
      }
      if (!empty.length) return false;
      this._splitPruning = true;
      try {
        for (const id of empty) {
          this._splitDetachQuiet(id);
          if (this.tabs.has(id) && this._splitTabIsEmpty(this.tabs.get(id))) {
            try {
              this.closeTab(id);
            } catch (_) {}
          }
        }
      } finally {
        this._splitPruning = false;
      }
      return true;
    },

    _splitNotifyFull() {
      try {
        this.showNotification?.(this.t('split.full', { n: MAX_PANES }), 'info');
      } catch (_) {}
    },

    _splitMembershipSnapshot(ids) {
      const rows = [];
      for (const raw of ids || []) {
        const id = this._splitKey(raw);
        const t = id != null ? this.tabs.get(id) : null;
        if (id == null || !t) continue;
        rows.push({
          id,
          splitViewId: t.splitViewId ? String(t.splitViewId) : null,
          splitOrder: Number.isFinite(t.splitOrder) ? t.splitOrder : null
        });
      }
      return rows;
    },

    _splitRememberUndo(ids) {
      if (this._suppressUndo || typeof this._pushUndo !== 'function') return;
      const before = this._splitMembershipSnapshot(ids);
      if (!before.length) return;
      this._pushUndo({ type: 'split_membership', before });
    },

    _splitInvolvedIds(ids) {
      const set = new Set();
      for (const raw of ids || []) {
        const id = this._splitKey(raw);
        if (id == null) continue;
        set.add(id);
        const sid = this.tabs.get(id)?.splitViewId;
        if (!sid) continue;
        for (const mid of this._splitMembers(sid)) set.add(mid);
      }
      return [...set];
    },

    restoreSplitMembership(before) {
      if (!Array.isArray(before)) return;
      this._splitAnimUntil = 0;
      this._splitAnimSplitId = null;
      if (this._splitPlayRaf) {
        cancelAnimationFrame(this._splitPlayRaf);
        this._splitPlayRaf = null;
      }
      const touched = new Set();
      for (const row of before) {
        const id = this._splitKey(row?.id);
        const t = id != null ? this.tabs.get(id) : null;
        if (!t) continue;
        if (t.splitViewId) touched.add(t.splitViewId);
        if (row.splitViewId) {
          t.splitViewId = String(row.splitViewId);
          t.splitOrder = Number.isFinite(row.splitOrder) ? row.splitOrder : 0;
          touched.add(t.splitViewId);
        } else {
          delete t.splitViewId;
          delete t.splitOrder;
        }
        this.tabs.set(id, t);
      }
      for (const sid of touched) {
        if (!sid) continue;
        const members = this._splitMembers(sid);
        if (members.length >= 2) continue;
        members.forEach((id) => {
          const t = this.tabs.get(id);
          if (!t) return;
          delete t.splitViewId;
          delete t.splitOrder;
          this.tabs.set(id, t);
        });
        this._splitSizes.delete(sid);
      }
      this._splitSyncSidebar();
      this._applySplitLayout();
      this._splitPersistSoon();
    },

    /* --------------------------------------------------------------- actions */

    /**
     * Create a split from existing tabs (first 6, unique, non-settings).
     * opts.focusTabId - pane to focus (default first), opts.vertical - stack 2/3 panes vertically.
     */
    createSplitView(tabIds, opts = {}) {
      this._splitSetup();
      const ids = [];
      for (const raw of tabIds || []) {
        const tid = this._splitKey(raw);
        if (tid == null || ids.includes(tid)) continue;
        const tab = this.tabs.get(tid);
        if (!this._splitCanHold(tab)) continue;
        ids.push(tid);
        if (ids.length >= MAX_PANES) break;
      }
      if (ids.length < 2) return null;
      this._splitRememberUndo(this._splitInvolvedIds(ids));
      const id = uid();
      ids.forEach((tid, i) => {
        const tab = this.tabs.get(tid);
        if (tab.splitViewId && tab.splitViewId !== id) this._splitDetachQuiet(tid);
        tab.splitViewId = id;
        tab.splitOrder = i;
        this.tabs.set(tid, tab);
      });
      const sizes =
        opts.sizes && typeof opts.sizes === 'object'
          ? opts.sizes
          : this._splitDefaultSizes(ids.length);
      if (opts.vertical && ids.length <= 3 && !(opts.sizes && opts.sizes.vertical)) sizes.vertical = true;
      this._splitSizes.set(id, sizes);
      const focus = opts.noFocus
        ? null
        : opts.focusTabId != null
          ? this._splitKey(opts.focusTabId)
          : ids[0];
      this._splitAfterChange(id, focus != null && ids.includes(focus) ? focus : opts.noFocus ? null : ids[0]);
      return id;
    },

    addTabToSplit(splitId, tabId, opts = {}) {
      this._splitSetup();
      const tid = this._splitKey(tabId);
      const tab = tid != null ? this.tabs.get(tid) : null;
      if (!splitId || !this._splitCanHold(tab)) return false;
      if (tab.splitViewId === splitId) {
        if (opts.focus !== false) this._splitAfterChange(splitId, tid);
        return true;
      }
      const members = this._splitMembers(splitId);
      if (members.length >= MAX_PANES) {
        this._splitNotifyFull();
        return false;
      }
      this._splitRememberUndo(this._splitInvolvedIds([tid, ...members]));
      if (tab.splitViewId) this._splitDetachQuiet(tid);
      const index = Math.max(0, Math.min(members.length, opts.index == null ? members.length : opts.index));
      members.forEach((mid, i) => {
        const m = this.tabs.get(mid);
        if (!m) return;
        m.splitOrder = i >= index ? i + 1 : i;
        this.tabs.set(mid, m);
      });
      tab.splitViewId = splitId;
      tab.splitOrder = index;
      this.tabs.set(tid, tab);
      if (!opts.preserveSizes) {
        const prev = this._splitSizes.get(splitId);
        const next = this._splitDefaultSizes(members.length + 1);
        if (prev?.vertical && members.length + 1 <= 3) next.vertical = true;
        this._splitSizes.set(splitId, next);
      }
      this._splitAfterChange(splitId, opts.focus === false ? null : tid);
      return true;
    },

    /** Detach without any UI work (used while re-homing a tab). */
    _splitDetachQuiet(tabId) {
      const tid = this._splitKey(tabId);
      const tab = tid != null ? this.tabs.get(tid) : null;
      if (!tab?.splitViewId) return;
      const sid = tab.splitViewId;
      delete tab.splitViewId;
      delete tab.splitOrder;
      this.tabs.set(tid, tab);
      const rest = this._splitMembers(sid);
      if (rest.length < 2) {
        rest.forEach((rid) => {
          const r = this.tabs.get(rid);
          if (!r) return;
          delete r.splitViewId;
          delete r.splitOrder;
          this.tabs.set(rid, r);
        });
        this._splitSizes.delete(sid);
      } else {
        rest.forEach((rid, i) => {
          const r = this.tabs.get(rid);
          if (r) {
            r.splitOrder = i;
            this.tabs.set(rid, r);
          }
        });
        const prev = this._splitSizes.get(sid);
        const next = this._splitDefaultSizes(rest.length);
        if (prev?.vertical && rest.length <= 3) next.vertical = true;
        this._splitSizes.set(sid, next);
      }
    },

    /** Pull one tab out of its split (the tab stays open as a normal tab). */
    removeTabFromSplit(tabId, opts = {}) {
      const tid = this._splitKey(tabId);
      const tab = tid != null ? this.tabs.get(tid) : null;
      if (!tab?.splitViewId) return false;
      const sid = tab.splitViewId;
      if (!opts.silent) this._splitRememberUndo(this._splitMembers(sid));
      this._splitDetachQuiet(tid);
      if (opts.silent) return true;
      const cur = this._splitKey(this.currentTab);
      this._splitSyncSidebar();
      if (opts.focusTabId != null && this._splitKey(opts.focusTabId) !== cur) {
        this.switchToTab(opts.focusTabId);
      } else if (cur === tid || this._splitMembers(sid).includes(cur)) {
        this._applySplitLayout();
      } else {
        this._applySplitLayout();
      }
      this._splitPersistSoon();
      return true;
    },

    /** Turn every pane back into a normal tab. */
    dissolveSplit(splitId, opts = {}) {
      const members = this._splitMembers(splitId);
      if (!members.length) return;
      if (!opts.skipUndo) this._splitRememberUndo(members);
      members.forEach((tid) => {
        const t = this.tabs.get(tid);
        if (!t) return;
        delete t.splitViewId;
        delete t.splitOrder;
        this.tabs.set(tid, t);
      });
      this._splitSizes.delete(splitId);
      this._splitSyncSidebar();
      this._applySplitLayout();
      this._splitPersistSoon();
    },

    /** Close every tab in the split. */
    closeSplitView(splitId) {
      const members = this._splitMembers(splitId);
      if (!members.length) return;
      let sizes = null;
      try {
        const live = this._splitSizes?.get?.(splitId);
        if (live) sizes = JSON.parse(JSON.stringify(live));
      } catch (_) {}
      const snapshots = members
        .map((id) => this._snapshotTabForUndo?.(id))
        .filter(Boolean);
      if (snapshots.length && typeof this._pushUndo === 'function') {
        this._pushUndo({
          type: 'split_close_batch',
          data: {
            splitId,
            snapshots,
            sizes,
            vertical: !!this.splitView?.vertical,
            activeTabId: this.currentTab
          }
        });
      }
      this._suppressUndo = true;
      try {
        this.dissolveSplit(splitId, { skipUndo: true });
        const cur = this._splitKey(this.currentTab);
        const order = members.filter((id) => id !== cur).concat(members.includes(cur) ? [cur] : []);
        for (const tid of order) {
          try {
            this.closeTab(tid);
          } catch (_) {}
        }
      } finally {
        this._suppressUndo = false;
      }
    },

    /** Put `tabId` beside the current tab (creating a split or adding to the current one). */
    splitTabWithCurrent(tabId, opts = {}) {
      const cur = this._splitKey(this.currentTab);
      const tid = this._splitKey(tabId);
      if (cur == null || tid == null) return false;
      if (cur === tid) return false;
      const curTab = this.tabs.get(cur);
      const curSplit = this._splitOf(cur);
      if (curSplit) {
        return this.addTabToSplit(curSplit.id, tid, { focus: opts.focus !== false });
      }
      if (!this._splitCanHold(curTab)) return false;
      const order = opts.before ? [tid, cur] : [cur, tid];
      return !!this.createSplitView(order, {
        focusTabId: opts.focus === false ? cur : tid,
        vertical: !!opts.vertical
      });
    },

    /**
     * Open a URL in a new pane beside `anchorTabId` (default current tab).
     * opts.profileId - open it in another profile's session (cross-profile pane).
     */
    openUrlInSplitView(url, opts = {}) {
      this._splitSetup();
      const anchor = this._splitKey(opts.anchorTabId ?? this.currentTab);
      const anchorTab = anchor != null ? this.tabs.get(anchor) : null;
      const anchorSplit = anchor != null ? this._splitOf(anchor) : null;
      if (anchorSplit && anchorSplit.tabIds.length >= MAX_PANES) {
        this._splitNotifyFull();
        return null;
      }
      const target = String(url || '').trim();
      if (!target || target === this.NEWTAB_URL || target === 'about:blank' || /^axis:/i.test(target)) {
        return null;
      }
      const newId = this.createNewTab(target, {
        skipActivate: true,
        skipEnterAnimation: true,
        skipSpotlightOverlay: true,
        ancestryKind: 'split',
        fromTabId: anchor,
        profileId: opts.profileId || null
      });
      const nid = this._splitKey(newId);
      const newTab = nid != null ? this.tabs.get(nid) : null;
      if (!newTab) return null;
      const pid = String(opts.profileId || '').trim();
      if (pid && pid !== String(this.profileId || 'personal') && !this.isIncognitoWindow) {
        newTab.profileId = pid;
        this.tabs.set(nid, newTab);
      }
      if (anchorSplit) {
        const idx = anchorSplit.tabIds.indexOf(anchor);
        this.addTabToSplit(anchorSplit.id, nid, { index: idx >= 0 ? idx + 1 : undefined, focus: true });
      } else if (anchorTab && this._splitCanHold(anchorTab)) {
        this.createSplitView([anchor, nid], { focusTabId: nid, vertical: !!opts.vertical });
      } else {
        this.switchToTab(nid);
      }
      this._splitPersistSoon();
      return nid;
    },

    /** Empty panes are not created. The shortcut is a no-op. */
    splitNewPane() {
      return;
    },

    /** Shortcut: pull the current tab out of its split (2 panes → unsplit entirely). */
    unsplitCurrentTab() {
      const cur = this._splitKey(this.currentTab);
      if (cur == null) return false;
      const s = this._splitOf(cur);
      if (!s) return false;
      return this.removeTabFromSplit(cur);
    },

    focusSplitPaneBy(step) {
      const cur = this._splitKey(this.currentTab);
      const s = cur != null ? this._splitOf(cur) : null;
      if (!s) return false;
      const i = s.tabIds.indexOf(cur);
      const n = s.tabIds.length;
      const next = s.tabIds[(((i + step) % n) + n) % n];
      if (next != null && next !== cur) {
        const sz = this._splitSizesFor(s.id, n);
        if (this._splitIsTabCollapsed(s, sz, next)) this._splitExpandPane(next);
        else this.switchToTab(next);
      }
      return true;
    },

    moveSplitPane(tabId, step) {
      const tid = this._splitKey(tabId);
      const s = tid != null ? this._splitOf(tid) : null;
      if (!s) return;
      const i = s.tabIds.indexOf(tid);
      const j = i + step;
      if (j < 0 || j >= s.tabIds.length) return;
      const ids = s.tabIds.slice();
      ids.splice(i, 1);
      ids.splice(j, 0, tid);
      ids.forEach((id, k) => {
        const t = this.tabs.get(id);
        if (t) {
          t.splitOrder = k;
          this.tabs.set(id, t);
        }
      });
      this._splitSyncSidebar();
      this._applySplitLayout();
      this._splitPersistSoon();
    },

    _splitKickLayoutPainted() {
      const run = () => {
        try {
          this._applySplitLayout?.();
          this._forceGuestLayoutSync?.();
          this._syncSplitPaneWebviews?.();
          this._splitSyncGuestFrames?.();
        } catch (_) {}
      };
      requestAnimationFrame(() => requestAnimationFrame(run));
    },

    _splitAfterChange(splitId, focusTabId) {
      const members = this._splitMembers(splitId);
      members.forEach((tid, i) => {
        const t = this.tabs.get(tid);
        if (t && t.splitOrder !== i) {
          t.splitOrder = i;
          this.tabs.set(tid, t);
        }
      });
      this._splitSyncSidebar();
      const cur = this._splitKey(this.currentTab);
      const focus = focusTabId != null ? this._splitKey(focusTabId) : null;
      // Paint split geometry immediately (don’t wait for switchToTab / rAF).
      this._applySplitLayout();
      this._splitKickLayoutPainted?.();
      if (focus != null && focus !== cur && this.tabs.has(focus)) {
        this.switchToTab(focus);
      } else {
        try {
          this._syncSplitPaneWebviews?.();
          this._forceGuestLayoutSync?.();
        } catch (_) {}
        try {
          this.updateUrlBar?.(this.tabs.get(cur)?.webview || null);
        } catch (_) {}
      }
      this._splitPersistSoon();
    },

    /**
     * Called from closeTab() before teardown.
     * Returns the remaining pane to show, or null when this close should leave the page empty.
     * One pane left becomes a normal tab. Two or more stay in the split and reflow.
     */
    _splitOnTabClosing(tabId) {
      const tid = this._splitKey(tabId);
      const tab = tid != null ? this.tabs.get(tid) : null;
      if (!tab?.splitViewId) return null;
      const sid = tab.splitViewId;
      const cur = this._splitKey(this.currentTab);
      const siblings = this._splitMembers(sid).filter((id) => id !== tid);
      this._splitAnimUntil = 0;
      this._splitAnimSplitId = null;
      this._splitPaneAnims?.forEach((anim) => {
        try { anim.cancel(); } catch (_) {}
      });
      this._splitPaneAnims = [];
      if (this._splitPlayRaf) {
        cancelAnimationFrame(this._splitPlayRaf);
        this._splitPlayRaf = null;
      }
      const closedOrder = Number.isFinite(tab.splitOrder) ? tab.splitOrder : 0;
      const focused = this._splitKey(
        document.querySelector('#webviews-container .axis-split-pane--focused')?.dataset?.tabId
      );
      const closingShown = cur === tid || focused === tid;
      this._splitDetachQuiet(tid);
      this._splitSyncSidebar();
      /* Two panes: the split is gone. Lay the survivor out as a normal page now,
         even when it is already the current tab (switchToTab would skip that). */
      if (siblings.length < 2) {
        this._applySplitLayout();
        this._splitPersistSoon();
        return closingShown ? (siblings[0] ?? null) : null;
      }
      if (!closingShown) {
        this._applySplitLayout();
        this._splitPersistSoon();
        return null;
      }
      const ordered = siblings.slice().sort((a, b) => {
        const oa = this.tabs.get(a)?.splitOrder ?? 0;
        const ob = this.tabs.get(b)?.splitOrder ?? 0;
        return oa - ob;
      });
      let keep = ordered[0];
      for (let i = ordered.length - 1; i >= 0; i--) {
        const order = this.tabs.get(ordered[i])?.splitOrder ?? 0;
        if (order < closedOrder) {
          keep = ordered[i];
          break;
        }
      }
      this._splitPersistSoon();
      return keep;
    },

    /* ----------------------------------------------------------------- sizes */

    _splitFocusOpenSiblingIfCollapsed(tabId) {
      const tid = this._splitKey(tabId);
      const s = tid != null ? this._splitOf(tid) : null;
      if (!s) return;
      const sizes = this._splitSizesFor(s.id, s.tabIds.length);
      if (!this._splitIsTabCollapsed(s, sizes, tid)) return;
      const open = s.tabIds.find((id) => !this._splitIsTabCollapsed(s, sizes, id));
      if (open != null && this._splitKey(this.currentTab) === tid) {
        this.switchToTab(open);
      }
    },

    _splitIsTabCollapsed(s, sizes, tabId) {
      const tid = this._splitKey(tabId);
      if (!s || !sizes || tid == null) return false;
      const idx = s.tabIds.findIndex((id) => this._splitKey(id) === tid);
      if (idx < 0) return false;
      const rows = rowsFor(s.tabIds.length, !!sizes.vertical);
      let seen = 0;
      for (let r = 0; r < rows.length; r++) {
        if (idx < seen + rows[r]) {
          const c = idx - seen;
          if (rows[r] > 1) return !!(sizes.collapsedCols?.[r]?.[c]);
          return !!(sizes.collapsedRows?.[r]);
        }
        seen += rows[r];
      }
      return false;
    },

    _splitDefaultSizes(n) {
      const rows = rowsFor(n, false);
      return {
        rows: equalWeights(rows.length),
        cols: rows.map((c) => equalWeights(c)),
        collapsedRows: rows.map(() => false),
        collapsedCols: rows.map((c) => Array.from({ length: c }, () => false))
      };
    },

    _splitSizesFor(splitId, n) {
      let sizes = this._splitSizes.get(splitId);
      const rows = rowsFor(n, !!sizes?.vertical);
      const valid =
        sizes &&
        Array.isArray(sizes.rows) &&
        sizes.rows.length === rows.length &&
        Array.isArray(sizes.cols) &&
        sizes.cols.length === rows.length &&
        sizes.cols.every((c, i) => Array.isArray(c) && c.length === rows[i]);
      if (!valid) {
        const vertical = !!sizes?.vertical && n <= 3;
        const r2 = rowsFor(n, vertical);
        sizes = {
          rows: equalWeights(r2.length),
          cols: r2.map((c) => equalWeights(c)),
          collapsedRows: r2.map(() => false),
          collapsedCols: r2.map((c) => Array.from({ length: c }, () => false))
        };
        if (vertical) sizes.vertical = true;
        this._splitSizes.set(splitId, sizes);
      } else {
        sizes.rows = normalize(sizes.rows);
        sizes.cols = sizes.cols.map(normalize);
        if (!Array.isArray(sizes.collapsedRows) || sizes.collapsedRows.length !== rows.length) {
          sizes.collapsedRows = sizes.rows.map((w, i) => rows[i] === 1 && rows.length > 1 && w < COLLAPSE_AT);
        }
        if (
          !Array.isArray(sizes.collapsedCols) ||
          sizes.collapsedCols.length !== rows.length ||
          !sizes.collapsedCols.every((c, i) => Array.isArray(c) && c.length === rows[i])
        ) {
          sizes.collapsedCols = sizes.cols.map((colArr, r) =>
            colArr.map((w) => rows[r] > 1 && w < COLLAPSE_AT)
          );
        }
        /* Never allow every slot on an axis to be collapsed simultaneously. */
        if (rows.length > 1 && sizes.collapsedRows.every(Boolean)) {
          sizes.collapsedRows[0] = false;
        }
        sizes.collapsedCols.forEach((colFlags, r) => {
          if (rows[r] > 1 && colFlags.every(Boolean)) colFlags[0] = false;
        });
      }
      return sizes;
    },

    _splitPackAxisWithStrips(totalPx, weights, collapsedFlags) {
      const n = weights.length;
      const total = Math.max(0, Math.round(totalPx));
      if (!n) return [];
      if (n === 1) return [total];
      const flags = Array.isArray(collapsedFlags) ? collapsedFlags : [];
      const collapsedIdx = [];
      const openIdx = [];
      for (let i = 0; i < n; i++) {
        if (flags[i]) collapsedIdx.push(i);
        else openIdx.push(i);
      }
      if (!collapsedIdx.length || !openIdx.length) {
        return packPixels(total, weights);
      }
      const stripEach = Math.min(STRIP_PX, Math.max(16, Math.floor((total * 0.35) / collapsedIdx.length)));
      const usedByStrips = stripEach * collapsedIdx.length;
      const remaining = Math.max(openIdx.length, total - usedByStrips);
      const openWeights = openIdx.map((i) => Math.max(0.001, Number(weights[i]) || 0));
      const openPixels = packPixels(remaining, openWeights);
      const out = new Array(n).fill(0);
      collapsedIdx.forEach((idx) => {
        out[idx] = stripEach;
      });
      openIdx.forEach((idx, k) => {
        out[idx] = openPixels[k] || 0;
      });
      return out;
    },

    /** Pixel rects so guests get a real box. Panes meet; the seam is a 1px line, not a gutter. */
    _splitRects(rows, sizes, box) {
      const W = Math.max(0, box?.width || 0);
      const H = Math.max(0, box?.height || 0);
      const R = rows.length;
      const rects = [];
      const rowCollapsed = Array.isArray(sizes.collapsedRows)
        ? sizes.collapsedRows.map((v, r) => !!(v && rows[r] === 1 && R > 1))
        : [];
      const rowHeights = this._splitPackAxisWithStrips(H, sizes.rows, rowCollapsed);
      let y = 0;
      rows.forEach((C, r) => {
        const h = rowHeights[r] || 0;
        const colCollapsed = Array.isArray(sizes.collapsedCols?.[r]) && C > 1
          ? sizes.collapsedCols[r].map(Boolean)
          : [];
        const colWidths = this._splitPackAxisWithStrips(W, sizes.cols[r], colCollapsed);
        let x = 0;
        let lx = 0;
        for (let c = 0; c < C; c++) {
          const w = colWidths[c] || 0;
          const lw = sizes.cols[r][c];
          const isCollapsed = !!(rowCollapsed[r] || colCollapsed[c]);
          rects.push({
            r,
            c,
            R,
            C,
            lx,
            lw,
            ty: y / Math.max(1, H),
            th: sizes.rows[r],
            collapsed: isCollapsed,
            collapsedVertical: !!(colCollapsed[c] && !rowCollapsed[r]),
            left: `${x}px`,
            width: `${Math.max(1, w)}px`,
            top: `${y}px`,
            height: `${Math.max(1, h)}px`,
            x,
            y,
            w: Math.max(1, w),
            h: Math.max(1, h)
          });
          x += w;
          lx += lw;
        }
        y += h;
      });
      /* Compute backing full-pane stage rect for each collapsed pane: sit directly underneath an
         open neighbor pane so the guest WebContents never shrinks, unloads, or peeks into the strip. */
      rects.forEach((rect) => {
        if (!rect.collapsed) {
          rect.stageLeft = rect.left;
          rect.stageTop = rect.top;
          rect.stageWidth = rect.width;
          rect.stageHeight = rect.height;
          return;
        }
        const sameRowOpen = rects.find((o) => !o.collapsed && o.r === rect.r);
        const anyOpen = sameRowOpen || rects.find((o) => !o.collapsed);
        if (anyOpen) {
          rect.stageLeft = anyOpen.left;
          rect.stageTop = anyOpen.top;
          rect.stageWidth = anyOpen.width;
          rect.stageHeight = anyOpen.height;
        } else {
          rect.stageLeft = rect.left;
          rect.stageTop = rect.top;
          rect.stageWidth = `${Math.max(240, W)}px`;
          rect.stageHeight = `${Math.max(180, H)}px`;
        }
      });
      return rects;
    },

    /* ---------------------------------------------------------------- layout */

    _splitScheduleRefresh() {
      if (this._splitRefreshRaf != null) return;
      this._splitRefreshRaf = requestAnimationFrame(() => {
        this._splitRefreshRaf = null;
        this._applySplitLayout();
      });
    },

    /** Pin each split guest to its stage box in the native view tree (fixes stuck full-window guests). */
    _splitSyncGuestFrames() {
      if (!window.electronAPI?.pinGuestFrame) return;
      const ids = this.splitView?.tabIds;
      if (!ids?.length) return;
      const ordered = [];
      for (const raw of ids) {
        const tid = this._splitKey(raw);
        const tab = tid != null ? this.tabs.get(tid) : null;
        const wv = tab?.webview;
        if (!wv) continue;
        const stage = wv.closest?.('.axis-webview-zoom-stage') || wv.parentElement;
        if (!stage) continue;
        const collapsed = stage.classList.contains('axis-split-pane--collapsed');
        const revealing = !!wv.__axisSplitAnimPin;
        ordered.push({ tid, wv, stage, collapsed, revealing });
      }
      /* Hidden and revealing panes are pinned first, without raise, so the pane you are
         already using stays on top and uncovers the page that is opening. */
      ordered.sort((a, b) => Number(b.collapsed || b.revealing) - Number(a.collapsed || a.revealing));
      for (const item of ordered) {
        const { wv, stage, collapsed } = item;
        const frozen = wv.__axisSplitAnimPin?.screen;
        const rect = frozen
          ? { x: frozen.x, y: frozen.y, width: frozen.width, height: frozen.height }
          : stage.getBoundingClientRect();
        /* Keep a hidden page at full size under the pane in front. Moving it off-screen made it reload. */
        if (rect.width < 8 || rect.height < 8) continue;
        let id = 0;
        try {
          id = wv.getWebContentsId();
        } catch (_) {
          id = 0;
        }
        if (!id) continue;
        wv.__axisParkedOffscreen = false;
        try {
          void window.electronAPI.pinGuestFrame({
            webContentsId: id,
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            force: true,
            raise: !collapsed && !frozen
          });
        } catch (_) {}
      }
      this._splitParkOtherGuests(ids);
    },

    /** Native guests ignore CSS hiding. Park every page that is not in this split so it cannot paint in a pane. */
    _splitParkOtherGuests(memberIds) {
      if (!window.electronAPI?.pinGuestFrame) return;
      const members = new Set((memberIds || []).map((id) => this._splitKey(id)));
      const protect = new Set(
        [this.pipWebview, this._crossProfileMediaGuest?.webview, this._sidebarMediaDock?.webview].filter(Boolean)
      );
      document.querySelectorAll('#webviews-container webview').forEach((wv) => {
        if (protect.has(wv)) return;
        const tid = this._splitKey(wv.dataset?.tabId);
        if (tid != null && members.has(tid)) return;
        wv.__axisParkedOffscreen = true;
        this._styleInactiveTabWebview?.(wv);
        let wcId = 0;
        try {
          wcId = wv.getWebContentsId();
        } catch (_) {
          wcId = 0;
        }
        if (!wcId) return;
        const liveW = Math.max(320, Math.round(wv.__axisSplitLiveW || wv.getBoundingClientRect().width || 800));
        const liveH = Math.max(240, Math.round(wv.__axisSplitLiveH || wv.getBoundingClientRect().height || 600));
        try {
          void window.electronAPI.pinGuestFrame({
            webContentsId: wcId,
            x: -(liveW + 120),
            y: 0,
            width: liveW,
            height: liveH,
            force: true
          });
        } catch (_) {}
      });
    },

    _splitPinGuestToPage(wv) {
      if (!wv || !window.electronAPI?.pinGuestFrame) return;
      const box = document.getElementById('webviews-container')?.getBoundingClientRect();
      if (!box || box.width < 40 || box.height < 40) return;
      let wcId = 0;
      try {
        wcId = wv.getWebContentsId();
      } catch (_) {
        wcId = 0;
      }
      if (!wcId) return;
      wv.__axisParkedOffscreen = false;
      try {
        void window.electronAPI.pinGuestFrame({
          webContentsId: wcId,
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.round(box.width),
          height: Math.round(box.height),
          force: true
        });
      } catch (_) {}
    },

    _sessionPartitionForTab(tab) {
      if (this.isIncognitoWindow) return 'incognito';
      const pid = String(tab?.profileId || this.profileId || 'personal')
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '-');
      if (pid === 'personal') return 'persist:main';
      return `persist:profile-${pid}`;
    },

    _splitTabIsForeign(tab) {
      if (!tab?.profileId || this.isIncognitoWindow) return false;
      if (String(tab.profileId) === String(this.profileId || 'personal')) return false;
      const wv = tab.webview;
      if (wv && typeof wv.getAttribute === 'function') {
        const part = wv.getAttribute('partition') || '';
        const own = typeof this.getSessionPartition === 'function' ? this.getSessionPartition() : '';
        if (part && own && part === own) return false;
      }
      return true;
    },

    _splitRuntimeForProfile(profileId) {
      const map = this._profileRuntime;
      if (!map || !profileId) return null;
      const id = String(profileId);
      if (map.has(id)) return map.get(id);
      for (const [key, state] of map.entries()) {
        if (String(key) === id) return state;
      }
      return null;
    },

    _splitRowsFromRuntime(profileId) {
      const state = this._splitRuntimeForProfile(profileId);
      const tabs = [];
      const seen = new Set();
      const list = state?.tabs?.values ? state.tabs.values() : [];
      for (const tab of list) {
        if (!tab || tab.isFavoriteTab || tab.isSettings) continue;
        const url = String(tab.savedLinkUrl || tab.url || '').trim();
        if (!/^https?:/i.test(url) || seen.has(url) || tabs.length >= 12) continue;
        seen.add(url);
        const title = String(tab.customTitle || tab.title || url).trim() || url;
        tabs.push({ url, title: title.length > 48 ? `${title.slice(0, 47)}…` : title });
      }
      return tabs;
    },

    /** Real pages open in other profiles, so they can be brought into this split. */
    async _splitRefreshForeignTabChoices() {
      if (this.isIncognitoWindow) {
        this._splitForeignChoicesLive = [];
        return;
      }
      const list = typeof window.electronAPI?.listForeignProfileTabs === 'function'
        ? window.electronAPI.listForeignProfileTabs
        : null;
      if (!list) return;
      const profiles = (Array.isArray(this.profiles) ? this.profiles : []).filter(
        (p) => p && p.id && String(p.id) !== String(this.profileId || 'personal')
      );
      const out = [];
      await Promise.all(
        profiles.map(async (p) => {
          let tabs = [];
          let live = false;
          try {
            const listed = await list(String(p.id));
            if (Array.isArray(listed?.tabs)) {
              tabs = listed.tabs.slice();
              live = !!listed.live;
            } else if (Array.isArray(listed)) {
              tabs = listed.slice();
            }
          } catch (_) {}
          if (!live) {
            const seen = new Set(tabs.map((t) => t.url));
            for (const row of this._splitRowsFromRuntime(p.id)) {
              if (!row?.url || seen.has(row.url) || tabs.length >= 12) continue;
              seen.add(row.url);
              tabs.push(row);
            }
          }
          if (tabs.length) out.push({ id: String(p.id), name: String(p.name || p.id), tabs });
        })
      );
      this._splitForeignChoicesLive = out;
    },

    _splitForeignTabChoices() {
      if (Array.isArray(this._splitForeignChoicesLive)) return this._splitForeignChoicesLive;
      if (this.isIncognitoWindow) return [];
      const profiles = (Array.isArray(this.profiles) ? this.profiles : []).filter(
        (p) => p && p.id && String(p.id) !== String(this.profileId || 'personal')
      );
      const out = [];
      for (const p of profiles) {
        const state = this._splitRuntimeForProfile(p.id);
        const tabs = [];
        const seen = new Set();
        const push = (url, title) => {
          const u = String(url || '').trim();
          if (!/^https?:/i.test(u) || seen.has(u) || tabs.length >= 8) return;
          seen.add(u);
          const label = String(title || u).trim() || u;
          tabs.push({ url: u, title: label.length > 48 ? `${label.slice(0, 47)}…` : label });
        };
        const list = state?.tabs?.values ? state.tabs.values() : [];
        for (const tab of list) {
          if (!tab || tab.isFavoriteTab || tab.isSettings) continue;
          push(tab.savedLinkUrl || tab.url, tab.customTitle || tab.title);
        }
        if (!tabs.length) {
          const boot = this._profileBootstrapCache?.get?.(String(p.id));
          const rows = []
            .concat(Array.isArray(boot?.pinnedTabs) ? boot.pinnedTabs : [])
            .concat(Array.isArray(boot?.unpinnedTabs) ? boot.unpinnedTabs : [])
            .concat(Array.isArray(boot?.settings?.unpinnedTabs) ? boot.settings.unpinnedTabs : []);
          for (const tab of rows) push(tab?.savedLinkUrl || tab?.url, tab?.customTitle || tab?.title);
        }
        if (tabs.length) out.push({ id: String(p.id), name: String(p.name || p.id), tabs });
      }
      return out;
    },

    _splitProfileInfo(profileId) {
      const id = String(profileId || '').trim();
      const list = Array.isArray(this.profiles) ? this.profiles : [];
      const p = list.find((x) => String(x?.id || '') === id);
      return { id, name: String(p?.name || id), icon: p?.icon || 'user' };
    },

    _splitWebviewUsesTabSession(tab, wv) {
      const want = this._sessionPartitionForTab?.(tab);
      if (!want || !wv) return true;
      return (wv.getAttribute('partition') || '') === want;
    },

    _splitEnsurePaneWebview(tab, tid) {
      if (!tab) return null;
      if (tab.webview?.isConnected && !this._splitWebviewUsesTabSession(tab, tab.webview)) {
        try {
          this._destroyGuestWebview?.(tab.webview);
        } catch (_) {}
        tab.webview = null;
        this.tabs.set(tid, tab);
      }
      if (tab.webview && tab.webview.isConnected) return tab.webview;
      if (!this._tabNeedsGuestWebview?.(tab)) return null;
      let wv = this._findTabWebviewInContainer?.(tid) || null;
      if (wv && !this._splitWebviewUsesTabSession(tab, wv)) {
        try {
          this._destroyGuestWebview?.(wv);
        } catch (_) {}
        wv = null;
      }
      if (!wv) {
        const opts = this._settingsWebviewOptionsForTab?.(tab) || {};
        if (tab.profileId) opts.profileId = tab.profileId;
        this.tabs.set(tid, tab);
        wv = this.createTabWebview(tid, opts);
      }
      if (!wv) return null;
      tab.webview = wv;
      this.tabs.set(tid, tab);
      let current = '';
      try {
        current = wv.getURL() || '';
      } catch (_) {
        current = '';
      }
      const attrSrc = String(wv.getAttribute?.('src') || '').trim();
      if ((current && current !== 'about:blank') || (attrSrc && attrSrc !== 'about:blank')) {
        try { wv.dataset.axisHadDocument = '1'; } catch (_) {}
      }
      /* A hidden pane can report about:blank for a moment. Do not navigate again. */
      if ((!current || current === 'about:blank') && wv.dataset.axisHadDocument !== '1') {
        const target = (tab.pinned && tab.savedLinkUrl) || tab.url || '';
        if (target && !/^axis:/i.test(target)) {
          const clean = this.sanitizeUrl?.(target) || target;
          this._assignWebviewSrc?.(wv, clean);
        }
      }
      if (tab.pinned) this.updatePinnedTabClosedState?.(tid);
      return wv;
    },

    _splitPlaceholderStage(tid) {
      const container = document.getElementById('webviews-container');
      if (!container) return null;
      let stage = container.querySelector(`.axis-split-placeholder-stage[data-tab-id="${tid}"]`);
      if (stage) return stage;
      stage = document.createElement('div');
      stage.className = 'axis-split-placeholder-stage axis-split-pane';
      stage.dataset.tabId = String(tid);
      const body = document.createElement('div');
      body.className = 'axis-split-placeholder';
      body.innerHTML =
        '<i class="fas fa-magnifying-glass" aria-hidden="true"></i>' +
        `<span>${this.escapeHtml(this.t('split.ntpHint'))}</span>`;
      body.addEventListener('click', () => {
        const tid = this._splitKey(stage.dataset.tabId);
        if (tid != null) {
          if (this._splitKey(this.currentTab) !== tid) this.switchToTab(tid);
          requestAnimationFrame(() => {
            try {
              document.getElementById('url-bar-display')?.click();
            } catch (_) {}
          });
        }
      });
      stage.appendChild(body);
      container.appendChild(stage);
      return stage;
    },

    _splitShowWebview(wv, tid) {
      if (!wv) return;
      const tab = this.tabs.get(tid);
      wv.classList.remove('inactive', 'axis-profile-webview-suspended');
      const collapsed = !!wv.parentElement?.classList?.contains('axis-split-pane--collapsed');
      try {
        wv.style.removeProperty('opacity');
        wv.style.removeProperty('visibility');
        wv.style.removeProperty('pointer-events');
        wv.style.removeProperty('display');
        wv.style.removeProperty('position');
        wv.style.removeProperty('left');
        wv.style.removeProperty('top');
      } catch (_) {}
      wv.style.setProperty('opacity', '1', 'important');
      wv.style.setProperty('visibility', 'visible', 'important');
      wv.style.setProperty('pointer-events', collapsed ? 'none' : 'auto', 'important');
      wv.style.setProperty('display', 'inline-flex', 'important');
      wv.style.setProperty('min-height', '0', 'important');
      wv.style.setProperty('min-width', '0', 'important');
      wv.style.setProperty('position', 'relative', 'important');
      wv.style.zIndex = '2';
      try {
        wv.dataset.axisProfile = String(this.profileId || 'personal')
          .toLowerCase()
          .replace(/[^a-z0-9_-]/g, '-');
        if (tab?.profileId) wv.dataset.axisSplitProfile = String(tab.profileId);
      } catch (_) {}
      const stage = wv.parentElement;
      if (stage?.classList?.contains('axis-webview-zoom-stage')) {
        stage.style.visibility = 'visible';
        stage.style.pointerEvents = 'auto';
        stage.style.display = 'flex';
        stage.style.flexDirection = 'column';
        stage.style.overflow = 'hidden';
      }
      const cur = this._splitKey(this.currentTab);
      try {
        if (tid === cur) this._resumeActiveTabGuest?.(wv, tab);
        else this._ensureBackgroundMediaPlayback?.(wv, tab);
      } catch (_) {}
    },

    /** Keep every visible split pane painted and loaded (guests must not stay `inactive`). */
    _syncSplitPaneWebviews() {
      const cur = this._splitKey(this.currentTab);
      const s = cur != null ? this._splitOf(cur) : this.splitView;
      const ids = s?.tabIds || this.splitView?.tabIds;
      if (!ids?.length) return;
      for (const raw of ids) {
        const tid = this._splitKey(raw);
        if (tid == null) continue;
        let tab = this.tabs.get(tid);
        if (!tab) continue;
        if (!tab.webview && this._tabNeedsGuestWebview?.(tab)) {
          const wv = this.createTabWebview(tid, this._settingsWebviewOptionsForTab?.(tab) || {});
          if (wv) {
            tab.webview = wv;
            this.tabs.set(tid, tab);
          }
        }
        const wv = tab.webview;
        if (!wv) continue;
        this._splitShowWebview(wv, tid);
        try {
          if ((wv.getURL?.() || wv.getAttribute?.('src') || '') && wv.getAttribute?.('src') !== 'about:blank') {
            wv.dataset.axisHadDocument = '1';
          }
        } catch (_) {}
      }
      try {
        this._nudgeWebviewGuestLayout?.();
      } catch (_) {}
    },

    _splitPaneSiteFill(tab) {
      const hexOk = (value) =>
        typeof value === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim());
      const fromRgb = (rgb) =>
        rgb && Number.isFinite(Number(rgb.r)) && Number.isFinite(Number(rgb.g)) && Number.isFinite(Number(rgb.b))
          ? `rgb(${Math.round(rgb.r)}, ${Math.round(rgb.g)}, ${Math.round(rgb.b)})`
          : '';
      if (hexOk(tab?.pageCanvasHex)) return tab.pageCanvasHex.trim();
      let entry = null;
      try {
        entry = tab?.url ? this._lookupUrlBarThemeEntry?.(tab.url)?.entry : null;
      } catch (_) {}
      if (hexOk(entry?.canvasHex)) return entry.canvasHex.trim();
      const fromSite = fromRgb(tab?.siteThemeRgb) || fromRgb(entry?.rgb);
      if (fromSite) return fromSite;
      const light =
        document.documentElement.getAttribute('data-ui-theme') === 'light' ||
        document.body.classList.contains('settings-light-tint');
      return light ? '#f3f3f5' : '#1c1c1e';
    },

    /** Readable text color for a `#rgb` / `#rrggbb` / `rgb(r, g, b)` fill. */
    _splitPaneInkFor(fill) {
      let r = 28;
      let g = 28;
      let b = 30;
      const s = String(fill || '').trim();
      let m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
      if (m) {
        let hex = m[1];
        if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
        r = parseInt(hex.slice(0, 2), 16);
        g = parseInt(hex.slice(2, 4), 16);
        b = parseInt(hex.slice(4, 6), 16);
      } else if ((m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i))) {
        r = Number(m[1]);
        g = Number(m[2]);
        b = Number(m[3]);
      }
      const lin = (c) => {
        const v = c / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      return lum > 0.4 ? 'rgba(0, 0, 0, 0.78)' : 'rgba(255, 255, 255, 0.92)';
    },

    _splitStyleStage(stage, rect, focused, foreign) {
      if (!stage || !rect) return;
      const collapsed = !!rect.collapsed;
      stage.classList.add('axis-split-pane');
      stage.classList.toggle('axis-split-pane--focused', !!(focused && !collapsed));
      stage.classList.toggle('axis-split-pane--foreign', !!foreign);
      stage.classList.toggle('axis-split-pane--collapsed', collapsed);
      stage.querySelector(':scope > .axis-split-collapsed-label')?.remove();
      const tabIdForFill = this._splitKey?.(stage.dataset.tabId);
      const tabForFill = tabIdForFill != null ? this.tabs.get(tabIdForFill) : null;
      const fill = this._splitPaneSiteFill(tabForFill);
      stage.style.setProperty('--axis-pane-site', fill);
      stage.style.setProperty('--axis-pane-ink', this._splitPaneInkFor(fill));
      /* Opaque stage fill prevents a hidden backing pane at z-index 1 from showing through open panes. */
      stage.style.background = fill;
      const st = stage.style;
      st.position = 'absolute';
      st.left = rect.stageLeft || rect.left;
      st.top = rect.stageTop || rect.top;
      st.width = rect.stageWidth || rect.width;
      st.height = rect.stageHeight || rect.height;
      st.right = 'auto';
      st.bottom = 'auto';
      st.display = 'flex';
      st.flexDirection = 'column';
      st.overflow = 'hidden';
      st.visibility = collapsed ? 'hidden' : 'visible';
      st.opacity = collapsed ? '0' : '1';
      st.pointerEvents = collapsed ? 'none' : 'auto';
      st.zIndex = collapsed ? '0' : focused ? '4' : '3';
      try { st.removeProperty('contain'); } catch (_) {}
    },

    _splitResetStage(stage) {
      if (!stage) return;
      stage.classList.remove(
        'axis-split-pane',
        'axis-split-pane--focused',
        'axis-split-pane--foreign',
        'axis-split-pane--collapsed'
      );
      stage.querySelector(':scope > .axis-split-collapsed-label')?.remove();
      stage.querySelector(':scope > .axis-split-pane-urlbar, :scope > .axis-split-pane-bar, :scope > .axis-split-pane-tools')?.remove();
      stage.style.cssText =
        'position:absolute;top:0;left:0;right:0;bottom:0;width:100%;height:100%;display:flex;flex-direction:column;overflow:hidden;z-index:0;';
    },

    /** Hide the live split before the next tab paints, so panes can't cover it or stay half-sized. */
    _splitBeforeTabSwitch(nextId) {
      const next = this._splitKey(nextId);
      const prev = this.splitView;
      if (!prev?.tabIds?.length) return;
      const nextSplit = next != null ? this._splitOf(next) : null;
      if (nextSplit && nextSplit.id === prev.id) return;
      document.body.classList.remove('axis-split-on');
      document.getElementById('webviews-container')?.classList.remove('axis-split-host');
      document.querySelector('#single-view .webview-container')?.classList.remove('axis-split-active');
      this.splitView = null;
      for (const raw of prev.tabIds) {
        const tid = this._splitKey(raw);
        if (tid == null || tid === next) continue;
        const wv = this.tabs.get(tid)?.webview;
        if (!wv) continue;
        this._splitUnpinGuestBox(wv);
        const stage = this._webviewZoomStageForGuest?.(wv);
        if (stage) this._splitResetStage(stage);
        this._styleInactiveTabWebview?.(wv);
      }
      const layer = document.getElementById('axis-split-chrome');
      if (layer) layer.replaceChildren();
      this._splitSyncSidebar();
      this._splitSyncProfileChip();
    },

    _splitTeardownLayout() {
      const host = document.querySelector('#single-view .webview-container');
      const container = document.getElementById('webviews-container');
      const layer = document.getElementById('axis-split-chrome');
      const cur = this._splitKey(this.currentTab);
      const hadSplit = !!this.splitView;
      this.splitView = null;
      host?.classList.remove('axis-split-active');
      container?.classList.remove('axis-split-host');
      document.body.classList.remove('axis-split-on');
      if (container) {
        this._splitRemovePaneUrlBars(container);
        const protect = new Set(
          [this.pipWebview, this._crossProfileMediaGuest?.webview, this._sidebarMediaDock?.webview].filter(
            Boolean
          )
        );
        container.querySelectorAll('webview').forEach((wv) => {
          if (protect.has(wv) || wv.dataset?.axisDeferredDestroy === '1') return;
          this._splitUnpinGuestBox(wv);
          const stage = this._webviewZoomStageForGuest?.(wv);
          if (stage) this._splitResetStage(stage);
          if (this._splitKey(wv.dataset.tabId) !== cur) this._styleInactiveTabWebview?.(wv);
        });
        container.querySelectorAll('.axis-split-placeholder-stage').forEach((el) => el.remove());
      }
      if (layer) layer.replaceChildren();
      this._splitRevealCurrentGuest();
      this._splitSyncSidebar();
      if (hadSplit && cur != null) {
        const curTab = this.tabs.get(cur);
        if (curTab?.url === this.NEWTAB_URL) {
          this.updateNewTabPageVisibility?.(true);
        }
        try {
          this.updateUrlBar?.(curTab?.webview || null);
        } catch (_) {}
      }
      this._splitSyncProfileChip();
    },

    /** Main entry: show the current tab's split (or restore single view). Safe to call often. */
    _applySplitLayout() {
      this._splitSetup();
      if (this._splitPruneEmptyPanes()) return;
      this._splitHydrate();
      const cur = this._splitKey(this.currentTab);
      const s = cur != null ? this._splitOf(cur) : null;
      const host = document.querySelector('#single-view .webview-container');
      const container = document.getElementById('webviews-container');
      const layer = this._splitEnsureChrome();
      if (!s || !host || !container || !layer) {
        if (this.splitView || host?.classList.contains('axis-split-active')) this._splitTeardownLayout();
        else {
          this.splitView = null;
          this._splitSyncSidebar();
          this._splitSyncProfileChip();
        }
        return;
      }
      const prevShown = this.splitView;
      this.splitView = { id: s.id, tabIds: s.tabIds.slice() };
      this._splitDropHide();
      host.classList.add('axis-split-active');
      container.classList.add('axis-split-host');
      document.body.classList.add('axis-split-on');
      this._splitRemovePaneUrlBars(container);
      const ntp = document.getElementById('new-tab-page');
      if (ntp) {
        ntp.classList.add('hidden');
        ntp.style.pointerEvents = 'none';
      }
      const n = s.tabIds.length;
      const sizes = this._splitSizesFor(s.id, n);
      const rows = rowsFor(n, !!sizes.vertical);
      const box = { width: container.clientWidth, height: container.clientHeight };
      if (document.body.classList.contains('axis-split-resizing')) {
        this._splitRelayoutGeometry(s.id);
        return;
      }
      /* A click-to-open is waiting to paint its start size. Do not snap to the end.
         A close or undo changes who is in the split, so that layout must still run. */
      if (this._splitAnimUntil && performance.now() < this._splitAnimUntil && s) {
        const idKey = (view) =>
          (view?.tabIds || [])
            .map((id) => this._splitKey(id))
            .filter((id) => id != null)
            .sort((a, b) => (a > b ? 1 : a < b ? -1 : 0))
            .join(',');
        const same = prevShown && prevShown.id === s.id && idKey(prevShown) === idKey(s);
        if (same) return;
        this._splitAnimUntil = 0;
        this._splitAnimSplitId = null;
      }
      if (box.width < 8 || box.height < 8) {
        this._splitSyncProfileChip();
        const tries = (this._splitLayoutTries || 0) + 1;
        this._splitLayoutTries = tries;
        if (tries <= 8) requestAnimationFrame(() => this._applySplitLayout());
        else if (tries < 40) setTimeout(() => this._applySplitLayout(), 80);
        return;
      }
      this._splitLayoutTries = 0;
      const rects = this._splitRects(rows, sizes, box);
      const used = new Set();
      s.tabIds.forEach((tid, i) => {
        const tab = this.tabs.get(tid);
        if (!tab) return;
        const wv = this._splitEnsurePaneWebview(tab, tid);
        const stage = wv ? this._ensureTabZoomStage(tab, wv) : this._splitPlaceholderStage(tid);
        if (!stage) return;
        if (wv) {
          const stale = container.querySelector(`.axis-split-placeholder-stage[data-tab-id="${tid}"]`);
          if (stale) stale.remove();
        }
        used.add(stage);
        this._splitStyleStage(stage, rects[i], tid === cur, this._splitTabIsForeign(tab));
        stage.querySelector(':scope > .axis-split-pane-tools')?.remove();
        if (wv) {
          this._splitShowWebview(wv, tid);
          this._splitBindWebview(wv, tid);
          if (!this._splitHoldGuestPin) this._splitPinGuestBox(wv, this._splitGuestPinRect(wv, rects[i], stage));
        }
      });
      container
        .querySelectorAll('.axis-webview-zoom-stage.axis-split-pane, .axis-split-placeholder-stage')
        .forEach((st) => {
          if (used.has(st)) return;
          if (st.classList.contains('axis-split-placeholder-stage')) {
            st.remove();
            return;
          }
          this._splitResetStage(st);
          const wv = st.querySelector(':scope > webview');
          if (wv && this._splitKey(wv.dataset.tabId) !== cur) this._styleInactiveTabWebview(wv);
        });
      this._splitRenderDividers(layer, rows, sizes, s, rects);
      this._splitSyncSidebar();
      this._syncSplitPaneWebviews();
      this._splitScheduleWake();
      try {
        const curTab = cur != null ? this.tabs.get(cur) : null;
        this.updateUrlBar?.(curTab?.webview || null);
      } catch (_) {}
      this._splitSyncSeamColor();
      this._splitSyncProfileChip();
      this._splitKeepPanesLive();
      requestAnimationFrame(() => {
        try {
          this._splitSyncGuestFrames?.();
        } catch (_) {}
      });
    },

    _splitSyncSeamColor() {
      const container = document.getElementById('webviews-container');
      if (!container) return;
      const ink =
        getComputedStyle(document.documentElement).getPropertyValue('--shell-ink-rgb').trim() ||
        '255, 255, 255';
      container.style.setProperty('--axis-split-seam', `rgba(${ink}, 0.14)`);
    },

    _splitPaneShouldStayAwake(tabId) {
      const id = this._splitKey(tabId);
      if (id == null) return false;
      const cur = this._splitKey(this.currentTab);
      if (cur != null && (id === cur || this._isSplitSibling(cur, id))) return true;
      return this._tabInActiveSplit(id);
    },

    _splitSyncProfileChip() {
      this._splitSyncControls();
      const right = document.querySelector('#webview-url-bar .url-bar-right');
      const chat = document.getElementById('url-bar-chat');
      let chip = document.getElementById('axis-split-profile-chip');
      const cur = this._splitKey(this.currentTab);
      const tab = cur != null ? this.tabs.get(cur) : null;
      if (!right || !this._splitTabIsForeign(tab)) {
        chip?.remove();
        return;
      }
      const info = this._splitProfileInfo(tab.profileId);
      if (!chip) {
        chip = document.createElement('span');
        chip.id = 'axis-split-profile-chip';
        chip.className = 'axis-split-profile-chip';
      }
      const label = this.t('split.fromProfile', { name: info.name });
      chip.title = label;
      chip.setAttribute('aria-label', label);
      chip.innerHTML =
        (this.profileAvatarMarkup?.(tab.profileId, info.name, info.icon) || '') +
        `<span class="axis-split-profile-chip-name">${this.escapeHtml(info.name)}</span>`;
      const controls = document.getElementById('axis-split-controls');
      const anchor =
        controls && controls.parentElement === right
          ? controls
          : chat && chat.parentElement === right
            ? chat
            : null;
      if (chip.parentElement !== right || (anchor && chip.nextElementSibling !== anchor)) {
        if (anchor) right.insertBefore(chip, anchor);
        else right.appendChild(chip);
      }
    },

    _splitRevealCurrentGuest() {
      const cur = this._splitKey(this.currentTab);
      const tab = cur != null ? this.tabs.get(cur) : null;
      const wv = tab?.webview;
      if (!wv) return;
      if (tab.url === this.NEWTAB_URL) {
        this._styleInactiveTabWebview?.(wv);
        return;
      }
      wv.classList.remove('inactive', 'axis-profile-webview-suspended');
      this._splitPinGuestToPage?.(wv);
      this._splitUnpinGuestBox(wv);
      try {
        wv.style.removeProperty('opacity');
        wv.style.removeProperty('visibility');
        wv.style.removeProperty('pointer-events');
        wv.style.removeProperty('display');
      } catch (_) {}
      wv.style.opacity = '1';
      wv.style.visibility = 'visible';
      wv.style.pointerEvents = 'auto';
      wv.style.zIndex = '2';
      const stage = this._webviewZoomStageForGuest?.(wv);
      if (stage) this._splitResetStage(stage);
      if (this.elements) this.elements.webview = wv;
    },

    _splitSyncControls() {
      const right = document.querySelector('#webview-url-bar .url-bar-right');
      const chat = document.getElementById('url-bar-chat');
      let btn = document.getElementById('axis-split-controls');
      const cur = this._splitKey(this.currentTab);
      const live = cur != null ? this._splitOf(cur) : null;
      const inSplit = !!(live && live.tabIds.length >= 2);
      if (inSplit) this.splitView = { id: live.id, tabIds: live.tabIds.slice() };
      else if (!document.body.classList.contains('axis-split-on')) this.splitView = null;
      if (!right || !inSplit) {
        btn?.remove();
        const menu = document.getElementById('axis-split-menu');
        if (menu) menu.hidden = true;
        return;
      }
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'axis-split-controls';
        btn.className = 'url-bar-chat-btn axis-split-controls';
        btn.setAttribute('aria-haspopup', 'menu');
        btn.setAttribute('aria-expanded', 'false');
        btn.innerHTML = '<i class="fas fa-table-columns" aria-hidden="true"></i>';
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this._splitToggleMenu(btn);
        });
      }
      btn.title = this.t('menu.splitView');
      btn.setAttribute('aria-label', this.t('menu.splitView'));
      if (chat && chat.parentElement === right) {
        if (btn.parentElement !== right || btn.nextElementSibling !== chat) right.insertBefore(btn, chat);
      } else if (btn.parentElement !== right) {
        right.appendChild(btn);
      }
    },

    _splitToggleMenu(btn) {
      let menu = document.getElementById('axis-split-menu');
      if (menu && !menu.hidden) {
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
        return;
      }
      if (!menu) {
        menu = document.createElement('div');
        menu.id = 'axis-split-menu';
        menu.className = 'axis-split-menu';
        menu.hidden = true;
        menu.setAttribute('role', 'menu');
        document.body.appendChild(menu);
        menu.addEventListener('click', (e) => {
          const act = e.target.closest('button')?.dataset.act;
          if (!act) return;
          const tid = this._splitKey(this.currentTab);
          const split = tid != null ? this._splitOf(tid) : null;
          if (act === 'left' && tid != null) this.moveSplitPane(tid, -1);
          else if (act === 'right' && tid != null) this.moveSplitPane(tid, 1);
          else if (act === 'remove' && tid != null) this.removeTabFromSplit(tid);
          else if (act === 'unsplit' && split) this.dissolveSplit(split.id);
          else if (act === 'close' && split) this.closeSplitView(split.id);
          menu.hidden = true;
          document.getElementById('axis-split-controls')?.setAttribute('aria-expanded', 'false');
        });
        if (!this._splitMenuCloser) {
          this._splitMenuCloser = (e) => {
            const open = document.getElementById('axis-split-menu');
            if (!open || open.hidden) return;
            if (open.contains(e.target) || e.target.closest?.('#axis-split-controls')) return;
            open.hidden = true;
            document.getElementById('axis-split-controls')?.setAttribute('aria-expanded', 'false');
          };
          document.addEventListener('pointerdown', this._splitMenuCloser, true);
          document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            const open = document.getElementById('axis-split-menu');
            if (!open || open.hidden) return;
            open.hidden = true;
            document.getElementById('axis-split-controls')?.setAttribute('aria-expanded', 'false');
          });
        }
      }
      const tid = this._splitKey(this.currentTab);
      const split = tid != null ? this._splitOf(tid) : null;
      const idx = split ? split.tabIds.indexOf(tid) : -1;
      const rows = [
        ['left', this.t('menu.splitMoveLeft'), idx <= 0],
        ['right', this.t('menu.splitMoveRight'), !split || idx < 0 || idx >= split.tabIds.length - 1],
        ['remove', this.t('menu.splitRemove'), false],
        ['unsplit', this.t('menu.splitUnsplitAll'), false],
        ['close', this.t('menu.splitClose', { n: split?.tabIds.length || 0 }), false]
      ];
      menu.replaceChildren();
      for (const [act, label, disabled] of rows) {
        const item = document.createElement('button');
        item.type = 'button';
        item.dataset.act = act;
        item.textContent = label;
        item.disabled = !!disabled;
        item.setAttribute('role', 'menuitem');
        menu.appendChild(item);
      }
      const rect = btn.getBoundingClientRect();
      menu.hidden = false;
      const frame = this._urlBarPopupFrame?.() || {
        left: 8,
        right: (window.innerWidth || 0) - 8,
        top: 8,
        bottom: (window.innerHeight || 0) - 8
      };
      const width = Math.min(menu.offsetWidth || 200, Math.max(160, frame.right - frame.left));
      let left = rect.left + rect.width / 2 - width / 2;
      if (left < frame.left) left = frame.left;
      if (left + width > frame.right) left = frame.right - width;
      let top = rect.bottom + 6;
      if (top > frame.bottom - 40) top = Math.max(frame.top, rect.top - 6);
      menu.style.top = `${Math.round(top)}px`;
      menu.style.left = `${Math.round(left)}px`;
      btn.setAttribute('aria-expanded', 'true');
    },

    _splitKeepPanesLive() {
      const cur = this._splitKey(this.currentTab);
      const ids = this.splitView?.tabIds || [];
      for (const raw of ids) {
        const tid = this._splitKey(raw);
        const tab = tid != null ? this.tabs.get(tid) : null;
        const wv = tab?.webview;
        if (!wv) continue;
        wv.classList.remove('inactive', 'axis-profile-webview-suspended', 'axis-guest-frozen');
        try {
          const wc = wv.getWebContents?.();
          if (wc && typeof wc.setBackgroundThrottling === 'function' && !wc.isDestroyed?.()) {
            wc.setBackgroundThrottling(false);
          }
        } catch (_) {}
        try {
          if (tid === cur) this._resumeActiveTabGuest?.(wv, tab);
          else this._ensureBackgroundMediaPlayback?.(wv, tab);
        } catch (_) {}
        try {
          void this._setTabLifecycle?.(tab, false);
        } catch (_) {}
      }
    },

    _splitSetPanePointerEvents(on) {
      const ids = this.splitView?.tabIds || [];
      for (const raw of ids) {
        const wv = this.tabs.get(this._splitKey(raw))?.webview;
        if (!wv) continue;
        const collapsed = !!wv.parentElement?.classList?.contains('axis-split-pane--collapsed');
        wv.style.setProperty('pointer-events', on && !collapsed ? 'auto' : 'none', 'important');
      }
    },

    _splitUnpinGuestBox(wv) {
      if (!wv) return;
      try {
        wv.style.removeProperty('width');
        wv.style.removeProperty('height');
        wv.style.removeProperty('max-width');
        wv.style.removeProperty('max-height');
        wv.style.removeProperty('min-width');
        wv.style.removeProperty('min-height');
        wv.style.removeProperty('position');
        wv.style.removeProperty('left');
        wv.style.removeProperty('top');
        wv.style.removeProperty('flex');
        wv.style.removeProperty('margin-top');
      } catch (_) {}
    },

    _splitRememberGuestSize(wv) {
      if (!wv) return;
      const w = Math.round(parseFloat(wv.style.width) || wv.getBoundingClientRect().width || 0);
      const h = Math.round(parseFloat(wv.style.height) || wv.getBoundingClientRect().height || 0);
      if (w >= 160 && h >= 120) {
        wv.__axisSplitLiveW = w;
        wv.__axisSplitLiveH = h;
      }
    },

    _splitSnapshotGuestSizes() {
      for (const raw of this.splitView?.tabIds || []) {
        this._splitRememberGuestSize(this.tabs.get(this._splitKey(raw))?.webview);
      }
    },

    _splitGuestPinRect(wv, rect) {
      const w = Math.max(1, Math.round(parseFloat(rect?.stageWidth || rect?.width) || 0));
      const h = Math.max(1, Math.round(parseFloat(rect?.stageHeight || rect?.height) || 0));
      if (w >= 180 && h >= 140) {
        wv.__axisSplitLiveW = w;
        wv.__axisSplitLiveH = h;
      }
      return { width: `${w}px`, height: `${h}px` };
    },

    /** Size each pane guest cleanly to its stage box (hidden panes already sit at full open size). */
    _splitPinGuestBox(wv, rect) {
      if (!wv || !rect) return;
      const stage = wv.parentElement;
      const collapsed = !!stage?.classList?.contains('axis-split-pane--collapsed');
      const w = Math.max(1, Math.round(parseFloat(rect.stageWidth || rect.width) || 0));
      const h = Math.max(1, Math.round(parseFloat(rect.stageHeight || rect.height) || 0));
      try {
        wv.style.setProperty('width', `${w}px`, 'important');
        wv.style.setProperty('height', `${h}px`, 'important');
        wv.style.setProperty('max-width', `${w}px`, 'important');
        wv.style.setProperty('max-height', `${h}px`, 'important');
        wv.style.setProperty('margin-top', '0', 'important');
        wv.style.setProperty('flex', '0 0 auto', 'important');
        wv.style.setProperty('opacity', collapsed ? '0' : '1', 'important');
        wv.style.setProperty('visibility', collapsed ? 'hidden' : 'visible', 'important');
        wv.style.setProperty('pointer-events', collapsed ? 'none' : 'auto', 'important');
        wv.style.setProperty('position', 'relative', 'important');
        wv.style.removeProperty('left');
        wv.style.removeProperty('top');
      } catch (_) {}
    },

    _splitScheduleWake() {
      clearTimeout(this._splitWakeTimer);
      this._splitWakeTimer = setTimeout(() => this._splitWakeGuests(), 48);
    },

    /** Unthrottle and poke every visible pane after it was hidden or the window just got a size. */
    _splitWakeGuests() {
      this._splitWakeTimer = null;
      if (document.body.classList.contains('axis-split-resizing')) return;
      const ids = this.splitView?.tabIds;
      if (!ids?.length) return;
      const container = document.getElementById('webviews-container');
      if (!container || container.clientWidth < 8 || container.clientHeight < 8) return;
      for (const raw of ids) {
        const tid = this._splitKey(raw);
        const tab = tid != null ? this.tabs.get(tid) : null;
        const wv = tab?.webview;
        if (!wv) continue;
        this._splitShowWebview(wv, tid);
        try {
          const wc = wv.getWebContents?.();
          if (wc && typeof wc.setBackgroundThrottling === 'function' && !wc.isDestroyed?.()) {
            wc.setBackgroundThrottling(false);
          }
        } catch (_) {}
        try {
          this._resumeActiveTabGuest?.(wv, tab);
        } catch (_) {}
        const stage = wv.parentElement;
        if (!stage || this._splitHoldGuestPin) continue;
        const w = Math.max(1, Math.round(stage.clientWidth));
        const h = Math.max(1, Math.round(stage.clientHeight));
        const pin = this._splitGuestPinRect(wv, { width: `${w}px`, height: `${h}px` });
        if (parseFloat(wv.style.width) !== parseFloat(pin.width) || parseFloat(wv.style.height) !== parseFloat(pin.height)) {
          this._splitPinGuestBox(wv, pin);
        }
      }
      try {
        this._splitSyncGuestFrames?.();
      } catch (_) {}
    },

    /* -------------------------------------------------------- strips & seams */

    _splitStripLabelText(tab) {
      let name = String(tab?.customTitle || tab?.title || '').trim();
      if (!name || name === 'New Tab') {
        const rawUrl = String((tab?.pinned && tab?.savedLinkUrl) || tab?.url || '').trim();
        if (rawUrl && rawUrl !== this.NEWTAB_URL && !/^axis:/i.test(rawUrl)) {
          name = strip(rawUrl).split('/')[0] || rawUrl;
        }
      }
      if (!name) name = 'Pane';
      if (name.length > 26) name = `${name.slice(0, 24)}…`;
      return name;
    },

    _splitPopulateStrip(stripEl, tab, tid, rect) {
      const fill = rect?.neighborFill || this._splitPaneSiteFill(tab);
      const ink = this._splitPaneInkFor(fill);
      stripEl.dataset.tabId = String(tid ?? '');
      stripEl.style.left = rect.left;
      stripEl.style.top = rect.top;
      stripEl.style.width = rect.width;
      stripEl.style.height = rect.height;
      stripEl.style.setProperty('--axis-pane-site', fill);
      stripEl.style.setProperty('--axis-pane-ink', ink);
      stripEl.classList.toggle('is-vertical', !!rect.collapsedVertical);
      const fullTitle = String(tab?.customTitle || tab?.title || tab?.url || 'Pane').trim() || 'Pane';
      stripEl.title = fullTitle;
      stripEl.setAttribute('aria-label', fullTitle);
      let inner = stripEl.querySelector(':scope > .axis-split-strip-inner');
      if (!inner) {
        inner = document.createElement('span');
        inner.className = 'axis-split-strip-inner';
        stripEl.replaceChildren(inner);
      }
      const favUrl = typeof tab?.favicon === 'string' && tab.favicon.trim() ? tab.favicon.trim() : '';
      let iconEl = inner.querySelector(':scope > .axis-split-strip-favicon');
      if (favUrl) {
        if (!iconEl || iconEl.tagName !== 'IMG') {
          iconEl?.remove();
          iconEl = document.createElement('img');
          iconEl.className = 'axis-split-strip-favicon';
          iconEl.alt = '';
          iconEl.decoding = 'async';
          iconEl.addEventListener('error', () => {
            iconEl?.remove();
          }, { once: true });
          inner.prepend(iconEl);
        }
        if (iconEl.getAttribute('src') !== favUrl) iconEl.setAttribute('src', favUrl);
      } else if (iconEl) {
        iconEl.remove();
      }
      let textEl = inner.querySelector(':scope > .axis-split-strip-title');
      if (!textEl) {
        textEl = document.createElement('span');
        textEl.className = 'axis-split-strip-title';
        inner.appendChild(textEl);
      }
      const label = this._splitStripLabelText(tab);
      if (textEl.textContent !== label) textEl.textContent = label;
    },

    _splitSyncStrips(layer, s, rects) {
      if (!layer || !s) return;
      const existing = new Map();
      layer.querySelectorAll(':scope > .axis-split-strip').forEach((el) => {
        existing.set(String(el.dataset.tabId || ''), el);
      });
      const keep = new Set();
      s.tabIds.forEach((tid, i) => {
        const rect = rects[i];
        if (!rect?.collapsed) return;
        const key = String(tid);
        keep.add(key);
        let stripEl = existing.get(key);
        if (!stripEl) {
          stripEl = document.createElement('button');
          stripEl.type = 'button';
          stripEl.className = 'axis-split-strip';
          layer.appendChild(stripEl);
        }
        const neighbor =
          rects.find((o) => !o.collapsed && o.r === rect.r) ||
          rects.find((o) => !o.collapsed);
        if (neighbor) {
          const nTid = s.tabIds[rects.indexOf(neighbor)];
          rect.neighborFill = this._splitPaneSiteFill(this.tabs.get(nTid));
        }
        this._splitPopulateStrip(stripEl, this.tabs.get(tid), tid, rect);
      });
      existing.forEach((el, key) => {
        if (!keep.has(key) && !el.classList.contains('is-leaving')) el.remove();
      });
    },

    _splitRenderDividers(layer, rows, sizes, s, rects) {
      layer.querySelectorAll(':scope > .axis-split-divider').forEach((el) => el.remove());
      this._splitSyncStrips(layer, s, rects);
      const R = rows.length;
      // Column dividers inside each row
      rects.forEach((rect) => {
        if (rect.c === 0) return;
        const d = document.createElement('div');
        d.className = 'axis-split-divider axis-split-divider--col';
        d.style.left = `${Math.max(0, parseFloat(rect.left) - SEAM)}px`;
        d.style.width = `${SEAM}px`;
        d.style.top = rect.top;
        d.style.height = rect.height;
        d.dataset.row = String(rect.r);
        d.dataset.col = String(rect.c - 1);
        this._splitBindDivider(d, s.id, 'col');
        layer.appendChild(d);
      });
      // Row dividers
      for (let r = 0; r < R - 1; r++) {
        const next = rects.find((rect) => rect.r === r + 1 && rect.c === 0);
        const d = document.createElement('div');
        d.className = 'axis-split-divider axis-split-divider--row';
        d.style.top = next ? `${Math.max(0, parseFloat(next.top) - SEAM)}px` : '0px';
        d.style.height = `${SEAM}px`;
        const boxW = layer.parentElement?.clientWidth || 0;
        d.style.left = '0px';
        d.style.width = `${boxW}px`;
        d.dataset.row = String(r);
        this._splitBindDivider(d, s.id, 'row');
        layer.appendChild(d);
      }
    },

    _splitCaptureLayoutBoxes() {
      const container = document.getElementById('webviews-container');
      const layer = document.getElementById('axis-split-chrome');
      const host = container?.getBoundingClientRect?.();
      const boxes = new Map();
      if (!host || !this.splitView?.tabIds) return boxes;
      this.splitView.tabIds.forEach((tid) => {
        const tab = this.tabs.get(tid);
        const stage =
          (tab?.webview && this._webviewZoomStageForGuest?.(tab.webview)) ||
          container.querySelector(`.axis-split-placeholder-stage[data-tab-id="${tid}"]`);
        const stripEl = layer?.querySelector(`.axis-split-strip[data-tab-id="${tid}"]`);
        const wasCollapsed = !!stage?.classList.contains('axis-split-pane--collapsed') || !!stripEl;
        const boxEl = stripEl || stage;
        const r = boxEl?.getBoundingClientRect?.();
        if (!r) return;
        boxes.set(String(tid), {
          wasCollapsed,
          left: Math.round(r.left - host.left),
          top: Math.round(r.top - host.top),
          width: Math.max(1, Math.round(r.width)),
          height: Math.max(1, Math.round(r.height))
        });
      });
      return boxes;
    },

    /** Click a minimized strip (or collapsed sidebar icon) to open that pane again and focus it. */
    _splitExpandPane(rawId) {
      const tid = this._splitKey(rawId);
      const split = (tid != null ? this._splitOf(tid) : null) || this.splitView;
      if (!split) return;
      const ids = this._splitMembers(split.id);
      const idx = ids.findIndex((id) => this._splitKey(id) === tid);
      if (idx < 0) return;
      const n = ids.length;
      const sizes = this._splitSizesFor(split.id, n);
      const rows = rowsFor(n, !!sizes.vertical);
      let seen = 0;
      let rowIndex = 0;
      let colIndex = 0;
      for (let r = 0; r < rows.length; r++) {
        if (idx < seen + rows[r]) {
          rowIndex = r;
          colIndex = idx - seen;
          break;
        }
        seen += rows[r];
      }
      if (rows[rowIndex] > 1) {
        if (sizes.collapsedCols?.[rowIndex]) sizes.collapsedCols[rowIndex][colIndex] = false;
        const colPair = sizes.cols[rowIndex];
        const openCount = colPair.filter((_, c) => !sizes.collapsedCols?.[rowIndex]?.[c]).length || colPair.length;
        const share = 1 / openCount;
        sizes.cols[rowIndex] = colPair.map((_, c) =>
          sizes.collapsedCols?.[rowIndex]?.[c] ? 0.001 : share
        );
        sizes.cols[rowIndex] = normalize(sizes.cols[rowIndex]);
      } else if (rows.length > 1) {
        if (sizes.collapsedRows) sizes.collapsedRows[rowIndex] = false;
        const openCount = sizes.rows.filter((_, r) => !sizes.collapsedRows?.[r]).length || sizes.rows.length;
        const share = 1 / openCount;
        sizes.rows = sizes.rows.map((_, r) => (sizes.collapsedRows?.[r] ? 0.001 : share));
        sizes.rows = normalize(sizes.rows);
      }
      this._splitSizes.set(split.id, sizes);
      this._splitExpandFrom = this._splitCaptureLayoutBoxes();
      this._splitAnimUntil = performance.now() + 520;
      this._splitAnimSplitId = split.id;
      const tab = this.tabs.get(tid);
      if (tab?._axisFrozen) void this._wakeSleepingTab?.(tid);
      if (tab && !tab.webview) this._splitEnsurePaneWebview?.(tab, tid);
      if (this._splitKey(this.currentTab) !== tid) this.switchToTab(tid);
      this._splitPlayLayout(split.id);
      this._splitPersistSoon();
      try { this._splitWakeGuests?.(); } catch (_) {}
    },

    /** Ease open panes and strips cleanly without shrinking any hidden backing webview. */
    _splitPlayLayout(splitId) {
      document.body.classList.remove(
        'axis-split-resizing',
        'axis-split-resizing--col',
        'axis-split-resizing--row'
      );
      this._splitPaneAnims?.forEach((anim) => {
        try { anim.commitStyles?.(); } catch (_) {}
        try { anim.cancel(); } catch (_) {}
      });
      this._splitPaneAnims = [];
      clearTimeout(this._splitPinTimer);
      this._splitSnapshotGuestSizes?.();
      this._splitHoldGuestPin = true;
      const container = document.getElementById('webviews-container');
      const layer = document.getElementById('axis-split-chrome');
      const ms = 240;
      const ease = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
      if (this._splitPlayRaf) cancelAnimationFrame(this._splitPlayRaf);
      this._splitPlayRaf = null;
      this._splitAnimUntil = performance.now() + ms + 32;
      this._splitAnimSplitId = splitId;
      document.body.classList.add('axis-split-title-hold', 'axis-split-layout-animating');
      const dropTitleHold = () => {
        if (this._splitAnimSplitId !== splitId) return;
        document.body.classList.remove('axis-split-title-hold', 'axis-split-layout-animating');
      };
      setTimeout(dropTitleHold, ms + 24);
      if (container && this.splitView?.id === splitId) {
        const n = this.splitView.tabIds.length;
        const sizes = this._splitSizesFor(splitId, n);
        const rows = rowsFor(n, !!sizes.vertical);
        const targets = this._splitRects(rows, sizes, {
          width: container.clientWidth,
          height: container.clientHeight
        });
        const cur = this._splitKey(this.currentTab);
        const host = container.getBoundingClientRect();
        const fromBoxes = this._splitExpandFrom instanceof Map ? this._splitExpandFrom : new Map();
        this._splitExpandFrom = null;
        if (!fromBoxes.size) this.splitView.tabIds.forEach((tid) => {
          const tab = this.tabs.get(tid);
          const stage =
            (tab?.webview && this._webviewZoomStageForGuest?.(tab.webview)) ||
            container.querySelector(`.axis-split-placeholder-stage[data-tab-id="${tid}"]`);
          const stripEl = layer?.querySelector(`.axis-split-strip[data-tab-id="${tid}"]`);
          const wasCollapsed = !!stage?.classList.contains('axis-split-pane--collapsed') || !!stripEl;
          const boxEl = stripEl || stage;
          const r = boxEl?.getBoundingClientRect?.();
          if (!r) return;
          fromBoxes.set(String(tid), {
            wasCollapsed,
            left: Math.round(r.left - host.left),
            top: Math.round(r.top - host.top),
            width: Math.max(1, Math.round(r.width)),
            height: Math.max(1, Math.round(r.height))
          });
        });
        if (layer) {
          layer.querySelectorAll('.axis-split-strip').forEach((el) => {
            const idx = this.splitView.tabIds.findIndex((id) => String(id) === String(el.dataset.tabId));
            const to = idx >= 0 ? targets[idx] : null;
            if (to && !to.collapsed) {
              el.classList.add('is-leaving');
              el.animate(
                [{ opacity: 1 }, { opacity: 0 }],
                { duration: Math.min(180, ms), easing: ease, fill: 'forwards' }
              );
            }
          });
          this._splitSyncStrips(layer, this.splitView, targets);
          this.splitView.tabIds.forEach((tid, i) => {
            const el = layer.querySelector(`.axis-split-strip[data-tab-id="${tid}"]`);
            const to = targets[i];
            const from = fromBoxes.get(String(tid));
            if (!el || !to?.collapsed || el.classList.contains('is-leaving')) return;
            if (!from || from.wasCollapsed) return;
            const toL = Math.round(parseFloat(to.left) || 0);
            const toT = Math.round(parseFloat(to.top) || 0);
            const toW = Math.max(1, Math.round(parseFloat(to.width) || 0));
            const toH = Math.max(1, Math.round(parseFloat(to.height) || 0));
            if (Math.abs(from.width - toW) < 2 && Math.abs(from.height - toH) < 2) return;
            el.style.transition = 'none';
            const anim = el.animate(
              [
                {
                  left: `${from.left}px`,
                  top: `${from.top}px`,
                  width: `${from.width}px`,
                  height: `${from.height}px`
                },
                {
                  left: `${toL}px`,
                  top: `${toT}px`,
                  width: `${toW}px`,
                  height: `${toH}px`
                }
              ],
              { duration: ms, easing: ease, fill: 'forwards' }
            );
            this._splitPaneAnims.push(anim);
          });
        }
        this.splitView.tabIds.forEach((tid, i) => {
          const tab = this.tabs.get(tid);
          const stage =
            (tab?.webview && this._webviewZoomStageForGuest?.(tab.webview)) ||
            container.querySelector(`.axis-split-placeholder-stage[data-tab-id="${tid}"]`);
          const to = targets[i];
          if (!stage || !to) return;
          if (tab?.webview) delete tab.webview.__axisSplitAnimPin;
          if (to.collapsed) {
            /* Keep collapsed backing stage immediately behind the open neighbor at full size. */
            this._splitStyleStage(stage, to, false, this._splitTabIsForeign(tab));
            if (tab?.webview) {
              this._splitPinGuestBox(tab.webview, this._splitGuestPinRect(tab.webview, to));
            }
            return;
          }
          const from = fromBoxes.get(String(tid));
          const opening = !!from?.wasCollapsed;
          const toL = Math.round(parseFloat(to.stageLeft || to.left) || 0);
          const toT = Math.round(parseFloat(to.stageTop || to.top) || 0);
          const toW = Math.max(1, Math.round(parseFloat(to.stageWidth || to.width) || 0));
          const toH = Math.max(1, Math.round(parseFloat(to.stageHeight || to.height) || 0));
          this._splitStyleStage(stage, to, tid === cur && !opening, this._splitTabIsForeign(tab));
          const fromL = from ? from.left : toL;
          const fromT = from ? from.top : toT;
          const fromW = from ? from.width : toW;
          const fromH = from ? from.height : toH;
          const moved = Math.abs(fromL - toL) > 1 || Math.abs(fromT - toT) > 1 || Math.abs(fromW - toW) > 1 || Math.abs(fromH - toH) > 1;
          if (opening && tab?.webview) {
            /* The page stays at its open size under the pane that is making room.
               Resizing it down to the strip and back up is what made the site load again. */
            stage.style.zIndex = '2';
            stage.style.overflow = 'hidden';
            tab.webview.__axisSplitAnimPin = {
              width: `${toW}px`,
              height: `${toH}px`,
              screen: {
                x: Math.round(host.left + toL),
                y: Math.round(host.top + toT),
                width: toW,
                height: toH
              }
            };
            this._splitPinGuestBox(tab.webview, tab.webview.__axisSplitAnimPin);
          }
          if (moved && typeof stage.animate === 'function') {
            stage.classList.toggle('axis-split-pane--opening', opening);
            stage.style.transition = 'none';
            stage.style.left = `${fromL}px`;
            stage.style.top = `${fromT}px`;
            stage.style.width = `${fromW}px`;
            stage.style.height = `${fromH}px`;
            const anim = stage.animate(
              [
                { left: `${fromL}px`, top: `${fromT}px`, width: `${fromW}px`, height: `${fromH}px` },
                { left: `${toL}px`, top: `${toT}px`, width: `${toW}px`, height: `${toH}px` }
              ],
              { duration: ms, easing: ease, fill: 'forwards' }
            );
            this._splitPaneAnims.push(anim);
          }
        });
        if (layer) {
          const colDivs = layer.querySelectorAll('.axis-split-divider--col');
          let k = 0;
          targets.forEach((rect) => {
            if (rect.c === 0) return;
            const d = colDivs[k++];
            if (!d) return;
            d.style.left = `${Math.max(0, parseFloat(rect.left) - SEAM)}px`;
            d.style.top = rect.top;
            d.style.height = rect.height;
          });
          const rowDivs = layer.querySelectorAll('.axis-split-divider--row');
          for (let r = 0; r < rows.length - 1; r++) {
            const next = targets.find((rect) => rect.r === r + 1 && rect.c === 0);
            const d = rowDivs[r];
            if (!d || !next) continue;
            d.style.top = `${Math.max(0, parseFloat(next.top) - SEAM)}px`;
            d.style.width = `${container.clientWidth}px`;
          }
        }
        try { this._splitSyncGuestFrames?.(); } catch (_) {}
      }
      if (this._splitFollowRaf) cancelAnimationFrame(this._splitFollowRaf);
      const followGuests = () => {
        this._splitFollowRaf = null;
        if (!this._splitPaneAnims?.length) return;
        for (const raw of this.splitView?.tabIds || []) {
          const tab = this.tabs.get(this._splitKey(raw));
          const stage = tab?.webview && this._webviewZoomStageForGuest?.(tab.webview);
          if (!stage || !tab.webview || stage.classList.contains('axis-split-pane--collapsed')) continue;
          if (tab.webview.__axisSplitAnimPin) continue;
          const live = stage.getBoundingClientRect();
          this._splitPinGuestBox(
            tab.webview,
            this._splitGuestPinRect(tab.webview, {
              width: `${Math.max(1, Math.round(live.width))}px`,
              height: `${Math.max(1, Math.round(live.height))}px`
            })
          );
        }
        try { this._splitSyncGuestFrames?.(); } catch (_) {}
        this._splitFollowRaf = requestAnimationFrame(followGuests);
      };
      if (this._splitPaneAnims.length) {
        this._splitFollowRaf = requestAnimationFrame(followGuests);
      }
      clearTimeout(this._splitPinTimer);
      this._splitPinTimer = setTimeout(() => {
        if (this._splitFollowRaf) {
          cancelAnimationFrame(this._splitFollowRaf);
          this._splitFollowRaf = null;
        }
        const still = this._splitAnimSplitId === splitId && this.splitView?.id === splitId;
        this._splitPaneAnims?.forEach((anim) => {
          try {
            if (still) anim.commitStyles?.();
            anim.cancel();
          } catch (_) {}
        });
        this._splitPaneAnims = [];
        this._splitHoldGuestPin = false;
        if (this._splitAnimSplitId === splitId) {
          this._splitAnimUntil = 0;
          this._splitAnimSplitId = null;
        }
        container?.querySelectorAll('.axis-split-pane').forEach((stage) => {
          stage.style.transition = '';
          stage.classList.remove('axis-split-pane--opening');
        });
        for (const raw of this.splitView?.tabIds || []) {
          const wv = this.tabs.get(this._splitKey(raw))?.webview;
          if (wv) delete wv.__axisSplitAnimPin;
        }
        document.querySelectorAll('#axis-split-chrome .axis-split-strip.is-leaving').forEach((el) => el.remove());
        if (document.body.classList.contains('axis-split-resizing') && !this._splitDrag?.settledSide) return;
        this._splitRelayoutGeometry(splitId);
        try { this._splitSyncGuestFrames?.(); } catch (_) {}
      }, ms + 28);
    },

    /** If a pane was dragged nearly shut, snap it cleanly into a collapsed strip. */
    _splitSnapCollapsedPair(splitId, kind, row, col) {
      const n = this._splitMembers(splitId).length;
      if (n < 2) return;
      const sizes = this._splitSizesFor(splitId, n);
      let collapsedTabId = null;
      const memberAt = (r, c) => {
        const rows = rowsFor(n, !!sizes.vertical);
        let idx = 0;
        for (let rr = 0; rr < r; rr++) idx += rows[rr];
        return this._splitMembers(splitId)[idx + c];
      };
      if (kind === 'col') {
        const pair = sizes.cols?.[row];
        if (!pair || pair[col] == null || pair[col + 1] == null) return;
        const sum = (pair[col] || 0) + (pair[col + 1] || 0);
        if (sum <= 0) return;
        const ra = pair[col] / sum;
        const rb = pair[col + 1] / sum;
        if (ra < COLLAPSE_AT) {
          sizes.collapsedCols[row][col] = true;
          sizes.collapsedCols[row][col + 1] = false;
          collapsedTabId = memberAt(row, col);
        } else if (rb < COLLAPSE_AT) {
          sizes.collapsedCols[row][col + 1] = true;
          sizes.collapsedCols[row][col] = false;
          collapsedTabId = memberAt(row, col + 1);
        } else {
          sizes.collapsedCols[row][col] = false;
          sizes.collapsedCols[row][col + 1] = false;
          const min = Math.min(MIN_FRAC * sum, sum / 2);
          const na = Math.max(min, Math.min(sum - min, pair[col]));
          const next = pair.slice();
          next[col] = na;
          next[col + 1] = sum - na;
          sizes.cols[row] = next;
        }
      } else if (sizes.rows?.[row] != null && sizes.rows?.[row + 1] != null) {
        const sum = (sizes.rows[row] || 0) + (sizes.rows[row + 1] || 0);
        if (sum <= 0) return;
        const ra = sizes.rows[row] / sum;
        const rb = sizes.rows[row + 1] / sum;
        if (ra < COLLAPSE_AT) {
          sizes.collapsedRows[row] = true;
          sizes.collapsedRows[row + 1] = false;
          collapsedTabId = memberAt(row, 0);
        } else if (rb < COLLAPSE_AT) {
          sizes.collapsedRows[row + 1] = true;
          sizes.collapsedRows[row] = false;
          collapsedTabId = memberAt(row + 1, 0);
        } else {
          sizes.collapsedRows[row] = false;
          sizes.collapsedRows[row + 1] = false;
          const min = Math.min(MIN_FRAC * sum, sum / 2);
          const na = Math.max(min, Math.min(sum - min, sizes.rows[row]));
          const next = sizes.rows.slice();
          next[row] = na;
          next[row + 1] = sum - na;
          sizes.rows = next;
        }
      }
      this._splitSizes.set(splitId, sizes);
      if (collapsedTabId != null) this._splitFocusOpenSiblingIfCollapsed(collapsedTabId);
    },

    _splitBindDivider(el, splitId, kind) {
      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || this._splitDrag) return;
        e.preventDefault();
        e.stopPropagation();
        this._splitAnimUntil = 0;
        this._splitAnimSplitId = null;
        this._splitPaneAnims?.forEach((anim) => {
          try { anim.cancel(); } catch (_) {}
        });
        this._splitPaneAnims = [];
        if (this._splitPlayRaf) {
          cancelAnimationFrame(this._splitPlayRaf);
          this._splitPlayRaf = null;
        }
        const container = document.getElementById('webviews-container');
        const layer = document.getElementById('axis-split-chrome');
        if (!container || !layer) return;
        const n = this._splitMembers(splitId).length;
        const sizes = this._splitSizesFor(splitId, n);
        const row = Number(el.dataset.row) || 0;
        const col = Number(el.dataset.col) || 0;
        const rows = rowsFor(n, !!sizes.vertical);
        const totalW = Math.max(1, container.clientWidth - (2 * PAD + GAP * ((rows[row] || 1) - 1)));
        const totalH = Math.max(1, container.clientHeight - (2 * PAD + GAP * (rows.length - 1)));
        /* Seed drag start fractions from actual pixel rects so dragging out of a collapsed strip starts cleanly. */
        const startRects = this._splitRects(rows, sizes, {
          width: container.clientWidth,
          height: container.clientHeight
        });
        const startRows = rows.map((_, rr) => {
          const cell = startRects.find((rc) => rc.r === rr);
          return Math.max(0.01, (cell?.h || 1) / totalH);
        });
        const startCols = rows.map((ccCount, rr) =>
          Array.from({ length: ccCount }, (_, cc) => {
            const cell = startRects.find((rc) => rc.r === rr && rc.c === cc);
            return Math.max(0.01, (cell?.w || 1) / totalW);
          })
        );
        const initialCollapsedSide =
          kind === 'col'
            ? sizes.collapsedCols?.[row]?.[col]
              ? 'a'
              : sizes.collapsedCols?.[row]?.[col + 1]
                ? 'b'
                : null
            : sizes.collapsedRows?.[row]
              ? 'a'
              : sizes.collapsedRows?.[row + 1]
                ? 'b'
                : null;
        const drag = {
          splitId,
          kind,
          row,
          col,
          rows,
          startX: e.clientX,
          startY: e.clientY,
          totalW,
          totalH,
          startRows,
          startCols,
          settledSide: initialCollapsedSide,
          el,
          layer
        };
        this._splitDrag = drag;
        this._splitSnapshotGuestSizes?.();
        try {
          el.setPointerCapture(e.pointerId);
        } catch (_) {}
        this._splitSetPanePointerEvents(false);
        layer.classList.add('is-dragging');
        document.body.classList.add(
          'axis-split-resizing',
          kind === 'col' ? 'axis-split-resizing--col' : 'axis-split-resizing--row'
        );
        el.classList.add('is-active');
        const applyAt = (clientX, clientY) => {
          const live = this._splitSizes.get(splitId);
          if (!live || this._splitDrag !== drag) return;
          let sum = 0;
          let raw = 0;
          let write = null;
          const setCollapsedSide = (sideVal) => {
            const members = this._splitMembers(splitId);
            let seen = 0;
            for (let rr = 0; rr < row; rr++) seen += rows[rr];
            if (kind === 'col') {
              if (!Array.isArray(live.collapsedCols?.[row])) {
                live.collapsedCols = rows.map((c) => Array.from({ length: c }, () => false));
              }
              live.collapsedCols[row][col] = sideVal === 'a';
              live.collapsedCols[row][col + 1] = sideVal === 'b';
              if (sideVal === 'a') this._splitFocusOpenSiblingIfCollapsed(members[seen + col]);
              else if (sideVal === 'b') this._splitFocusOpenSiblingIfCollapsed(members[seen + col + 1]);
            } else {
              if (!Array.isArray(live.collapsedRows)) {
                live.collapsedRows = rows.map(() => false);
              }
              live.collapsedRows[row] = sideVal === 'a';
              live.collapsedRows[row + 1] = sideVal === 'b';
              if (sideVal === 'a') this._splitFocusOpenSiblingIfCollapsed(members[seen]);
              else if (sideVal === 'b') this._splitFocusOpenSiblingIfCollapsed(members[seen + rows[row]]);
            }
          };
          if (kind === 'col') {
            const pair = drag.startCols[row];
            if (!pair || pair[col] == null || pair[col + 1] == null) return;
            sum = pair[col] + pair[col + 1];
            raw = pair[col] + (clientX - drag.startX) / drag.totalW;
            write = (na) => {
              const next = pair.slice();
              next[col] = na;
              next[col + 1] = sum - na;
              live.cols[row] = next;
              this._splitSizes.set(splitId, live);
            };
          } else if (drag.startRows[row] != null && drag.startRows[row + 1] != null) {
            sum = drag.startRows[row] + drag.startRows[row + 1];
            raw = drag.startRows[row] + (clientY - drag.startY) / drag.totalH;
            write = (na) => {
              const next = drag.startRows.slice();
              next[row] = na;
              next[row + 1] = sum - na;
              live.rows = next;
              this._splitSizes.set(splitId, live);
            };
          }
          if (!write || sum <= 0) return;
          const frac = raw / sum;
          /* Stay with the pointer until the pane is almost shut, then glide into the strip. */
          const side = frac < COLLAPSE_AT ? 'a' : frac > 1 - COLLAPSE_AT ? 'b' : null;
          const now = performance.now();
          if (side) {
            if (drag.settledSide !== side) {
              drag.settledSide = side;
              drag.animUntil = now + 260;
              drag.layoutCooldownUntil = now + 110;
              setCollapsedSide(side);
              write(side === 'a' ? 0.02 * sum : 0.98 * sum);
              this._splitPlayLayout(splitId);
            }
            return;
          }
          if (drag.settledSide) {
            if (now < (drag.layoutCooldownUntil || 0)) return;
            drag.settledSide = null;
            drag.animUntil = now + 260;
            drag.layoutCooldownUntil = now + 110;
            setCollapsedSide(null);
            const open = Math.max(0.28, Math.min(0.72, frac));
            write(open * sum);
            this._splitPlayLayout(splitId);
            return;
          }
          if (performance.now() < (drag.animUntil || 0)) return;
          setCollapsedSide(null);
          document.body.classList.add(
            'axis-split-resizing',
            kind === 'col' ? 'axis-split-resizing--col' : 'axis-split-resizing--row'
          );
          const min = MIN_FRAC * sum;
          write(Math.max(min, Math.min(sum - min, raw)));
          this._splitRelayoutGeometry(splitId);
        };
        const onMove = (ev) => {
          if (this._splitDrag !== drag) return;
          applyAt(ev.clientX, ev.clientY);
        };
        const end = (ev) => {
          if (this._splitDrag !== drag) return;
          const animating = performance.now() < (drag.animUntil || 0);
          if (!animating && ev?.clientX != null) applyAt(ev.clientX, ev.clientY);
          if (!drag.settledSide && !animating) this._splitSnapCollapsedPair(splitId, kind, row, col);
          this._splitDrag = null;
          el.removeEventListener('pointermove', onMove);
          el.removeEventListener('pointerup', end);
          el.removeEventListener('pointercancel', end);
          window.removeEventListener('pointerup', end);
          window.removeEventListener('pointercancel', end);
          window.removeEventListener('blur', end);
          layer.classList.remove('is-dragging');
          if (!animating) {
            document.body.classList.remove(
              'axis-split-resizing',
              'axis-split-resizing--col',
              'axis-split-resizing--row'
            );
            this._splitRelayoutGeometry(splitId);
          }
          el.classList.remove('is-active');
          this._splitSetPanePointerEvents(true);
          this._splitPersistSoon();
          this._splitKeepPanesLive();
          this._splitScheduleWake();
        };
        el.addEventListener('pointermove', onMove);
        el.addEventListener('pointerup', end);
        el.addEventListener('pointercancel', end);
        window.addEventListener('pointerup', end);
        window.addEventListener('pointercancel', end);
        window.addEventListener('blur', end);
      });
      el.addEventListener('dblclick', (e) => {
        e.preventDefault();
        const sizes = this._splitSizes.get(splitId);
        const n = this._splitMembers(splitId).length;
        const next = this._splitDefaultSizes(n);
        if (sizes?.vertical && n <= 3) {
          next.vertical = true;
          const rows = rowsFor(n, true);
          next.rows = equalWeights(rows.length);
          next.cols = rows.map((c) => equalWeights(c));
          next.collapsedRows = rows.map(() => false);
          next.collapsedCols = rows.map((c) => Array.from({ length: c }, () => false));
        }
        this._splitSizes.set(splitId, next);
        this._splitPlayLayout(splitId);
        this._splitPersistSoon();
      });
    },

    /** Re-apply only geometry (during divider drags) without rebuilding bars. */
    _splitRelayoutGeometry(splitId) {
      if (!this.splitView || this.splitView.id !== splitId) return;
      const container = document.getElementById('webviews-container');
      const layer = document.getElementById('axis-split-chrome');
      if (!container || !layer) return;
      const n = this.splitView.tabIds.length;
      const sizes = this._splitSizesFor(splitId, n);
      const rows = rowsFor(n, !!sizes.vertical);
      const rects = this._splitRects(rows, sizes, {
        width: container.clientWidth,
        height: container.clientHeight
      });
      const cur = this._splitKey(this.currentTab);
      this._splitSyncStrips(layer, this.splitView, rects);
      this.splitView.tabIds.forEach((tid, i) => {
        const tab = this.tabs.get(tid);
        const stage =
          (tab?.webview && this._webviewZoomStageForGuest?.(tab.webview)) ||
          container.querySelector(`.axis-split-placeholder-stage[data-tab-id="${tid}"]`);
        if (!stage || !rects[i]) return;
        this._splitStyleStage(stage, rects[i], tid === cur, this._splitTabIsForeign(tab));
        if (tab?.webview) this._splitShowWebview(tab.webview, tid);
        if (tab?.webview) {
          this._splitPinGuestBox(tab.webview, this._splitGuestPinRect(tab.webview, rects[i]));
        }
      });
      // Reposition dividers in place (keep listeners)
      const colDivs = layer.querySelectorAll('.axis-split-divider--col');
      let k = 0;
      rects.forEach((rect) => {
        if (rect.c === 0) return;
        const d = colDivs[k++];
        if (!d) return;
        d.style.left = `${Math.max(0, parseFloat(rect.left) - SEAM)}px`;
        d.style.width = `${SEAM}px`;
        d.style.top = rect.top;
        d.style.height = rect.height;
      });
      const rowDivs = layer.querySelectorAll('.axis-split-divider--row');
      for (let r = 0; r < rows.length - 1; r++) {
        const next = rects.find((rect) => rect.r === r + 1 && rect.c === 0);
        const d = rowDivs[r];
        if (!d || !next) continue;
        d.style.top = `${Math.max(0, parseFloat(next.top) - SEAM)}px`;
        d.style.height = `${SEAM}px`;
        d.style.width = `${container.clientWidth}px`;
      }
      try {
        this._splitSyncGuestFrames?.();
      } catch (_) {}
    },

    /** Split uses the main #webview-url-bar for the focused pane (no duplicate bars). */
    updateSplitPanesUrlBars() {
      if (!this.splitView) return;
      const cur = this._splitKey(this.currentTab);
      const tab = cur != null ? this.tabs.get(cur) : null;
      try {
        this.updateUrlBar?.(tab?.webview || null);
      } catch (_) {}
    },

    _splitRefreshPane(tabId) {
      const tid = this._splitKey(tabId);
      if (tid == null || !this._tabInActiveSplit(tid)) return;
      if (this._splitKey(this.currentTab) === tid) {
        const tab = this.tabs.get(tid);
        try {
          this.updateUrlBar?.(tab?.webview || null);
        } catch (_) {}
      }
      const layer = document.getElementById('axis-split-chrome');
      const stripEl = layer?.querySelector?.(`.axis-split-strip[data-tab-id="${tid}"]`);
      if (stripEl) {
        const tab = this.tabs.get(tid);
        const textEl = stripEl.querySelector('.axis-split-strip-title');
        if (textEl) textEl.textContent = this._splitStripLabelText(tab);
      }
      this._splitScheduleSidebarSync();
    },

    _splitBindWebview(wv, tid) {
      if (!wv || wv.__axisSplitBound) return;
      wv.__axisSplitBound = true;
      const refresh = () => {
        const id = this._splitKey(wv.dataset?.tabId ?? tid);
        this._splitRefreshPane(id);
      };
      for (const ev of [
        'did-navigate',
        'did-navigate-in-page',
        'did-start-loading',
        'did-stop-loading',
        'did-fail-load',
        'page-title-updated',
        'page-favicon-updated',
        'dom-ready'
      ]) {
        wv.addEventListener(ev, refresh);
      }
      wv.addEventListener('focus', () => {
        const id = this._splitKey(wv.dataset?.tabId ?? tid);
        if (id == null || !this._tabInActiveSplit(id)) return;
        if (this._splitKey(this.currentTab) !== id) this.switchToTab(id);
      });
    },

    /* ---------------------------------------------------------------- sidebar */

    _splitScheduleSidebarSync() {
      if (this._splitSidebarRaf != null) return;
      this._splitSidebarRaf = requestAnimationFrame(() => {
        this._splitSidebarRaf = null;
        this._splitSyncSidebar();
      });
    },

    _splitEnsurePill(splitId) {
      const owner = this._activeProfileDomKey?.() || '';
      let pill = this._splitPills.get(splitId);
      if (
        pill &&
        (!pill.isConnected ||
          pill.dataset.axisProfile !== owner ||
          !pill.querySelector('.axis-split-icons') ||
          pill.querySelector('.axis-split-quick'))
      ) {
        pill.remove();
        pill = null;
      }
      if (!pill) {
        pill = document.querySelector(`#tabs-container .axis-split-tab[data-split-id="${splitId}"]`);
        if (
          pill &&
          (pill.dataset.axisProfile !== owner ||
            !pill.querySelector('.axis-split-icons') ||
            pill.querySelector('.axis-split-quick'))
        ) {
          pill.remove();
          pill = null;
        }
      }
      if (!pill) {
        pill = document.createElement('div');
        pill.className = 'tab axis-split-tab';
        pill.dataset.splitId = splitId;
        pill.dataset.axisProfile = owner;
        pill.innerHTML =
          '<div class="tab-content">' +
          '<div class="tab-left">' +
          '<span class="axis-split-icons" aria-hidden="true"></span>' +
          '<span class="tab-title axis-split-title"></span>' +
          '</div>' +
          `<button type="button" class="tab-close axis-split-close" title="${this.escapeHtml(this.t('menu.splitClose'))}">${this._tabCloseGlyphHtml?.('x') || '<i class="fas fa-xmark"></i>'}</button>` +
          '</div>';
        this._splitBindPill(pill);
      }
      this._splitPills.set(splitId, pill);
      return pill;
    },

    _splitBindPill(pill) {
      const sid = () => pill.dataset.splitId;
      const segTid = (e) => {
        const seg = e.target.closest('[data-split-tab]');
        return seg ? this._splitKey(seg.dataset.splitTab) : null;
      };
      const activeTid = () => this._splitKey(pill.dataset.previewTabId);
      pill.addEventListener('click', (e) => {
        if (e.target.closest('.axis-split-close')) {
          e.stopPropagation();
          this.closeSplitView(sid());
          return;
        }
        if (pill.dataset.axisReordering === '1') {
          pill.dataset.axisReordering = '';
          return;
        }
        const tid = segTid(e) ?? activeTid();
        if (tid == null) return;
        const cur = this._splitKey(this.currentTab);
        const sObj = this._splitOf(tid);
        if (sObj) {
          const sz = this._splitSizesFor(sObj.id, sObj.tabIds.length);
          if (this._splitIsTabCollapsed(sObj, sz, tid)) {
            if (cur !== tid) this._playSidebarItemPress?.(pill);
            this._splitExpandPane(tid);
            return;
          }
        }
        if (cur !== tid) this._playSidebarItemPress?.(pill);
        this.switchToTab(tid);
        if (this._splitKey(this.currentTab) === tid && cur === tid) {
          this._applySplitLayout();
          this._splitScheduleWake();
        }
      });
      pill.addEventListener('mouseover', (e) => {
        const icon = e.target.closest?.('.axis-split-icon');
        if (!icon || !pill.contains(icon)) return;
        pill.dataset.previewTabId = icon.dataset.splitTab || '';
      });
      pill.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const tid = segTid(e) ?? activeTid();
        if (tid == null) return;
        this.contextMenuTabId = tid;
        void this.showTabContextMenu(e, tid);
      });
      pill.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const icon = e.target.closest?.('.axis-split-icon');
        if (!icon) return;
        const fromId = this._splitKey(icon.dataset.splitTab);
        const splitId = sid();
        if (fromId == null || !splitId) return;
        const startX = e.clientX;
        let dragging = false;
        const move = (ev) => {
          if (!dragging && Math.abs(ev.clientX - startX) < 5) return;
          if (!dragging) {
            dragging = true;
            try {
              icon.setPointerCapture(ev.pointerId);
            } catch (_) {}
          }
          pill.dataset.axisReordering = '1';
          const icons = [...pill.querySelectorAll('.axis-split-icon')];
          let to = icons.findIndex((node) => node.dataset.splitTab === String(fromId));
          for (let i = 0; i < icons.length; i++) {
            const r = icons[i].getBoundingClientRect();
            if (ev.clientX > r.left + r.width / 2) to = i;
          }
          icon.dataset.dropIndex = String(Math.max(0, to));
        };
        const up = (ev) => {
          icon.removeEventListener('pointermove', move);
          icon.removeEventListener('pointerup', up);
          icon.removeEventListener('pointercancel', up);
          if (!dragging) return;
          const ids = this._splitMembers(splitId);
          const from = ids.indexOf(fromId);
          let to = Number(icon.dataset.dropIndex);
          if (!Number.isFinite(to)) to = from;
          to = Math.max(0, Math.min(ids.length - 1, to));
          delete icon.dataset.dropIndex;
          if (from >= 0 && to !== from) {
            ids.splice(from, 1);
            ids.splice(to, 0, fromId);
            ids.forEach((id, k) => {
              const t = this.tabs.get(id);
              if (!t) return;
              t.splitOrder = k;
              this.tabs.set(id, t);
            });
            this._splitSyncSidebar();
            this._applySplitLayout();
            this._splitPersistSoon();
          }
          ev.stopPropagation();
          setTimeout(() => {
            pill.dataset.axisReordering = '';
          }, 0);
        };
        icon.addEventListener('pointermove', move);
        icon.addEventListener('pointerup', up);
        icon.addEventListener('pointercancel', up);
      });
      pill.addEventListener('mousedown', (e) => {
        if (e.button === 1) e.preventDefault();
      });
      pill.addEventListener('auxclick', (e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        e.stopPropagation();
        const tid = segTid(e);
        if (tid != null) this.closeTab(tid);
      });
      pill.addEventListener('dblclick', (e) => {
        const tid = segTid(e) ?? activeTid();
        const titleEl = pill.querySelector('.axis-split-title');
        if (tid == null || !titleEl) return;
        e.preventDefault();
        e.stopPropagation();
        try {
          this.renameTab?.(tid, titleEl);
        } catch (_) {}
      });
    },

    _splitRenderPill(pill, s, cur) {
      const n = s.tabIds.length;
      const parts = [];
      let activeMember = s.tabIds.includes(cur) ? cur : null;
      if (activeMember == null) {
        const saved = this._splitKey(pill.dataset.previewTabId);
        activeMember = s.tabIds.includes(saved) ? saved : s.tabIds[0];
      }
      const preview = this._splitKey(pill.dataset.previewTabId);
      if (!s.tabIds.includes(preview)) pill.dataset.previewTabId = String(activeMember);
      for (const tid of s.tabIds) {
        const tab = this.tabs.get(tid);
        if (!tab) continue;
        const title = tab.customTitle || tab.title || 'New Tab';
        const foreign = this._splitTabIsForeign(tab);
        const info = foreign ? this._splitProfileInfo(tab.profileId) : null;
        parts.push(
          `${tid}|${title}|${tab.favicon || ''}|${tab.customIcon || ''}|${tab.customIconType || ''}|${tid === activeMember ? 1 : 0}|${
            foreign ? info.id : ''
          }|${tab.pinned ? 1 : 0}`
        );
      }
      const sig = `v3|${n}|${s.tabIds.includes(cur) ? 1 : 0}|${parts.join('~')}`;
      pill.classList.toggle('active', s.tabIds.includes(cur));
      pill.classList.toggle('axis-split-tab--dense', n >= 5);
      pill.classList.toggle('axis-split-tab--3', n === 3);
      pill.classList.toggle('axis-split-tab--pair', n === 2);
      if (pill.dataset.sig === sig) return;
      pill.dataset.sig = sig;
      const icons = pill.querySelector('.axis-split-icons');
      const titleEl = pill.querySelector('.axis-split-title');
      if (!icons || !titleEl) return;
      const focusTid = s.tabIds.includes(cur) ? cur : activeMember;
      icons.replaceChildren();
      const titles = [];
      for (const tid of s.tabIds) {
        const tab = this.tabs.get(tid);
        if (!tab) continue;
        const title = tab.customTitle || tab.title || 'New Tab';
        titles.push(title);
        const btn = document.createElement('span');
        btn.className = 'axis-split-icon';
        btn.dataset.splitTab = String(tid);
        btn.classList.toggle('is-focused', tid === focusTid);
        btn.title = title;
        btn.innerHTML = this.tabFaviconIconHtml?.(tab, tid) || '';
        const foreign = this._splitTabIsForeign(tab);
        const info = foreign ? this._splitProfileInfo(tab.profileId) : null;
        if (foreign && info && !btn.querySelector('.tab-foreign-profile-mark, .axis-split-profile-mark')) {
          const mark = document.createElement('span');
          mark.className = 'axis-split-profile-mark';
          mark.innerHTML =
            this.profileAvatarMarkup?.(info.id, info.name, info.icon) ||
            `<span class="profile-switch-avatar profile-switch-avatar--icon"><i class="fas fa-user"></i></span>`;
          const stack = btn.querySelector('.tab-favicon-stack') || btn;
          stack.appendChild(mark);
        }
        icons.appendChild(btn);
      }
      const focusedTitle =
        this.tabs.get(focusTid)?.customTitle || this.tabs.get(focusTid)?.title || titles[0] || 'Split';
      const rest = titles.filter((_, i) => s.tabIds[i] !== focusTid);
      titleEl.textContent = rest.length ? `${focusedTitle}  ·  ${rest[0]}` : focusedTitle;
      titleEl.title = titles.join('  ·  ');
    },

    _splitPlacePill(pill, s) {
      const els = [];
      for (const tid of s.tabIds) {
        const el = this._getTabElement(tid);
        if (el && el.isConnected && !el.classList.contains('tab-favorite-host')) els.push(el);
      }
      if (!els.length) {
        if (pill.isConnected) pill.remove();
        return;
      }
      els.sort((a, b) =>
        a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
      );
      const first = els[0];
      const parent = first.parentNode;
      if (!parent) return;
      if (pill.parentNode !== parent || pill.nextElementSibling !== first) {
        parent.insertBefore(pill, first);
      }
      els.forEach((el) => el.classList.add('axis-split-hidden'));
      // Keep member rows contiguous right after the pill (same parent + same pinned band only)
      // so persisted order follows the pill without crossing the pinned/unpinned separator.
      const firstTid = this._splitKey(first.dataset.tabId);
      const bandPinned = !!this.tabs.get(firstTid)?.pinned;
      let anchor = pill;
      for (const el of els) {
        if (el.parentNode !== parent) continue;
        const t = this.tabs.get(this._splitKey(el.dataset.tabId));
        if (!!t?.pinned !== bandPinned) continue;
        if (anchor.nextElementSibling !== el) parent.insertBefore(el, anchor.nextElementSibling);
        anchor = el;
      }
      pill.classList.toggle('pinned', bandPinned);
      pill.classList.remove('closed');
    },

    _splitSyncSidebar() {
      if (this._splitSidebarSyncing) return;
      this._splitSidebarSyncing = true;
      try {
        this._splitSetup();
        this._splitHydrate();
        const index = this._splitIndex();
        const cur = this._splitKey(this.currentTab);
        const live = new Set();
        for (const s of index.values()) {
          if (s.tabIds.length < 2) {
            s.tabIds.forEach((tid) => {
              const t = this.tabs.get(tid);
              if (!t) return;
              delete t.splitViewId;
              delete t.splitOrder;
              this.tabs.set(tid, t);
            });
            continue;
          }
          live.add(s.id);
          const pill = this._splitEnsurePill(s.id);
          this._splitRenderPill(pill, s, cur);
          this._splitPlacePill(pill, s);
        }
        for (const [id, pill] of Array.from(this._splitPills.entries())) {
          if (live.has(id)) continue;
          pill.remove();
          this._splitPills.delete(id);
        }
        document.querySelectorAll('.axis-split-tab[data-split-id]').forEach((el) => {
          if (!live.has(el.dataset.splitId)) el.remove();
        });
        document.querySelectorAll('.tab.axis-split-hidden').forEach((el) => {
          const tid = this._splitKey(el.dataset.tabId);
          const t = tid != null ? this.tabs.get(tid) : null;
          if (!t?.splitViewId || !live.has(t.splitViewId)) el.classList.remove('axis-split-hidden');
        });
        const curSplit = cur != null ? this._splitOf(cur) : null;
        document.querySelectorAll('.tab.axis-split-tab').forEach((pill) => {
          pill.classList.toggle('active', !!(curSplit && pill.dataset.splitId === curSplit.id));
        });
        if (!curSplit && cur != null) {
          const el = this._getTabElement?.(cur);
          if (el && !el.classList.contains('axis-split-tab')) el.classList.add('active');
        }
      } finally {
        this._splitSidebarSyncing = false;
      }
    },

    /** Drag-and-drop finished on a split pill: members follow the pill's pinned/unpinned band. */
    _afterSplitPillDrop(pill, dropPinned) {
      const sid = pill?.dataset?.splitId;
      if (!sid) return;
      const members = this._splitMembers(sid);
      let changed = false;
      for (const tid of members) {
        const tab = this.tabs.get(tid);
        if (!tab || tab.tabGroupId) continue;
        if (!!tab.pinned !== !!dropPinned) {
          tab.pinned = !!dropPinned;
          this.tabs.set(tid, tab);
          const el = this._getTabElement(tid);
          if (el) {
            el.classList.toggle('pinned', !!dropPinned);
            if (dropPinned) {
              this.setupPinnedTabCloseButton?.(el, tid);
              this.updatePinnedTabClosedState?.(tid);
            } else {
              el.classList.remove('closed');
              this.removePinnedTabCloseButton?.(el);
            }
          }
          changed = true;
        }
      }
      this._splitSyncSidebar();
      if (changed) {
        this._scheduleSavePinnedTabs?.();
        void this.saveUnpinnedTabs?.();
        this.updatePinnedSeparatorVisibility?.();
      }
    },

    /* ----------------------------------------------------- drag to split (DnD) */

    _splitDragTabIds(element, type) {
      if (!element) return [];
      if (element.classList?.contains('axis-split-tab')) {
        return this._splitMembers(element.dataset.splitId);
      }
      if (type === 'tab-group') {
        const gid = element.dataset?.tabGroupId;
        const g = this.tabGroups.get(Number(gid)) || this.tabGroups.get(gid);
        return (g?.tabIds || []).map((id) => this._splitKey(id)).filter((id) => id != null);
      }
      const tid = this._splitKey(element.dataset?.tabId);
      return tid != null ? [tid] : [];
    },

    _splitDropUpdate(mouseX, mouseY, drag) {
      const layer = document.getElementById('axis-split-drop-layer');
      const content = document.getElementById('webviews-container');
      if (!layer || !content || !drag) return;
      const r = content.getBoundingClientRect();
      const inside = mouseX >= r.left && mouseX <= r.right && mouseY >= r.top && mouseY <= r.bottom;
      const cur = this._splitKey(this.currentTab);
      const dragIds = this._splitDragTabIds(drag.element, drag.type).filter((id) =>
        this._splitCanHold(this.tabs.get(id))
      );
      if (!inside || cur == null || !dragIds.length) {
        drag.splitDropZone = null;
        this._splitDropHide();
        return;
      }
      const curTab = this.tabs.get(cur);
      const curSplit = this._splitOf(cur);
      if (!curSplit && !this._splitCanHold(curTab)) {
        drag.splitDropZone = null;
        this._splitDropHide();
        return;
      }
      const existing = curSplit ? curSplit.tabIds : [cur];
      const incoming = dragIds.filter((id) => !existing.includes(id));
      if (!incoming.length) {
        drag.splitDropZone = null;
        this._splitDropHide();
        return;
      }
      const total = existing.length + incoming.length;
      let zone;
      if (total > MAX_PANES) {
        zone = 'full';
      } else if (curSplit) {
        const fx = (mouseX - r.left) / Math.max(1, r.width);
        zone = fx < 0.22 ? 'start' : fx > 0.78 ? 'end' : 'add';
      } else {
        const fx = (mouseX - r.left) / Math.max(1, r.width);
        const fy = (mouseY - r.top) / Math.max(1, r.height);
        const dl = fx;
        const dr = 1 - fx;
        const dt = fy;
        const db = 1 - fy;
        const m = Math.min(dl, dr, dt, db);
        zone = m === dl ? 'left' : m === dr ? 'right' : m === dt ? 'top' : 'bottom';
      }
      drag.splitDropZone = zone === 'full' ? null : zone;
      layer.style.top = '0';
      this._splitDropShow(layer, zone, incoming.length);
    },

    _splitDropShow(layer, zone, count) {
      const zoneEl = layer.querySelector('.axis-split-drop-zone');
      const label = layer.querySelector('.axis-split-drop-label');
      if (!zoneEl) return;
      const host = document.getElementById('webviews-container');
      const W = Math.max(0, host?.clientWidth || 0);
      const H = Math.max(0, host?.clientHeight || 0);
      if (W < 8 || H < 8) return;
      layer.classList.remove('hidden');
      layer.dataset.zone = zone;
      const m = 8;
      let x = m;
      let y = m;
      let w = Math.max(24, W - m * 2);
      let h = Math.max(24, H - m * 2);
      const halfW = Math.round(W / 2);
      const halfH = Math.round(H / 2);
      if (zone === 'left') {
        w = Math.max(24, halfW - m * 2);
        h = Math.max(24, H - m * 2);
      } else if (zone === 'right') {
        x = halfW + m;
        w = Math.max(24, W - x - m);
        h = Math.max(24, H - m * 2);
      } else if (zone === 'top') {
        w = Math.max(24, W - m * 2);
        h = Math.max(24, halfH - m * 2);
      } else if (zone === 'bottom') {
        y = halfH + m;
        w = Math.max(24, W - m * 2);
        h = Math.max(24, H - y - m);
      } else if (zone === 'start') {
        w = Math.max(24, Math.round(W * 0.28) - m);
        h = Math.max(24, H - m * 2);
      } else if (zone === 'end') {
        x = Math.round(W * 0.72) + m;
        w = Math.max(24, W - x - m);
        h = Math.max(24, H - m * 2);
      }
      const st = zoneEl.style;
      st.left = `${Math.max(0, Math.round(x))}px`;
      st.top = `${Math.max(0, Math.round(y))}px`;
      st.width = `${Math.max(2, Math.round(w))}px`;
      st.height = `${Math.max(2, Math.round(h))}px`;
      st.right = 'auto';
      st.bottom = 'auto';
      zoneEl.classList.remove('is-line');
      zoneEl.classList.add('is-region');
      zoneEl.classList.toggle('is-full', zone === 'full');
      if (label) {
        const key =
          zone === 'full'
            ? 'split.dropFull'
            : zone === 'left'
              ? 'split.dropLeft'
              : zone === 'right'
                ? 'split.dropRight'
                : zone === 'top'
                  ? 'split.dropTop'
                  : zone === 'bottom'
                    ? 'split.dropBottom'
                    : 'split.dropAdd';
        label.textContent = this.t(key, { n: MAX_PANES, count });
      }
    },

    _splitDropHide() {
      const layer = document.getElementById('axis-split-drop-layer');
      if (layer && !layer.classList.contains('hidden')) {
        layer.classList.add('hidden');
        delete layer.dataset.zone;
      }
    },

    /** Returns true when the drop was consumed as a split action. */
    _splitDropCommit(drag) {
      const zone = drag?.splitDropZone;
      this._splitDropHide();
      if (!zone) return false;
      const cur = this._splitKey(this.currentTab);
      if (cur == null) return false;
      const ids = this._splitDragTabIds(drag.element, drag.type).filter((id) =>
        this._splitCanHold(this.tabs.get(id))
      );
      if (!ids.length) return false;
      const curSplit = this._splitOf(cur);
      if (curSplit) {
        const incoming = ids.filter((id) => !curSplit.tabIds.includes(id));
        if (!incoming.length) return false;
        if (curSplit.tabIds.length + incoming.length > MAX_PANES) {
          this._splitNotifyFull();
          return false;
        }
        incoming.forEach((id, i) => {
          this.addTabToSplit(curSplit.id, id, {
            index: zone === 'start' ? i : undefined,
            focus: false
          });
        });
        this.switchToTab(incoming[incoming.length - 1]);
        return true;
      }
      const incoming = ids.filter((id) => id !== cur);
      if (!incoming.length) return false;
      const before = zone === 'left' || zone === 'top';
      const order = before ? [...incoming, cur] : [cur, ...incoming];
      const created = this.createSplitView(order, {
        focusTabId: incoming[0],
        vertical: zone === 'top' || zone === 'bottom'
      });
      return !!created;
    },

    /* ------------------------------------------------------------ persistence */

    _splitPersistSoon() {
      if (this.isIncognitoWindow) return;
      if (this._splitPersistTimer) clearTimeout(this._splitPersistTimer);
      this._splitPersistTimer = setTimeout(() => {
        this._splitPersistTimer = null;
        this._splitPersistNow();
      }, 350);
    },

    _splitPersistNow() {
      if (this.isIncognitoWindow) return;
      if (this._profileScopedPersistBlocked?.('splitViews')) return;
      const index = this._splitIndex();
      const views = [];
      for (const s of index.values()) {
        if (s.tabIds.length < 2) continue;
        const pill = this._splitPills.get(s.id);
        views.push({
          id: s.id,
          tabIds: s.tabIds.slice(),
          sizes: this._splitSizes.get(s.id) || null,
          activeTabId: this._splitKey(pill?.dataset?.previewTabId) ?? s.tabIds[0]
        });
      }
      const foreign = {};
      for (const [raw, tab] of this.tabs.entries()) {
        if (this._splitTabIsForeign(tab)) foreign[String(raw)] = String(tab.profileId);
      }
      const payload = { views, foreign };
      const prev = this.settings?.splitViews;
      try {
        if (prev && JSON.stringify(prev) === JSON.stringify(payload)) return;
      } catch (_) {}
      void this.saveSetting('splitViews', payload);
    },

    /** Re-apply persisted membership after startup / profile switch (idempotent, cheap). */
    _splitHydrate(force = false) {
      const key = `${this.profileId || 'personal'}`;
      const ref = this.settings;
      if (!force && this._splitHydratedKey === key && this._splitHydratedRef === ref) return;
      this._splitHydratedKey = key;
      this._splitHydratedRef = ref;
      const data = ref?.splitViews;
      if (!data || typeof data !== 'object') return;
      const foreign = data.foreign && typeof data.foreign === 'object' ? data.foreign : {};
      for (const [k, pid] of Object.entries(foreign)) {
        const tid = this._splitKey(k);
        const t = tid != null ? this.tabs.get(tid) : null;
        if (!t || t.profileId) continue;
        const id = String(pid || '').trim();
        if (id && id !== String(this.profileId || 'personal')) {
          t.profileId = id;
          this.tabs.set(tid, t);
        }
      }
      const views = Array.isArray(data.views) ? data.views : [];
      for (const v of views) {
        if (!v || !v.id) continue;
        const ids = (Array.isArray(v.tabIds) ? v.tabIds : [])
          .map((id) => this._splitKey(id))
          .filter((id) => id != null && this.tabs.has(id));
        if (ids.length < 2) continue;
        let order = 0;
        for (const tid of ids) {
          const t = this.tabs.get(tid);
          if (!t) continue;
          if (t.splitViewId && t.splitViewId !== v.id && this._splitMembers(t.splitViewId).length >= 2) continue;
          t.splitViewId = v.id;
          t.splitOrder = order++;
          this.tabs.set(tid, t);
        }
        if (v.sizes && typeof v.sizes === 'object') this._splitSizes.set(v.id, v.sizes);
        const pill = this._splitPills.get(v.id);
        if (pill && v.activeTabId != null) pill.dataset.previewTabId = String(v.activeTabId);
      }
    },

    /* ----------------------------------------------------- context menu info */

    _splitContextInfoForTab(tabId) {
      const tid = this._splitKey(tabId);
      const tab = tid != null ? this.tabs.get(tid) : null;
      const cur = this._splitKey(this.currentTab);
      const tabSplit = tid != null ? this._splitOf(tid) : null;
      const curSplit = cur != null ? this._splitOf(cur) : null;
      const sameSplit = !!(tabSplit && curSplit && tabSplit.id === curSplit.id);
      const curCount = curSplit ? curSplit.tabIds.length : cur != null ? 1 : 0;
      const profiles = this.isIncognitoWindow
        ? []
        : (Array.isArray(this.profiles) ? this.profiles : [])
            .filter((p) => p && p.id && String(p.id) !== String(this.profileId || 'personal'))
            .map((p) => ({ id: String(p.id), name: String(p.name || p.id) }));
      return {
        inSplit: !!tabSplit,
        splitCount: tabSplit ? tabSplit.tabIds.length : 0,
        isCurrent: tid === cur,
        canSplitWithCurrent:
          tid != null &&
          cur != null &&
          tid !== cur &&
          !sameSplit &&
          this._splitCanHold(tab) &&
          (curSplit ? curCount < MAX_PANES : this._splitCanHold(this.tabs.get(cur))),
        canAddPane: (tabSplit ? tabSplit.tabIds.length : 1) < MAX_PANES && this._splitCanHold(tab),
        foreignTabs: this._splitForeignTabChoices(),
        canMoveLeft: !!tabSplit && tabSplit.tabIds.indexOf(tid) > 0,
        canMoveRight: !!tabSplit && tabSplit.tabIds.indexOf(tid) < tabSplit.tabIds.length - 1,
        isForeign: this._splitTabIsForeign(tab),
        max: MAX_PANES,
        profiles
      };
    },

    _handleSplitContextAction(action, data) {
      const tid = this._splitKey(this.contextMenuTabId ?? this.currentTab);
      switch (action) {
        case 'split-with-current':
          if (tid != null) this.splitTabWithCurrent(tid, { focus: true });
          return true;
        case 'split-new-pane':
          return true;
        case 'split-with-foreign-tab': {
          const url = String(data?.url || '').trim();
          const profileId = String(data?.profileId || '').trim();
          if (!url || !profileId || tid == null) return true;
          this.openUrlInSplitView(url, { anchorTabId: tid, profileId });
          return true;
        }
        case 'split-remove':
          if (tid != null) this.removeTabFromSplit(tid);
          return true;
        case 'split-unsplit-all': {
          const s = tid != null ? this._splitOf(tid) : null;
          if (s) this.dissolveSplit(s.id);
          return true;
        }
        case 'split-close': {
          const s = tid != null ? this._splitOf(tid) : null;
          if (s) this.closeSplitView(s.id);
          return true;
        }
        case 'split-move-left':
          if (tid != null) this.moveSplitPane(tid, -1);
          return true;
        case 'split-move-right':
          if (tid != null) this.moveSplitPane(tid, 1);
          return true;
        case 'split-open-as': {
          if (tid == null) return true;
          const tab = this.tabs.get(tid);
          const url = this._getTabLivePageUrl?.(tab) || tab?.url || '';
          if (!url || url === 'about:blank') return true;
          this.openUrlInSplitView(url === this.NEWTAB_URL ? this.NEWTAB_URL : url, {
            anchorTabId: tid,
            profileId: data?.profileId || null
          });
          return true;
        }
        default:
          return false;
      }
    },

    _splitHandleShortcut(action) {
      switch (action) {
        case 'split-view-new-pane':
          this.splitNewPane();
          return true;
        case 'split-view-unsplit':
          this.unsplitCurrentTab();
          return true;
        case 'split-view-close': {
          const s = this._splitOf(this.currentTab);
          if (s) this.closeSplitView(s.id);
          return true;
        }
        case 'split-view-next-pane':
          this.focusSplitPaneBy(1);
          return true;
        case 'split-view-prev-pane':
          this.focusSplitPaneBy(-1);
          return true;
        case 'split-view-with-previous': {
          const cur = this._splitKey(this.currentTab);
          const prev = this._splitKey(this._findRecentTabToActivate?.(cur));
          if (prev != null && prev !== cur) this.splitTabWithCurrent(prev, { focus: false });
          return true;
        }
        default:
          return false;
      }
    }
  };

  function attach(AxisBrowserPrototype) {
    Object.assign(AxisBrowserPrototype, methods);
  }

  global.AxisSplitView = { attach, methods, MAX_PANES };
})(typeof window !== 'undefined' ? window : globalThis);
