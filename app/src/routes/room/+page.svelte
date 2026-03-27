<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { browser } from '$app/environment';
  import BoardPanel from '$lib/components/BoardPanel.svelte';
  import MoveList from '$lib/components/MoveList.svelte';
  import { Seat, BoardId, Color, PieceType, type Reserve, emptyReserve, partnerSeat } from 'bughouse-core';
  import { computeDests, computeDropDests, colorToCg, cgRoleToPieceType } from '$lib/game/bridge.js';
  import { getPieceImage } from '$lib/game/piece-images.js';
  import { parseFEN } from 'bughouse-core';
  import type { Key, Role, Dests, Drop } from 'chessground/dist/types.js';
  import { playMove, playCapture, playCheck, playGameStart, playGameEnd, playReserveMine, playReserveOpponent } from '$lib/game/sounds.js';

  // Shared constants to avoid creating new objects in $derived (which causes infinite loops)
  const EMPTY_RESERVE: Reserve = Object.freeze(emptyReserve()) as Reserve;
  const EMPTY_DESTS: Dests = new Map();

  type RoomState = {
    code: string;
    hostId: string;
    players: Record<string, { name: string; seat: Seat | null; isBot?: boolean }>;
    spectators: string[];
    gameState: {
      fenA: string;
      fenB: string;
      reserves: {
        A: { w: Reserve; b: Reserve };
        B: { w: Reserve; b: Reserve };
      };
      clocks: Record<Seat, number>;
      turnA: Color;
      turnB: Color;
      result: { winner: string; reason: string } | null;
      lastMove: { boardId: string; move: any; san: string } | null;
      resignVotes: Seat[];
      disconnected: Seat[];
      disconnectCountdown: { team: string; deadline: number } | null;
      promotedA: { sq: string; color: 'w' | 'b' }[];
      promotedB: { sq: string; color: 'w' | 'b' }[];
      movesA: { san: string; fen: string; lastMove: [string, string] }[];
      movesB: { san: string; fen: string; lastMove: [string, string] }[];
    } | null;
    timeControl: { initialMs: number; incrementMs: number };
    availableSeats: Seat[];
    readyPlayers: string[];
  };

  let ws: WebSocket | null = null;
  let clientId = $state('');
  let roomState = $state<RoomState | null>(null);
  let error = $state('');
  let connected = $state(false);
  let reconnecting = $state(false);
  let bpgnData = $state('');
  let analysisReady = $state(false);
  let analysisRequested = $state(false);
  let stateVersion = $state(0);
  let pendingPromotion = $state<{ boardId: 'A' | 'B'; orig: Key; dest: Key } | null>(null);
  let boardPanelA = $state<BoardPanel>();
  let boardPanelB = $state<BoardPanel>();
  let waybackIndexA = $state<number | null>(null);
  let waybackIndexB = $state<number | null>(null);
  let reconnectAttempts = 0;

  function saveSession(id: string, code: string) {
    if (!browser) return;
    sessionStorage.setItem('bughouse_clientId', id);
    sessionStorage.setItem('bughouse_roomCode', code);
  }

  function getSession(): { clientId: string; roomCode: string } | null {
    if (!browser) return null;
    const id = sessionStorage.getItem('bughouse_clientId');
    const code = sessionStorage.getItem('bughouse_roomCode');
    if (id && code) return { clientId: id, roomCode: code };
    return null;
  }

  function clearSession() {
    if (!browser) return;
    sessionStorage.removeItem('bughouse_clientId');
    sessionStorage.removeItem('bughouse_roomCode');
  }

  // Derived state
  let mySeat = $derived.by(() => {
    if (!roomState || !clientId) return null;
    const player = roomState.players[clientId];
    return player?.seat ?? null;
  });

  let isHost = $derived(roomState?.hostId === clientId);
  let gameActive = $derived(roomState?.gameState != null && !roomState.gameState.result);
  let gameOver = $derived(roomState?.gameState?.result != null);
  let isSpectating = $derived(mySeat === null);
  let hasBots = $derived(roomState ? Object.values(roomState.players).some(p => p.isBot) : false);
  let myTeam = $derived.by(() => {
    if (!mySeat) return null;
    return (mySeat === Seat.WhiteA || mySeat === Seat.BlackB) ? 'team1' : 'team2';
  });

  let spectatingPlayers = $derived.by(() => {
    if (!roomState) return [];
    return Object.entries(roomState.players)
      .filter(([, p]) => p.seat === null)
      .map(([, p]) => p.name);
  });

  // Board A state
  let fenA = $derived(roomState?.gameState?.fenA ?? 'start');
  let turnColorA = $derived(roomState?.gameState ? colorToCg(roomState.gameState.turnA) : 'white');
  let reserveAWhite = $derived(roomState?.gameState?.reserves.A.w ?? EMPTY_RESERVE);
  let reserveABlack = $derived(roomState?.gameState?.reserves.A.b ?? EMPTY_RESERVE);
  let clockWhiteA = $derived(roomState?.gameState?.clocks[Seat.WhiteA] ?? 0);
  let clockBlackA = $derived(roomState?.gameState?.clocks[Seat.BlackA] ?? 0);

  // Board B state
  let fenB = $derived(roomState?.gameState?.fenB ?? 'start');
  let turnColorB = $derived(roomState?.gameState ? colorToCg(roomState.gameState.turnB) : 'white');
  let reserveBWhite = $derived(roomState?.gameState?.reserves.B.w ?? EMPTY_RESERVE);
  let reserveBBlack = $derived(roomState?.gameState?.reserves.B.b ?? EMPTY_RESERVE);
  let clockWhiteB = $derived(roomState?.gameState?.clocks[Seat.WhiteB] ?? 0);
  let clockBlackB = $derived(roomState?.gameState?.clocks[Seat.BlackB] ?? 0);

  // Promoted piece squares
  const EMPTY_PROMOTED: { sq: string; color: 'w' | 'b' }[] = [];
  let promotedA = $derived(roomState?.gameState?.promotedA ?? EMPTY_PROMOTED);
  let promotedB = $derived(roomState?.gameState?.promotedB ?? EMPTY_PROMOTED);

  // Move lists
  const EMPTY_MOVES: { san: string; fen: string; lastMove: [string, string] }[] = [];
  let movesA = $derived(roomState?.gameState?.movesA ?? EMPTY_MOVES);
  let movesB = $derived(roomState?.gameState?.movesB ?? EMPTY_MOVES);

  // Wayback: override FEN/lastMove when viewing history
  let effectiveFenA = $derived(waybackIndexA !== null ? movesA[waybackIndexA]?.fen ?? 'start' : fenA);
  let effectiveFenB = $derived(waybackIndexB !== null ? movesB[waybackIndexB]?.fen ?? 'start' : fenB);
  let waybackLastMoveA = $derived.by((): Key[] | undefined => {
    if (waybackIndexA === null) return undefined;
    const entry = movesA[waybackIndexA];
    return entry ? entry.lastMove as Key[] : undefined;
  });
  let waybackLastMoveB = $derived.by((): Key[] | undefined => {
    if (waybackIndexB === null) return undefined;
    const entry = movesB[waybackIndexB];
    return entry ? entry.lastMove as Key[] : undefined;
  });

  // Compute dests for the player's board (empty during wayback)
  let myBoardDests = $derived.by((): Dests => {
    if (!mySeat || !roomState?.gameState) return EMPTY_DESTS;
    const boardId = mySeat.includes('A') ? BoardId.A : BoardId.B;
    // No moves allowed during wayback
    if (boardId === BoardId.A && waybackIndexA !== null) return EMPTY_DESTS;
    if (boardId === BoardId.B && waybackIndexB !== null) return EMPTY_DESTS;
    const color = mySeat.includes('white') ? Color.White : Color.Black;
    const fen = boardId === BoardId.A ? fenA : fenB;
    const board = parseFEN(fen);
    if (board.turn !== color) return EMPTY_DESTS;
    const reserve = boardId === BoardId.A
      ? (color === Color.White ? reserveAWhite : reserveABlack)
      : (color === Color.White ? reserveBWhite : reserveBBlack);
    return computeDests(board, reserve);
  });

  // Get player name for a seat
  function playerName(seat: Seat): string {
    if (!roomState) return '';
    for (const [, p] of Object.entries(roomState.players)) {
      if (p.seat === seat) return p.name;
    }
    return 'Empty';
  }

  // Determine orientation for each board
  // My board: my color on bottom. Partner's board: their color on bottom (opposite of mine).
  let orientationA = $derived.by(() => {
    if (mySeat === Seat.BlackA) return 'black' as const;
    if (mySeat === Seat.WhiteB) return 'black' as const; // partner is BlackA
    return 'white' as const;
  });
  let orientationB = $derived.by(() => {
    if (mySeat === Seat.BlackB) return 'black' as const;
    if (mySeat === Seat.WhiteA) return 'black' as const; // partner is BlackB
    return 'white' as const;
  });

  // Which board am I on?
  let myBoard = $derived.by(() => {
    if (!mySeat) return null;
    return mySeat.includes('A') ? 'A' : 'B';
  });

  // Am I active on board A / B?
  let isMyTurnA = $derived(
    (mySeat === Seat.WhiteA && turnColorA === 'white') ||
    (mySeat === Seat.BlackA && turnColorA === 'black')
  );
  let isMyTurnB = $derived(
    (mySeat === Seat.WhiteB && turnColorB === 'white') ||
    (mySeat === Seat.BlackB && turnColorB === 'black')
  );

  // My reserve
  let myReserve = $derived.by((): Reserve => {
    if (!mySeat || !roomState?.gameState) return EMPTY_RESERVE;
    const boardId = mySeat.includes('A') ? 'A' : 'B';
    const color = mySeat.includes('white') ? 'w' : 'b';
    return roomState.gameState.reserves[boardId as 'A' | 'B'][color as 'w' | 'b'];
  });

  // Resign state
  let myResignVote = $derived(
    mySeat != null && (roomState?.gameState?.resignVotes?.includes(mySeat) ?? false)
  );
  let partnerResignVote = $derived.by(() => {
    if (!mySeat || !roomState?.gameState?.resignVotes) return false;
    return roomState.gameState.resignVotes.includes(partnerSeat(mySeat));
  });

  // Disconnect countdown
  let disconnectCountdown = $derived(roomState?.gameState?.disconnectCountdown ?? null);
  let disconnectSecondsLeft = $state(0);

  $effect(() => {
    const cd = disconnectCountdown;
    if (!cd) {
      disconnectSecondsLeft = 0;
      return;
    }
    const update = () => {
      disconnectSecondsLeft = Math.max(0, Math.ceil((cd.deadline - Date.now()) / 1000));
    };
    update();
    const id = setInterval(update, 500);
    return () => clearInterval(id);
  });

  function requestResign() {
    send({ type: 'resign' });
  }

  function cancelResign() {
    send({ type: 'cancel_resign' });
  }

  // Ready state
  let imReady = $derived(roomState?.readyPlayers?.includes(clientId) ?? false);
  let readyCount = $derived(roomState?.readyPlayers?.length ?? 0);
  let seatedCount = $derived(4 - (roomState?.availableSeats?.length ?? 4));

  function toggleReady() {
    send({ type: imReady ? 'unready' : 'ready' });
  }

  function send(msg: any) {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  function handleBoardMove(boardId: 'A' | 'B', orig: Key, dest: Key): boolean {
    const fen = boardId === 'A' ? fenA : fenB;
    const board = parseFEN(fen);
    const fromSq = board.squares[parseInt(orig[1]) * 8 - 8 + (orig.charCodeAt(0) - 97)];

    if (fromSq?.type === PieceType.Pawn) {
      const destRank = dest[1];
      if (destRank === '8' || destRank === '1') {
        pendingPromotion = { boardId, orig, dest };
        return false;
      }
    }

    send({ type: 'move', from: orig, to: dest });
    return true;
  }

  function completePromotion(pieceType: PieceType) {
    if (!pendingPromotion) return;
    send({
      type: 'move',
      from: pendingPromotion.orig,
      to: pendingPromotion.dest,
      promotion: pieceType,
    });
    pendingPromotion = null;
  }

  function cancelPromotion() {
    const boardId = pendingPromotion?.boardId;
    pendingPromotion = null;
    if (boardId === 'A') boardPanelA?.forceSync();
    else if (boardId === 'B') boardPanelB?.forceSync();
    stateVersion++;
  }

  function handleDrop(boardId: 'A' | 'B', role: Role, key: Key): boolean {
    const pieceType = cgRoleToPieceType(role);

    // Validate drop client-side before sending
    if (mySeat && roomState?.gameState) {
      const fen = boardId === 'A' ? fenA : fenB;
      const board = parseFEN(fen);
      const color = mySeat.includes('white') ? Color.White : Color.Black;
      const reserve = boardId === 'A'
        ? (color === Color.White ? reserveAWhite : reserveABlack)
        : (color === Color.White ? reserveBWhite : reserveBBlack);
      const legalSquares = computeDropDests(board, reserve, pieceType);
      if (!legalSquares.includes(key)) {
        // Illegal drop — force board to re-sync and remove the phantom piece
        if (boardId === 'A') boardPanelA?.forceSync();
        else boardPanelB?.forceSync();
        stateVersion++;
        return false;
      }
    }

    send({
      type: 'move',
      drop: { piece: pieceType, to: key },
    });
    return true;
  }

  function validatePredrop(boardId: 'A' | 'B', drop: Drop): boolean {
    if (!mySeat || !roomState?.gameState) return false;
    const fen = boardId === 'A' ? fenA : fenB;
    const board = parseFEN(fen);
    const color = mySeat.includes('white') ? Color.White : Color.Black;
    const reserve = boardId === 'A'
      ? (color === Color.White ? reserveAWhite : reserveABlack)
      : (color === Color.White ? reserveBWhite : reserveBBlack);
    const pieceType = cgRoleToPieceType(drop.role);
    const legalSquares = computeDropDests(board, reserve, pieceType);
    return legalSquares.includes(drop.key);
  }

  function selectSeat(seat: Seat) {
    send({ type: 'take_seat', seat });
  }

  function leaveMySeat() {
    send({ type: 'leave_seat' });
  }

  function backToLobby() {
    send({ type: 'back_to_lobby' });
  }

  function openAnalysis() {
    if (analysisReady) {
      window.open('/analysis', '_blank');
    } else {
      analysisRequested = true;
      send({ type: 'get_analysis' });
    }
  }

  function requestBPGN() {
    send({ type: 'get_bpgn' });
  }

  function downloadBPGN() {
    if (!bpgnData) return;
    const blob = new Blob([bpgnData], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bughouse-${roomState?.code || 'game'}.bpgn`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function copyRoomCode() {
    if (roomState?.code) {
      navigator.clipboard.writeText(roomState.code);
    }
  }

  let destroyed = false;

  function connect() {
    if (destroyed) return;

    const params = page.url.searchParams;
    const action = params.get('action');
    const name = params.get('name') || 'Anon';
    const session = getSession();

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${protocol}//${location.host}/ws`);

    ws.onopen = () => {
      connected = true;

      // Try to reconnect to an existing session first
      if (session) {
        reconnecting = true;
        send({
          type: 'reconnect',
          clientId: session.clientId,
          roomCode: session.roomCode,
        });
      } else if (action === 'create') {
        send({
          type: 'create_room',
          name,
          timeMinutes: parseInt(params.get('time') || '3'),
          incrementSeconds: parseInt(params.get('inc') || '0'),
          password: params.get('pwd') || null,
        });
      } else if (action === 'join') {
        send({
          type: 'join_room',
          code: params.get('code'),
          name,
          password: params.get('pwd') || null,
        });
      }
    };

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      stateVersion++;

      switch (msg.type) {
        case 'room_created':
        case 'room_joined':
        case 'reconnected':
          clientId = msg.clientId;
          roomState = msg.state;
          error = '';
          reconnecting = false;
          reconnectAttempts = 0;
          saveSession(msg.clientId, msg.state.code);
          break;

        case 'room_update':
          roomState = msg.state;
          break;

        case 'game_started':
          roomState = msg.state;
          waybackIndexA = null;
          waybackIndexB = null;
          analysisReady = false;
          analysisRequested = false;
          playGameStart();
          break;

        case 'game_update': {
          const lm = msg.triggeredMove;
          if (lm?.san) {
            const seat = msg.state?.players?.[clientId]?.seat;
            const board = seat?.includes('A') ? 'A' : seat?.includes('B') ? 'B' : null;
            if (board && lm.boardId === board) {
              if (lm.san.includes('#') || lm.san.includes('+')) playCheck();
              else if (lm.san.includes('x')) playCapture();
              else playMove();
            } else if (board && lm.san.includes('x')) {
              // Capture on partner's board — did my reserve or opponent's grow?
              const myColor = (seat?.includes('white') ? 'w' : 'b') as 'w' | 'b';
              const oppColor = (myColor === 'w' ? 'b' : 'w') as 'w' | 'b';
              const bd = board as 'A' | 'B';
              const KEYS = [PieceType.Queen, PieceType.Rook, PieceType.Bishop, PieceType.Knight, PieceType.Pawn] as const;
              const oldMy = roomState?.gameState?.reserves[bd]?.[myColor];
              const newMy = msg.state?.gameState?.reserves[bd]?.[myColor];
              const myGrew = oldMy && newMy && KEYS.some(k => (newMy[k] ?? 0) > (oldMy[k] ?? 0));
              if (myGrew) {
                playReserveMine();
              } else {
                playReserveOpponent();
              }
            }
          }
          roomState = msg.state;
          break;
        }

        case 'game_over':
          roomState = msg.state;
          boardPanelA?.cancelPremoves();
          boardPanelB?.cancelPremoves();
          playGameEnd();
          // Eagerly fetch analysis data so the link works immediately
          send({ type: 'get_analysis' });
          break;

        case 'bpgn':
          bpgnData = msg.data;
          downloadBPGN();
          break;

        case 'analysis_data':
          sessionStorage.setItem('analysisData', JSON.stringify(msg));
          analysisReady = true;
          // If user already clicked the button, open now
          if (analysisRequested) {
            analysisRequested = false;
            window.open('/analysis', '_blank');
          }
          break;

        case 'error':
          if (reconnecting) {
            // Reconnect failed — session expired or room gone
            reconnecting = false;
            reconnectAttempts = 0;
            clearSession();
            // Fall back to normal create/join from URL params
            const params = page.url.searchParams;
            const action = params.get('action');
            const name = params.get('name') || 'Anon';
            if (action === 'create') {
              send({
                type: 'create_room',
                name,
                timeMinutes: parseInt(params.get('time') || '3'),
                incrementSeconds: parseInt(params.get('inc') || '0'),
                password: params.get('pwd') || null,
              });
            } else if (action === 'join') {
              send({
                type: 'join_room',
                code: params.get('code'),
                name,
                password: params.get('pwd') || null,
              });
            } else {
              error = msg.message;
              setTimeout(() => { error = ''; }, 3000);
            }
          } else {
            error = msg.message;
            setTimeout(() => { error = ''; }, 3000);
          }
          break;
      }
    };

    ws.onclose = () => {
      connected = false;
      if (destroyed) return;

      const session = getSession();
      if (session) {
        // Auto-reconnect with exponential backoff (max 5s)
        reconnecting = true;
        const delay = Math.min(500 * Math.pow(2, reconnectAttempts), 5000);
        reconnectAttempts++;
        setTimeout(connect, delay);
      } else if (!roomState) {
        // First-load issue — retry once
        setTimeout(connect, 500);
      }
    };

    ws.onerror = () => {
      // onclose will fire after this, triggering reconnect
    };
  }

  onMount(() => {
    connect();
  });

  onDestroy(() => {
    destroyed = true;
    ws?.close();
  });

  // Clear session when navigating away from the room page
  function leaveRoom() {
    clearSession();
    goto('/');
  }

  const SEAT_LABELS: Record<Seat, string> = {
    [Seat.WhiteA]: 'Board A - White',
    [Seat.BlackA]: 'Board A - Black',
    [Seat.WhiteB]: 'Board B - White',
    [Seat.BlackB]: 'Board B - Black',
  };
</script>

{#if reconnecting && !roomState}
  <main class="center">
    <p>Reconnecting...</p>
  </main>
{:else if !connected}
  <main class="center">
    <p>Connecting...</p>
  </main>
{:else if !roomState}
  <main class="center">
    {#if error}
      <p class="error">{error}</p>
      <button class="btn btn-secondary" onclick={() => goto('/')}>Back to Lobby</button>
    {:else}
      <p>Setting up room...</p>
    {/if}
  </main>
{:else}
  <main class="room">
    <header>
      <div class="room-info">
        <h1>Room: {roomState.code}</h1>
        <button class="btn btn-secondary btn-sm" onclick={copyRoomCode}>Copy Code</button>
        <button class="btn btn-secondary btn-sm" onclick={leaveRoom}>Leave Room</button>
      </div>
      <p class="time-control">
        {roomState.timeControl.initialMs / 60000}+{roomState.timeControl.incrementMs / 1000}
      </p>
    </header>

    {#if !roomState.gameState}
      <!-- Pre-game lobby -->
      <div class="lobby-view">
        <h2>Pick a seat</h2>
        <div class="seats">
          <div class="board-seats">
            <h3>Board A</h3>
            <div class="seat-row">
              {#each [Seat.WhiteA, Seat.BlackA] as seat}
                {@const taken = !roomState.availableSeats.includes(seat)}
                {@const isMe = mySeat === seat}
                <button
                  class="seat-btn"
                  class:taken
                  class:mine={isMe}
                  disabled={taken && !isMe}
                  onclick={() => isMe ? leaveMySeat() : selectSeat(seat)}
                >
                  {SEAT_LABELS[seat]}
                  {#if isMe}
                    <span class="you">(you)</span>
                  {:else if taken}
                    <span class="taken-by">{playerName(seat)}</span>
                  {/if}
                </button>
              {/each}
            </div>
          </div>
          <div class="board-seats">
            <h3>Board B</h3>
            <div class="seat-row">
              {#each [Seat.WhiteB, Seat.BlackB] as seat}
                {@const taken = !roomState.availableSeats.includes(seat)}
                {@const isMe = mySeat === seat}
                <button
                  class="seat-btn"
                  class:taken
                  class:mine={isMe}
                  disabled={taken && !isMe}
                  onclick={() => isMe ? leaveMySeat() : selectSeat(seat)}
                >
                  {SEAT_LABELS[seat]}
                  {#if isMe}
                    <span class="you">(you)</span>
                  {:else if taken}
                    <span class="taken-by">{playerName(seat)}</span>
                  {/if}
                </button>
              {/each}
            </div>
          </div>
        </div>

        <div class="teams-preview">
          <p>Team 1: {playerName(Seat.WhiteA)} + {playerName(Seat.BlackB)}</p>
          <p>Team 2: {playerName(Seat.BlackA)} + {playerName(Seat.WhiteB)}</p>
        </div>

        {#if roomState.availableSeats.length > 0}
          <p class="waiting">Waiting for {roomState.availableSeats.length} more player{roomState.availableSeats.length > 1 ? 's' : ''}...</p>
          <div class="bot-buttons">
            <button class="btn btn-secondary" onclick={() => send({ type: 'fill_bots' })}>
              Fill with Bots
            </button>
            {#if hasBots}
              <button class="btn btn-secondary" onclick={() => send({ type: 'clear_bots' })}>
                Clear Bots
              </button>
            {/if}
          </div>
        {:else if mySeat}
          <button
            class="btn {imReady ? 'btn-secondary' : 'btn-primary'}"
            onclick={toggleReady}
          >
            {imReady ? 'Cancel Ready' : 'Ready'}
          </button>
          <p class="ready-status">{readyCount}/4 ready</p>
          {#if hasBots}
            <button class="btn btn-secondary" onclick={() => send({ type: 'clear_bots' })}>
              Clear Bots
            </button>
          {/if}
        {:else}
          <p class="waiting">Take a seat to play, or spectate from here</p>
          {#if hasBots}
            <button class="btn btn-secondary" onclick={() => send({ type: 'clear_bots' })}>
              Clear Bots
            </button>
          {/if}
        {/if}

        {#if spectatingPlayers.length > 0}
          <p class="spectators">Spectating: {spectatingPlayers.join(', ')}</p>
        {/if}
      </div>
    {:else}
      <!-- Game view -->
      <div class="game-view" class:game-over={gameOver}>
        {#if reconnecting}
          <div class="disconnect-banner">Reconnecting...</div>
        {/if}

        {#if disconnectCountdown && disconnectSecondsLeft > 0}
          <div class="disconnect-banner">
            {disconnectCountdown.team === 'team1' ? 'Team 1' : 'Team 2'} disconnected — forfeit in {disconnectSecondsLeft}s
          </div>
        {/if}

        {#snippet resignControls()}
          <div class="resign-area">
            {#if partnerResignVote && !myResignVote}
              <div class="resign-banner request">
                <span>Your partner wants to resign</span>
                <button class="btn btn-primary btn-sm" onclick={requestResign}>Accept</button>
              </div>
            {:else if myResignVote}
              <div class="resign-banner pending">
                <span>Waiting for partner...</span>
                <button class="btn btn-secondary btn-sm" onclick={cancelResign}>Cancel</button>
              </div>
            {:else}
              <button class="btn btn-danger btn-sm" onclick={requestResign}>Resign</button>
            {/if}
          </div>
        {/snippet}

        {#if isSpectating && !gameOver}
          <div class="spectating-banner">Spectating</div>
        {/if}

        <div class="game-layout" class:spectating={isSpectating}>
            <div class="board-side" class:my-board={myBoard === 'A'}>
              <div class="board-col" class:wayback={waybackIndexA !== null}>
                <BoardPanel
                  bind:this={boardPanelA}
                  fen={effectiveFenA}
                  orientation={orientationA}
                  turnColor={turnColorA}
                  dests={myBoard === 'A' && waybackIndexA === null ? myBoardDests : EMPTY_DESTS}
                  viewOnly={myBoard !== 'A' || !gameActive || waybackIndexA !== null}
                  check={false}
                  lastMove={waybackLastMoveA}
                  topReserve={orientationA === 'white' ? reserveABlack : reserveAWhite}
                  bottomReserve={orientationA === 'white' ? reserveAWhite : reserveABlack}
                  topColor={orientationA === 'white' ? 'black' : 'white'}
                  bottomColor={orientationA === 'white' ? 'white' : 'black'}
                  topClockMs={orientationA === 'white' ? clockBlackA : clockWhiteA}
                  bottomClockMs={orientationA === 'white' ? clockWhiteA : clockBlackA}
                  topClockRunning={orientationA === 'white' ? turnColorA === 'black' && gameActive : turnColorA === 'white' && gameActive}
                  bottomClockRunning={orientationA === 'white' ? turnColorA === 'white' && gameActive : turnColorA === 'black' && gameActive}
                  topPlayer={orientationA === 'white' ? playerName(Seat.BlackA) : playerName(Seat.WhiteA)}
                  bottomPlayer={orientationA === 'white' ? playerName(Seat.WhiteA) : playerName(Seat.BlackA)}
                  interactive={myBoard === 'A' && gameActive && waybackIndexA === null}
                  onmove={(orig, dest) => handleBoardMove('A', orig, dest)}
                  ondrop={(role, key) => handleDrop('A', role, key)}
                  validateDrop={(drop) => validatePredrop('A', drop)}
                  compact={myBoard !== null && myBoard !== 'A'}
                  alertLowTime={myBoard === 'A'}
                  initialTimeMs={roomState?.timeControl?.initialMs ?? 180000}
                  promotedSquares={waybackIndexA !== null ? EMPTY_PROMOTED : promotedA}
                  {stateVersion}
                />
              </div>
            </div>
            <div class="board-side" class:my-board={myBoard === 'B'}>
              <div class="board-col" class:wayback={waybackIndexB !== null}>
                <BoardPanel
                  bind:this={boardPanelB}
                  fen={effectiveFenB}
                  orientation={orientationB}
                  turnColor={turnColorB}
                  dests={myBoard === 'B' && waybackIndexB === null ? myBoardDests : EMPTY_DESTS}
                  viewOnly={myBoard !== 'B' || !gameActive || waybackIndexB !== null}
                  check={false}
                  lastMove={waybackLastMoveB}
                  topReserve={orientationB === 'white' ? reserveBBlack : reserveBWhite}
                  bottomReserve={orientationB === 'white' ? reserveBWhite : reserveBBlack}
                  topColor={orientationB === 'white' ? 'black' : 'white'}
                  bottomColor={orientationB === 'white' ? 'white' : 'black'}
                  topClockMs={orientationB === 'white' ? clockBlackB : clockWhiteB}
                  bottomClockMs={orientationB === 'white' ? clockWhiteB : clockBlackB}
                  topClockRunning={orientationB === 'white' ? turnColorB === 'black' && gameActive : turnColorB === 'white' && gameActive}
                  bottomClockRunning={orientationB === 'white' ? turnColorB === 'white' && gameActive : turnColorB === 'black' && gameActive}
                  topPlayer={orientationB === 'white' ? playerName(Seat.BlackB) : playerName(Seat.WhiteB)}
                  bottomPlayer={orientationB === 'white' ? playerName(Seat.WhiteB) : playerName(Seat.BlackB)}
                  interactive={myBoard === 'B' && gameActive && waybackIndexB === null}
                  onmove={(orig, dest) => handleBoardMove('B', orig, dest)}
                  ondrop={(role, key) => handleDrop('B', role, key)}
                  validateDrop={(drop) => validatePredrop('B', drop)}
                  compact={myBoard !== null && myBoard !== 'B'}
                  alertLowTime={myBoard === 'B'}
                  initialTimeMs={roomState?.timeControl?.initialMs ?? 180000}
                  promotedSquares={waybackIndexB !== null ? EMPTY_PROMOTED : promotedB}
                  {stateVersion}
                />
              </div>
            </div>
            <div class="move-lists-sidebar">
              <MoveList
                moves={movesA}
                activeIndex={waybackIndexA}
                onselect={(i) => { waybackIndexA = i; }}
                boardLabel="Board A"
              />
              <MoveList
                moves={movesB}
                activeIndex={waybackIndexB}
                onselect={(i) => { waybackIndexB = i; }}
                boardLabel="Board B"
              />
            </div>
        </div>

        {#if gameActive && mySeat}
          {@render resignControls()}
        {/if}

        {#if gameOver}
          <div class="game-result-bar" class:win={myTeam && roomState.gameState.result?.winner === myTeam} class:loss={myTeam && roomState.gameState.result?.winner !== myTeam}>
            <span class="result-text">
              {#if myTeam}
                {roomState.gameState.result?.winner === myTeam ? 'You win!' : 'You lose!'}
              {:else}
                {roomState.gameState.result?.winner === 'team1' ? 'Team 1' : 'Team 2'} wins!
              {/if}
              <span class="result-reason">{roomState.gameState.result?.reason}</span>
            </span>
            <div class="result-actions">
              <button class="btn btn-primary btn-sm" onclick={backToLobby}>Back to Lobby</button>
              <button class="btn btn-secondary btn-sm" onclick={requestBPGN}>BPGN</button>
              <button class="btn btn-secondary btn-sm" onclick={openAnalysis}>Analysis</button>
            </div>
          </div>
        {/if}

        {#if pendingPromotion}
          {@const promoColor = mySeat?.includes('white') ? 'white' as const : 'black' as const}
          <div class="promotion-overlay" role="button" tabindex="-1" aria-label="Cancel promotion" onclick={cancelPromotion} onkeydown={(e) => { if (e.key === 'Escape') cancelPromotion(); }}>
            <div class="promotion-picker" role="group" aria-label="Choose promotion piece">
              {#each [[PieceType.Queen, 'Queen'], [PieceType.Knight, 'Knight'], [PieceType.Rook, 'Rook'], [PieceType.Bishop, 'Bishop']] as [pt, name]}
                <button class="promo-btn" aria-label="Promote to {name}" onclick={(e) => { e.stopPropagation(); completePromotion(pt as PieceType); }}>
                  <div class="promo-piece" style="background-image: {getPieceImage(promoColor, pt as PieceType)}"></div>
                </button>
              {/each}
            </div>
          </div>
        {/if}

        {#if spectatingPlayers.length > 0}
          <p class="spectators game-spectators">Spectating: {spectatingPlayers.join(', ')}</p>
        {/if}
      </div>
    {/if}
  </main>
{/if}

<style>
  main.center {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    min-height: 80vh;
    gap: 16px;
  }

  main.room {
    max-width: 1400px;
    margin: 0 auto;
    padding: 16px;
  }

  header {
    text-align: center;
    margin-bottom: 24px;
  }

  .room-info {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
  }

  .room-info h1 {
    font-size: 1.5rem;
  }

  .btn-sm {
    padding: 4px 12px;
    font-size: 0.8rem;
  }

  .time-control {
    color: var(--text-muted);
    margin-top: 4px;
  }

  .error {
    color: var(--accent);
    font-weight: 600;
    margin-top: 8px;
  }

  /* Lobby */
  .lobby-view {
    max-width: 600px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 20px;
    align-items: center;
  }

  .seats {
    display: flex;
    gap: 24px;
    flex-wrap: wrap;
    justify-content: center;
  }

  .board-seats {
    background: var(--surface);
    border-radius: 12px;
    padding: 16px;
    min-width: 200px;
  }

  .board-seats h3 {
    margin-bottom: 12px;
    text-align: center;
    font-size: 1rem;
    color: var(--text-muted);
  }

  .seat-row {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .seat-btn {
    padding: 10px 16px;
    border: 2px solid var(--surface-2);
    border-radius: 8px;
    background: transparent;
    color: var(--text);
    cursor: pointer;
    text-align: left;
    font-size: 0.9rem;
    transition: border-color 0.15s;
  }

  .seat-btn:hover:not(:disabled) {
    border-color: var(--accent);
  }

  .seat-btn.mine {
    border-color: var(--accent);
    background: rgba(233, 69, 96, 0.1);
  }

  .seat-btn.taken:not(.mine) {
    opacity: 0.5;
    cursor: default;
  }

  .you {
    color: var(--accent);
    font-weight: 600;
  }

  .taken-by {
    color: var(--text-muted);
    font-size: 0.8rem;
  }

  .teams-preview {
    text-align: center;
    color: var(--text-muted);
    font-size: 0.9rem;
  }

  .waiting {
    color: var(--text-muted);
    font-style: italic;
  }

  .bot-buttons {
    display: flex;
    gap: 8px;
  }

  .spectators {
    color: var(--text-muted);
    font-size: 0.85rem;
  }

  /* Game view */
  .game-layout {
    display: flex;
    gap: 16px;
    align-items: flex-start;
    justify-content: center;
  }

  .board-side {
    flex: 0 1 500px;
    min-width: 0;
    max-width: 500px;
  }

  .board-side:not(.my-board) {
    flex: 0 1 220px;
    max-width: 220px;
  }

  .board-side.my-board {
    order: -1;
  }

  .move-lists-sidebar {
    flex: 0 0 340px;
    display: flex;
    flex-direction: row;
    gap: 12px;
    min-width: 0;
  }

  .move-lists-sidebar > :global(*) {
    flex: 1;
    min-width: 0;
    overflow: hidden;
  }

  .board-col.wayback {
    opacity: 0.7;
    filter: saturate(0.5);
  }

  /* Spectators see both boards equally */
  .game-layout.spectating .board-side {
    flex: 0 1 400px;
    max-width: 400px;
  }

  .game-result-bar {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 16px;
    padding: 8px 16px;
    background: var(--surface, #1a1a2e);
    border-radius: 8px;
    border: 1px solid var(--surface-2, #2a2a4a);
    flex-wrap: wrap;
  }

  .game-result-bar.win {
    border-color: #2d6a2d;
    background: rgba(45, 106, 45, 0.15);
  }

  .game-result-bar.loss {
    border-color: #6a2d2d;
    background: rgba(106, 45, 45, 0.15);
  }

  .result-text {
    font-weight: 700;
    font-size: 1rem;
  }

  .result-reason {
    color: var(--text-muted);
    font-weight: 400;
    font-size: 0.85rem;
    margin-left: 6px;
  }

  .result-actions {
    display: flex;
    gap: 8px;
  }


  .resign-area {
    display: flex;
    justify-content: center;
    margin-top: 8px;
  }

  .ready-status {
    color: var(--text-muted);
    font-size: 0.9rem;
    text-align: center;
  }

  .btn-danger {
    background: transparent;
    border: 1px solid var(--accent, #e94560);
    color: var(--accent, #e94560);
    padding: 4px 16px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 0.85rem;
    transition: background 0.15s;
  }

  .btn-danger:hover {
    background: rgba(233, 69, 96, 0.1);
  }

  .resign-banner {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 16px;
    border-radius: 8px;
    font-size: 0.9rem;
  }

  .resign-banner.request {
    background: rgba(233, 69, 96, 0.15);
    color: var(--accent, #e94560);
  }

  .resign-banner.pending {
    background: rgba(255, 255, 255, 0.05);
    color: var(--text-muted, #999);
  }

  .disconnect-banner {
    text-align: center;
    padding: 8px 16px;
    margin-bottom: 12px;
    border-radius: 8px;
    background: rgba(255, 165, 0, 0.15);
    color: #ffa500;
    font-size: 0.9rem;
    font-weight: 600;
  }

  .spectating-banner {
    text-align: center;
    padding: 6px 16px;
    margin-bottom: 12px;
    color: var(--text-muted);
    font-size: 0.9rem;
    font-style: italic;
  }

  .game-spectators {
    text-align: center;
    margin-top: 12px;
  }

  .promotion-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.5);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 100;
    border: none;
    padding: 0;
    margin: 0;
    font: inherit;
    color: inherit;
    cursor: default;
    width: 100%;
    height: 100%;
  }

  .promotion-picker {
    display: flex;
    gap: 4px;
    background: var(--surface, #1a1a2e);
    border: 2px solid var(--surface-2, #2a2a4a);
    border-radius: 12px;
    padding: 8px;
  }

  .promo-btn {
    width: 64px;
    height: 64px;
    border: 2px solid transparent;
    border-radius: 8px;
    background: var(--surface-2, #2a2a4a);
    cursor: pointer;
    padding: 4px;
    transition: border-color 0.15s, background 0.15s;
  }

  .promo-btn:hover {
    border-color: var(--accent, #e94560);
    background: rgba(233, 69, 96, 0.15);
  }

  .promo-piece {
    width: 100%;
    height: 100%;
    background-size: contain;
    background-repeat: no-repeat;
    background-position: center;
  }

  @media (max-width: 1250px) {
    .move-lists-sidebar {
      flex: 0 0 220px;
      flex-direction: column;
    }
  }

  @media (max-width: 900px) {
    .game-layout {
      flex-wrap: wrap;
    }

    .move-lists-sidebar {
      flex: 0 0 100%;
      flex-direction: row;
      gap: 16px;
      justify-content: center;
    }
  }

  /* Mobile */
  @media (max-width: 768px) {
    .game-layout {
      flex-direction: column;
      align-items: center;
    }

    .board-side {
      flex-basis: auto;
      width: 100%;
      max-width: 100%;
    }

    .board-side:not(.my-board) {
      width: 180px;
      max-width: 180px;
    }

    .move-lists-sidebar {
      flex-direction: column;
    }

    .seats {
      flex-direction: column;
    }
  }
</style>
