// Production server: runs the SvelteKit app with WebSocket support
import { handler } from './build/handler.js';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { randomUUID } from 'crypto';
import {
  createGame, makeMove, getClockMs, checkTimeouts,
  Seat, BoardId, Color, PieceType,
  boardToFEN, seatBoard, seatColor,
  parseSquare, squareName, partnerSeat,
  emptyReserve, legalMoves, applyMove, isInCheck,
  squareRank, squareFile, toBPGN,
} from 'bughouse-core';

// ─── Constants ───

const DISCONNECT_COUNTDOWN_MS = 30_000;

// ─── Room management ───

const rooms = new Map();

function generateCode() {
  const words = ['KNIGHT', 'BISHOP', 'CASTLE', 'QUEEN', 'KING', 'PAWN', 'ROOK',
    'CHECK', 'MATE', 'FORK', 'PIN', 'TEMPO', 'GAMBIT', 'BLITZ'];
  const word = words[Math.floor(Math.random() * words.length)];
  const num = Math.floor(Math.random() * 90) + 10;
  const code = `${word}${num}`;
  if (rooms.has(code)) return generateCode();
  return code;
}

function createRoom(hostId, timeControl, password) {
  const code = generateCode();
  const room = {
    code,
    password,
    timeControl,
    players: new Map(),
    spectators: new Map(),
    game: null,
    hostId,
    createdAt: Date.now(),
    readyPlayers: new Set(),
    resignVotes: new Set(),
    disconnectTimer: null,
    disconnectDeadline: null,
    disconnectTeam: null,
    botTimer: null,
    movesFenA: [],
    movesFenB: [],
  };
  rooms.set(code, room);
  return room;
}

function sendTo(ws, msg) {
  try { ws.send(JSON.stringify(msg)); } catch {}
}

function broadcast(room, msg, excludeId) {
  const data = JSON.stringify(msg);
  for (const p of room.players.values()) {
    if (p.id !== excludeId && p.ws && p.connected) {
      try { p.ws.send(data); } catch {}
    }
  }
  for (const s of room.spectators.values()) {
    if (s.id !== excludeId) {
      try { s.ws.send(data); } catch {}
    }
  }
}

function broadcastAll(room, msg) { broadcast(room, msg); }

function getAvailableSeats(room) {
  const taken = new Set();
  for (const p of room.players.values()) { if (p.seat) taken.add(p.seat); }
  return [Seat.WhiteA, Seat.BlackA, Seat.WhiteB, Seat.BlackB].filter(s => !taken.has(s));
}

function clearResignState(room) {
  room.resignVotes.clear();
  if (room.disconnectTimer) {
    clearTimeout(room.disconnectTimer);
    room.disconnectTimer = null;
  }
  room.disconnectDeadline = null;
  room.disconnectTeam = null;
}

function isTeam1(seat) {
  return seat === Seat.WhiteA || seat === Seat.BlackB;
}

function recordMoveFen(room, boardId, san, move) {
  const fen = boardToFEN(room.game.boards[boardId]);
  let lastMove;
  if (move.kind === 'drop') {
    const to = squareName(move.to);
    lastMove = [to, to];
  } else {
    lastMove = [squareName(move.from), squareName(move.to)];
  }
  const arr = boardId === BoardId.A ? room.movesFenA : room.movesFenB;
  arr.push({ san, fen, lastMove });
}

function allSeatedReady(room) {
  if (getAvailableSeats(room).length > 0) return false;
  for (const p of room.players.values()) {
    if (p.seat && !room.readyPlayers.has(p.id)) return false;
  }
  return true;
}

function canStartGame(room) {
  const seated = [...room.players.values()].filter(p => p.seat !== null);
  return seated.length === 4;
}

function checkTeamDisconnect(room) {
  if (!room.game || room.game.result) return;

  // Clear any existing timer
  if (room.disconnectTimer) {
    clearTimeout(room.disconnectTimer);
    room.disconnectTimer = null;
    room.disconnectDeadline = null;
    room.disconnectTeam = null;
  }

  const seatDisconnected = (seat) => {
    for (const p of room.players.values()) {
      if (p.seat === seat) return !p.connected;
    }
    return true;
  };

  const team1Gone = seatDisconnected(Seat.WhiteA) && seatDisconnected(Seat.BlackB);
  const team2Gone = seatDisconnected(Seat.BlackA) && seatDisconnected(Seat.WhiteB);

  if (team1Gone && team2Gone) {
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

  const forfeitTeam = team1Gone ? 'team1' : team2Gone ? 'team2' : null;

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

function seatForTurn(boardId, color) {
  if (boardId === BoardId.A) return color === Color.White ? Seat.WhiteA : Seat.BlackA;
  return color === Color.White ? Seat.WhiteB : Seat.BlackB;
}

// ── Bot move evaluation ──

const PIECE_VALUE = {
  [PieceType.Pawn]: 1, [PieceType.Knight]: 4, [PieceType.Bishop]: 3,
  [PieceType.Rook]: 5, [PieceType.Queen]: 9, [PieceType.King]: 0,
};

const CENTER_SQUARES = new Set([27, 28, 35, 36]); // d4, e4, d5, e5
const WIDE_CENTER = new Set([18, 19, 20, 21, 26, 27, 28, 29, 34, 35, 36, 37, 42, 43, 44, 45]);

function scoreMove(board, reserve, move) {
  const { board: next, captured } = applyMove(board, move);
  let score = 0;

  if (captured) score += PIECE_VALUE[captured] * 10;

  const opColor = board.turn === Color.White ? Color.Black : Color.White;
  if (isInCheck(next, opColor)) score += 5;

  if (move.kind === 'move') {
    const piece = board.squares[move.from];
    const homeRank = board.turn === Color.White ? 0 : 7;
    if (squareRank(move.from) === homeRank && piece.type !== PieceType.King) score += 2;

    if (CENTER_SQUARES.has(move.to)) score += 2;
    else if (WIDE_CENTER.has(move.to)) score += 1;

    if (piece.type === PieceType.King) {
      const fileDiff = Math.abs(squareFile(move.to) - squareFile(move.from));
      if (fileDiff === 2) score += 8;
      else score -= 3;
    }

    if (piece.type === PieceType.Pawn) {
      const advanceDir = board.turn === Color.White ? 1 : -1;
      score += (squareRank(move.to) - squareRank(move.from)) * advanceDir;
    }

    if (move.promotion === PieceType.Queen) score += 80;
    else if (move.promotion) score += 60;
  } else {
    if (CENTER_SQUARES.has(move.to)) score += 3;
    else if (WIDE_CENTER.has(move.to)) score += 1;
    if (move.piece === PieceType.Knight || move.piece === PieceType.Bishop) score += 1;
  }

  return score;
}

function pickBotMove(board, reserve) {
  const moves = legalMoves(board, reserve);
  if (moves.length <= 1) return moves[0];

  const scored = moves.map(m => ({ move: m, score: scoreMove(board, reserve, m) }));
  scored.sort((a, b) => b.score - a.score);

  const best = scored[0].score;
  const topTier = scored.filter(s => s.score >= best - 3);
  return topTier[Math.floor(Math.random() * topTier.length)].move;
}

function botDelayMs(room, seat) {
  if (!room.game) return 1500;
  const clockMs = getClockMs(room.game, seat, Date.now());
  const totalMs = room.timeControl.initialMs;
  const fraction = clockMs / totalMs;
  const base = 300 + 1200 * fraction;
  const jitter = base * (0.7 + Math.random() * 0.6);
  return Math.round(jitter);
}

function scheduleBotMoves(room) {
  if (!room.game || room.game.result) return;
  if (room.botTimer) clearTimeout(room.botTimer);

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

function processOneBotMove(room) {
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

function getRoomState(room, now) {
  const players = {};
  for (const [id, p] of room.players) {
    players[id] = { name: p.name, seat: p.seat, ...(p.isBot ? { isBot: true } : {}) };
  }

  const spectators = [...room.spectators.values()].map(s => s.name);

  let gameState = null;
  if (room.game) {
    const disconnected = [];
    for (const p of room.players.values()) {
      if (p.seat && !p.connected) disconnected.push(p.seat);
    }

    const promotedA = [];
    const promotedB = [];
    for (let i = 0; i < 64; i++) {
      const pa = room.game.boards[BoardId.A].squares[i];
      if (pa?.promoted) promotedA.push({ sq: squareName(i), color: pa.color });
      const pb = room.game.boards[BoardId.B].squares[i];
      if (pb?.promoted) promotedB.push({ sq: squareName(i), color: pb.color });
    }

    gameState = {
      fenA: boardToFEN(room.game.boards[BoardId.A]),
      fenB: boardToFEN(room.game.boards[BoardId.B]),
      reserves: {
        A: { w: room.game.reserves[BoardId.A][Color.White], b: room.game.reserves[BoardId.A][Color.Black] },
        B: { w: room.game.reserves[BoardId.B][Color.White], b: room.game.reserves[BoardId.B][Color.Black] },
      },
      clocks: {
        [Seat.WhiteA]: getClockMs(room.game, Seat.WhiteA, now),
        [Seat.BlackA]: getClockMs(room.game, Seat.BlackA, now),
        [Seat.WhiteB]: getClockMs(room.game, Seat.WhiteB, now),
        [Seat.BlackB]: getClockMs(room.game, Seat.BlackB, now),
      },
      turnA: room.game.boards[BoardId.A].turn,
      turnB: room.game.boards[BoardId.B].turn,
      result: room.game.result,
      lastMove: room.game.moveHistory.length > 0
        ? room.game.moveHistory[room.game.moveHistory.length - 1]
        : null,
      resignVotes: [...room.resignVotes],
      disconnected,
      disconnectCountdown: room.disconnectDeadline
        ? { team: room.disconnectTeam, deadline: room.disconnectDeadline }
        : null,
      promotedA,
      promotedB,
      movesA: room.movesFenA,
      movesB: room.movesFenB,
    };
  }

  return {
    code: room.code,
    hostId: room.hostId,
    players,
    spectators,
    gameState,
    timeControl: room.timeControl,
    availableSeats: getAvailableSeats(room),
    readyPlayers: [...room.readyPlayers],
  };
}

// ─── HTTP + WebSocket server ───

const server = createServer((req, res) => {
  handler(req, res, () => { res.writeHead(404).end(); });
});

const wss = new WebSocketServer({ server, path: '/ws' });

// Check timeouts every second
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    if (room.game && !room.game.result) {
      checkTimeouts(room.game, now);
      if (room.game.result) {
        broadcastAll(room, { type: 'game_over', result: room.game.result, state: getRoomState(room, now) });
      }
    }
  }
}, 1000);

// Cleanup stale rooms
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.players.size === 0 && room.spectators.size === 0 && now - room.createdAt > 7200000) {
      rooms.delete(code);
    }
  }
}, 300000);

wss.on('connection', (ws) => {
  let clientId = randomUUID();
  let currentRoom = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const now = Date.now();

    switch (msg.type) {
      case 'reconnect': {
        const room = rooms.get(msg.roomCode);
        if (!room) { sendTo(ws, { type: 'error', message: 'Room not found' }); return; }
        const player = room.players.get(msg.clientId);
        if (!player) { sendTo(ws, { type: 'error', message: 'Session expired' }); return; }
        clientId = msg.clientId;
        currentRoom = room;
        player.ws = ws;
        player.connected = true;
        checkTeamDisconnect(room);
        sendTo(ws, { type: 'reconnected', clientId, state: getRoomState(room, now) });
        broadcast(room, { type: 'room_update', state: getRoomState(room, now) }, clientId);
        if (room.game && !room.game.result) scheduleBotMoves(room);
        break;
      }

      case 'create_room': {
        const tc = {
          initialMs: (msg.timeMinutes || 3) * 60000,
          incrementMs: (msg.incrementSeconds || 0) * 1000,
        };
        const room = createRoom(clientId, tc, msg.password || null);
        currentRoom = room;
        room.players.set(clientId, {
          id: clientId, name: msg.name || 'Anon', seat: null, ws, connected: true,
        });
        sendTo(ws, { type: 'room_created', clientId, state: getRoomState(room, now) });
        break;
      }

      case 'join_room': {
        const room = rooms.get(msg.code);
        if (!room) { sendTo(ws, { type: 'error', message: 'Room not found' }); return; }
        if (room.password && room.password !== msg.password) { sendTo(ws, { type: 'error', message: 'Wrong password' }); return; }
        if (room.players.size >= 10) { sendTo(ws, { type: 'error', message: 'Room is full' }); return; }
        currentRoom = room;
        room.players.set(clientId, {
          id: clientId, name: msg.name || 'Anon', seat: null, ws, connected: true,
        });
        sendTo(ws, { type: 'room_joined', clientId, state: getRoomState(room, now) });
        broadcast(room, { type: 'room_update', state: getRoomState(room, now) }, clientId);
        break;
      }

      case 'take_seat': {
        if (!currentRoom) return;
        const seat = msg.seat;
        if (!Object.values(Seat).includes(seat)) return;
        const player = currentRoom.players.get(clientId);
        if (!player) return;
        for (const p of currentRoom.players.values()) {
          if (p.id !== clientId && p.seat === seat) {
            sendTo(ws, { type: 'error', message: 'Seat taken' });
            return;
          }
        }
        player.seat = seat;
        currentRoom.readyPlayers.clear();
        broadcastAll(currentRoom, { type: 'room_update', state: getRoomState(currentRoom, now) });
        break;
      }

      case 'leave_seat': {
        if (!currentRoom) return;
        const p = currentRoom.players.get(clientId);
        if (p) p.seat = null;
        currentRoom.readyPlayers.clear();
        broadcastAll(currentRoom, { type: 'room_update', state: getRoomState(currentRoom, now) });
        break;
      }

      case 'ready': {
        if (!currentRoom || currentRoom.game) return;
        const readyPlayer = currentRoom.players.get(clientId);
        if (!readyPlayer?.seat) return;
        currentRoom.readyPlayers.add(clientId);

        if (allSeatedReady(currentRoom) && canStartGame(currentRoom)) {
          currentRoom.game = createGame(currentRoom.timeControl);
          currentRoom.movesFenA = [];
          currentRoom.movesFenB = [];
          clearResignState(currentRoom);
          broadcastAll(currentRoom, { type: 'game_started', state: getRoomState(currentRoom, now) });
          scheduleBotMoves(currentRoom);
          break;
        }
        broadcastAll(currentRoom, { type: 'room_update', state: getRoomState(currentRoom, now) });
        break;
      }

      case 'unready': {
        if (!currentRoom || currentRoom.game) return;
        currentRoom.readyPlayers.delete(clientId);
        broadcastAll(currentRoom, { type: 'room_update', state: getRoomState(currentRoom, now) });
        break;
      }

      case 'move': {
        if (!currentRoom?.game) return;
        const player = currentRoom.players.get(clientId);
        if (!player?.seat) return;

        let move;
        if (msg.drop) {
          move = { kind: 'drop', piece: msg.drop.piece, to: parseSquare(msg.drop.to) };
        } else {
          move = { kind: 'move', from: parseSquare(msg.from), to: parseSquare(msg.to), promotion: msg.promotion };
        }

        const prevLen = currentRoom.game.moveHistory.length;
        const err = makeMove(currentRoom.game, player.seat, move, now);
        if (err) {
          sendTo(ws, { type: 'error', message: err });
          sendTo(ws, { type: 'room_update', state: getRoomState(currentRoom, now) });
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
          broadcastAll(currentRoom, { type: 'room_update', state: getRoomState(currentRoom, now) });
        }
        break;
      }

      case 'cancel_resign': {
        if (!currentRoom?.game) return;
        const crPlayer = currentRoom.players.get(clientId);
        if (!crPlayer?.seat) return;
        currentRoom.resignVotes.delete(crPlayer.seat);
        broadcastAll(currentRoom, { type: 'room_update', state: getRoomState(currentRoom, now) });
        break;
      }

      case 'get_bpgn': {
        if (!currentRoom?.game) return;
        const names = { whiteA: 'Unknown', blackA: 'Unknown', whiteB: 'Unknown', blackB: 'Unknown' };
        for (const p of currentRoom.players.values()) {
          if (p.seat === Seat.WhiteA) names.whiteA = p.name;
          if (p.seat === Seat.BlackA) names.blackA = p.name;
          if (p.seat === Seat.WhiteB) names.whiteB = p.name;
          if (p.seat === Seat.BlackB) names.blackB = p.name;
        }
        sendTo(ws, {
          type: 'bpgn',
          data: toBPGN(currentRoom.game.moveHistory, names, currentRoom.game.result, new Date(), { timeControl: currentRoom.timeControl, roomCode: currentRoom.code }),
        });
        break;
      }

      case 'get_analysis': {
        if (!currentRoom?.game) return;
        const aPlayers = { whiteA: 'Unknown', blackA: 'Unknown', whiteB: 'Unknown', blackB: 'Unknown' };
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

      case 'fill_bots': {
        if (!currentRoom || currentRoom.game) return;
        const botSeats = getAvailableSeats(currentRoom);
        let botNum = 1;
        for (const seat of botSeats) {
          const botId = `bot-${randomUUID()}`;
          currentRoom.players.set(botId, {
            id: botId, name: `Bot ${botNum}`, seat, ws: null, connected: true, isBot: true,
          });
          currentRoom.readyPlayers.add(botId);
          botNum++;
        }
        broadcastAll(currentRoom, { type: 'room_update', state: getRoomState(currentRoom, now) });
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
        broadcastAll(currentRoom, { type: 'room_update', state: getRoomState(currentRoom, now) });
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
        broadcastAll(currentRoom, { type: 'room_update', state: getRoomState(currentRoom, now) });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (currentRoom) {
      if (currentRoom.game && !currentRoom.game.result) {
        // During active game: mark as disconnected but keep seat
        const player = currentRoom.players.get(clientId);
        if (player) player.connected = false;
        checkTeamDisconnect(currentRoom);
      } else {
        // Pre/post-game: remove entirely
        currentRoom.players.delete(clientId);
        currentRoom.spectators.delete(clientId);
      }
      broadcastAll(currentRoom, { type: 'room_update', state: getRoomState(currentRoom, Date.now()) });
    }
  });
});

const port = process.env.PORT || 3000;
server.listen(port, '0.0.0.0', () => { console.log(`Bughouse server running on port ${port}`); });
