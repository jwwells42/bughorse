import { describe, it, expect } from 'vitest';
import {
  createGame, makeMove, getClockMs,
} from '../src/game.js';
import { Seat, PieceType, TimeControl, BoardId } from '../src/types.js';
import { parseSquare } from '../src/squares.js';

const TIME_CONTROL: TimeControl = { initialMs: 180_000, incrementMs: 0 };

describe('createGame', () => {
  it('should create a game with initial state', () => {
    const game = createGame(TIME_CONTROL);
    expect(game.boards.A.squares[parseSquare('e1')]?.type).toBe(PieceType.King);
    expect(game.boards.B.squares[parseSquare('e1')]?.type).toBe(PieceType.King);
    expect(game.clocks[Seat.WhiteA]).toBe(180_000);
    expect(game.result).toBeNull();
  });
});

describe('makeMove', () => {
  it('should allow a legal move', () => {
    const game = createGame(TIME_CONTROL);
    const err = makeMove(game, Seat.WhiteA, {
      kind: 'move',
      from: parseSquare('e2'),
      to: parseSquare('e4'),
    }, 1000);
    expect(err).toBeNull();
    expect(game.boards.A.squares[parseSquare('e4')]?.type).toBe(PieceType.Pawn);
  });

  it('should reject a move when it is not your turn', () => {
    const game = createGame(TIME_CONTROL);
    const err = makeMove(game, Seat.BlackA, {
      kind: 'move',
      from: parseSquare('e7'),
      to: parseSquare('e5'),
    }, 1000);
    expect(err).toBe('Not your turn');
  });

  it('should allow moves on both boards independently', () => {
    const game = createGame(TIME_CONTROL);

    // White moves on board A
    const err1 = makeMove(game, Seat.WhiteA, {
      kind: 'move', from: parseSquare('e2'), to: parseSquare('e4'),
    }, 1000);
    expect(err1).toBeNull();

    // White moves on board B (independent of board A)
    const err2 = makeMove(game, Seat.WhiteB, {
      kind: 'move', from: parseSquare('d2'), to: parseSquare('d4'),
    }, 1500);
    expect(err2).toBeNull();
  });

  it('should transfer captured pieces to partner reserve', () => {
    const game = createGame(TIME_CONTROL);

    // Play some moves to set up a capture on board A
    // 1. e4
    makeMove(game, Seat.WhiteA, { kind: 'move', from: parseSquare('e2'), to: parseSquare('e4') }, 1000);
    // 1... d5
    makeMove(game, Seat.BlackA, { kind: 'move', from: parseSquare('d7'), to: parseSquare('d5') }, 2000);
    // 2. exd5
    makeMove(game, Seat.WhiteA, { kind: 'move', from: parseSquare('e4'), to: parseSquare('d5') }, 3000);

    // WhiteA captured a pawn — it should go to BlackB's reserve (partner of WhiteA)
    expect(game.reserves.B.b[PieceType.Pawn]).toBe(1);
  });

  it('should record moves in history', () => {
    const game = createGame(TIME_CONTROL);
    makeMove(game, Seat.WhiteA, {
      kind: 'move', from: parseSquare('e2'), to: parseSquare('e4'),
    }, 1000);

    expect(game.moveHistory.length).toBe(1);
    expect(game.moveHistory[0].boardId).toBe(BoardId.A);
    expect(game.moveHistory[0].san).toBe('e4');
  });
});

describe('clocks', () => {
  it('should track clock time correctly', () => {
    const game = createGame({ initialMs: 60_000, incrementMs: 2_000 });

    // White plays at t=1000
    makeMove(game, Seat.WhiteA, {
      kind: 'move', from: parseSquare('e2'), to: parseSquare('e4'),
    }, 1000);

    // First move doesn't deduct time (no clock was running), but does add increment
    // White's clock: 60s (no time deducted, first move) + 0 (increment only after clock runs)
    // Actually, on the first move no clock was active, so no time is deducted and no increment added
    // White's clock stays at 60s
    expect(getClockMs(game, Seat.WhiteA, 5000)).toBe(60_000);

    // Black's clock is now running, started at t=1000
    // At t=5000, 4 seconds have elapsed
    expect(getClockMs(game, Seat.BlackA, 5000)).toBe(56_000); // 60s - 4s

    // Black plays at t=5000
    makeMove(game, Seat.BlackA, {
      kind: 'move', from: parseSquare('e7'), to: parseSquare('e5'),
    }, 5000);

    // Black's clock was running for 4 seconds, then increment: 60 - 4 + 2 = 58
    expect(getClockMs(game, Seat.BlackA, 5000)).toBe(58_000);

    // White's clock is now running again, started at t=5000
    // At t=8000, 3 seconds have elapsed: 60 - 3 = 57
    expect(getClockMs(game, Seat.WhiteA, 8000)).toBe(57_000);
  });
});
