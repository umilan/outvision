// outVision – background service worker.
// Model: a list of "screens" (viewport screenshots). Each screen belongs to a
// "page": page scrolls add more screens (slices) to the same page, which the
// player stitches into one tall scrollable page. Clicks add a hotspot linking
// to a screen on a new page.
// Overlays: a click that opens a dropdown/popover makes an overlay screen
// (kind 'overlay', cropped to the dropdown) on top of its parent screen; a click
// on a native <select> makes a 'select' overlay holding the option list; a
// carousel step (arrow/dot click or horizontal swipe) makes a 'state' overlay:
// a crop of just the carousel, which stays on the page until the next change.
//
// Storage layout (chrome.storage.local):
//   rec        – { on }            (read by content scripts)
//   state      – { recording, tabId, currentId, order[], seq, vw, vh, dpr, name }
//   s:<id>     – screen { id, page, img, url, title, w, h, sy, ft, fb, fl, fr, hotspots[], scroll{up,down},
//                          kind?, parent?, rect?, fixed?, options?, fontSize? }

importScripts('diff.js'); // outVisionDiff: before/after click comparison

const MIN_CAPTURE_GAP = 600; // captureVisibleTab is limited to ~2 calls/sec
const SETTLE_DELAY = 900;    // wait after a click before capturing the result

let chain = Promise.resolve();
const run = (fn) => (chain = chain.then(fn).catch((e) => console.warn('[outVision]', e)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastCapture = 0;
// Full (uncropped) screenshot taken right before the last click, for the before/after diff.
let lastPre = null;

const DEFAULT_STATE = { recording: false, tabId: null, currentId: null, order: [], seq: 0, pageSeq: 0, vw: 1280, vh: 800, dpr: 1, name: 'Prototype' };

async function getState() {
  const { state } = await chrome.storage.local.get('state');
  return { ...DEFAULT_STATE, ...(state || {}) };
}
const setState = (state) => chrome.storage.local.set({ state });
const getScreen = async (id) => (await chrome.storage.local.get('s:' + id))['s:' + id];
const putScreen = (sc) => chrome.storage.local.set({ ['s:' + sc.id]: sc });

// Ask the content script where the page is scrolled and how tall fixed bars are.
async function measure(tabId) {
  try { return (await chrome.tabs.sendMessage(tabId, { q: 'measure' }, { frameId: 0 })) || null; }
  catch (e) { return null; }
}

// Screenshot + scroll position. Measures before and after the shot and retries
// if the page moved in between, so stitched slices line up exactly.
async function capture(tabId) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || !tab.active) return null;
    const wait = lastCapture + MIN_CAPTURE_GAP - Date.now();
    if (wait > 0) await sleep(wait);
    const m1 = await measure(tabId);
    let img;
    try {
      img = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 82 });
    } catch (e) {
      console.warn('[outVision] capture failed', e);
      return null;
    } finally {
      lastCapture = Date.now();
    }
    const m2 = await measure(tabId);
    chrome.tabs.sendMessage(tabId, { q: 'show' }, { frameId: 0 }).catch(() => {});
    if (m1 && m2 && (m1.sy !== m2.sy || m1.vw !== m2.vw || m1.vh !== m2.vh)) continue; // still moving
    return { img, url: tab.url, title: tab.title, m: m2 || m1 };
  }
  return null;
}

function newScreen(st, cap, page) {
  const id = ++st.seq;
  st.order.push(id);
  st.currentId = id;
  if (page == null) page = st.pageSeq = (st.pageSeq || 0) + 1;
  const sc = {
    id, page, img: null, url: '', title: '',
    w: st.vw, h: st.vh, dpr: st.dpr, sy: 0, ft: 0, fb: 0, fl: 0, fr: 0,
    hotspots: [], scroll: {}, t: Date.now(),
  };
  if (cap) fill(sc, cap, st);
  return sc;
}

function fill(sc, cap, st) {
  sc.img = cap.img; sc.url = cap.url; sc.title = cap.title;
  const m = cap.m;
  if (m) { st.vw = m.vw; st.vh = m.vh; st.dpr = m.dpr; }
  sc.w = st.vw; sc.h = st.vh; sc.dpr = st.dpr;
  sc.sy = m ? m.sy : 0; sc.ft = m ? m.ft : 0; sc.fb = m ? m.fb : 0; sc.docH = m ? m.docH : 0;
  sc.fl = m ? m.fl || 0 : 0; sc.fr = m ? m.fr || 0 : 0;
}

// Crop a viewport screenshot to rect (CSS px of a vw-wide viewport).
async function crop(dataUrl, rect, vw) {
  const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const k = bmp.width / vw;
  const sx = Math.max(0, Math.round(rect.x * k)), sy = Math.max(0, Math.round(rect.y * k));
  const sw = Math.min(bmp.width - sx, Math.round(rect.w * k)), sh = Math.min(bmp.height - sy, Math.round(rect.h * k));
  const c = new OffscreenCanvas(Math.max(1, sw), Math.max(1, sh));
  c.getContext('2d').drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
  const buf = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return 'data:image/jpeg;base64,' + btoa(bin);
}

// fill() plus cropping for dropdown overlays.
async function applyCapture(sc, cap, st) {
  fill(sc, cap, st);
  if ((sc.kind === 'overlay' || sc.kind === 'state') && sc.rect) sc.img = await crop(cap.img, sc.rect, sc.w);
}

// Padding around a detected dropdown, so its shadow is included.
function padRect(r, vw, vh, pad = 12) {
  const x = Math.max(0, r.x - pad), y = Math.max(0, r.y - pad);
  return { x, y, w: Math.min(vw, r.x + r.w + pad) - x, h: Math.min(vh, r.y + r.h + pad) - y };
}

// While a native select list is "open", any other event means it was closed:
// continue from the screen underneath.
async function leaveSelect(st, cur) {
  if (!cur || cur.kind !== 'select') return cur;
  const parent = await getScreen(cur.parent);
  if (parent) st.currentId = parent.id;
  return parent || cur;
}

// Same document, ignoring #hash (many sites update it while you scroll).
const sameDoc = (a, b) => (a || '').split('#')[0] === (b || '').split('#')[0];

// Content rows of the page a slice shows (fixed bars excluded).
const band = (s) => [s.sy + s.ft, s.sy + s.h - s.fb];
function covered([a, b], ranges) {
  let pos = a;
  for (const [s, e] of ranges.slice().sort((x, y) => x[0] - y[0])) if (s <= pos + 1 && e > pos) pos = e;
  return pos >= b - 1;
}

// mode: 'rec' | 'paused' | false
async function updateBadge(mode) {
  await chrome.action.setBadgeText({ text: mode === 'rec' ? 'REC' : mode === 'paused' ? '❚❚' : '' });
  if (mode) await chrome.action.setBadgeBackgroundColor({ color: mode === 'rec' ? '#f9282b' : '#f59e0b' });
}

// Open the review page (or focus it if it's already open).
async function openReview() {
  const url = chrome.runtime.getURL('editor.html');
  const [tab] = await chrome.tabs.query({ url });
  if (tab) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else await chrome.tabs.create({ url });
}

// ---------- live recording guide ----------
// Tell the page which parts of it are already captured (in "sy + viewport y"
// coordinates), so the content script can stripe what's missing.
async function pushCoverage(st) {
  if (!st.recording || st.paused || !st.currentId) return;
  let cur = await getScreen(st.currentId);
  if (!cur) return;
  if (cur.kind) cur = (await getScreen(cur.parent)) || cur; // dropdown open: show its page
  const ranges = [];
  const i0 = st.order.indexOf(cur.id);
  // A page's slices are contiguous in the order list (overlays may sit between them).
  for (const dir of [-1, 1]) {
    for (let i = dir < 0 ? i0 : i0 + 1; i >= 0 && i < st.order.length; i += dir) {
      const s = await getScreen(st.order[i]);
      if (!s) continue;
      if (s.kind) continue;
      if (s.page !== cur.page) break;
      if (s.img) ranges.push([s.sy + s.ft, s.sy + s.h - s.fb]);
    }
  }
  const msg = { q: 'coverage', pending: !cur.img, ranges, url: cur.url };
  chrome.tabs.sendMessage(st.tabId, msg, { frameId: 0 }).catch(() => {});
}

// ---------- commands ----------

async function start() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  } catch (e) { /* chrome:// pages etc. */ }
  const st = await getState();
  const resuming = st.recording && st.paused;
  st.recording = true;
  st.paused = false;
  st.tabId = tab.id;
  await chrome.storage.local.set({ rec: { on: true } });
  await updateBadge('rec');
  const cap = await capture(tab.id);
  const cur = resuming && st.currentId && (await getScreen(st.currentId));
  if (cap && cur && !cur.kind && cur.img && sameDoc(cur.url, cap.url)) {
    // Resume on the same page: refresh the current screen instead of adding one.
    await applyCapture(cur, cap, st);
    await putScreen(cur);
  } else {
    await putScreen(newScreen(st, cap));
  }
  await setState(st);
  await pushCoverage(st);
}

// Pause: stop capturing but keep the session open, so Resume continues the flow.
async function pause() {
  const st = await getState();
  if (!st.recording) return;
  st.paused = true;
  await setState(st);
  await chrome.storage.local.set({ rec: { on: false } });
  await updateBadge('paused');
}

async function stop() {
  const st = await getState();
  st.recording = false;
  st.paused = false;
  // drop a trailing screen that never got an image
  if (st.currentId) {
    const sc = await getScreen(st.currentId);
    if (sc && !sc.img && sc.kind !== 'select') await removeScreen(st, sc.id);
  }
  await setState(st);
  await chrome.storage.local.set({ rec: { on: false } });
  await updateBadge(false);
}

// Discard: stop recording, delete every captured screen and reset everything
// (name included) to defaults. Unlike Stop, it doesn't open the review page.
async function discard() {
  const all = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(all).filter((k) => k.startsWith('s:')));
  await setState({ ...DEFAULT_STATE });
  await chrome.storage.local.set({ rec: { on: false } });
  await updateBadge(false);
}

async function clearAll() {
  const st = await getState();
  await chrome.storage.local.remove(st.order.map((id) => 's:' + id));
  await setState({ ...DEFAULT_STATE, name: st.name, recording: st.recording, paused: st.paused, tabId: st.tabId });
}

// Remove a screen; links pointing at it are redirected to the following screen.
async function removeScreen(st, id) {
  const idx = st.order.indexOf(id);
  if (idx < 0) return;
  const successor = st.order[idx + 1] ?? null;
  st.order.splice(idx, 1);
  await chrome.storage.local.remove('s:' + id);
  for (const sid of st.order) {
    const sc = await getScreen(sid);
    if (!sc) continue;
    let changed = false;
    sc.hotspots = sc.hotspots.filter((h) => {
      if (h.target !== id) return true;
      changed = true;
      if (successor && successor !== sid) { h.target = successor; return true; }
      return false;
    });
    for (const dir of Object.keys(sc.scroll || {})) {
      if (sc.scroll[dir] === id) {
        changed = true;
        if (successor && successor !== sid) sc.scroll[dir] = successor; else delete sc.scroll[dir];
      }
    }
    if (changed) await putScreen(sc);
  }
  if (st.currentId === id) st.currentId = st.order[st.order.length - 1] ?? null;
}

// ---------- recorded events ----------

async function onPre(st) {
  // Refresh the current screen right before a click, so it shows the exact
  // state the user saw (hover menus, typed text, late-loading content...).
  if (!st.currentId) return;
  let sc = await getScreen(st.currentId);
  if (!sc) return;
  if (sc.kind === 'select') { sc = await leaveSelect(st, sc); await setState(st); }
  const cap = await capture(st.tabId);
  if (!cap) return;
  lastPre = { id: sc.id, img: cap.img, m: cap.m, url: cap.url };
  await applyCapture(sc, cap, st);
  await putScreen(sc);
}

async function onClick(st, msg) {
  let cur = st.currentId && (await getScreen(st.currentId));
  if (!cur) return;
  if (cur.kind === 'select') {
    // Click on the same select again just closes its list.
    if (msg.select && JSON.stringify(msg.select.rect) === JSON.stringify(cur.selRect)) return;
    cur = await leaveSelect(st, cur);
  }
  if (!cur.img) return; // previous click still settling – ignore double clicks

  if (msg.select) {
    // Native select: overlay with the option list; no screenshot needed.
    const id = ++st.seq;
    st.order.push(id);
    st.currentId = id;
    const r = msg.select.rect;
    const ov = {
      id, kind: 'select', parent: cur.id, page: cur.page, img: null, url: cur.url, title: cur.title,
      w: cur.w, h: cur.h, sy: cur.sy, selRect: r, rect: r, fixed: !!msg.fixed,
      options: msg.select.options, fontSize: msg.select.fontSize, hotspots: [], scroll: {}, t: Date.now(),
    };
    cur.hotspots.push({ ...msg.rect, target: id, label: msg.label || '' });
    await putScreen(cur);
    await putScreen(ov);
    await setState(st);
    return;
  }

  const next = newScreen(st, null);
  next.from = cur.id; // becomes the overlay's parent if this click opens a dropdown
  next.click = msg.rect; // clicked element (viewport fractions), for the before/after diff
  cur.hotspots.push({ ...msg.rect, target: next.id, label: msg.label || '' });
  await putScreen(cur);
  await putScreen(next);
  await setState(st);
  settle(next.id);
}

// The last click opened a dropdown (kind 'overlay') or stepped a carousel
// (kind 'state'): turn its result screen into a crop on top of the parent.
async function onPopup(st, msg, kind = 'overlay') {
  const cur = st.currentId && (await getScreen(st.currentId));
  if (!cur || !cur.from || cur.kind) return;
  const parent = await getScreen(cur.from);
  if (!parent) return;
  cur.kind = kind;
  cur.parent = parent.id;
  cur.page = parent.page;
  cur.sy = parent.sy;
  cur.fixed = !!msg.fixed;
  cur.rect = kind === 'overlay' ? padRect(msg.rect, msg.vw || parent.w, msg.vh || parent.h) : msg.rect;
  if (cur.img && !cur.cropped) {
    cur.img = await crop(cur.img, cur.rect, cur.w);
  }
  await putScreen(cur);
}

// Horizontal swipe in a carousel / scroll row: next carousel state, reached in
// the prototype through a hotspot strip on that side of the carousel.
async function onHswipe(st, msg) {
  let cur = st.currentId && (await getScreen(st.currentId));
  if (!cur) return;
  cur = await leaveSelect(st, cur);
  if (!cur.img) return;
  const vw = msg.vw || cur.w, vh = msg.vh || cur.h, r = msg.rect;
  const band = Math.max(36, Math.min(r.w * 0.16, 90));
  const x = msg.dir === 'right' ? r.x + r.w - band : r.x;
  const next = newScreen(st, null);
  Object.assign(next, { kind: 'state', parent: cur.id, page: cur.page, rect: r, fixed: !!msg.fixed, sy: cur.sy });
  cur.hotspots.push({
    x: x / vw, y: r.y / vh, w: band / vw, h: r.h / vh, target: next.id,
    label: msg.dir === 'right' ? 'Swipe →' : '← Swipe', swipe: msg.dir,
  });
  await putScreen(cur);
  const cap = await capture(st.tabId);
  if (cap) await applyCapture(next, cap, st);
  await putScreen(next);
  await setState(st);
}

// An option was chosen in a native select list.
async function onPick(st, msg) {
  const cur = st.currentId && (await getScreen(st.currentId));
  if (!cur || cur.kind !== 'select') return;
  const next = newScreen(st, null);
  next.from = cur.parent;
  cur.hotspots.push({ opt: msg.index, target: next.id, label: msg.label || '' });
  await putScreen(cur);
  await putScreen(next);
  await setState(st);
  settle(next.id);
}

async function settle(id) {
  await sleep(SETTLE_DELAY);
  const st0 = await getState();
  await waitTabComplete(st0.tabId, 10000);
  await sleep(250);
  run(async () => {
    const st = await getState();
    if (!st.recording || st.currentId !== id) return;
    const sc = await getScreen(id);
    if (!sc || sc.img) return;
    const cap = await capture(st.tabId);
    if (!cap) return;
    await applyDiff(sc, await diffWithPre(sc, cap));
    await applyCapture(sc, cap, st);
    await putScreen(sc);
    await pushCoverage(st);
  });
}

// Compare the result of a click with the screenshot taken right before it.
// Only when nothing else moved: same document, same scroll position, same size.
async function diffWithPre(sc, cap) {
  const pre = lastPre;
  if (!sc.from || !pre || pre.id !== sc.from || !pre.m || !cap.m) return null;
  if (!sameDoc(pre.url, cap.url) || pre.m.sy !== cap.m.sy || pre.m.vw !== cap.m.vw || pre.m.vh !== cap.m.vh) return null;
  const vw = cap.m.vw, vh = cap.m.vh, c = sc.click;
  const click = c ? { x: c.x * vw, y: c.y * vh, w: c.w * vw, h: c.h * vh } : null;
  try {
    const d = await outVisionDiff.diffShots(pre.img, cap.img, vw, vh, click);
    d.vw = vw; d.vh = vh;
    return d;
  } catch (e) {
    console.warn('[outVision] diff failed', e);
    return null;
  }
}

// Store only what the click changed:
// - dropdown found by the page's DOM: widen its crop to everything that changed around it
//   (shadows, the opened trigger, submenus);
// - nothing found by the DOM but a part of the screen changed: a dropdown next to the click
//   becomes an overlay, any other partial change (tab panel, toggle, accordion…) a 'state'
//   crop that stays on the page;
// - (almost) the whole screen changed: a normal new screen.
async function applyDiff(sc, d) {
  if (!d || d.kind === 'none' || d.kind === 'full' || !d.rect) return;
  const r = d.rect;
  if (sc.kind === 'overlay' && sc.rect) {
    const q = sc.rect;
    const gap = Math.max(0, r.x - (q.x + q.w), q.x - (r.x + r.w), r.y - (q.y + q.h), q.y - (r.y + r.h));
    if (gap > 48) return; // the change is somewhere else: trust the DOM
    const x = Math.min(q.x, r.x), y = Math.min(q.y, r.y);
    sc.rect = padRect({ x, y, w: Math.max(q.x + q.w, r.x + r.w) - x, h: Math.max(q.y + q.h, r.y + r.h) - y }, d.vw, d.vh, 4);
    return;
  }
  if (sc.kind) return;
  const parent = await getScreen(sc.from);
  if (!parent) return;
  if (d.kind === 'overlay') {
    // Pixels say "dropdown-like"; the page says whether it floats above the content.
    const st = await getState();
    const pr = await chrome.tabs.sendMessage(st.tabId, { q: 'probe', rect: r }, { frameId: 0 }).catch(() => null);
    if (pr && pr.floating === false) d.kind = 'state';
  }
  sc.kind = d.kind;
  sc.parent = parent.id;
  sc.page = parent.page;
  sc.sy = parent.sy;
  sc.fixed = false;
  sc.rect = padRect(r, d.vw, d.vh, d.kind === 'overlay' ? 12 : 4);
  sc.byDiff = true;
}

async function waitTabComplete(tabId, timeout) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return;
    if (tab.status === 'complete' && tab.active) return;
    await sleep(200);
  }
}

async function onScroll(st, msg) {
  let cur = st.currentId && (await getScreen(st.currentId));
  if (!cur) return;
  if (cur.kind) {
    // Scrolling closes dropdowns: continue on the screen underneath.
    const parent = await getScreen(cur.parent);
    if (!parent) return;
    st.currentId = parent.id;
    cur = parent;
  }
  const cap = await capture(st.tabId);
  if (!cap) return;
  if (!cur.img) { fill(cur, cap, st); await putScreen(cur); await setState(st); return; }
  if (cap.img === cur.img) return;

  if (msg.doc && cap.m && sameDoc(cap.url, cur.url)) {
    // Page scroll: add a slice to the current stitched page. Slices of a page
    // are contiguous in the order list (a click always starts a new page).
    const others = [];
    for (let i = st.order.indexOf(cur.id) - 1; i >= 0; i--) {
      const s = await getScreen(st.order[i]);
      if (s && s.kind) continue; // overlays aren't slices
      if (!s || s.page !== cur.page) break;
      others.push(band(s));
    }
    const probe = { sy: cap.m.sy, h: cap.m.vh, ft: cap.m.ft, fb: cap.m.fb };
    // Replace the current slice instead of adding one when nothing would be lost.
    if (cur.hotspots.length === 0 && covered(band(cur), [...others, band(probe)])) {
      fill(cur, cap, st);
      await putScreen(cur);
    } else {
      await putScreen(newScreen(st, cap, cur.page));
    }
    await setState(st);
    return;
  }

  // Scroll inside a nested container: separate screen with a scroll link.
  const next = newScreen(st, cap);
  cur.scroll = cur.scroll || {};
  cur.scroll[msg.dir] = next.id;
  await putScreen(cur);
  await putScreen(next);
  await setState(st);
}

// Navigation that wasn't caused by a recorded click (address bar, back button…)
async function onPageLoaded(st, tab) {
  const cur = st.currentId && (await getScreen(st.currentId));
  if (!cur || !cur.img || sameDoc(cur.url, tab.url)) return;
  await sleep(300);
  const cap = await capture(st.tabId);
  if (!cap) return;
  const next = newScreen(st, cap);
  await putScreen(next);
  await setState(st);
}

// ---------- wiring ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.cmd) {
    const fn = {
      start: () => start(),
      pause: () => pause(),
      stop: async () => { await stop(); await openReview(); },
      clear: () => clearAll(),
      discard: () => discard(),
      remove: async () => { const st = await getState(); await removeScreen(st, msg.id); await setState(st); },
      rename: async () => { const st = await getState(); st.name = msg.name; await setState(st); },
    }[msg.cmd];
    if (fn) run(fn).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.proto && sender.tab && sender.frameId === 0) {
    const tabId = sender.tab.id;
    run(async () => {
      const st = await getState();
      if (!st.recording || st.paused || st.tabId !== tabId) return;
      if (msg.vw) { st.vw = msg.vw; st.vh = msg.vh; st.dpr = msg.dpr; await setState(st); }
      if (msg.proto === 'pre') await onPre(st);
      else if (msg.proto === 'click') await onClick(st, msg);
      else if (msg.proto === 'scroll') await onScroll(st, msg);
      else if (msg.proto === 'popup') await onPopup(st, msg);
      else if (msg.proto === 'pick') await onPick(st, msg);
      else if (msg.proto === 'region') await onPopup(st, msg, 'state');
      else if (msg.proto === 'hswipe') await onHswipe(st, msg);
      await pushCoverage(await getState()); // also answers 'hello' from a freshly loaded page
    });
  }
});

// Follow links that open in a new tab.
chrome.tabs.onCreated.addListener((tab) => {
  run(async () => {
    const st = await getState();
    if (st.recording && tab.openerTabId === st.tabId) { st.tabId = tab.id; await setState(st); }
  });
});

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete') return;
  run(async () => {
    const st = await getState();
    if (st.recording && !st.paused && st.tabId === tabId) { await onPageLoaded(st, tab); await pushCoverage(await getState()); }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  run(async () => {
    const st = await getState();
    if (st.recording && st.tabId === tabId) await stop();
  });
});

chrome.commands.onCommand.addListener((cmd) => {
  if (cmd !== 'toggle-recording') return;
  run(async () => {
    if ((await getState()).recording) { await stop(); await openReview(); } else await start();
  });
});

chrome.runtime.onStartup.addListener(async () => {
  // A browser restart ends any recording.
  const st = await getState();
  if (st.recording) { st.recording = false; await setState(st); }
  await chrome.storage.local.set({ rec: { on: false } });
  await updateBadge(false);
});
