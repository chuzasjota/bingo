
const CARDS = BINGO.balls;
const CARD_BY_ID = Object.fromEntries(CARDS.map(c => [c.id, c]));
const gameName = 'Bingo', units = 'bolas';

function cardHTML(id) {
  const card = CARD_BY_ID[id];
  if (card) return `<span class="ball ball-${card.letter}"><small>${card.letter}</small>${id}</span>`;
  return '';
}

function toast(msg, ms = 2600) {
  let t = document.getElementById('toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

function confetti(container, n = 90) {
  const colors = ['#e8453c', '#ff8a1f', '#f4bf1d', '#2fae66', '#13a8a0', '#3a78d4', '#8a56d6', '#e8458f'];
  const frag = document.createDocumentFragment();
  for (let i = 0; i < n; i++) {
    const s = document.createElement('i');
    s.className = 'confeti';
    s.style.left = Math.random() * 100 + '%';
    s.style.background = colors[i % colors.length];
    s.style.animationDelay = Math.random() * 1.2 + 's';
    s.style.animationDuration = 2.4 + Math.random() * 2 + 's';
    s.style.transform = `rotate(${Math.random() * 360}deg)`;
    frag.appendChild(s);
  }
  container.appendChild(frag);
  setTimeout(() => container.querySelectorAll('.confeti').forEach((x) => x.remove()), 5500);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function tablaHTML(tabla, marks, opts = {}) {
  const m = new Set(marks);
  const pat = new Set(opts.pattern || []);
  const headers = [...'BINGO'].map(letter =>
    `<span class="column-title ball-${letter}" aria-hidden="true">${letter}</span>`
  ).join('');
  return headers + tabla.map((id, i) => {
    const cls = ['cell'];
    if (m.has(id)) cls.push('marked');
    if (opts.pattern) cls.push(pat.has(i) ? 'win' : 'dim');
    if (id === 0) return `<button disabled class="${cls.join(' ')} free" data-id="0">LIBRE</button>`;
    return `<button class="${cls.join(' ')} ball-${CARD_BY_ID[id].letter}" data-id="${id}" aria-pressed="${m.has(id)}" aria-label="${CARD_BY_ID[id].name}"><span>${id}</span></button>`;
  }).join('');
}

function setupModePickers(socket) {
  const pickers = document.querySelectorAll('.modePicker');
  for (const picker of pickers) {
    for (const [mode, name] of Object.entries(BINGO.names)) {
      picker.add(new Option(name, mode));
    }
    picker.onchange = () => socket.emit('host:settings', { mode: picker.value });
  }
  return state => {
    for (const picker of pickers) {
      picker.value = state.settings.mode;
      picker.disabled = ['playing', 'paused'].includes(state.status);
    }
  };
}

// La cuenta es informativa. Solo el servidor puede iniciar la ronda.
let countdownTimer;
function showNextRound(state) {
  const label = document.getElementById('nextRound');
  clearInterval(countdownTimer);
  label.hidden = !['won', 'ended'].includes(state.status);
  if (label.hidden) return;
  const online = state.players.filter(p => p.connected);
  const count = online.filter(p => p.ready).length;
  const ready = `${count} de ${online.length} listos`;
  if (state.nextRoundIn == null) {
    label.textContent = ready + ' · Esperando para jugar';
    return;
  }
  const end = Date.now() + state.nextRoundIn;
  function tick() {
    const seconds = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    label.textContent = ready + ' · Próxima ronda en ' + seconds + ' s';
    if (!seconds) clearInterval(countdownTimer);
  }
  countdownTimer = setInterval(tick, 250);
  tick();
}

// ---------- Voz del cantor (TV y celulares) ----------
// Los navegadores solo permiten hablar después de un toque: unlock() se llama
// desde un gesto del usuario y a partir de ahí speak() funciona con eventos.
function createVoice({ storageKey = 'bingo-voice' } = {}) {
  const synth = window.speechSynthesis;
  let voice = null, unlocked = false, preferred = '', list = [];
  try { preferred = localStorage.getItem(storageKey) || ''; } catch {}
  const listeners = [];
  const score = v => (/natural|premium|enhanced|neural|mejorada/i.test(v.name) ? 4 : 0) + (/^es[-_]mx/i.test(v.lang) ? 2 : 0);
  function pick() {
    if (!synth) return;
    list = synth.getVoices().filter(v => /^es([-_]|$)/i.test(v.lang)).sort((a, b) => score(b) - score(a));
    voice = list.find(v => v.voiceURI === preferred) || list[0] || null;
    listeners.forEach(fn => fn());
  }
  if (synth) { pick(); synth.addEventListener?.('voiceschanged', pick); }
  return {
    supported: !!synth,
    get unlocked() { return unlocked; },
    get voices() { return list; },
    get current() { return voice; },
    get preferred() { return voice?.voiceURI === preferred ? preferred : ''; },
    onVoices(fn) { listeners.push(fn); fn(); },
    choose(uri) {
      preferred = uri;
      try { localStorage.setItem(storageKey, uri); } catch {}
      pick();
    },
    unlock() {
      if (!synth || unlocked) return;
      unlocked = true;
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      synth.speak(u);
    },
    speak(text, rate = 0.95) {
      if (!synth || !unlocked) return;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = voice ? voice.lang : 'es-MX';
      if (voice) u.voice = voice;
      u.rate = rate; u.pitch = 1;
      u.onerror = e => {
        if (!['canceled', 'interrupted'].includes(e.error)) toast('No se pudo reproducir la voz. Prueba otra voz.');
      };
      synth.speak(u);
    },
    cancel() { synth?.cancel(); },
  };
}

function announcement(card) {
  return (card.letter === 'B' ? 'be' : card.letter) + ', ' + card.id;
}
