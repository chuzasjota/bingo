(() => {
  const $ = (id) => document.getElementById(id);
  $('fan').innerHTML = [7, 23, 36, 48, 65].map((id) => `<div>${cardHTML(id)}</div>`).join('');

  const params = new URLSearchParams(location.search);
  let code = (params.get('sala') || '').toUpperCase();
  if (code) { $('codeIn').value = code; $('codeBox').classList.add('hidden'); $('createBox').classList.add('hidden'); }
  try { $('nameIn').value = localStorage.getItem('bingo-name') || ''; } catch {}

  const socket = io();
  let me = null, state = null, joined = false, lastN = -1, lastStatus = null;
  const pidKey = () => 'bingo-session-' + code;
  let current = null;
  function session() {
    if (current?.code === code) return current;
    try { return JSON.parse(localStorage.getItem(pidKey())); } catch { return null; }
  }

  // ---------- Voz en cada celular ----------
  // Así se puede jugar a distancia: cada celular canta las bolas por su cuenta.
  // Si no eligieron nada, la voz se enciende cuando la sala no tiene tele.
  const voice = createVoice();
  const voiceKey = 'bingo-player-voice';
  function voicePref() { try { return localStorage.getItem(voiceKey); } catch { return null; } }
  function voiceOn() {
    const pref = voicePref();
    if (pref != null) return pref === '1';
    return !!state?.hostId;
  }
  const speak = (text, rate) => { if (voiceOn()) voice.speak(text, rate); };
  function drawVoice() {
    const on = voice.supported && voiceOn();
    $('voiceToggle').classList.toggle('hidden', !voice.supported);
    $('voiceToggle').textContent = on ? '🔊' : '🔇';
    $('voiceToggle').setAttribute('aria-pressed', String(on));
    $('voiceTip').classList.toggle('hidden', !joined || !on || voice.unlocked);
  }
  function unlockVoice() { voice.unlock(); drawVoice(); }
  $('voiceToggle').onclick = () => {
    const on = !voiceOn();
    try { localStorage.setItem(voiceKey, on ? '1' : '0'); } catch {}
    voice.unlock();
    if (on) voice.speak('Voz activada'); else voice.cancel();
    drawVoice();
  };
  $('voiceTip').onclick = () => { unlockVoice(); voice.speak('Voz activada'); };
  // Cualquier toque sirve para que el navegador deje hablar.
  document.addEventListener('pointerdown', () => { if (joined && voiceOn() && !voice.unlocked) unlockVoice(); }, true);

  let joining = false;
  function onJoined(res) {
    joining = false;
    if (!res.ok) {
      if (res.expired) {
        current = null;
        try { localStorage.removeItem(pidKey()); } catch {}
      }
      joined = false;
      $('play').classList.add('hidden'); $('join').classList.remove('hidden');
      $('err').textContent = res.error || 'No se pudo entrar. Intenta de nuevo.';
      if (!params.has('sala')) { $('codeBox').classList.remove('hidden'); $('createBox').classList.remove('hidden'); }
      return;
    }
    code = res.code;
    current = { code, playerId: res.playerId, sessionToken: res.sessionToken };
    try { localStorage.setItem(pidKey(), JSON.stringify(current)); localStorage.setItem('bingo-name', res.me.name); } catch {}
    joined = true;
    history.replaceState(null, '', '?sala=' + code);
    $('join').classList.add('hidden');
    $('play').classList.remove('hidden');
    me = res.me; render(res.state);
    keepAwake();
  }
  function join() {
    if (joining || !socket.connected) return;
    const name = $('nameIn').value.trim();
    code = ($('codeIn').value || code).trim().toUpperCase();
    const saved = session();
    if (!name && !saved) { $('err').textContent = 'Escribe tu nombre 🙂'; return; }
    if (!code) { $('err').textContent = 'Escribe el código de la sala o crea una nueva.'; $('codeBox').classList.remove('hidden'); return; }
    joining = true;
    socket.emit('player:join', { code, name, playerId: saved?.playerId, sessionToken: saved?.sessionToken }, onJoined);
  }
  function create() {
    if (joining || !socket.connected) return;
    const name = $('nameIn').value.trim();
    if (!name) { $('err').textContent = 'Escribe tu nombre 🙂'; return; }
    joining = true;
    socket.emit('player:create', { name }, onJoined);
  }
  $('joinBtn').onclick = () => { voice.unlock(); join(); };
  $('createBtn').onclick = () => { voice.unlock(); create(); };
  $('nameIn').onkeydown = (e) => { if (e.key === 'Enter') { voice.unlock(); join(); } };

  socket.on('connect', () => {
    $('banner').classList.add('hidden');
    // Si ya estabas en esta sala, vuelves directo con tu misma tabla.
    if (code && session()) join();
  });
  socket.on('disconnect', () => { joining = false; if (joined) $('banner').classList.remove('hidden'); });
  socket.on('state', render);
  socket.on('ball', id => {
    if (!state) return;
    render({ ...state, called: [...state.called, id] });
    speak(announcement(CARD_BY_ID[id]));
  });
  socket.on('me', (m) => { me = m; drawTabla(); });
  socket.on('room:closed', () => {
    try { localStorage.removeItem(pidKey()); } catch {}
    voice.cancel();
    location.replace('/?cerrada=1');
  });
  socket.on('join:qr', data => { $('joinQr').src = data; });
  socket.on('progress', changes => {
    for (const [id, marks] of Object.entries(changes)) {
      const el = document.getElementById('pm-' + id);
      if (el) el.textContent = marks;
    }
  });
  if (params.has('cerrada')) $('err').textContent = 'El anfitrión cerró la sala.';
  socket.on('kicked', () => {
    try { localStorage.removeItem(pidKey()); } catch {}
    current = null; joined = false; me = null; state = null; lastStatus = null; lastN = -1;
    $('play').classList.add('hidden'); $('join').classList.remove('hidden');
    $('err').textContent = 'Te sacaron de la sala.';
  });
  socket.on('falseClaim', ({ name }) => {
    if (!me || name === me.name) return;
    toast(`🤥 ${name} gritó ${gameName}… ¡pero no!`);
    speak(`¡Uy! ${name}, todavía no es ${gameName}.`);
  });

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

  // ---------- Anfitrión desde el celular ----------
  const isHost = () => !!(me && state && state.hostId === me.id);
  const emit = (ev, data) => socket.emit(ev, data);
  const inviteLink = () => location.origin + '/?sala=' + code;
  async function invite() {
    const url = inviteLink();
    if (navigator.share) {
      try { await navigator.share({ title: 'Bingo', text: `¡Juguemos Bingo! Entra a la sala ${code}`, url }); return; }
      catch (e) { if (e.name === 'AbortError') return; }
    }
    copyLink();
  }
  async function copyLink() {
    try { await navigator.clipboard.writeText(inviteLink()); toast('Enlace copiado. ¡Pégalo en el chat!'); }
    catch { prompt('Copia este enlace:', inviteLink()); }
  }
  $('inviteBtn').onclick = invite;
  $('shareBtn').onclick = invite;
  $('copyBtn').onclick = copyLink;
  const openPanel = () => { $('hostPanel').classList.add('show'); renderHost(); };
  $('hostBtn').onclick = openPanel;
  $('resHost').onclick = openPanel;
  $('hostClose').onclick = () => $('hostPanel').classList.remove('show');
  $('hostPanel').onclick = (e) => { if (e.target === $('hostPanel')) $('hostPanel').classList.remove('show'); };
  const togglePause = () => emit(state.status === 'paused' ? 'host:resume' : 'host:pause');
  $('startBtn').onclick = () => { unlockVoice(); emit('host:start'); };
  $('panelStart').onclick = () => { unlockVoice(); emit('host:start'); $('hostPanel').classList.remove('show'); };
  $('hostPauseBtn').onclick = togglePause;
  $('panelPause').onclick = togglePause;
  $('panelNext').onclick = () => emit('host:next');
  $('panelEnd').onclick = () => { if (confirm('¿Terminar esta ronda sin ganador?')) emit('host:end'); };
  $('panelCloseRoom').onclick = () => {
    if (confirm('¿Cerrar la sala para todos? Se perderán las tablas y el marcador.')) emit('host:close');
  };
  $('speedSeg').onclick = (e) => { if (e.target.dataset.s) emit('host:settings', { interval: +e.target.dataset.s }); };
  $('easySeg').onclick = (e) => { if (e.target.dataset.e) emit('host:settings', { easy: e.target.dataset.e === '1' }); };
  $('panelPlayers').onclick = (e) => {
    const id = e.target.dataset.kick;
    if (id && confirm('¿Sacar a este jugador?')) emit('host:kick', { playerId: id });
  };
  const syncMode = setupModePickers(socket);
  const segOn = (el, a, v) => el.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset[a] === String(v)));

  function renderHost() {
    const host = isHost();
    const st = state?.status;
    const active = st === 'playing' || st === 'paused';
    $('hostBtn').classList.toggle('hidden', !host);
    $('resHost').classList.toggle('hidden', !host);
    $('inviteBar').classList.toggle('hidden', !host || st !== 'lobby');
    $('startBtn').classList.toggle('hidden', !host || st !== 'lobby');
    $('bingoBtn').classList.toggle('hidden', host && st === 'lobby');
    $('hostPauseBtn').classList.toggle('hidden', !host || !active);
    $('hostPauseBtn').textContent = st === 'paused' ? '▶' : '⏸';
    $('hostPauseBtn').setAttribute('aria-label', st === 'paused' ? 'Seguir' : 'Pausar');
    if (!host) { $('hostPanel').classList.remove('show'); return; }
    $('inviteCode').textContent = code;
    if (!$('hostPanel').classList.contains('show')) return;
    const done = st === 'won' || st === 'ended';
    $('hostTitle').textContent = 'Tu sala';
    $('panelCode').textContent = code;
    $('panelLink').textContent = inviteLink().replace(/^https?:\/\//, '');
    $('panelModeLabel').textContent = done ? 'Para ganar la próxima ronda' : 'Para ganar';
    syncMode(state);
    segOn($('speedSeg'), 's', state.settings.interval);
    segOn($('easySeg'), 'e', state.settings.easy ? 1 : 0);
    $('panelStart').classList.toggle('hidden', st !== 'lobby');
    for (const id of ['panelPause', 'panelNext', 'panelEnd']) $(id).classList.toggle('hidden', !active);
    $('panelPause').textContent = st === 'paused' ? '▶ Seguir' : '⏸ Pausar';
    $('panelPlayers').innerHTML = state.players.map((p) =>
      `<div class="pl"><span>${p.connected ? '🟢' : '⚪'} ${esc(p.name)}${p.id === me.id ? ' (tú)' : ''} · <span id="pm-${p.id}">${p.marks}</span>/24${p.wins ? ' · 🏆 ' + p.wins : ''}</span>
       ${p.id === me.id ? '' : done ? (p.ready ? '✓ Listo' : '') : `<button class="x" data-kick="${p.id}" aria-label="Sacar a ${esc(p.name)}">✕</button>`}</div>`).join('');
  }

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
    const prevStatus = state?.status;
    state = s;
    if (s.status === 'playing' && prevStatus && !['playing', 'paused'].includes(prevStatus)) speak('¡Se va y se corre!', 1);
    showNextRound(s);
    const n = s.called.length;
    const active = ['playing', 'paused'].includes(s.status);
    $('modeTxt').textContent = s.modeName;
    $('rerollBtn').classList.toggle('hidden', s.status !== 'lobby');
    $('bingoBtn').disabled = !active;

    if (n === 0) {
      $('cur').innerHTML = '';
      $('curName').textContent = s.status === 'lobby' ? (isHost() ? 'Invita a tus amigos' : 'Esperando que empiece…') : '¡Se va y se corre…!';
      $('curSub').textContent = s.status === 'lobby'
        ? `${s.players.length} jugando · ` + (isHost() ? 'Empieza cuando estén todos' : 'Puedes cambiar de tabla') : '';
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
    const hostAway = !!s.hostId && !s.players.find(p => p.id === s.hostId)?.connected;
    $('msg').textContent = s.status !== 'paused' ? ''
      : hostAway ? '⏸ En pausa: esperando a que vuelva el anfitrión' : '⏸ El juego está en pausa';

    // Resultado
    const done = s.status === 'won' || s.status === 'ended';
    $('result').classList.toggle('show', done);
    if (done && lastStatus !== s.status) {
      const w = s.winner;
      if (w && ['playing', 'paused'].includes(lastStatus)) speak(`¡${gameName}! ¡Ganó ${w.name}!`, 1);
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
    renderHost();
    drawVoice();
  }

  // Que la pantalla no se apague mientras juegas
  let lock = null;
  async function keepAwake() {
    try { if ('wakeLock' in navigator && !lock) { lock = await navigator.wakeLock.request('screen'); lock.onrelease = () => (lock = null); } } catch {}
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && joined) keepAwake(); });
})();
