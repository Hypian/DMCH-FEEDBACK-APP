/**
 * ui-enhance.js
 * Progressive interaction craft & tactile motion engine for DMCH Feedback App:
 * - Rubber-band overscroll physics past edges on scrollable containers (touch + wheel)
 * - Dynamic scroll-edge feather masks & directional mask-wipe reveals
 * - Choreographed modal focus staging, background recession, focus trap & restoration
 * - Tactile soul-pulse confirmations, pointer-origin bloom & floating confirmation pill
 * - Doherty Threshold (< 400ms) top activity rail
 * Safely preserves all DOM IDs, test hooks, and reduced-motion preferences.
 */
(() => {
  'use strict';

  const motionQuery = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false };
  const prefersReducedMotion = () => Boolean(motionQuery && motionQuery.matches);

  // ─── 1. Fallback Network Status Banner (auth pages only) ────────────────
  function initFallbackNetworkStatus() {
    if (window.__dmcNetworkManaged) return;
    window.__dmcNetworkManaged = true;

    let state = 'online';
    let wasOffline = false;
    let hideTimer = null;
    let banner = null;

    function getBanner() {
      if (banner) return banner;
      banner = document.getElementById('network-banner');
      if (!banner) {
        banner = document.createElement('div');
        banner.id = 'network-banner';
        banner.className = 'net-banner';
        banner.hidden = true;
        document.body.appendChild(banner);
      }
      return banner;
    }

    function render() {
      if (state === 'online') {
        if (!banner) return;
        banner.classList.remove('is-visible', 'is-offline', 'is-online');
        banner.hidden = true;
        banner.innerHTML = '';
        return;
      }
      const el = getBanner();
      const isOffline = state === 'offline';
      el.hidden = false;
      el.setAttribute('role', isOffline ? 'alert' : 'status');
      el.setAttribute('aria-live', isOffline ? 'assertive' : 'polite');
      el.classList.remove(isOffline ? 'is-online' : 'is-offline');
      el.classList.add(isOffline ? 'is-offline' : 'is-online', 'is-visible');
      const iconOffline = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="2" y1="2" x2="22" y2="22"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 4.17-2.65"/><path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"/><path d="M16.85 11.25a10 10 0 0 1 2.22 1.68"/><path d="M5 13a10 10 0 0 1 5.24-2.76"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>';
      const iconOnline = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>';
      const iconClose = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
      el.innerHTML = isOffline
        ? `<div class="net-banner-inner">
            <span class="net-banner-icon" aria-hidden="true">${iconOffline}</span>
            <div class="net-banner-copy">
              <strong>No internet connection</strong>
              <span>Reconnect to sign in or continue.</span>
            </div>
          </div>`
        : `<div class="net-banner-inner">
            <span class="net-banner-icon" aria-hidden="true">${iconOnline}</span>
            <div class="net-banner-copy">
              <strong>You’re back online</strong>
              <span>Internet connection restored.</span>
            </div>
            <button type="button" class="net-banner-close" aria-label="Close">${iconClose}</button>
          </div>`;
      const closeBtn = el.querySelector('.net-banner-close');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => {
          clearTimeout(hideTimer);
          hideTimer = null;
          state = 'online';
          render();
        }, { once: true });
      }
    }

    function onOffline() {
      clearTimeout(hideTimer);
      hideTimer = null;
      wasOffline = true;
      state = 'offline';
      render();
    }

    function onOnline() {
      if (!wasOffline) return;
      clearTimeout(hideTimer);
      wasOffline = false;
      state = 'restored';
      render();
      hideTimer = setTimeout(() => {
        hideTimer = null;
        if (state === 'restored') {
          state = 'online';
          render();
        }
      }, 4200);
    }

    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    if (navigator.onLine === false) onOffline();
  }

  // ─── 2. Doherty Threshold Activity Rail (< 400ms visual continuity) ─────
  let activityCount = 0;
  let activityShowTimer = null;
  let activityHideTimer = null;
  let dohertyBar = null;

  function ensureDohertyBar() {
    if (dohertyBar && dohertyBar.isConnected) return dohertyBar;
    dohertyBar = document.getElementById('dmc-doherty-bar');
    if (!dohertyBar) {
      dohertyBar = document.createElement('div');
      dohertyBar.id = 'dmc-doherty-bar';
      dohertyBar.className = 'dmc-doherty-bar';
      dohertyBar.setAttribute('aria-hidden', 'true');
      dohertyBar.innerHTML = '<span class="dmc-doherty-bar-fill"></span>';
      document.body.appendChild(dohertyBar);
    }
    return dohertyBar;
  }

  function beginActivity() {
    activityCount += 1;
    clearTimeout(activityHideTimer);
    if (activityCount === 1 && !activityShowTimer) {
      // Wait 120ms so ultra-fast responses never flicker, while anything longer
      // shows continuous progress well before the 400ms Doherty Threshold.
      activityShowTimer = setTimeout(() => {
        activityShowTimer = null;
        if (activityCount > 0 && document.body) {
          const bar = ensureDohertyBar();
          bar.classList.remove('is-done');
          bar.classList.add('is-active');
        }
      }, 120);
    }
  }

  function endActivity() {
    activityCount = Math.max(0, activityCount - 1);
    if (activityCount > 0) return;
    clearTimeout(activityShowTimer);
    activityShowTimer = null;
    if (!dohertyBar || !dohertyBar.classList.contains('is-active')) return;
    dohertyBar.classList.add('is-done');
    activityHideTimer = setTimeout(() => {
      if (dohertyBar) {
        dohertyBar.classList.remove('is-active', 'is-done');
      }
    }, 180);
  }

  // ─── 3. Soul Pulse Confirmation & Floating Tactile Pill ─────────────────
  const TONE_COLORS = {
    success: { border: '#10b981', glow: 'rgba(16, 185, 129, 0.36)', icon: 'bx-check' },
    danger:  { border: '#e54b2b', glow: 'rgba(229, 75, 43, 0.36)', icon: 'bx-trash' },
    brand:   { border: '#e54b2b', glow: 'rgba(229, 75, 43, 0.34)', icon: 'bx-check-double' },
    info:    { border: '#2563eb', glow: 'rgba(37, 99, 235, 0.34)', icon: 'bx-sparkles' }
  };

  let activeToast = null;
  let toastTimer = null;

  function showSoulToast(message, tone = 'success') {
    if (!message || !document.body) return;
    clearTimeout(toastTimer);
    if (activeToast && activeToast.isConnected) {
      activeToast.remove();
    }
    const palette = TONE_COLORS[tone] || TONE_COLORS.success;
    const toast = document.createElement('div');
    toast.id = 'dmc-soul-toast';
    toast.className = `dmc-soul-toast tone-${tone}`;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');

    const mark = document.createElement('span');
    mark.className = 'dmc-soul-toast-mark';
    mark.setAttribute('aria-hidden', 'true');
    const icon = document.createElement('i');
    icon.className = `bx ${palette.icon}`;
    mark.appendChild(icon);

    const text = document.createElement('span');
    text.textContent = String(message);

    toast.appendChild(mark);
    toast.appendChild(text);
    document.body.appendChild(toast);
    activeToast = toast;

    toastTimer = setTimeout(() => {
      if (activeToast !== toast) return;
      toast.classList.add('is-leaving');
      setTimeout(() => {
        if (toast.isConnected) toast.remove();
        if (activeToast === toast) activeToast = null;
      }, 190);
    }, 2600);
  }

  function resolveElement(target) {
    if (!target) return null;
    if (typeof target === 'string') return document.querySelector(target);
    if (target.nodeType === 1) return target;
    return null;
  }

  function emitSoulRing(el, tone = 'success') {
    if (!el || prefersReducedMotion() || !document.body) return;
    const rect = el.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return;
    const palette = TONE_COLORS[tone] || TONE_COLORS.success;
    const style = window.getComputedStyle(el);
    const ring = document.createElement('span');
    ring.className = 'ui-soul-ring';
    ring.setAttribute('aria-hidden', 'true');
    ring.style.left = `${rect.left}px`;
    ring.style.top = `${rect.top}px`;
    ring.style.width = `${rect.width}px`;
    ring.style.height = `${rect.height}px`;
    ring.style.borderRadius = style.borderRadius || '10px';
    ring.style.setProperty('--soul-color', palette.border);
    ring.style.setProperty('--soul-glow', palette.glow);
    document.body.appendChild(ring);
    const cleanup = () => { if (ring.isConnected) ring.remove(); };
    ring.addEventListener('animationend', cleanup, { once: true });
    setTimeout(cleanup, 600);
  }

  function pulseConfirm(target, options = {}) {
    const { tone = 'success', message = '', haptic = true } = options;
    const el = resolveElement(target) || document.activeElement;

    if (el && el.nodeType === 1 && !prefersReducedMotion()) {
      el.classList.remove('ui-confirm-detent');
      // Force reflow so rapid confirmations replay crisply
      void el.offsetWidth;
      el.classList.add('ui-confirm-detent');
      setTimeout(() => el.classList.remove('ui-confirm-detent'), 320);
      emitSoulRing(el, tone);
    }

    if (haptic && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(tone === 'danger' ? [12, 24, 12] : 10);
      } catch (_) { }
    }

    if (message) {
      showSoulToast(message, tone);
    }
  }

  function highlightUpdated(target) {
    const el = resolveElement(target);
    if (!el || prefersReducedMotion()) return;
    el.classList.remove('ui-soul-highlight');
    void el.offsetWidth;
    el.classList.add('ui-soul-highlight');
    setTimeout(() => el.classList.remove('ui-soul-highlight'), 760);
  }

  // Subtle pointer-origin bloom for tactile physical feedback on clicks/taps
  function setupTactilePresses() {
    document.addEventListener('touchstart', () => {}, { passive: true });
    document.addEventListener('pointerdown', (event) => {
      if (prefersReducedMotion()) return;
      if (event.button && event.button !== 0) return;
      const target = event.target?.closest?.(
        '.btn, .adm-btn, .opt, .tab, .filter-pill, .date-pill, .followup-submit, .review-cta'
      );
      if (!target || target.disabled) return;
      const rect = target.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const size = Math.max(rect.width, rect.height) * 1.45;
      const bloom = document.createElement('span');
      bloom.className = 'ui-touch-bloom';
      bloom.setAttribute('aria-hidden', 'true');
      bloom.style.width = `${size}px`;
      bloom.style.height = `${size}px`;
      bloom.style.left = `${event.clientX - rect.left}px`;
      bloom.style.top = `${event.clientY - rect.top}px`;
      target.appendChild(bloom);
      const cleanup = () => { if (bloom.isConnected) bloom.remove(); };
      bloom.addEventListener('animationend', cleanup, { once: true });
      setTimeout(cleanup, 380);
    }, { passive: true });
  }

  // ─── 4. Dynamic Scroll-Edge Feather Masks ───────────────────────────────
  const SCROLL_MASK_SELECTOR = [
    '.fbd-body',
    '.chart-dialog-records',
    '.pm-modal-body',
    '.action-dialog-details',
    '.account-approval-dialog',
    '.table-wrap',
    '.pres-stage',
    '[data-scroll-mask-auto]'
  ].join(', ');

  const maskBoundNodes = new WeakSet();
  const maskResizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver((entries) => {
        for (const entry of entries) {
          updateScrollMask(entry.target);
        }
      })
    : null;

  function updateScrollMask(el) {
    if (!el || !el.isConnected) return;

    // Vertical fade mask
    const canScrollY = el.scrollHeight > el.clientHeight + 4;
    if (canScrollY) {
      const atTop = el.scrollTop <= 3;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 3;
      const maskY = !atTop && !atBottom ? 'both' : !atTop ? 'top' : !atBottom ? 'bottom' : 'none';
      if (maskY === 'none') el.removeAttribute('data-scroll-mask');
      else if (el.getAttribute('data-scroll-mask') !== maskY) el.setAttribute('data-scroll-mask', maskY);
    } else if (el.hasAttribute('data-scroll-mask')) {
      el.removeAttribute('data-scroll-mask');
    }

    // Horizontal fade mask (tables & horizontal strips)
    const canScrollX = el.scrollWidth > el.clientWidth + 4;
    if (canScrollX && !canScrollY) {
      const atLeft = el.scrollLeft <= 3;
      const atRight = el.scrollLeft + el.clientWidth >= el.scrollWidth - 3;
      const maskX = !atLeft && !atRight ? 'both' : !atLeft ? 'left' : !atRight ? 'right' : 'none';
      if (maskX === 'none') el.removeAttribute('data-scroll-mask-x');
      else if (el.getAttribute('data-scroll-mask-x') !== maskX) el.setAttribute('data-scroll-mask-x', maskX);
    } else if (el.hasAttribute('data-scroll-mask-x')) {
      el.removeAttribute('data-scroll-mask-x');
    }
  }

  function bindScrollMask(el) {
    if (!el || maskBoundNodes.has(el)) {
      if (el) updateScrollMask(el);
      return;
    }
    maskBoundNodes.add(el);
    let rafPending = false;
    el.addEventListener('scroll', () => {
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(() => {
        rafPending = false;
        updateScrollMask(el);
      });
    }, { passive: true });
    if (maskResizeObserver) maskResizeObserver.observe(el);
    requestAnimationFrame(() => updateScrollMask(el));
  }

  function refreshScrollMasks(root = document) {
    if (!root || !root.querySelectorAll) return;
    if (root.matches?.(SCROLL_MASK_SELECTOR)) bindScrollMask(root);
    root.querySelectorAll(SCROLL_MASK_SELECTOR).forEach(bindScrollMask);
  }

  // ─── 5. Rubber-Band Overscroll Past the Edge on Scrollables ─────────────
  const RUBBER_BAND_SELECTOR = [
    '.fbd-body',
    '.chart-dialog-records',
    '.pm-modal-body',
    '.action-dialog-details',
    '.table-wrap',
    '.pres-stage',
    '[data-rubber-band]'
  ].join(', ');

  const rbBoundNodes = new WeakSet();

  // Classic non-linear rubber-band asymptote: f(x) = sign(x) * M * (1 - 1 / (1 + |x| / R))
  function rubberDamp(delta, maxPull, resistance) {
    if (!delta) return 0;
    const abs = Math.abs(delta);
    return Math.sign(delta) * maxPull * (1 - 1 / (1 + abs / resistance));
  }

  function getMovableChildren(el) {
    const kids = [];
    for (let idx = 0; idx < el.children.length; idx += 1) {
      const child = el.children[idx];
      if (!child || child.nodeType !== 1) continue;
      kids.push(child);
    }
    return kids;
  }

  function bindRubberBand(el) {
    if (!el || rbBoundNodes.has(el)) return;
    rbBoundNodes.add(el);
    el.dataset.rbBound = '1';

    let pullX = 0;
    let pullY = 0;
    let isPulling = false;
    let startX = 0;
    let startY = 0;
    let wheelTimer = null;
    let springCleanupTimer = null;

    function applyOffset(x, y, animate = false) {
      const kids = getMovableChildren(el);
      if (!kids.length) return;
      clearTimeout(springCleanupTimer);
      for (const child of kids) {
        if (animate) {
          child.classList.remove('rb-active');
          child.classList.add('rb-spring-back');
        } else {
          child.classList.remove('rb-spring-back');
          child.classList.add('rb-active');
        }
        child.style.transform = (x !== 0 || y !== 0)
          ? `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`
          : 'translate3d(0px, 0px, 0)';
      }
      if (animate && x === 0 && y === 0) {
        springCleanupTimer = setTimeout(() => {
          for (const child of kids) {
            child.classList.remove('rb-spring-back', 'rb-active');
            child.style.transform = '';
          }
        }, 360);
      }
    }

    function releaseRubber() {
      if (!isPulling && pullX === 0 && pullY === 0) return;
      isPulling = false;
      pullX = 0;
      pullY = 0;
      applyOffset(0, 0, true);
    }

    // Touch drag boundary rubber-band
    el.addEventListener('touchstart', (e) => {
      if (prefersReducedMotion() || e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      pullX = 0;
      pullY = 0;
      isPulling = false;
    }, { passive: true });

    el.addEventListener('touchmove', (e) => {
      if (prefersReducedMotion() || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      const canScrollY = el.scrollHeight > el.clientHeight + 2;
      const canScrollX = el.scrollWidth > el.clientWidth + 2;

      if (canScrollY && Math.abs(dy) >= Math.abs(dx)) {
        const atTop = el.scrollTop <= 0;
        const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
        if ((atTop && dy > 0) || (atBottom && dy < 0)) {
          isPulling = true;
          pullY = rubberDamp(dy, 46, 110);
          pullX = 0;
          applyOffset(0, pullY, false);
          return;
        }
      } else if (canScrollX && Math.abs(dx) > Math.abs(dy)) {
        const atLeft = el.scrollLeft <= 0;
        const atRight = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
        if ((atLeft && dx > 0) || (atRight && dx < 0)) {
          isPulling = true;
          pullX = rubberDamp(dx, 38, 100);
          pullY = 0;
          applyOffset(pullX, 0, false);
          return;
        }
      }

      if (isPulling) releaseRubber();
    }, { passive: true });

    el.addEventListener('touchend', releaseRubber, { passive: true });
    el.addEventListener('touchcancel', releaseRubber, { passive: true });

    // Trackpad / mouse wheel edge rubber-band (passive — never slows normal scroll!)
    el.addEventListener('wheel', (e) => {
      if (prefersReducedMotion()) return;
      const canScrollY = el.scrollHeight > el.clientHeight + 2;
      const canScrollX = el.scrollWidth > el.clientWidth + 2;
      let triggered = false;

      if (canScrollY && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
        const atTop = el.scrollTop <= 0;
        const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
        if ((atTop && e.deltaY < 0) || (atBottom && e.deltaY > 0)) {
          pullY = Math.max(-180, Math.min(180, pullY - e.deltaY * 0.45));
          applyOffset(0, rubberDamp(pullY, 26, 90), false);
          triggered = true;
        }
      } else if (canScrollX && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const atLeft = el.scrollLeft <= 0;
        const atRight = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
        if ((atLeft && e.deltaX < 0) || (atRight && e.deltaX > 0)) {
          pullX = Math.max(-160, Math.min(160, pullX - e.deltaX * 0.45));
          applyOffset(rubberDamp(pullX, 24, 90), 0, false);
          triggered = true;
        }
      }

      if (triggered) {
        isPulling = true;
        clearTimeout(wheelTimer);
        wheelTimer = setTimeout(releaseRubber, 115);
      }
    }, { passive: true });
  }

  function bindAllScrollables(root = document) {
    if (!root || !root.querySelectorAll) return;
    if (root.matches?.(RUBBER_BAND_SELECTOR)) bindRubberBand(root);
    root.querySelectorAll(RUBBER_BAND_SELECTOR).forEach(bindRubberBand);
    refreshScrollMasks(root);
  }

  // ─── 6. Modal Focus Staging, Background Recession & Focus Trap ──────────
  const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled]):not([hidden])',
    'input:not([type="hidden"]):not([disabled]):not([hidden])',
    'select:not([disabled]):not([hidden])',
    'textarea:not([disabled]):not([hidden])',
    '[tabindex]:not([tabindex="-1"]):not([disabled])'
  ].join(', ');

  const dialogTriggers = new WeakMap();
  const trappedDialogs = new WeakSet();

  function isElementVisible(el) {
    if (!el || el.hidden || el.closest?.('[hidden]')) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }

  function getFocusableInDialog(dialog) {
    return Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible);
  }

  function pickStagedFocusTarget(dialog) {
    const focusables = getFocusableInDialog(dialog);
    if (!focusables.length) return null;

    const explicit = focusables.find((el) => el.hasAttribute('autofocus'));
    if (explicit) return explicit;

    // Form modals: land straight in the first enabled input/textarea/select
    const firstField = focusables.find((el) => /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
    if (firstField && (dialog.classList.contains('premium-form-dialog') || dialog.classList.contains('action-dialog'))) {
      return firstField;
    }

    // Confirmation / notice / approval dialogs: stage focus on primary action CTA
    if (
      dialog.classList.contains('action-dialog') ||
      dialog.classList.contains('feedback-delete-dialog') ||
      dialog.classList.contains('account-approval-dialog')
    ) {
      const primary = focusables.find((el) =>
        el.classList.contains('primary') ||
        el.classList.contains('danger') ||
        el.classList.contains('btn')
      );
      if (primary) return primary;
    }

    // Detail inspection modals: stage focus cleanly on the close button or primary header action
    return focusables[0];
  }

  function syncModalBackdropStage() {
    const anyOpen = Boolean(document.querySelector('dialog[open]'));
    if (anyOpen) {
      document.documentElement.dataset.modalOpen = 'true';
    } else {
      delete document.documentElement.dataset.modalOpen;
    }
  }

  function attachDialogLifecycle(dialog) {
    if (!dialog || trappedDialogs.has(dialog)) return;
    trappedDialogs.add(dialog);

    // Strict Tab / Shift+Tab focus trap while modal is open
    dialog.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab' || !dialog.open) return;
      const focusables = getFocusableInDialog(dialog);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !dialog.contains(document.activeElement)) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        }
      } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
        event.preventDefault();
        first.focus({ preventScroll: true });
      }
    });

    // Clean focus restoration & environment return on close
    dialog.addEventListener('close', () => {
      dialog.classList.remove('is-staged');
      syncModalBackdropStage();
      const trigger = dialogTriggers.get(dialog);
      dialogTriggers.delete(dialog);
      if (trigger && trigger.isConnected && isElementVisible(trigger) && typeof trigger.focus === 'function') {
        requestAnimationFrame(() => {
          // Only restore if another modal didn't immediately take focus
          if (document.querySelector('dialog[open]')) return;
          try {
            trigger.focus({ preventScroll: true });
            if (!prefersReducedMotion()) {
              trigger.classList.remove('ui-focus-return');
              void trigger.offsetWidth;
              trigger.classList.add('ui-focus-return');
              setTimeout(() => trigger.classList.remove('ui-focus-return'), 460);
            }
          } catch (_) { }
        });
      }
    });
  }

  function stageDialogOpen(dialog) {
    if (!dialog) return;
    attachDialogLifecycle(dialog);
    syncModalBackdropStage();

    dialog.classList.remove('is-staged');
    void dialog.offsetWidth;
    dialog.classList.add('is-staged');

    requestAnimationFrame(() => {
      bindAllScrollables(dialog);
      const target = pickStagedFocusTarget(dialog);
      if (target && typeof target.focus === 'function') {
        try {
          target.focus({ preventScroll: true });
          if (!prefersReducedMotion()) {
            target.classList.remove('ui-focus-staged');
            void target.offsetWidth;
            target.classList.add('ui-focus-staged');
            setTimeout(() => target.classList.remove('ui-focus-staged'), 520);
          }
        } catch (_) { }
      }
    });
  }

  function initModalFocusStaging() {
    if (typeof HTMLDialogElement === 'undefined' || !HTMLDialogElement.prototype) return;
    const proto = HTMLDialogElement.prototype;
    if (proto.__dmcStagedHook) return;
    proto.__dmcStagedHook = true;

    const nativeShowModal = proto.showModal;
    proto.showModal = function stagedShowModal(...args) {
      if (document.activeElement && document.activeElement !== document.body && !this.contains(document.activeElement)) {
        dialogTriggers.set(this, document.activeElement);
      }
      const res = nativeShowModal.apply(this, args);
      stageDialogOpen(this);
      return res;
    };

    document.querySelectorAll('dialog').forEach(attachDialogLifecycle);
  }

  // ─── 7. Directional Mask-Wipe Scroll Reveals & Brand Videos ─────────────
  const REVEAL_SELECTOR = '.card, .cohort-card, .export-card, .user-management';
  let observer = null;
  const observedNodes = new WeakSet();

  function initObserver() {
    if (prefersReducedMotion() || !('IntersectionObserver' in window)) return null;
    return new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      }
    }, {
      root: null,
      rootMargin: '0px 0px -30px 0px',
      threshold: 0.06
    });
  }

  function enhanceElements(container = document) {
    if (!observer || prefersReducedMotion()) return;
    const elements = container.querySelectorAll(REVEAL_SELECTOR);
    let staggerIndex = 0;

    elements.forEach((el) => {
      if (observedNodes.has(el)) return;
      observedNodes.add(el);
      if (el.classList.contains('adm-header')) return;

      el.classList.add('reveal');
      if (staggerIndex < 5) {
        // Capped at 5 * 24ms = 120ms stagger so entire screen settles well within Doherty threshold
        el.style.setProperty('--reveal-delay', `${staggerIndex * 24}ms`);
        staggerIndex += 1;
      }

      const rect = el.getBoundingClientRect();
      if (rect.top >= 0 && rect.top <= (window.innerHeight || document.documentElement.clientHeight)) {
        requestAnimationFrame(() => el.classList.add('is-visible'));
      } else {
        observer.observe(el);
      }
    });
  }

  function initBrandVideos(container = document) {
    const videos = container.querySelectorAll('.brand-reveal-video');
    videos.forEach((video) => {
      if (video.dataset.initDone) return;
      video.dataset.initDone = '1';

      const stage = video.closest('.brand-reveal-stage');
      video.muted = true;
      video.defaultMuted = true;
      video.setAttribute('muted', '');
      video.setAttribute('playsinline', '');
      video.setAttribute('webkit-playsinline', '');

      const onPlaying = () => { if (stage) stage.classList.add('video-playing'); };
      const onEnded = () => {
        if (stage) stage.classList.remove('video-playing');
        video.style.display = 'none';
      };
      const onError = () => {
        if (stage) stage.classList.remove('video-playing');
        video.style.display = 'none';
      };

      video.addEventListener('playing', onPlaying, { once: true });
      video.addEventListener('ended', onEnded);
      video.addEventListener('error', onError);

      const p = video.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          if (stage) stage.classList.remove('video-playing');
          video.style.display = 'none';
        });
      }
    });
  }

  function setupMutationObserver() {
    if (!('MutationObserver' in window)) return;
    const targets = [document.getElementById('app'), ...document.querySelectorAll('dialog')].filter(Boolean);
    if (!targets.length) return;

    let scheduled = false;
    const mutObserver = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        const app = document.getElementById('app');
        if (app) {
          enhanceElements(app);
          initBrandVideos(app);
          bindAllScrollables(app);
        }
        document.querySelectorAll('dialog[open]').forEach((dlg) => {
          attachDialogLifecycle(dlg);
          bindAllScrollables(dlg);
        });
      });
    });

    targets.forEach((t) => mutObserver.observe(t, { childList: true, subtree: true }));
  }

  // Expose cohesive public API for script.js & auth-pages.js
  window.dmcUI = {
    pulseConfirm,
    highlightUpdated,
    toast: showSoulToast,
    beginActivity,
    endActivity,
    refreshScrollMasks,
    bindAllScrollables,
    stageDialogOpen
  };

  function init() {
    initFallbackNetworkStatus();
    initModalFocusStaging();
    setupTactilePresses();

    if (!prefersReducedMotion()) {
      document.documentElement.classList.add('reveal-ready');
      observer = initObserver();
      enhanceElements(document);
    }

    initBrandVideos(document);
    bindAllScrollables(document);
    setupMutationObserver();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
