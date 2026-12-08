'use strict';

/**
 * Position tab-ancestry / site-style panels under or above a sidebar anchor, flipping when needed.
 */
(function (root) {
  function isUsableAnchorRect(r) {
    return r && r.width >= 4 && r.height >= 4;
  }

  function positionAnchoredPopover(panel, arrow, opts = {}) {
    if (!panel) return;
    const sidebarInset = opts.sidebarInset ?? 8;
    const gap = opts.gap ?? 4;
    const panelWidth = opts.panelWidth ?? 248;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const sidebar = document.getElementById('sidebar');
    const sideRect = sidebar?.getBoundingClientRect?.();
    const tabsScroller =
      opts.scrollRoot ||
      document.querySelector('.tabs-container') ||
      document.querySelector('#tabs-container');

    let anchorX;
    let anchorTop;
    let anchorBottom;
    const anchorEl = opts.anchorEl;
    const anchorPoint = opts.anchorPoint;

    if (anchorEl && anchorEl.getBoundingClientRect) {
      const r = anchorEl.getBoundingClientRect();
      if (isUsableAnchorRect(r)) {
        anchorX = r.left + r.width / 2;
        anchorTop = r.top;
        anchorBottom = r.bottom;
      } else if (anchorPoint && Number.isFinite(anchorPoint.x) && Number.isFinite(anchorPoint.y)) {
        anchorX = anchorPoint.x;
        anchorTop = anchorPoint.y - 14;
        anchorBottom = anchorPoint.y;
      } else {
        anchorX = vw * 0.5;
        anchorTop = 72;
        anchorBottom = 92;
      }
    } else if (anchorPoint && Number.isFinite(anchorPoint.x) && Number.isFinite(anchorPoint.y)) {
      anchorX = anchorPoint.x;
      anchorTop = anchorPoint.y - 14;
      anchorBottom = anchorPoint.y;
    } else {
      anchorX = vw * 0.5;
      anchorTop = 72;
      anchorBottom = 92;
    }

    const placement = opts.tabBarPlacement || 'side';
    const horizontalBar = placement === 'top' || placement === 'bottom';
    const contentArea = document.getElementById('content-area');
    const contentRect = horizontalBar ? contentArea?.getBoundingClientRect?.() : null;

    let sideLeft = sideRect ? sideRect.left + sidebarInset : sidebarInset;
    let sideRight = sideRect ? sideRect.right - sidebarInset : vw - sidebarInset;
    if (contentRect && contentRect.width > 80) {
      sideLeft = contentRect.left + sidebarInset;
      sideRight = contentRect.right - sidebarInset;
    }
    const width = Math.min(panelWidth, Math.max(160, sideRight - sideLeft));
    let left = anchorX - width / 2;
    left = Math.max(sideLeft, Math.min(left, sideRight - width));

    panel.style.width = `${width}px`;
    panel.style.left = `${left}px`;
    if (panel.parentElement !== document.body) document.body.appendChild(panel);

    const wasHidden = panel.classList.contains('hidden');
    const prevVis = panel.style.visibility;
    if (wasHidden) panel.classList.remove('hidden');
    panel.style.visibility = 'hidden';
    panel.style.position = 'fixed';
    panel.style.pointerEvents = 'none';
    panel.style.maxHeight = '';
    const arrowExtra = 14;
    const naturalH = panel.offsetHeight || opts.minHeight || 80;

    const edgeInset = 8;
    const spaceBelow = Math.max(0, vh - anchorBottom - edgeInset);
    const spaceAbove = Math.max(0, anchorTop - edgeInset);
    let below = spaceBelow >= spaceAbove;
    if (placement === 'bottom' && spaceAbove >= 160) below = false;
    if (placement === 'top' && spaceBelow >= 160) below = true;

    const room = Math.max(48, (below ? spaceBelow : spaceAbove) - gap - 10);
    const cap = Math.min(naturalH, room, vh - edgeInset * 2);
    panel.style.maxHeight = 'none';
    panel.style.overflow = 'visible';
    const card = panel.querySelector('.tab-ancestry-card');
    if (card) card.style.maxHeight = `${Math.max(48, Math.round(cap))}px`;
    panel.classList.toggle('is-anchor-below', below);
    panel.classList.toggle('is-anchor-above', !below);
    /* Measure actual rendered panel height AFTER card maxHeight & anchor class are applied. */
    const realH = Math.max(1, panel.offsetHeight || card?.offsetHeight || cap);
    const placeGap = below ? gap + 2 : gap;

    let top = below
      ? anchorBottom + placeGap
      : anchorTop - placeGap - realH;
    const maxTop = Math.max(edgeInset, vh - edgeInset - realH);
    top = Math.max(edgeInset, Math.min(top, maxTop));

    panel.style.top = `${Math.round(top)}px`;
    panel.style.visibility = prevVis || '';
    panel.style.pointerEvents = '';
    if (wasHidden) panel.classList.add('hidden');

    panel.style.top = `${Math.round(top)}px`;

    const arrowX = Math.max(14, Math.min(anchorX - left, width - 14));
    if (arrow) {
      const showArrow = !!(anchorEl || anchorPoint);
      arrow.style.display = showArrow ? 'block' : 'none';
      arrow.style.opacity = showArrow ? '1' : '0';
      arrow.style.visibility = showArrow ? 'visible' : 'hidden';
      arrow.style.left = `${arrowX}px`;
      arrow.style.marginLeft = '-7px';
    }
    panel.style.setProperty('--tab-ancestry-origin-x', `${Math.round(arrowX)}px`);
    panel.style.setProperty('--ta-arrow-x', `${arrowX}px`);
    panel.style.transformOrigin = below ? `${arrowX}px 0` : `${arrowX}px 100%`;
  }

  root.AxisAnchoredPopover = { position: positionAnchoredPopover };
})(typeof window !== 'undefined' ? window : globalThis);
