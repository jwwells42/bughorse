# Bughouse Chess

Online bughouse chess — 4-player team chess on two simultaneous boards. Create a room, share the code, friends join, play.

Bughouse: two teams of two. When you capture a piece, it goes to your partner's reserve. Your partner can drop it onto their board on any turn instead of making a normal move. First team to checkmate on either board wins.

## Quick Start

```bash
npm install            # install all workspace dependencies
```

### Development

```bash
cd app
npm run dev            # starts on http://localhost:5173
```

Open 4 browser tabs to test a full game.

### Production

```bash
cd packages/bughouse-core
npm run build          # compile game engine

cd ../../app
npm run build          # compile SvelteKit app
node server.js         # serves on http://0.0.0.0:3000
```

Set `PORT` environment variable to change the port.

### Tunneling (play with remote friends)

With [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/get-started/create-local-tunnel/):

```bash
cloudflared tunnel --url http://localhost:3000
```

This gives you a public HTTPS URL. WebSockets work through Cloudflare automatically.

## How It Works

- **Create a room**: Pick time per side (no increment — bughouse is played without), optionally set a password, get a room code (e.g. `KNIGHT42`)
- **Join**: Enter the room code
- **Pick seats**: Board A (White/Black) or Board B (White/Black). Teams are WhiteA+BlackB vs BlackA+WhiteB
- **Ready up**: All 4 seated players click Ready, game starts automatically
- **Play**: Make moves on your board. Captured pieces appear in your partner's reserve. Drag pieces from reserve onto the board to drop them.
- **Promote**: When a pawn reaches the last rank, pick queen, knight, rook, or bishop (knight promotions are common in bughouse)
- **Resign**: Requires your teammate to agree (or goes through immediately if they're disconnected)
- **Disconnect**: If an entire team disconnects, the other team wins after a 30-second countdown. Reconnection cancels the countdown.
- **Rematch**: After game ends, anyone can click "Back to Lobby" — everyone stays in the room, seats persist, swap if you want, ready up again
- **Spectate**: Join a room without taking a seat to watch. Seated players can vacate their seat to spectate.

## Project Structure

```
packages/
  bughouse-core/     Game engine — pure TypeScript, zero dependencies
                     Move validation, piece drops, reserves, clocks, check/checkmate

app/
  src/
    lib/components/  Svelte UI — Chessboard (chessground), BoardPanel, Reserve, Clock
    lib/server/      WebSocket handler + room state (dev mode)
    lib/game/        Bridge between bughouse-core types and chessground types
    routes/          Pages — lobby + game room
  server.js          Production server (Node.js, HTTP + WebSocket)
  vite.config.ts     Dev server with WebSocket plugin
```

## Tech Stack

- **SvelteKit** with adapter-node
- **Chessground** (Lichess board UI) for the chess boards
- **Custom bughouse engine** for game rules — no chess.js, no WASM
- **WebSockets** (`ws` library) for real-time multiplayer
- In-memory state, no database
