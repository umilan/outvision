// Sandboxed page (see manifest "sandbox"): inline scripts are allowed here,
// unlike normal extension pages. The editor posts the exported HTML to us.
addEventListener('message', (e) => {
  if (!e.data || e.data.type !== 'outVision-html') return;
  document.open();
  document.write(e.data.html);
  document.close();
});
if (window.opener) window.opener.postMessage({ type: 'outVision-ready' }, '*');
