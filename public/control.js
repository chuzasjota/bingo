(() => {
  const $ = (id) => document.getElementById(id);
  papelPicado($('picado'));
  const q = new URLSearchParams(location.search);
  const code = (q.get('sala') || '').toUpperCase();
  let pair = location.hash.slice(1), control;
  const storageKey = 'bingo-control-' + code;
  history.replaceState(null, '', location.pathname + '?sala=' + encodeURIComponent(code));
  try { control = sessionStorage.getItem(storageKey); } catch {}
  $('code').textContent = code;
  const socket = io();
  let state = null;

  socket.on('connect', () => socket.emit('host:attach', { code, pair, control }, (res) => {
    if (!res.ok) { socket.disconnect(); document.querySelector('.wrap').innerHTML = '<h1>Ese control ya no sirve</h1><p>Vuelve a escanear el código desde la tele.</p>'; return; }
    pair = '';
    control = res.control;
    try { sessionStorage.setItem(storageKey, control); } catch {}
    render(res.state);
  }));
  document.querySelectorAll('.closeRoom').forEach(btn => {
    btn.onclick = () => {
      if (confirm('¿Cerrar la sala para todos? Se perderán las tablas y el marcador.')) socket.emit('host:close');
    };
  });
  socket.on('room:closed', () => {
    socket.disconnect();
    document.querySelector('.wrap').innerHTML = '<h1>Sala cerrada</h1><p>Escanea el nuevo código si quieres controlar otra sala.</p>';
  });
  socket.on('state', render);
  socket.on('ball', id => {
    if (state) render({ ...state, called: [...state.called, id] });
  });
  socket.on('progress', changes => {
    for (const [id, marks] of Object.entries(changes)) {
      const el = document.getElementById('marks-' + id);
      if (el) el.textContent = marks;
    }
  });
  socket.on('falseClaim', ({ name }) => toast(`🤥 ${name} gritó ${gameName} sin ganar`));

  const emit = (e, d) => socket.emit(e, d);
  $('startBtn').onclick = () => emit('host:start');
  $('pauseBtn').onclick = () => emit(state.status === 'paused' ? 'host:resume' : 'host:pause');
  $('nextBtn').onclick = () => emit('host:next');
  $('endBtn').onclick = () => { if (confirm('¿Terminar la ronda sin ganador?')) emit('host:end'); };
  const syncMode = setupModePickers(socket);
  $('speedSeg').onclick = (e) => e.target.dataset.s && emit('host:settings', { interval: +e.target.dataset.s });
  $('easySeg').onclick = (e) => e.target.dataset.e && emit('host:settings', { easy: e.target.dataset.e === '1' });
  $('players').onclick = (e) => {
    const id = e.target.dataset.kick;
    if (id && confirm('¿Sacar a este jugador?')) emit('host:kick', { playerId: id });
  };

  const segOn = (el, a, v) => el.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset[a] === String(v)));

  function render(s) {
    const samePlayers = state?.players === s.players;
    state = s;
    showNextRound(s);
    const st = s.status, active = st === 'playing' || st === 'paused', done = st === 'won' || st === 'ended';
    $('startBtn').classList.toggle('hidden', st !== 'lobby');
    $('pauseBtn').classList.toggle('hidden', !active);
    $('nextBtn').classList.toggle('hidden', !active);
    $('endBtn').classList.toggle('hidden', !active);
    $('pauseBtn').textContent = st === 'paused' ? '▶ Seguir' : '⏸ Pausar';
    $('gameOptions').hidden = done;
    $('modeLabel').textContent = done ? 'Próxima ronda' : 'Para ganar';
    syncMode(s);
    segOn($('speedSeg'), 's', s.settings.interval);
    segOn($('easySeg'), 'e', s.settings.easy ? 1 : 0);

    const n = s.called.length;
    $('cur').innerHTML = n ? cardHTML(s.called[n - 1]) : '';
    $('curName').textContent = n ? CARD_BY_ID[s.called[n - 1]].name : (st === 'lobby' ? 'Sala de espera' : '—');
    const label = { lobby: 'Esperando jugadores', playing: 'Cantando', paused: 'En pausa', won: `¡Ganó ${s.winner?.name || ''}!`, ended: 'Ronda terminada' }[st];
    $('sub').textContent = `${label} · ${n}/${s.deckSize} ${units} · ${s.modeName}`;

    if (samePlayers) return;
    $('players').innerHTML = s.players.length ? s.players.map((p) =>
      `<div class="pl"><span>${p.connected ? '🟢' : '⚪'} ${esc(p.name)} · <span id="marks-${p.id}">${p.marks}</span>/24 ${p.wins ? '· 🏆 ' + p.wins : ''}</span>
       ${done ? (p.ready ? '✓ Listo' : '') : `<button class="x" data-kick="${p.id}">✕</button>`}</div>`).join('') : '<em>Nadie todavía</em>';
  }
})();
