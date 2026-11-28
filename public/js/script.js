const socket = io();

let currentRoom = null;
let username = null;
let isFocused = false;
let timerInterval = null;
let ambientOn = false;
let ambientContext = null;
let ambientNodes = [];
let focusDuration = Number(localStorage.getItem('focusDuration')) || 25;
let ambientMode = localStorage.getItem('ambientMode') || 'rain';

const $ = (id) => document.getElementById(id);
const CIRCUMFERENCE = 741.4;

// ================= JOIN ROOM =================
function createOrJoinRoom() {
  username = $('username')?.value.trim();
  const roomCode = $('room-code')?.value.trim();
  if (!username || !/^\d{4}$/.test(roomCode)) {
    showToast('Enter a name and a 4-digit room code');
    return;
  }

  currentRoom = roomCode;
  socket.emit('join-room', { roomCode, username });
  localStorage.setItem('username', username);
  showRoom();
}

function showRoom() {
  $('join-screen')?.classList.add('hidden');
  $('room-screen')?.classList.remove('hidden');
  $('room-code-display').textContent = currentRoom;
  $('header-avatar').textContent = username.charAt(0).toUpperCase();
  history.replaceState({}, '', `?room=${currentRoom}`);
}

function showJoinScreen() {
  if (currentRoom) leaveRoom(false);
}

// ================= SOCKET EVENTS =================
socket.on('connect', () => {
  const params = new URLSearchParams(location.search);
  const room = params.get('room');
  if (room) $('room-code').value = room;
});

socket.on('room-update', (users) => {
  const list = $('user-list');
  if (!list) return;
  $('participant-count').textContent = users.length;
  $('online-count').textContent = `${users.length} ${users.length === 1 ? 'person' : 'people'} in focus now`;
  list.innerHTML = '';

  users.forEach((user) => {
    const card = document.createElement('div');
    card.className = `participant ${user.status === 'focused' ? 'focused' : ''}`;
    const initial = (user.username || '?').charAt(0).toUpperCase();
    card.innerHTML = `
      <div class="participant-avatar">${escapeHtml(initial)}</div>
      <div class="participant-info">
        <strong>${escapeHtml(user.username)}</strong>
        <span>${user.status === 'focused' ? '● Focusing' : '○ Ready'}</span>
      </div>`;
    list.appendChild(card);
  });
});

socket.on('timer-start', ({ startTime, duration }) => {
  clearInterval(timerInterval);
  isFocused = true;
  updateRunningUI(true);

  const tick = () => {
    const elapsed = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
    const remaining = Math.max(0, duration - elapsed);
    const minutes = Math.floor(remaining / 60);
    const seconds = remaining % 60;
    $('timer').textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    $('progress').style.strokeDashoffset = CIRCUMFERENCE * (1 - remaining / duration);

    if (remaining <= 0) {
      clearInterval(timerInterval);
      isFocused = false;
      updateRunningUI(false, true);
      playCompletionTone();
    }
  };
  tick();
  timerInterval = setInterval(tick, 250);
});

socket.on('timer-stop', () => {
  clearInterval(timerInterval);
  isFocused = false;
  updateRunningUI(false);
});

// ================= UI UPDATES =================
function updateRunningUI(running, completed = false) {
  const button = $('start-btn');
  if (!button) return;
  button.classList.toggle('running', running);
  button.querySelector('span:last-child').textContent = running ? 'Stop focus' : 'Start focus';
  $('timer-mode').textContent = running ? 'DEEP FOCUS' : 'FOCUS SESSION';
  $('timer-state').textContent = running ? 'Stay with the task' : (completed ? 'Session complete' : 'Ready to focus');
  $('sync-text').textContent = running ? 'All participants synchronized' : 'Room synchronized';

  if (!running) {
    $('timer').textContent = `${String(focusDuration).padStart(2, '0')}:00`;
    $('progress').style.strokeDashoffset = CIRCUMFERENCE;
  }
}

// ================= FOCUS TOGGLE =================
function toggleFocus() {
  if (!currentRoom) return showToast('Join a room first');
  if (isFocused) socket.emit('stop-focus');
  else socket.emit('start-focus', { duration: focusDuration * 60 });
}

// ================= SETTINGS =================
function showSettings() {
  $('focus-duration').value = focusDuration;
  $('settings-modal').classList.remove('hidden');
}

function saveSettings() {
  const value = Number($('focus-duration').value);
  if (!Number.isInteger(value) || value < 1 || value > 120) {
    return showToast('Choose a duration from 1 to 120 minutes');
  }
  focusDuration = value;
  localStorage.setItem('focusDuration', value);
  closeModals();
  if (!isFocused) updateRunningUI(false);
  showToast('Session settings saved');
}

// ================= STATS =================
function showStats() {
  if (!username) return showToast('Enter your name and join a room first');
  fetch(`/api/stats/${encodeURIComponent(username)}`)
    .then((response) => response.json())
    .then((data) => {
      $('stats-content').innerHTML = `
        <div class="stat-item"><span>Total sessions</span><strong>${data.totalSessions}</strong></div>
        <div class="stat-item"><span>Focus minutes</span><strong>${data.totalMinutes}</strong></div>
        <div class="stat-item"><span>Current room</span><strong>${currentRoom || '—'}</strong></div>
        <div class="stat-item"><span>Today</span><strong>${data.todayMinutes}</strong></div>`;
      $('stats-modal').classList.remove('hidden');
    })
    .catch(() => showToast('Could not load statistics'));
}

// ================= MODALS =================
function closeModals() {
  ['settings-modal', 'stats-modal', 'auth-modal', 'signup-modal'].forEach(id => $(id)?.classList.add('hidden'));
}

async function showAuth() {
  const response = await fetch('/api/auth/me').then(r => r.json()).catch(() => ({ user: null }));
  if (response.user) {
    if (confirm(`Signed in as ${response.user.name}. Sign out?`)) {
      await fetch('/api/auth/logout', { method: 'POST' });
      username = null;
      $('header-avatar').textContent = '?';
      showToast('Signed out');
    }
  } else {
    closeModals();
    $('auth-modal')?.classList.remove('hidden');
  }
}

function showSignUp() {
  closeModals();
  $('signup-modal')?.classList.remove('hidden');
}

function showSignIn() {
  closeModals();
  $('auth-modal')?.classList.remove('hidden');
}

async function signUp() {
  const name = $('signup-name').value.trim();
  const email = $('signup-email').value.trim();
  const password = $('signup-password').value;
  const response = await fetch('/api/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, email, password })
  }).then(async r => ({ ok: r.ok, data: await r.json() })).catch(() => ({ ok: false, data: { error: 'Could not connect.' } }));
  if (!response.ok) return showToast(response.data.error);
  applyAuthenticatedUser(response.data.user);
}

async function signIn() {
  const email = $('email').value.trim();
  const password = $('password').value;
  const response = await fetch('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  }).then(async r => ({ ok: r.ok, data: await r.json() })).catch(() => ({ ok: false, data: { error: 'Could not connect.' } }));
  if (!response.ok) return showToast(response.data.error);
  applyAuthenticatedUser(response.data.user);
}

function applyAuthenticatedUser(user) {
  username = user.name;
  $('username').value = user.name;
  $('header-avatar').textContent = user.name.charAt(0).toUpperCase();
  localStorage.setItem('username', user.name);
  closeModals();
  showToast(`Welcome, ${user.name}`);
}

// ================= SHARE =================
async function copyInvite() {
  if (!currentRoom) return;
  const url = `${location.origin}${location.pathname}?room=${currentRoom}`;
  try { await navigator.clipboard.writeText(url); showToast('Invite link copied'); }
  catch { showToast(`Room code: ${currentRoom}`); }
}

// ================= LEAVE =================
function leaveRoom(reload = true) {
  socket.emit('leave-room');
  if (reload) location.href = location.pathname;
  else {
    currentRoom = null;
    isFocused = false;
    $('room-screen').classList.add('hidden');
    $('join-screen').classList.remove('hidden');
  }
}

// ================= TONE =================
function playCompletionTone() {
  const context = new (window.AudioContext || window.webkitAudioContext)();
  [523.25, 659.25, 783.99].forEach((frequency, index) => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.08, context.currentTime + index * 0.16);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + index * 0.16 + 0.45);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(context.currentTime + index * 0.16);
    oscillator.stop(context.currentTime + index * 0.16 + 0.5);
  });
}

// ================= TOAST =================
function showToast(message) {
  let toast = $('toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'toast';
    toast.style.cssText = 'position:fixed;z-index:40;left:50%;bottom:24px;transform:translate(-50%,20px);padding:12px 18px;border:1px solid rgba(184,243,107,.25);border-radius:9px;background:#171b20;color:#dfe5d7;font-size:12px;opacity:0;transition:.25s;box-shadow:0 12px 40px rgba(0,0,0,.35);';
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.style.opacity = '1'; toast.style.transform = 'translate(-50%,0)';
  clearTimeout(toast.hideTimer);
  toast.hideTimer = setTimeout(() => { toast.style.opacity = '0'; toast.style.transform = 'translate(-50%,20px)'; }, 2600);
}

// ================= ESCAPE HTML =================
function escapeHtml(value) {
  const span = document.createElement('span');
  span.textContent = value;
  return span.innerHTML;
}

// ================= AMBIENT SOUNDS =================
function toggleAmbient() {
  ambientOn = !ambientOn;
  $('sound-btn').style.color = ambientOn ? 'var(--lime)' : '';
  if (ambientOn) startAmbient();
  else stopAmbient();
}

function changeAmbientMode() {
  ambientMode = $('sound-mode')?.value || 'rain';
  localStorage.setItem('ambientMode', ambientMode);
  if (ambientOn) startAmbient();
}

function createNoiseSource(color) {
  const seconds = 4;
  const buffer = ambientContext.createBuffer(1, ambientContext.sampleRate * seconds, ambientContext.sampleRate);
  const data = buffer.getChannelData(0);
  let last = 0;
  for (let i = 0; i < data.length; i++) {
    const white = Math.random() * 2 - 1;
    if (color === 'brown') {
      last = (last + 0.018 * white) / 1.018;
      data[i] = last * 3.5;
    } else if (color === 'ocean') {
      const swell = 0.45 + 0.55 * Math.sin((i / ambientContext.sampleRate) * Math.PI * 0.28);
      last = (last + 0.022 * white) / 1.022;
      data[i] = last * 4.5 * swell;
    } else {
      last = (last + 0.09 * white) / 1.09;
      data[i] = last * 2.2;
    }
  }
  const source = ambientContext.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  return source;
}

function startAmbient() {
  stopAmbient(false);
  if (!ambientContext) ambientContext = new (window.AudioContext || window.webkitAudioContext)();
  if (ambientContext.state === 'suspended') ambientContext.resume();

  const source = createNoiseSource(ambientMode);
  const filter = ambientContext.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = ambientMode === 'rain' ? 1450 : ambientMode === 'ocean' ? 780 : 450;
  const gain = ambientContext.createGain();
  gain.gain.value = ambientMode === 'ocean' ? 0.09 : 0.055;
  source.connect(filter).connect(gain).connect(ambientContext.destination);
  source.start();
  ambientNodes = [source];
}

function stopAmbient(update = true) {
  ambientNodes.forEach(node => { if (node?.stop) node.stop(); });
  ambientNodes = [];
  if (update) {
    ambientOn = false;
    $('sound-btn').style.color = '';
  }
}

// ================= INIT =================
document.addEventListener('DOMContentLoaded', async () => {
  $('username').value = localStorage.getItem('username') || '';
  $('timer').textContent = `${String(focusDuration).padStart(2, '0')}:00`;
  if ($('sound-mode')) $('sound-mode').value = ambientMode;

  try {
    const response = await fetch('/api/auth/me').then(r => r.json());
    if (response.user) {
      username = response.user.name;
      $('username').value = username;
      $('header-avatar').textContent = username.charAt(0).toUpperCase();
      localStorage.setItem('username', username);
    }
  } catch (_) {}

  $('room-code')?.addEventListener('input', (event) => {
    event.target.value = event.target.value.replace(/\D/g, '').slice(0, 4);
  });
  $('room-code')?.addEventListener('keydown', (event) => { if (event.key === 'Enter') createOrJoinRoom(); });
  $('username')?.addEventListener('keydown', (event) => { if (event.key === 'Enter') $('room-code')?.focus(); });
});