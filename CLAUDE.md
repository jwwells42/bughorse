# CLAUDE.md

## Project Overview

Room-based online bughouse chess (4-player team chess, 2v2, two simultaneous boards). Players create a room, share a code, friends join, pick seats, ready up, and play. Captured pieces pass to your partner's reserve for placement on their board.

Built for small scale (dozens of concurrent users). No database — all state is in-memory, rooms are ephemeral.

## Architecture

```
packages/
  bughouse-core/       Pure TS game engine (rules, move validation, reserves, clocks)
app/
  src/
    lib/
      server/          WebSocket handler + room management (dev mode)
      components/      Svelte components (Chessboard, BoardPanel, Reserve, Clock, promotion picker)
      game/            Client-side bridge (type conversion, legal dests, drop validation, piece images, sample game)
    routes/
      +page.svelte     Lobby (create/join room, sample game, BPGN import)
      room/+page.svelte  Game room (seat selection, boards, clocks, resign)
      analysis/+page.svelte  Post-game analysis (replay, flip, keyboard nav)
  server.js            Production server (standalone Node, inlined room logic)
  vite.config.ts       Dev server with WebSocket plugin
```

### Key design decisions

- **Chessground** is used directly (not via Svelte wrapper packages). Initialize via `onMount`, update via `cg.set()`.
- **bughouse-core** is a zero-dependency pure TypeScript library. It can be used independently of this app.
- **Dev vs production WebSocket**: In dev, a Vite plugin attaches a WebSocketServer to Vite's HTTP server. In production, `server.js` creates its own HTTP+WS server. These must stay in sync — `server.js` inlines all room/game logic rather than importing the TS source.
- **Svelte 5 runes mode**: Uses `$state`, `$derived`, `$effect`, `$props`, `{#snippet}`/`{@render}`.
- **No database**: Rooms live in a `Map` in memory. Games are short-lived. State loss on restart is acceptable.

### Team structure

- Team 1: WhiteA + BlackB
- Team 2: BlackA + WhiteB
- `partnerSeat()`: WhiteA<->BlackB, BlackA<->WhiteB

### Board sync and drops

- **`stateVersion` counter**: The Chessboard `$effect` ONLY fires when `stateVersion` changes (all other prop reads are `untrack()`ed). Every consumer must pass a changing `stateVersion` — the room page increments it on each WS message, the analysis page passes `moveIndex`. If you change how the board syncs, verify both pages still work.
- **Client-side drop validation**: `handleDrop` validates drops against `computeDropDests` (from `bridge.ts`) before sending to the server. Illegal drops (e.g. pawn on 1st/8th rank) increment `stateVersion` to reset the board and are never sent.
- **`dragNewPiece` without `force`**: Reserve drags call `cg.dragNewPiece(piece, event)` without the `force` flag, so chessground applies its own basic validation (empty square, correct turn) before the app-level validation runs.
- **Promotion picker**: When a pawn reaches the last rank, the move is held in `pendingPromotion` state and a picker overlay appears. The player chooses queen/knight/rook/bishop, then the move is sent. Cancelling the picker increments `stateVersion` to reset the board.

### Analysis page

- **Data source**: Reads `AnalysisData` from sessionStorage (set by room page after game ends) or parses BPGN on the fly via `?sample` query param.
- **BPGN import**: `importBPGN()` in bughouse-core parses both our export format (`1A.`/`1A...`) and FICS format (lowercase `1a.`/`1b.` for black, multiple headers per line). The lobby has an Import BPGN panel and a Sample Game link (`/analysis?sample`).
- **Keyboard navigation**: Left/Right = step, Up/Home = start, Down/End = end, F = flip boards.
- **Board orientation**: Board A white-on-bottom (left), Board B black-on-bottom (right) by default. Flip reverses both.

### Room lifecycle

- Rooms are in-memory `Map` entries, created on demand.
- Empty rooms (zero players, zero spectators) are cleaned up after 2 hours by a periodic sweep every 5 minutes.
- During an active game, disconnected players keep their seat for 30 seconds. If an entire team disconnects, the other team wins by abandonment after the countdown.
- After a game ends, "Back to Lobby" keeps everyone in the same room with seats preserved for rematches. Disconnected players are removed at that point.

### Time control

Bughouse is played without increment. The lobby only offers time-per-side. The `TimeControl` type still has `incrementMs` but it's always 0.

## Code Quality Standards

**These rules are non-negotiable for all agents working on this codebase:**

- **Fix root causes, not symptoms.** Never use `// @ts-ignore`, `// @ts-expect-error`, `as any` casts, `eslint-disable` comments, or similar suppression mechanisms to silence errors. If the type system complains, fix the types or the code.
- **Write clean, readable code.** No single-letter variable names (except conventional loop indices). No deeply nested ternaries. Prefer clarity over cleverness.
- **Keep `server.js` in sync with the dev server.** When modifying `ws-handler.ts` or `rooms.ts`, the same changes must be reflected in `server.js`. These are two implementations of the same protocol — they must match.
- **No dead code.** Don't comment out code "for later". Don't leave unused imports, variables, or functions. If it's not used, delete it.
- **Minimize dependencies.** Don't add packages for things that are a few lines of code. The bughouse engine has zero dependencies by design.
- **Never cause layout shifts during gameplay.** The board position on screen must never move, jump, or resize due to UI changes (game result banners, move lists growing, disconnect warnings, etc.). Use overlays (`position: fixed`) for popups, fixed-height containers for dynamic content, and never insert elements above or beside the board that would push it. Layout instability during a timed game is a dealbreaker.
- **The board must always reflect the real-time game state.** No user interaction — clicking, dragging, holding a piece, setting a premove, dragging a reserve piece — should ever delay or block the board from updating with new moves. The player needs to see what's happening on the board at all times. If a piece is in the player's hand, it stays in their hand while the rest of the board updates underneath. This is as fundamental as layout stability.
- **Shared components must work on all pages.** When changing `Chessboard.svelte`, `BoardPanel.svelte`, `MoveList.svelte`, or other shared components, verify the change works on both the room page (`room/+page.svelte`) and the analysis page (`analysis/+page.svelte`). These pages use the same components with different data flows. Visual styling (fonts, scrollbars, spacing) should also match between them.

## Building & Running

```bash
# Dev mode
cd app && npm run dev

# Production
cd packages/bughouse-core && npm run build   # compile TS -> dist/
cd app && npm run build                       # compile SvelteKit -> build/
node server.js                                # serves on PORT (default 3000)
```

## Testing

```bash
cd packages/bughouse-core && npm test    # unit tests for game engine
```

Manual testing: open 4 browser tabs, create a room, join with the others, take seats, ready up, play.

## License

AGPL-3.0. The lobby footer links to the source repo per section 13 (network interaction requires offering source access).
