<script lang="ts">
  import { playMove, playCapture, playCheck, playGameStart, playGameEnd, playReserveMine, playReserveOpponent, playLowTime } from '$lib/game/sounds.js';
</script>

<h1>Sound Test</h1>
<p>Click each button to test.</p>

<div style="display: flex; flex-direction: column; gap: 8px; max-width: 300px; margin: 16px 0;">
  <h2>Board sounds</h2>
  <button onclick={playMove}>Move</button>
  <button onclick={playCapture}>Capture</button>
  <button onclick={playCheck}>Check</button>
  <button onclick={playGameStart}>Game Start</button>
  <button onclick={playGameEnd}>Game End</button>
  <button onclick={playLowTime}>Low Time</button>

  <h2>Reserve sounds</h2>
  <button onclick={playReserveMine}>My reserve gained</button>
  <button onclick={playReserveOpponent}>Opponent reserve gained</button>
</div>
