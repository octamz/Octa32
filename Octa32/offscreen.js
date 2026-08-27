// Rack32 — audio engine.
// Captured tab audio is muted at the source by Chrome, so this graph is
// responsible for playing it back. If the graph dies, the tab goes silent,
// which is why every failure path tears the capture down cleanly.

let stream = null;
let audioCtx = null;
let sourceNode = null;
let preampNode = null;
let filters = [];

const RAMP = 0.03; // seconds — avoids zipper noise on fader moves

function dbToLinear(db) {
  return Math.pow(10, db / 20);
}

function buildGraph(mediaStream, preampDb, gains) {
  audioCtx = new AudioContext();
  sourceNode = audioCtx.createMediaStreamSource(mediaStream);

  preampNode = audioCtx.createGain();
  preampNode.gain.value = dbToLinear(preampDb || 0);

  filters = BAND_FREQS.map((freq, i) => {
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'peaking';
    filter.frequency.value = freq;
    filter.Q.value = BAND_Q;
    filter.gain.value = gains && typeof gains[i] === 'number' ? gains[i] : 0;
    return filter;
  });

  let node = sourceNode.connect(preampNode);
  for (const filter of filters) {
    node = node.connect(filter);
  }
  node.connect(audioCtx.destination);
}

function updateGraph(preampDb, gains) {
  if (!audioCtx) return;
  const t = audioCtx.currentTime;
  if (typeof preampDb === 'number' && preampNode) {
    preampNode.gain.setTargetAtTime(dbToLinear(preampDb), t, RAMP);
  }
  if (Array.isArray(gains)) {
    filters.forEach((filter, i) => {
      if (typeof gains[i] === 'number') {
        filter.gain.setTargetAtTime(gains[i], t, RAMP);
      }
    });
  }
}

function teardown() {
  try {
    if (stream) stream.getTracks().forEach((track) => track.stop());
  } catch (e) { /* track already gone */ }
  try {
    if (audioCtx) audioCtx.close();
  } catch (e) { /* context already closed */ }
  stream = null;
  audioCtx = null;
  sourceNode = null;
  preampNode = null;
  filters = [];
}

function notifyStreamEnded() {
  chrome.runtime.sendMessage({ target: 'background', type: 'streamEnded' }).catch(() => {});
}

async function start(msg) {
  teardown();
  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: msg.streamId
      }
    },
    video: false
  });

  const track = stream.getAudioTracks()[0];
  if (track) track.addEventListener('ended', notifyStreamEnded);

  buildGraph(stream, msg.preamp, msg.gains);
  if (audioCtx.state === 'suspended') await audioCtx.resume();
}

const handlers = {
  async start(msg) {
    try {
      await start(msg);
      return { ok: true };
    } catch (err) {
      teardown();
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  },

  async update(msg) {
    updateGraph(msg.preamp, msg.gains);
    return { ok: true };
  },

  async stop() {
    teardown();
    return { ok: true };
  }
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'offscreen') return;
  const handler = handlers[msg.type];
  if (!handler) return;
  handler(msg)
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: String(err) }));
  return true;
});
