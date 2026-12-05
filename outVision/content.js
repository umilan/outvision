// outVision – content script. Reports clicks and finished scrolls to the
// background worker while recording is on, and answers "measure" requests
// (scroll position + fixed areas) used to stitch screenshots. Never blocks the page.
(() => {
  // After the extension is reloaded, the old copy of this script is dead but its
  // flag remains: only skip injection if the existing copy is still connected.
  if (window.__outVisionAlive && window.__outVisionAlive()) return;
  window.__outVisionAlive = () => { try { return !!chrome.runtime.id; } catch (e) { return false; } };

  let on = false;
  chrome.storage.local.get('rec').then((r) => {
    on = !!(r.rec && r.rec.on);
    if (on) { send('hello'); guide.refresh(); } // fresh page during a recording: get coverage
  }).catch(() => {});
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && c.rec) on = !!(c.rec.newValue && c.rec.newValue.on);
  });

  function send(proto, data = {}) {
    if (!on) return;
    try {
      chrome.runtime.sendMessage({
        proto, vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio, ...data,
      }).catch(() => {});
    } catch (e) { /* extension reloaded – ignore */ }
  }

  // ---- clicks ----
  const INTERACTIVE = 'a,button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],' +
    '[role=menuitem],[role=checkbox],[role=radio],[role=option],[role=switch],[onclick],[tabindex]';

  // ---- dropdowns / popovers ----
  // Snapshot visible popup-like elements at pointerdown; whatever new one is
  // visible shortly after the click is the dropdown that click opened.
  const POPUP_SEL = [
    '[role=listbox]', '[role=menu]', '[role=dialog]', '[role=tooltip]', '[role=tree]', '[role=grid]',
    '[aria-modal=true]', '[data-radix-popper-content-wrapper]', '[data-popper-placement]', '[data-floating-ui-portal] > *',
    '.dropdown-menu', '.dropdown-content', '.popover', '.MuiPopover-paper', '.MuiMenu-paper', '.MuiAutocomplete-popper',
    '.ant-dropdown', '.ant-select-dropdown', '.ant-picker-dropdown', '.select2-dropdown', '.choices__list--dropdown',
  ].join(',');
  function isShown(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0.05;
  }
  function popupCandidates(trigger) {
    const set = new Set();
    try { document.querySelectorAll(POPUP_SEL).forEach((el) => { if (isShown(el)) set.add(el); }); } catch (e) {}
    // Portals: small absolutely/fixed positioned children of <body>.
    for (const el of document.body ? document.body.children : []) {
      const p = getComputedStyle(el).position;
      if ((p === 'absolute' || p === 'fixed') && isShown(el)) set.add(el);
    }
    // The element a trigger says it controls.
    const ctl = trigger && trigger.closest && trigger.closest('[aria-controls],[aria-owns]');
    if (ctl) for (const id of (ctl.getAttribute('aria-controls') || ctl.getAttribute('aria-owns') || '').split(/\s+/)) {
      const el = id && document.getElementById(id);
      if (el && isShown(el)) set.add(el);
    }
    return set;
  }
  let popupsBefore = new Set();

  addEventListener('pointerdown', (e) => {
    if (e.button === 0 && e.isPrimary) {
      send('pre');
      if (on) try { popupsBefore = popupCandidates(e.target); } catch (err) { popupsBefore = new Set(); }
    }
  }, true);

  // ---- carousels / sliders ----
  const CAROUSEL_SEL = [
    '[aria-roledescription=carousel]', '[aria-roledescription=slider]', '.swiper', '.swiper-container', '.slick-slider',
    '.carousel', '.splide', '.glide', '.flickity-enabled', '.owl-carousel', '.keen-slider', '.embla', '.tns-outer',
    '[class*="carousel" i]', '[class*="slider" i]', '[class*="slideshow" i]',
  ].join(',');
  // The carousel a clicked arrow/dot belongs to: a known carousel element, or the
  // nearest ancestor that clips wider content horizontally.
  function findCarousel(el) {
    const vw = innerWidth, vh = innerHeight;
    const ok = (c) => {
      const r = c.getBoundingClientRect();
      return r.width >= 160 && r.height >= 60 && r.height <= vh * 0.95 && r.width * r.height <= vw * vh * 0.85;
    };
    let known = null;
    try { known = el.closest(CAROUSEL_SEL); } catch (e) {}
    // Prefer the outermost matching carousel wrapper that still fits the size limits.
    while (known && known.parentElement) {
      let up = null;
      try { up = known.parentElement.closest(CAROUSEL_SEL); } catch (e) {}
      if (!up || !ok(up)) break;
      known = up;
    }
    if (known && ok(known)) return known;
    for (let c = el.parentElement, i = 0; c && c !== document.body && i < 10; c = c.parentElement, i++) {
      const ox = getComputedStyle(c).overflowX;
      if (ox !== 'visible' && c.scrollWidth > c.clientWidth + 20 && ok(c)) return c;
    }
    return null;
  }

  function watchForPopup(trigger) {
    const before = popupsBefore;
    const urlBefore = location.href;
    // A carousel arrow/dot (not a link to another page) changes only that region.
    const link = trigger.closest('a[href]');
    const navLink = link && !/^#|^javascript:/i.test(link.getAttribute('href') || '');
    const carousel = navLink ? null : findCarousel(trigger);
    setTimeout(() => {
      if (!on || !document.contains(trigger)) return;
      const vw = innerWidth, vh = innerHeight;
      let box = null, fixed = false;
      for (const el of popupCandidates(trigger)) {
        if (before.has(el)) continue;
        if ([...before].some((b) => b.contains(el))) continue; // re-render inside an open popup
        const r = el.getBoundingClientRect();
        const area = r.width * r.height;
        if (area < vw * vh * 0.0015 || area > vw * vh * 0.6) continue;
        box = box ? {
          l: Math.min(box.l, r.left), t: Math.min(box.t, r.top), r: Math.max(box.r, r.right), b: Math.max(box.b, r.bottom),
        } : { l: r.left, t: r.top, r: r.right, b: r.bottom };
        fixed = fixed || !!fixedOf(el);
      }
      if (!box) {
        // No dropdown: was it a carousel step?
        if (carousel && carousel.isConnected && location.href === urlBefore) {
          const cr = carousel.getBoundingClientRect();
          const l = Math.max(0, cr.left), t = Math.max(0, cr.top), r = Math.min(vw, cr.right), b = Math.min(vh, cr.bottom);
          if (r - l >= 40 && b - t >= 40) send('region', { rect: { x: l, y: t, w: r - l, h: b - t }, fixed: !!fixedOf(carousel) });
        }
        return;
      }
      const l = Math.max(0, box.l), t = Math.max(0, box.t), r = Math.min(vw, box.r), b = Math.min(vh, box.b);
      if (r - l < 8 || b - t < 8) return;
      send('popup', { rect: { x: l, y: t, w: r - l, h: b - t }, fixed });
    }, 450); // after most open animations / slide transitions
  }

  // ---- native <select> ----
  // Chrome draws the open list outside the page, so screenshots can't see it:
  // record the options instead and the prototype redraws the menu.
  let lastPick = 0;
  const isSingleSelect = (el) => el instanceof HTMLSelectElement && !el.multiple && el.size <= 1;
  addEventListener('change', (e) => {
    const el = e.target;
    if (!isSingleSelect(el)) return;
    lastPick = Date.now();
    send('pick', { index: el.selectedIndex, label: (el.options[el.selectedIndex] || {}).text || '' });
  }, true);

  addEventListener('click', (e) => {
    const target = (e.composedPath && e.composedPath()[0]) || e.target;
    const sel = target instanceof Element && target.closest('select');
    if (sel && isSingleSelect(sel)) {
      if (Date.now() - lastPick < 400) return; // click that closed the list after choosing
      const r = sel.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
      const cs = getComputedStyle(sel);
      send('click', {
        rect: { x: Math.max(0, r.left) / vw, y: Math.max(0, r.top) / vh, w: Math.min(r.width, vw) / vw, h: Math.min(r.height, vh) / vh },
        label: sel.getAttribute('aria-label') || sel.name || 'select',
        select: {
          rect: { x: r.left, y: r.top, w: r.width, h: r.height },
          fontSize: parseFloat(cs.fontSize) || 14,
          options: [...sel.options].slice(0, 200).map((o) => ({ t: o.text, sel: o.selected, dis: o.disabled })),
        },
      });
      return;
    }
    let el = target instanceof Element ? (target.closest(INTERACTIVE) || target) : null;
    if (on && el) watchForPopup(el);
    const vw = innerWidth, vh = innerHeight;
    let r = el ? el.getBoundingClientRect() : null;
    const x = e.clientX, y = e.clientY;
    const tooBig = r && r.width * r.height > vw * vh * 0.2;
    const tooSmall = r && (r.width < 6 || r.height < 6);
    const keyboard = e.detail === 0 && x === 0 && y === 0;
    if (!r || ((tooBig || tooSmall) && !keyboard)) r = { left: x - 24, top: y - 24, width: 48, height: 48 };
    const left = Math.max(0, r.left), top = Math.max(0, r.top);
    const right = Math.min(vw, r.left + r.width), bottom = Math.min(vh, r.top + r.height);
    if (right <= left || bottom <= top) return;
    let label = el ? (el.getAttribute('aria-label') || el.innerText || el.value || el.alt || '').trim().slice(0, 80) : '';
    if (el instanceof HTMLInputElement && el.type === 'range') {
      label = `${el.getAttribute('aria-label') || el.name || 'Slider'}: ${el.value}`; // e.g. "Price: 40"
    }
    send('click', {
      rect: { x: left / vw, y: top / vh, w: (right - left) / vw, h: (bottom - top) / vh },
      label,
    });
  }, true);

  // ---- the page's main scroller ----
  // Usually the document, but many web apps keep the document fixed and scroll
  // a big inner element instead. Such an element is treated as "the page".
  const docEl = () => document.scrollingElement || document.documentElement;
  const canScroll = (el) => {
    if (el === docEl()) return el.scrollHeight > el.clientHeight + 1;
    const oy = getComputedStyle(el).overflowY;
    return (oy === 'auto' || oy === 'scroll' || oy === 'overlay') && el.scrollHeight > el.clientHeight + 1;
  };
  const isLarge = (el) => {
    const r = el.getBoundingClientRect();
    return r.width >= innerWidth * 0.45 && r.height >= innerHeight * 0.5;
  };
  let primary = null;
  function mainScroller() {
    if (primary && primary.isConnected && canScroll(primary)) return primary;
    if (canScroll(docEl())) return (primary = docEl());
    // Walk up from the middle of the viewport to the first large scrollable element.
    for (let el = document.elementFromPoint(innerWidth / 2, innerHeight / 2); el; el = el.parentElement) {
      if (el !== document.body && el !== document.documentElement && canScroll(el) && isLarge(el)) return (primary = el);
    }
    return docEl();
  }

  // ---- scrolling ----
  // Remember each scroller's position at the last capture; when scrolling
  // stops, report the direction if it moved far enough.
  const committed = new WeakMap(), committedX = new WeakMap();
  committed.set(docEl(), docEl().scrollTop);
  let active = null, timer = null;

  addEventListener('scroll', (e) => {
    if (!on) return;
    const el = e.target === document ? docEl() : e.target;
    if (!(el instanceof Element)) return;
    if (!committed.has(el)) committed.set(el, el.scrollTop); // first sighting
    if (!committedX.has(el)) committedX.set(el, el.scrollLeft);
    active = el;
    clearTimeout(timer);
    timer = setTimeout(() => {
      // Horizontal scroll inside the page (swipe carousels, scroll-snap rows).
      const fromX = committedX.get(active), toX = active.scrollLeft;
      if (active !== docEl() && Math.abs(toX - fromX) >= 40) {
        committedX.set(active, toX);
        const r = active.getBoundingClientRect(), vw = innerWidth, vh = innerHeight;
        const l = Math.max(0, r.left), t = Math.max(0, r.top), rr = Math.min(vw, r.right), b = Math.min(vh, r.bottom);
        if (rr - l >= 40 && b - t >= 40) {
          send('hswipe', { dir: toX > fromX ? 'right' : 'left', rect: { x: l, y: t, w: rr - l, h: b - t }, fixed: !!fixedOf(active) });
        }
        committed.set(active, active.scrollTop);
        return;
      }
      const from = committed.get(active), to = active.scrollTop;
      // The document or a large inner scroller is "the page": stitched, so small moves count.
      const doc = active === docEl() || isLarge(active);
      if (doc) primary = active;
      const minMove = doc ? 40 : Math.min(120, innerHeight * 0.15);
      if (Math.abs(to - from) < minMove) return;
      committed.set(active, to);
      send('scroll', { dir: to > from ? 'down' : 'up', doc });
    }, 300);
  }, true);

  // ---- measurements for stitching ----
  // Fixed/sticky bars glued to the top and bottom of the viewport (headers, cookie
  // bars, bottom navs). They're cropped out of stitched slices and shown pinned.
  function fixedOf(el) {
    for (let e = el; e && e !== document.documentElement && e !== document.body; e = e.parentElement) {
      const p = getComputedStyle(e).position;
      if (p === 'fixed' || p === 'sticky') return e;
    }
    return null;
  }
  function fixedBands() {
    const vw = innerWidth, vh = innerHeight;
    let top = 0, bottom = 0;
    for (const x of [vw * 0.1, vw * 0.5, vw * 0.9]) {
      const t = document.elementFromPoint(x, 2), tf = t && fixedOf(t);
      if (tf) {
        const r = tf.getBoundingClientRect();
        if (r.top <= 2 && r.height < vh * 0.35) top = Math.max(top, r.bottom);
      }
      const b = document.elementFromPoint(x, vh - 2), bf = b && fixedOf(b);
      if (bf) {
        const r = bf.getBoundingClientRect();
        if (r.bottom >= vh - 2 && r.height < vh * 0.35) bottom = Math.max(bottom, vh - r.top);
      }
    }
    return { top, bottom };
  }

  function measureNow() {
    const vw = innerWidth, vh = innerHeight;
    const sc = mainScroller();
    const bands = fixedBands();
    let ft = bands.top, fb = bands.bottom, fl = 0, fr = 0;
    if (sc === docEl()) {
      fr = Math.max(0, vw - document.documentElement.clientWidth); // page scrollbar
    } else {
      // Everything outside the inner scroller stays put (app header, sidebar…).
      const r = sc.getBoundingClientRect();
      ft = Math.max(ft, r.top);
      fb = Math.max(fb, vh - r.bottom);
      fl = Math.max(0, r.left);
      fr = Math.max(0, vw - r.right);
    }
    const R = (v) => Math.max(0, Math.round(v));
    const m = {
      sy: Math.round(sc.scrollTop), vw, vh, dpr: devicePixelRatio,
      docH: sc.scrollHeight, ft: R(ft), fb: R(fb), fl: R(fl), fr: R(fr),
    };
    guide.bands = { top: m.ft, bottom: m.fb };
    return m;
  }

  // ---- live guide while recording ----
  // Red stripes over what isn't captured yet, a page minimap on the right and
  // hints ("Slow down", "Hold still…"). Hidden while a screenshot is taken.
  const guide = (() => {
    let host = null, root = null, stripesEl, mapEl, pillEl;
    let cov = { ranges: [], pending: false }, hidden = false, hideTimer = null;
    let lastY = null, lastT = 0, speed = 0, scrolling = false, stopTimer = null;
    let fastUntil = 0, okUntil = 0, wasMissing = false, raf = 0;
    const g = { bands: null };

    const CSS = `
      /* Not-yet-captured parts: marching red stripes (no border, no glow) with the reason on top.
         30px tiles hold exactly two stripe periods at 135deg, so the march is seamless;
         fixed attachment + a negative delay keep re-created stripes in step. */
      .stripes > div { position:fixed; overflow:hidden; display:grid; place-items:center;
        background: repeating-linear-gradient(135deg, rgba(249,40,43,.42) 0 9.5px, rgba(249,40,43,.07) 9.5px 21.2132px) 0 0 / 30px 30px fixed;
        animation: march 1.1s linear infinite; animation-delay: var(--d1, 0ms); }
      @keyframes march { to { background-position: 30px 0; } }
      @media (prefers-reduced-motion: reduce) { .stripes > div { animation:none; } }
      .stripes .why { display:flex; flex-direction:column; align-items:center; gap:3px; text-align:center; max-width:80%;
        font:600 15px/1.25 system-ui,-apple-system,"Segoe UI",sans-serif; color:#fff; padding:10px 18px; border-radius:16px;
        background:rgba(22,22,26,.84); box-shadow:0 4px 18px rgba(0,0,0,.3); }
      .stripes .why small { font-weight:400; font-size:12.5px; color:rgba(255,255,255,.78); }
      .stripes .why.slow b { color:#ff8a8c; }
      .stripes > .small .why { flex-direction:row; gap:8px; padding:6px 14px; border-radius:999px; font-size:13px; }
      .stripes > .small .why small { font-size:12px; }
      .map { position:fixed; right:6px; top:50%; transform:translateY(-50%); width:8px; border-radius:4px; overflow:visible;
        background: repeating-linear-gradient(135deg, rgba(249,40,43,.5) 0 3px, rgba(20,20,22,.45) 3px 6px);
        box-shadow: 0 0 0 1px rgba(0,0,0,.35), 0 2px 8px rgba(0,0,0,.3); }
      .map .seg { position:absolute; left:0; right:0; background:#22c55e; }
      .map { transition:opacity .3s; }
      .map .view { position:absolute; left:-3px; right:-3px; border:1.5px solid #fff; border-radius:4px;
        box-shadow: 0 0 0 1px rgba(0,0,0,.45); }
      .pill { position:fixed; top:14px; left:50%; transform:translateX(-50%); display:flex; align-items:center; gap:8px;
        font:600 13px/1 system-ui,-apple-system,"Segoe UI",sans-serif; color:#fff; padding:8px 14px 8px 12px; border-radius:999px;
        background:rgba(22,22,26,.9); box-shadow:0 4px 18px rgba(0,0,0,.35), 0 0 0 1px rgba(255,255,255,.08);
        opacity:0; transition:opacity .15s; white-space:nowrap; }
      .pill.on { opacity:1; }
      .pill i { width:9px; height:9px; border-radius:50%; background:var(--c); box-shadow:0 0 0 3px color-mix(in srgb, var(--c) 30%, transparent); }
      .pill.slow { --c:#f9282b; } .pill.hold { --c:#f59e0b; } .pill.ok { --c:#22c55e; }
      .pill.hold i { animation:blink 1s infinite; }
      @keyframes blink { 50% { opacity:.3; } }`;

    function ensure() {
      if (host && host.isConnected) return;
      host = document.createElement('outvision-guide');
      host.style.cssText = 'all:initial; position:fixed; inset:0; z-index:2147483647; pointer-events:none;';
      root = host.attachShadow({ mode: 'open' });
      root.innerHTML = `<style>${CSS}</style><div class="stripes"></div><div class="map"></div><div class="pill"><i></i><span></span></div>`;
      stripesEl = root.querySelector('.stripes'); mapEl = root.querySelector('.map'); pillEl = root.querySelector('.pill');
      document.documentElement.append(host);
    }
    function remove() { if (host) host.remove(); host = null; }

    // Parts of [a,b] not covered by ranges.
    function gaps(a, b, ranges) {
      const out = []; let pos = a;
      for (const [s, e] of ranges.slice().sort((x, y) => x[0] - y[0])) {
        if (e <= pos) continue;
        if (s >= b) break;
        if (s > pos) out.push([pos, Math.min(s, b)]);
        pos = Math.max(pos, e);
        if (pos >= b) break;
      }
      if (pos < b) out.push([pos, b]);
      return out.filter(([s, e]) => e - s > 3);
    }

    function render() {
      raf = 0;
      if (!on) { remove(); return; }
      ensure();
      host.style.visibility = hidden ? 'hidden' : 'visible';
      if (hidden) return;
      const vh = innerHeight, sc = mainScroller(), isDoc = sc === docEl();
      const r = isDoc ? { left: 0, right: document.documentElement.clientWidth, top: 0, bottom: vh } : sc.getBoundingClientRect();
      if (!g.bands) { const b = fixedBands(); g.bands = { top: b.top, bottom: b.bottom }; }
      const sy = sc.scrollTop;
      const top = Math.max(r.top, g.bands.top), bottom = Math.min(r.bottom, vh - g.bands.bottom);
      const sameUrl = !cov.url || cov.url.split('#')[0] === location.href.split('#')[0];
      const missing = cov.pending || !sameUrl ? [[sy + top, sy + bottom]] : gaps(sy + top, sy + bottom, cov.ranges);

      // Why it's red, shown on the stripes themselves.
      const why = cov.pending || !sameUrl ? ['Capturing this page…', 'Hold still for a moment', 'hold']
        : Date.now() < fastUntil ? ['Scrolling too fast', 'Slow down – this part isn’t captured', 'slow']
        : scrolling ? ['Not captured yet', 'Pause here briefly', 'hold']
        : ['Not captured yet', 'Hold still – capturing…', 'hold'];

      // stripes over the missing parts of the viewport
      stripesEl.textContent = '';
      let missingPx = 0;
      for (const [a, b] of missing) {
        missingPx += b - a;
        const d = document.createElement('div');
        if (b - a >= 40) {
          const w = document.createElement('div');
          w.className = 'why ' + why[2];
          const t1 = document.createElement('b'), t2 = document.createElement('small');
          t1.textContent = why[0]; t2.textContent = why[1];
          w.append(t1, t2);
          d.append(w);
        }
        if (b - a < 110) d.className = 'small';
        Object.assign(d.style, { left: r.left + 'px', width: (r.right - r.left) + 'px', top: (a - sy) + 'px', height: (b - a) + 'px' });
        // Stripes are re-created on every update: start their animations mid-cycle, in step with the clock.
        const now = performance.now();
        d.style.setProperty('--d1', -(now % 1100) + 'ms');
        stripesEl.append(d);
      }
      const missingFrac = missingPx / Math.max(1, bottom - top);

      // minimap of the whole page
      const docH = sc.scrollHeight, viewH = r.bottom - r.top;
      mapEl.textContent = '';
      if (docH > viewH * 1.15) {
        const H = Math.min(vh * 0.6, 380), k = H / docH, off = isDoc ? 0 : r.top;
        mapEl.style.display = ''; mapEl.style.height = H + 'px';
        // keep clear of the page's own scrollbar
        mapEl.style.right = (isDoc ? innerWidth - document.documentElement.clientWidth : innerWidth - r.right) + 10 + 'px';
        if (!cov.pending && sameUrl) for (const [a, b] of cov.ranges) {
          const d = document.createElement('div'); d.className = 'seg';
          d.style.top = Math.max(0, (a - off) * k) + 'px'; d.style.height = Math.max(1, (b - a) * k) + 'px';
          mapEl.append(d);
        }
        // Whole page captured: nothing to do here, so let the map step back.
        // (fixed header/footer strips are never "captured" content, so leave them out)
        const lo = isDoc ? g.bands.top : Math.max(off, g.bands.top);
        const hi = off + docH - (isDoc ? g.bands.bottom : Math.max(0, g.bands.bottom - (vh - r.bottom)));
        const full = !cov.pending && sameUrl && gaps(lo, hi, cov.ranges).length === 0;
        mapEl.style.opacity = full ? '0.4' : '1';
        const v = document.createElement('div'); v.className = 'view';
        v.style.top = sy * k - 2 + 'px'; v.style.height = Math.max(6, viewH * k) + 4 + 'px';
        mapEl.append(v);
      } else mapEl.style.display = 'none';

      // hint
      const now = Date.now();
      const missingNow = missingFrac > 0.04;
      if (wasMissing && !missingNow && !cov.pending) okUntil = now + 900;
      wasMissing = missingNow || cov.pending;
      let cls = '', text = '';
      if (now < fastUntil) { cls = 'slow'; text = 'Slow down — the red parts aren’t captured'; }
      else if (cov.pending) { cls = 'hold'; text = 'Hold still — capturing…'; }
      else if (missingNow && !scrolling) { cls = 'hold'; text = 'Hold still — capturing…'; }
      else if (missingNow) { cls = 'hold'; text = 'Pause briefly to capture the red area'; }
      else if (now < okUntil) { cls = 'ok'; text = 'Captured'; }
      pillEl.className = 'pill' + (cls ? ' on ' + cls : ' ' + (pillEl.className.match(/slow|hold|ok/) || [''])[0]);
      if (text) pillEl.querySelector('span').textContent = text;
      if (now < okUntil || now < fastUntil) setTimeout(schedule, 120);
    }
    function schedule() { if (!raf) raf = requestAnimationFrame(render); }

    addEventListener('scroll', () => {
      if (!on) return;
      const sc = mainScroller(), y = sc.scrollTop, t = performance.now();
      if (lastY !== null && t > lastT) {
        const v = Math.abs(y - lastY) / (t - lastT) * 1000;
        speed = speed * 0.6 + v * 0.4;
        if (speed > innerHeight * 2.2) fastUntil = Date.now() + 700;
      }
      lastY = y; lastT = t;
      scrolling = true;
      clearTimeout(stopTimer);
      stopTimer = setTimeout(() => { scrolling = false; speed = 0; schedule(); }, 250);
      schedule();
    }, { capture: true, passive: true });
    addEventListener('resize', () => { g.bands = null; schedule(); });

    return {
      set bands(b) { g.bands = b; },
      setCoverage(c) { cov = c; schedule(); },
      hide() { hidden = true; if (host) host.style.visibility = 'hidden'; clearTimeout(hideTimer); hideTimer = setTimeout(() => { hidden = false; schedule(); }, 2000); },
      show() { hidden = false; clearTimeout(hideTimer); schedule(); },
      refresh: schedule,
    };
  })();

  // Is the region the before/after diff found a floating layer (dropdown, popover)
  // or part of the page itself (tab panel, toggle)? Looks at what's on top there.
  function probeFloating(rect) {
    const vw = innerWidth, vh = innerHeight, area = rect.w * rect.h;
    const pts = [[.5, .5], [.25, .3], [.75, .3], [.25, .7], [.75, .7]];
    let votes = 0, seen = 0;
    for (const [fx, fy] of pts) {
      const x = rect.x + rect.w * fx, y = rect.y + rect.h * fy;
      if (x < 0 || y < 0 || x >= vw || y >= vh) continue;
      let el = document.elementFromPoint(x, y);
      if (!el || el === document.documentElement || el === document.body) continue;
      seen++;
      for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
        if (n.matches && n.matches(POPUP_SEL) || n.hasAttribute && n.hasAttribute('popover')) { votes++; break; }
        const cs = getComputedStyle(n);
        if (cs.position === 'fixed' || cs.position === 'absolute') {
          // A positioned box about the size of the change (not a full-page wrapper).
          const r = n.getBoundingClientRect();
          const ix = Math.max(0, Math.min(r.right, rect.x + rect.w) - Math.max(r.left, rect.x));
          const iy = Math.max(0, Math.min(r.bottom, rect.y + rect.h) - Math.max(r.top, rect.y));
          if (r.width * r.height < vw * vh * 0.8 && ix * iy >= area * 0.3) { votes++; break; }
        }
      }
    }
    return { floating: seen ? votes / seen >= 0.5 : null };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.q) return;
    if (msg.q === 'measure') {
      // Hide the guide and wait for a repaint, so it isn't in the screenshot.
      guide.hide();
      let done = false;
      const reply = () => { if (!done) { done = true; sendResponse(measureNow()); } };
      requestAnimationFrame(() => requestAnimationFrame(reply));
      setTimeout(reply, 80);
      return true;
    }
    if (msg.q === 'show') guide.show();
    if (msg.q === 'probe') { sendResponse(probeFloating(msg.rect)); return; }
    if (msg.q === 'coverage') guide.setCoverage(msg);
  });

  // Ask for the current coverage when recording is (or becomes) active.
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && c.rec) { guide.refresh(); if (on) send('hello'); }
  });
})();
