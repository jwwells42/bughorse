import { WebSocketServer, type WebSocket } from 'ws';
import type { Server } from 'http';
import {
  createRoom, getRoom, addPlayer, addSpectator,
  removeConnection, takeSeat, leaveSeat, canStartGame, startGame,
  getRoomState, broadcast, broadcastAll, sendTo,
  type Room,
} from './rooms.js';
import {
  makeMove, checkTimeouts, getClockMs,
  Seat, BoardId, PieceType,
  seatBoard, seatColor,
  parseSquare, squareName,
  boardToFEN, legalMoves,
  type Move, type TimeControl,
  emptyReserve, toBPGN,
} from 'bughouse-core';
import { randomUUID } from 'crypto';

export function setupWebSocket(server: Server): void {
  const wss = new WebSocketServer({ server, path: '/ws' });

  // Check for timeouts every second
  setInterval(() => {
    const now = Date.now();
    for (const [, room] of (globalThis as any).__rooms || new Map()) {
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

  wss.on('connection', (ws: WebSocket) => {
    const clientId = randomUUID();
    let currentRoom: Room | null = null;

    ws.on('message', (raw: Buffer) => {
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      const now = Date.now();

      switch (msg.type) {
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

          currentRoom = room;

          // If 4 players already seated, join as spectator
          const seatedCount = [...room.players.values()].filter(p => p.seat !== null).length;
          if (room.players.size >= 10) {
            // Hard limit on connections
            sendTo(ws, { type: 'error', message: 'Room is full' });
            return;
          }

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

        case 'start_game': {
          if (!currentRoom) return;
          if (clientId !== currentRoom.hostId) {
            sendTo(ws, { type: 'error', message: 'Only the host can start the game' });
            return;
          }
          const game = startGame(currentRoom);
          if (!game) {
            sendTo(ws, { type: 'error', message: 'Need 4 players seated' });
            return;
          }
          broadcastAll(currentRoom, {
            type: 'game_started',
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

          const err = makeMove(currentRoom.game, player.seat, move, now);
          if (err) {
            sendTo(ws, { type: 'error', message: err });
            // Send full state to resync
            sendTo(ws, {
              type: 'room_update',
              state: getRoomState(currentRoom, now),
            });
            return;
          }

          // Broadcast updated state
          broadcastAll(currentRoom, {
            type: 'game_update',
            state: getRoomState(currentRoom, now),
          });

          // Check for game over
          if (currentRoom.game.result) {
            broadcastAll(currentRoom, {
              type: 'game_over',
              result: currentRoom.game.result,
              state: getRoomState(currentRoom, now),
            });
          }
          break;
        }

        case 'get_bpgn': {
          if (!currentRoom?.game) return;
          const players: Record<string, string> = {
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
            players as any,
            currentRoom.game.result,
            new Date(),
          );
          sendTo(ws, { type: 'bpgn', data: bpgn });
          break;
        }

        case 'rematch': {
          if (!currentRoom) return;
          if (clientId !== currentRoom.hostId) return;
          currentRoom.game = null;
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
        removeConnection(currentRoom, clientId);
        const now = Date.now();
        broadcastAll(currentRoom, {
          type: 'room_update',
          state: getRoomState(currentRoom, now),
        });
      }
    });
  });
}
