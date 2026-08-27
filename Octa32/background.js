importScripts('bands.js');

const OFFSCREEN_PATH = 'offscreen.html';

// The service worker can be shut down at any time while the offscreen
// document keeps playing audio, so the captured tab is kept in session
// storage rather than only in memory.
let capturedTabId = null;
let creatingOffscreen = null;

async function getCapturedTabId() {
  if (capturedTabId !== null) return capturedTabId;
  const { captured } = await chrome.storage.session.get('captured');
  capturedTabId = typeof captured === 'number' ? captured : null;
  return capturedTabId;
}

async function setCapturedTabId(id) {
  capturedTabId = id;
  if (id === null) await chrome.storage.session.remove('captured');
  else await chrome.storage.session.set({ captured: id });
}

async function getState() {
  const stored = await chrome.storage.local.get('eq');
  return Object.assign({}, DEFAULT_STATE, stored.eq || {});
}

async function saveState(patch) {
  const next = Object.assign(await getState(), patch);
  await chrome.storage.local.set({ eq: next });
  return next;
}

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)]
  });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['USER_MEDIA'],
    justification: 'Runs the equalizer on captured tab audio and plays it back.'
  });
  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function closeOffscreen() {
  if (await hasOffscreen()) await chrome.offscreen.closeDocument();
}

function toOffscreen(message) {
  return chrome.runtime.sendMessage(Object.assign({ target: 'offscreen' }, message));
}

async function setBadge(on) {
  await chrome.action.setBadgeText({ text: on ? 'ON' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#E8A33D' });
  if (chrome.action.setBadgeTextColor) {
    await chrome.action.setBadgeTextColor({ color: '#17191C' }).catch(() => {});
  }
}

async function startCapture(tabId) {
  const current = await getCapturedTabId();
  if (current !== null && current !== tabId) await stopCapture();

  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  await ensureOffscreen();

  const state = await getState();
  const result = await toOffscreen({
    type: 'start',
    streamId,
    preamp: state.preamp,
    gains: state.gains
  });

  if (!result || !result.ok) {
    await closeOffscreen();
    throw new Error((result && result.error) || 'Could not start audio processing.');
  }

  await setCapturedTabId(tabId);
  await saveState({ enabled: true });
  await setBadge(true);
  return tabId;
}

async function stopCapture() {
  if (await hasOffscreen()) {
    await toOffscreen({ type: 'stop' }).catch(() => {});
    await closeOffscreen();
  }
  await setCapturedTabId(null);
  await saveState({ enabled: false });
  await setBadge(false);
}

const handlers = {
  async status() {
    let captured = await getCapturedTabId();
    if (captured !== null && !(await hasOffscreen())) {
      captured = null;
      await setCapturedTabId(null);
      await saveState({ enabled: false });
      await setBadge(false);
    }
    return { state: await getState(), capturedTabId: captured };
  },

  async start(msg) {
    const tabId = await startCapture(msg.tabId);
    return { state: await getState(), capturedTabId: tabId };
  },

  async stop() {
    await stopCapture();
    return { state: await getState(), capturedTabId: null };
  },

  async settings(msg) {
    const state = await saveState(msg.patch);
    const captured = await getCapturedTabId();
    if (captured !== null) {
      await toOffscreen({ type: 'update', preamp: state.preamp, gains: state.gains }).catch(() => {});
    }
    return { state, capturedTabId: captured };
  },

  // Sent by the offscreen document when the media track ends: the tab was
  // closed, navigated away, or the audio device disappeared.
  async streamEnded() {
    await stopCapture();
    return { ok: true };
  }
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== 'background') return;
  const handler = handlers[msg.type];
  if (!handler) return;
  handler(msg)
    .then(sendResponse)
    .catch((err) => sendResponse({ error: String(err && err.message ? err.message : err) }));
  return true; // keeps the channel open for the async reply
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if ((await getCapturedTabId()) === tabId) await stopCapture();
});

chrome.runtime.onStartup.addListener(async () => {
  await setCapturedTabId(null);
  await saveState({ enabled: false });
  await setBadge(false);
});

chrome.runtime.onInstalled.addListener(async () => {
  await setCapturedTabId(null);
  await saveState({ enabled: false });
  await setBadge(false);
});
