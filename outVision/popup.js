const $ = (id) => document.getElementById(id);

const ICON = {
  rec: '<svg class="ico" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="currentColor"/></svg>',
  stop: '<svg class="ico" viewBox="0 0 12 12"><rect x="1" y="1" width="10" height="10" rx="2" fill="currentColor"/></svg>',
  pause: '<svg class="ico" viewBox="0 0 12 12"><rect x="1.5" y="1" width="3.2" height="10" rx="1" fill="currentColor"/><rect x="7.3" y="1" width="3.2" height="10" rx="1" fill="currentColor"/></svg>',
  trash: '<svg class="ico" viewBox="0 0 12 12"><path d="M1.5 3h9M4.5 3V1.8h3V3M2.6 3l.6 7.4c0 .5.4.8.8.8h4c.4 0 .8-.3.8-.8L9.4 3" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  play: '<svg class="ico" viewBox="0 0 12 12"><path d="M2.5 1.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L3.4.7a.6.6 0 0 0-.9.5z" fill="currentColor"/></svg>',
};

let state = null;

async function render() {
  ({ state } = await chrome.storage.local.get('state'));
  const rec = !!(state && state.recording);
  const paused = rec && !!state.paused;
  const n = state ? state.order.length : 0;
  $('dot').className = 'dot' + (paused ? ' paused' : rec ? ' rec' : '');
  $('status').textContent = paused ? 'Paused' : rec ? 'Recording…' : 'Not recording';
  $('count').textContent = `${n} screen${n === 1 ? '' : 's'} captured`;
  // Red primary: Stop while a session is open, otherwise Start / Continue.
  $('main').innerHTML = rec ? `${ICON.stop} Stop` : `${ICON.rec} ${n ? 'Continue recording' : 'Start recording'}`;
  // Secondary: Pause / Resume, only during a session.
  $('pause').hidden = !rec;
  $('pause').innerHTML = paused ? `${ICON.play} Resume` : `${ICON.pause} Pause`;
  // Tertiary: Discard, whenever there is something to throw away.
  $('discard').hidden = !rec && !n;
  if (!armed) $('discard').innerHTML = `${ICON.trash} Discard`;
}

$('main').onclick = async () => {
  const rec = !!(state && state.recording);
  // Stop opens the review page (done by the background, so the shortcut does it too).
  await chrome.runtime.sendMessage({ cmd: rec ? 'stop' : 'start' });
  window.close();
};
$('pause').onclick = async () => {
  await chrome.runtime.sendMessage({ cmd: state && state.paused ? 'start' : 'pause' });
  window.close();
};
// Discard deletes everything, so it needs a second click within 3 s.
let armed = false, armTimer;
$('discard').onclick = async () => {
  if (!armed) {
    armed = true;
    $('discard').classList.add('armed');
    $('discard').innerHTML = `${ICON.trash} Sure?`;
    armTimer = setTimeout(() => { armed = false; $('discard').classList.remove('armed'); render(); }, 3000);
    return;
  }
  clearTimeout(armTimer);
  await chrome.runtime.sendMessage({ cmd: 'discard' });
  window.close();
};
$('editor').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('editor.html') });
chrome.storage.onChanged.addListener(render);
render();
