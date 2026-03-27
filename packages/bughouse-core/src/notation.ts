import {
  Color, PieceType, Move, BoardMove, DropMove,
  SingleBoardState, Reserve, BoardId, Seat, GameResult, TimeControl,
  seatBoard, seatColor,
} from './types.js';
import { squareName, parseSquare, squareFile, squareRank, makeSquare } from './squares.js';
import { applyMove, isInCheck, isCheckmate, legalMoves } from './board.js';
import { createGame, makeMove as gameMakeMove, type MoveRecord } from './game.js';

const PIECE_CHARS: Record<PieceType, string> = {
  [PieceType.Pawn]: '',
  [PieceType.Knight]: 'N',
  [PieceType.Bishop]: 'B',
  [PieceType.Rook]: 'R',
  [PieceType.Queen]: 'Q',
  [PieceType.King]: 'K',
};

const PIECE_CHAR_UPPER: Record<PieceType, string> = {
  [PieceType.Pawn]: 'P',
  [PieceType.Knight]: 'N',
  [PieceType.Bishop]: 'B',
  [PieceType.Rook]: 'R',
  [PieceType.Queen]: 'Q',
  [PieceType.King]: 'K',
};

/** Convert a move to Standard Algebraic Notation */
export function moveToSAN(board: SingleBoardState, reserve: Reserve, move: Move): string {
  if (move.kind === 'drop') {
    return dropToSAN(move);
  }
  return boardMoveToSAN(board, reserve, move);
}

function dropToSAN(move: DropMove): string {
  return `${PIECE_CHAR_UPPER[move.piece]}@${squareName(move.to)}`;
}

function boardMoveToSAN(board: SingleBoardState, reserve: Reserve, move: BoardMove): string {
  const piece = board.squares[move.from]!;

  // Castling
  if (piece.type === PieceType.King) {
    const fileDiff = squareFile(move.to) - squareFile(move.from);
    if (fileDiff === 2) return addCheckSuffix(board, reserve, move, 'O-O');
    if (fileDiff === -2) return addCheckSuffix(board, reserve, move, 'O-O-O');
  }

  let san = '';

  if (piece.type !== PieceType.Pawn) {
    san += PIECE_CHARS[piece.type];
    san += disambiguate(board, reserve, move);
  }

  const isCapture = board.squares[move.to] !== null ||
    (piece.type === PieceType.Pawn && move.to === board.enPassant);

  if (isCapture) {
    if (piece.type === PieceType.Pawn) {
      san += 'abcdefgh'[squareFile(move.from)];
    }
    san += 'x';
  }

  san += squareName(move.to);

  if (move.promotion) {
    san += '=' + PIECE_CHARS[move.promotion];
  }

  return addCheckSuffix(board, reserve, move, san);
}

function addCheckSuffix(board: SingleBoardState, reserve: Reserve, move: Move, san: string): string {
  const { board: next } = applyMove(board, move);
  const opp = board.turn === Color.White ? Color.Black : Color.White;
  // Need the opponent's reserve on this board to check for checkmate
  // We pass in the same reserve since we don't have the opponent's reserve here,
  // but for check/checkmate detection this is fine
  if (isCheckmate(next, reserve)) {
    return san + '#';
  }
  if (isInCheck(next, next.turn)) {
    return san + '+';
  }
  return san;
}

/** Disambiguation string for non-pawn moves */
function disambiguate(board: SingleBoardState, reserve: Reserve, move: BoardMove): string {
  const piece = board.squares[move.from]!;
  const legal = legalMoves(board, reserve);

  const ambiguous = legal.filter(m =>
    m.kind === 'move' &&
    m.to === move.to &&
    m.from !== move.from &&
    board.squares[m.from]?.type === piece.type
  );

  if (ambiguous.length === 0) return '';

  const sameFile = ambiguous.some(m => m.kind === 'move' && squareFile(m.from) === squareFile(move.from));
  const sameRank = ambiguous.some(m => m.kind === 'move' && squareRank(m.from) === squareRank(move.from));

  if (!sameFile) return 'abcdefgh'[squareFile(move.from)];
  if (!sameRank) return '12345678'[squareRank(move.from)];
  return squareName(move.from);
}

// ── SAN Parsing ──

const CHAR_TO_PIECE: Record<string, PieceType> = {
  P: PieceType.Pawn,
  N: PieceType.Knight,
  B: PieceType.Bishop,
  R: PieceType.Rook,
  Q: PieceType.Queen,
  K: PieceType.King,
};

/** Parse a SAN string back into a Move given the current board state */
export function parseSAN(board: SingleBoardState, reserve: Reserve, san: string): Move | null {
  // Strip check/checkmate suffixes
  san = san.replace(/[+#]$/, '');

  // Castling
  if (san === 'O-O') {
    const rank = board.turn === Color.White ? 0 : 7;
    return { kind: 'move', from: makeSquare(4, rank), to: makeSquare(6, rank) };
  }
  if (san === 'O-O-O') {
    const rank = board.turn === Color.White ? 0 : 7;
    return { kind: 'move', from: makeSquare(4, rank), to: makeSquare(2, rank) };
  }

  // Drop: P@e4
  const dropMatch = san.match(/^([PNBRQK])@([a-h][1-8])$/);
  if (dropMatch) {
    const piece = CHAR_TO_PIECE[dropMatch[1]];
    const to = parseSquare(dropMatch[2]);
    return { kind: 'drop', piece, to };
  }

  // Board move: [piece][disambiguation][x]dest[=promotion]
  let piece = PieceType.Pawn;
  let rest = san;

  if (rest[0] >= 'A' && rest[0] <= 'Z') {
    piece = CHAR_TO_PIECE[rest[0]];
    rest = rest.slice(1);
  }

  // Parse promotion
  let promotion: PieceType | undefined;
  const promoMatch = rest.match(/=([NBRQ])$/);
  if (promoMatch) {
    promotion = CHAR_TO_PIECE[promoMatch[1]];
    rest = rest.slice(0, -2);
  }

  // Remove capture marker
  rest = rest.replace('x', '');

  // Last two chars are destination square
  const destStr = rest.slice(-2);
  const dest = parseSquare(destStr);
  const disambig = rest.slice(0, -2);

  // Find matching legal move
  const moves = legalMoves(board, reserve);
  const candidates = moves.filter(m => {
    if (m.kind !== 'move') return false;
    if (m.to !== dest) return false;
    const p = board.squares[m.from];
    if (!p || p.type !== piece) return false;
    if (promotion) {
      if (m.promotion !== promotion) return false;
    } else if (m.promotion) {
      return false;
    }
    if (disambig) {
      const fromFile = 'abcdefgh'[squareFile(m.from)];
      const fromRank = '12345678'[squareRank(m.from)];
      if (disambig.length === 1) {
        if (disambig >= 'a' && disambig <= 'h') return fromFile === disambig;
        if (disambig >= '1' && disambig <= '8') return fromRank === disambig;
      }
      if (disambig.length === 2) {
        return fromFile === disambig[0] && fromRank === disambig[1];
      }
    }
    return true;
  });

  if (candidates.length >= 1) return candidates[0];
  return null;
}

// ── BPGN Export ──

export function toBPGN(
  moves: MoveRecord[],
  players: {
    whiteA: string;
    blackA: string;
    whiteB: string;
    blackB: string;
  },
  result: { winner: 'team1' | 'team2'; reason: string } | null,
  date: Date,
  options?: { timeControl?: TimeControl; roomCode?: string },
): string {
  const lines: string[] = [];

  // Headers
  lines.push(`[Event "Bughouse Game"]`);
  lines.push(`[Site "bughouse.app"]`);
  lines.push(`[Date "${date.toISOString().split('T')[0].replace(/-/g, '.')}"]`);
  lines.push(`[Time "${date.toTimeString().split(' ')[0]}"]`);
  if (options?.roomCode) lines.push(`[Room "${options.roomCode}"]`);
  lines.push(`[WhiteA "${players.whiteA}"]`);
  lines.push(`[BlackA "${players.blackA}"]`);
  lines.push(`[WhiteB "${players.whiteB}"]`);
  lines.push(`[BlackB "${players.blackB}"]`);
  if (options?.timeControl) {
    const mins = Math.round(options.timeControl.initialMs / 60000);
    lines.push(`[TimeControl "${mins}+0"]`);
  }

  let resultStr = '*';
  if (result) {
    if (result.winner === 'team1') resultStr = '1-0';
    else if (result.winner === 'team2') resultStr = '0-1';
  }
  lines.push(`[Result "${resultStr}"]`);
  if (result) lines.push(`[Termination "${result.reason}"]`);
  lines.push('');

  // Moves — interleaved chronologically with board labels
  const moveStrs: string[] = [];
  const moveNumbers = { [BoardId.A]: 1, [BoardId.B]: 1 };
  const moveSides = { [BoardId.A]: Color.White, [BoardId.B]: Color.White };

  for (const rec of moves) {
    const boardLabel = rec.boardId;
    const num = moveNumbers[rec.boardId];
    const isWhite = moveSides[rec.boardId] === Color.White;

    const clockSec = Math.round(rec.clockRemainingMs / 1000);
    const moveStr = `${num}${boardLabel}${isWhite ? '.' : '...'} ${rec.san} {${clockSec}}`;
    moveStrs.push(moveStr);

    if (!isWhite) {
      moveNumbers[rec.boardId]++;
    }
    moveSides[rec.boardId] = isWhite ? Color.Black : Color.White;
  }

  lines.push(moveStrs.join(' '));
  lines.push(resultStr);

  return lines.join('\n');
}

// ── BPGN Import ──

export interface ImportedGame {
  moves: MoveRecord[];
  players: { whiteA: string; blackA: string; whiteB: string; blackB: string };
  result: GameResult | null;
  timeControl: TimeControl;
}

/** Parse a BPGN string and replay it into full MoveRecord data for analysis */
export function importBPGN(bpgn: string): ImportedGame | { error: string } {
  const headers: Record<string, string> = {};
  let moveText = '';
  let pastHeaders = false;

  for (const line of bpgn.split('\n')) {
    // Match all [Key "Value"] pairs on a line (FICS puts multiple per line)
    const headerRegex = /\[(\w+)\s+"([^"]*)"\]/g;
    let headerMatch;
    let foundHeader = false;
    while ((headerMatch = headerRegex.exec(line)) !== null) {
      headers[headerMatch[1]] = headerMatch[2];
      foundHeader = true;
    }
    if (foundHeader) continue;
    if (line.trim() === '' && !pastHeaders) {
      pastHeaders = true;
      continue;
    }
    moveText += ' ' + line;
  }

  const players = {
    whiteA: headers['WhiteA'] || 'Unknown',
    blackA: headers['BlackA'] || 'Unknown',
    whiteB: headers['WhiteB'] || 'Unknown',
    blackB: headers['BlackB'] || 'Unknown',
  };

  let result: GameResult | null = null;
  const resultStr = headers['Result'];
  // Try [Termination] header, then inline comment like {player checkmated}
  let termination = headers['Termination'];
  if (!termination) {
    const inlineComment = moveText.match(/\{([^}]*(?:checkmated|resigned|forfeits|aborted)[^}]*)\}/i);
    termination = inlineComment ? inlineComment[1].trim() : 'unknown';
  }
  if (resultStr === '1-0') result = { winner: 'team1', reason: termination };
  else if (resultStr === '0-1') result = { winner: 'team2', reason: termination };

  // Parse move tokens in two formats:
  //   Our export:  "1A. e4 {300}" (white) / "1A... Nf6 {299}" (black)
  //   FICS style:  "1A. e4 {300}" (white) / "1a. Nf6 {299}" (black, lowercase = black)
  const moveRegex = /(\d+)([ABab])(\.{1,3})\s+(\S+)\s+\{(\d+)\}/g;
  const tokens: { boardId: BoardId; isWhite: boolean; san: string; clockMs: number }[] = [];

  let match;
  while ((match = moveRegex.exec(moveText)) !== null) {
    const boardChar = match[2];
    const isUpperCase = boardChar === 'A' || boardChar === 'B';
    tokens.push({
      boardId: boardChar.toUpperCase() === 'A' ? BoardId.A : BoardId.B,
      isWhite: isUpperCase && match[3] === '.',
      san: match[4],
      clockMs: parseInt(match[5]) * 1000,
    });
  }

  if (tokens.length === 0) return { error: 'No moves found in BPGN' };

  // Infer initial time from the max clock value (round up to nearest minute)
  const maxClockMs = Math.max(...tokens.map(t => t.clockMs));
  const initialMs = Math.ceil(maxClockMs / 60000) * 60000;
  const timeControl: TimeControl = { initialMs, incrementMs: 0 };

  // Replay the game — use a large base timestamp so clock deductions
  // during replay don't accidentally cause timeouts
  const game = createGame(timeControl);
  game.startedAt = 0;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const seat = token.boardId === BoardId.A
      ? (token.isWhite ? Seat.WhiteA : Seat.BlackA)
      : (token.isWhite ? Seat.WhiteB : Seat.BlackB);

    const board = game.boards[token.boardId];
    const reserve = game.reserves[seatBoard(seat)][seatColor(seat)];
    const move = parseSAN(board, reserve, token.san);

    if (!move) return { error: `Could not parse move "${token.san}" at position ${i + 1}` };

    // Ensure clocks are positive before making the move to prevent
    // the engine from ending the game on a spurious timeout
    game.clocks[seat] = Math.max(game.clocks[seat], timeControl.initialMs);

    const err = gameMakeMove(game, seat, move, i);
    if (err) return { error: `Illegal move "${token.san}" at position ${i + 1}: ${err}` };

    // Override clock with the value from BPGN
    game.clocks[seat] = token.clockMs;
    game.moveHistory[game.moveHistory.length - 1].clockRemainingMs = token.clockMs;
  }

  return { moves: game.moveHistory, players, result, timeControl };
}
