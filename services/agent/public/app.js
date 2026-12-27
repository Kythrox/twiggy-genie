/* Genie client. Plain ES modules, no framework, no build step.
   Every food fact comes from the agent runtime, which calls the MCP server. */
import { createMascot, mascotMarkup, mascotMiniMarkup } from './js/mascot.js';
import { settleState, stateForTool } from './js/genie-state.js';
import { burst } from './js/motion.js';
import { escapeHtml, rupees } from './js/dom.js';
import { cardsHtmlForTurn } from './js/cards.js';
import { addIntentForDish, artworkFor } from './js/cards-data.js';
import { createSpeaker, createVoice, voiceSupported } from './js/voice.js';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Pune', 'Chennai'];
const ALLERGENS = [
  ['dairy', 'Dairy'],
  ['egg', 'Egg'],
  ['gluten', 'Gluten'],
  ['peanut', 'Peanut'],
  ['shellfish', 'Shellfish'],
  ['soy', 'Soy'],
  ['tree_nut', 'Tree nut'],
];
const DIET_LABEL = {
  veg: 'Vegetarian',
  jain: 'Jain',
  eggetarian: 'Eggetarian',
  nonveg: 'Non-vegetarian',
};
const LIFECYCLE = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const STATUS_LABEL = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};
const EVENT_FOR_STATUS = {
  PLACED: 'ORDER_PLACED',
  ACCEPTED: 'ORDER_ACCEPTED',
  PREPARING: 'ORDER_PREPARING',
  OUT_FOR_DELIVERY: 'ORDER_OUT_FOR_DELIVERY',
  DELIVERED: 'ORDER_DELIVERED',
};
const SUGGESTIONS = [
  'Something spicy under ₹300, no peanuts, vegetarian',
  'Jain dinner in Pune under ₹600',
  'Quick lunch in 25 minutes',
  'Track my order',
];

const state = {
  user: null,
  mode: null,
  cart: null,
  pending: null,
  turns: [],
  activity: [],
  streaming: false,
  view: 'chat',
  orders: [],
  activeOrderId: null,
  track: null,
  bulkAck: false,
  authTab: 'login',
  loadingOrders: false,
  mascot: null,
  authMascot: null,
  modalMascot: null,
  lastTool: null,
  placed: false,
  restoreTimer: 0,
  failedTurn: false,
  cartSeen: null,
  pendingAddDish: null,
  pendingTimer: 0,
  voice: {
    supported: voiceSupported(),
    listening: false,
    heard: false,
    tts: false,
    recognizer: null,
    speaker: null,
  },
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function kolkata(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });
}

function inline(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

/** Minimal, escaped markdown: paragraphs, bullets, numbered lists, bold, inline code. */
function renderMarkdown(text) {
  const lines = escapeHtml(text).split('\n');
  let html = '';
  let list = null;
  const closeList = () => {
    if (list) {
      html += `</${list}>`;
      list = null;
    }
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-•]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+\.\s+(.*)$/);
    if (bullet || numbered) {
      const type = bullet ? 'ul' : 'ol';
      if (list !== type) {
        closeList();
        html += `<${type}>`;
        list = type;
      }
      html += `<li>${inline((bullet || numbered)[1])}</li>`;
      continue;
    }
    closeList();
    if (!line.trim()) continue;
    html += `<p>${inline(line)}</p>`;
  }
  closeList();
  return html;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method || 'GET',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: 'same-origin',
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const error = new Error(data?.error?.message || `Request failed (${response.status}).`);
    error.code = data?.error?.code;
    error.details = data?.error?.details;
    throw error;
  }
  return data;
}

/** Announce a short status to a screen reader. Nothing visual changes. */
function announce(message) {
  const node = $('#announcer');
  if (!node) return;
  node.textContent = '';
  window.setTimeout(() => {
    node.textContent = message;
  }, 60);
}

function toast(message, kind = 'info') {
  const node = $('#toast');
  node.textContent = message;
  node.className = kind === 'error' ? 'toast error' : 'toast';
  node.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    node.hidden = true;
  }, 3800);
  announce(message);
}

function openModal({ title, body, primary, onPrimary }) {
  state.modalMascot ??= createMascot($('#modal-genie'));
  state.modalMascot.set('placed', { retrigger: true });
  $('#modal-title').textContent = title;
  $('#modal-body').textContent = body;
  const button = $('#modal-primary');
  button.textContent = primary;
  button.onclick = () => {
    closeModal();
    onPrimary?.();
  };
  $('#modal').hidden = false;
  // The dialog must be visible before the sparks start, or their animations finish unseen.
  window.requestAnimationFrame(() => {
    burst($('#modal-genie'), { count: 26, spread: 104 });
  });
}

function closeModal() {
  $('#modal').hidden = true;
  state.modalMascot?.destroy();
  state.modalMascot = null;
  state.placed = false;
  settleGenie();
}

/* ------------------------------------------------------------------ */
/* Static form setup                                                   */
/* ------------------------------------------------------------------ */

function fillStaticOptions() {
  for (const id of ['#register-city', '#demo-city', '#profile-city']) {
    const select = $(id);
    if (!select) continue;
    select.innerHTML = CITIES.map((city) => `<option value="${city}">${city}</option>`).join('');
  }
  $('#profile-city').insertAdjacentHTML('afterbegin', '<option value="">Not set</option>');

  for (const [containerId, prefix] of [
    ['#register-allergens', 'register'],
    ['#profile-allergens', 'profile'],
  ]) {
    const container = $(containerId);
    if (!container) continue;
    container.innerHTML = ALLERGENS.map(
      ([value, label]) => `
      <label class="check">
        <input type="checkbox" id="${prefix}-allergen-${value}" value="${value}" />
        <span>${label}</span>
      </label>`,
    ).join('');
  }
}

function setSuggestionsVisible(visible) {
  const container = $('#suggestions');
  container.innerHTML = visible
    ? SUGGESTIONS.map(
        (prompt) =>
          `<button class="suggestion" type="button" data-prompt="${escapeHtml(prompt)}">${escapeHtml(
            prompt,
          )}</button>`,
      ).join('')
    : '';
}

/* ------------------------------------------------------------------ */
/* Auth                                                               */
/* ------------------------------------------------------------------ */

function showAuth() {
  $('#auth').hidden = false;
  $('#app').hidden = true;
  state.authMascot?.set('greeting', { retrigger: true });
}

async function enterApp(sessionState) {
  applyState(sessionState, { replaceTurns: true, replaceCart: true });
  $('#auth').hidden = true;
  $('#app').hidden = false;
  switchView('chat');
  setGenie(sessionState.pending ? 'awaiting' : 'greeting');
}

function setAuthTab(tab) {
  state.authTab = tab;
  $$('.auth-tabs button').forEach((button) =>
    button.classList.toggle('is-active', button.dataset.tab === tab),
  );
  $('#login-form').hidden = tab !== 'login';
  $('#register-form').hidden = tab !== 'register';
}

async function submitLogin(event) {
  event.preventDefault();
  const errorNode = $('#login-error');
  errorNode.textContent = '';
  const button = $('#login-form button[type="submit"]');
  button.disabled = true;
  try {
    await api('/api/auth/login', {
      method: 'POST',
      body: {
        email: $('#login-email').value.trim(),
        password: $('#login-password').value,
      },
    });
    await loadState();
  } catch (error) {
    errorNode.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function submitRegister(event) {
  event.preventDefault();
  const errorNode = $('#register-error');
  errorNode.textContent = '';
  const button = $('#register-form button[type="submit"]');
  button.disabled = true;
  const budget = Number($('#register-budget').value);
  try {
    await api('/api/auth/register', {
      method: 'POST',
      body: {
        email: $('#register-email').value.trim(),
        password: $('#register-password').value,
        displayName: $('#register-name').value.trim() || undefined,
        diet: $('#register-diet').value,
        allergens: selectedAllergens('#register-allergens'),
        city: $('#register-city').value,
        addressLine: $('#register-address').value.trim() || undefined,
        ...(budget > 0 ? { budget } : {}),
      },
    });
    await loadState();
  } catch (error) {
    errorNode.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function startDemo() {
  const errorNode = $('#demo-error');
  errorNode.textContent = '';
  const button = $('#demo-button');
  button.disabled = true;
  try {
    await api('/api/auth/demo', {
      method: 'POST',
      body: {
        diet: $('#demo-diet').value,
        city: $('#demo-city').value,
        addressLine: $('#demo-address').value.trim() || undefined,
      },
    });
    await loadState();
  } catch (error) {
    errorNode.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function selectedAllergens(containerId) {
  return $$(`${containerId} input:checked`).map((input) => input.value);
}

/* ------------------------------------------------------------------ */
/* State                                                              */
/* ------------------------------------------------------------------ */

function applyState(snapshot, options = {}) {
  if (snapshot.user) state.user = snapshot.user;
  if (snapshot.mode) state.mode = snapshot.mode;
  if (snapshot.cart !== undefined) state.cart = snapshot.cart;
  if (snapshot.pending !== undefined) {
    if (state.pending && !snapshot.pending) state.bulkAck = false;
    state.pending = snapshot.pending;
  }
  if (snapshot.turns && (options.replaceTurns || options.replaceCart)) {
    state.turns = snapshot.turns;
    renderTurns();
  } else if (snapshot.turns) {
    state.turns = snapshot.turns;
  }

  renderHeader();
  renderCart();
}

async function loadState() {
  const snapshot = await api('/api/state');
  await enterApp(snapshot);
  if (state.view === 'orders') loadOrders();
}

function renderHeader() {
  const profile = state.user?.profile;
  $('#chip-city').textContent = profile?.city || 'City not set';
  $('#chip-diet').textContent = profile ? DIET_LABEL[profile.diet] || profile.diet : 'No diet';
  $('#chip-diet').classList.toggle('accent', Boolean(profile?.allergens?.length));
  $('#mode-label').textContent = state.mode || 'Agent';
  const initials = (state.user?.displayName || state.user?.email || 'G')
    .trim()
    .slice(0, 1)
    .toUpperCase();
  $('#avatar').textContent = initials;
}

/* ------------------------------------------------------------------ */
/* Chat                                                               */
/* ------------------------------------------------------------------ */

function assistantOrb() {
  return mascotMiniMarkup();
}

/* Zaffi only shows states the runtime reported. */
function setGenie(name, options) {
  state.mascot?.set(name, options);
}

function settleGenie() {
  setGenie(
    settleState({
      streaming: state.streaming,
      pending: Boolean(state.pending),
      placed: state.placed,
      failed: state.failedTurn,
      tool: state.lastTool,
    }),
  );
}

function flashGenie(name, ms = 1100) {
  window.clearTimeout(state.restoreTimer);
  setGenie(name);
  state.restoreTimer = window.setTimeout(settleGenie, ms);
}

function renderTurns() {
  const container = $('#messages');
  container.innerHTML = '';
  if (state.turns.length === 0) {
    container.innerHTML = `
      <div class="empty">
        <div class="genie-figure welcome-genie" data-state="greeting">${mascotMarkup()}</div>
        <strong style="margin-top:14px">What are we eating?</strong>
        Tell Genie your budget, diet, allergens and timing. It searches real restaurants, builds the
        cart and prepares the order summary — then waits for your approval.
      </div>`;
    setSuggestionsVisible(true);
    return;
  }
  for (const turn of state.turns) appendTurn(turn);
  setSuggestionsVisible(true);
  scrollMessages();
}

function appendTurn(turn) {
  const container = $('#messages');
  if (turn.role === 'user') {
    const node = document.createElement('div');
    node.className = 'msg msg-user';
    node.innerHTML = `<div class="msg-body">${escapeHtml(turn.text)}</div>`;
    container.append(node);
    return node;
  }
  const node = document.createElement('div');
  node.className = 'msg msg-assistant';
  node.innerHTML = `
    <div class="msg-orb">${assistantOrb()}</div>
    <div class="msg-body">
      <div class="msg-text">${renderMarkdown(turn.text || '')}</div>
      ${cardsHtmlForTurn(turn)}
      ${
        turn.tools?.length
          ? `<div class="msg-meta"><span class="pill">${
              turn.tools.length
            } tool call${turn.tools.length === 1 ? '' : 's'}</span></div>`
          : ''
      }
    </div>`;
  container.append(node);
  return node;
}

function scrollMessages() {
  const container = $('#messages');
  container.scrollTop = container.scrollHeight;
}

async function sendMessage(rawText) {
  const text = rawText.trim();
  if (!text || state.streaming) return;
  // A dictated message is already in the composer; stop the microphone before sending.
  state.voice.recognizer?.abort();
  state.voice.speaker?.cancel();
  setVoiceStatus('');
  state.streaming = true;
  state.failedTurn = false;
  state.placed = false;
  setGenie('thinking');
  updateComposer();
  setSuggestionsVisible(false);
  $('#message').value = '';
  autoGrow();

  // The empty welcome state is markup, not a turn. Remove it before the first live message.
  $('.empty', $('#messages'))?.remove();
  appendTurn({ role: 'user', text });
  scrollMessages();

  const assistant = document.createElement('div');
  assistant.className = 'msg msg-assistant';
  assistant.innerHTML = `
    <div class="msg-orb">${assistantOrb()}</div>
    <div class="msg-body">
      <div class="typing"><span></span><span></span><span></span></div>
      <div class="msg-text"></div>
    </div>`;
  $('#messages').append(assistant);
  scrollMessages();

  const textNode = $('.msg-text', assistant);
  const typingNode = $('.typing', assistant);
  let raw = '';
  let failed = false;

  const onDelta = (delta) => {
    if (typingNode) typingNode.remove();
    raw += delta;
    textNode.innerHTML = renderMarkdown(raw);
    scrollMessages();
  };

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify({ message: text }),
      credentials: 'same-origin',
    });
    if (!response.ok || !response.body) {
      let message = 'Genie is not available right now.';
      try {
        const data = await response.json();
        message = data?.error?.message || message;
      } catch {
        /* keep the default */
      }
      throw new Error(message);
    }

    await readSse(response, {
      start: () => {},
      text: (data) => onDelta(data.delta || ''),
      tool: (data) => {
        upsertTrace(data.trace);
        if (data.trace) {
          state.lastTool = data.trace;
          setGenie(stateForTool(data.trace.name, data.trace.status));
        }
      },
      state: (data) => {
        applyState(data);
        if (data.pending) setGenie('awaiting');
      },
      error: (data) => {
        failed = true;
        state.failedTurn = true;
        setGenie('alert');
        if (typingNode) typingNode.remove();
        raw += (raw ? '\n\n' : '') + `**${data.message}**`;
        textNode.innerHTML = renderMarkdown(raw);
      },
      done: (data) => {
        const last = Array.isArray(data?.turns) ? data.turns[data.turns.length - 1] : null;
        if (!last || !assistant.isConnected) return;
        const html = cardsHtmlForTurn(last);
        if (!html) return;
        $('.msg-body', assistant)?.insertAdjacentHTML('beforeend', html);
        scrollMessages();
      },
    });
  } catch (error) {
    failed = true;
    if (typingNode) typingNode.remove();
    raw += (raw ? '\n\n' : '') + `**${error.message}**`;
    textNode.innerHTML = renderMarkdown(raw);
  } finally {
    if (!raw) textNode.innerHTML = renderMarkdown('*(no reply)*');
    setSuggestionsVisible(true);
    state.streaming = false;
    updateComposer();
    scrollMessages();
    if (!failed) await refreshCartQuietly();
    if (failed) state.mascot?.set('alert');
    else settleGenie();
    if (!failed && state.voice.tts) state.voice.speaker?.speak(raw);
    if (state.pendingAddDish) {
      const name = state.pendingAddDish;
      const inCart = Boolean(
        state.cart?.items?.some((line) =>
          line.dish.name.toLowerCase().includes(name.toLowerCase()),
        ),
      );
      toast(
        inCart ? `${name} is in your cart.` : `Check Genie's reply about ${name}.`,
        inCart ? 'info' : 'error',
      );
    }
  }
}

async function readSse(response, handlers) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const chunk = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');
      if (!chunk || chunk.startsWith(':')) continue;
      let event = 'message';
      const data = [];
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trim());
      }
      if (data.length === 0) continue;
      try {
        const payload = JSON.parse(data.join('\n'));
        handlers[event]?.(payload);
      } catch {
        /* ignore malformed frames */
      }
    }
  }
}

function updateComposer() {
  const input = $('#message');
  const send = $('#send');
  input.disabled = state.streaming;
  send.disabled = state.streaming || input.value.trim().length === 0;
}

/* ------------------------------------------------------------------ */
/* Voice                                                              */
/* ------------------------------------------------------------------ */

function setVoiceStatus(text, tone = '') {
  const node = $('#voice-status');
  if (!node) return;
  node.textContent = text;
  node.dataset.tone = tone;
}

/** A transcript only fills the composer. Sending stays a separate, explicit action. */
function insertTranscript(text) {
  const input = $('#message');
  if (state.streaming) {
    setVoiceStatus('Wait for the current reply, then dictate again.', 'warn');
    return;
  }
  const existing = input.value.trim();
  input.value = existing ? `${existing} ${text}` : text;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  autoGrow();
  updateComposer();
  setVoiceStatus('Transcript added. Check the words, then press Enter to send.', 'ok');
}

function voiceErrorMessage(code) {
  if (code === 'not-allowed' || code === 'service-not-allowed') {
    return 'Microphone permission is blocked. Allow it in the browser settings, or type your message.';
  }
  if (code === 'no-speech') return 'No speech was heard. Hold the microphone and try again.';
  if (code === 'audio-capture') return 'No microphone was found. Typing still works.';
  if (code === 'network') return 'The speech service is unreachable. Type your message instead.';
  return 'Speech was not caught. Try again or type your message.';
}

function startVoice() {
  if (!state.voice.recognizer || state.voice.listening) return;
  if (state.streaming) {
    setVoiceStatus('Wait for the current reply to finish.', 'warn');
    return;
  }
  window.speechSynthesis?.cancel?.();
  state.voice.heard = false;
  state.voice.recognizer.start();
}

function stopVoice() {
  state.voice.recognizer?.stop();
}

function setupVoice() {
  const mic = $('#mic');
  const toggle = $('#tts-toggle');
  const speaker = createSpeaker();
  state.voice.speaker = speaker;

  state.voice.tts = window.localStorage.getItem('genie.speak') === '1' && speaker.supported;
  toggle.checked = state.voice.tts;
  toggle.disabled = !speaker.supported;
  if (!speaker.supported) toggle.closest('.voice-toggle')?.setAttribute('hidden', '');

  toggle.addEventListener('change', () => {
    state.voice.tts = toggle.checked;
    window.localStorage.setItem('genie.speak', toggle.checked ? '1' : '0');
    if (!toggle.checked) speaker.cancel();
    setVoiceStatus(toggle.checked ? 'Spoken replies are on.' : 'Spoken replies are off.');
  });

  if (!state.voice.supported) {
    mic.disabled = true;
    mic.title = 'Voice input is not supported in this browser';
    mic.setAttribute('aria-label', 'Voice input is not supported in this browser');
    setVoiceStatus('Voice input is not supported in this browser. Typing works as usual.');
    return;
  }

  state.voice.recognizer = createVoice({
    onInterim: (text) => {
      setVoiceStatus(`Hearing: “${text}”`, 'live');
    },
    onFinal: (text) => {
      state.voice.heard = true;
      insertTranscript(text);
    },
    onStatus: (status) => {
      const listening = status === 'listening';
      state.voice.listening = listening;
      mic.classList.toggle('is-listening', listening);
      mic.setAttribute('aria-pressed', String(listening));
      if (listening) setVoiceStatus('Listening… release the microphone to stop.', 'live');
      else if (!state.voice.heard) {
        setVoiceStatus('Nothing was sent. Hold the microphone and speak, or type your message.');
      }
    },
    onError: (code) => {
      state.voice.heard = false;
      setVoiceStatus(voiceErrorMessage(code), 'error');
    },
  });

  mic.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    mic.setPointerCapture?.(event.pointerId);
    startVoice();
  });
  for (const type of ['pointerup', 'pointercancel']) {
    mic.addEventListener(type, () => stopVoice());
  }
  mic.addEventListener('keydown', (event) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    if (!event.repeat) startVoice();
  });
  mic.addEventListener('keyup', (event) => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    stopVoice();
  });
  // A quick tap still opens the microphone for a moment, then stops on pointerup.
  mic.addEventListener('click', (event) => event.preventDefault());
  mic.addEventListener('contextmenu', (event) => event.preventDefault());
}

function autoGrow() {
  const input = $('#message');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 132)}px`;
}

/* ------------------------------------------------------------------ */
/* Activity                                                           */
/* ------------------------------------------------------------------ */

function upsertTrace(trace) {
  if (!trace) return;
  const index = state.activity.findIndex((entry) => entry.id === trace.id);
  if (index >= 0) state.activity[index] = trace;
  else state.activity.push(trace);
  if (state.activity.length > 40) state.activity.splice(0, state.activity.length - 40);
  renderActivity();
  const live = $('#live');
  live.classList.toggle('is-live', trace.status === 'running');
}

function renderActivity() {
  const container = $('#activity');
  if (state.activity.length === 0) {
    container.innerHTML = `
      <div class="activity-empty">
        <strong>No tool calls yet</strong>
        Ask for food and every MCP call appears here with its result.
      </div>`;
    return;
  }
  container.innerHTML = state.activity
    .slice()
    .reverse()
    .map((trace) => {
      const detail =
        trace.detail && Object.keys(trace.detail).length > 0
          ? `<details><summary>inputs and result</summary><pre>${escapeHtml(
              JSON.stringify(trace.detail, null, 2).slice(0, 4000),
            )}</pre></details>`
          : '';
      return `
        <article class="trace" data-status="${trace.status}">
          <span class="trace-icon" aria-hidden="true"></span>
          <div class="trace-main">
            <div class="trace-top">
              <span class="trace-title">${escapeHtml(trace.title)}</span>
              <span class="trace-name">${escapeHtml(trace.name)}</span>
            </div>
            <p class="trace-summary">${escapeHtml(trace.summary)}</p>
            ${detail}
          </div>
        </article>`;
    })
    .join('');
}

function resetActivity() {
  state.activity = [];
  renderActivity();
  $('#live').classList.remove('is-live');
}

/* ------------------------------------------------------------------ */
/* Cart                                                               */
/* ------------------------------------------------------------------ */

function warningList(codes) {
  const map = {
    ALLERGEN_METADATA_EMPTY:
      'Some dishes have no declared allergen data. Treat them as unknown, not allergen free.',
    RESTAURANT_CLOSED: 'The restaurant is closed right now.',
    DIET_NOT_ALLOWED: 'A dish does not match your saved diet.',
    ALLERGEN_CONFLICT: 'A dish declares one of your allergens.',
    BUDGET_EXCEEDED: 'The cart is above your saved budget.',
  };
  return codes.map((code) => map[code] || code.replaceAll('_', ' ').toLowerCase());
}

function mmss(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function stopPendingTimer() {
  if (state.pendingTimer) window.clearInterval(state.pendingTimer);
  state.pendingTimer = 0;
}

/** The expiry is real server state, so the panel counts down to the real expiry time. */
function startPendingTimer() {
  stopPendingTimer();
  const tick = () => {
    const node = $('#pending-expiry');
    if (!node || !state.pending) {
      stopPendingTimer();
      return;
    }
    const left = new Date(state.pending.expiresAt).getTime() - Date.now();
    if (left <= 0) {
      stopPendingTimer();
      state.pending = null;
      state.bulkAck = false;
      renderCart();
      settleGenie();
      toast('The order summary expired. Review the cart again to place the order.', 'error');
      return;
    }
    node.textContent = `Expires in ${mmss(left)}`;
  };
  tick();
  state.pendingTimer = window.setInterval(tick, 1000);
}

function cartRestaurantArt(cart) {
  const art = artworkFor(cart?.restaurant?.cuisine);
  if (!art) return '';
  const srcset = art.srcset ? ` srcset="${escapeHtml(art.srcset)}" sizes="72px"` : '';
  return `<img class="cart-art" src="${escapeHtml(art.src)}"${srcset} alt="" width="72" height="72" loading="lazy" decoding="async"${
    art.fallback ? ` data-fallback="${escapeHtml(art.fallback)}"` : ''
  } />`;
}

function renderCart() {
  const body = $('#cart-body');
  const foot = $('#cart-foot');
  const cart = state.cart;
  const pending = state.pending;

  $('#cart-sub').textContent = cart
    ? `${cart.items.reduce((sum, line) => sum + line.quantity, 0)} item${
        cart.items.length === 1 ? '' : 's'
      } · live from the MCP server`
    : 'Live from the MCP server';

  if (!cart || cart.items.length === 0) {
    stopPendingTimer();
    state.cartSeen = null;
    body.innerHTML = `
      <div class="cart-empty">
        <span class="orb"></span>
        <strong>Your cart is empty</strong>
        Ask Genie for something and the dishes land here.
      </div>`;
    foot.innerHTML = '';
    return;
  }

  const restaurant = cart.restaurant;
  const seen = state.cartSeen || new Set();
  const lines = cart.items
    .map((line) => {
      const isNew = seen.size > 0 && !seen.has(line.dish.id);
      const dietTag =
        line.dish.vegType === 'veg'
          ? '<span class="tag veg">Veg</span>'
          : line.dish.vegType === 'egg'
            ? '<span class="tag">Egg</span>'
            : '<span class="tag nonveg">Non-veg</span>';
      const allergen = line.dish.hasDeclaredAllergens
        ? ''
        : '<span class="tag warn">Allergens not declared</span>';
      return `
      <div class="cart-line${isNew ? ' is-new' : ''}" data-dish="${line.dish.id}">
        <div class="cart-line-main">
          <p class="cart-name">${escapeHtml(line.dish.name)}</p>
          <p class="cart-unit">${rupees(line.dish.price)} each · spice ${line.dish.spiceLevel}/5</p>
          <div class="cart-tags">${dietTag}${allergen}</div>
        </div>
        <div class="cart-line-right">
          <span class="line-total">${rupees(line.lineTotal)}</span>
          <div class="stepper" role="group" aria-label="Quantity for ${escapeHtml(line.dish.name)}">
            <button type="button" data-action="dec" data-dish="${line.dish.id}" aria-label="Decrease quantity of ${escapeHtml(
              line.dish.name,
            )}">−</button>
            <span aria-live="polite">${line.quantity}</span>
            <button type="button" data-action="inc" data-dish="${line.dish.id}" aria-label="Increase quantity of ${escapeHtml(
              line.dish.name,
            )}">+</button>
          </div>
          <button class="remove" type="button" data-action="remove" data-dish="${line.dish.id}" aria-label="Remove ${escapeHtml(
            line.dish.name,
          )} from the cart">Remove</button>
        </div>
      </div>`;
    })
    .join('');
  state.cartSeen = new Set(cart.items.map((line) => line.dish.id));

  const warnings = warningList(cart.policy?.warnings || []);
  const total = Number.isFinite(cart.total) ? cart.total : cart.subtotal;
  const fees = Math.max(0, total - cart.subtotal);

  body.innerHTML = `
    <div class="cart-restaurant">
      ${cartRestaurantArt(cart)}
      <div class="cart-restaurant-text">
        <p class="cart-eyebrow">Ordering from</p>
        <h3>${escapeHtml(restaurant.name)}</h3>
        <p>${escapeHtml(restaurant.cuisine)} · ${escapeHtml(restaurant.city)} · ★ ${Number(
          restaurant.rating,
        ).toFixed(1)}</p>
      </div>
      <span class="status" data-status="${restaurant.isOpen ? 'DELIVERED' : 'CANCELLED'}">${
        restaurant.isOpen ? 'Open' : 'Closed'
      }</span>
    </div>
    <div class="cart-lines">${lines}</div>
    <div class="cart-summary">
      <div class="row"><span>Item subtotal</span><strong>${rupees(cart.subtotal)}</strong></div>
      <div class="row"><span>Taxes and fees</span><span>${rupees(fees)}</span></div>
      <div class="row total"><span>Total</span><strong>${rupees(total)}</strong></div>
      <p class="summary-note">
        The commerce service adds no tax or delivery fee. Delivery time is an estimate, not live
        tracking.
      </p>
    </div>
    ${
      warnings.length
        ? `<div class="warnings"><h4>Safety notes</h4>${warnings
            .map((warning) => `<p>${escapeHtml(warning)}</p>`)
            .join('')}</div>`
        : ''
    }`;

  if (pending) {
    if (new Date(pending.expiresAt).getTime() <= Date.now()) {
      state.pending = null;
      foot.innerHTML = `<button class="primary wide" type="button" data-action="preview">Review order again</button>`;
      return;
    }
    const items = (pending.items || [])
      .map(
        (item) =>
          `<div class="row"><span>${item.quantity} × ${escapeHtml(
            item.name,
          )}</span><span>${rupees(item.lineTotal)}</span></div>`,
      )
      .join('');
    foot.innerHTML = `
      <div class="approval">
        <div class="approval-head">
          <h4>Order preview</h4>
          <span class="pill live">awaiting approval</span>
        </div>
        <p class="approval-restaurant">${escapeHtml(pending.restaurantName)}</p>
        <div class="approval-items">${items}</div>
        <div class="row approval-total"><span>Total</span><strong>${rupees(
          pending.total,
        )}</strong></div>
        <div class="row"><span>Delivery estimate</span><span>${
          pending.etaMinutes != null ? `about ${pending.etaMinutes} min` : 'not available'
        }</span></div>
        ${
          pending.requiresBulkAcknowledgement
            ? `<label class="bulk-check"><input type="checkbox" id="bulk-ack" ${
                state.bulkAck ? 'checked' : ''
              } /><span>This order is above ₹2,000. I have checked the total and confirm the large order.</span></label>`
            : ''
        }
        <p class="approval-note">
          Nothing is ordered until you press Place order. The summary is tied to this cart; any
          change needs a new review.
        </p>
        <div class="approval-actions">
          <button class="primary" type="button" data-action="place">Place order · ${rupees(
            pending.total,
          )}</button>
          <button class="ghost" type="button" data-action="dismiss">Not now</button>
        </div>
        <p class="approval-expiry" id="pending-expiry" role="status">Expires in —</p>
      </div>`;
    startPendingTimer();
    return;
  }

  stopPendingTimer();
  foot.innerHTML = `
    <button class="primary wide" type="button" data-action="preview">Review order</button>
    <button class="ghost small" type="button" data-action="clear">Clear cart</button>`;
}

async function cartAction(promise) {
  try {
    const had = Boolean(state.pending);
    const data = await promise;
    if (data && data.cart !== undefined) {
      state.cart = data.cart;
      state.pending = null;
      state.bulkAck = false;
      renderCart();
      if (had) toast('Cart changed. Review the order again before placing it.');
    }
    return true;
  } catch (error) {
    toast(error.message, 'error');
    return false;
  }
}

async function handleAddDishClick(event) {
  const button = event.target.closest('[data-action="add-dish"]');
  if (!button || state.streaming) return;
  const name = button.dataset.dishName;
  if (!name) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = 'Adding…';
  state.pendingAddDish = name;
  try {
    await sendMessage(addIntentForDish(name));
  } finally {
    button.disabled = false;
    button.textContent = label;
    state.pendingAddDish = null;
  }
}

function findCartLine(dishId) {
  return state.cart?.items.find((line) => line.dish.id === dishId);
}

/** A short flash on the line that changed, so a quantity edit is easy to follow. */
function bumpCartLine(dishId) {
  const node = document.querySelector(`.cart-line[data-dish="${dishId}"]`);
  if (!node) return;
  node.classList.add('is-bumped');
  window.setTimeout(() => node.classList.remove('is-bumped'), 540);
}

async function handleCartClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  const dishId = button.dataset.dish;

  if (action === 'inc' || action === 'dec' || action === 'remove') {
    const line = findCartLine(dishId);
    if (!line) return;
    button.disabled = true;
    const next = action === 'remove' ? 0 : line.quantity + (action === 'inc' ? 1 : -1);
    if (next < 0) {
      button.disabled = false;
      return;
    }
    if (action === 'inc' && line.quantity >= 50) {
      toast('A line can hold at most 50 units.', 'error');
      button.disabled = false;
      return;
    }
    const changed = await cartAction(
      action === 'remove'
        ? api(`/api/cart/items/${dishId}`, { method: 'DELETE' })
        : api(`/api/cart/items/${dishId}`, { method: 'PATCH', body: { quantity: next } }),
    );
    if (changed) {
      flashGenie('adding', 900);
      bumpCartLine(dishId);
    }
    button.disabled = false;
    return;
  }

  if (action === 'clear') {
    if (await cartAction(api('/api/cart', { method: 'DELETE' }))) flashGenie('adding', 900);
    toast('Cart cleared.');
    return;
  }

  if (action === 'preview') {
    button.disabled = true;
    try {
      const data = await api('/api/cart/preview', { method: 'POST', body: {} });
      state.pending = data.pending;
      state.cart = data.cart;
      state.bulkAck = false;
      renderCart();
      setGenie('awaiting');
      toast('Order summary ready. Approve it to place the order.');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
    return;
  }

  if (action === 'dismiss') {
    state.pending = null;
    state.bulkAck = false;
    renderCart();
    settleGenie();
    return;
  }

  if (action === 'place') {
    if (state.pending?.requiresBulkAcknowledgement && !state.bulkAck) {
      const checkbox = $('#bulk-ack');
      if (checkbox) {
        checkbox.focus();
        checkbox.parentElement.classList.add('shake');
      }
      toast('Tick the large-order confirmation first.', 'error');
      return;
    }
    button.disabled = true;
    try {
      const data = await api('/api/orders/confirm', {
        method: 'POST',
        body: { acknowledgeBulk: state.bulkAck === true },
      });
      state.pending = null;
      state.bulkAck = false;
      state.placed = true;
      setGenie('placed');
      announce(
        `Order placed at ${data.order.restaurant.name}. Total ${rupees(data.order.total)}. Status ${STATUS_LABEL[data.order.status] || data.order.status}.`,
      );
      await refreshCartQuietly();
      renderCart();
      openModal({
        title: 'Order placed',
        body: [
          `${data.order.restaurant.name} · ${rupees(data.order.total)}`,
          ...(data.order.items || []).map(
            (item) => `${item.quantity} × ${item.name} — ${rupees(item.lineTotal)}`,
          ),
          `Order ${data.order.orderId}`,
          data.order.etaMinutes != null
            ? `Estimated arrival in about ${data.order.etaMinutes} min. Tracking is simulated.`
            : 'No delivery estimate was available. Tracking is simulated.',
          'The order is in the commerce database. Open Orders to follow the timeline.',
        ].join('\n'),
        primary: 'Track order',
        onPrimary: () => {
          switchView('orders');
          loadOrders(data.order.orderId);
        },
      });
    } catch (error) {
      toast(error.message, 'error');
      if (error.code === 'CONFIRMATION_EXPIRED' || error.code === 'CONFIRMATION_INVALID') {
        state.pending = null;
        renderCart();
      }
    } finally {
      button.disabled = false;
    }
  }
}

async function refreshCartQuietly() {
  try {
    const data = await api('/api/cart');
    state.cart = data.cart;
    if (!data.cart) state.pending = null;
    renderCart();
  } catch {
    /* the next state event will refresh it */
  }
}

/* ------------------------------------------------------------------ */
/* Orders                                                             */
/* ------------------------------------------------------------------ */

async function loadOrders(preferredId) {
  if (state.loadingOrders) return;
  state.loadingOrders = true;
  try {
    const data = await api('/api/orders');
    state.orders = data.orders || [];
    const targetId =
      preferredId ||
      (state.orders.some((order) => order.id === state.activeOrderId)
        ? state.activeOrderId
        : state.orders[0]?.id || null);
    state.activeOrderId = targetId;
    renderOrders();
    if (targetId) await loadTracking(targetId);
    else renderOrderDetail(null);
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    state.loadingOrders = false;
  }
}

function renderOrders() {
  const container = $('#orders-list');
  if (state.orders.length === 0) {
    container.innerHTML = `
      <div class="empty">
        <strong>No orders yet</strong>
        Ask Genie for something, approve the summary, and the order appears here.
      </div>`;
    return;
  }
  container.innerHTML = state.orders
    .map((order) => {
      const items = order.items
        .map((item) => `${item.quantity}× ${item.dishNameSnapshot}`)
        .join(' · ');
      return `
        <article class="order-card ${
          order.id === state.activeOrderId ? 'is-active' : ''
        }" data-order="${order.id}" tabindex="0" role="button">
          <div class="oc-top">
            <h3>${escapeHtml(order.restaurant?.name || 'Order')}</h3>
            <span class="status" data-status="${order.status}">${
              STATUS_LABEL[order.status] || order.status
            }</span>
          </div>
          <p class="oc-meta">${kolkata(order.placedAt)} · Asia/Kolkata</p>
          <p class="oc-items">${escapeHtml(items)}</p>
          <div class="oc-bottom">
            <span class="oc-total">${rupees(order.total)}</span>
            <span class="oc-meta">${order.id.slice(-6)}</span>
          </div>
        </article>`;
    })
    .join('');
}

async function loadTracking(orderId) {
  try {
    const data = await api(`/api/orders/${orderId}/track`);
    state.track = data;
    renderOrderDetail(data);
  } catch (error) {
    toast(error.message, 'error');
    renderOrderDetail(null);
  }
}

function renderOrderDetail(track) {
  const container = $('#order-detail');
  if (!track || !track.order) {
    container.innerHTML = `<div class="empty subtle"><p>Select an order to see its timeline.</p></div>`;
    return;
  }
  const order = track.order;
  const status = order.status;
  const currentIndex = LIFECYCLE.indexOf(status);
  const cancelled = status === 'CANCELLED';
  const times = {};
  for (const event of order.events || []) {
    for (const [step, eventType] of Object.entries(EVENT_FOR_STATUS)) {
      if (event.type === eventType) times[step] = event.at;
    }
  }

  const steps = LIFECYCLE.map((step, index) => {
    const done = !cancelled && index < currentIndex;
    const current = !cancelled && index === currentIndex;
    return `
      <div class="step ${done ? 'done' : ''} ${current ? 'current' : ''}">
        <span class="step-dot">✓</span>
        <div>
          <h4>${STATUS_LABEL[step]}</h4>
          <p>${times[step] ? kolkata(times[step]) : current ? 'In progress' : 'Pending'}</p>
        </div>
      </div>`;
  }).join('');

  const items = (order.items || [])
    .map(
      (item) => `
      <div class="detail-line">
        <span>${item.quantity} × ${escapeHtml(item.name)}</span>
        <span>${rupees(item.lineTotal)}</span>
      </div>`,
    )
    .join('');

  const cancellable = status === 'PLACED' || status === 'ACCEPTED';
  const progress = cancelled ? 0 : Math.max(0, currentIndex) / (LIFECYCLE.length - 1);

  container.innerHTML = `
    <div class="order-detail-head">
      <div>
        <p class="eyebrow">Order ${order.orderId.slice(-6)}</p>
        <h2>${escapeHtml(order.restaurant.name)}</h2>
        <p class="detail-meta">Placed ${kolkata(order.placedAt)} · ${
          order.etaMinutes != null ? `about ${order.etaMinutes} min estimate` : 'no estimate'
        }</p>
      </div>
      <span class="status" data-status="${status}">${STATUS_LABEL[status] || status}</span>
    </div>
    ${
      cancelled
        ? `<p class="sim-note">This order was cancelled${order.cancelledAt ? ` on ${kolkata(order.cancelledAt)}` : ''}. The commerce database keeps this status.</p>`
        : `<div class="track-bar" role="img" aria-label="Delivery progress: ${escapeHtml(
            STATUS_LABEL[status] || status,
          )}"><span style="width:${Math.round(progress * 100)}%"></span></div>
           <div class="timeline">${steps}</div>`
    }
    <div class="sim-note">
      Delivery progress is simulated from the placement time using the stored estimate. It is not
      live courier tracking. An order can be cancelled only before the restaurant starts preparing
      it.
    </div>
    <div class="detail-block">
      <h3>Items</h3>
      ${items}
      <div class="detail-line" style="margin-top:6px;font-weight:650">
        <span>Total</span><span>${rupees(order.total)}</span>
      </div>
    </div>
    <div class="detail-block">
      <h3>Delivery</h3>
      <div class="detail-line"><span>Address</span><span>${escapeHtml(
        order.deliveryAddress.addressLine,
      )}</span></div>
      <div class="detail-line"><span>City</span><span>${escapeHtml(
        order.deliveryAddress.city,
      )}</span></div>
      <div class="detail-line"><span>Estimated arrival</span><span>${kolkata(
        order.estimatedDeliveryAt,
      )}</span></div>
    </div>
    ${
      cancellable
        ? `<button class="ghost" type="button" data-action="cancel-order" data-order="${order.orderId}">Cancel order</button>`
        : ''
    }`;
}

async function handleOrderDetailClick(event) {
  const button = event.target.closest('[data-action="cancel-order"]');
  if (!button) return;
  button.disabled = true;
  try {
    await api(`/api/orders/${button.dataset.order}/cancel`, { method: 'POST', body: {} });
    announce('Order cancelled. The new status is shown in the order timeline.');
    toast('Order cancelled.');
    await loadOrders(button.dataset.order);
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* Profile                                                            */
/* ------------------------------------------------------------------ */

function renderProfile() {
  const profile = state.user?.profile;
  if (!profile) return;
  $('#profile-diet').value = profile.diet;
  $('#profile-city').value = profile.city || '';
  $('#profile-address').value = profile.addressLine || '';
  $('#profile-budget').value = profile.budgetRupees ?? '';
  $$('#profile-allergens input').forEach((input) => {
    input.checked = profile.allergens.includes(input.value);
  });

  const account = $('#account-card');
  account.innerHTML = `
    <h2>Account</h2>
    <div class="account-row"><span>Email</span><span>${escapeHtml(state.user.email)}</span></div>
    <div class="account-row"><span>Name</span><span>${escapeHtml(
      state.user.displayName || '—',
    )}</span></div>
    <div class="account-row"><span>Agent mode</span><span>${escapeHtml(state.mode || '—')}</span></div>
    <div class="account-row"><span>Cart source</span><span>MCP view_cart</span></div>
    <p class="hint" style="margin-top:10px">
      Bearer tokens stay in the agent server. This browser only holds an opaque session cookie.
    </p>
    <button class="ghost" type="button" id="account-signout" style="margin-top:6px">Sign out</button>`;

  $('#account-signout').addEventListener('click', signOut);
}

async function submitProfile(event) {
  event.preventDefault();
  const status = $('#profile-status');
  status.textContent = 'Saving…';
  const budget = Number($('#profile-budget').value);
  try {
    const data = await api('/api/me/profile', {
      method: 'PATCH',
      body: {
        diet: $('#profile-diet').value,
        allergens: selectedAllergens('#profile-allergens'),
        city: $('#profile-city').value || undefined,
        addressLine: $('#profile-address').value.trim(),
        ...(budget > 0 ? { budget } : {}),
      },
    });
    state.user = data.user;
    state.pending = null;
    renderHeader();
    renderProfile();
    renderCart();
    status.textContent = 'Saved';
    setTimeout(() => {
      status.textContent = '';
    }, 2200);
  } catch (error) {
    status.textContent = '';
    toast(error.message, 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Navigation                                                         */
/* ------------------------------------------------------------------ */

function switchView(view) {
  state.view = view;
  $$('.view').forEach((node) => node.classList.toggle('is-active', node.id === `view-${view}`));
  $$('.rail-btn[data-view]').forEach((button) =>
    button.classList.toggle('is-active', button.dataset.view === view),
  );
  if (view === 'orders') loadOrders();
  if (view === 'profile') renderProfile();
}

async function signOut() {
  try {
    await api('/api/auth/logout', { method: 'POST', body: {} });
  } catch {
    /* sign out locally anyway */
  }
  state.user = null;
  state.cart = null;
  state.pending = null;
  state.turns = [];
  state.activity = [];
  state.cartSeen = null;
  state.orders = [];
  state.track = null;
  state.activeOrderId = null;
  state.voice.recognizer?.abort();
  state.voice.speaker?.cancel();
  setVoiceStatus('');
  resetActivity();
  renderTurns();
  state.lastTool = null;
  state.placed = false;
  state.failedTurn = false;
  setGenie('idle');
  showAuth();
}

/* ------------------------------------------------------------------ */
/* Events and boot                                                    */
/* ------------------------------------------------------------------ */

function bindEvents() {
  $$('.auth-tabs button').forEach((button) =>
    button.addEventListener('click', () => setAuthTab(button.dataset.tab)),
  );
  $('#login-form').addEventListener('submit', submitLogin);
  $('#register-form').addEventListener('submit', submitRegister);
  $('#demo-button').addEventListener('click', startDemo);
  $('#logout').addEventListener('click', signOut);
  $('#avatar').addEventListener('click', () => switchView('profile'));

  $$('.rail-btn[data-view]').forEach((button) =>
    button.addEventListener('click', () => switchView(button.dataset.view)),
  );

  $('#composer').addEventListener('submit', (event) => {
    event.preventDefault();
    sendMessage($('#message').value);
  });
  $('#message').addEventListener('input', () => {
    autoGrow();
    updateComposer();
  });
  $('#message').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage($('#message').value);
    }
  });
  $('#suggestions').addEventListener('click', (event) => {
    const button = event.target.closest('[data-prompt]');
    if (button) sendMessage(button.dataset.prompt);
  });

  // A failed photo falls back to the drawing for that cuisine, never to a broken image icon.
  $('#messages').addEventListener(
    'error',
    (event) => {
      const img = event.target;
      if (img?.tagName !== 'IMG' || !img.dataset?.fallback) return;
      const fallback = img.dataset.fallback;
      delete img.dataset.fallback;
      img.removeAttribute('srcset');
      img.src = fallback;
      const holder = img.closest('.card-art, .dish-banner');
      holder?.classList.remove('has-photo');
      const tag = holder?.querySelector('.art-tag');
      if (tag) tag.textContent = 'Illustration';
    },
    true,
  );

  $('#messages').addEventListener('click', handleAddDishClick);
  $('#cart-body').addEventListener('click', handleCartClick);
  $('#cart-foot').addEventListener('click', handleCartClick);
  $('#cart-foot').addEventListener('change', (event) => {
    if (event.target.id === 'bulk-ack') state.bulkAck = event.target.checked;
  });
  $('#cart-refresh').addEventListener('click', async () => {
    await refreshCartQuietly();
    toast('Cart refreshed from the MCP server.');
  });

  $('#clear-chat').addEventListener('click', async () => {
    if (state.streaming) return;
    try {
      await api('/api/chat/reset', { method: 'POST', body: {} });
      state.turns = [];
      state.pending = null;
      resetActivity();
      renderTurns();
      renderCart();
      toast('Started a new chat.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  $('#orders-refresh').addEventListener('click', () => loadOrders());
  $('#orders-list').addEventListener('click', (event) => {
    const card = event.target.closest('[data-order]');
    if (!card) return;
    state.activeOrderId = card.dataset.order;
    renderOrders();
    loadTracking(card.dataset.order);
  });
  $('#order-detail').addEventListener('click', handleOrderDetailClick);
  $('#profile-form').addEventListener('submit', submitProfile);
  $('#profile-city').addEventListener('change', () => {});

  $('#modal-close').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', (event) => {
    if (event.target.id === 'modal') closeModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeModal();
  });
}

async function boot() {
  state.authMascot = createMascot($('#auth-genie'), { state: 'greeting' });
  state.mascot = createMascot($('#genie'), { status: $('#genie-status') });
  fillStaticOptions();
  bindEvents();
  setupVoice();
  renderTurns();
  renderActivity();
  updateComposer();
  setAuthTab('login');
  try {
    await loadState();
  } catch {
    showAuth();
  }
}

boot();
