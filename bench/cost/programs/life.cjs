// The worst case: a tight numeric loop. 60 generations of the Game of Life on 100 × 100 cells.
const size = 100;
let cells = new Uint8Array(size * size).map((_, i) => (i * i * 31 + i) % 7 < 2);
for (let generation = 0; generation < 60; generation++) {
  const next = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let neighbours = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx || dy) neighbours += cells[((y + dy + size) % size) * size + ((x + dx + size) % size)];
        }
      }
      next[y * size + x] = neighbours === 3 || (neighbours === 2 && cells[y * size + x]) ? 1 : 0;
    }
  }
  cells = next;
}
console.log(cells.reduce((sum, cell) => sum + cell, 0));
