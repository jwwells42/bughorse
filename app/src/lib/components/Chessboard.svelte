<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { Chessground } from 'chessground';
  import type { Api } from 'chessground/dist/api.js';
  import type { Config } from 'chessground/dist/config.js';
  import type { Key, Color as CgColor, Dests, Role, Drop } from 'chessground/dist/types.js';
  import { PieceType } from 'bughouse-core';
  import { getPieceImage } from '$lib/game/piece-images.js';

  let {
    fen = 'start',
    orientation = 'white' as CgColor,
    turnColor = 'white' as CgColor,
    dests = new Map() as Dests,
    viewOnly = false,
    check = false,
    lastMove = undefined as Key[] | undefined,
    onmove = undefined as ((orig: Key, dest: Key) => boolean | void) | undefined,
    ondrop = undefined as ((role: Role, key: Key) => boolean | void) | undefined,
    validateDrop = undefined as ((drop: Drop) => boolean) | undefined,
    promotedSquares = [] as { sq: string; color: 'w' | 'b' }[],
    stateVersion = 0,
  } = $props();

  let boardEl: HTMLElement;
  let cg: Api | undefined;

  // Track the last FEN piece-placement we synced from the server, and whether
  // the user has a move in flight (sent to server, not yet confirmed).
  // This prevents snap-back when a partner-board update arrives carrying a
  // stale FEN for our board between the local move and server confirmation.
  let lastSyncedPieces = '';
  let moveInFlight = false;
  // Bridges the 1ms gap between chessground's drag-end (which moves the piece
  // in state.pieces) and the delayed `after` callback (which sets moveInFlight).
  // Without this, a WebSocket message arriving in that window would apply a
  // stale FEN and snap the piece back to its origin.
  let pendingLocalMove = false;

  onMount(() => {
    const config: Config = {
      fen,
      orientation,
      turnColor,
      check,
      lastMove,
      viewOnly,
      movable: {
        free: false,
        color: viewOnly ? undefined : orientation,
        dests,
        showDests: true,
        events: {
          after(orig: Key, dest: Key) {
            pendingLocalMove = false;
            if (onmove?.(orig, dest)) moveInFlight = true;
          },
          afterNewPiece(role: Role, key: Key) {
            pendingLocalMove = false;
            if (ondrop?.(role, key)) moveInFlight = true;
          },
        },
      },
      premovable: {
        enabled: true,
        showDests: true,
        castle: true,
        events: {
          unset() {
            // Force redraw when premove is cancelled so highlights clear immediately
            requestAnimationFrame(() => cg?.redrawAll());
          },
        },
      },
      predroppable: { enabled: true },
      draggable: { enabled: true, showGhost: true },
      animation: { enabled: true, duration: 150 },
      highlight: { lastMove: true, check: true },
    };

    cg = Chessground(boardEl, config);

    // After any pointer-up on the board:
    // 1. Detect if a move just happened (CG FEN differs from server FEN) and
    //    set pendingLocalMove to bridge the gap until the `after` callback fires.
    // 2. Flush any deferred FEN update from a drag that just ended.
    function onBoardPointerUp() {
      if (cg && cg.getFen() !== lastSyncedPieces) {
        pendingLocalMove = true;
      }
      if (hasPendingSync) setTimeout(() => applyBoardState(), 0);
    }
    boardEl.addEventListener('mouseup', onBoardPointerUp);
    boardEl.addEventListener('touchend', onBoardPointerUp);
  });

  onDestroy(() => {
    cg?.destroy();
  });

  /** Shared helper: update everything except piece positions */
  function syncNonFen() {
    cg?.set({
      orientation,
      turnColor,
      check,
      lastMove,
      viewOnly,
      movable: {
        free: false,
        color: viewOnly ? undefined : orientation,
        dests,
      },
    });
  }

  /** Try to execute a stored premove or predrop after the board has been updated. */
  function tryPlayPremove() {
    if (!cg || viewOnly) return;
    if (cg.state.premovable.current) {
      cg.playPremove();
    } else if (cg.state.predroppable.current) {
      cg.playPredrop(validateDrop ?? (() => true));
    }
  }

  /** Update the board when props change.
   *  - While a local move is in flight, skip stale FEN updates to prevent snap-back.
   *  - During a reserve drop (newPiece drag), defer the update until the drop completes
   *    so the drag isn't cancelled mid-flight. Regular piece holds (premove setup) are
   *    NOT deferred — the board should always reflect the latest state. */
  let hasPendingSync = false;

  function applyBoardState() {
    if (!cg) return;
    hasPendingSync = false;

    const incomingPieces = fen === 'start' ? 'start' : fen.split(' ')[0];

    if (pendingLocalMove || moveInFlight) {
      if (incomingPieces !== lastSyncedPieces) {
        pendingLocalMove = false;
        moveInFlight = false;
      } else {
        syncNonFen();
        return;
      }
    }

    lastSyncedPieces = incomingPieces;

    // During any active drag (regular or reserve), defer FEN/piece updates
    // so the held piece stays in the player's hand. Only update dests/turn
    // so the eventual move validates against current game state.
    if (cg.state.draggable.current) {
      hasPendingSync = true;
      syncNonFen();
      return;
    }

    cg.set({
      fen,
      orientation,
      turnColor,
      check,
      lastMove,
      viewOnly,
      animation: { enabled: false },
      movable: {
        free: false,
        color: viewOnly ? undefined : orientation,
        dests,
      },
    });
    requestAnimationFrame(() => cg?.set({ animation: { enabled: true, duration: 150 } }));
    tryPlayPremove();
  }

  $effect(() => {
    void stateVersion;
    applyBoardState();
  });

  /** Compute the CSS position for a promoted-piece marker on a given square */
  function squareStyle(sq: string, color: 'w' | 'b'): string {
    const file = sq.charCodeAt(0) - 97; // a=0 .. h=7
    const rank = parseInt(sq[1]) - 1;   // 1=0 .. 8=7
    const x = orientation === 'white' ? file : 7 - file;
    const y = orientation === 'white' ? 7 - rank : rank;
    const cgColor = color === 'w' ? 'white' as const : 'black' as const;
    const img = getPieceImage(cgColor, PieceType.Pawn);
    return `left: ${x * 12.5}%; top: ${y * 12.5}%; background-image: ${img};`;
  }

  /** Expose the chessground API for external use (e.g., drag drops) */
  export function getApi(): Api | undefined {
    return cg;
  }

  /** Cancel any pending premove/predrop (e.g., on game over) */
  export function cancelPremoves(): void {
    cg?.cancelPremove();
    cg?.cancelPredrop();
  }
</script>

<div class="board-wrap">
  <div class="cg-wrap" bind:this={boardEl}></div>
  {#each promotedSquares as p (p.sq)}
    <div class="promoted-marker" style={squareStyle(p.sq, p.color)}></div>
  {/each}
</div>

<style>
  .board-wrap {
    position: relative;
    width: 100%;
    aspect-ratio: 1;
    max-width: 500px;
  }
  .cg-wrap {
    width: 100%;
    height: 100%;
  }
  .promoted-marker {
    position: absolute;
    width: 4%;
    height: 4%;
    pointer-events: none;
    z-index: 3;
    background-size: contain;
    background-repeat: no-repeat;
    background-position: center;
    margin-left: 8.5%;
    margin-top: 8.5%;
    filter: drop-shadow(0 0 1px rgba(0, 0, 0, 0.7));
    opacity: 0.9;
  }
</style>
