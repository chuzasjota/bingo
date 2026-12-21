// Ejecutar con socket.io-client instalado y una instancia de prueba en el puerto PORT (3001 por defecto).
const { io } = require('socket.io-client');
const assert = require('node:assert/strict');
const connect = () => io(`http://localhost:${process.env.PORT || 3001}`, { transports: ['websocket'] });
async function run() {
  const host = connect();
  const { code, state } = await host.emitWithAck('host:create', null);
  assert.equal(state.deckSize, 75);
  const players = Array.from({length: 40}, connect);
  const joined = await Promise.all(players.map((p,i) => p.emitWithAck('player:join', {code, name: 'Jugador ' + i})));
  assert.ok(joined.every(res => res.ok && res.me.tabla.length === 25));
  assert.equal(new Set(joined.map(res => res.me.paperHue)).size, players.length);
  const player = players[0];
  const line = joined[0].me.tabla.slice(10,15).filter(Boolean);
  const waitFor = check => new Promise(resolve => {
    function listen(s) {
      if (check(s)) { player.off('state', listen); resolve(s); }
    }
    player.on('state', listen);
  });
  const paused = waitFor(s => s.status === 'paused');
  host.emit('host:start').emit('host:pause');
  assert.equal((await paused).players.length, 40);
  assert.equal((await player.emitWithAck('player:claim', null)).reason, 'bad');
  assert.equal((await player.emitWithAck('player:mark', {cardId: line[0]})).ok, false);
  const all = waitFor(s => s.called.length === 75);
  for (let i=0; i<75; i++) host.emit('host:next');
  assert.equal(new Set((await all).called).size, 75);
  for (const cardId of line) assert.ok((await player.emitWithAck('player:mark', {cardId})).ok);
  const won = waitFor(s => s.status === 'won');
  assert.ok((await player.emitWithAck('player:claim', null)).ok);
  assert.equal((await won).winner.paperHue, joined[0].me.paperHue);
  assert.deepEqual((await won).winner.pattern, [10,11,12,13,14]);
  console.log('OK: 40 jugadores, 75 bolas, victoria con centro libre');
}
run().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
