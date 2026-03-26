import {
  Color, PieceType, Piece, Square, Move, BoardMove, DropMove,
  SingleBoardState, CastlingRights, Reserve,
} from './types.js';
import { squareFile, squareRank, makeSquare, isValidSquare } from './squares.js';

// ── Helpers ──

function opponent(c: Color): Color {
  return c === Color.White ? Color.Black : Color.White;
}

function emptyReserve(): Reserve {
  return {
    [PieceType.Pawn]: 0,
    [PieceType.Knight]: 0,
    [PieceType.Bishop]: 0,
    [PieceType.Rook]: 0,
    [PieceType.Queen]: 0,
  };
}

// ── Initial position ──

export function initialBoard(): SingleBoardState {
  const squares: (Piece | null)[] = new Array(64).fill(null);

  const backRank = [
    PieceType.Rook, PieceType.Knight, PieceType.Bishop, PieceType.Queen,
    PieceType.King, PieceType.Bishop, PieceType.Knight, PieceType.Rook,
  ];

  for (let f = 0; f < 8; f++) {
    squares[makeSquare(f, 0)] = { type: backRank[f], color: Color.White };
    squares[makeSquare(f, 1)] = { type: PieceType.Pawn, color: Color.White };
    squares[makeSquare(f, 6)] = { type: PieceType.Pawn, color: Color.Black };
    squares[makeSquare(f, 7)] = { type: backRank[f], color: Color.Black };
  }

  return {
    squares,
    turn: Color.White,
    castling: {
      whiteKingside: true,
      whiteQueenside: true,
      blackKingside: true,
      blackQueenside: true,
    },
    enPassant: null,
    halfmoveClock: 0,
    fullmoveNumber: 1,
  };
}

export { emptyReserve };

// ── Attack detection ──

/** Check if a square is attacked by the given color */
export function isAttackedBy(board: SingleBoardState, sq: Square, byColor: Color): boolean {
  // Pawn attacks
  const pawnDir = byColor === Color.White ? -1 : 1;
  const pawnRank = squareRank(sq) + pawnDir;
  const pawnFile = squareFile(sq);
  for (const df of [-1, 1]) {
    const f = pawnFile + df;
    if (f >= 0 && f < 8 && pawnRank >= 0 && pawnRank < 8) {
      const attacker = board.squares[makeSquare(f, pawnRank)];
      if (attacker && attacker.color === byColor && attacker.type === PieceType.Pawn) {
        return true;
      }
    }
  }

  // Knight attacks
  const knightOffsets = [
    [-2, -1], [-2, 1], [-1, -2], [-1, 2],
    [1, -2], [1, 2], [2, -1], [2, 1],
  ];
  for (const [dr, df] of knightOffsets) {
    const r = squareRank(sq) + dr;
    const f = squareFile(sq) + df;
    if (r >= 0 && r < 8 && f >= 0 && f < 8) {
      const attacker = board.squares[makeSquare(f, r)];
      if (attacker && attacker.color === byColor && attacker.type === PieceType.Knight) {
        return true;
      }
    }
  }

  // King attacks
  for (let dr = -1; dr <= 1; dr++) {
    for (let df = -1; df <= 1; df++) {
      if (dr === 0 && df === 0) continue;
      const r = squareRank(sq) + dr;
      const f = squareFile(sq) + df;
      if (r >= 0 && r < 8 && f >= 0 && f < 8) {
        const attacker = board.squares[makeSquare(f, r)];
        if (attacker && attacker.color === byColor && attacker.type === PieceType.King) {
          return true;
        }
      }
    }
  }

  // Sliding pieces (bishop/rook/queen)
  const slidingDirs: [number, number, PieceType[]][] = [
    [0, 1, [PieceType.Rook, PieceType.Queen]],
    [0, -1, [PieceType.Rook, PieceType.Queen]],
    [1, 0, [PieceType.Rook, PieceType.Queen]],
    [-1, 0, [PieceType.Rook, PieceType.Queen]],
    [1, 1, [PieceType.Bishop, PieceType.Queen]],
    [1, -1, [PieceType.Bishop, PieceType.Queen]],
    [-1, 1, [PieceType.Bishop, PieceType.Queen]],
    [-1, -1, [PieceType.Bishop, PieceType.Queen]],
  ];

  for (const [dr, df, types] of slidingDirs) {
    let r = squareRank(sq) + dr;
    let f = squareFile(sq) + df;
    while (r >= 0 && r < 8 && f >= 0 && f < 8) {
      const piece = board.squares[makeSquare(f, r)];
      if (piece) {
        if (piece.color === byColor && (types as PieceType[]).includes(piece.type)) {
          return true;
        }
        break;
      }
      r += dr;
      f += df;
    }
  }

  return false;
}

/** Find king square for a color */
export function findKing(board: SingleBoardState, color: Color): Square | null {
  for (let i = 0; i < 64; i++) {
    const p = board.squares[i];
    if (p && p.type === PieceType.King && p.color === color) {
      return i;
    }
  }
  return null;
}

export function isInCheck(board: SingleBoardState, color: Color): boolean {
  const king = findKing(board, color);
  if (king === null) return false;
  return isAttackedBy(board, king, opponent(color));
}

// ── Move generation ──

/** Generate all pseudo-legal board moves (not drops) for the side to move */
function generatePseudoLegalMoves(board: SingleBoardState): BoardMove[] {
  const moves: BoardMove[] = [];
  const color = board.turn;

  for (let sq = 0; sq < 64; sq++) {
    const piece = board.squares[sq];
    if (!piece || piece.color !== color) continue;

    const rank = squareRank(sq);
    const file = squareFile(sq);

    switch (piece.type) {
      case PieceType.Pawn: {
        const dir = color === Color.White ? 1 : -1;
        const startRank = color === Color.White ? 1 : 6;
        const promoRank = color === Color.White ? 7 : 0;

        // Single push
        const oneStep = makeSquare(file, rank + dir);
        if (isValidSquare(oneStep) && !board.squares[oneStep]) {
          if (rank + dir === promoRank) {
            for (const promo of [PieceType.Queen, PieceType.Rook, PieceType.Bishop, PieceType.Knight]) {
              moves.push({ kind: 'move', from: sq, to: oneStep, promotion: promo });
            }
          } else {
            moves.push({ kind: 'move', from: sq, to: oneStep });
          }

          // Double push
          if (rank === startRank) {
            const twoStep = makeSquare(file, rank + 2 * dir);
            if (!board.squares[twoStep]) {
              moves.push({ kind: 'move', from: sq, to: twoStep });
            }
          }
        }

        // Captures (including en passant)
        for (const df of [-1, 1]) {
          const cf = file + df;
          if (cf < 0 || cf >= 8) continue;
          const cr = rank + dir;
          if (cr < 0 || cr >= 8) continue;
          const capSq = makeSquare(cf, cr);
          const target = board.squares[capSq];

          if ((target && target.color !== color) || capSq === board.enPassant) {
            if (cr === promoRank) {
              for (const promo of [PieceType.Queen, PieceType.Rook, PieceType.Bishop, PieceType.Knight]) {
                moves.push({ kind: 'move', from: sq, to: capSq, promotion: promo });
              }
            } else {
              moves.push({ kind: 'move', from: sq, to: capSq });
            }
          }
        }
        break;
      }

      case PieceType.Knight: {
        const offsets = [
          [-2, -1], [-2, 1], [-1, -2], [-1, 2],
          [1, -2], [1, 2], [2, -1], [2, 1],
        ];
        for (const [dr, df] of offsets) {
          const r = rank + dr;
          const f = file + df;
          if (r < 0 || r >= 8 || f < 0 || f >= 8) continue;
          const to = makeSquare(f, r);
          const target = board.squares[to];
          if (!target || target.color !== color) {
            moves.push({ kind: 'move', from: sq, to });
          }
        }
        break;
      }

      case PieceType.King: {
        for (let dr = -1; dr <= 1; dr++) {
          for (let df = -1; df <= 1; df++) {
            if (dr === 0 && df === 0) continue;
            const r = rank + dr;
            const f = file + df;
            if (r < 0 || r >= 8 || f < 0 || f >= 8) continue;
            const to = makeSquare(f, r);
            const target = board.squares[to];
            if (!target || target.color !== color) {
              moves.push({ kind: 'move', from: sq, to });
            }
          }
        }

        // Castling
        if (color === Color.White) {
          if (board.castling.whiteKingside && sq === makeSquare(4, 0)) {
            if (!board.squares[makeSquare(5, 0)] && !board.squares[makeSquare(6, 0)]) {
              if (!isAttackedBy(board, makeSquare(4, 0), Color.Black) &&
                  !isAttackedBy(board, makeSquare(5, 0), Color.Black) &&
                  !isAttackedBy(board, makeSquare(6, 0), Color.Black)) {
                moves.push({ kind: 'move', from: sq, to: makeSquare(6, 0) });
              }
            }
          }
          if (board.castling.whiteQueenside && sq === makeSquare(4, 0)) {
            if (!board.squares[makeSquare(3, 0)] && !board.squares[makeSquare(2, 0)] && !board.squares[makeSquare(1, 0)]) {
              if (!isAttackedBy(board, makeSquare(4, 0), Color.Black) &&
                  !isAttackedBy(board, makeSquare(3, 0), Color.Black) &&
                  !isAttackedBy(board, makeSquare(2, 0), Color.Black)) {
                moves.push({ kind: 'move', from: sq, to: makeSquare(2, 0) });
              }
            }
          }
        } else {
          if (board.castling.blackKingside && sq === makeSquare(4, 7)) {
            if (!board.squares[makeSquare(5, 7)] && !board.squares[makeSquare(6, 7)]) {
              if (!isAttackedBy(board, makeSquare(4, 7), Color.White) &&
                  !isAttackedBy(board, makeSquare(5, 7), Color.White) &&
                  !isAttackedBy(board, makeSquare(6, 7), Color.White)) {
                moves.push({ kind: 'move', from: sq, to: makeSquare(6, 7) });
              }
            }
          }
          if (board.castling.blackQueenside && sq === makeSquare(4, 7)) {
            if (!board.squares[makeSquare(3, 7)] && !board.squares[makeSquare(2, 7)] && !board.squares[makeSquare(1, 7)]) {
              if (!isAttackedBy(board, makeSquare(4, 7), Color.White) &&
                  !isAttackedBy(board, makeSquare(3, 7), Color.White) &&
                  !isAttackedBy(board, makeSquare(2, 7), Color.White)) {
                moves.push({ kind: 'move', from: sq, to: makeSquare(2, 7) });
              }
            }
          }
        }
        break;
      }

      case PieceType.Bishop:
      case PieceType.Rook:
      case PieceType.Queen: {
        const dirs: [number, number][] = [];
        if (piece.type === PieceType.Bishop || piece.type === PieceType.Queen) {
          dirs.push([1, 1], [1, -1], [-1, 1], [-1, -1]);
        }
        if (piece.type === PieceType.Rook || piece.type === PieceType.Queen) {
          dirs.push([0, 1], [0, -1], [1, 0], [-1, 0]);
        }

        for (const [dr, df] of dirs) {
          let r = rank + dr;
          let f = file + df;
          while (r >= 0 && r < 8 && f >= 0 && f < 8) {
            const to = makeSquare(f, r);
            const target = board.squares[to];
            if (target) {
              if (target.color !== color) {
                moves.push({ kind: 'move', from: sq, to });
              }
              break;
            }
            moves.push({ kind: 'move', from: sq, to });
            r += dr;
            f += df;
          }
        }
        break;
      }
    }
  }

  return moves;
}

/** Generate legal drop moves from the reserve */
function generateDropMoves(board: SingleBoardState, reserve: Reserve): DropMove[] {
  const moves: DropMove[] = [];
  const color = board.turn;

  const pieceTypes = [PieceType.Queen, PieceType.Rook, PieceType.Bishop, PieceType.Knight, PieceType.Pawn];

  for (const pt of pieceTypes) {
    if (reserve[pt as keyof Reserve] <= 0) continue;

    for (let sq = 0; sq < 64; sq++) {
      if (board.squares[sq]) continue; // must be empty

      const rank = squareRank(sq);

      // Pawns cannot be dropped on 1st or 8th rank
      if (pt === PieceType.Pawn && (rank === 0 || rank === 7)) continue;

      moves.push({ kind: 'drop', piece: pt, to: sq });
    }
  }

  return moves;
}

// ── Apply move ──

/** Clone a board state */
function cloneBoard(board: SingleBoardState): SingleBoardState {
  return {
    squares: [...board.squares],
    turn: board.turn,
    castling: { ...board.castling },
    enPassant: board.enPassant,
    halfmoveClock: board.halfmoveClock,
    fullmoveNumber: board.fullmoveNumber,
  };
}

/**
 * Apply a move to a board, returning:
 *  - the new board state
 *  - the captured piece type (if any), to be added to partner's reserve
 *    (in bughouse, promoted pieces revert to pawns when captured)
 */
export function applyMove(
  board: SingleBoardState,
  move: Move,
): { board: SingleBoardState; captured: PieceType | null } {
  const next = cloneBoard(board);
  let captured: PieceType | null = null;

  if (move.kind === 'drop') {
    next.squares[move.to] = { type: move.piece, color: board.turn };
    next.enPassant = null;
    next.halfmoveClock = 0;
  } else {
    const piece = next.squares[move.from]!;
    const target = next.squares[move.to];

    // Capture — in bughouse, promoted pieces revert to pawns
    if (target) {
      captured = target.promoted ? PieceType.Pawn : target.type;
    }

    // En passant capture
    if (piece.type === PieceType.Pawn && move.to === board.enPassant) {
      const epCapturedSq = makeSquare(squareFile(move.to), squareRank(move.from));
      next.squares[epCapturedSq] = null;
      captured = PieceType.Pawn;
    }

    // Move the piece
    next.squares[move.to] = move.promotion
      ? { type: move.promotion, color: piece.color, promoted: true }
      : piece;
    next.squares[move.from] = null;

    // En passant square
    if (piece.type === PieceType.Pawn && Math.abs(squareRank(move.to) - squareRank(move.from)) === 2) {
      next.enPassant = makeSquare(squareFile(move.from), (squareRank(move.from) + squareRank(move.to)) / 2);
    } else {
      next.enPassant = null;
    }

    // Castling — move the rook
    if (piece.type === PieceType.King) {
      const fileDiff = squareFile(move.to) - squareFile(move.from);
      if (Math.abs(fileDiff) === 2) {
        const rank = squareRank(move.from);
        if (fileDiff > 0) {
          // Kingside
          next.squares[makeSquare(5, rank)] = next.squares[makeSquare(7, rank)];
          next.squares[makeSquare(7, rank)] = null;
        } else {
          // Queenside
          next.squares[makeSquare(3, rank)] = next.squares[makeSquare(0, rank)];
          next.squares[makeSquare(0, rank)] = null;
        }
      }
    }

    // Update castling rights
    if (piece.type === PieceType.King) {
      if (piece.color === Color.White) {
        next.castling.whiteKingside = false;
        next.castling.whiteQueenside = false;
      } else {
        next.castling.blackKingside = false;
        next.castling.blackQueenside = false;
      }
    }
    if (piece.type === PieceType.Rook) {
      if (move.from === makeSquare(0, 0)) next.castling.whiteQueenside = false;
      if (move.from === makeSquare(7, 0)) next.castling.whiteKingside = false;
      if (move.from === makeSquare(0, 7)) next.castling.blackQueenside = false;
      if (move.from === makeSquare(7, 7)) next.castling.blackKingside = false;
    }
    // Also update if a rook is captured on its starting square
    if (move.to === makeSquare(0, 0)) next.castling.whiteQueenside = false;
    if (move.to === makeSquare(7, 0)) next.castling.whiteKingside = false;
    if (move.to === makeSquare(0, 7)) next.castling.blackQueenside = false;
    if (move.to === makeSquare(7, 7)) next.castling.blackKingside = false;

    // Halfmove clock
    if (piece.type === PieceType.Pawn || captured) {
      next.halfmoveClock = 0;
    } else {
      next.halfmoveClock++;
    }
  }

  // Fullmove number
  if (board.turn === Color.Black) {
    next.fullmoveNumber++;
  }

  next.turn = opponent(board.turn);

  return { board: next, captured };
}

// ── Legality check ──

/** Check if a move leaves the moving side's king in check */
function leavesKingInCheck(board: SingleBoardState, move: Move): boolean {
  const { board: next } = applyMove(board, move);
  // After the move, check if the side that just moved is in check
  return isInCheck(next, board.turn);
}

/** Generate all legal moves (board moves + drops) */
export function legalMoves(board: SingleBoardState, reserve: Reserve): Move[] {
  const pseudo = generatePseudoLegalMoves(board);
  const drops = generateDropMoves(board, reserve);
  const all = [...pseudo, ...drops];

  return all.filter(m => !leavesKingInCheck(board, m));
}

/** Check if a specific move is legal */
export function isLegalMove(board: SingleBoardState, reserve: Reserve, move: Move): boolean {
  const legal = legalMoves(board, reserve);
  return legal.some(m => movesEqual(m, move));
}

export function movesEqual(a: Move, b: Move): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'drop' && b.kind === 'drop') {
    return a.piece === b.piece && a.to === b.to;
  }
  if (a.kind === 'move' && b.kind === 'move') {
    return a.from === b.from && a.to === b.to && a.promotion === b.promotion;
  }
  return false;
}

// ── Game-ending conditions ──

/**
 * Bughouse checkmate: the player is in check with no legal moves AND
 * the check cannot be interposed by a hypothetical future drop.
 * A sliding-piece check with an empty square between attacker and king
 * is never checkmate (partner could send a piece to block).
 * Double check is always checkmate if no legal moves exist (can't block both).
 */
export function isCheckmate(board: SingleBoardState, reserve: Reserve): boolean {
  if (!isInCheck(board, board.turn)) return false;
  if (legalMoves(board, reserve).length > 0) return false;

  // Find attackers on the king
  const kingSq = findKing(board, board.turn)!;
  const attackerColor = board.turn === Color.White ? Color.Black : Color.White;
  const attackers = findAttackers(board, kingSq, attackerColor);

  // Double check with no legal moves is always checkmate
  if (attackers.length >= 2) return true;

  // Single check: is it a contact/knight check (unblockable) or a sliding check with a gap?
  const attSq = attackers[0];
  const attPiece = board.squares[attSq]!;

  // Knight and pawn checks can't be interposed
  if (attPiece.type === PieceType.Knight || attPiece.type === PieceType.Pawn) return true;

  // King check shouldn't happen but treat as unblockable
  if (attPiece.type === PieceType.King) return true;

  // Sliding piece: check if there's an empty square between attacker and king
  const dr = Math.sign(squareRank(kingSq) - squareRank(attSq));
  const df = Math.sign(squareFile(kingSq) - squareFile(attSq));
  let r = squareRank(attSq) + dr;
  let f = squareFile(attSq) + df;
  while (makeSquare(f, r) !== kingSq) {
    if (board.squares[makeSquare(f, r)] === null) {
      // There's an empty square where a piece could be dropped to block —
      // not checkmate in bughouse (partner may send a piece)
      return false;
    }
    r += dr;
    f += df;
  }

  // Contact check from sliding piece (adjacent, no gap) — true checkmate
  return true;
}

/** Find all squares of pieces of the given color attacking a target square */
function findAttackers(board: SingleBoardState, target: Square, byColor: Color): Square[] {
  const attackers: Square[] = [];
  const tr = squareRank(target);
  const tf = squareFile(target);

  // Pawns
  const pawnDir = byColor === Color.White ? -1 : 1;
  for (const df of [-1, 1]) {
    const r = tr + pawnDir;
    const f = tf + df;
    if (r >= 0 && r < 8 && f >= 0 && f < 8) {
      const p = board.squares[makeSquare(f, r)];
      if (p && p.color === byColor && p.type === PieceType.Pawn) {
        attackers.push(makeSquare(f, r));
      }
    }
  }

  // Knights
  for (const [dr, df] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]]) {
    const r = tr + dr;
    const f = tf + df;
    if (r >= 0 && r < 8 && f >= 0 && f < 8) {
      const p = board.squares[makeSquare(f, r)];
      if (p && p.color === byColor && p.type === PieceType.Knight) {
        attackers.push(makeSquare(f, r));
      }
    }
  }

  // Sliding pieces
  const dirs: [number, number, PieceType[]][] = [
    [0,1,[PieceType.Rook,PieceType.Queen]], [0,-1,[PieceType.Rook,PieceType.Queen]],
    [1,0,[PieceType.Rook,PieceType.Queen]], [-1,0,[PieceType.Rook,PieceType.Queen]],
    [1,1,[PieceType.Bishop,PieceType.Queen]], [1,-1,[PieceType.Bishop,PieceType.Queen]],
    [-1,1,[PieceType.Bishop,PieceType.Queen]], [-1,-1,[PieceType.Bishop,PieceType.Queen]],
  ];
  for (const [dr, df, types] of dirs) {
    let r = tr + dr;
    let f = tf + df;
    while (r >= 0 && r < 8 && f >= 0 && f < 8) {
      const p = board.squares[makeSquare(f, r)];
      if (p) {
        if (p.color === byColor && (types as PieceType[]).includes(p.type)) {
          attackers.push(makeSquare(f, r));
        }
        break;
      }
      r += dr;
      f += df;
    }
  }

  return attackers;
}

export function isStalemate(board: SingleBoardState, reserve: Reserve): boolean {
  if (isInCheck(board, board.turn)) return false;
  return legalMoves(board, reserve).length === 0;
}
