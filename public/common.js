
const CARDS = BINGO.balls;
const CARD_BY_ID = Object.fromEntries(CARDS.map(c => [c.id, c]));
const gameName = 'Bingo', units = 'bolas';

function cardHTML(id) {
  const card = CARD_BY_ID[id];
  if (card) return `<span class="ball ball-${card.letter}"><small>${card.letter}</small>${id}</span>`;
  return '';
}

function papelPicado(el) {
  const colors = ['#e8453c', '#ff8a1f', '#f4bf1d', '#2fae66', '#13a8a0', '#3a78d4', '#8a56d6', '#e8458f'];
  const n = Math.ceil(window.innerWidth / 70) + 1;
  el.innerHTML = Array.from({ length: n }, (_, i) => `<span style="background:${colors[i % colors.length]}"></span>`).join('');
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

async function publicBase() {
  try {
    const r = await fetch('/api/config');
    const j = await r.json();
    if (j.publicUrl) return j.publicUrl;
  } catch {}
  return location.origin;
}

function tablaHTML(tabla, marks, opts = {}) {
  const m = new Set(marks);
  const pat = new Set(opts.pattern || []);
  return tabla.map((id, i) => {
    const cls = ['cell'];
    if (m.has(id)) cls.push('marked');
    if (opts.pattern) cls.push(pat.has(i) ? 'win' : 'dim');
    if (id === 0) return `<button disabled class="${cls.join(' ')} free" data-id="0">LIBRE</button>`;
    return `<button class="${cls.join(' ')}" data-id="${id}" aria-pressed="${m.has(id)}" aria-label="${CARD_BY_ID[id].name}">${cardHTML(id)}</button>`;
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
