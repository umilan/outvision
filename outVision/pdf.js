// outVision – PDF export (no dependencies).
//
// One PDF page per prototype page: the scroll slices are stitched into one tall
// image (fixed header at the top, fixed footer at the bottom). Every dropdown,
// select menu or carousel state gets its own viewport-sized page right after
// its page, drawn over the part of the page it was opened on.
// Hotspots become clickable links to the target page (or to the overlay page);
// on an overlay page, a click outside the overlay goes back to the page.

(() => {
  const PT = 0.75;            // CSS px -> PDF points (96 dpi -> 72 dpi)
  const MAX_PT = 14000;       // PDF viewers cap page size at 14400 pt
  const MAX_CANVAS = 30000;   // Chrome canvas side limit is 32767 px
  const MAX_SCALE = 1.5;      // image px per CSS px (keeps files reasonable)
  const JPEG_Q = 0.86;
  const RED = '#f9282b';

  // ---------- model: same grouping as the player ----------
  function model(data) {
    const screens = data.screens || [];
    const byId = {}, pages = [], pageByKey = {};
    for (const s of screens) {
      s.w = s.w || 1280; s.h = s.h || 800; s.sy = s.sy || 0; s.ft = s.ft || 0; s.fb = s.fb || 0;
      s.hotspots = s.hotspots || [];
      byId[s.id] = s;
      if (s.kind) continue;
      const key = s.page != null ? 'p' + s.page : 's' + s.id;
      let p = pageByKey[key];
      if (!p) { p = pageByKey[key] = { slices: [], overlays: [] }; pages.push(p); }
      p.slices.push(s); s.p = p;
    }
    for (const p of pages) {
      p.topSlice = p.slices.reduce((a, b) => (b.sy < a.sy ? b : a));
      p.botSlice = p.slices.reduce((a, b) => (b.sy + b.h > a.sy + a.h ? b : a));
      p.top = p.topSlice.sy;
      p.vw = p.topSlice.w; p.vh = p.topSlice.h;
      p.height = p.botSlice.sy + p.botSlice.h - p.top;
    }
    for (const s of screens) if (s.kind) {
      let root = s, guard = 0;
      while (root && root.kind && guard++ < 20) root = byId[root.parent];
      if (!root || root.kind) { delete byId[s.id]; continue; }
      s.root = root; s.p = root.p;
      root.p.overlays.push(s);
    }
    return { byId, pages };
  }

  const loadImg = (() => {
    const cache = new Map();
    return (src) => {
      if (!cache.has(src)) cache.set(src, new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i); i.onerror = () => rej(new Error('image failed to load'));
        i.src = src;
      }));
      return cache.get(src);
    };
  })();

  // Draw part (x, y, w, h in CSS px of screenshot s) at (dx, dy) on ctx (CSS px units).
  async function blit(ctx, s, x, y, w, h, dx, dy) {
    if (!s.img || w <= 0 || h <= 0) return;
    const img = await loadImg(s.img);
    const r = img.naturalWidth / s.w;
    ctx.drawImage(img, x * r, y * r, w * r, h * r, dx, dy, w, h);
  }

  // Stripes for parts of the page that were never on screen (like the player).
  function stripes(ctx, w, h) {
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.clip();
    ctx.strokeStyle = 'rgba(249,40,43,.18)'; ctx.lineWidth = 10;
    for (let x = -h; x < w + h; x += 31) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + h, h); ctx.stroke(); }
    ctx.restore();
  }

  // Where a hotspot lands on the stitched page (page CSS px), or null.
  function pageHotspots(p) {
    const out = [], seen = new Set();
    const t = p.topSlice, b = p.botSlice;
    for (const s of p.slices) for (const h of s.hotspots) {
      const x = h.x * s.w, y = h.y * s.h, w = h.w * s.w, hh = h.h * s.h;
      const cy = y + hh / 2, cx = x + w / 2;
      const inSide = cx < (s.fl || 0) || cx > s.w - (s.fr || 0);
      let top;
      if (inSide && cy >= s.ft && cy <= s.h - s.fb) top = y;             // fixed sidebar: drawn once at the top else if (s === t && cy < s.ft) top = y;                           // in the fixed header
      else if (cy < s.ft) continue;                                       // header copy of another slice
      else if (s === b && cy > s.h - s.fb) top = p.height - (s.h - y);    // in the fixed footer
      else if (cy > s.h - s.fb) continue;
      else top = s.sy - p.top + y;
      const sig = [Math.round(x), Math.round(top), Math.round(w), Math.round(hh), h.target].join();
      if (seen.has(sig)) continue; seen.add(sig);
      out.push({ x, y: top, w, h: hh, target: h.target });
    }
    return out;
  }

  // Render one stitched page into a canvas (CSS px coordinate system, scaled).
  async function renderPage(p, scale) {
    const W = p.vw, H = p.height;
    const c = document.createElement('canvas');
    c.width = Math.round(W * scale); c.height = Math.round(H * scale);
    const ctx = c.getContext('2d');
    ctx.scale(scale, scale);
    stripes(ctx, W, H);
    // Slices without their fixed bars and fixed side columns.
    for (const s of p.slices) {
      const y0 = s.ft + (s.ft ? 1 : 0), y1 = s.h - s.fb - (s.fb ? 1 : 0);
      const x0 = s.fl || 0, x1 = s.w - (s.fr || 0);
      await blit(ctx, s, x0, y0, x1 - x0, y1 - y0, x0, s.sy - p.top + y0);
    }
    const t = p.topSlice, b = p.botSlice;
    // Fixed side columns (sidebars): drawn once at the top, then extended down
    // with their bottom row's colour, so a fixed menu isn't repeated per slice.
    for (const [x, w] of [[0, t.fl || 0], [t.w - (t.fr || 0), t.fr || 0]]) {
      if (w <= 0) continue;
      const colH = t.h - t.ft - t.fb;
      await blit(ctx, t, x, t.ft, w, colH, x, t.ft);
      const yEnd = t.ft + colH;
      if (H - b.fb > yEnd) {
        const px = ctx.getImageData(Math.round((x + w / 2) * scale), Math.max(0, Math.round(yEnd * scale) - 2), 1, 1).data;
        ctx.fillStyle = `rgb(${px[0]},${px[1]},${px[2]})`;
        ctx.fillRect(x, yEnd, w, H - b.fb - yEnd);
      }
    }
    await blit(ctx, t, 0, 0, t.w, t.ft, 0, 0);
    await blit(ctx, b, 0, b.h - b.fb, b.w, b.fb, 0, H - b.fb);
    return c;
  }

  // Draw a native <select> menu from its recorded options; returns option rects.
  function drawSelect(ctx, o, oy) {
    const r = o.rect, fs = o.fontSize || 14, opts = o.options || [];
    const itemH = fs * 1.3 + fs * 0.6;
    const menuH = Math.min(opts.length * itemH + 8, 320);
    let top = r.y + r.h + 2;
    if (top + menuH > o.h && r.y - menuH - 2 > 0) top = r.y - menuH - 2;
    top += oy;
    ctx.font = `${fs}px system-ui, -apple-system, sans-serif`;
    const textW = Math.max(0, ...opts.map((x) => ctx.measureText(x.t).width));
    const w = Math.max(r.w, textW + fs * 2.6);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.3)'; ctx.shadowBlur = 16; ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#fff'; ctx.fillRect(r.x, top, w, menuH);
    ctx.restore();
    ctx.strokeStyle = 'rgba(0,0,0,.18)'; ctx.lineWidth = 1; ctx.strokeRect(r.x + .5, top + .5, w - 1, menuH - 1);
    // Start so the selected option is visible, like the player.
    const selI = Math.max(0, opts.findIndex((x) => x.sel));
    const visible = Math.floor((menuH - 8) / itemH);
    const first = Math.max(0, Math.min(selI - Math.floor(visible / 2), opts.length - visible));
    const rects = [];
    ctx.save();
    ctx.beginPath(); ctx.rect(r.x, top, w, menuH); ctx.clip();
    ctx.textBaseline = 'middle';
    for (let i = first; i < opts.length && i < first + visible; i++) {
      const y = top + 4 + (i - first) * itemH, opt = opts[i];
      const link = o.hotspots.find((h) => h.opt === i);
      if (link) { ctx.fillStyle = 'rgba(249,40,43,.12)'; ctx.fillRect(r.x + 1, y, w - 2, itemH); }
      ctx.fillStyle = opt.dis ? '#a0a0a0' : link ? '#d91e22' : '#1a1a1a';
      if (opt.sel) ctx.fillText('✓', r.x + fs * 0.5, y + itemH / 2);
      ctx.fillText(opt.t, r.x + fs * 1.7, y + itemH / 2);
      if (link) rects.push({ x: r.x, y, w, h: itemH, target: link.target });
    }
    ctx.restore();
    return rects;
  }

  // Viewport-sized page showing an overlay chain on top of its page.
  async function renderOverlay(o, pageCanvas, byId, scale) {
    const p = o.p, W = p.vw, H = p.vh;
    const Y = Math.max(0, Math.min(o.sy - p.top, p.height - H));
    const c = document.createElement('canvas');
    c.width = Math.round(W * scale); c.height = Math.round(H * scale);
    const ctx = c.getContext('2d');
    ctx.scale(scale, scale);
    // Page content at the scroll position, then the fixed bars like on screen.
    const k = pageCanvas.width / W;
    ctx.drawImage(pageCanvas, 0, Y * k, W * k, H * k, 0, 0, W, H);
    const t = p.topSlice, b = p.botSlice;
    await blit(ctx, t, 0, 0, t.w, t.ft, 0, 0);
    await blit(ctx, b, 0, b.h - b.fb, b.w, b.fb, 0, H - b.fb);

    const chain = [];
    for (let x = o; x && x.kind; x = byId[x.parent]) chain.unshift(x);
    const links = [];
    for (const x of chain) {
      const oy = x.fixed ? 0 : x.sy - p.top - Y;
      if (x.kind === 'select') {
        const rects = drawSelect(ctx, x, oy);
        if (x === o) links.push(...rects);
      } else if (x.img && x.rect) {
        const img = await loadImg(x.img);
        ctx.save();
        if (x.kind !== 'state') { ctx.shadowColor = 'rgba(0,0,0,.25)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 4; }
        ctx.drawImage(img, x.rect.x, oy + x.rect.y, x.rect.w, x.rect.h);
        ctx.restore();
      }
      if (x === o) for (const h of x.hotspots) {
        if (h.opt != null) continue;
        links.push({ x: h.x * x.w, y: oy + h.y * x.h, w: h.w * x.w, h: h.h * x.h, target: h.target });
      }
    }
    return { canvas: c, links, back: o.kind === 'state' ? null : (o.parent != null ? o.parent : null) };
  }

  const toJpeg = (canvas) => new Promise((res) => canvas.toBlob(async (b) => res(new Uint8Array(await b.arrayBuffer())), 'image/jpeg', JPEG_Q));

  // ---------- minimal PDF writer ----------
  const enc = new TextEncoder();
  function pdfString(s) {
    // UTF-16BE hex string with BOM: safe for any title.
    let hex = 'FEFF';
    for (const ch of String(s)) {
      const cp = ch.codePointAt(0);
      const units = cp > 0xffff ? [0xd800 + ((cp - 0x10000) >> 10), 0xdc00 + ((cp - 0x10000) & 0x3ff)] : [cp];
      for (const u of units) hex += u.toString(16).padStart(4, '0').toUpperCase();
    }
    return '<' + hex + '>';
  }
  const num = (n) => (Math.round(n * 100) / 100).toString();

  class Pdf {
    constructor() { this.objs = []; }
    reserve() { this.objs.push(null); return this.objs.length; }
    set(id, body, stream) { this.objs[id - 1] = { body, stream }; }
    add(body, stream) { const id = this.reserve(); this.set(id, body, stream); return id; }
    bytes(rootId, infoId) {
      const parts = [], offsets = [];
      let len = 0;
      const push = (u) => { parts.push(u); len += u.length; };
      push(enc.encode('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'));
      this.objs.forEach((o, i) => {
        offsets[i] = len;
        push(enc.encode(`${i + 1} 0 obj\n${o.body}\n`));
        if (o.stream) { push(enc.encode('stream\n')); push(o.stream); push(enc.encode('\nendstream\n')); }
        push(enc.encode('endobj\n'));
      });
      const xref = len;
      let x = `xref\n0 ${this.objs.length + 1}\n0000000000 65535 f \n`;
      for (const off of offsets) x += String(off).padStart(10, '0') + ' 00000 n \n';
      x += `trailer\n<< /Size ${this.objs.length + 1} /Root ${rootId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      push(enc.encode(x));
      return new Blob(parts, { type: 'application/pdf' });
    }
  }

  // ---------- build ----------
  async function buildPdf(data, opts = {}) {
    const markLinks = opts.markLinks !== false;
    const onProgress = opts.onProgress || (() => {});
    const { byId, pages } = model(data);
    if (!pages.length) throw new Error('Nothing to export');

    // PDF page list: each page, then its overlays.
    const entries = [];
    for (const p of pages) {
      entries.push({ type: 'page', p });
      for (const o of p.overlays) entries.push({ type: 'overlay', o });
    }

    const pdf = new Pdf();
    const pagesId = pdf.reserve();
    entries.forEach((e) => { e.id = pdf.reserve(); });
    const pageEntry = new Map(), overlayEntry = new Map();
    for (const e of entries) (e.type === 'page' ? pageEntry.set(e.p, e) : overlayEntry.set(e.o.id, e));

    // Rendering pass (sizes are needed before writing link destinations).
    let done = 0;
    for (const e of entries) {
      if (e.type === 'page') {
        const p = e.p;
        const scale = Math.min(MAX_SCALE, (p.topSlice.img ? (await loadImg(p.topSlice.img)).naturalWidth / p.topSlice.w : 1), MAX_CANVAS / p.height);
        p.canvas = await renderPage(p, scale);
        e.canvas = p.canvas;
        e.w = p.vw; e.h = p.height;
        e.links = pageHotspots(p);
      } else {
        const p = e.o.p;
        const scale = p.canvas.width / p.vw;
        const r = await renderOverlay(e.o, p.canvas, byId, scale);
        e.canvas = r.canvas; e.links = r.links; e.back = r.back;
        e.w = p.vw; e.h = p.vh;
      }
      e.u = Math.min(PT, MAX_PT / e.h, MAX_PT / e.w); // pt per CSS px
      onProgress(++done / entries.length / 2);
    }

    // Destination of a hotspot target: overlay page, or the page scrolled to that slice.
    const dest = (id) => {
      const s = byId[id];
      if (!s) return null;
      if (s.kind) { const e = overlayEntry.get(s.id); return e && `[${e.id} 0 R /Fit]`; }
      const e = pageEntry.get(s.p);
      if (!e) return null;
      const y = s.sy - s.p.top;
      return y < 4 ? `[${e.id} 0 R /Fit]` : `[${e.id} 0 R /XYZ 0 ${num((e.h - y) * e.u)} null]`;
    };

    let written = 0;
    for (const e of entries) {
      const W = e.w * e.u, H = e.h * e.u;
      const jpeg = await toJpeg(e.canvas);
      const imgId = pdf.add(`<< /Type /XObject /Subtype /Image /Width ${e.canvas.width} /Height ${e.canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
      let content = `q ${num(W)} 0 0 ${num(H)} 0 0 cm /Im0 Do Q\n`;
      const annots = [];
      const rectOf = (l) => [l.x * e.u, H - (l.y + l.h) * e.u, (l.x + l.w) * e.u, H - l.y * e.u].map(num).join(' ');
      // Overlay page: clicking outside the overlay goes back (added first, so hotspots win).
      if (e.type === 'overlay' && e.back != null) {
        const d = dest(e.back);
        if (d) annots.push(pdf.add(`<< /Type /Annot /Subtype /Link /Rect [0 0 ${num(W)} ${num(H)}] /Border [0 0 0] /Dest ${d} >>`));
      }
      for (const l of e.links) {
        const d = dest(l.target);
        if (!d) continue;
        annots.push(pdf.add(`<< /Type /Annot /Subtype /Link /Rect [${rectOf(l)}] /Border [0 0 0] /H /O /Dest ${d} >>`));
        if (markLinks) {
          const [x0, y0, x1, y1] = rectOf(l).split(' ').map(Number);
          content += `q 0.976 0.157 0.169 RG 1.5 w ${num(x0)} ${num(y0)} ${num(x1 - x0)} ${num(y1 - y0)} re S Q\n`;
        }
      }
      const cs = enc.encode(content);
      const contentId = pdf.add(`<< /Length ${cs.length} >>`, cs);
      pdf.set(e.id, `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${num(W)} ${num(H)}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R${annots.length ? ` /Annots [${annots.map((a) => a + ' 0 R').join(' ')}]` : ''} >>`);
      e.canvas = null;
      onProgress(0.5 + ++written / entries.length / 2);
    }
    pdf.set(pagesId, `<< /Type /Pages /Kids [${entries.map((e) => e.id + ' 0 R').join(' ')}] /Count ${entries.length} >>`);

    // Bookmarks: one per page (title, or URL), overlays nested under their page.
    const outlinesId = pdf.reserve();
    const items = [];
    let n = 0;
    for (const e of entries) {
      const label = e.type === 'page'
        ? `${++n}. ${e.p.topSlice.title || e.p.topSlice.url || 'Page'}`
        : `${n}. ${e.o.kind === 'select' ? 'Select menu' : e.o.kind === 'state' ? 'Carousel state' : 'Dropdown'}`;
      items.push({ id: pdf.reserve(), label, e });
    }
    items.forEach((it, i) => {
      const prev = items[i - 1], next = items[i + 1];
      pdf.set(it.id, `<< /Title ${pdfString(it.label)} /Parent ${outlinesId} 0 R /Dest [${it.e.id} 0 R /Fit]${prev ? ` /Prev ${prev.id} 0 R` : ''}${next ? ` /Next ${next.id} 0 R` : ''} >>`);
    });
    pdf.set(outlinesId, `<< /Type /Outlines /First ${items[0].id} 0 R /Last ${items[items.length - 1].id} 0 R /Count ${items.length} >>`);

    const rootId = pdf.add(`<< /Type /Catalog /Pages ${pagesId} 0 R /Outlines ${outlinesId} 0 R /PageMode /UseOutlines >>`);
    const infoId = pdf.add(`<< /Title ${pdfString(data.name || 'Prototype')} /Producer (outVision) /Creator (outVision) >>`);
    return pdf.bytes(rootId, infoId);
  }

  window.outVisionPdf = { buildPdf };
})();
