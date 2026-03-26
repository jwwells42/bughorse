/**
 * Game sound effects.
 * All sounds are pre-bundled mp3 files from static/sounds/.
 * Served from the same origin — no external requests.
 */

const cache = new Map<string, HTMLAudioElement>();

function playFile(path: string, volume = 0.5): void {
  let audio = cache.get(path);
  if (!audio) {
    audio = new Audio(path);
    cache.set(path, audio);
  }
  audio.volume = volume;
  audio.currentTime = 0;
  audio.play().catch(() => {});
}

export function playMove(): void {
  playFile('/sounds/move.mp3', 0.5);
}

export function playCapture(): void {
  playFile('/sounds/capture.mp3', 0.6);
}

export function playCheck(): void {
  playFile('/sounds/check.mp3', 0.5);
}

export function playGameStart(): void {
  playFile('/sounds/game-start.mp3', 0.5);
}

export function playGameEnd(): void {
  playFile('/sounds/game-end.mp3', 0.5);
}

export function playReserveMine(): void {
  playFile('/sounds/reserve-mine.mp3', 0.8);
}

export function playReserveOpponent(): void {
  playFile('/sounds/reserve-opponent.mp3', 0.6);
}

export function playLowTime(): void {
  playFile('/sounds/low-time.mp3', 0.4);
}
