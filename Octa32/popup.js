// Rack32 — popup controller.

const CAP_H = 11;
const GAIN_RANGE = GAIN_MAX - GAIN_MIN;
const CURVE_DB = 20; // vertical half-range of the response window

const bay = document.getElementById('bay');
const freqRow = document.getElementById('freqRow');
const canvas = document.getElementById('curve');
const ctx2d = canvas.getContext('2d');
const readout = document.getElementById('readout');
const statusEl = document.getElementById('status');
const powerBtn = document.getElementById('power');
const powerLabel = document.getElementById('powerLabel');
const preampInput = document.getElementById('preamp');
const preampOut = document.getElementById('preampOut');
const presetSel = document.getElementById('preset');

let state = { enabled: false, preamp: 0, gains: FLAT.slice(), preset: 'flat' };
let currentTabId = null;
let capturedTabId = null;
const faders = [];

/* ---------------- messaging ---------------- */

function send(type, extra) {
  return chrome.runtime.sendMessage(Object.assign({ target: 'background', type }, extra || {}));
}

let pushTimer = null;
function pushSettings() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    send('settings', { patch: { preamp: state.preamp, gains: state.gains, preset: state.preset } });
  }, 50);
}

// Power actions read state back from the background, so any fader move still
// sitting in the debounce has to land first or it would be overwritten.
function flushSettings() {
  if (!pushTimer) return Promise.resolve();
  clearTimeout(pushTimer);
  pushTimer = null;
  return send('settings', { patch: { preamp: state.preamp, gains: state.gains, preset: state.preset } });
}

/* ---------------- faders ---------------- */

function buildFaders() {
  BAND_FREQS.forEach((freq, i) => {
    const el = document.createElement('div');
    el.className = 'fader';
    el.tabIndex = 0;
    el.setAttribute('role', 'slider');
    el.setAttribute('aria-label', BAND_LABELS[i] + ' hertz');
    el.setAttribute('aria-valuemin', GAIN_MIN);
    el.setAttribute('aria-valuemax', GAIN_MAX);
    el.innerHTML = '<div class="slot"></div><div class="mid"></div><div class="fill"></div><div class="cap"></div>';
    bay.appendChild(el);
    faders.push({
      el,
      fill: el.querySelector('.fill'),
      cap: el.querySelector('.cap')
    });

    const label = document.createElement('div');
    label.className = 'freq' + (/^(100|1k|10k)$/.test(BAND_LABELS[i]) ? ' decade' : '');
    label.textContent = BAND_LABELS[i];
    freqRow.appendChild(label);
  });
}

function renderFader(i) {
  const f = faders[i];
  const value = state.gains[i];
  const height = f.el.clientHeight || 156;
  const travel = height - CAP_H;
  const top = ((GAIN_MAX - value) / GAIN_RANGE) * travel;
  const zero = ((GAIN_MAX - 0) / GAIN_RANGE) * travel + CAP_H / 2;
  const centre = top + CAP_H / 2;

  f.cap.style.top = top + 'px';
  f.fill.style.top = Math.min(zero, centre) + 'px';
  f.fill.style.height = Math.abs(zero - centre) + 'px';
  f.el.setAttribute('aria-valuenow', value);
  f.el.setAttribute('aria-valuetext', formatDb(value) + ' dB at ' + BAND_LABELS[i] + ' hertz');
}

function renderAllFaders() {
  for (let i = 0; i < faders.length; i++) renderFader(i);
}

function formatDb(v) {
  const n = Math.abs(v) < 0.05 ? 0 : v;
  return (n > 0 ? '+' : n < 0 ? '\u2212' : '') + Math.abs(n).toFixed(1);
}

function showReadout(i) {
  readout.textContent = BAND_LABELS[i] + ' Hz \u00b7 ' + formatDb(state.gains[i]) + ' dB';
}

function setGain(i, value, opts) {
  let v = Math.max(GAIN_MIN, Math.min(GAIN_MAX, value));
  v = Math.round(v * 2) / 2;
  if (Math.abs(v) < 0.75 && !(opts && opts.noSnap)) v = 0;
  if (state.gains[i] === v) return;
  state.gains[i] = v;
  state.preset = 'custom';
  renderFader(i);
  drawCurve();
  showReadout(i);
  pushSettings();
  syncPresetSelect();
}

function valueFromPoint(faderEl, clientY) {
  const rect = faderEl.getBoundingClientRect();
  const travel = rect.height - CAP_H;
  const pos = Math.max(0, Math.min(travel, clientY - rect.top - CAP_H / 2));
  return GAIN_MAX - (pos / travel) * GAIN_RANGE;
}

/* ---------------- drag painting ---------------- */

let painting = false;
let rects = [];

function cacheRects() {
  rects = faders.map((f) => f.el.getBoundingClientRect());
}

function indexAtX(clientX) {
  for (let i = 0; i < rects.length; i++) {
    if (clientX >= rects[i].left - 0.5 && clientX <= rects[i].right + 0.5) return i;
  }
  return -1;
}

bay.addEventListener('pointerdown', (e) => {
  const faderEl = e.target.closest('.fader');
  if (!faderEl) return;
  cacheRects();
  painting = true;
  bay.setPointerCapture(e.pointerId);
  const i = faders.findIndex((f) => f.el === faderEl);
  faders[i].el.classList.add('active');
  setGain(i, valueFromPoint(faderEl, e.clientY));
  e.preventDefault();
});

bay.addEventListener('pointermove', (e) => {
  if (!painting) {
    const faderEl = e.target.closest('.fader');
    if (faderEl) showReadout(faders.findIndex((f) => f.el === faderEl));
    return;
  }
  const i = indexAtX(e.clientX);
  if (i < 0) return;
  faders.forEach((f) => f.el.classList.remove('active'));
  faders[i].el.classList.add('active');
  setGain(i, valueFromPoint(faders[i].el, e.clientY));
});

function endPaint(e) {
  if (!painting) return;
  painting = false;
  faders.forEach((f) => f.el.classList.remove('active'));
  try { bay.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
}

bay.addEventListener('pointerup', endPaint);
bay.addEventListener('pointercancel', endPaint);
bay.addEventListener('mouseleave', () => { if (!painting) readout.textContent = '\u2014'; });

bay.addEventListener('dblclick', (e) => {
  const faderEl = e.target.closest('.fader');
  if (!faderEl) return;
  setGain(faders.findIndex((f) => f.el === faderEl), 0);
});

bay.addEventListener('keydown', (e) => {
  const faderEl = e.target.closest('.fader');
  if (!faderEl) return;
  const i = faders.findIndex((f) => f.el === faderEl);
  const steps = { ArrowUp: 0.5, ArrowDown: -0.5, PageUp: 3, PageDown: -3 };
  if (e.key in steps) {
    setGain(i, state.gains[i] + steps[e.key], { noSnap: true });
    e.preventDefault();
  } else if (e.key === 'Home') {
    setGain(i, 0);
    e.preventDefault();
  }
});

/* ---------------- response curve ---------------- */

const CURVE_POINTS = 240;
const curveFreqs = new Float32Array(CURVE_POINTS);
for (let i = 0; i < CURVE_POINTS; i++) {
  const t = i / (CURVE_POINTS - 1);
  curveFreqs[i] = 16 * Math.pow(22050 / 16, t);
}

let offline = null;
let responseFilters = null;

function ensureResponseFilters() {
  if (responseFilters) return;
  offline = new OfflineAudioContext(1, 128, 48000);
  responseFilters = BAND_FREQS.map((freq) => {
    const f = offline.createBiquadFilter();
    f.type = 'peaking';
    f.frequency.value = freq;
    f.Q.value = BAND_Q;
    return f;
  });
}

function computeResponse() {
  ensureResponseFilters();
  const mag = new Float32Array(CURVE_POINTS);
  const phase = new Float32Array(CURVE_POINTS);
  const total = new Float32Array(CURVE_POINTS).fill(1);

  responseFilters.forEach((f, i) => {
    f.gain.value = state.gains[i];
    f.getFrequencyResponse(curveFreqs, mag, phase);
    for (let p = 0; p < CURVE_POINTS; p++) total[p] *= mag[p];
  });

  const db = new Float32Array(CURVE_POINTS);
  for (let p = 0; p < CURVE_POINTS; p++) {
    db[p] = 20 * Math.log10(Math.max(total[p], 1e-6)) + state.preamp;
  }
  return db;
}

function xForFreq(freq, w) {
  return (Math.log(freq / 16) / Math.log(22050 / 16)) * w;
}

function yForDb(db, h) {
  return h / 2 - (db / CURVE_DB) * (h / 2);
}

function drawCurve() {
  const dpr = window.devicePixelRatio || 1;
  const w = 704;
  const h = 104;
  if (canvas.width !== w * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx2d.clearRect(0, 0, w, h);

  // grid
  ctx2d.strokeStyle = 'rgba(185,179,165,0.09)';
  ctx2d.lineWidth = 1;
  [-18, -12, -6, 6, 12, 18].forEach((db) => {
    const y = Math.round(yForDb(db, h)) + 0.5;
    ctx2d.beginPath();
    ctx2d.moveTo(0, y);
    ctx2d.lineTo(w, y);
    ctx2d.stroke();
  });
  [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].forEach((f) => {
    const x = Math.round(xForFreq(f, w)) + 0.5;
    ctx2d.beginPath();
    ctx2d.moveTo(x, 0);
    ctx2d.lineTo(x, h);
    ctx2d.stroke();
  });

  // 0 dB line
  ctx2d.strokeStyle = 'rgba(185,179,165,0.28)';
  const zeroY = Math.round(yForDb(0, h)) + 0.5;
  ctx2d.beginPath();
  ctx2d.moveTo(0, zeroY);
  ctx2d.lineTo(w, zeroY);
  ctx2d.stroke();

  const db = computeResponse();

  // filled area
  ctx2d.beginPath();
  ctx2d.moveTo(0, zeroY);
  for (let i = 0; i < CURVE_POINTS; i++) {
    ctx2d.lineTo((i / (CURVE_POINTS - 1)) * w, yForDb(db[i], h));
  }
  ctx2d.lineTo(w, zeroY);
  ctx2d.closePath();
  ctx2d.fillStyle = 'rgba(232,163,61,0.13)';
  ctx2d.fill();

  // trace
  ctx2d.beginPath();
  for (let i = 0; i < CURVE_POINTS; i++) {
    const x = (i / (CURVE_POINTS - 1)) * w;
    const y = yForDb(db[i], h);
    if (i === 0) ctx2d.moveTo(x, y);
    else ctx2d.lineTo(x, y);
  }
  ctx2d.strokeStyle = '#e8a33d';
  ctx2d.lineWidth = 1.6;
  ctx2d.shadowColor = 'rgba(232,163,61,0.55)';
  ctx2d.shadowBlur = 6;
  ctx2d.stroke();
  ctx2d.shadowBlur = 0;

  updateTrimHint(db);
}

let peakDb = 0;
function updateTrimHint(db) {
  peakDb = 0;
  for (let i = 0; i < db.length; i++) if (db[i] > peakDb) peakDb = db[i];
  const trim = document.getElementById('trim');
  trim.style.color = peakDb > 0.5 ? '#e8a33d' : '';
  trim.title = peakDb > 0.5
    ? 'Peak is +' + peakDb.toFixed(1) + ' dB. Trim the preamp to avoid clipping.'
    : 'Headroom is fine.';
}

/* ---------------- presets, preamp, power ---------------- */

function buildPresetSelect() {
  const custom = document.createElement('option');
  custom.value = 'custom';
  custom.textContent = 'Custom';
  presetSel.appendChild(custom);
  Object.keys(PRESETS).forEach((key) => {
    const opt = document.createElement('option');
    opt.value = key;
    opt.textContent = PRESET_LABELS[key];
    presetSel.appendChild(opt);
  });
}

function syncPresetSelect() {
  presetSel.value = state.preset in PRESETS ? state.preset : 'custom';
}

presetSel.addEventListener('change', () => {
  const key = presetSel.value;
  if (!(key in PRESETS)) return;
  state.gains = PRESETS[key].slice();
  state.preset = key;
  renderAllFaders();
  drawCurve();
  pushSettings();
});

document.getElementById('reset').addEventListener('click', () => {
  state.gains = FLAT.slice();
  state.preamp = 0;
  state.preset = 'flat';
  preampInput.value = 0;
  preampOut.textContent = '0.0 dB';
  syncPresetSelect();
  renderAllFaders();
  drawCurve();
  pushSettings();
});

document.getElementById('trim').addEventListener('click', () => {
  const target = Math.round((state.preamp - Math.max(0, peakDb)) * 2) / 2;
  state.preamp = Math.max(PREAMP_MIN, Math.min(PREAMP_MAX, target));
  preampInput.value = state.preamp;
  preampOut.textContent = formatDb(state.preamp) + ' dB';
  drawCurve();
  pushSettings();
});

preampInput.addEventListener('input', () => {
  state.preamp = parseFloat(preampInput.value);
  preampOut.textContent = formatDb(state.preamp) + ' dB';
  drawCurve();
  pushSettings();
});

powerBtn.addEventListener('click', async () => {
  try {
    await flushSettings();
    if (capturedTabId === currentTabId && capturedTabId !== null) {
      applyStatus(await send('stop'));
    } else {
      applyStatus(await send('start', { tabId: currentTabId }));
    }
  } catch (err) {
    showError(err);
  }
});

function showError(err) {
  const text = String(err && err.message ? err.message : err);
  statusEl.className = 'status error';
  statusEl.textContent = /chrome:|extension gallery|cannot be captured|Cannot access/i.test(text)
    ? 'This page cannot be captured. Open a normal http(s) tab.'
    : text;
}

function applyStatus(res) {
  if (!res) return;
  if (res.error) {
    showError(res.error);
    capturedTabId = null;
    powerBtn.setAttribute('aria-pressed', 'false');
    powerLabel.textContent = 'Turn on';
    return;
  }
  if (res.state) {
    state = Object.assign(state, res.state);
    preampInput.value = state.preamp;
    preampOut.textContent = formatDb(state.preamp) + ' dB';
    syncPresetSelect();
    renderAllFaders();
    drawCurve();
  }
  capturedTabId = res.capturedTabId === undefined ? capturedTabId : res.capturedTabId;

  const onThisTab = capturedTabId !== null && capturedTabId === currentTabId;
  powerBtn.setAttribute('aria-pressed', String(onThisTab));
  powerLabel.textContent = onThisTab ? 'Turn off' : capturedTabId !== null ? 'Move here' : 'Turn on';
  statusEl.className = 'status' + (capturedTabId !== null ? ' live' : '');
  statusEl.textContent = onThisTab
    ? 'Processing this tab'
    : capturedTabId !== null
      ? 'Running on another tab'
      : 'Off \u2014 audio plays untouched';
}

/* ---------------- boot ---------------- */

(async function init() {
  buildFaders();
  buildPresetSelect();

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTabId = tab ? tab.id : null;

  renderAllFaders();
  drawCurve();

  try {
    applyStatus(await send('status'));
  } catch (err) {
    showError(err);
  }
})();
