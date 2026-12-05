// outVision – "what did this click change?"
//
// Compares the screenshot taken right before a click with the one taken after
// it settled (same page, same scroll position) and finds the changed region:
// a dropdown, popover, tab panel, toast… Only that region needs to be stored,
// as a crop on top of the page.
//
// Works on a downscaled copy (DIFF_W px wide) split into small tiles, so JPEG
// noise and anti-aliasing don't count as changes. Changes far from the click
// (autoplaying carousels, blinking cursors, clocks) are ignored unless they're
// connected to the change next to the click.

(() => {
  const DIFF_W = 400;     // working width (px); 1280 CSS px -> 3.2 CSS px per working px
  const TILE = 4;         // tile size in working px
  const PIX_DELTA = 34;   // per-channel difference that counts as a changed pixel
  const TILE_MIN = 3;     // changed pixels (of TILE*TILE) for a tile to count
  const NEAR = 48;        // CSS px: "next to the click" / gap bridged between parts of one change

  // Pure analysis on two RGBA buffers of equal size (w x h).
  // click: {x, y, w, h} in CSS px (the clicked element), cssW: viewport width in CSS px.
  function analyze(a, b, w, h, cssW, click) {
    const k = cssW / w; // CSS px per working px
    const tw = Math.ceil(w / TILE), th = Math.ceil(h / TILE);
    const changed = new Uint8Array(tw * th);
    let nChanged = 0;
    for (let ty = 0; ty < th; ty++) for (let tx = 0; tx < tw; tx++) {
      let n = 0;
      for (let y = ty * TILE; y < Math.min(h, ty * TILE + TILE); y++) {
        let i = (y * w + tx * TILE) * 4;
        for (let x = tx * TILE; x < Math.min(w, tx * TILE + TILE); x++, i += 4) {
          if (Math.abs(a[i] - b[i]) > PIX_DELTA || Math.abs(a[i + 1] - b[i + 1]) > PIX_DELTA || Math.abs(a[i + 2] - b[i + 2]) > PIX_DELTA) n++;
        }
      }
      if (n >= TILE_MIN) { changed[ty * tw + tx] = 1; nChanged++; }
    }
    const total = tw * th;
    if (nChanged < 2) return { kind: 'none', frac: nChanged / total };

    // Connected parts (8-neighbours), each with its tile bounding box.
    const label = new Int32Array(total).fill(-1);
    const parts = [];
    const stack = [];
    for (let i = 0; i < total; i++) {
      if (!changed[i] || label[i] >= 0) continue;
      const p = { x0: 1e9, y0: 1e9, x1: -1, y1: -1, n: 0 };
      label[i] = parts.length; stack.push(i);
      while (stack.length) {
        const j = stack.pop(), x = j % tw, y = (j / tw) | 0;
        p.n++; p.x0 = Math.min(p.x0, x); p.y0 = Math.min(p.y0, y); p.x1 = Math.max(p.x1, x); p.y1 = Math.max(p.y1, y);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= tw || ny >= th) continue;
          const q = ny * tw + nx;
          if (changed[q] && label[q] < 0) { label[q] = parts.length; stack.push(q); }
        }
      }
      parts.push(p);
    }
    // Tile boxes -> CSS px.
    const s = TILE * k;
    const boxes = parts.map((p) => ({ x: p.x0 * s, y: p.y0 * s, w: (p.x1 - p.x0 + 1) * s, h: (p.y1 - p.y0 + 1) * s, n: p.n }));
    const dist = (r, q) => Math.max(0, Math.max(r.x - (q.x + q.w), q.x - (r.x + r.w)), Math.max(r.y - (q.y + q.h), q.y - (r.y + r.h)));

    // Seed: the part touching the clicked element, else the nearest one close to it, else the biggest.
    let seed = null;
    if (click) {
      let best = Infinity;
      for (const b2 of boxes) { const d = dist(b2, click); if (d < best || (d === best && seed && b2.n > seed.n)) { best = d; seed = b2; } }
      if (best > NEAR * 2) seed = null;
    }
    const nearClick = !!seed;
    if (!seed) seed = boxes.reduce((m, b2) => (b2.n > m.n ? b2 : m));
    // Grow: absorb parts within NEAR of the box (repeat until stable).
    let box = { ...seed }, used = new Set([seed]), grew = true;
    while (grew) {
      grew = false;
      for (const b2 of boxes) {
        if (used.has(b2) || dist(b2, box) > NEAR) continue;
        const x0 = Math.min(box.x, b2.x), y0 = Math.min(box.y, b2.y);
        box = { x: x0, y: y0, w: Math.max(box.x + box.w, b2.x + b2.w) - x0, h: Math.max(box.y + box.h, b2.y + b2.h) - y0, n: box.n + b2.n };
        used.add(b2); grew = true;
      }
    }
    const cssH = h * k;
    box.w = Math.min(box.w, cssW - box.x); box.h = Math.min(box.h, cssH - box.y);
    const boxFrac = (box.w * box.h) / (cssW * cssH);
    // Classify: small change next to the click = dropdown; bigger or elsewhere = in-place
    // change (tabs, accordions, carousels); most of the screen = a new screen.
    // A change inside the clicked element itself (checkbox, toggle, pressed tab) is a state,
    // not a dropdown; so is anything too small to be a menu.
    const inside = click && box.x >= click.x - 8 && box.y >= click.y - 8 &&
      box.x + box.w <= click.x + click.w + 8 && box.y + box.h <= click.y + click.h + 8;
    let kind;
    if (boxFrac > 0.6) kind = 'full';
    else if (nearClick && !inside && boxFrac < 0.4 && box.w >= 60 && box.h >= 40) kind = 'overlay';
    else kind = 'state';
    return { kind, rect: { x: box.x, y: box.y, w: box.w, h: box.h }, frac: nChanged / total, boxFrac, parts: boxes.length };
  }

  async function pixels(dataUrl, w, h) {
    const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    bmp.close && bmp.close();
    return d;
  }

  // Compare two viewport screenshots (data URLs) of a cssW x cssH viewport.
  async function diffShots(beforeUrl, afterUrl, cssW, cssH, click) {
    const w = DIFF_W, h = Math.max(1, Math.round(DIFF_W * cssH / cssW));
    const [a, b] = await Promise.all([pixels(beforeUrl, w, h), pixels(afterUrl, w, h)]);
    return analyze(a, b, w, h, cssW, click);
  }

  self.outVisionDiff = { analyze, diffShots };
})();
