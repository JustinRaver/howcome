// One X and one O. Why are they in every row?
function emptyBoard(size) {
  return Array(size).fill(Array(size).fill('.'));
}

const board = emptyBoard(3);
board[0][0] = 'X';
board[1][1] = 'O';

for (const row of board) console.log(row.join(' '));
