import {
  BoardId, Color, Move, PieceType, Reserve, Seat,
  SingleBoardState, TimeControl, GameResult,
  seatBoard, seatColor, partnerSeat,
} from './types.js';
import {
  initialBoard, emptyReserve, applyMove, isLegalMove,
  isCheckmate, isInCheck,
} from './board.js';
import { moveToSAN } from './notation.js';

export interface MoveRecord {
  boardId: BoardId;
  seat: Seat;
  move: Move;
  san: string;
  timestampMs: number;
  clockRemainingMs: number;
}

export interface BughouseGameState {
  boards: {
    [BoardId.A]: SingleBoardState;
    [BoardId.B]: SingleBoardState;
  };
  /** Reserves indexed by color on each board.
   *  WhiteA's reserve = reserves.A.w, BlackB's reserve = reserves.B.b, etc. */
  reserves: {
    [BoardId.A]: { [Color.White]: Reserve; [Color.Black]: Reserve };
    [BoardId.B]: { [Color.White]: Reserve; [Color.Black]: Reserve };
  };
  clocks: {
    [Seat.WhiteA]: number;
    [Seat.BlackA]: number;
    [Seat.WhiteB]: number;
    [Seat.BlackB]: number;
  };
  timeControl: TimeControl;
  moveHistory: MoveRecord[];
  result: GameResult | null;
  startedAt: number | null;
  /** Track which clock is running and when it started ticking */
  activeClocks: {
    [BoardId.A]: { seat: Seat; startedAt: number } | null;
    [BoardId.B]: { seat: Seat; startedAt: number } | null;
  };
}

export function createGame(timeControl: TimeControl): BughouseGameState {
  return {
    boards: {
      [BoardId.A]: initialBoard(),
      [BoardId.B]: initialBoard(),
    },
    reserves: {
      [BoardId.A]: { [Color.White]: emptyReserve(), [Color.Black]: emptyReserve() },
      [BoardId.B]: { [Color.White]: emptyReserve(), [Color.Black]: emptyReserve() },
    },
    clocks: {
      [Seat.WhiteA]: timeControl.initialMs,
      [Seat.BlackA]: timeControl.initialMs,
      [Seat.WhiteB]: timeControl.initialMs,
      [Seat.BlackB]: timeControl.initialMs,
    },
    timeControl,
    moveHistory: [],
    result: null,
    startedAt: null,
    activeClocks: {
      [BoardId.A]: null,
      [BoardId.B]: null,
    },
  };
}

function seatForBoardAndColor(boardId: BoardId, color: Color): Seat {
  if (boardId === BoardId.A) {
    return color === Color.White ? Seat.WhiteA : Seat.BlackA;
  }
  return color === Color.White ? Seat.WhiteB : Seat.BlackB;
}

/** Get the reserve for a specific seat */
function getReserve(game: BughouseGameState, seat: Seat): Reserve {
  const boardId = seatBoard(seat);
  const color = seatColor(seat);
  return game.reserves[boardId][color];
}

/**
 * Attempt a move on a board. Returns an error string if illegal, or null on success.
 * Mutates the game state in place.
 */
export function makeMove(
  game: BughouseGameState,
  seat: Seat,
  move: Move,
  nowMs: number,
): string | null {
  if (game.result) return 'Game is over';

  const boardId = seatBoard(seat);
  const color = seatColor(seat);
  const board = game.boards[boardId];

  // Must be this player's turn on this board
  if (board.turn !== color) return 'Not your turn';

  const reserve = getReserve(game, seat);

  // Validate legality
  if (!isLegalMove(board, reserve, move)) return 'Illegal move';

  // Start clocks on first move of the game
  if (game.startedAt === null) {
    game.startedAt = nowMs;
  }

  // Update clock for the moving player
  const activeClock = game.activeClocks[boardId];
  if (activeClock && activeClock.seat === seat) {
    const elapsed = nowMs - activeClock.startedAt;
    game.clocks[seat] -= elapsed;

    if (game.clocks[seat] <= 0) {
      game.clocks[seat] = 0;
      // Flag fall — the player whose turn it was loses
      const winningSide = isTeam1(seat) ? 'team2' : 'team1';
      game.result = { winner: winningSide, reason: 'timeout' };
      return null;
    }

    // Add increment
    game.clocks[seat] += game.timeControl.incrementMs;
  }

  // Generate SAN before applying the move
  const san = moveToSAN(board, reserve, move);

  // Apply the move
  const { board: newBoard, captured } = applyMove(board, move);
  game.boards[boardId] = newBoard;

  // If a piece was captured, add it to the partner's reserve
  if (captured) {
    const partner = partnerSeat(seat);
    const partnerBoardId = seatBoard(partner);
    const partnerColor = seatColor(partner);
    // In bughouse, promoted pieces revert to pawns
    const reservePiece = captured === PieceType.King ? null : captured;
    if (reservePiece) {
      game.reserves[partnerBoardId][partnerColor][reservePiece]++;
    }
  }

  // If it was a drop, decrement the reserve
  if (move.kind === 'drop') {
    (reserve[move.piece as keyof Reserve] as number)--;
  }

  // Record the move
  game.moveHistory.push({
    boardId,
    seat,
    move,
    san,
    timestampMs: nowMs,
    clockRemainingMs: game.clocks[seat],
  });

  // Start the opponent's clock on this board
  const opponentSeat = seatForBoardAndColor(boardId, newBoard.turn);
  game.activeClocks[boardId] = { seat: opponentSeat, startedAt: nowMs };

  // Check for checkmate (stalemate is not game-ending in bughouse —
  // the stalemated player waits for a reserve piece from their partner)
  const opponentReserve = getReserve(game, opponentSeat);
  if (isCheckmate(newBoard, opponentReserve)) {
    const winningSide = isTeam1(seat) ? 'team1' : 'team2';
    game.result = { winner: winningSide, reason: 'checkmate' };
  }

  return null;
}

/** Team 1 = WhiteA + BlackB, Team 2 = BlackA + WhiteB */
function isTeam1(seat: Seat): boolean {
  return seat === Seat.WhiteA || seat === Seat.BlackB;
}

/** Get current clock value accounting for running time */
export function getClockMs(game: BughouseGameState, seat: Seat, nowMs: number): number {
  const boardId = seatBoard(seat);
  const activeClock = game.activeClocks[boardId];
  if (activeClock && activeClock.seat === seat) {
    const elapsed = nowMs - activeClock.startedAt;
    return Math.max(0, game.clocks[seat] - elapsed);
  }
  return game.clocks[seat];
}

/** Check if any clock has run out */
export function checkTimeouts(game: BughouseGameState, nowMs: number): void {
  if (game.result) return;

  for (const seat of [Seat.WhiteA, Seat.BlackA, Seat.WhiteB, Seat.BlackB]) {
    if (getClockMs(game, seat, nowMs) <= 0) {
      const winningSide = isTeam1(seat) ? 'team2' : 'team1';
      game.result = { winner: winningSide, reason: 'timeout' };
      return;
    }
  }
}
