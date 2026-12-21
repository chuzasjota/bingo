'use strict';
// Bingo familiar — servidor de juego en tiempo real.
// La TV abre /tv.html (cantor), los jugadores abren / desde su celular.

const express = require('express');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QRCode = require('qrcode');

const PORT = Number(process.env.PORT) || 3001;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 40;
const ROOM_TTL_MS = 12 * 60 * 60 * 1000;

const app = express();
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 20000 });

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/api/config', (req, res) => res.json({ publicUrl: PUBLIC_URL }));
app.get('/qr.svg', async (req, res) => {
  const data = String(req.query.data || '').slice(0, 400);
  if (!data) return res.status(400).end();
  try {
    const svg = await QRCode.toString(data, {
      type: 'svg', margin: 1, errorCorrectionLevel: 'M',
      color: { dark: '#2b1d0e', light: '#ffffff' },
    });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  } catch {
    res.status(500).end();
  }
});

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

function createRoom() {
  const room = {
    code: newCode(),
    numbers: bingo.balls.map(c => c.id),
    hostKey: crypto.randomBytes(12).toString('hex'),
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
  return room;
}

function publicState(room) {
  return {
    code: room.code,
    status: room.status,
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
  clearTimeout(room.bcastTimer);
  room.bcastTimer = null;
  io.to(`room:${room.code}`).emit('state', publicState(room));
}
function broadcastSoon(room) {
  if (!room.bcastTimer) room.bcastTimer = setTimeout(() => broadcast(room), 150);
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
  } else {
    room.called.push(room.deck[room.called.length]);
  }
  room.lastActivity = Date.now();
  broadcast(room);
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
    return d && d.role === 'host' ? rooms.get(d.code) : null;
  };
  const playerCtx = () => {
    const d = socket.data;
    if (!d || d.role !== 'player') return null;
    const room = rooms.get(d.code);
    const player = room && room.players.get(d.playerId);
    return player ? { room, player } : null;
  };

  function attachHost(room) {
    socket.data = { role: 'host', code: room.code };
    room.hostSockets.add(socket.id);
    updateNextRound(room);
    socket.join(`room:${room.code}`);
    socket.join(`host:${room.code}`);
    room.lastActivity = Date.now();
    if (room.autoPaused && room.status === 'paused') {
      room.autoPaused = false;
      room.status = 'playing';
      schedule(room, 2500);
    }
  }

  // --- Anfitrión (TV o control remoto) ---
  socket.on('host:create', (msg, cb) => {
    const room = createRoom();
    attachHost(room);
    ack(cb, { ok: true, code: room.code, hostKey: room.hostKey, state: publicState(room) });
  });

  socket.on('host:attach', (msg, cb) => {
    const room = rooms.get(String(msg?.code || '').toUpperCase());
    if (!room || room.hostKey !== msg?.hostKey) return ack(cb, { ok: false });
    attachHost(room);
    ack(cb, { ok: true, code: room.code, hostKey: room.hostKey, state: publicState(room) });
    broadcast(room);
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
    if (Number.isFinite(+s.interval)) st.interval = Math.min(20, Math.max(3, Math.round(+s.interval)));
    if (typeof s.easy === 'boolean') st.easy = s.easy;
    const canChangeMode = !['playing', 'paused'].includes(room.status);
    if (canChangeMode && typeof s.mode === 'string' && Object.hasOwn(bingo.names, s.mode)) st.mode = s.mode;
    broadcast(room);
  });

  socket.on('host:kick', (msg) => {
    const room = hostRoom();
    const p = room && room.players.get(msg?.playerId);
    if (!p) return;
    io.to(`p:${p.id}`).emit('kicked');
    room.players.delete(p.id);
    updateNextRound(room);
    broadcast(room);
  });

  // --- Jugadores ---
  socket.on('player:join', (msg, cb) => {
    const code = String(msg?.code || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return ack(cb, { ok: false, error: 'No existe esa sala. Revisa el código que aparece en la tele.' });

    let player = msg?.playerId ? room.players.get(msg.playerId) : null;
    if (!player) {
      let name = cleanName(msg?.name);
      if (!name) return ack(cb, { ok: false, error: 'Escribe tu nombre.' });
      if (room.players.size >= MAX_PLAYERS) return ack(cb, { ok: false, error: 'La sala está llena.' });
      const taken = new Set([...room.players.values()].map((p) => p.name.toLowerCase()));
      let n = 2;
      const base = name;
      while (taken.has(name.toLowerCase())) name = `${base} ${n++}`;
      // Separar los tonos consecutivos y reutilizar los que quedan disponibles.
      const hues = new Set([...room.players.values()].map(p => p.paperHue));
      let paperHue = 0;
      while (hues.has(paperHue)) paperHue += 137.5;
      player = { id: newId(), name, paperHue, tabla: newTabla(), marks: new Set(), wins: 0, sockets: new Set() };
      room.players.set(player.id, player);
    }

    socket.data = { role: 'player', code, playerId: player.id };
    player.sockets.add(socket.id);
    updateNextRound(room);
    socket.join(`room:${code}`);
    socket.join(`p:${player.id}`);
    room.lastActivity = Date.now();
    ack(cb, { ok: true, playerId: player.id, me: meState(player), state: publicState(room) });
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
    const id = Number(msg?.cardId);
    if (!['playing', 'paused'].includes(room.status) || id === 0 || !player.tabla.includes(id)) return ack(cb, { ok: false });
    if (player.marks.has(id)) {
      player.marks.delete(id);
    } else {
      if (!room.called.includes(id)) return ack(cb, { ok: false, reason: 'not-called' });
      player.marks.add(id);
    }
    ack(cb, { ok: true, marks: [...player.marks] });
    for (const sid of player.sockets) if (sid !== socket.id) io.to(sid).emit('me', meState(player));
    broadcastSoon(room);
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
    if (d.role === 'host') {
      room.hostSockets.delete(socket.id);
      if (room.nextRoundAt && !room.hostSockets.size) {
        updateNextRound(room);
        broadcast(room);
      }
      if (room.hostSockets.size === 0 && room.status === 'playing') {
        // Sin tele no hay cantor: se pausa solo y sigue cuando la tele regrese.
        clearTimer(room);
        room.status = 'paused';
        room.autoPaused = true;
        broadcast(room);
      }
    } else if (d.role === 'player') {
      const p = room.players.get(d.playerId);
      if (p) {
        p.sockets.delete(socket.id);
        updateNextRound(room);
        broadcastSoon(room);
      }
    }
  });
});

// Limpia salas abandonadas.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    const anyone = room.hostSockets.size > 0 || [...room.players.values()].some((p) => p.sockets.size > 0);
    if (!anyone && now - room.lastActivity > ROOM_TTL_MS) {
      clearTimer(room);
      rooms.delete(code);
    }
  }
}, 30 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`🎱 Bingo listo en http://localhost:${PORT}`);
  console.log(`   Tele (cantor):  http://localhost:${PORT}/tv.html`);
  if (PUBLIC_URL) console.log(`   URL pública:    ${PUBLIC_URL}`);
});
