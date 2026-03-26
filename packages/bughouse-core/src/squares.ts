import type { Square, SquareName } from './types.js';

const FILES = 'abcdefgh';
const RANKS = '12345678';

export function squareName(sq: Square): SquareName {
  return FILES[sq % 8] + RANKS[Math.floor(sq / 8)];
}

export function parseSquare(name: SquareName): Square {
  const file = FILES.indexOf(name[0]);
  const rank = RANKS.indexOf(name[1]);
  if (file === -1 || rank === -1) throw new Error(`Invalid square: ${name}`);
  return rank * 8 + file;
}

export function squareFile(sq: Square): number {
  return sq % 8;
}

export function squareRank(sq: Square): number {
  return Math.floor(sq / 8);
}

export function makeSquare(file: number, rank: number): Square {
  return rank * 8 + file;
}

export function isValidSquare(sq: number): sq is Square {
  return sq >= 0 && sq < 64;
}
