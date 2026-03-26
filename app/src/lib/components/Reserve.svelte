<script lang="ts">
  import { PieceType, type Reserve } from 'bughouse-core';
  import type { Color as CgColor } from 'chessground/dist/types.js';
  import { getPieceImage } from '$lib/game/piece-images.js';

  let {
    reserve,
    color,
    interactive = false,
    compact = false,
    ondragstart = undefined as ((pieceType: PieceType, event: Event) => void) | undefined,
  } = $props<{
    reserve: Reserve;
    color: CgColor;
    interactive?: boolean;
    compact?: boolean;
    ondragstart?: (pieceType: PieceType, event: Event) => void;
  }>();

  const DISPLAY_ORDER = [
    PieceType.Queen,
    PieceType.Rook,
    PieceType.Bishop,
    PieceType.Knight,
    PieceType.Pawn,
  ];

  function handleDragStart(pt: PieceType, event: MouseEvent | TouchEvent) {
    if (!interactive || reserve[pt] <= 0) return;
    event.preventDefault();
    ondragstart?.(pt, event);
  }
</script>

<div class="reserve" class:compact>
  {#each DISPLAY_ORDER as pt}
    <button
      class="reserve-piece"
      class:available={reserve[pt] > 0}
      class:interactive
      disabled={!interactive || reserve[pt] <= 0}
      onmousedown={(e) => handleDragStart(pt, e)}
      ontouchstart={(e) => handleDragStart(pt, e)}
    >
      <div
        class="piece-icon"
        style:background-image={getPieceImage(color, pt)}
      ></div>
      <span class="count">{reserve[pt]}</span>
    </button>
  {/each}
</div>

<style>
  .reserve {
    display: flex;
    gap: 4px;
    padding: 6px;
    border-radius: 6px;
    background: var(--reserve-bg, #2a2a2a);
  }

  .reserve-piece {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px;
    border: none;
    background: transparent;
    border-radius: 4px;
    cursor: default;
    opacity: 0.3;
    line-height: 1;
    color: inherit;
  }

  .reserve-piece.available {
    opacity: 1;
  }

  .reserve-piece.interactive.available {
    cursor: grab;
  }

  .reserve-piece.interactive.available:hover {
    background: rgba(255, 255, 255, 0.1);
  }

  .piece-icon {
    width: 32px;
    height: 32px;
    background-size: contain;
    background-repeat: no-repeat;
    background-position: center;
  }

  .count {
    font-size: 0.75rem;
    font-weight: bold;
    min-width: 1em;
    color: var(--count-color, #aaa);
  }

  .reserve.compact {
    gap: 1px;
    padding: 3px;
  }

  .reserve.compact .reserve-piece {
    padding: 1px;
  }

  .reserve.compact .piece-icon {
    width: 18px;
    height: 18px;
  }

  .reserve.compact .count {
    font-size: 0.6rem;
  }
</style>
