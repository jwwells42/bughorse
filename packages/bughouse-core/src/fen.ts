import { Color, PieceType, Piece, SingleBoardState, CastlingRights } from './types.js';
import { makeSquare } from './squares.js';

const PIECE_TO_CHAR: Record<string, string> = {
  [`${Color.White}${PieceType.Pawn}`]: 'P',
  [`${Color.White}${PieceType.Knight}`]: 'N',
  [`${Color.White}${PieceType.Bishop}`]: 'B',
  [`${Color.White}${PieceType.Rook}`]: 'R',
  [`${Color.White}${PieceType.Queen}`]: 'Q',
  [`${Color.White}${PieceType.King}`]: 'K',
  [`${Color.Black}${PieceType.Pawn}`]: 'p',
  [`${Color.Black}${PieceType.Knight}`]: 'n',
  [`${Color.Black}${PieceType.Bishop}`]: 'b',
  [`${Color.Black}${PieceType.Rook}`]: 'r',
  [`${Color.Black}${PieceType.Queen}`]: 'q',
  [`${Color.Black}${PieceType.King}`]: 'k',
};

const CHAR_TO_PIECE: Record<string, Piece> = {};
for (const [key, char] of Object.entries(PIECE_TO_CHAR)) {
  const color = key[0] as Color;
  const type = key[1] as PieceType;
  CHAR_TO_PIECE[char] = { color, type };
}

export function boardToFEN(board: SingleBoardState): string {
  const ranks: string[] = [];

  // FEN goes from rank 8 (index 7) down to rank 1 (index 0)
  for (let rank = 7; rank >= 0; rank--) {
    let empty = 0;
    let fen = '';
    for (let file = 0; file < 8; file++) {
      const piece = board.squares[makeSquare(file, rank)];
      if (piece) {
        if (empty > 0) {
          fen += empty;
          empty = 0;
        }
        fen += PIECE_TO_CHAR[`${piece.color}${piece.type}`];
      } else {
        empty++;
      }
    }
    if (empty > 0) fen += empty;
    ranks.push(fen);
  }

  let castling = '';
  if (board.castling.whiteKingside) castling += 'K';
  if (board.castling.whiteQueenside) castling += 'Q';
  if (board.castling.blackKingside) castling += 'k';
  if (board.castling.blackQueenside) castling += 'q';
  if (!castling) castling = '-';

  const ep = board.enPassant !== null
    ? 'abcdefgh'[board.enPassant % 8] + '12345678'[Math.floor(board.enPassant / 8)]
    : '-';

  return `${ranks.join('/')} ${board.turn} ${castling} ${ep} ${board.halfmoveClock} ${board.fullmoveNumber}`;
}

export function parseFEN(fen: string): SingleBoardState {
  const parts = fen.split(' ');
  const squares: (Piece | null)[] = new Array(64).fill(null);

  const ranks = parts[0].split('/');
  for (let ri = 0; ri < 8; ri++) {
    const rank = 7 - ri; // FEN starts from rank 8
    let file = 0;
    for (const ch of ranks[ri]) {
      if (ch >= '1' && ch <= '8') {
        file += parseInt(ch);
      } else {
        squares[makeSquare(file, rank)] = { ...CHAR_TO_PIECE[ch] };
        file++;
      }
    }
  }

  const turn = parts[1] === 'w' ? Color.White : Color.Black;

  const castlingStr = parts[2];
  const castling: CastlingRights = {
    whiteKingside: castlingStr.includes('K'),
    whiteQueenside: castlingStr.includes('Q'),
    blackKingside: castlingStr.includes('k'),
    blackQueenside: castlingStr.includes('q'),
  };

  let enPassant: number | null = null;
  if (parts[3] !== '-') {
    const file = 'abcdefgh'.indexOf(parts[3][0]);
    const rank = parseInt(parts[3][1]) - 1;
    enPassant = makeSquare(file, rank);
  }

  return {
    squares,
    turn,
    castling,
    enPassant,
    halfmoveClock: parseInt(parts[4] || '0'),
    fullmoveNumber: parseInt(parts[5] || '1'),
  };
}
