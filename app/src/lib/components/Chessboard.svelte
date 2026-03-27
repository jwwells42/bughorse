<script lang="ts">
  import { onMount, onDestroy, untrack } from 'svelte';
  import { Chessground } from 'chessground';
  import { read as fenRead } from 'chessground/fen';
  import type { Api } from 'chessground/dist/api.js';
  import type { Config } from 'chessground/dist/config.js';
  import type { Key, Color as CgColor, Dests, Role, Drop, Piece, PiecesDiff } from 'chessground/dist/types.js';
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

  // FEN piece-placement from the last full cg.set({ fen }) call.
  let lastAppliedPieces = '';

  // When a local move/drop is in flight (CG has applied it but the server
  // hasn't confirmed yet), this holds the FEN pieces from BEFORE the local
  // move. Used to skip stale server echoes that still carry the old FEN.
  let moveInFlightFromPieces: string | null = null;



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
            onmove?.(orig, dest);
          },
          afterNewPiece(role: Role, key: Key) {
            ondrop?.(role, key);
          },
        },
      },
      premovable: {
        enabled: true,
        showDests: true,
        castle: true,
        events: {
          unset() {
            requestAnimationFrame(() => cg?.state.dom.redraw());
          },
        },
      },
      predroppable: { enabled: true },
      draggable: { enabled: true, showGhost: true },
      animation: { enabled: true, duration: 150 },
      highlight: { lastMove: true, check: true },
    };

    cg = Chessground(boardEl, config);

    // Pointer-up on the board fires BEFORE chessground's document-level
    // drag.end(). We use this to:
    // 1. Detect whether a drag resulted in a real move (for moveInFlight)
    // 2. Preserve premoves/predrops across click-select interactions
    //    (drag.end unconditionally calls unsetPremove/unsetPredrop)
    function onBoardPointerUp() {
      if (!cg) return;
      const cur = cg.state.draggable.current;
      if (!cur) return;

      const preDragFen = cg.getFen();
      // Save premove/predrop before drag.end clears them
      const savedPremove = cg.state.premovable.current
        ? [...cg.state.premovable.current] as [Key, Key]
        : null;
      const savedPredrop = cg.state.predroppable.current
        ? { ...cg.state.predroppable.current }
        : null;

      if (cur.newPiece) {
        // Reserve drag: drag.end → dropNewPiece → afterNewPiece(1ms).
        // Wait for all of that to settle before checking.
        setTimeout(() => {
          if (!cg) return;
          if (cg.getFen() !== preDragFen) {
            moveInFlightFromPieces = preDragFen;
          } else {
            restorePremoves(savedPremove, savedPredrop);
          }
        }, 3);
      } else {
        // Regular drag: drag.end → userMove synchronously.
        // setTimeout(0) runs after drag.end completes.
        setTimeout(() => {
          if (!cg) return;
          if (cg.getFen() !== preDragFen) {
            moveInFlightFromPieces = preDragFen;
          } else {
            restorePremoves(savedPremove, savedPredrop);
          }
        }, 0);
      }
    }

    /** Restore premove/predrop if drag.end cleared them without making a move.
     *  Only restores if the user didn't set any new premove or predrop — if
     *  either was set, the user's action was intentional (e.g. replacing a
     *  premove with a predrop) and we must not undo it. */
    function restorePremoves(
      savedPremove: [Key, Key] | null,
      savedPredrop: { role: Role; key: Key } | null,
    ) {
      if (!cg) return;
      // If the user set any new premove/predrop, don't interfere
      if (cg.state.premovable.current || cg.state.predroppable.current) return;
      if (savedPremove) {
        cg.state.premovable.current = savedPremove;
        cg.state.dom.redraw();
      } else if (savedPredrop) {
        cg.state.predroppable.current = savedPredrop;
        cg.state.dom.redraw();
      }
    }

    boardEl.addEventListener('mouseup', onBoardPointerUp);
    boardEl.addEventListener('touchend', onBoardPointerUp);
  });

  onDestroy(() => {
    cg?.destroy();
  });

  /** Shared config object for metadata-only updates (no fen/pieces). */
  function metadataConfig() {
    return {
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
    } as const;
  }

  /** Compute a PiecesDiff between current board state and a new FEN.
   *  Skips 'a0' (the virtual square for reserve drag pieces) so the
   *  dragged piece survives the update. */
  function computePiecesDiff(current: Map<Key, Piece>, newFen: string): PiecesDiff {
    const target = fenRead(newFen === 'start' ? 'start' : newFen);
    const diff: PiecesDiff = new Map();
    for (const [k] of current) {
      if (k === 'a0' as Key) continue;
      if (!target.has(k)) diff.set(k, undefined);
    }
    for (const [k, p] of target) {
      const cur = current.get(k);
      if (!cur || cur.role !== p.role || cur.color !== p.color) diff.set(k, p);
    }
    return diff;
  }

  /** Try to execute a stored premove or predrop after the board has been
   *  updated. If execution succeeds and changes pieces, mark the pre-execution
   *  FEN as in-flight so subsequent server echoes are blocked. */
  function tryPlayPremove() {
    if (!cg || viewOnly) return;
    // Defensive: only attempt premove execution when it's our turn.
    // playPremove()/playPredrop() call unsetPremove/unsetPredrop unconditionally
    // BEFORE checking canMove — so calling them at the wrong time destroys the
    // stored premove for nothing.
    if (cg.state.turnColor !== orientation) return;
    if (cg.state.premovable.current) {
      const pre = cg.getFen();
      if (cg.playPremove() && cg.getFen() !== pre) {
        moveInFlightFromPieces = pre;
      }
    } else if (cg.state.predroppable.current) {
      const pre = cg.getFen();
      if (cg.playPredrop(validateDrop ?? (() => true)) && cg.getFen() !== pre) {
        moveInFlightFromPieces = pre;
      }
    }
  }

  /** Main sync function — called when stateVersion changes.
   *
   *  Three gates control how the update is applied:
   *
   *  Gate 1 (move in flight): If a local move has been applied but
   *    the server is still echoing the pre-move FEN, skip the update.
   *    Checked FIRST so partner-board updates don't undo a premove.
   *
   *  Gate 2 (active drag): Update pieces in-place so the held piece
   *    stays in the player's hand. Reserve drags preserve the 'a0'
   *    virtual piece; regular drags avoid replacing the pieces Map.
   *
   *  Gate 3 (no-op): If the incoming FEN pieces match what's already
   *    applied, just sync metadata (dests, turn, check, etc.). */
  function applyBoardState() {
    if (!cg) return;

    const incomingPieces = fen === 'start' ? 'start' : fen.split(' ')[0];

    // Gate 1: Move in flight — skip stale server echoes.
    // Checked before the drag gate so a locally-played premove isn't
    // undone by a partner-board update that still carries the old FEN.
    if (moveInFlightFromPieces !== null && incomingPieces === moveInFlightFromPieces) {
      cg.set(metadataConfig());
      return;
    }
    moveInFlightFromPieces = null;

    // Gate 2: Active drag — update pieces in-place so the held piece
    // stays in the player's hand. For reserve drags this preserves the
    // virtual 'a0' square; for regular drags it avoids replacing the
    // pieces Map which can cancel the drag in practice.
    const drag = cg.state.draggable.current;
    if (drag) {
      const piecesChanged = incomingPieces !== lastAppliedPieces;
      const diff = computePiecesDiff(cg.state.pieces, fen);
      for (const [k, p] of diff) {
        if (p) cg.state.pieces.set(k, p);
        else cg.state.pieces.delete(k);
      }
      cg.set(metadataConfig());
      lastAppliedPieces = incomingPieces;
      if (piecesChanged) tryPlayPremove();
      return;
    }

    // Gate 3: No-op — pieces unchanged, sync metadata only
    if (incomingPieces === lastAppliedPieces) {
      cg.set(metadataConfig());
      return;
    }

    // Full update: replace pieces and sync everything.
    // Animation is disabled so pieces snap to new positions instantly.
    lastAppliedPieces = incomingPieces;
    cg.set({
      fen,
      ...metadataConfig(),
      animation: { enabled: false },
    });
    requestAnimationFrame(() => cg?.set({ animation: { enabled: true, duration: 150 } }));
    tryPlayPremove();
  }

  // Only trigger on stateVersion changes. untrack() prevents fen, dests,
  // turnColor, etc. from becoming reactive dependencies of this effect.
  $effect(() => {
    void stateVersion;
    untrack(() => applyBoardState());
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

  /** Force the board to re-sync with the server FEN on next effect.
   *  Used after local actions that leave CG in a diverged state
   *  (cancelled promotion, rejected drop) where stateVersion++ alone
   *  would be blocked by the snap-back guard. */
  export function forceSync(): void {
    moveInFlightFromPieces = null;
    lastAppliedPieces = '';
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
