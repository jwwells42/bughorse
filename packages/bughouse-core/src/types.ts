export enum Color {
  White = 'w',
  Black = 'b',
}

export enum PieceType {
  Pawn = 'p',
  Knight = 'n',
  Bishop = 'b',
  Rook = 'r',
  Queen = 'q',
  King = 'k',
}

export interface Piece {
  type: PieceType;
  color: Color;
  /** True if this piece was originally a pawn that promoted.
   *  In bughouse, promoted pieces revert to pawns when captured. */
  promoted?: boolean;
}

/** 0-63, a1=0, b1=1, ..., h8=63 */
export type Square = number;

/** Standard algebraic square name */
export type SquareName = string;

/** A move on the board (not a drop) */
export interface BoardMove {
  kind: 'move';
  from: Square;
  to: Square;
  promotion?: PieceType;
}

/** A piece drop from the reserve */
export interface DropMove {
  kind: 'drop';
  piece: PieceType;
  to: Square;
}

export type Move = BoardMove | DropMove;

export enum BoardId {
  A = 'A',
  B = 'B',
}

export enum Seat {
  WhiteA = 'whiteA',
  BlackA = 'blackA',
  WhiteB = 'whiteB',
  BlackB = 'blackB',
}

/** Team partnerships: WhiteA partners with BlackB, BlackA partners with WhiteB */
export function partnerSeat(seat: Seat): Seat {
  switch (seat) {
    case Seat.WhiteA: return Seat.BlackB;
    case Seat.BlackA: return Seat.WhiteB;
    case Seat.WhiteB: return Seat.BlackA;
    case Seat.BlackB: return Seat.WhiteA;
  }
}

export function seatColor(seat: Seat): Color {
  switch (seat) {
    case Seat.WhiteA:
    case Seat.WhiteB:
      return Color.White;
    case Seat.BlackA:
    case Seat.BlackB:
      return Color.Black;
  }
}

export function seatBoard(seat: Seat): BoardId {
  switch (seat) {
    case Seat.WhiteA:
    case Seat.BlackA:
      return BoardId.A;
    case Seat.WhiteB:
    case Seat.BlackB:
      return BoardId.B;
  }
}

export interface TimeControl {
  initialMs: number;
  incrementMs: number;
}

export interface CastlingRights {
  whiteKingside: boolean;
  whiteQueenside: boolean;
  blackKingside: boolean;
  blackQueenside: boolean;
}

export interface SingleBoardState {
  /** 64-element array, null for empty squares */
  squares: (Piece | null)[];
  turn: Color;
  castling: CastlingRights;
  enPassant: Square | null;
  halfmoveClock: number;
  fullmoveNumber: number;
}

export interface Reserve {
  [PieceType.Pawn]: number;
  [PieceType.Knight]: number;
  [PieceType.Bishop]: number;
  [PieceType.Rook]: number;
  [PieceType.Queen]: number;
}

export interface GameResult {
  winner: 'team1' | 'team2';
  reason: string;
}
