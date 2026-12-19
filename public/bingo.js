(function (root) {
  const letters = 'BINGO';
  const balls = Array.from({ length: 75 }, (_, i) => {
    const letter = letters[Math.floor(i / 15)];
    return { id: i + 1, letter, name: letter + ' ' + (i + 1) };
  });

  function board(shuffle) {
    const tabla = Array(25);
    for (let col = 0; col < 5; col++) {
      const numbers = shuffle(balls.slice(col * 15, col * 15 + 15));
      for (let row = 0; row < 5; row++) tabla[row * 5 + col] = numbers[row].id;
    }
    tabla[12] = 0;
    return tabla;
  }

  const five = [0, 1, 2, 3, 4];
  const fila = five.map(r => five.map(c => r * 5 + c));
  const columna = five.map(c => five.map(r => r * 5 + c));
  const diagonal = [[0, 6, 12, 18, 24], [4, 8, 12, 16, 20]];
  const patterns = {
    linea: [...fila, ...columna, ...diagonal], fila, columna, diagonal,
    esquinas: [[0, 4, 20, 24]], llena: [fila.flat()]
  };
  const names = {
    linea: 'Cualquier línea', fila: 'Fila horizontal', columna: 'Columna vertical',
    diagonal: 'Diagonal', esquinas: '4 esquinas', llena: 'Tabla llena'
  };
  function winningPattern(mode, tabla, marks) {
    return patterns[mode].find(line => line.every(i => i === 12 || marks.has(tabla[i]))) || null;
  }

  const bingo = { balls, board, names, winningPattern };
  if (typeof module === 'object' && module.exports) module.exports = bingo;
  else root.BINGO = bingo;
})(globalThis);
