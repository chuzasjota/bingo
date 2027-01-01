'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { fork, execFile } = require('node:child_process');
const { once } = require('node:events');
const { promisify } = require('node:util');
const { io } = require('socket.io-client');
const { validateOrigin } = require('../security');
const { PNG } = require('pngjs');
const decode = require('jsqr');
const origin = 'https://bingo.example';
let server, url;

before(async () => {
  server = fork(require.resolve('../server'), [], {
    env: { ...process.env, PORT: '0', BIND_ADDRESS: '127.0.0.1', PUBLIC_URL: origin, NODE_ENV: 'production', TRUST_NPM: '1' },
  });
  const [{ port }] = await Promise.race([once(server, 'message'), once(server, 'exit').then(() => {
    throw new Error('El servidor no inició');
  })]);
  url = 'http://127.0.0.1:' + port;
});
after(() => server?.kill());

function connect(t, source = origin, ip = '192.0.2.1') {
  const socket = io(url, { extraHeaders: { Origin: source, 'X-Real-IP': ip }, reconnection: false, ackTimeout: 3000 });
  t.after(() => socket.disconnect());
  return socket;
}

test('40 jugadores, 75 bolas y ganador', async () => {
  const result = await promisify(execFile)(process.execPath, ['scripts/simulation.cjs'],
    { env: { ...process.env, TEST_URL: url, TEST_ORIGIN: origin }, timeout: 20000 });
  assert.match(result.stdout, /OK: 40 jugadores/);
});

test('HTTPS obligatorio en producción, cabeceras, origen y QR', async t => {
  assert.throws(() => validateOrigin('http://bingo.example', true));
  assert.equal(validateOrigin('https://bingo.example', true), 'https://bingo.example');
  const res = await fetch(url);
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await fetch(url + '/qr.svg?data=x')).status, 404);
  await once(connect(t, 'https://otro.example'), 'connect_error');
});

test('sesión privada, reconexión, exclusión de roles y expulsión', { timeout: 8000 }, async t => {
  const host = connect(t), player = connect(t), other = connect(t);
  const { code, hostKey } = await host.emitWithAck('host:create', null);
  assert.equal((await host.emitWithAck('host:create', null)).ok, false);
  const joined = await player.emitWithAck('player:join', { code, name: 'Ana' });
  const { sessionToken, playerId, state } = joined;
  assert.ok(sessionToken && playerId);
  assert.ok(!JSON.stringify(state).includes(sessionToken));
  assert.ok(!JSON.stringify(state).includes(hostKey));
  assert.equal((await other.emitWithAck('player:join', { code, playerId })).ok, false);
  assert.equal((await other.emitWithAck('player:join', { code, name: {} })).ok, false);
  const login = { code, playerId, sessionToken };
  assert.deepEqual((await other.emitWithAck('player:join', login)).me, joined.me);
  assert.equal((await other.emitWithAck('host:attach', { code, hostKey })).ok, false);
  const kicked = once(other, 'kicked');
  let leaked = false;
  other.on('kicked', () => other.on('state', () => { leaked = true; }));
  host.emit('host:kick', { playerId });
  await kicked;
  assert.equal((await other.emitWithAck('player:join', login)).ok, false);
  assert.equal(leaked, false);
});

test('control sin credencial rechazado y QR reservado a la TV', async t => {
  const host = connect(t), other = connect(t);
  const { code, hostKey } = await host.emitWithAck('host:create', null);
  assert.equal((await other.emitWithAck('host:attach', { code })).ok, false);
  assert.equal((await other.emitWithAck('host:pair', null)).ok, false);
  const reply = await host.emitWithAck('host:pair', null);
  const read = reply => {
    const png = PNG.sync.read(Buffer.from(reply.data.split(',')[1], 'base64'));
    return new URL(decode(new Uint8ClampedArray(png.data), png.width, png.height).data);
  };
  const link = read(reply);
  assert.equal(link.origin, origin);
  assert.equal(link.pathname, '/control.html');
  assert.equal(link.search, '?sala=' + code);
  assert.ok(!link.href.includes(hostKey));
  const login = { code, pair: link.hash.slice(1) };
  const { control, ok, hostKey: privateKey } = await other.emitWithAck('host:attach', login);
  assert.ok(ok && control && !privateKey);
  const phone = connect(t);
  assert.equal((await phone.emitWithAck('host:attach', login)).ok, false);
  assert.equal((await phone.emitWithAck('host:attach', { code, control })).ok, true);
  assert.equal((await phone.emitWithAck('host:pair', null)).ok, false);
  const fresh = read(await host.emitWithAck('host:pair', null));
  host.emit('host:cancelPair');
  await host.emitWithAck('host:create', null);
  assert.equal((await connect(t).emitWithAck('host:attach', { code, pair: fresh.hash.slice(1) })).ok, false);
});

test('limita intentos por conexión y creación de salas por IP', { timeout: 8000 }, async t => {
  const client = connect(t);
  for (let i = 0; i < 10; i++) {
    const reply = await client.emitWithAck('player:join', { code: '', name: 'Ana' });
    assert.match(reply.error, /No existe/);
  }
  assert.match((await client.emitWithAck('player:join', { code: '' })).error, /rechazada/);
  const socket = connect(t, origin, '192.0.2.5');
  for (let i = 0; i < 10; i++) {
    const result = await socket.emitWithAck(i % 2 ? 'player:create' : 'host:create', i % 2 ? { name: 'Ana' } : null);
    assert.ok(result.ok);
    const closed = once(socket, 'room:closed');
    socket.emit('host:close');
    await closed;
  }
  const extra = connect(t, origin, '192.0.2.5');
  assert.match((await extra.emitWithAck('host:create', null)).error, /rechazada/);
});

test('un jugador crea la sala, es anfitrión y la partida sigue sin TV', { timeout: 8000 }, async t => {
  const host = connect(t, origin, '192.0.2.3'), guest = connect(t, origin, '192.0.2.3');
  assert.equal((await host.emitWithAck('player:create', { name: '' })).ok, false);
  const created = await host.emitWithAck('player:create', { name: 'Lupe' });
  assert.ok(created.ok && created.code && created.sessionToken);
  assert.equal(created.state.hostId, created.playerId);
  assert.ok(!('hostKey' in created));
  assert.equal((await host.emitWithAck('player:create', { name: 'Otra' })).ok, false);
  const qr = await once(host, 'join:qr');
  assert.match(qr[0], /^data:image\/png/);

  const joined = await guest.emitWithAck('player:join', { code: created.code, name: 'Beto' });
  assert.ok(joined.ok);
  assert.equal(joined.state.hostId, created.playerId);

  // Un invitado no tiene permisos de anfitrión ni puede sacar al anfitrión.
  guest.emit('host:start');
  guest.emit('host:kick', { playerId: created.playerId });
  host.emit('host:kick', { playerId: created.playerId });
  assert.equal((await host.emitWithAck('host:pair', null)).ok, false);
  const still = await guest.emitWithAck('player:claim', null);
  assert.equal(still.reason, 'no-game');

  const playing = new Promise(resolve => guest.on('state', s => s.status === 'playing' && resolve(s)));
  host.emit('host:settings', { interval: 3 });
  host.emit('host:start');
  const s = await playing;
  assert.equal(s.players.length, 2);
  const ball = once(guest, 'ball');
  host.emit('host:next');
  assert.ok((await ball)[0] >= 1);

  // Si el anfitrión se va, se pausa; al volver con su sesión, sigue.
  const paused = new Promise(resolve => guest.on('state', s => s.status === 'paused' && resolve(s)));
  host.disconnect();
  await paused;
  const back = connect(t, origin, '192.0.2.3');
  const resumed = new Promise(resolve => guest.on('state', s => s.status === 'playing' && resolve(s)));
  const rejoin = await back.emitWithAck('player:join', { code: created.code, playerId: created.playerId, sessionToken: created.sessionToken });
  assert.ok(rejoin.ok);
  back.emit('host:pause');
  back.emit('host:resume');
  await resumed;

  const closed = once(guest, 'room:closed');
  back.emit('host:close');
  await closed;
});

test('TV y celular comparten el límite de salas abiertas por IP', async t => {
  const ip = '192.0.2.6';
  const host = connect(t, origin, ip);
  assert.ok((await host.emitWithAck('host:create', null)).ok);
  assert.ok((await connect(t, origin, ip).emitWithAck('host:create', null)).ok);
  assert.ok((await connect(t, origin, ip).emitWithAck('player:create', { name: 'Ana' })).ok);
  const extra = connect(t, origin, ip);
  assert.match((await extra.emitWithAck('host:create', null)).error, /demasiadas salas/);
  assert.match((await extra.emitWithAck('player:create', { name: 'Beto' })).error, /demasiadas salas/);
  assert.ok((await connect(t, origin, '192.0.2.4').emitWithAck('host:create', null)).ok);
  const closed = once(host, 'room:closed');
  host.emit('host:close');
  await closed;
  assert.ok((await extra.emitWithAck('host:create', null)).ok);
});
