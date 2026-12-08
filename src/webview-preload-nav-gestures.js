'use strict';

/**
 * Two-finger horizontal swipe → back / forward; vertical swipes for custom actions.
 * Uses velocity-aware gesture physics (see axis-gesture-physics.js).
 */
(function axisWebviewNavGestures() {
  try {
    if (window.top !== window.self) return;
    const { ipcRenderer } = require('electron');
    const physics =
      (typeof globalThis !== 'undefined' && globalThis.AXIS_GESTURE_PHYSICS) ||
      (typeof window !== 'undefined' && window.AXIS_GESTURE_PHYSICS) ||
      null;
    let createGestureEngine = physics?.createGestureEngine;
    if (!createGestureEngine) {
      try {
        createGestureEngine = require('./axis-gesture-physics.js').createGestureEngine;
      } catch (_) {}
    }
    if (!createGestureEngine) return;

    let config = { enabled: true, sensitivity: 100, pinchZoomEnabled: true };
    const applyConfig = (next) => {
      if (!next || typeof next !== 'object') return;
      config = {
        enabled: next.enabled !== false,
        sensitivity: Math.max(50, Math.min(150, Number(next.sensitivity) || 100)),
        pinchZoomEnabled: next.pinchZoomEnabled !== false
      };
    };
    ipcRenderer.on('axis-nav-gesture-config', (_event, payload) => applyConfig(payload));
    ipcRenderer.on('axis-nav-gesture-reset', () => {
      horizEngine.reset();
      vertEngine.reset();
      pinchAcc = 0;
    });

    const sens = () => Math.max(50, Math.min(150, Number(config.sensitivity) || 100));
    const horizEngine = createGestureEngine({
      gapMs: 300,
      distanceThreshold: 62,
      velocityThreshold: 0.38
    });
    const vertEngine = createGestureEngine({
      gapMs: 300,
      distanceThreshold: 58,
      velocityThreshold: 0.4
    });
    let pinchAcc = 0;
    let pinchLastMs = 0;
    let scrollBlockedHoriz = false;
    let lastEventMs = 0;
    let navWheelAcc = 0;
    let navWheelLastMs = 0;
    let navSwipeLockedUntil = 0;

    const MIN_SCROLL_ROOM = 48;
    const canScrollX = (start, dx) => {
      let el = start instanceof Element ? start : null;
      while (el && el !== document.documentElement) {
        const room = el.scrollWidth - el.clientWidth;
        if (room >= MIN_SCROLL_ROOM) {
          const ox = getComputedStyle(el).overflowX;
          if (ox === 'auto' || ox === 'scroll' || ox === 'overlay') {
            if (dx < 0 && el.scrollLeft > 4) return true;
            if (dx > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 4) return true;
          }
        }
        el = el.parentElement;
      }
      const root = document.scrollingElement || document.documentElement;
      if (root) {
        const room = root.scrollWidth - root.clientWidth;
        if (room >= MIN_SCROLL_ROOM) {
          if (dx < 0 && root.scrollLeft > 4) return true;
          if (dx > 0 && root.scrollLeft + root.clientWidth < root.scrollWidth - 4) return true;
        }
      }
      return false;
    };

    window.addEventListener(
      'pointerdown',
      (ev) => {
        try {
          if (ev.button !== 0) return;
          ipcRenderer.sendToHost('axis-guest-page-pointerdown');
        } catch (_) {}
      },
      { capture: true, passive: true }
    );

    window.addEventListener(
      'wheel',
      (ev) => {
        try {
          if (config.pinchZoomEnabled && (ev.ctrlKey || ev.metaKey)) {
            ev.preventDefault();
            let dy = Number(ev.deltaY) || 0;
            if (ev.deltaMode === 1) dy *= 16;
            else if (ev.deltaMode === 2) dy *= 96;
            const nowPinch = Date.now();
            if (nowPinch - pinchLastMs > 220) pinchAcc = 0;
            pinchLastMs = nowPinch;
            pinchAcc += dy;
            const pinchThresh = Math.round(34 * (100 / sens()));
            if (pinchAcc <= -pinchThresh) {
              pinchAcc = 0;
              if (nowPinch < navSwipeLockedUntil) return;
              navSwipeLockedUntil = nowPinch + 420;
              ipcRenderer.sendToHost('axis-guest-trackpad-gesture', 'pinch-in');
              return;
            }
            if (pinchAcc >= pinchThresh) {
              pinchAcc = 0;
              if (nowPinch < navSwipeLockedUntil) return;
              navSwipeLockedUntil = nowPinch + 420;
              ipcRenderer.sendToHost('axis-guest-trackpad-gesture', 'pinch-out');
              return;
            }
            return;
          }

          let dx = Number(ev.deltaX) || 0;
          let dy = Number(ev.deltaY) || 0;
          if (ev.deltaMode === 1) {
            dx *= 16;
            dy *= 16;
          } else if (ev.deltaMode === 2) {
            dx *= 96;
            dy *= 96;
          }
          if (!dx && !dy) return;

          const now = Date.now();
          if (now < navSwipeLockedUntil) return;

          if (config.enabled) {
            const horizDominant = Math.abs(dx) >= Math.abs(dy) * 1.12 && Math.abs(dx) > 5;
            if (horizDominant) {
              if (now - navWheelLastMs > 100) navWheelAcc = 0;
              navWheelLastMs = now;
              navWheelAcc += dx;
              const navThresh = Math.round(82 * (100 / sens()));
              if (navWheelAcc <= -navThresh) {
                navWheelAcc = 0;
                horizEngine.reset();
                vertEngine.reset();
                scrollBlockedHoriz = false;
                navSwipeLockedUntil = now + 520;
                ipcRenderer.sendToHost('axis-guest-swipe-nav', 'back');
                return;
              }
              if (navWheelAcc >= navThresh) {
                navWheelAcc = 0;
                horizEngine.reset();
                vertEngine.reset();
                scrollBlockedHoriz = false;
                navSwipeLockedUntil = now + 520;
                ipcRenderer.sendToHost('axis-guest-swipe-nav', 'forward');
                return;
              }
            }
          }
          if (now - lastEventMs > 220) {
            scrollBlockedHoriz = false;
          }
          lastEventMs = now;

          const thresh = Math.round(40 * (100 / sens()));
          const hSnap = horizEngine.pushSample(dx, 0, now);
          const vSnap = vertEngine.pushSample(0, dy, now);
          if (
            (hSnap.state === 'tracking' && horizEngine.samples.length <= 1) ||
            (vSnap.state === 'tracking' && vertEngine.samples.length <= 1)
          ) {
            scrollBlockedHoriz = false;
          }

          if (!config.enabled && !scrollBlockedHoriz && Math.abs(dx) > 2) {
            if (canScrollX(ev.target, dx)) {
              scrollBlockedHoriz = true;
              horizEngine.reset();
            }
          }

          const swipeOpts = { distanceThreshold: thresh, velocityThreshold: 0.44 };

          const vertHit = vertEngine.evaluateSwipe('y', { blocked: scrollBlockedHoriz, ...swipeOpts });
          if (vertHit) {
            horizEngine.beginReset();
            ipcRenderer.sendToHost(
              'axis-guest-trackpad-gesture',
              vertHit.dir === 'up' ? 'swipe-up' : 'swipe-down'
            );
            vertEngine.finishReset();
            horizEngine.finishReset();
            scrollBlockedHoriz = false;
            return;
          }

          const horizHit = horizEngine.evaluateSwipe('x', { blocked: scrollBlockedHoriz, ...swipeOpts });
          if (horizHit) {
            vertEngine.beginReset();
            if (!config.enabled) {
              ipcRenderer.sendToHost(
                'axis-guest-trackpad-gesture',
                horizHit.dir === 'left' ? 'swipe-left' : 'swipe-right'
              );
            }
            horizEngine.finishReset();
            vertEngine.finishReset();
            scrollBlockedHoriz = false;
          }
        } catch (_) {}
      },
      { capture: true, passive: false }
    );
  } catch (_) {}
})();
