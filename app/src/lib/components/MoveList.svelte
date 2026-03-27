<script lang="ts">
  import { tick } from 'svelte';

  type MoveEntry = { san: string; fen: string; lastMove: [string, string] };
  type MovePair = {
    num: number;
    white?: { san: string; index: number };
    black?: { san: string; index: number };
  };

  let {
    moves = [] as MoveEntry[],
    activeIndex = null as number | null,
    onselect = undefined as ((index: number | null) => void) | undefined,
    compact = false,
    boardLabel = '',
  } = $props<{
    moves?: MoveEntry[];
    activeIndex?: number | null;
    onselect?: (index: number | null) => void;
    compact?: boolean;
    boardLabel?: string;
  }>();

  let scrollEl: HTMLElement;

  // Build white/black move pairs from the flat move list
  // Moves alternate: index 0 = white's 1st, index 1 = black's 1st, etc.
  let pairs = $derived.by((): MovePair[] => {
    const result: MovePair[] = [];
    let moveNum = 1;
    let i = 0;
    while (i < moves.length) {
      const pair: MovePair = { num: moveNum };
      // Even indices are white, odd are black
      if (i % 2 === 0) {
        pair.white = { san: moves[i].san, index: i };
        i++;
        if (i < moves.length) {
          pair.black = { san: moves[i].san, index: i };
          i++;
        }
      } else {
        // Game started with black to move (rare)
        pair.black = { san: moves[i].san, index: i };
        i++;
      }
      result.push(pair);
      moveNum++;
    }
    return result;
  });

  let isLive = $derived(activeIndex === null);

  // Auto-scroll to bottom when live and new moves arrive
  $effect(() => {
    if (isLive && moves.length > 0 && scrollEl) {
      tick().then(() => {
        if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;
      });
    }
  });

  // Scroll active move into view when navigating
  $effect(() => {
    if (activeIndex !== null && scrollEl) {
      tick().then(() => {
        const el = scrollEl?.querySelector('.move-san.active');
        if (el) el.scrollIntoView({ block: 'nearest' });
      });
    }
  });

  function handleKeydown(e: KeyboardEvent) {
    if (!onselect) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      if (activeIndex === null) {
        // Enter wayback at the last move
        if (moves.length > 1) onselect(moves.length - 2);
      } else if (activeIndex > 0) {
        onselect(activeIndex - 1);
      }
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (activeIndex !== null) {
        if (activeIndex < moves.length - 1) {
          onselect(activeIndex + 1);
        } else {
          onselect(null); // Back to live
        }
      }
    } else if (e.key === 'Home') {
      e.preventDefault();
      if (moves.length > 0) onselect(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onselect(null);
    }
  }

  function select(index: number) {
    onselect?.(index);
  }

  function goLive() {
    onselect?.(null);
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex a11y_no_static_element_interactions -->
<div
  class="move-list"
  class:compact
  tabindex="0"
  role="listbox"
  aria-label="{boardLabel} moves"
  onkeydown={handleKeydown}
>
  {#if boardLabel}
    <div class="move-list-header">
      <span class="board-label">{boardLabel}</span>
      {#if !isLive}
        <button class="live-btn" onclick={goLive}>Live</button>
      {/if}
    </div>
  {/if}
  <div class="moves-scroll" bind:this={scrollEl}>
    {#each pairs as pair (pair.num)}
      <div class="move-row">
        <span class="move-num">{pair.num}.</span>
        {#if pair.white}
          <button
            class="move-san"
            class:active={activeIndex === pair.white.index}
            onclick={() => select(pair.white!.index)}
          >{pair.white.san}</button>
        {:else}
          <span class="move-san placeholder">...</span>
        {/if}
        {#if pair.black}
          <button
            class="move-san"
            class:active={activeIndex === pair.black.index}
            onclick={() => select(pair.black!.index)}
          >{pair.black.san}</button>
        {/if}
      </div>
    {/each}
    {#if moves.length === 0}
      <div class="empty">No moves yet</div>
    {/if}
  </div>
</div>

<style>
  .move-list {
    background: var(--surface, #1a1a2e);
    border-radius: 12px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    min-width: 0;
    outline: none;
  }

  .move-list:focus-visible {
    box-shadow: 0 0 0 2px var(--accent, #e94560);
  }

  .move-list-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 2px 4px 4px;
  }

  .board-label {
    font-size: 0.95rem;
    color: var(--text-muted);
    font-weight: 600;
  }

  .live-btn {
    font-size: 0.65rem;
    padding: 1px 6px;
    border: 1px solid var(--accent, #e94560);
    border-radius: 3px;
    background: rgba(233, 69, 96, 0.15);
    color: var(--accent, #e94560);
    cursor: pointer;
    font-weight: 600;
  }

  .moves-scroll {
    height: 300px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 1px;
    scrollbar-width: thin;
    scrollbar-color: var(--surface-2, #2a2a4a) transparent;
  }

  .moves-scroll::-webkit-scrollbar {
    width: 6px;
  }

  .moves-scroll::-webkit-scrollbar-track {
    background: transparent;
  }

  .moves-scroll::-webkit-scrollbar-thumb {
    background: var(--surface-2, #2a2a4a);
    border-radius: 3px;
  }

  .moves-scroll::-webkit-scrollbar-thumb:hover {
    background: var(--text-muted, #888);
  }

  .move-row {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 0 2px;
  }

  .move-num {
    color: var(--text-muted);
    width: 24px;
    font-size: 0.8rem;
    text-align: right;
    flex-shrink: 0;
  }

  .move-san {
    font-weight: 600;
    font-size: 0.85rem;
    flex: 1;
    padding: 2px 4px;
    border: none;
    border-radius: 3px;
    background: transparent;
    color: var(--text, #eee);
    cursor: pointer;
    text-align: left;
    transition: background 0.1s;
    line-height: 1.4;
  }

  .move-san:hover {
    background: var(--surface-2, #2a2a4a);
  }

  .move-san.active {
    background: rgba(233, 69, 96, 0.25);
  }

  .move-san.placeholder {
    color: var(--text-muted);
    cursor: default;
    font-weight: normal;
  }

  .empty {
    color: var(--text-muted);
    font-size: 0.7rem;
    text-align: center;
    padding: 8px 0;
  }

  /* Compact mode for partner board */
  .move-list.compact .moves-scroll {
    height: 120px;
  }

  .move-list.compact .move-san {
    font-size: 0.65rem;
  }

  .move-list.compact .move-num {
    font-size: 0.6rem;
    width: 18px;
  }
</style>
