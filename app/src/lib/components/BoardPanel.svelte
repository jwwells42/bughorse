<script lang="ts">
  import Chessboard from './Chessboard.svelte';
  import Reserve from './Reserve.svelte';
  import Clock from './Clock.svelte';
  import type { Key, Color as CgColor, Dests, Role, Drop } from 'chessground/dist/types.js';
  import type { Reserve as ReserveType } from 'bughouse-core';
  import { PieceType } from 'bughouse-core';
  import { pieceTypeToCgRole } from '$lib/game/bridge.js';

  let {
    fen = 'start',
    orientation = 'white' as CgColor,
    turnColor = 'white' as CgColor,
    dests = new Map() as Dests,
    viewOnly = false,
    check = false,
    lastMove = undefined as Key[] | undefined,
    topReserve,
    bottomReserve,
    topColor = 'black' as CgColor,
    bottomColor = 'white' as CgColor,
    topClockMs = 0,
    bottomClockMs = 0,
    topClockRunning = false,
    bottomClockRunning = false,
    topPlayer = '',
    bottomPlayer = '',
    interactive = false,
    onmove = undefined as ((orig: Key, dest: Key) => void) | undefined,
    ondrop = undefined as ((role: Role, key: Key) => void) | undefined,
    validateDrop = undefined as ((drop: Drop) => boolean) | undefined,
    compact = false,
    alertLowTime = false,
    initialTimeMs = 180000,
    promotedSquares = [] as { sq: string; color: 'w' | 'b' }[],
    stateVersion = 0,
  } = $props<{
    fen?: string;
    orientation?: CgColor;
    turnColor?: CgColor;
    dests?: Dests;
    viewOnly?: boolean;
    check?: boolean;
    lastMove?: Key[];
    topReserve: ReserveType;
    bottomReserve: ReserveType;
    topColor?: CgColor;
    bottomColor?: CgColor;
    topClockMs?: number;
    bottomClockMs?: number;
    topClockRunning?: boolean;
    bottomClockRunning?: boolean;
    topPlayer?: string;
    bottomPlayer?: string;
    interactive?: boolean;
    onmove?: (orig: Key, dest: Key) => void;
    ondrop?: (role: Role, key: Key) => void;
    validateDrop?: (drop: Drop) => boolean;
    compact?: boolean;
    alertLowTime?: boolean;
    initialTimeMs?: number;
    promotedSquares?: { sq: string; color: 'w' | 'b' }[];
    stateVersion?: number;
  }>();

  let boardComponent: Chessboard;

  /** Cancel any pending premove/predrop */
  export function cancelPremoves(): void {
    boardComponent?.cancelPremoves();
  }

  /** Force board to re-sync with the server FEN */
  export function forceSync(): void {
    boardComponent?.forceSync();
  }

  /** Drag a piece from reserve onto the chessground board */
  function handleReserveDrag(pieceType: PieceType, event: Event) {
    const cg = boardComponent.getApi();
    if (!cg) return;
    const role = pieceTypeToCgRole(pieceType);
    const piece = { role, color: bottomColor };
    cg.dragNewPiece(piece, event as any);
  }
</script>

<div class="board-panel" class:compact>
  <div class="player-row top">
    <span class="player-name">{topPlayer}</span>
    <Clock timeMs={topClockMs} running={topClockRunning} {initialTimeMs} />
  </div>

  <Reserve
    reserve={topReserve}
    color={topColor}
    interactive={false}
    {compact}
  />

  <Chessboard
    bind:this={boardComponent}
    {fen}
    {orientation}
    {turnColor}
    {dests}
    {viewOnly}
    {check}
    {lastMove}
    {onmove}
    {ondrop}
    {validateDrop}
    {promotedSquares}
    {stateVersion}
  />

  <Reserve
    reserve={bottomReserve}
    color={bottomColor}
    interactive={interactive}
    {compact}
    ondragstart={handleReserveDrag}
  />

  <div class="player-row bottom">
    <span class="player-name">{bottomPlayer}</span>
    <Clock timeMs={bottomClockMs} running={bottomClockRunning} {alertLowTime} {initialTimeMs} />
  </div>
</div>

<style>
  .board-panel {
    display: flex;
    flex-direction: column;
    gap: 4px;
    align-items: center;
  }

  .board-panel.compact {
    max-width: 200px;
  }

  .player-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    width: 100%;
    max-width: 500px;
    padding: 0 4px;
  }

  .player-name {
    font-weight: 600;
    font-size: 0.9rem;
    color: var(--text-color, #ddd);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
