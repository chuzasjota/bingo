(() => {
  const $ = (id) => document.getElementById(id);
  $('fan').innerHTML = [7, 23, 36, 48, 65].map((id) => `<div>${cardHTML(id)}</div>`).join('');

  const params = new URLSearchParams(location.search);
  let code = (params.get('sala') || '').toUpperCase();
  if (code) { $('codeIn').value = code; $('codeBox').classList.add('hidden'); }
  try { $('nameIn').value = localStorage.getItem('bingo-name') || ''; } catch {}

  const socket = io();
  let me = null, state = null, joined = false, lastN = -1, lastStatus = null;
  const pidKey = () => 'bingo-session-' + code;
  let current = null;
  function session() {
    if (current?.code === code) return current;
    try { return JSON.parse(localStorage.getItem(pidKey())); } catch { return null; }
  }

  let joining = false;
  function join() {
    if (joining || !socket.connected) return;
    const name = $('nameIn').value.trim();
    code = ($('codeIn').value || code).trim().toUpperCase();
    const saved = session();
    if (!name && !saved) { $('err').textContent = 'Escribe tu nombre 🙂'; return; }
    if (!code) { $('err').textContent = 'Falta el código de la sala.'; $('codeBox').classList.remove('hidden'); return; }
    joining = true;
    socket.emit('player:join', { code, name, playerId: saved?.playerId, sessionToken: saved?.sessionToken }, (res) => {
      joining = false;
      if (!res.ok) {
        if (res.expired) {
          current = null;
          try { localStorage.removeItem(pidKey()); } catch {}
        }
        joined = false;
        $('play').classList.add('hidden'); $('join').classList.remove('hidden');
        $('err').textContent = res.error; $('codeBox').classList.remove('hidden'); return;
      }
      current = { code, playerId: res.playerId, sessionToken: res.sessionToken };
      try { localStorage.setItem(pidKey(), JSON.stringify(current)); localStorage.setItem('bingo-name', res.me.name); } catch {}
      joined = true;
      history.replaceState(null, '', '?sala=' + code);
      $('join').classList.add('hidden');
      $('play').classList.remove('hidden');
      me = res.me; render(res.state);
      keepAwake();
    });
  }
  $('joinBtn').onclick = () => join();
  $('nameIn').onkeydown = (e) => { if (e.key === 'Enter') join(); };

  socket.on('connect', () => {
    $('banner').classList.add('hidden');
    // Si ya estabas en esta sala, vuelves directo con tu misma tabla.
    if (code && session()) join();
  });
  socket.on('disconnect', () => { joining = false; if (joined) $('banner').classList.remove('hidden'); });
  socket.on('state', render);
  socket.on('ball', id => {
    if (state) render({ ...state, called: [...state.called, id] });
  });
  socket.on('me', (m) => { me = m; drawTabla(); });
  socket.on('room:closed', () => {
    try { localStorage.removeItem(pidKey()); } catch {}
    location.replace('/?cerrada=1');
  });
  if (params.has('cerrada')) $('err').textContent = 'El anfitrión cerró la sala.';
  socket.on('kicked', () => {
    try { localStorage.removeItem(pidKey()); } catch {}
    current = null; joined = false; me = null; state = null; lastStatus = null; lastN = -1;
    $('play').classList.add('hidden'); $('join').classList.remove('hidden');
    $('err').textContent = 'Te sacaron de la sala.';
  });
  socket.on('falseClaim', ({ name }) => { if (me && name !== me.name) toast(`🤥 ${name} gritó ${gameName}… ¡pero no!`); });

  $('tabla').onclick = (e) => {
    const cell = e.target.closest('.cell');
    if (!cell || !state || !['playing', 'paused'].includes(state.status)) return;
    const id = +cell.dataset.id;
    socket.emit('player:mark', { cardId: id }, (res) => {
      if (res.ok) { me.marks = res.marks; drawTabla(); if (navigator.vibrate) navigator.vibrate(15); }
      else if (res.reason === 'not-called') {
        cell.classList.remove('shake'); void cell.offsetWidth; cell.classList.add('shake');
        toast(`${CARD_BY_ID[id].name} todavía no sale 😉`, 1600);
      }
    });
  };

  $('bingoBtn').onclick = () => {
    socket.emit('player:claim', null, (res) => {
      if (res.ok) return;
      if (res.reason === 'bad') { toast(`Todavía no tienes ${gameName}. ¡Revisa tus marcas!`, 3000); if (navigator.vibrate) navigator.vibrate([60, 60, 60]); }
    });
  };
  $('choices').onclick = (e) => {
    const choice = e.target.dataset.choice;
    if (choice && socket.connected) socket.emit('player:choice', { choice, round: state.round });
  };
  $('rerollBtn').onclick = () => socket.emit('player:reroll');

  function drawTabla() {
    if (!me) return;
    const hint = state && state.settings.easy ? new Set(state.called) : null;
    for (const button of $('choices').children) {
      button.setAttribute('aria-pressed', String(button.dataset.choice === me.choice));
    }
    const board = $('tabla');
    board.style.setProperty('--paper-hue', me.paperHue + 'deg');
    const key = me.tabla.join(',');
    if (board.dataset.cards !== key) {
      board.innerHTML = tablaHTML(me.tabla, me.marks);
      board.dataset.cards = key;
    }
    for (const cell of board.querySelectorAll('.cell')) {
      const id = Number(cell.dataset.id);
      const marked = me.marks.includes(id);
      if (cell.classList.contains('marked') !== marked) {
        cell.classList.toggle('marked', marked);
        cell.setAttribute('aria-pressed', String(marked));
      }
      cell.classList.toggle('hint', !marked && !!hint?.has(id));
    }
    $('meName').textContent = '🎱 ' + me.name;
    // ¿Ya tienes con qué ganar? El botón late.
    $('bingoBtn').classList.toggle('pulse', !!state && ['playing', 'paused'].includes(state.status) && hasWin());
  }

  function hasWin() {
    return !!BINGO.winningPattern(state.settings.mode, me.tabla, new Set(me.marks));
  }

  function render(s) {
    if (!s) return;
    state = s;
    showNextRound(s);
    const n = s.called.length;
    const active = ['playing', 'paused'].includes(s.status);
    $('modeTxt').textContent = s.modeName;
    $('rerollBtn').classList.toggle('hidden', s.status !== 'lobby');
    $('bingoBtn').disabled = !active;

    if (n === 0) {
      $('cur').innerHTML = '';
      $('curName').textContent = s.status === 'lobby' ? 'Esperando que empiece…' : '¡Se va y se corre…!';
      $('curSub').textContent = s.status === 'lobby' ? `${s.players.length} jugando · Puedes cambiar de tabla` : '';
      $('prev').innerHTML = '';
    } else {
      const id = s.called[n - 1];
      if (n !== lastN) $('cur').innerHTML = `<div class="flip">${cardHTML(id)}</div>`;
      $('curName').textContent = CARD_BY_ID[id].name;
      $('curSub').textContent = `Bola ${n} de ${s.deckSize}` + (s.status === 'paused' ? ' · en pausa' : '');
      if (n !== lastN) $('prev').innerHTML = s.called.slice(Math.max(0, n - 3), n - 1).reverse().map((p) => `<div>${cardHTML(p)}</div>`).join('');
      if (n > lastN && me && me.tabla.includes(id) && navigator.vibrate) navigator.vibrate(40);
    }
    lastN = n;
    $('msg').textContent = s.status === 'paused' ? '⏸ El juego está en pausa' : '';

    // Resultado
    const done = s.status === 'won' || s.status === 'ended';
    $('result').classList.toggle('show', done);
    if (done && lastStatus !== s.status) {
      const w = s.winner;
      if (w && me && w.playerId === me.id) {
        $('resTitle').textContent = '¡GANASTE!';
        $('resText').textContent = `¡${gameName} en ${w.cardCount} ${units}! 🎉`;
        confetti($('result'));
        if (navigator.vibrate) navigator.vibrate([100, 50, 100, 50, 300]);
      } else if (w) {
        $('resTitle').textContent = `¡${gameName}!`;
        $('resText').textContent = `Ganó ${w.name}. ¡A la próxima!`;
      } else {
        $('resTitle').textContent = 'Fin de la ronda';
        $('resText').textContent = 'Elige tu tabla para la próxima ronda.';
      }
    }
    lastStatus = s.status;
    drawTabla();
  }

  // Que la pantalla no se apague mientras juegas
  let lock = null;
  async function keepAwake() {
    try { if ('wakeLock' in navigator && !lock) { lock = await navigator.wakeLock.request('screen'); lock.onrelease = () => (lock = null); } } catch {}
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && joined) keepAwake(); });
})();
