/**
 * Bridge between bughouse-core types and chessground types
 */
import type { Key, Piece as CgPiece, Dests, Color as CgColor, Role } from 'chessground/dist/types.js';
import {
  Color, PieceType, type SingleBoardState, type Reserve, type Move,
  legalMoves, squareName, parseSquare,
} from 'bughouse-core';

const PIECE_TYPE_TO_ROLE: Record<PieceType, Role> = {
  [PieceType.Pawn]: 'pawn',
  [PieceType.Knight]: 'knight',
  [PieceType.Bishop]: 'bishop',
  [PieceType.Rook]: 'rook',
  [PieceType.Queen]: 'queen',
  [PieceType.King]: 'king',
};

const ROLE_TO_PIECE_TYPE: Record<Role, PieceType> = {
  pawn: PieceType.Pawn,
  knight: PieceType.Knight,
  bishop: PieceType.Bishop,
  rook: PieceType.Rook,
  queen: PieceType.Queen,
  king: PieceType.King,
};

export function colorToCg(c: Color): CgColor {
  return c === Color.White ? 'white' : 'black';
}

export function cgToColor(c: CgColor): Color {
  return c === 'white' ? Color.White : Color.Black;
}

export function pieceTypeToCgRole(pt: PieceType): Role {
  return PIECE_TYPE_TO_ROLE[pt];
}

export function cgRoleToPieceType(role: Role): PieceType {
  return ROLE_TO_PIECE_TYPE[role];
}

/** Compute chessground dests map from legal board moves */
export function computeDests(board: SingleBoardState, reserve: Reserve): Dests {
  const dests: Dests = new Map();
  const legal = legalMoves(board, reserve);

  for (const move of legal) {
    if (move.kind !== 'move') continue;
    const from = squareName(move.from) as Key;
    const to = squareName(move.to) as Key;
    const existing = dests.get(from);
    if (existing) {
      if (!existing.includes(to)) existing.push(to);
    } else {
      dests.set(from, [to]);
    }
  }

  return dests;
}

/** Get legal drop squares for a given piece type */
export function computeDropDests(board: SingleBoardState, reserve: Reserve, pieceType: PieceType): Key[] {
  const legal = legalMoves(board, reserve);
  const squares: Key[] = [];

  for (const move of legal) {
    if (move.kind === 'drop' && move.piece === pieceType) {
      squares.push(squareName(move.to) as Key);
    }
  }

  return squares;
}

/** Convert a chessground move (orig, dest) to a bughouse-core Move */
export function cgMoveToCoreMove(orig: Key, dest: Key, promotion?: PieceType): Move {
  return {
    kind: 'move',
    from: parseSquare(orig),
    to: parseSquare(dest),
    promotion,
  };
}

/** Convert a chessground drop to a bughouse-core Move */
export function cgDropToCoreMove(role: Role, dest: Key): Move {
  return {
    kind: 'drop',
    piece: cgRoleToPieceType(role),
    to: parseSquare(dest),
  };
}
