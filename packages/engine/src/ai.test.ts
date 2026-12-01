// SPDX-License-Identifier: MIT

import { describe, it, expect } from 'vitest';
import { applyMove, createGame, getLegalMoves, outcomeOf } from './engine';
import { chooseAiMove, evaluatePosition, searchBestMove } from './ai';
import type { Cell, GameState, Player } from './types';

const WIN = 1_000_000;

/** Deterministic PRNG so every run sees the same positions. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A position reached by `plies` random legal moves (or the last one before the game ended). */
function randomPosition(seed: number, plies: number): GameState {
  const r = rng(seed);
  let s = createGame();
  for (let i = 0; i < plies; i += 1) {
    const moves = getLegalMoves(s);
    const m = moves[Math.floor(r() * moves.length)];
    const next = applyMove(s, m.board, m.cell);
    if (next.winner) break;
    s = next;
  }
  return s;
}

/** A random game played to its end, then rewound `back` plies. */
function endgamePosition(seed: number, back: number): GameState {
  const r = rng(seed);
  const history = [createGame()];
  while (!history[history.length - 1].winner) {
    const s = history[history.length - 1];
    const moves = getLegalMoves(s);
    const m = moves[Math.floor(r() * moves.length)];
    history.push(applyMove(s, m.board, m.cell));
  }
  return history[Math.max(0, history.length - 1 - back)];
}

/**
 * The specification the fast search must match: plain minimax, no pruning, no tables, written
 * only with the public rules (`applyMove` / `getLegalMoves`) and the static evaluation.
 */
function reference(state: GameState, depth: number, ply: number, me: Player): number {
  if (state.winner === 'draw') return 0;
  if (state.winner) return state.winner === me ? WIN - ply : -(WIN - ply);
  if (depth === 0) return evaluatePosition(state, me);
  const values = getLegalMoves(state).map((m) =>
    reference(applyMove(state, m.board, m.cell), depth - 1, ply + 1, me),
  );
  return state.currentPlayer === me ? Math.max(...values) : Math.min(...values);
}

/** Build a position from nine 9-char rows ('X' / 'O' / '.'), deriving board winners. */
function position(rows: string[], currentPlayer: Player, activeBoard: number | null): GameState {
  const boards = rows.map((row) => {
    const cells = [...row].map((c) => (c === '.' ? null : c)) as Cell[];
    return { cells, winner: outcomeOf(cells) };
  });
  return { boards, currentPlayer, activeBoard, winner: null, lastMove: null };
}

const EMPTY = '.........';
const X_WON = 'XXX......';
const O_WON = 'OOO......';
const DRAWN = 'XOXXOOOXX';

describe('hard search matches plain minimax', () => {
  // Early, middle and late positions; forced boards and free moves; both players to move.
  const cases: [seed: number, plies: number, depth: number][] = [
    [1, 0, 2],
    [2, 7, 3],
    [3, 16, 3],
    [4, 25, 3],
    [5, 34, 4],
    [6, 43, 4],
    [7, 52, 5],
    [8, 60, 6],
    [9, 41, 4],
    [10, 30, 3],
  ];

  // Endgames, where boards fill up, moves go free, transpositions appear and draws are decided:
  // each is a random game rewound a few plies from its end, searched past that end.
  const endgames: [seed: number, back: number, depth: number][] = [
    [21, 5, 5],
    [22, 6, 5],
    [23, 7, 5],
    [24, 8, 5],
    [25, 9, 5],
    [26, 10, 5],
    [27, 12, 4],
    [28, 14, 4],
  ];

  it.each(cases)('seed %i after %i plies, depth %i', (seed, plies, depth) => {
    check(randomPosition(seed, plies), depth);
  });

  it.each(endgames)('seed %i, %i plies before the end, depth %i', (seed, back, depth) => {
    check(endgamePosition(seed, back), depth);
  });

  function check(s: GameState, depth: number): void {
    const found = searchBestMove(s, { maxDepth: depth, maxNodes: Infinity, maxTimeMs: Infinity })!;
    const me = s.currentPlayer;

    // The value is the true minimax value at the depth it reports…
    expect(found.value).toBe(reference(s, found.depth, 0, me));
    // …and the move it plays really achieves that value.
    const after = applyMove(s, found.move.board, found.move.cell);
    expect(reference(after, found.depth - 1, 1, me)).toBe(found.value);
    // It stops short of `maxDepth` only once the result is settled.
    if (found.depth < depth) {
      expect(reference(s, depth, 0, me)).toBe(found.value);
    }
  }
});

describe('evaluatePosition', () => {
  it('is zero for an empty board and antisymmetric between the players', () => {
    expect(evaluatePosition(createGame(), 'X')).toBe(0);
    const s = randomPosition(11, 30);
    expect(evaluatePosition(s, 'X')).toBe(-evaluatePosition(s, 'O'));
  });

  it('counts two claimed boards in a line as a meta threat while the third is open', () => {
    const open = position([X_WON, X_WON, EMPTY, EMPTY, EMPTY, EMPTY, EMPTY, EMPTY, EMPTY], 'O', null);
    const noLine = position([X_WON, EMPTY, EMPTY, EMPTY, EMPTY, X_WON, EMPTY, EMPTY, EMPTY], 'O', null);
    // Boards 0+1 (weights 3+2) vs boards 0+5 (weights 3+2): same material, one has the open line.
    expect(evaluatePosition(open, 'X') - evaluatePosition(noLine, 'X')).toBe(30);
  });

  it('does not count a meta line whose third board is drawn — it can never be completed', () => {
    const dead = position([X_WON, X_WON, DRAWN, EMPTY, EMPTY, EMPTY, EMPTY, EMPTY, EMPTY], 'O', null);
    const noLine = position([X_WON, EMPTY, DRAWN, EMPTY, EMPTY, X_WON, EMPTY, EMPTY, EMPTY], 'O', null);
    expect(evaluatePosition(dead, 'X')).toBe(evaluatePosition(noLine, 'X'));
  });

  it('does not count a meta line the opponent has blocked', () => {
    const blocked = position([X_WON, X_WON, O_WON, EMPTY, EMPTY, EMPTY, EMPTY, EMPTY, EMPTY], 'O', null);
    // X: 10*(3+2) = 50, O: 10*3 = 30, no open meta line for either side.
    expect(evaluatePosition(blocked, 'X')).toBe(20);
  });
});

describe('hard search limits and strength', () => {
  it('is deterministic under a node budget and looks well ahead', () => {
    const limits = { maxNodes: 100_000, maxTimeMs: Infinity };
    const a = searchBestMove(createGame(), limits)!;
    const b = searchBestMove(createGame(), limits)!;
    expect(a).toEqual(b);
    // The allocation-per-node search this replaced completed ~3 plies on this budget.
    expect(a.depth).toBeGreaterThanOrEqual(5);
  });

  it('respects maxDepth', () => {
    const r = searchBestMove(createGame(), { maxDepth: 2, maxNodes: Infinity, maxTimeMs: Infinity })!;
    expect(r.depth).toBe(2);
  });

  it('returns null when the game is over', () => {
    const s = createGame();
    s.winner = 'draw';
    expect(searchBestMove(s)).toBeNull();
  });

  it('plays a forced win it can see, and reports it as proven', () => {
    // X holds boards 0 and 1 and is forced into board 2, one mark short of taking it.
    const s = position(
      [X_WON, X_WON, 'XX.......', EMPTY, EMPTY, EMPTY, EMPTY, EMPTY, EMPTY],
      'X',
      2,
    );
    const r = searchBestMove(s, { maxNodes: 10_000, maxTimeMs: Infinity })!;
    expect(r.move).toEqual({ board: 2, cell: 2 });
    expect(r.value).toBe(WIN - 1);
    expect(r.depth).toBe(1); // stopped as soon as the win was proven
  });

  it('medium is a real middle: it beats easy and loses to hard', () => {
    const play = (x: 'easy' | 'medium' | 'hard', o: 'easy' | 'medium' | 'hard', seed: number) => {
      const r = rng(seed);
      let s = createGame();
      // A few random opening moves so the games differ.
      for (let i = 0; i < 4; i += 1) {
        const moves = getLegalMoves(s);
        const m = moves[Math.floor(r() * moves.length)];
        s = applyMove(s, m.board, m.cell);
      }
      while (!s.winner) {
        const who = s.currentPlayer === 'X' ? x : o;
        const m = chooseAiMove(s, who, r, { maxNodes: 50_000, maxTimeMs: Infinity })!;
        s = applyMove(s, m.board, m.cell);
      }
      return s.winner;
    };

    let mediumOverEasy = 0;
    let hardOverMedium = 0;
    for (let g = 0; g < 6; g += 1) {
      if (play('medium', 'easy', 200 + g) === 'X') mediumOverEasy += 1;
      if (play('easy', 'medium', 300 + g) === 'O') mediumOverEasy += 1;
      if (play('hard', 'medium', 400 + g) === 'X') hardOverMedium += 1;
      if (play('medium', 'hard', 500 + g) === 'O') hardOverMedium += 1;
    }
    expect(mediumOverEasy).toBeGreaterThanOrEqual(10);
    expect(hardOverMedium).toBeGreaterThanOrEqual(10);
  });

  it('medium never looks more than two plies ahead, whatever limits it is given', () => {
    // A position where depth 2 and a deep search choose differently would be brittle to pin;
    // instead check the cap directly: medium's move is exactly the depth-2 search's move.
    for (const seed of [31, 32, 33, 34]) {
      const s = randomPosition(seed, 20);
      const capped = searchBestMove(s, { maxDepth: 2, maxNodes: Infinity, maxTimeMs: Infinity })!.move;
      const wins = getLegalMoves(s).some((m) => applyMove(s, m.board, m.cell).winner === s.currentPlayer);
      if (wins) continue; // an immediate win is taken before any search
      expect(chooseAiMove(s, 'medium', Math.random, { maxDepth: 9, maxTimeMs: Infinity })).toEqual(capped);
    }
  });

  it('beats the easy AI from both seats', () => {
    for (const hardSeat of ['X', 'O'] as const) {
      for (let game = 0; game < 4; game += 1) {
        const r = rng(100 + game);
        let s = createGame();
        while (!s.winner) {
          const m =
            s.currentPlayer === hardSeat
              ? chooseAiMove(s, 'hard', r, { maxNodes: 20_000, maxTimeMs: Infinity })!
              : chooseAiMove(s, 'easy', r)!;
          s = applyMove(s, m.board, m.cell);
        }
        expect(s.winner).toBe(hardSeat);
      }
    }
  });
});
