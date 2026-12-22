// podpod spike: can a home-screen web app behave like a podcast player on iOS?
// Everything that happens is logged with timestamps and persisted, so after a
// locked-phone test you can reopen the app and see what happened (or didn't).
'use strict';

const BASE_EPISODES = [
  { id: 'ep1', title: 'Test episode 1', src: 'audio/ep1.mp3' },
  { id: 'ep2', title: 'Test episode 2', src: 'audio/ep2.mp3', offlineable: true },
  { id: 'ep3', title: 'Test episode 3', src: 'audio/ep3.mp3' },
];
const SKIP_BACK = 15, SKIP_FWD = 30;
const STATE_KEY = 'podpod.spike.state', LOG_KEY = 'podpod.spike.log';

const TESTS = [
  ['lockIcons', 'Lock screen shows ±skip icons', 'Mode "Seek only". Play, lock the phone, look at the player. Does it show skip icons (not previous/next)? Try each mode and note what changes.'],
  ['lockSkip', 'Lock screen ±skip works', 'Locked: tap skip back / forward. The voice announces the time, so you can check the jump by ear. Was the interval 15/30 s?'],
  ['autoLocked', 'Auto-advance while locked', '"Jump to 15 s before end" on episode 1, lock immediately and wait. Does episode 2 start by itself?'],
  ['autoLong', 'Auto-advance after a long locked stretch', 'Start episode 2 from the beginning, lock, and leave the phone alone for the full 3 min. Does episode 3 start?'],
  ['airpods', 'AirPods / Bluetooth controls', 'Try play/pause and the next/previous gestures in each mode. What does each one do? (Check the log: remote actions are in orange.)'],
  ['carNow', 'Car: Now Playing screen', 'In CarPlay (or car Bluetooth): is the episode shown with title and controls? Which buttons appear?'],
  ['carWheel', 'Car: steering-wheel buttons', 'Press next/previous on the wheel in each mode. Do they skip within the episode?'],
  ['carAuto', 'Car: auto-advance while driving', 'Let an episode end while connected to the car. Does the next one start?'],
  ['resumeHours', 'Resume hours later without opening the app', 'Pause, lock, and leave the app in the background (don\'t swipe it away). After 2+ hours, press play on the lock screen, AirPods or wheel. Does it resume, with a rewind of a few seconds? The log shows whether the page was reloaded.'],
  ['interrupt', 'Interruption (call, Siri, alarm)', 'During playback, get a call or use Siri. Afterwards: does playback resume by itself, or need a tap?'],
  ['offline', 'Offline playback with seeking', '"Save episode 2 on device", turn on Airplane Mode, force-quit and reopen the app, play episode 2 and seek around.'],
  ['realFeed', 'Real podcast episode', 'Add a real episode URL from a feed you listen to, play it locked, and skip around.'],
];

// ---------- persistence ----------
function loadJSON(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function saveJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} }

const state = Object.assign(
  { index: 0, positions: {}, pausedAt: null, wasPlaying: false, mode: 'seek', custom: [], results: {}, lastAlive: null },
  loadJSON(STATE_KEY, {}),
);
let logEntries = loadJSON(LOG_KEY, []);
const save = () => saveJSON(STATE_KEY, state);

// ---------- logging ----------
const $ = (id) => document.getElementById(id);
const fmtClock = (d) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function log(msg, kind = '') {
  const entry = { t: Date.now(), msg, kind };
  logEntries.push(entry);
  if (logEntries.length > 600) logEntries = logEntries.slice(-600);
  saveJSON(LOG_KEY, logEntries);
  renderLogEntry(entry, true);
}
function renderLogEntry(e, prepend) {
  const div = document.createElement('div');
  div.className = e.kind;
  div.textContent = `${fmtClock(new Date(e.t))}  ${e.msg}`;
  const box = $('log');
  prepend ? box.prepend(div) : box.append(div);
}
function renderLog() { $('log').innerHTML = ''; [...logEntries].reverse().forEach((e) => renderLogEntry(e, false)); }

// ---------- queue ----------
const episodes = () => [
  ...BASE_EPISODES,
  ...state.custom.map((src, i) => ({ id: `custom${i}`, title: `Real episode ${i + 1}`, src })),
];
const current = () => episodes()[state.index];
const audio = $('player');
let offlineUrl = null;   // blob: URL of the saved copy of ep2, if any
let ourPause = false;    // true when *we* paused, to spot interruptions

function srcFor(ep) { return ep.offlineable && offlineUrl ? offlineUrl : ep.src; }

function loadEpisode(i, { autoplay = false, reason = '' } = {}) {
  const list = episodes();
  if (i >= list.length) { log('queue finished', 'sys'); state.index = list.length - 1; save(); return; }
  state.index = i; save();
  const ep = list[i];
  const src = srcFor(ep);
  if (!audio.paused) ourPause = true; // swapping src fires a 'pause' we caused
  audio.src = src;
  const pos = state.positions[ep.id] || 0;
  if (pos) audio.currentTime = pos; // some browsers apply this only after loadedmetadata (handled below)
  pendingSeek = pos;
  log(`load ${ep.title}${src.startsWith('blob:') ? ' (saved copy)' : ''}${reason ? ' — ' + reason : ''}`, 'sys');
  updateMetadata();
  renderQueue();
  if (autoplay) doPlay('auto-advance');
}
let pendingSeek = 0;

async function doPlay(why) {
  // smart rewind, scaled by how long we were paused
  if (state.pausedAt) {
    const gap = (Date.now() - state.pausedAt) / 1000;
    const rw = gap < 60 ? 3 : gap < 3600 ? 10 : 20;
    if (gap > 2 && audio.currentTime > 0) {
      audio.currentTime = Math.max(0, audio.currentTime - rw);
      log(`smart rewind ${rw}s (paused ${fmtDur(gap)})`, 'sys');
    }
    state.pausedAt = null; save();
  }
  try {
    await audio.play();
    log(`play() ok — ${why}`);
  } catch (err) {
    log(`play() REJECTED (${err.name}) — ${why}`, 'warn');
  }
}
function doPause(why) { ourPause = true; audio.pause(); log(`pause — ${why}`); }
function seekBy(d, why) {
  const dur = isFinite(audio.duration) ? audio.duration : Infinity;
  audio.currentTime = Math.min(Math.max(0, audio.currentTime + d), dur - 0.5);
  log(`seek ${d > 0 ? '+' : ''}${d}s → ${fmtTime(audio.currentTime)} — ${why}`);
}
function nextEpisode(why) {
  const ep = current();
  state.positions[ep.id] = audio.currentTime; // keep it: it stays "unfinished"
  loadEpisode(state.index + 1, { autoplay: true, reason: why });
}

// ---------- media session ----------
function updateMetadata() {
  if (!('mediaSession' in navigator)) return;
  const ep = current();
  navigator.mediaSession.metadata = new MediaMetadata({
    title: ep.title,
    artist: 'podpod spike',
    album: 'Test stack',
    artwork: [{ src: 'icon-512.png', sizes: '512x512', type: 'image/png' }],
  });
}
function updatePositionState() {
  if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
  if (!isFinite(audio.duration) || audio.duration <= 0) return;
  try {
    navigator.mediaSession.setPositionState({
      duration: audio.duration, playbackRate: audio.playbackRate,
      position: Math.min(audio.currentTime, audio.duration),
    });
  } catch {}
}
function setHandler(action, fn) {
  try { navigator.mediaSession.setActionHandler(action, fn); }
  catch { log(`action "${action}" not supported`, 'sys'); }
}
let lastNextAt = 0, nextTimer = null;
function applyMode() {
  if (!('mediaSession' in navigator)) { log('Media Session API missing', 'warn'); return; }
  const remote = (name, fn) => (details) => { log(`[remote] ${name}${details && details.seekOffset ? ' ' + details.seekOffset + 's' : ''}`, 'remote'); fn(details || {}); };
  setHandler('play', remote('play', () => doPlay('remote play')));
  setHandler('pause', remote('pause', () => doPause('remote pause')));
  setHandler('seekbackward', remote('seekbackward', (d) => seekBy(-(d.seekOffset || SKIP_BACK), 'remote')));
  setHandler('seekforward', remote('seekforward', (d) => seekBy(d.seekOffset || SKIP_FWD, 'remote')));
  setHandler('seekto', remote('seekto', (d) => { audio.currentTime = d.seekTime; }));
  setHandler('stop', remote('stop', () => doPause('remote stop')));
  if (state.mode === 'seek') {
    setHandler('previoustrack', null);
    setHandler('nexttrack', null);
  } else {
    setHandler('previoustrack', remote('previoustrack', () => seekBy(-SKIP_BACK, 'prev→seek')));
    setHandler('nexttrack', remote('nexttrack', () => {
      if (state.mode === 'trackAsSeek') return seekBy(SKIP_FWD, 'next→seek');
      const now = Date.now();
      if (nextTimer && now - lastNextAt < 600) {
        clearTimeout(nextTimer); nextTimer = null;
        nextEpisode('double-next');
      } else {
        lastNextAt = now;
        nextTimer = setTimeout(() => { nextTimer = null; seekBy(SKIP_FWD, 'single next→seek'); }, 600);
      }
    }));
  }
  log(`remote mapping: ${state.mode}`, 'sys');
}

// ---------- audio events ----------
let lastSaved = 0;
audio.addEventListener('loadedmetadata', () => {
  if (pendingSeek && Math.abs(audio.currentTime - pendingSeek) > 1) audio.currentTime = pendingSeek;
  pendingSeek = 0;
  log(`metadata: duration ${fmtTime(audio.duration)}`, 'sys');
  updatePositionState(); renderNow();
});
audio.addEventListener('timeupdate', () => {
  renderNow();
  const now = Date.now();
  if (now - lastSaved > 2000) {
    lastSaved = now;
    state.positions[current().id] = audio.currentTime; save();
    updatePositionState();
  }
});
audio.addEventListener('playing', () => { state.wasPlaying = true; save(); log('playing'); renderNow(); });
audio.addEventListener('pause', () => {
  state.positions[current().id] = audio.currentTime;
  if (!audio.ended) { state.pausedAt = Date.now(); state.wasPlaying = false; }
  save();
  if (!ourPause && !audio.ended) log('pause NOT requested by the app (interruption, route change, or system)', 'warn');
  ourPause = false;
  renderNow();
});
audio.addEventListener('ended', () => {
  const ep = current();
  log(`ended ${ep.title} — advancing`);
  state.positions[ep.id] = 0; // played: reset for the next test round
  save();
  loadEpisode(state.index + 1, { autoplay: true, reason: 'auto-advance' });
});
['waiting', 'stalled'].forEach((ev) => audio.addEventListener(ev, () => log(ev, 'sys')));
audio.addEventListener('seeked', updatePositionState);
audio.addEventListener('ratechange', updatePositionState);
audio.addEventListener('error', () => log(`audio error ${audio.error && audio.error.code} ${audio.error && audio.error.message || ''}`, 'warn'));

// ---------- page lifecycle ----------
document.addEventListener('visibilitychange', () => log(`visibility: ${document.visibilityState}`, 'sys'));
window.addEventListener('pagehide', (e) => log(`pagehide (persisted=${e.persisted})`, 'sys'));
window.addEventListener('pageshow', (e) => { if (e.persisted) log('pageshow from back/forward cache', 'sys'); });
document.addEventListener('freeze', () => log('freeze', 'sys'));
document.addEventListener('resume', () => log('resume', 'sys'));
window.addEventListener('online', () => log('network: online', 'sys'));
window.addEventListener('offline', () => log('network: offline', 'sys'));
setInterval(() => { state.lastAlive = Date.now(); save(); }, 5000);

// ---------- UI ----------
const fmtTime = (s) => { if (!isFinite(s)) return '–'; s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const fmtDur = (s) => (s < 90 ? `${Math.round(s)}s` : s < 5400 ? `${Math.round(s / 60)}min` : `${(s / 3600).toFixed(1)}h`);

function renderNow() {
  const ep = current();
  $('nowTitle').textContent = ep.title;
  $('nowSub').textContent = audio.currentSrc.startsWith('blob:') ? 'playing the saved copy' : ep.src;
  const d = audio.duration, c = audio.currentTime;
  $('bar').style.width = isFinite(d) && d > 0 ? `${(100 * c) / d}%` : '0';
  $('tCur').textContent = fmtTime(c);
  $('tLeft').textContent = isFinite(d) ? `–${fmtTime(d - c)}` : '–';
  $('playPause').textContent = audio.paused ? '▶' : '❚❚';
}
function renderQueue() {
  const box = $('queue'); box.innerHTML = '';
  episodes().forEach((ep, i) => {
    const row = document.createElement('div');
    const pos = state.positions[ep.id];
    row.innerHTML = `<span class="${i === state.index ? 'cur' : ''}">${i + 1}. ${ep.title}</span><span class="sub">${pos ? 'at ' + fmtTime(pos) : ''}</span>`;
    row.onclick = () => { state.positions[current().id] = audio.currentTime; loadEpisode(i, { autoplay: true, reason: 'tapped in queue' }); };
    box.append(row);
  });
}
function renderTests() {
  const box = $('tests'); box.innerHTML = '';
  TESTS.forEach(([id, title, how]) => {
    const r = state.results[id] || { r: '', note: '' };
    const el = document.createElement('div');
    el.className = 'test';
    el.innerHTML = `<b class="${r.r}">${title}</b><div class="how">${how}</div>
      <div class="res"><select><option value="">not run</option><option value="pass">pass</option><option value="partial">partial</option><option value="fail">fail</option></select>
      <input type="text" placeholder="notes"></div>`;
    const sel = el.querySelector('select'), note = el.querySelector('input');
    sel.value = r.r; note.value = r.note;
    const store = () => { state.results[id] = { r: sel.value, note: note.value }; save(); el.querySelector('b').className = sel.value; };
    sel.onchange = () => { store(); log(`result ${id}: ${sel.value}`, 'sys'); };
    note.onchange = store;
    box.append(el);
  });
}
function renderDisplayMode() {
  const standalone = !!(window.matchMedia('(display-mode: standalone)').matches || navigator.standalone);
  const b = $('displayBanner');
  b.className = 'banner' + (standalone ? ' ok' : '');
  b.textContent = standalone
    ? 'Running as a home-screen app ✓'
    : 'Running in a Safari tab. For the real test: Share → Add to Home Screen, then open it from there.';
  return standalone;
}

$('playPause').onclick = () => (audio.paused ? doPlay('tap') : doPause('tap'));
$('back').onclick = () => seekBy(-SKIP_BACK, 'tap');
$('fwd').onclick = () => seekBy(SKIP_FWD, 'tap');
$('nearEnd').onclick = () => { if (isFinite(audio.duration)) { audio.currentTime = audio.duration - 15; log('jumped to 15 s before end'); } };
$('restart').onclick = () => { state.positions = {}; state.pausedAt = null; save(); loadEpisode(0, { reason: 'restart' }); };
$('addCustom').onclick = () => {
  const url = $('customUrl').value.trim();
  if (!/^https?:\/\//.test(url)) return;
  state.custom.push(url); save(); $('customUrl').value = '';
  log(`added real episode ${url}`, 'sys'); renderQueue();
};
document.querySelectorAll('input[name=mode]').forEach((r) => {
  r.checked = r.value === state.mode;
  r.onchange = () => { state.mode = r.value; save(); applyMode(); };
});
$('clearLog').onclick = () => { logEntries = []; saveJSON(LOG_KEY, logEntries); renderLog(); };
$('copyReport').onclick = async () => {
  const lines = [
    `podpod spike report — ${new Date().toISOString()}`,
    `UA: ${navigator.userAgent}`,
    `standalone: ${renderDisplayMode()}  audioSession: ${navigator.audioSession ? navigator.audioSession.type : 'n/a'}`,
    '', 'RESULTS',
    ...TESTS.map(([id, title]) => { const r = state.results[id] || {}; return `- ${title}: ${r.r || 'not run'}${r.note ? ' — ' + r.note : ''}`; }),
    '', 'LOG',
    ...logEntries.map((e) => `${new Date(e.t).toISOString()} ${e.msg}`),
  ];
  const text = lines.join('\n');
  try { await navigator.clipboard.writeText(text); log('report copied to clipboard', 'sys'); }
  catch { prompt('Copy the report:', text); }
};

// ---------- offline copy (IndexedDB blob → blob: URL) ----------
function idb() {
  return new Promise((res, rej) => {
    const req = indexedDB.open('podpod-spike', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files');
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
async function idbOp(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('files', mode);
    const r = fn(tx.objectStore('files'));
    tx.oncomplete = () => res(r && r.result);
    tx.onerror = () => rej(tx.error);
  });
}
async function refreshOffline() {
  try {
    const blob = await idbOp('readonly', (s) => s.get('ep2'));
    if (offlineUrl) URL.revokeObjectURL(offlineUrl);
    offlineUrl = blob ? URL.createObjectURL(blob) : null;
  } catch (e) { log(`IndexedDB read failed: ${e}`, 'warn'); }
  await renderStorage();
}
async function renderStorage() {
  const kv = [];
  kv.push(['saved copy', offlineUrl ? 'episode 2 ✓' : 'none']);
  if (navigator.storage && navigator.storage.estimate) {
    const e = await navigator.storage.estimate();
    kv.push(['storage used', `${(e.usage / 1e6).toFixed(1)} MB of ${(e.quota / 1e9).toFixed(1)} GB quota`]);
  }
  if (navigator.storage && navigator.storage.persisted) kv.push(['persistent', String(await navigator.storage.persisted())]);
  kv.push(['audioSession', navigator.audioSession ? navigator.audioSession.type : 'n/a']);
  $('storage').innerHTML = kv.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('');
}
$('saveOffline').onclick = async () => {
  try {
    log('downloading episode 2…', 'sys');
    const t0 = performance.now();
    const resp = await fetch('audio/ep2.mp3', { cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    await idbOp('readwrite', (s) => s.put(blob, 'ep2'));
    if (navigator.storage && navigator.storage.persist) log(`storage.persist() → ${await navigator.storage.persist()}`, 'sys');
    log(`saved episode 2 (${(blob.size / 1e6).toFixed(2)} MB in ${Math.round(performance.now() - t0)} ms)`, 'sys');
    await refreshOffline();
    if (current().id === 'ep2') loadEpisode(state.index, { autoplay: !audio.paused, reason: 'switch to saved copy' });
  } catch (e) { log(`save failed: ${e}`, 'warn'); }
};
$('dropOffline').onclick = async () => { await idbOp('readwrite', (s) => s.delete('ep2')); log('deleted saved copy', 'sys'); await refreshOffline(); };

// ---------- boot ----------
(async function boot() {
  renderLog();
  const standalone = renderDisplayMode();
  const gap = state.lastAlive ? (Date.now() - state.lastAlive) / 1000 : null;
  log(`PAGE LOADED (fresh start${gap != null ? `; last alive ${fmtDur(gap)} ago, was ${state.wasPlaying ? 'PLAYING' : 'paused'}` : ''}) standalone=${standalone}`, 'warn');
  if (navigator.audioSession) {
    try { navigator.audioSession.type = 'playback'; log('audioSession.type = playback', 'sys'); } catch {}
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch((e) => log(`service worker failed: ${e}`, 'warn'));
  }
  state.wasPlaying = false; save();
  applyMode();
  renderTests();
  await refreshOffline();
  loadEpisode(Math.min(state.index, episodes().length - 1), { reason: 'boot' });
})();
