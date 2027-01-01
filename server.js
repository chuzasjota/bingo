'use strict';
// Bingo familiar — servidor de juego en tiempo real.
// La TV abre /tv.html (cantor), los jugadores abren / desde su celular.
// También un jugador puede crear la sala desde su celular y ser el anfitrión.

const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const PORT = Number(process.env.PORT ?? 3001);
const security = require('./security');
const PUBLIC_URL = security.validateOrigin((process.env.PUBLIC_URL || '').replace(/\/+$/, ''), process.env.NODE_ENV === 'production');
const MAX_ROOMS = 100;
const MAX_ROOMS_PER_IP = 3;
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 40;
const ROOM_TTL_MS = 30 * 60 * 1000;

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 8192, pingInterval: 10000, pingTimeout: 20000 });

security.protect(io, PUBLIC_URL);
app.disable('x-powered-by');
app.use(security.headers);
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
function qr(url) {
  return QRCode.toDataURL(url, { margin: 2, width: 400, errorCorrectionLevel: 'M',
    color: { dark: '#2b1d0e', light: '#ffffff' } });
}

const bingo = require('./public/bingo.js');

// ---------- Utilidades ----------
const rooms = new Map();

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const newId = () => crypto.randomBytes(9).toString('hex');

const secret = () => crypto.randomBytes(32).toString('hex');
const roomCode = code => typeof code === 'string' && /^[a-z]{4}$/i.test(code) ? code.toUpperCase() : '';

function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c;
  do c = Array.from({ length: 4 }, () => A[crypto.randomInt(A.length)]).join('');
  while (rooms.has(c));
  return c;
}

function cleanName(n) {
  return String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 18);
}

const newTabla = () => bingo.board(shuffle);

function createRoom(ip) {
  if (rooms.size >= MAX_ROOMS) return { error: 'Servidor lleno. Intenta más tarde.' };
  if ([...rooms.values()].filter(r => r.ip === ip).length >= MAX_ROOMS_PER_IP)
    return { error: 'Ya tienes demasiadas salas abiertas. Cierra una para crear otra.' };
  const room = {
    code: newCode(),
    ip,
    numbers: bingo.balls.map(c => c.id),
    hostKey: secret(),
    hostPlayerId: null, // jugador anfitrión cuando la sala no tiene TV
    controls: new Set(),
    pair: null,
    progress: new Map(),
    players: new Map(),
    deck: [],
    called: [],
    status: 'lobby', // lobby | playing | paused | won | ended
    autoPaused: false,
    settings: { interval: 7, mode: 'linea', easy: false },
    round: 0,
    winner: null,
    nextRoundAt: null,
    timer: null,
    bcastTimer: null,
    hostSockets: new Set(),
    lastActivity: Date.now(),
  };
  rooms.set(room.code, room);
  return { room };
}

function publicState(room) {
  return {
    code: room.code,
    status: room.status,
    hostId: room.hostPlayerId,
    settings: room.settings,
    modeName: bingo.names[room.settings.mode],
    round: room.round,
    called: room.called,
    deckSize: room.numbers.length,
    winner: room.winner,
    nextRoundIn: room.nextRoundAt ? Math.max(0, room.nextRoundAt - Date.now()) : null,
    players: [...room.players.values()].map((p) => ({
      id: p.id, name: p.name, wins: p.wins, connected: p.sockets.size > 0, ready: !!p.choice, marks: p.marks.size,
    })),
  };
}

const meState = (p) => ({ id: p.id, name: p.name, paperHue: p.paperHue, tabla: p.tabla, choice: p.choice || null, marks: [...p.marks], wins: p.wins });

function broadcast(room) {
  room.progress.clear();
  clearTimeout(room.bcastTimer);
  room.bcastTimer = null;
  io.to(`room:${room.code}`).emit('state', publicState(room));
}
function broadcastSoon(room) {
  clearTimeout(room.bcastTimer);
  room.bcastTimer = setTimeout(() => broadcast(room), 150);
}
function progressSoon(room, player) {
  room.progress.set(player.id, player.marks.size);
  if (room.bcastTimer) return;
  room.bcastTimer = setTimeout(() => {
    room.bcastTimer = null;
    io.to('host:' + room.code).emit('progress', Object.fromEntries(room.progress));
    room.progress.clear();
  }, 150);
}
const sendMe = (p) => io.to(`p:${p.id}`).emit('me', meState(p));

function clearTimer(room) {
  clearTimeout(room.timer);
  room.timer = null;
}
function schedule(room, ms) {
  clearTimer(room);
  room.timer = setTimeout(() => {
    room.timer = null;
    if (room.status !== 'playing') return;
    callNext(room);
    if (room.status === 'playing') schedule(room);
  }, ms ?? room.settings.interval * 1000);
}

function callNext(room) {
  if (room.called.length >= room.deck.length) {
    room.status = 'ended';
    clearTimer(room);
    broadcast(room);
  } else {
    const id = room.deck[room.called.length];
    room.called.push(id);
    io.to('room:' + room.code).emit('ball', id);
  }
  room.lastActivity = Date.now();
}

// Solo una elección explícita inicia la cuenta. Sin anfitrión o jugadores
// conectados se suspende el arranque y se conservan las preferencias.
function updateNextRound(room) {
  if (!['won', 'ended'].includes(room.status)) return;
  const online = [...room.players.values()].filter(p => p.sockets.size);
  if (!room.hostSockets.size || !online.some(p => p.choice)) {
    clearTimer(room);
    room.nextRoundAt = null;
    return;
  }
  const delay = online.every(p => p.choice) ? 5000 : 20000;
  const deadline = Date.now() + delay;
  if (room.nextRoundAt && room.nextRoundAt <= deadline) return;
  clearTimer(room);
  room.nextRoundAt = deadline;
  room.timer = setTimeout(() => startRound(room), delay);
}

function startRound(room) {
  room.nextRoundAt = null;
  clearTimer(room);
  room.round++;
  room.deck = shuffle([...room.numbers]);
  room.called = [];
  room.winner = null;
  room.autoPaused = false;
  for (const p of room.players.values()) {
    if (p.choice === 'new') p.tabla = newTabla();
    p.choice = null;
    p.marks = new Set();
    sendMe(p);
  }
  room.status = 'playing';
  broadcast(room);
  schedule(room, 4000); // tiempo para "¡Se va y se corre…!"
}

function winningPattern(room, player) {
  const calledSet = new Set(room.called);
  const marks = new Set([...player.marks].filter(id => calledSet.has(id)));
  return bingo.winningPattern(room.settings.mode, player.tabla, marks);
}

// ---------- Sockets ----------
io.on('connection', (socket) => {
  const ack = (fn, v) => typeof fn === 'function' && fn(v);

  const hostRoom = () => {
    const d = socket.data;
    if (!d || !d.role) return null;
    const room = rooms.get(d.code);
    if (!room) return null;
    if (d.role === 'host') return room;
    return d.role === 'player' && room.hostPlayerId === d.playerId ? room : null;
  };
  const playerCtx = () => {
    const d = socket.data;
    if (!d || d.role !== 'player') return null;
    const room = rooms.get(d.code);
    const player = room && room.players.get(d.playerId);
    return player ? { room, player } : null;
  };

  // Suma el socket a los anfitriones y reanuda si la partida se pausó al irse.
  function addHostSocket(room) {
    room.hostSockets.add(socket.id);
    socket.join(`host:${room.code}`);
    if (room.autoPaused && room.status === 'paused') {
      room.autoPaused = false;
      room.status = 'playing';
      schedule(room, 2500);
    }
  }

  function attachHost(room, owner) {
    socket.data = { role: 'host', code: room.code, owner };
    socket.join(`room:${room.code}`);
    addHostSocket(room);
    updateNextRound(room);
    room.lastActivity = Date.now();
  }

  function attachPlayer(room, player) {
    socket.data = { role: 'player', code: room.code, playerId: player.id };
    player.sockets.add(socket.id);
    socket.join(`room:${room.code}`);
    socket.join(`p:${player.id}`);
    if (room.hostPlayerId === player.id) {
      addHostSocket(room);
      sendJoinQr(room);
    }
    updateNextRound(room);
    room.lastActivity = Date.now();
  }

  function newPlayer(room, rawName) {
    let name = typeof rawName === 'string' ? cleanName(rawName) : '';
    if (!name) return { error: 'Escribe tu nombre.' };
    if (room.players.size >= MAX_PLAYERS) return { error: 'La sala está llena.' };
    const taken = new Set([...room.players.values()].map((p) => p.name.toLowerCase()));
    let n = 2;
    const base = name;
    while (taken.has(name.toLowerCase())) name = `${base} ${n++}`;
    // Separar los tonos consecutivos y reutilizar los que quedan disponibles.
    const hues = new Set([...room.players.values()].map(p => p.paperHue));
    let paperHue = 0;
    while (hues.has(paperHue)) paperHue += 137.5;
    const player = { id: newId(), sessionToken: secret(), name, paperHue, tabla: newTabla(), marks: new Set(), wins: 0, sockets: new Set() };
    room.players.set(player.id, player);
    return { player };
  }

  const joinReply = (room, player) => ({
    ok: true, code: room.code, playerId: player.id, sessionToken: player.sessionToken,
    me: meState(player), state: publicState(room),
  });

  // --- Anfitrión (TV o control remoto) ---
  const base = PUBLIC_URL || 'http://' + socket.handshake.headers.host;
  function sendJoinQr(room) {
    qr(base + '/?sala=' + room.code).then(data => {
      if (hostRoom() === room) socket.emit('join:qr', data);
    }).catch(() => socket.emit('qr:error'));
  }
  function hostReply(room, cb) {
    const reply = { ok: true, code: room.code, hostKey: room.hostKey, state: publicState(room) };
    ack(cb, reply);
    sendJoinQr(room);
  }

  socket.on('host:create', (msg, cb) => {
    if (socket.data.role) return ack(cb, { ok: false });
    const { room, error } = createRoom(socket.request.clientIp);
    if (error) return ack(cb, { ok: false, error });
    attachHost(room, true);
    hostReply(room, cb);
  });

  socket.on('host:attach', (msg, cb) => {
    if (socket.data.role) return ack(cb, { ok: false });
    const room = rooms.get(roomCode(msg?.code));
    if (!room) return ack(cb, { ok: false });
    if (room.hostKey === msg.hostKey) {
      attachHost(room, true);
      hostReply(room, cb);
    } else {
      let control = msg.control;
      if (room.pair && room.pair.token === msg.pair && room.pair.expires > Date.now()) {
        room.pair = null;
        control = secret();
        room.controls.add(control);
        io.to('host:' + room.code).emit('paired');
      }
      if (!room.controls.has(control)) return ack(cb, { ok: false });
      attachHost(room, false);
      ack(cb, { ok: true, control, state: publicState(room) });
    }
    broadcast(room);
  });

  socket.on('host:pair', (_, cb) => {
    const room = hostRoom();
    if (!room || !socket.data.owner || room.controls.size >= 10)
      return ack(cb, { ok: false });
    const token = secret();
    room.pair = { token, expires: Date.now() + 120000, socket: socket.id };
    qr(base + '/control.html?sala=' + room.code + '#' + token)
      .then(data => ack(cb, { ok: room.pair?.token === token, data }))
      .catch(() => ack(cb, { ok: false }));
  });

  socket.on('host:cancelPair', () => {
    const room = hostRoom();
    if (room?.pair?.socket === socket.id) room.pair = null;
  });

  socket.on('host:start', () => {
    const room = hostRoom();
    if (!room) return;
    if (room.status === 'lobby') startRound(room);
  });

  socket.on('host:pause', () => {
    const room = hostRoom();
    if (!room || room.status !== 'playing') return;
    clearTimer(room);
    room.status = 'paused';
    room.autoPaused = false;
    broadcast(room);
  });

  socket.on('host:resume', () => {
    const room = hostRoom();
    if (!room || room.status !== 'paused') return;
    room.status = 'playing';
    room.autoPaused = false;
    broadcast(room);
    schedule(room, 1500);
  });

  socket.on('host:next', () => {
    const room = hostRoom();
    if (!room || (room.status !== 'playing' && room.status !== 'paused')) return;
    callNext(room);
    if (room.status === 'playing') schedule(room);
  });

  socket.on('host:close', () => {
    const room = hostRoom();
    if (!room) return;
    clearTimer(room);
    clearTimeout(room.bcastTimer);
    rooms.delete(room.code);
    const channel = 'room:' + room.code;
    io.to(channel).emit('room:closed');
    for (const id of io.sockets.adapter.rooms.get(channel) || []) {
      const member = io.sockets.sockets.get(id);
      if (member.data.code !== room.code) continue;
      member.leave('host:' + room.code);
      if (member.data.playerId) member.leave('p:' + member.data.playerId);
      member.data = {};
      member.leave(channel);
    }
  });

  socket.on('host:end', () => {
    const room = hostRoom();
    if (!room || (room.status !== 'playing' && room.status !== 'paused')) return;
    clearTimer(room);
    room.status = 'ended';
    broadcast(room);
  });

  socket.on('host:settings', (s) => {
    const room = hostRoom();
    if (!room || !s) return;
    const st = room.settings;
    if (Number.isFinite(s.interval)) st.interval = Math.min(20, Math.max(3, Math.round(s.interval)));
    if (typeof s.easy === 'boolean') st.easy = s.easy;
    const canChangeMode = !['playing', 'paused'].includes(room.status);
    if (canChangeMode && typeof s.mode === 'string' && Object.hasOwn(bingo.names, s.mode)) st.mode = s.mode;
    broadcast(room);
  });

  socket.on('host:kick', (msg) => {
    const room = hostRoom();
    const p = room && room.players.get(msg?.playerId);
    if (!p || p.id === room.hostPlayerId) return;
    io.to(`p:${p.id}`).emit('kicked');
    for (const id of p.sockets) {
      const member = io.sockets.sockets.get(id);
      if (!member) continue;
      member.leave('room:' + room.code);
      member.leave('p:' + p.id);
      member.data = {};
    }
    p.sockets.clear();
    room.players.delete(p.id);
    updateNextRound(room);
    broadcast(room);
  });

  // --- Jugadores ---
  // Un jugador crea la sala desde su celular y queda como anfitrión.
  socket.on('player:create', (msg, cb) => {
    if (socket.data.role) return ack(cb, { ok: false });
    if (typeof msg?.name !== 'string' || !cleanName(msg.name)) return ack(cb, { ok: false, error: 'Escribe tu nombre.' });
    const { room, error } = createRoom(socket.request.clientIp);
    if (error) return ack(cb, { ok: false, error });
    const { player } = newPlayer(room, msg.name);
    room.hostPlayerId = player.id;
    attachPlayer(room, player);
    ack(cb, joinReply(room, player));
    broadcast(room);
  });

  socket.on('player:join', (msg, cb) => {
    if (socket.data.role) return ack(cb, { ok: false });
    const code = roomCode(msg?.code);
    const room = rooms.get(code);
    if (!room) return ack(cb, { ok: false, error: 'No existe esa sala. Revisa el código que te pasaron.' });

    let player;
    if (msg.playerId != null || msg.sessionToken != null) {
      player = room.players.get(msg.playerId);
      if (!player || player.sessionToken !== msg.sessionToken)
        return ack(cb, { ok: false, expired: true, error: 'Sesión vencida. Vuelve a entrar.' });
    }
    if (!player) {
      const created = newPlayer(room, msg.name);
      if (created.error) return ack(cb, { ok: false, error: created.error });
      player = created.player;
    }

    attachPlayer(room, player);
    ack(cb, joinReply(room, player));
    broadcast(room);
  });

  socket.on('player:choice', (msg) => {
    const ctx = playerCtx();
    if (!ctx) return;
    const { room, player } = ctx;
    if (!['won', 'ended'].includes(room.status) || msg?.round !== room.round) return;
    if (!['keep', 'new'].includes(msg.choice)) return;
    player.choice = msg.choice;
    updateNextRound(room);
    sendMe(player);
    broadcast(room);
  });

  socket.on('player:reroll', (_, cb) => {
    const ctx = playerCtx();
    if (!ctx) return;
    const { room, player } = ctx;
    if (room.status !== 'lobby') return ack(cb, { ok: false });
    player.tabla = newTabla();
    player.marks = new Set();
    sendMe(player);
    ack(cb, { ok: true });
  });

  socket.on('player:mark', (msg, cb) => {
    const ctx = playerCtx();
    if (!ctx) return ack(cb, { ok: false });
    const { room, player } = ctx;
    const id = msg?.cardId;
    if (!['playing', 'paused'].includes(room.status) || id === 0 || !player.tabla.includes(id)) return ack(cb, { ok: false });
    if (player.marks.has(id)) {
      player.marks.delete(id);
    } else {
      if (!room.called.includes(id)) return ack(cb, { ok: false, reason: 'not-called' });
      player.marks.add(id);
    }
    ack(cb, { ok: true, marks: [...player.marks] });
    for (const sid of player.sockets) if (sid !== socket.id) io.to(sid).emit('me', meState(player));
    progressSoon(room, player);
  });

  socket.on('player:claim', (_, cb) => {
    const ctx = playerCtx();
    if (!ctx) return ack(cb, { ok: false });
    const { room, player } = ctx;
    if (!['playing', 'paused'].includes(room.status)) return ack(cb, { ok: false, reason: 'no-game' });
    const pattern = winningPattern(room, player);
    if (!pattern) {
      ack(cb, { ok: false, reason: 'bad' });
      io.to(`room:${room.code}`).emit('falseClaim', { name: player.name });
      return;
    }
    clearTimer(room);
    player.wins++;
    room.status = 'won';
    room.winner = {
      playerId: player.id, name: player.name, paperHue: player.paperHue, tabla: player.tabla,
      marks: [...player.marks], pattern, cardCount: room.called.length,
    };
    ack(cb, { ok: true });
    broadcast(room);
  });

  socket.on('disconnect', () => {
    const d = socket.data || {};
    const room = rooms.get(d.code);
    if (!room) return;
    room.lastActivity = Date.now();
    if (room.pair?.socket === socket.id) room.pair = null;
    if (d.role === 'player') {
      const p = room.players.get(d.playerId);
      if (p) {
        p.sockets.delete(socket.id);
        updateNextRound(room);
        broadcastSoon(room);
      }
    }
    if (room.hostSockets.has(socket.id)) {
      room.hostSockets.delete(socket.id);
      if (room.nextRoundAt && !room.hostSockets.size) {
        updateNextRound(room);
        broadcast(room);
      }
      if (room.hostSockets.size === 0 && room.status === 'playing') {
        // Sin anfitrión no hay cantor: se pausa solo y sigue cuando regrese.
        clearTimer(room);
        room.status = 'paused';
        room.autoPaused = true;
        broadcast(room);
      }
    }
  });
});

// Limpia salas abandonadas.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyone = room.hostSockets.size > 0 || [...room.players.values()].some((p) => p.sockets.size > 0);
    if (!anyone && now - room.lastActivity > (room.players.size ? ROOM_TTL_MS : 60000)) {
      clearTimer(room);
      clearTimeout(room.bcastTimer);
      rooms.delete(code);
    }
  }
}, 60000).unref();

server.listen(PORT, process.env.BIND_ADDRESS, () => {
  const { port } = server.address();
  process.send?.({ port });
  console.log(`🎱 Bingo listo en http://localhost:${port}`);
  console.log(`   Tele (cantor):  http://localhost:${port}/tv.html`);
  if (PUBLIC_URL) console.log(`   URL pública:    ${PUBLIC_URL}`);
});
