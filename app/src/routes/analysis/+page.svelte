<script lang="ts">
  import { onMount } from 'svelte';
  import { browser } from '$app/environment';
  import BoardPanel from '$lib/components/BoardPanel.svelte';
  import {
    createGame, makeMove,
    Seat, BoardId, Color, PieceType,
    boardToFEN, seatBoard, seatColor,
    emptyReserve, squareName,
    type BughouseGameState, type MoveRecord, type TimeControl, type Reserve, type GameResult,
  } from 'bughouse-core';
  import type { Dests, Key } from 'chessground/dist/types.js';

  const EMPTY_RESERVE: Reserve = Object.freeze(emptyReserve()) as Reserve;
  const EMPTY_DESTS: Dests = new Map();

  interface AnalysisData {
    moves: MoveRecord[];
    players: { whiteA: string; blackA: string; whiteB: string; blackB: string };
    result: GameResult | null;
    timeControl: TimeControl;
  }

  interface Position {
    fenA: string;
    fenB: string;
    reserveAW: Reserve;
    reserveAB: Reserve;
    reserveBW: Reserve;
    reserveBB: Reserve;
    lastMoveA: Key[] | undefined;
    lastMoveB: Key[] | undefined;
    clocks: Record<string, number>;
  }

  interface MoveEntry {
    san: string;
    globalIndex: number; // index into positions array (globalIndex + 1)
  }

  interface MovePair {
    num: number;
    white?: MoveEntry;
    black?: MoveEntry;
  }

  let loaded = $state(false);
  let data = $state<AnalysisData | null>(null);
  let moveIndex = $state(0); // index into positions array
  let positions = $state<Position[]>([]);

  onMount(() => {
    if (!browser) { loaded = true; return; }
    const raw = sessionStorage.getItem('analysisData');
    if (!raw) { loaded = true; return; }
    const parsed = JSON.parse(raw) as AnalysisData;
    data = parsed;

    const game = createGame(parsed.timeControl);
    const positionList: Position[] = [];

    const clocks: Record<string, number> = {
      [Seat.WhiteA]: parsed.timeControl.initialMs,
      [Seat.BlackA]: parsed.timeControl.initialMs,
      [Seat.WhiteB]: parsed.timeControl.initialMs,
      [Seat.BlackB]: parsed.timeControl.initialMs,
    };

    positionList.push(snapshotPosition(game, undefined, undefined, clocks));

    for (const record of parsed.moves) {
      makeMove(game, record.seat, record.move, record.timestampMs);
      clocks[record.seat] = record.clockRemainingMs;
      const lastA = record.boardId === BoardId.A
        ? moveToKeys(record.move)
        : positionList[positionList.length - 1].lastMoveA;
      const lastB = record.boardId === BoardId.B
        ? moveToKeys(record.move)
        : positionList[positionList.length - 1].lastMoveB;
      positionList.push(snapshotPosition(game, lastA, lastB, clocks));
    }

    positions = positionList;
    moveIndex = positionList.length - 1;
    loaded = true;
  });

  function snapshotPosition(
    game: BughouseGameState,
    lastMoveA: Key[] | undefined,
    lastMoveB: Key[] | undefined,
    clocks: Record<string, number>,
  ): Position {
    return {
      fenA: boardToFEN(game.boards[BoardId.A]),
      fenB: boardToFEN(game.boards[BoardId.B]),
      reserveAW: { ...game.reserves[BoardId.A][Color.White] },
      reserveAB: { ...game.reserves[BoardId.A][Color.Black] },
      reserveBW: { ...game.reserves[BoardId.B][Color.White] },
      reserveBB: { ...game.reserves[BoardId.B][Color.Black] },
      lastMoveA,
      lastMoveB,
      clocks: { ...clocks },
    };
  }

  function moveToKeys(move: MoveRecord['move']): Key[] {
    if (move.kind === 'drop') {
      const to = squareName(move.to) as Key;
      return [to, to];
    }
    return [squareName(move.from) as Key, squareName(move.to) as Key];
  }

  // Group board moves into standard paired notation
  function buildMovePairs(
    boardMoves: { san: string; globalIndex: number; isWhite: boolean }[],
  ): MovePair[] {
    const pairs: MovePair[] = [];
    let moveNum = 1;
    let i = 0;
    while (i < boardMoves.length) {
      const pair: MovePair = { num: moveNum };
      if (boardMoves[i].isWhite) {
        pair.white = { san: boardMoves[i].san, globalIndex: boardMoves[i].globalIndex };
        i++;
        if (i < boardMoves.length && !boardMoves[i].isWhite) {
          pair.black = { san: boardMoves[i].san, globalIndex: boardMoves[i].globalIndex };
          i++;
        }
      } else {
        pair.black = { san: boardMoves[i].san, globalIndex: boardMoves[i].globalIndex };
        i++;
      }
      pairs.push(pair);
      moveNum++;
    }
    return pairs;
  }

  let pairsA = $derived.by(() => {
    if (!data) return [];
    const boardMoves = data.moves
      .map((m, i) => ({ ...m, globalIndex: i }))
      .filter(m => m.boardId === BoardId.A)
      .map(m => ({
        san: m.san,
        globalIndex: m.globalIndex,
        isWhite: m.seat === Seat.WhiteA,
      }));
    return buildMovePairs(boardMoves);
  });

  let pairsB = $derived.by(() => {
    if (!data) return [];
    const boardMoves = data.moves
      .map((m, i) => ({ ...m, globalIndex: i }))
      .filter(m => m.boardId === BoardId.B)
      .map(m => ({
        san: m.san,
        globalIndex: m.globalIndex,
        isWhite: m.seat === Seat.WhiteB,
      }));
    return buildMovePairs(boardMoves);
  });

  let pos = $derived(positions[moveIndex] ?? null);

  function goTo(index: number) {
    moveIndex = Math.max(0, Math.min(index, positions.length - 1));
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowLeft') { goTo(moveIndex - 1); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { goTo(moveIndex + 1); e.preventDefault(); }
    else if (e.key === 'Home') { goTo(0); e.preventDefault(); }
    else if (e.key === 'End') { goTo(positions.length - 1); e.preventDefault(); }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

{#if !loaded}
  <!-- wait for onMount -->
{:else if !data || !pos}
  <main class="center">
    <p>No analysis data found. Open this from a completed game.</p>
  </main>
{:else}
  <main class="analysis">
    <h1>Analysis</h1>
    {#if data.result}
      <p class="result">
        {data.result.winner === 'team1' ? 'Team 1' : 'Team 2'} wins
        — {data.result.reason}
      </p>
    {/if}

    <div class="analysis-layout">
      <div class="boards-section">
        <div class="boards-container">
          <div class="board-side">
            <BoardPanel
              fen={pos.fenA}
              orientation="white"
              turnColor="white"
              dests={EMPTY_DESTS}
              viewOnly={true}
              lastMove={pos.lastMoveA}
              topReserve={pos.reserveAB}
              bottomReserve={pos.reserveAW}
              topColor="black"
              bottomColor="white"
              topPlayer={data.players.blackA}
              bottomPlayer={data.players.whiteA}
              topClockMs={pos.clocks[Seat.BlackA]}
              bottomClockMs={pos.clocks[Seat.WhiteA]}
              topClockRunning={false}
              bottomClockRunning={false}
            />
          </div>
          <div class="board-side">
            <BoardPanel
              fen={pos.fenB}
              orientation="white"
              turnColor="white"
              dests={EMPTY_DESTS}
              viewOnly={true}
              lastMove={pos.lastMoveB}
              topReserve={pos.reserveBB}
              bottomReserve={pos.reserveBW}
              topColor="black"
              bottomColor="white"
              topPlayer={data.players.blackB}
              bottomPlayer={data.players.whiteB}
              topClockMs={pos.clocks[Seat.BlackB]}
              bottomClockMs={pos.clocks[Seat.WhiteB]}
              topClockRunning={false}
              bottomClockRunning={false}
            />
          </div>
        </div>

        <div class="controls">
          <button class="nav-btn" onclick={() => goTo(0)} disabled={moveIndex <= 0}>|&lt;</button>
          <button class="nav-btn" onclick={() => goTo(moveIndex - 1)} disabled={moveIndex <= 0}>&lt;</button>
          <span class="move-counter">{moveIndex} / {positions.length - 1}</span>
          <button class="nav-btn" onclick={() => goTo(moveIndex + 1)} disabled={moveIndex >= positions.length - 1}>&gt;</button>
          <button class="nav-btn" onclick={() => goTo(positions.length - 1)} disabled={moveIndex >= positions.length - 1}>&gt;|</button>
        </div>
      </div>

      <div class="sidebar">
        <div class="move-list">
          <h3>Board A</h3>
          <div class="moves-scroll">
            {#each pairsA as pair}
              <div class="move-row">
                <span class="move-num">{pair.num}.</span>
                {#if pair.white}
                  <button
                    class="move-san"
                    class:active={moveIndex === pair.white.globalIndex + 1}
                    onclick={() => goTo(pair.white.globalIndex + 1)}
                  >{pair.white.san}</button>
                {:else}
                  <span class="move-san placeholder">...</span>
                {/if}
                {#if pair.black}
                  <button
                    class="move-san"
                    class:active={moveIndex === pair.black.globalIndex + 1}
                    onclick={() => goTo(pair.black.globalIndex + 1)}
                  >{pair.black.san}</button>
                {/if}
              </div>
            {/each}
          </div>
        </div>
        <div class="move-list">
          <h3>Board B</h3>
          <div class="moves-scroll">
            {#each pairsB as pair}
              <div class="move-row">
                <span class="move-num">{pair.num}.</span>
                {#if pair.white}
                  <button
                    class="move-san"
                    class:active={moveIndex === pair.white.globalIndex + 1}
                    onclick={() => goTo(pair.white.globalIndex + 1)}
                  >{pair.white.san}</button>
                {:else}
                  <span class="move-san placeholder">...</span>
                {/if}
                {#if pair.black}
                  <button
                    class="move-san"
                    class:active={moveIndex === pair.black.globalIndex + 1}
                    onclick={() => goTo(pair.black.globalIndex + 1)}
                  >{pair.black.san}</button>
                {/if}
              </div>
            {/each}
          </div>
        </div>
      </div>
    </div>
  </main>
{/if}

<style>
  main.center {
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 80vh;
    color: var(--text-muted);
  }

  main.analysis {
    max-width: 1400px;
    margin: 0 auto;
    padding: 16px;
  }

  .analysis-layout {
    display: flex;
    gap: 16px;
    align-items: flex-start;
  }

  .boards-section {
    flex: 1;
    min-width: 0;
  }

  .sidebar {
    flex: 0 0 440px;
    display: flex;
    flex-direction: row;
    gap: 12px;
  }

  .sidebar .move-list {
    flex: 1;
    min-width: 0;
  }

  h1 {
    text-align: center;
    font-size: 1.5rem;
    margin-bottom: 8px;
  }

  .result {
    text-align: center;
    color: var(--text-muted);
    margin-bottom: 16px;
  }

  .boards-container {
    display: flex;
    gap: 16px;
    justify-content: center;
    align-items: flex-start;
  }

  .board-side {
    flex: 0 1 400px;
    min-width: 0;
    max-width: 400px;
  }

  .controls {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    margin: 16px 0;
  }

  .nav-btn {
    width: 40px;
    height: 36px;
    border: 1px solid var(--surface-2, #2a2a4a);
    border-radius: 6px;
    background: var(--surface, #1a1a2e);
    color: var(--text, #eee);
    font-size: 1rem;
    cursor: pointer;
    transition: background 0.15s;
  }

  .nav-btn:hover:not(:disabled) {
    background: var(--surface-2, #2a2a4a);
  }

  .nav-btn:disabled {
    opacity: 0.3;
    cursor: default;
  }

  .move-counter {
    color: var(--text-muted);
    font-size: 0.9rem;
    min-width: 60px;
    text-align: center;
  }

  .move-list {
    background: var(--surface, #1a1a2e);
    border-radius: 12px;
    padding: 12px;
  }

  .move-list h3 {
    text-align: center;
    font-size: 0.95rem;
    color: var(--text-muted);
    margin-bottom: 8px;
  }

  .moves-scroll {
    max-height: 300px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .move-row {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 1px 2px;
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

  @media (max-width: 1250px) {
    .sidebar {
      flex: 0 0 220px;
      flex-direction: column;
    }

    .sidebar .move-list {
      flex: none;
    }
  }

  @media (max-width: 900px) {
    .analysis-layout {
      flex-direction: column;
    }

    .sidebar {
      flex: none;
      width: 100%;
      flex-direction: row;
      gap: 16px;
      justify-content: center;
    }

    .sidebar .move-list {
      flex: 0 1 200px;
    }
  }

  @media (max-width: 768px) {
    .boards-container {
      flex-direction: column;
      align-items: center;
    }

    .board-side {
      width: 100%;
      max-width: 100%;
    }

    .sidebar {
      flex-direction: column;
    }

    .sidebar .move-list {
      flex: none;
    }
  }
</style>
