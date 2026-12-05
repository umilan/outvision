const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

async function load() {
  const { state } = await chrome.storage.local.get('state');
  const st = state || { order: [], name: 'Prototype' };
  const keys = st.order.map((id) => 's:' + id);
  const data = keys.length ? await chrome.storage.local.get(keys) : {};
  return { st, screens: st.order.map((id) => data['s:' + id]).filter(Boolean) };
}

async function render() {
  const { st, screens } = await load();
  $('count').textContent = `${screens.length} screen${screens.length === 1 ? '' : 's'}` + (st.recording ? ' · recording…' : '');
  const ready = screens.some((s) => s.img && !s.kind);
  $('export').disabled = $('preview').disabled = !ready;

  const index = Object.fromEntries(screens.map((s, i) => [s.id, i + 1]));
  // Page number per screen (scroll slices of one page are stitched in the prototype).
  const pageNo = {}; let pn = 0, lastPage;
  for (const s of screens) {
    if (s.kind) { pageNo[s.id] = pageNo[s.parent] ?? pn; continue; } // overlays sit on their parent's page
    const key = s.page ?? 's' + s.id;
    if (key !== lastPage) { pn++; lastPage = key; }
    pageNo[s.id] = pn;
  }
  const list = $('list');
  list.textContent = '';
  if (!screens.length) {
    list.innerHTML = '<div class="empty">No screens yet. Open a site, click the extension icon and start recording.</div>';
    return;
  }
  screens.forEach((s, i) => {
    const card = document.createElement('div');
    card.className = 'card';
    const shot = document.createElement('div');
    shot.className = 'shot';
    if (s.kind === 'select') {
      // Native select: show the recorded option list.
      shot.classList.add('options');
      const linked = new Set(s.hotspots.map((h) => h.opt));
      for (const [i, o] of (s.options || []).entries()) {
        const d = document.createElement('div');
        d.textContent = (o.sel ? '✓ ' : '') + o.t;
        if (linked.has(i)) d.className = 'linked';
        shot.append(d);
      }
    } else if ((s.kind === 'overlay' || s.kind === 'state') && s.img) {
      // Dropdown crop; hotspots are stored in viewport coordinates.
      const r = s.rect;
      const img = new Image(); img.src = s.img; shot.append(img);
      shot.style.aspectRatio = `${r.w} / ${r.h}`;
      shot.classList.add('crop');
      for (const h of s.hotspots) {
        const x = (h.x * s.w - r.x) / r.w, y = (h.y * s.h - r.y) / r.h;
        const w = h.w * s.w / r.w, hh = h.h * s.h / r.h;
        if (x + w < 0 || y + hh < 0 || x > 1 || y > 1) continue;
        const d = document.createElement('div');
        d.className = 'hs';
        Object.assign(d.style, { left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: hh * 100 + '%' });
        shot.append(d);
      }
    } else if (s.img) {
      const img = new Image(); img.src = s.img; shot.append(img);
      shot.style.aspectRatio = `${s.w || 16} / ${s.h || 10}`;
      for (const h of s.hotspots) {
        const d = document.createElement('div');
        d.className = 'hs';
        Object.assign(d.style, { left: h.x * 100 + '%', top: h.y * 100 + '%', width: h.w * 100 + '%', height: h.h * 100 + '%' });
        shot.append(d);
      }
    } else {
      shot.innerHTML = '<div class="pending">capturing…</div>';
    }
    const links = [
      ...s.hotspots.map((h) => `→ ${index[h.target] ?? '?'}`),
      ...Object.entries(s.scroll || {}).map(([d, t]) => `${d === 'down' ? '↓' : '↑'} ${index[t] ?? '?'}`),
    ];
    const info = document.createElement('div');
    info.className = 'info';
    info.innerHTML = '<div class="t"></div><div class="p"></div><div class="u"></div><div class="row"><span class="links"></span><button>Delete</button></div>';
    info.querySelector('.t').textContent = `${i + 1}. ${s.title || 'Untitled'}`;
    info.querySelector('.p').textContent = s.kind === 'select'
      ? `Page ${pageNo[s.id]} · select menu on #${index[s.parent] ?? '?'} · ${(s.options || []).length} options`
      : s.kind === 'overlay'
        ? `Page ${pageNo[s.id]} · dropdown over #${index[s.parent] ?? '?'}`
        : s.kind === 'state'
          ? `Page ${pageNo[s.id]} · state change after #${index[s.parent] ?? '?'}`
        : `Page ${pageNo[s.id]} · scrolled ${s.sy || 0}px` + (s.ft || s.fb ? ` · fixed bars ${s.ft || 0}/${s.fb || 0}px` : '');
    info.querySelector('.u').textContent = s.url;
    info.querySelector('.links').textContent = links.join('  ') || 'no links';
    info.querySelector('button').onclick = () => send({ cmd: 'remove', id: s.id });
    card.append(shot, info);
    list.append(card);
  });
}

async function buildData() {
  const { st, screens } = await load();
  const ok = screens.filter((s) => s.img || s.kind === 'select');
  const valid = new Set(ok.map((s) => s.id));
  const out = ok.map((s) => ({
    id: s.id, page: s.page, img: s.img, url: s.url, title: s.title, w: s.w, h: s.h,
    sy: s.sy || 0, ft: s.ft || 0, fb: s.fb || 0, fl: s.fl || 0, fr: s.fr || 0,
    kind: s.kind, parent: s.parent, rect: s.rect, fixed: s.fixed, options: s.options, fontSize: s.fontSize,
    hotspots: s.hotspots.filter((h) => valid.has(h.target)),
    scroll: Object.fromEntries(Object.entries(s.scroll || {}).filter(([, t]) => valid.has(t))),
  }));
  return { name: st.name || 'Prototype', created: new Date().toISOString(), screens: out };
}

async function buildHtml() {
  const data = await buildData();
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  const [tpl, pdfJs] = await Promise.all(['player.html', 'pdf.js'].map(async (f) => (await fetch(chrome.runtime.getURL(f))).text()));
  // The player embeds the PDF writer, so its own Export button can make PDFs too.
  const html = tpl.replace('"__PROTO_DATA__"', () => json).replace('/*__PDF_JS__*/', () => pdfJs);
  return { html, name: data.name };
}

const slug = (s) => (s || 'prototype').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'prototype';

// Export: ask for the name and format in a dialog, then download.
const FMT_HINT = {
  html: 'One self-contained .html file – host it anywhere or open it locally.',
  pdf: 'One page per screen (long pages stay in one piece), dropdowns on their own pages. Hotspots are clickable links.',
};
function syncFmt() {
  const fmt = new FormData($('exportForm')).get('fmt');
  $('fmtHint').textContent = FMT_HINT[fmt] || '';
  $('markRow').hidden = fmt !== 'pdf';
}
$('exportForm').addEventListener('change', syncFmt);

$('export').onclick = async () => {
  const { st } = await load();
  $('name').value = st.name || 'Prototype';
  $('progress').hidden = true;
  $('doExport').disabled = false;
  syncFmt();
  $('exportDlg').showModal();
  $('name').select();
};
$('cancelExport').onclick = () => $('exportDlg').close();
$('exportForm').onsubmit = async (e) => {
  e.preventDefault();
  const name = $('name').value.trim() || 'Prototype';
  const fmt = new FormData(e.target).get('fmt');
  await send({ cmd: 'rename', name });
  if (fmt === 'html') { $('exportDlg').close(); await downloadHtml(); return; }
  if (fmt === 'pdf') {
    // PDF takes a few seconds for long recordings: keep the dialog open with progress.
    $('doExport').disabled = true;
    $('progress').hidden = false;
    $('progress').textContent = 'Building PDF…';
    try {
      const data = await buildData();
      const blob = await outVisionPdf.buildPdf(data, {
        markLinks: $('markLinks').checked,
        onProgress: (f) => { $('progress').textContent = `Building PDF… ${Math.round(f * 100)}%`; },
      });
      download(blob, slug(data.name) + '.pdf');
      $('exportDlg').close();
    } catch (err) {
      $('progress').textContent = 'PDF failed: ' + err.message;
    } finally {
      $('doExport').disabled = false;
    }
  }
};

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function downloadHtml() {
  const { html, name } = await buildHtml();
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const a = document.createElement('a');
  a.href = url; a.download = slug(name) + '.html';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

$('preview').onclick = async () => {
  // Extension pages forbid inline scripts, so the player runs in a sandboxed page.
  const { html } = await buildHtml();
  const win = window.open(chrome.runtime.getURL('preview.html'), '_blank');
  const onReady = (e) => {
    if (e.source !== win || !e.data || e.data.type !== 'outVision-ready') return;
    removeEventListener('message', onReady);
    win.postMessage({ type: 'outVision-html', html }, '*');
  };
  addEventListener('message', onReady);
};

$('clear').onclick = async () => {
  if (confirm('Delete all captured screens? This cannot be undone.')) await send({ cmd: 'clear' });
};


let renderTimer;
chrome.storage.onChanged.addListener(() => { clearTimeout(renderTimer); renderTimer = setTimeout(render, 150); });
render();
