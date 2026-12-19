const test = require('node:test');
const assert = require('node:assert/strict');
const bingo = require('../public/bingo');
const tabla = bingo.board(a => a.reverse());

test('75 bolas y cinco columnas sin repeticiones', () => {
  assert.deepEqual(bingo.balls.map(b => b.id), Array.from({length: 75}, (_, i) => i + 1));
  assert.equal(tabla[12], 0);
  assert.equal(new Set(tabla).size, 25);
  tabla.forEach((id, i) => {
    if (i !== 12) assert.equal(Math.floor((id - 1) / 15), i % 5);
  });
});

for (const [mode, cells] of Object.entries({
  fila: [10,11,12,13,14], columna: [2,7,12,17,22], diagonal: [0,6,12,18,24],
  linea: [4,8,12,16,20], esquinas: [0,4,20,24], llena: [...tabla.keys()]
})) {
  test('Bingo ' + mode, () => {
    const marks = new Set(cells.map(i => tabla[i]).filter(Boolean));
    assert.deepEqual(bingo.winningPattern(mode, tabla, marks), cells);
    marks.delete(tabla[cells[0]]);
    assert.equal(bingo.winningPattern(mode, tabla, marks), null);
  });
}
