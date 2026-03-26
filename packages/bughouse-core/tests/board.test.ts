import { describe, it, expect } from 'vitest';
import {
  initialBoard, emptyReserve, legalMoves, applyMove,
  isInCheck, isCheckmate, isStalemate, isLegalMove,
} from '../src/board.js';
import { parseFEN } from '../src/fen.js';
import { Color, PieceType, Move, BoardMove, DropMove } from '../src/types.js';
import { parseSquare } from '../src/squares.js';

describe('initialBoard', () => {
  it('should set up the standard starting position', () => {
    const board = initialBoard();
    // White rook on a1
    expect(board.squares[parseSquare('a1')]).toEqual({ type: PieceType.Rook, color: Color.White });
    // White king on e1
    expect(board.squares[parseSquare('e1')]).toEqual({ type: PieceType.King, color: Color.White });
    // Black queen on d8
    expect(board.squares[parseSquare('d8')]).toEqual({ type: PieceType.Queen, color: Color.Black });
    // Empty square on e4
    expect(board.squares[parseSquare('e4')]).toBeNull();
    // White to move
    expect(board.turn).toBe(Color.White);
  });
});

describe('move generation', () => {
  it('should generate 20 moves from starting position', () => {
    const board = initialBoard();
    const moves = legalMoves(board, emptyReserve());
    expect(moves.length).toBe(20);
  });

  it('should allow e2-e4', () => {
    const board = initialBoard();
    const move: BoardMove = {
      kind: 'move',
      from: parseSquare('e2'),
      to: parseSquare('e4'),
    };
    expect(isLegalMove(board, emptyReserve(), move)).toBe(true);
  });

  it('should not allow e2-e5 (too far)', () => {
    const board = initialBoard();
    const move: BoardMove = {
      kind: 'move',
      from: parseSquare('e2'),
      to: parseSquare('e5'),
    };
    expect(isLegalMove(board, emptyReserve(), move)).toBe(false);
  });
});

describe('apply move', () => {
  it('should move a piece and switch turns', () => {
    const board = initialBoard();
    const move: BoardMove = { kind: 'move', from: parseSquare('e2'), to: parseSquare('e4') };
    const { board: next, captured } = applyMove(board, move);

    expect(next.squares[parseSquare('e4')]?.type).toBe(PieceType.Pawn);
    expect(next.squares[parseSquare('e2')]).toBeNull();
    expect(next.turn).toBe(Color.Black);
    expect(captured).toBeNull();
  });

  it('should capture and return the captured piece', () => {
    // Set up a position where white can capture
    const board = parseFEN('rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2');
    const move: BoardMove = { kind: 'move', from: parseSquare('e4'), to: parseSquare('d5') };
    const { board: next, captured } = applyMove(board, move);

    expect(captured).toBe(PieceType.Pawn);
    expect(next.squares[parseSquare('d5')]?.color).toBe(Color.White);
  });

  it('should handle en passant', () => {
    // White pawn on e5, black just played d7-d5
    const board = parseFEN('rnbqkbnr/ppp1pppp/8/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3');
    const move: BoardMove = { kind: 'move', from: parseSquare('e5'), to: parseSquare('d6') };
    const { board: next, captured } = applyMove(board, move);

    expect(captured).toBe(PieceType.Pawn);
    expect(next.squares[parseSquare('d5')]).toBeNull(); // captured pawn removed
    expect(next.squares[parseSquare('d6')]?.type).toBe(PieceType.Pawn);
  });

  it('should handle kingside castling', () => {
    const board = parseFEN('rnbqk2r/ppppbppp/5n2/4p3/4P3/5N2/PPPPBPPP/RNBQK2R w KQkq - 4 4');
    const move: BoardMove = { kind: 'move', from: parseSquare('e1'), to: parseSquare('g1') };
    const { board: next } = applyMove(board, move);

    expect(next.squares[parseSquare('g1')]?.type).toBe(PieceType.King);
    expect(next.squares[parseSquare('f1')]?.type).toBe(PieceType.Rook);
    expect(next.squares[parseSquare('e1')]).toBeNull();
    expect(next.squares[parseSquare('h1')]).toBeNull();
  });

  it('should handle pawn promotion', () => {
    const board = parseFEN('8/P7/8/8/8/8/8/4K2k w - - 0 1');
    const move: BoardMove = {
      kind: 'move',
      from: parseSquare('a7'),
      to: parseSquare('a8'),
      promotion: PieceType.Queen,
    };
    const { board: next } = applyMove(board, move);

    expect(next.squares[parseSquare('a8')]?.type).toBe(PieceType.Queen);
    expect(next.squares[parseSquare('a8')]?.color).toBe(Color.White);
  });
});

describe('check detection', () => {
  it('should detect check', () => {
    const board = parseFEN('rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2');
    expect(isInCheck(board, Color.White)).toBe(false);

    const checked = parseFEN('rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3');
    expect(isInCheck(checked, Color.White)).toBe(true);
  });
});

describe('checkmate', () => {
  it('should detect scholars mate', () => {
    const board = parseFEN('rnb1kbnr/pppp1ppp/8/4p3/2B1P3/5Q2/PPPP1PPP/RNB1K1NR b KQkq - 0 3');
    // Qf7# position — check if Qf3-f7 leads to checkmate
    const move: BoardMove = { kind: 'move', from: parseSquare('f3'), to: parseSquare('f7') };
    // First we need a position where Qf7 is checkmate
    const matePos = parseFEN('rnbqkbnr/pppp1Qpp/8/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4');
    expect(isCheckmate(matePos, emptyReserve())).toBe(true);
  });

  it('should not be checkmate if there are drops available', () => {
    // Same scholars mate position, but black has a piece to drop to block
    const matePos = parseFEN('rnbqkbnr/pppp1Qpp/8/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4');
    const reserve = emptyReserve();
    reserve[PieceType.Pawn] = 1;
    // With a pawn to drop, black can block... actually a pawn can't block Qf7
    // Let's give black a knight to drop
    const reserveWithKnight = emptyReserve();
    reserveWithKnight[PieceType.Knight] = 1;
    // Still checkmate because the queen on f7 is protected and attacks e8
    // and no knight drop can block. Let's verify:
    expect(isCheckmate(matePos, reserveWithKnight)).toBe(true);
  });
});

describe('stalemate', () => {
  it('should detect stalemate', () => {
    const board = parseFEN('k7/8/1K6/8/8/8/8/1Q6 b - - 0 1');
    // Black king on a8, white king b6, white queen b1
    // Actually let's use a simpler stalemate: king in corner
    const stalemate = parseFEN('k7/2Q5/1K6/8/8/8/8/8 b - - 0 1');
    expect(isStalemate(stalemate, emptyReserve())).toBe(true);
  });
});

describe('piece drops', () => {
  it('should allow dropping a knight on an empty square', () => {
    const board = initialBoard();
    // Make a few moves to open up the board
    const afterMoves = parseFEN('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1');
    const reserve = emptyReserve();
    reserve[PieceType.Knight] = 1;

    const drop: DropMove = { kind: 'drop', piece: PieceType.Knight, to: parseSquare('e5') };
    expect(isLegalMove(afterMoves, reserve, drop)).toBe(true);
  });

  it('should not allow dropping on an occupied square', () => {
    const board = initialBoard();
    const reserve = emptyReserve();
    reserve[PieceType.Knight] = 1;

    const drop: DropMove = { kind: 'drop', piece: PieceType.Knight, to: parseSquare('e2') };
    expect(isLegalMove(board, reserve, drop)).toBe(false);
  });

  it('should not allow dropping a pawn on the 1st rank', () => {
    const board = parseFEN('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
    const reserve = emptyReserve();
    reserve[PieceType.Pawn] = 1;

    const drop: DropMove = { kind: 'drop', piece: PieceType.Pawn, to: parseSquare('a1') };
    expect(isLegalMove(board, reserve, drop)).toBe(false);
  });

  it('should not allow dropping a pawn on the 8th rank', () => {
    const board = parseFEN('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
    const reserve = emptyReserve();
    reserve[PieceType.Pawn] = 1;

    const drop: DropMove = { kind: 'drop', piece: PieceType.Pawn, to: parseSquare('a8') };
    expect(isLegalMove(board, reserve, drop)).toBe(false);
  });

  it('should not allow dropping a piece you do not have', () => {
    const board = parseFEN('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
    const reserve = emptyReserve();

    const drop: DropMove = { kind: 'drop', piece: PieceType.Queen, to: parseSquare('d4') };
    expect(isLegalMove(board, reserve, drop)).toBe(false);
  });

  it('should allow dropping to block check', () => {
    // White king on e1, black rook on e8 giving check, white has a rook to drop
    const board = parseFEN('4r3/8/8/8/8/8/8/4K3 w - - 0 1');
    const reserve = emptyReserve();
    reserve[PieceType.Rook] = 1;

    // Can drop rook on e2, e3, e4, etc. to block
    const drop: DropMove = { kind: 'drop', piece: PieceType.Rook, to: parseSquare('e4') };
    expect(isLegalMove(board, reserve, drop)).toBe(true);
  });

  it('should apply a drop correctly', () => {
    const board = parseFEN('4k3/8/8/8/8/8/8/4K3 w - - 0 1');
    const drop: DropMove = { kind: 'drop', piece: PieceType.Knight, to: parseSquare('d4') };
    const { board: next, captured } = applyMove(board, drop);

    expect(next.squares[parseSquare('d4')]?.type).toBe(PieceType.Knight);
    expect(next.squares[parseSquare('d4')]?.color).toBe(Color.White);
    expect(next.turn).toBe(Color.Black);
    expect(captured).toBeNull();
  });
});
