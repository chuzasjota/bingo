(() => {
  const $ = (id) => document.getElementById(id);

  const socket = io();
  const hostStorage = 'bingo-host';
  let state = null;
  let lastCalledCount = -1, lastRound = -1, lastStatus = null, voiceOk = false;

  // ---------- Voz ----------
  const synth = window.speechSynthesis;
  let voice = null;
  const voices = $('voices');
  let preferred = '';
  try { preferred = localStorage.getItem('bingo-voice') || ''; } catch {}
  function voiceScore(v) {
    const quality = /natural|premium|enhanced|neural|mejorada/i.test(v.name);
    return (quality ? 4 : 0) + (/^es[-_]mx/i.test(v.lang) ? 2 : 0);
  }
  function pickVoice() {
    const list = synth.getVoices().filter(v => /^es([-_]|$)/i.test(v.lang))
      .sort((a,b) => voiceScore(b) - voiceScore(a));
    voices.replaceChildren(new Option(list.length ? 'Automática · ' + list[0].name : 'Automática', ''));
    for (const v of list) voices.add(new Option(v.name + ' · ' + v.lang, v.voiceURI));
    voice = list.find(v => v.voiceURI === preferred) || list[0] || null;
    voices.value = voice?.voiceURI === preferred ? preferred : '';
  }
  if (synth) {
    pickVoice();
    synth.onvoiceschanged = pickVoice;
    voices.onchange = () => {
      preferred = voices.value;
      try { localStorage.setItem('bingo-voice', preferred); } catch {}
      pickVoice();
    };
    $('preview').onclick = () => { unlockVoice(); speak(announcement(CARD_BY_ID[1])); };
  } else {
    voices.parentElement.textContent = 'Este navegador no admite voz.';
  }
  function announcement(card) {
    return (card.letter === 'B' ? 'be' : card.letter) + ', ' + card.id;
  }
  function speak(text, rate = 0.95) {
    if (!synth || !voiceOk) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = voice ? voice.lang : 'es-MX';
    if (voice) u.voice = voice;
    u.rate = rate; u.pitch = 1;
    u.onerror = e => {
      if (!['canceled', 'interrupted'].includes(e.error)) toast('No se pudo reproducir la voz. Prueba otra voz.');
    };
    synth.speak(u);
  }
  function unlockVoice() {
    voiceOk = true;
    $('voiceBtn').classList.add('hidden');
    if (synth) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u); }
  }
  $('voiceBtn').onclick = () => { unlockVoice(); speak('¡Listo! La voz está activada.'); };

  // ---------- Conexión ----------
  const saved = () => { try { return JSON.parse(localStorage.getItem(hostStorage) || 'null'); } catch { return null; } };
  const save = (v) => { try { localStorage.setItem(hostStorage, JSON.stringify(v)); } catch {} };

  function onHosted(res) {
    if (!res.ok) { toast(res.error || 'No se pudo abrir la sala.'); return; }
    save({ code: res.code, hostKey: res.hostKey });
    const join = `${location.origin}/?sala=${res.code}`;
    $('code').textContent = res.code;
    $('code2').textContent = res.code;
    $('url').textContent = join.replace(/^https?:\/\//, '');
    render(res.state);
  }
  function createRoom() { socket.emit('host:create', null, onHosted); }

  socket.on('join:qr', data => { $('qr').src = $('qrMini').src = data; });
  socket.on('qr:error', () => toast('No se pudo generar el QR.'));
  socket.on('connect', () => {
    const s = saved();
    if (s) socket.emit('host:attach', s, (res) => (res.ok ? onHosted(res) : createRoom()));
    else createRoom();
  });
  document.querySelectorAll('.closeRoom').forEach(btn => {
    btn.onclick = () => {
      if (confirm('¿Cerrar la sala para todos? Se perderán las tablas y el marcador.')) socket.emit('host:close');
    };
  });
  let replacing = false;
  socket.on('room:closed', () => {
    socket.disconnect();
    if (synth) synth.cancel();
    save(null);
    if (replacing) return location.reload();
    document.body.innerHTML = `<main style="text-align:center;padding-top:30vh"><h1>Sala cerrada</h1><a class="btn green" href="/tv.html">Crear otra sala</a></main>`;
  });
  socket.on('state', render);
  socket.on('ball', id => {
    if (state) render({ ...state, called: [...state.called, id] });
  });
  socket.on('falseClaim', ({ name }) => {
    toast(`🤥 ¡${name} gritó ${gameName}… pero todavía no!`, 3500);
    speak(`¡Uy! ${name}, todavía no es ${gameName}.`);
  });

  // ---------- Acciones ----------
  const emit = (ev, data) => socket.emit(ev, data);
  $('startBtn').onclick = () => { unlockVoice(); emit('host:start'); };
  $('pauseBtn').onclick = () => { unlockVoice(); emit(state.status === 'paused' ? 'host:resume' : 'host:pause'); };
  $('nextBtn').onclick = () => { unlockVoice(); emit('host:next'); };
  $('endBtn').onclick = () => { if (confirm('¿Terminar esta ronda sin ganador?')) emit('host:end'); };
  $('newRoomBtn').onclick = () => { if (confirm('¿Crear una sala nueva? Los jugadores tendrán que volver a entrar.')) { replacing = true; emit('host:close'); } };
  let expiry;
  function closeCtrl() {
    clearTimeout(expiry);
    $('ctrlBox').classList.remove('show');
    $('ctrlQr').removeAttribute('src');
    if (socket.connected) socket.emit('host:cancelPair');
  }
  function showCtrl() {
    if (!socket.connected) return;
    socket.emit('host:pair', null, res => {
      if (!res.ok) return toast('No se pudo crear el QR. Intenta más tarde.');
      $('ctrlQr').src = res.data;
      $('ctrlBox').classList.add('show');
      clearTimeout(expiry);
      expiry = setTimeout(closeCtrl, 120000);
    });
  }
  $('ctrlBtn1').onclick = showCtrl; $('ctrlBtn2').onclick = showCtrl;
  $('ctrlClose').onclick = closeCtrl;
  socket.on('paired', closeCtrl);
  socket.on('disconnect', closeCtrl);
  socket.on('progress', changes => {
    for (const [id, marks] of Object.entries(changes)) {
      const el = document.getElementById('bar-' + id);
      if (el) el.style.width = Math.round(marks / 24 * 100) + '%';
    }
  });

  const syncMode = setupModePickers(socket);
  const speedClick = (e) => { const s = e.target.dataset.s; if (s) emit('host:settings', { interval: +s }); };
  $('speedSeg').onclick = speedClick; $('speedSeg2').onclick = speedClick;
  $('easySeg').onclick = (e) => { if (e.target.dataset.e) emit('host:settings', { easy: e.target.dataset.e === '1' }); };

  document.addEventListener('keydown', (e) => {
    if (!state) return;
    if (e.code === 'Space' && ['playing', 'paused'].includes(state.status)) { e.preventDefault(); $('pauseBtn').click(); }
    if (e.code === 'ArrowRight') $('nextBtn').click();
  });

  // ---------- Pintar ----------
  function segOn(el, attr, val) {
    el.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset[attr] === String(val)));
  }

  function render(s) {
    if (!s) return;
    const prev = state;
    state = s;
    showNextRound(s);
    const inGame = ['playing', 'paused', 'won', 'ended'].includes(s.status);
    $('lobby').classList.toggle('hidden', inGame);
    $('game').classList.toggle('hidden', !inGame);

    syncMode(s);
    segOn($('speedSeg'), 's', s.settings.interval);
    segOn($('speedSeg2'), 's', s.settings.interval);
    segOn($('easySeg'), 'e', s.settings.easy ? 1 : 0);

    // Jugadores (sala de espera)
    $('pcount').textContent = s.players.length ? `(${s.players.length})` : '';
    if (!inGame) $('lobbyPlayers').innerHTML = s.players.length
      ? s.players.map((p) => `<span class="chip ${p.connected ? '' : 'off'}">🎱 ${esc(p.name)}</span>`).join('')
      : '<span class="empty">Todavía no entra nadie… ¡escaneen el código!</span>';
    $('startBtn').disabled = s.players.length === 0;

    if (inGame) renderGame(s, prev);

    // Ganador
    const showWin = s.status === 'won' || s.status === 'ended';
    $('winner').classList.toggle('show', showWin);
    if (showWin) renderWinner(s, lastStatus !== s.status);
    if (inGame && !voiceOk && s.status === 'playing') $('voiceBtn').classList.remove('hidden');
    lastStatus = s.status;
  }

  function renderGame(s, prev) {
    const called = s.called;
    const n = called.length;
    $('modeLabel').textContent = `Se juega: ${s.modeName}`;
    $('count').textContent = n ? `Bola ${n} de ${s.deckSize}` : `Ronda ${s.round}`;
    $('pausedBadge').classList.toggle('hidden', s.status !== 'paused');
    $('pauseBtn').textContent = s.status === 'paused' ? '▶ Seguir' : '⏸ Pausar';

    const newRound = s.round !== lastRound;
    if (newRound) { lastRound = s.round; lastCalledCount = 0; }

    if (n === 0) {
      $('bigWrap').innerHTML = `<div class="waiting">¡Se va y se corre…!</div>`;
    } else {
      const id = called[n - 1];
      const c = CARD_BY_ID[id];
      if (n !== lastCalledCount) $('bigWrap').innerHTML = `<div class="big flip">${cardHTML(id)}</div>`;
      if (n > lastCalledCount) speak(announcement(c));
    }
    lastCalledCount = n;

    const on = new Set(called);
    const last = called[n - 1];
    const board = $('board');
    if (!board.children.length) board.innerHTML = CARDS.map((c) => `<div class="m" data-id="${c.id}">${cardHTML(c.id)}</div>`).join('');
    for (const el of board.children) {
      const id = +el.dataset.id;
      el.classList.toggle('on', on.has(id));
      el.classList.toggle('last', id === last);
    }

    // Jugadores con avance
    if (prev?.players === s.players) return;
    $('strip').innerHTML = s.players.map((p) => {
      const pct = Math.round((p.marks / 24) * 100);
      return `<span class="chip ${p.connected ? '' : 'off'}">${esc(p.name)}
        <span class="bar"><i id="bar-${p.id}" style="width:${pct}%"></i></span>${p.wins ? `<span class="wins">🏆 ${p.wins}</span>` : ''}</span>`;
    }).join('');
  }

  function renderWinner(s, isNew) {
    const w = s.winner;
    if (w) {
      $('winTitle').textContent = `¡${gameName.toUpperCase()}!`;
      $('winWho').textContent = `🎉 ¡Ganó ${w.name}! (en ${w.cardCount} ${units})`;
      $('winTabla').className = 'tabla';
      $('winTabla').style.setProperty('--paper-hue', w.paperHue + 'deg');
      $('winTabla').innerHTML = tablaHTML(w.tabla, w.marks, { pattern: w.pattern });
      if (isNew) { confetti($('winner')); speak(`¡${gameName}! ¡Ganó ${w.name}!`, 1); }
    } else {
      $('winTitle').textContent = 'Fin de la ronda';
      $('winWho').textContent = 'Nadie ganó esta vez';
      $('winTabla').className = '';
      $('winTabla').innerHTML = '';
    }
    const sorted = [...s.players].sort((a, b) => b.wins - a.wins);
    $('score').innerHTML = sorted.map((p) => `<span class="chip">${esc(p.name)} <span class="wins">🏆 ${p.wins}</span></span>`).join('');
  }
})();
