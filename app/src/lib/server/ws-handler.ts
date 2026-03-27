import type { WebSocket } from 'ws';
import {
  createRoom, getRoom, addPlayer,
  removeConnection, markDisconnected, takeSeat, leaveSeat, canStartGame, startGame,
  setReady, setUnready, allSeatedReady, getAvailableSeats,
  getRoomState, broadcast, broadcastAll, sendTo,
  clearResignState, recordMoveFen, allRooms,
  type Room,
} from './rooms.js';
import {
  makeMove, checkTimeouts, getClockMs,
  Seat, BoardId, Color, PieceType,
  parseSquare, partnerSeat, seatBoard, seatColor,
  legalMoves, applyMove, isInCheck,
  squareRank, squareFile,
  type Move, type TimeControl, type Reserve, type SingleBoardState,
  toBPGN,
} from 'bughouse-core';
import { randomUUID } from 'crypto';

// Check for timeouts every second
setInterval(() => {
  const now = Date.now();
  for (const room of allRooms()) {
    if (room.game && !room.game.result) {
      checkTimeouts(room.game, now);
      if (room.game.result) {
        broadcastAll(room, {
          type: 'game_over',
          result: room.game.result,
          state: getRoomState(room, now),
        });
      }
    }
  }
}, 1000);

const DISCONNECT_COUNTDOWN_MS = 30_000;

function isTeam1(seat: Seat): boolean {
  return seat === Seat.WhiteA || seat === Seat.BlackB;
}

function checkTeamDisconnect(room: Room): void {
  if (!room.game || room.game.result) return;

  // Clear any existing timer
  if (room.disconnectTimer) {
    clearTimeout(room.disconnectTimer);
    room.disconnectTimer = null;
    room.disconnectDeadline = null;
    room.disconnectTeam = null;
  }

  const seatDisconnected = (seat: Seat): boolean => {
    for (const p of room.players.values()) {
      if (p.seat === seat) return !p.connected;
    }
    return true;
  };

  const team1Gone = seatDisconnected(Seat.WhiteA) && seatDisconnected(Seat.BlackB);
  const team2Gone = seatDisconnected(Seat.BlackA) && seatDisconnected(Seat.WhiteB);

  if (team1Gone && team2Gone) {
    // Team with less total clock time loses (clocks keep running in bughouse)
    const now = Date.now();
    const team1Time = getClockMs(room.game, Seat.WhiteA, now) + getClockMs(room.game, Seat.BlackB, now);
    const team2Time = getClockMs(room.game, Seat.BlackA, now) + getClockMs(room.game, Seat.WhiteB, now);
    room.game.result = {
      winner: team1Time >= team2Time ? 'team1' : 'team2',
      reason: 'abandonment',
    };
    broadcastAll(room, {
      type: 'game_over',
      result: room.game.result,
      state: getRoomState(room, now),
    });
    return;
  }

  const forfeitTeam: 'team1' | 'team2' | null =
    team1Gone ? 'team1' : team2Gone ? 'team2' : null;

  if (forfeitTeam) {
    room.disconnectTeam = forfeitTeam;
    room.disconnectDeadline = Date.now() + DISCONNECT_COUNTDOWN_MS;
    room.disconnectTimer = setTimeout(() => {
      if (room.game && !room.game.result) {
        room.game.result = {
          winner: forfeitTeam === 'team1' ? 'team2' : 'team1',
          reason: 'abandonment',
        };
        clearResignState(room);
        broadcastAll(room, {
          type: 'game_over',
          result: room.game.result,
          state: getRoomState(room, Date.now()),
        });
      }
    }, DISCONNECT_COUNTDOWN_MS);
  }
}

function seatForTurn(boardId: BoardId, color: Color): Seat {
  if (boardId === BoardId.A) return color === Color.White ? Seat.WhiteA : Seat.BlackA;
  return color === Color.White ? Seat.WhiteB : Seat.BlackB;
}

// ── Bot move evaluation ──

const PIECE_VALUE: Record<string, number> = {
  [PieceType.Pawn]: 1, [PieceType.Knight]: 4, [PieceType.Bishop]: 3,
  [PieceType.Rook]: 5, [PieceType.Queen]: 9, [PieceType.King]: 0,
};

const CENTER_SQUARES = new Set([27, 28, 35, 36]); // d4, e4, d5, e5
const WIDE_CENTER = new Set([18, 19, 20, 21, 26, 27, 28, 29, 34, 35, 36, 37, 42, 43, 44, 45]);

function scoreMove(board: SingleBoardState, reserve: Reserve, move: Move): number {
  const { board: next, captured } = applyMove(board, move);
  let score = 0;

  // Captures: value of captured piece
  if (captured) score += PIECE_VALUE[captured] * 10;

  // Giving check is good
  const opColor = board.turn === Color.White ? Color.Black : Color.White;
  if (isInCheck(next, opColor)) score += 5;

  if (move.kind === 'move') {
    const piece = board.squares[move.from]!;

    // Develop pieces off back rank in the opening
    const homeRank = board.turn === Color.White ? 0 : 7;
    if (squareRank(move.from) === homeRank && piece.type !== PieceType.King) {
      score += 2;
    }

    // Center control bonus
    if (CENTER_SQUARES.has(move.to)) score += 2;
    else if (WIDE_CENTER.has(move.to)) score += 1;

    // Avoid moving king early (unless castling)
    if (piece.type === PieceType.King) {
      const fileDiff = Math.abs(squareFile(move.to) - squareFile(move.from));
      if (fileDiff === 2) score += 8; // Castling is great
      else score -= 3;
    }

    // Slight bonus for pawn advancement
    if (piece.type === PieceType.Pawn) {
      const advanceDir = board.turn === Color.White ? 1 : -1;
      score += (squareRank(move.to) - squareRank(move.from)) * advanceDir;
    }

    // Promote to queen
    if (move.promotion === PieceType.Queen) score += 80;
    else if (move.promotion) score += 60;
  } else {
    // Drop moves: central drops are better, knight/bishop drops good
    if (CENTER_SQUARES.has(move.to)) score += 3;
    else if (WIDE_CENTER.has(move.to)) score += 1;
    if (move.piece === PieceType.Knight || move.piece === PieceType.Bishop) score += 1;
  }

  return score;
}

/** Pick a move from the top tier with some randomness */
function pickBotMove(board: SingleBoardState, reserve: Reserve): Move {
  const moves = legalMoves(board, reserve);
  if (moves.length <= 1) return moves[0];

  const scored = moves.map(m => ({ move: m, score: scoreMove(board, reserve, m) }));
  scored.sort((a, b) => b.score - a.score);

  // Pick randomly from moves within 3 points of the best
  const best = scored[0].score;
  const topTier = scored.filter(s => s.score >= best - 3);
  return topTier[Math.floor(Math.random() * topTier.length)].move;
}

/** Compute bot move delay: slower early, faster under time pressure, with jitter */
function botDelayMs(room: Room, seat: Seat): number {
  if (!room.game) return 1500;
  const clockMs = getClockMs(room.game, seat, Date.now());
  const totalMs = room.timeControl.initialMs;
  const fraction = clockMs / totalMs; // 1.0 = full time, 0.0 = flagging

  // Base: 1.5s at full time → 0.3s when nearly flagging
  const base = 300 + 1200 * fraction;
  // ±30% random jitter
  const jitter = base * (0.7 + Math.random() * 0.6);
  return Math.round(jitter);
}

function scheduleBotMoves(room: Room): void {
  if (!room.game || room.game.result) return;
  if (room.botTimer) clearTimeout(room.botTimer);

  // Find the shortest delay among bots whose turn it is
  let delay = 2000;
  for (const boardId of [BoardId.A, BoardId.B]) {
    const board = room.game.boards[boardId];
    const seat = seatForTurn(boardId, board.turn);
    const isBot = [...room.players.values()].some(p => p.seat === seat && p.isBot);
    if (isBot) delay = Math.min(delay, botDelayMs(room, seat));
  }

  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    processOneBotMove(room);
  }, delay);
}

function processOneBotMove(room: Room): void {
  if (!room.game || room.game.result) return;
  const now = Date.now();

  for (const boardId of [BoardId.A, BoardId.B]) {
    if (room.game.result) break;
    const board = room.game.boards[boardId];
    const seat = seatForTurn(boardId, board.turn);
    const botPlayer = [...room.players.values()].find(p => p.seat === seat && p.isBot);
    if (!botPlayer) continue;

    const reserve = room.game.reserves[seatBoard(seat)][seatColor(seat)];
    const moves = legalMoves(board, reserve);
    if (moves.length === 0) continue;

    const chosen = pickBotMove(board, reserve);
    const prevLen = room.game.moveHistory.length;
    const err = makeMove(room.game, seat, chosen, now);
    if (err) continue;

    const moveRecord = room.game.moveHistory[prevLen];
    recordMoveFen(room, moveRecord.boardId, moveRecord.san, moveRecord.move);
    if (room.game.result) {
      broadcastAll(room, {
        type: 'game_over',
        result: room.game.result,
        state: getRoomState(room, now),
        triggeredMove: moveRecord ? { boardId: moveRecord.boardId, san: moveRecord.san } : null,
      });
      return;
    }

    broadcastAll(room, {
      type: 'game_update',
      state: getRoomState(room, now),
      triggeredMove: { boardId: moveRecord.boardId, san: moveRecord.san },
    });
  }

  if (room.game && !room.game.result) scheduleBotMoves(room);
}

export function handleConnection(ws: WebSocket) {
  let clientId = randomUUID();
  let currentRoom: Room | null = null;

  ws.on('message', (raw: any) => {
    let msg: any;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    const now = Date.now();

    switch (msg.type) {
      case 'reconnect': {
        const room = getRoom(msg.roomCode);
        if (!room) {
          sendTo(ws, { type: 'error', message: 'Room not found' });
          return;
        }
        const player = room.players.get(msg.clientId);
        if (!player) {
          sendTo(ws, { type: 'error', message: 'Session expired' });
          return;
        }
        // Re-attach this connection to the existing player
        clientId = msg.clientId;
        currentRoom = room;
        player.ws = ws;
        player.connected = true;
        // Cancel disconnect timer if team is back
        checkTeamDisconnect(room);
        sendTo(ws, {
          type: 'reconnected',
          clientId,
          state: getRoomState(room, now),
        });
        broadcast(room, {
          type: 'room_update',
          state: getRoomState(room, now),
        }, clientId);
        // Resume bot moves if game is active
        if (room.game && !room.game.result) {
          scheduleBotMoves(room);
        }
        break;
      }

      case 'create_room': {
        const tc: TimeControl = {
          initialMs: (msg.timeMinutes || 3) * 60 * 1000,
          incrementMs: (msg.incrementSeconds || 0) * 1000,
        };
        const room = createRoom(clientId, tc, msg.password || null);
        currentRoom = room;
        addPlayer(room, clientId, msg.name || 'Anon', ws);
        sendTo(ws, {
          type: 'room_created',
          clientId,
          state: getRoomState(room, now),
        });
        break;
      }

      case 'join_room': {
        const room = getRoom(msg.code);
        if (!room) {
          sendTo(ws, { type: 'error', message: 'Room not found' });
          return;
        }
        if (room.password && room.password !== msg.password) {
          sendTo(ws, { type: 'error', message: 'Wrong password' });
          return;
        }
        if (room.players.size >= 10) {
          sendTo(ws, { type: 'error', message: 'Room is full' });
          return;
        }
        currentRoom = room;
        addPlayer(room, clientId, msg.name || 'Anon', ws);
        sendTo(ws, {
          type: 'room_joined',
          clientId,
          state: getRoomState(room, now),
        });
        broadcast(room, {
          type: 'room_update',
          state: getRoomState(room, now),
        }, clientId);
        break;
      }

      case 'take_seat': {
        if (!currentRoom) return;
        const seat = msg.seat as Seat;
        if (!Object.values(Seat).includes(seat)) return;
        if (takeSeat(currentRoom, clientId, seat)) {
          broadcastAll(currentRoom, {
            type: 'room_update',
            state: getRoomState(currentRoom, now),
          });
        } else {
          sendTo(ws, { type: 'error', message: 'Seat taken' });
        }
        break;
      }

      case 'leave_seat': {
        if (!currentRoom) return;
        leaveSeat(currentRoom, clientId);
        broadcastAll(currentRoom, {
          type: 'room_update',
          state: getRoomState(currentRoom, now),
        });
        break;
      }

      case 'ready': {
        if (!currentRoom || currentRoom.game) return;
        const readyPlayer = currentRoom.players.get(clientId);
        if (!readyPlayer?.seat) return;
        setReady(currentRoom, clientId);

        if (allSeatedReady(currentRoom)) {
          const game = startGame(currentRoom);
          if (game) {
            broadcastAll(currentRoom, {
              type: 'game_started',
              state: getRoomState(currentRoom, now),
            });
            scheduleBotMoves(currentRoom);
            break;
          }
        }
        broadcastAll(currentRoom, {
          type: 'room_update',
          state: getRoomState(currentRoom, now),
        });
        break;
      }

      case 'unready': {
        if (!currentRoom || currentRoom.game) return;
        setUnready(currentRoom, clientId);
        broadcastAll(currentRoom, {
          type: 'room_update',
          state: getRoomState(currentRoom, now),
        });
        break;
      }

      case 'move': {
        if (!currentRoom?.game) return;
        const player = currentRoom.players.get(clientId);
        if (!player?.seat) return;

        let move: Move;
        if (msg.drop) {
          move = {
            kind: 'drop',
            piece: msg.drop.piece as PieceType,
            to: parseSquare(msg.drop.to),
          };
        } else {
          move = {
            kind: 'move',
            from: parseSquare(msg.from),
            to: parseSquare(msg.to),
            promotion: msg.promotion as PieceType | undefined,
          };
        }

        const prevLen = currentRoom.game.moveHistory.length;
        const err = makeMove(currentRoom.game, player.seat, move, now);
        if (err) {
          sendTo(ws, { type: 'error', message: err });
          sendTo(ws, {
            type: 'room_update',
            state: getRoomState(currentRoom, now),
          });
          return;
        }

        const moveRecord = currentRoom.game.moveHistory[prevLen];
        recordMoveFen(currentRoom, moveRecord.boardId, moveRecord.san, moveRecord.move);
        broadcastAll(currentRoom, {
          type: 'game_update',
          state: getRoomState(currentRoom, now),
          triggeredMove: { boardId: moveRecord.boardId, san: moveRecord.san },
        });

        if (currentRoom.game.result) {
          broadcastAll(currentRoom, {
            type: 'game_over',
            result: currentRoom.game.result,
            state: getRoomState(currentRoom, now),
          });
        } else {
          scheduleBotMoves(currentRoom);
        }
        break;
      }

      case 'resign': {
        if (!currentRoom?.game || currentRoom.game.result) return;
        const rPlayer = currentRoom.players.get(clientId);
        if (!rPlayer?.seat) return;

        currentRoom.resignVotes.add(rPlayer.seat);

        const partner = partnerSeat(rPlayer.seat);
        const partnerPlayer = [...currentRoom.players.values()].find(p => p.seat === partner);
        const partnerGone = !partnerPlayer || !partnerPlayer.connected;
        const partnerIsBot = partnerPlayer?.isBot ?? false;
        const partnerAlsoVoted = currentRoom.resignVotes.has(partner);

        if (partnerGone || partnerAlsoVoted || partnerIsBot) {
          const winner = isTeam1(rPlayer.seat) ? 'team2' : 'team1';
          currentRoom.game.result = { winner, reason: 'resignation' };
          clearResignState(currentRoom);
          broadcastAll(currentRoom, {
            type: 'game_over',
            result: currentRoom.game.result,
            state: getRoomState(currentRoom, now),
          });
        } else {
          broadcastAll(currentRoom, {
            type: 'room_update',
            state: getRoomState(currentRoom, now),
          });
        }
        break;
      }

      case 'cancel_resign': {
        if (!currentRoom?.game) return;
        const crPlayer = currentRoom.players.get(clientId);
        if (!crPlayer?.seat) return;
        currentRoom.resignVotes.delete(crPlayer.seat);
        broadcastAll(currentRoom, {
          type: 'room_update',
          state: getRoomState(currentRoom, now),
        });
        break;
      }

      case 'get_bpgn': {
        if (!currentRoom?.game) return;
        const players = {
          whiteA: 'Unknown', blackA: 'Unknown',
          whiteB: 'Unknown', blackB: 'Unknown',
        };
        for (const p of currentRoom.players.values()) {
          if (p.seat === Seat.WhiteA) players.whiteA = p.name;
          if (p.seat === Seat.BlackA) players.blackA = p.name;
          if (p.seat === Seat.WhiteB) players.whiteB = p.name;
          if (p.seat === Seat.BlackB) players.blackB = p.name;
        }
        const bpgn = toBPGN(
          currentRoom.game.moveHistory,
          players,
          currentRoom.game.result,
          new Date(),
          { timeControl: currentRoom.timeControl, roomCode: currentRoom.code },
        );
        sendTo(ws, { type: 'bpgn', data: bpgn });
        break;
      }

      case 'fill_bots': {
        if (!currentRoom || currentRoom.game) return;
        const availableSeats = getAvailableSeats(currentRoom);
        let botNum = 1;
        for (const seat of availableSeats) {
          const botId = `bot-${randomUUID()}`;
          currentRoom.players.set(botId, {
            id: botId,
            name: `Bot ${botNum}`,
            seat,
            ws: null,
            connected: true,
            isBot: true,
          });
          currentRoom.readyPlayers.add(botId);
          botNum++;
        }
        broadcastAll(currentRoom, {
          type: 'room_update',
          state: getRoomState(currentRoom, now),
        });
        break;
      }

      case 'clear_bots': {
        if (!currentRoom || currentRoom.game) return;
        for (const [id, p] of currentRoom.players) {
          if (p.isBot) {
            currentRoom.players.delete(id);
            currentRoom.readyPlayers.delete(id);
          }
        }
        broadcastAll(currentRoom, {
          type: 'room_update',
          state: getRoomState(currentRoom, now),
        });
        break;
      }

      case 'get_analysis': {
        if (!currentRoom?.game) return;
        const aPlayers = {
          whiteA: 'Unknown', blackA: 'Unknown',
          whiteB: 'Unknown', blackB: 'Unknown',
        };
        for (const p of currentRoom.players.values()) {
          if (p.seat === Seat.WhiteA) aPlayers.whiteA = p.name;
          if (p.seat === Seat.BlackA) aPlayers.blackA = p.name;
          if (p.seat === Seat.WhiteB) aPlayers.whiteB = p.name;
          if (p.seat === Seat.BlackB) aPlayers.blackB = p.name;
        }
        sendTo(ws, {
          type: 'analysis_data',
          moves: currentRoom.game.moveHistory,
          players: aPlayers,
          result: currentRoom.game.result,
          timeControl: currentRoom.timeControl,
        });
        break;
      }

      case 'back_to_lobby': {
        if (!currentRoom) return;
        // Only allowed after game is over
        if (currentRoom.game && !currentRoom.game.result) return;
        currentRoom.game = null;
        clearResignState(currentRoom);
        currentRoom.readyPlayers.clear();
        if (currentRoom.botTimer) {
          clearTimeout(currentRoom.botTimer);
          currentRoom.botTimer = null;
        }
        // Remove bots and disconnected players
        for (const [id, p] of currentRoom.players) {
          if (!p.connected || p.isBot) {
            currentRoom.players.delete(id);
          }
        }
        broadcastAll(currentRoom, {
          type: 'room_update',
          state: getRoomState(currentRoom, now),
        });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (currentRoom) {
      if (currentRoom.game && !currentRoom.game.result) {
        // During active game: mark as disconnected but keep seat
        markDisconnected(currentRoom, clientId);
        checkTeamDisconnect(currentRoom);
      } else {
        // Pre/post-game: remove entirely
        removeConnection(currentRoom, clientId);
      }
      broadcastAll(currentRoom, {
        type: 'room_update',
        state: getRoomState(currentRoom, Date.now()),
      });
    }
  });
}
