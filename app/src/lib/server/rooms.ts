import {
  createGame, makeMove, getClockMs, checkTimeouts,
  type BughouseGameState, type MoveRecord,
  Seat, BoardId, Color, PieceType,
  type Move, type TimeControl,
  boardToFEN, seatBoard, seatColor,
  emptyReserve, legalMoves,
  toBPGN,
} from 'bughouse-core';
import { squareName } from 'bughouse-core';

export interface Player {
  id: string;
  name: string;
  seat: Seat | null;
  ws: any; // WebSocket — null for bots
  connected: boolean;
  isBot?: boolean;
}

export interface Spectator {
  id: string;
  name: string;
  ws: any;
}

export interface MoveEntry {
  san: string;
  fen: string;
  lastMove: [string, string];
}

export interface Room {
  code: string;
  password: string | null;
  timeControl: TimeControl;
  players: Map<string, Player>;
  spectators: Map<string, Spectator>;
  game: BughouseGameState | null;
  hostId: string;
  createdAt: number;
  readyPlayers: Set<string>;
  resignVotes: Set<Seat>;
  disconnectTimer: ReturnType<typeof setTimeout> | null;
  disconnectDeadline: number | null;
  disconnectTeam: 'team1' | 'team2' | null;
  botTimer: ReturnType<typeof setTimeout> | null;
  movesFenA: MoveEntry[];
  movesFenB: MoveEntry[];
}

const rooms = new Map<string, Room>();

// Clean up stale rooms every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    // Remove rooms older than 2 hours with no connections
    if (room.players.size === 0 && room.spectators.size === 0 && now - room.createdAt > 2 * 60 * 60 * 1000) {
      rooms.delete(code);
    }
  }
}, 5 * 60 * 1000);

function generateCode(): string {
  const words = [
    'KNIGHT', 'BISHOP', 'CASTLE', 'QUEEN', 'KING', 'PAWN', 'ROOK',
    'CHECK', 'MATE', 'FORK', 'PIN', 'TEMPO', 'GAMBIT', 'BLITZ',
  ];
  const word = words[Math.floor(Math.random() * words.length)];
  const num = Math.floor(Math.random() * 90) + 10;
  const code = `${word}${num}`;
  if (rooms.has(code)) return generateCode();
  return code;
}

export function createRoom(hostId: string, timeControl: TimeControl, password: string | null): Room {
  const code = generateCode();
  const room: Room = {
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

export function getRoom(code: string): Room | undefined {
  return rooms.get(code);
}

export function allRooms(): IterableIterator<Room> {
  return rooms.values();
}

export function deleteRoom(code: string): void {
  rooms.delete(code);
}

export function addPlayer(room: Room, id: string, name: string, ws: any): Player {
  const player: Player = { id, name, seat: null, ws, connected: true };
  room.players.set(id, player);
  return player;
}

export function addSpectator(room: Room, id: string, name: string, ws: any): Spectator {
  const spectator: Spectator = { id, name, ws };
  room.spectators.set(id, spectator);
  return spectator;
}

export function removeConnection(room: Room, id: string): void {
  room.players.delete(id);
  room.spectators.delete(id);
}

export function getAvailableSeats(room: Room): Seat[] {
  const taken = new Set<Seat>();
  for (const p of room.players.values()) {
    if (p.seat) taken.add(p.seat);
  }
  return [Seat.WhiteA, Seat.BlackA, Seat.WhiteB, Seat.BlackB].filter(s => !taken.has(s));
}

export function takeSeat(room: Room, playerId: string, seat: Seat): boolean {
  const player = room.players.get(playerId);
  if (!player) return false;

  // Check seat isn't taken
  for (const p of room.players.values()) {
    if (p.id !== playerId && p.seat === seat) return false;
  }

  player.seat = seat;
  room.readyPlayers.clear();
  return true;
}

export function leaveSeat(room: Room, playerId: string): void {
  const player = room.players.get(playerId);
  if (player) player.seat = null;
  room.readyPlayers.clear();
}

export function setReady(room: Room, playerId: string): void {
  room.readyPlayers.add(playerId);
}

export function setUnready(room: Room, playerId: string): void {
  room.readyPlayers.delete(playerId);
}

export function allSeatedReady(room: Room): boolean {
  if (getAvailableSeats(room).length > 0) return false;
  for (const p of room.players.values()) {
    if (p.seat && !room.readyPlayers.has(p.id)) return false;
  }
  return true;
}

export function canStartGame(room: Room): boolean {
  const seated = [...room.players.values()].filter(p => p.seat !== null);
  return seated.length === 4;
}

export function startGame(room: Room): BughouseGameState | null {
  if (!canStartGame(room)) return null;
  room.game = createGame(room.timeControl);
  room.movesFenA = [];
  room.movesFenB = [];
  clearResignState(room);
  return room.game;
}

export function recordMoveFen(room: Room, boardId: BoardId, san: string, move: Move): void {
  const fen = boardToFEN(room.game!.boards[boardId]);
  let lastMove: [string, string];
  if (move.kind === 'drop') {
    const to = squareName(move.to);
    lastMove = [to, to];
  } else {
    lastMove = [squareName(move.from), squareName(move.to)];
  }
  const entry: MoveEntry = { san, fen, lastMove };
  if (boardId === BoardId.A) {
    room.movesFenA.push(entry);
  } else {
    room.movesFenB.push(entry);
  }
}

export function markDisconnected(room: Room, playerId: string): void {
  const player = room.players.get(playerId);
  if (player) player.connected = false;
}

export function clearResignState(room: Room): void {
  room.resignVotes.clear();
  if (room.disconnectTimer) {
    clearTimeout(room.disconnectTimer);
    room.disconnectTimer = null;
  }
  room.disconnectDeadline = null;
  room.disconnectTeam = null;
}

/** Build the full room state to send to clients */
export function getRoomState(room: Room, nowMs: number) {
  const players: Record<string, { name: string; seat: Seat | null; isBot?: boolean }> = {};
  for (const [id, p] of room.players) {
    players[id] = { name: p.name, seat: p.seat, ...(p.isBot ? { isBot: true } : {}) };
  }

  const spectators: string[] = [];
  for (const s of room.spectators.values()) {
    spectators.push(s.name);
  }

  let gameState = null;
  if (room.game) {
    const disconnected: Seat[] = [];
    for (const p of room.players.values()) {
      if (p.seat && !p.connected) disconnected.push(p.seat);
    }

    const promotedA: { sq: string; color: 'w' | 'b' }[] = [];
    const promotedB: { sq: string; color: 'w' | 'b' }[] = [];
    for (let i = 0; i < 64; i++) {
      const pa = room.game.boards[BoardId.A].squares[i];
      if (pa?.promoted) promotedA.push({ sq: squareName(i), color: pa.color as 'w' | 'b' });
      const pb = room.game.boards[BoardId.B].squares[i];
      if (pb?.promoted) promotedB.push({ sq: squareName(i), color: pb.color as 'w' | 'b' });
    }

    gameState = {
      fenA: boardToFEN(room.game.boards[BoardId.A]),
      fenB: boardToFEN(room.game.boards[BoardId.B]),
      reserves: {
        A: { w: room.game.reserves[BoardId.A][Color.White], b: room.game.reserves[BoardId.A][Color.Black] },
        B: { w: room.game.reserves[BoardId.B][Color.White], b: room.game.reserves[BoardId.B][Color.Black] },
      },
      clocks: {
        [Seat.WhiteA]: getClockMs(room.game, Seat.WhiteA, nowMs),
        [Seat.BlackA]: getClockMs(room.game, Seat.BlackA, nowMs),
        [Seat.WhiteB]: getClockMs(room.game, Seat.WhiteB, nowMs),
        [Seat.BlackB]: getClockMs(room.game, Seat.BlackB, nowMs),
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
        ? { team: room.disconnectTeam!, deadline: room.disconnectDeadline }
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

/** Broadcast a message to all connections in a room */
export function broadcast(room: Room, message: any, excludeId?: string): void {
  const data = JSON.stringify(message);
  for (const p of room.players.values()) {
    if (p.id !== excludeId && p.ws) {
      try { p.ws.send(data); } catch {}
    }
  }
  for (const s of room.spectators.values()) {
    if (s.id !== excludeId) {
      try { s.ws.send(data); } catch {}
    }
  }
}

export function broadcastAll(room: Room, message: any): void {
  broadcast(room, message);
}

export function sendTo(ws: any, message: any): void {
  try { ws.send(JSON.stringify(message)); } catch {}
}
