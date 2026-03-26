<script lang="ts">
  import { onDestroy } from 'svelte';
  import { playLowTime } from '$lib/game/sounds.js';

  let {
    timeMs = 0,
    running = false,
    alertLowTime = false,
    initialTimeMs = 180000,
  } = $props();

  let display = $state('0:00');
  let interval: ReturnType<typeof setInterval> | undefined;
  let lowTimePlayed = false;

  function formatTime(ms: number): string {
    const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  }

  // Percentage-based thresholds (like Lichess)
  let audioThreshold = $derived(initialTimeMs * 0.1);  // 10% of initial time
  let visualThreshold = $derived(initialTimeMs * 0.2); // 20% of initial time

  $effect(() => {
    // Read reactive deps
    const ms = timeMs;
    const isRunning = running;

    display = formatTime(ms);
    // Reset low-time alert when clock resets (new game)
    if (ms > audioThreshold) lowTimePlayed = false;

    if (isRunning) {
      const start = Date.now();
      const startVal = ms;
      const threshold = audioThreshold;
      const id = setInterval(() => {
        const elapsed = Date.now() - start;
        const remaining = Math.max(0, startVal - elapsed);
        display = formatTime(remaining);
        if (alertLowTime && !lowTimePlayed && remaining <= threshold && remaining > 0) {
          lowTimePlayed = true;
          playLowTime();
        }
      }, 100);

      // Svelte 5 $effect cleanup: runs before next re-run and on destroy
      return () => clearInterval(id);
    }
  });

  onDestroy(() => {
    if (interval) clearInterval(interval);
  });
</script>

<div class="clock" class:running class:low={timeMs < visualThreshold}>
  {display}
</div>

<style>
  .clock {
    font-family: 'JetBrains Mono', 'Fira Code', monospace;
    font-size: 1.5rem;
    font-weight: bold;
    padding: 6px 14px;
    border-radius: 6px;
    background: var(--clock-bg, #1a1a1a);
    color: var(--clock-color, #ccc);
    text-align: center;
    min-width: 4em;
  }

  .clock.running {
    background: var(--clock-active-bg, #2d4a2d);
    color: var(--clock-active-color, #fff);
  }

  .clock.low {
    color: var(--clock-low-color, #ff4444);
  }

  .clock.low.running {
    background: var(--clock-low-bg, #4a2d2d);
  }
</style>
