// SPDX-License-Identifier: MIT

import { applyMove, getLegalMoves, LINES } from './engine';
import type { Difficulty, GameState, Move, Player } from './types';

/**
 * The AI.
 *
 * `easy` picks at random. `hard` is an iterative-deepening negamax with alpha-beta. The search
 * does not go through the immutable `applyMove`: it loads the position once into flat typed
 * arrays and makes / unmakes moves in place, so a node costs a few array writes instead of an
 * allocation. Sub-board outcomes and threat counts come from lookup tables indexed by the board's
 * base-3 code, and a best-move table gives each iteration the previous one's move ordering.
 *
 * The public rules (`engine.ts`) stay the single source of truth: `ai.test.ts` checks this search
 * against a plain minimax written only with `applyMove` / `getLegalMoves`.
 */

const WIN_SCORE = 1_000_000;
/** Any score at or beyond this is a proven win (or, negated, a proven loss). */
const WIN_THRESHOLD = WIN_SCORE - 1_000;
const INF = 2 * WIN_SCORE;

/** Positional weights (center is most valuable, then corners, then edges). */
const POS_WEIGHT = [3, 2, 3, 2, 4, 2, 3, 2, 3];

/** Bounds on the `hard` search. Whichever runs out first ends it. */
export interface AiLimits {
  /** Maximum positions visited per move (deterministic). Default 1,500,000. */
  maxNodes?: number;
  /**
   * Wall-clock cap per move in ms, so slow devices stay responsive. Default 250.
   * Pass `Infinity` for fully deterministic play (e.g. in tests).
   */
  maxTimeMs?: number;
  /** Deepest iteration to attempt. Default: no cap (the other limits end the search). */
  maxDepth?: number;
}

/**
 * How far `medium` looks ahead: its own move and the opponent's reply. Measured over 40 games
 * from random openings, this beats `easy` 39–1 and loses to `hard` 20–0 — it will not blunder
 * a board in one move, but a two-move plan gets past it.
 */
const MEDIUM_DEPTH = 2;

const DEFAULT_MAX_NODES = 1_500_000;
const DEFAULT_MAX_TIME_MS = 250;

/** What a `hard` search found. */
export interface SearchResult {
  move: Move;
  /** Score of `move` for the player to move; `>= 999_000` is a proven win, `<= -999_000` a loss. */
  value: number;
  /** The deepest fully completed iteration — the one `move` and `value` come from. */
  depth: number;
  /** Positions visited. */
  nodes: number;
}

// ---------------------------------------------------------------------------------------------
// Lookup tables (built once, on first use)
// ---------------------------------------------------------------------------------------------

const X = 1;
const O = 2;
const DRAW = 3;

const POW3 = [1, 3, 9, 27, 81, 243, 729, 2187, 6561];
const BOARD_CODES = 19683; // 3^9

/** Sub-board outcome by base-3 code: 0 ongoing, 1 X, 2 O, 3 draw. */
let OUTCOME: Uint8Array;
/** Open two-in-a-rows for X minus those for O, by base-3 code. */
let THREAT_DIFF: Int8Array;

/** Cells in search order: best positional weight first, row-major among equals. */
const CELL_ORDER = [...POS_WEIGHT.keys()].sort((a, b) => POS_WEIGHT[b] - POS_WEIGHT[a]);
/** All 81 moves (`board * 9 + cell`) in search order, for a free move. */
const FREE_ORDER = [...Array(81).keys()].sort(
  (a, b) =>
    POS_WEIGHT[(b / 9) | 0] + POS_WEIGHT[b % 9] - (POS_WEIGHT[(a / 9) | 0] + POS_WEIGHT[a % 9]),
);

const TT_BITS = 17;
const TT_SIZE = 1 << TT_BITS;
const TT_MASK = TT_SIZE - 1;
const NO_MOVE = 255;

// Zobrist keys, as two independent 32-bit halves (a 64-bit key without BigInt).
let Z_CELL_LO: Int32Array;
let Z_CELL_HI: Int32Array;
let Z_ACTIVE_LO: Int32Array;
let Z_ACTIVE_HI: Int32Array;
let Z_SIDE_LO = 0;
let Z_SIDE_HI = 0;

// Best-move table: for each position seen (keyed by its Zobrist hash), the move that searched
// best. Shared across calls and wiped at the start of each search. It stores no scores — the same
// position is almost never reached by two move orders in this game (each move dictates the next
// board), so reusing values would buy nothing; ordering is where the speed comes from.
let ttLo: Int32Array;
let ttHi: Int32Array;
let ttMove: Uint8Array;

function initTables(): void {
  if (OUTCOME) return;

  OUTCOME = new Uint8Array(BOARD_CODES);
  THREAT_DIFF = new Int8Array(BOARD_CODES);
  const cells = new Uint8Array(9);
  for (let code = 0; code < BOARD_CODES; code += 1) {
    let rest = code;
    let filled = 0;
    for (let i = 0; i < 9; i += 1) {
      cells[i] = rest % 3;
      rest = (rest / 3) | 0;
      if (cells[i] !== 0) filled += 1;
    }
    let winner = 0;
    let diff = 0;
    for (const [a, b, c] of LINES) {
      const xs = (cells[a] === X ? 1 : 0) + (cells[b] === X ? 1 : 0) + (cells[c] === X ? 1 : 0);
      const os = (cells[a] === O ? 1 : 0) + (cells[b] === O ? 1 : 0) + (cells[c] === O ? 1 : 0);
      if (xs === 3 && winner === 0) winner = X;
      if (os === 3 && winner === 0) winner = O;
      if (xs === 2 && os === 0) diff += 1;
      if (os === 2 && xs === 0) diff -= 1;
    }
    OUTCOME[code] = winner !== 0 ? winner : filled === 9 ? DRAW : 0;
    THREAT_DIFF[code] = diff;
  }

  // Fixed seed: the keys only need to be well mixed, and a constant keeps searches reproducible.
  let seed = 0x9e3779b9;
  const next = (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) | 0;
  };
  const fill = (n: number): Int32Array => Int32Array.from({ length: n }, next);
  Z_CELL_LO = fill(2 * 81);
  Z_CELL_HI = fill(2 * 81);
  Z_ACTIVE_LO = fill(10);
  Z_ACTIVE_HI = fill(10);
  Z_SIDE_LO = next();
  Z_SIDE_HI = next();

  ttLo = new Int32Array(TT_SIZE);
  ttHi = new Int32Array(TT_SIZE);
  ttMove = new Uint8Array(TT_SIZE);
}

// ---------------------------------------------------------------------------------------------
// Mutable search position
// ---------------------------------------------------------------------------------------------

const side = (p: Player): number => (p === 'X' ? X : O);

class Search {
  /** 81 cells (`board * 9 + cell`): 0 empty, 1 X, 2 O. */
  private readonly cells = new Uint8Array(81);
  /** Base-3 code of each sub-board (indexes the lookup tables). */
  private readonly code = new Int32Array(9);
  /** Outcome of each sub-board: 0 ongoing, 1 X, 2 O, 3 draw. */
  private readonly won = new Uint8Array(9);
  private finished = 0;
  /** Forced sub-board, or -1 for a free move. */
  private active = -1;
  private player = X;
  /** Game result: 0 ongoing, 1 X, 2 O, 3 draw. */
  private result = 0;
  private hashLo = 0;
  private hashHi = 0;

  /** Move lists, one 81-slot row per ply. */
  private readonly moveBuf = new Uint8Array(82 * 81);

  nodes = 0;
  aborted = false;
  /** Set when a node was cut off at depth 0 — i.e. the iteration did not see every line end. */
  horizon = false;
  maxNodes = Infinity;
  deadline = Infinity;

  constructor(state: GameState) {
    initTables();
    for (let b = 0; b < 9; b += 1) {
      const src = state.boards[b].cells;
      for (let c = 0; c < 9; c += 1) {
        const v = src[c];
        if (v === null) continue;
        const p = side(v);
        this.cells[b * 9 + c] = p;
        this.code[b] += p * POW3[c];
        this.hashLo ^= Z_CELL_LO[(p - 1) * 81 + b * 9 + c];
        this.hashHi ^= Z_CELL_HI[(p - 1) * 81 + b * 9 + c];
      }
      // The state's own verdict is authoritative (it equals OUTCOME[code] for any reachable state).
      const w = state.boards[b].winner;
      this.won[b] = w === null ? 0 : w === 'draw' ? DRAW : side(w);
      if (this.won[b] !== 0) this.finished += 1;
    }
    const ab = state.activeBoard;
    this.active = ab !== null && this.won[ab] === 0 ? ab : -1;
    this.player = side(state.currentPlayer);
    this.hashLo ^= Z_ACTIVE_LO[this.active + 1];
    this.hashHi ^= Z_ACTIVE_HI[this.active + 1];
    if (this.player === O) {
      this.hashLo ^= Z_SIDE_LO;
      this.hashHi ^= Z_SIDE_HI;
    }
    if (state.winner) this.result = state.winner === 'draw' ? DRAW : side(state.winner);
  }

  /** Whether `p` holds a full meta line through sub-board `b`. */
  private metaLineThrough(b: number, p: number): boolean {
    const w = this.won;
    for (const [a, m, c] of LINES) {
      if ((a === b || m === b || c === b) && w[a] === p && w[m] === p && w[c] === p) return true;
    }
    return false;
  }

  /** Play `m` (`board * 9 + cell`) for the side to move. Undo with {@link unmake}. */
  make(m: number): void {
    const b = (m / 9) | 0;
    const c = m - b * 9;
    const p = this.player;

    this.cells[m] = p;
    this.code[b] += p * POW3[c];
    this.hashLo ^= Z_CELL_LO[(p - 1) * 81 + m] ^ Z_ACTIVE_LO[this.active + 1] ^ Z_SIDE_LO;
    this.hashHi ^= Z_CELL_HI[(p - 1) * 81 + m] ^ Z_ACTIVE_HI[this.active + 1] ^ Z_SIDE_HI;

    const w = OUTCOME[this.code[b]];
    if (w !== 0) {
      this.won[b] = w;
      this.finished += 1;
      if (w !== DRAW && this.metaLineThrough(b, p)) this.result = p;
      else if (this.finished === 9) this.result = DRAW;
    }

    this.active = this.result !== 0 || this.won[c] !== 0 ? -1 : c;
    this.hashLo ^= Z_ACTIVE_LO[this.active + 1];
    this.hashHi ^= Z_ACTIVE_HI[this.active + 1];
    this.player = 3 - p;
  }

  /** Undo {@link make}; the caller hands back the `active` board and hash it saved beforehand. */
  unmake(m: number, active: number, hashLo: number, hashHi: number): void {
    const b = (m / 9) | 0;
    const c = m - b * 9;
    const p = 3 - this.player;

    if (this.won[b] !== 0) {
      // A finished board is never played in, so this move is the one that finished it.
      this.won[b] = 0;
      this.finished -= 1;
    }
    this.result = 0;
    this.cells[m] = 0;
    this.code[b] -= p * POW3[c];
    this.active = active;
    this.hashLo = hashLo;
    this.hashHi = hashHi;
    this.player = p;
  }

  /**
   * Static score from X's point of view: claimed sub-boards (weighted by position), open
   * two-in-a-rows inside live sub-boards, and — worth far more — open two-in-a-rows on the meta
   * board. A meta line is open only if its third board can still be won: a drawn board kills it.
   */
  evalForX(): number {
    const won = this.won;
    let score = 0;
    for (let b = 0; b < 9; b += 1) {
      const w = won[b];
      if (w === X) score += 10 * POS_WEIGHT[b];
      else if (w === O) score -= 10 * POS_WEIGHT[b];
      else if (w === 0) score += 2 * THREAT_DIFF[this.code[b]];
    }
    for (const [a, b, c] of LINES) {
      const wa = won[a];
      const wb = won[b];
      const wc = won[c];
      if (wa === DRAW || wb === DRAW || wc === DRAW) continue;
      const xs = (wa === X ? 1 : 0) + (wb === X ? 1 : 0) + (wc === X ? 1 : 0);
      const os = (wa === O ? 1 : 0) + (wb === O ? 1 : 0) + (wc === O ? 1 : 0);
      if (xs === 2 && os === 0) score += 30;
      else if (os === 2 && xs === 0) score -= 30;
    }
    return score;
  }

  /** Write the legal moves for `ply` into its row of `moveBuf`, `first` leading; returns the count. */
  private generate(ply: number, first: number): number {
    const base = ply * 81;
    const buf = this.moveBuf;
    const cells = this.cells;
    let n = 0;
    if (first !== NO_MOVE && this.isLegal(first)) buf[base + n++] = first;
    if (this.active >= 0) {
      const off = this.active * 9;
      for (let i = 0; i < 9; i += 1) {
        const m = off + CELL_ORDER[i];
        if (cells[m] === 0 && m !== first) buf[base + n++] = m;
      }
    } else {
      const won = this.won;
      for (let i = 0; i < 81; i += 1) {
        const m = FREE_ORDER[i];
        if (cells[m] === 0 && won[(m / 9) | 0] === 0 && m !== first) buf[base + n++] = m;
      }
    }
    return n;
  }

  private isLegal(m: number): boolean {
    if (m > 80 || this.cells[m] !== 0) return false;
    const b = (m / 9) | 0;
    return this.active >= 0 ? b === this.active : this.won[b] === 0;
  }

  /** The legal moves at the root, in search order. */
  rootMoves(): number[] {
    const n = this.generate(0, NO_MOVE);
    return Array.from(this.moveBuf.subarray(0, n));
  }

  saved(): [number, number, number] {
    return [this.active, this.hashLo, this.hashHi];
  }

  /**
   * Negamax with alpha-beta: the score of the position for the side to move, searched `depth`
   * plies further. `ply` is the distance from the root; wins are scored `WIN_SCORE - ply` so the
   * quickest win and the slowest loss are preferred. Once a limit is hit it sets `aborted` and
   * every value returned after that is meaningless.
   */
  search(depth: number, ply: number, alpha: number, beta: number): number {
    if (this.aborted) return 0;
    this.nodes += 1;
    // Check the clock only every 1024 nodes — Date.now() is not free.
    if (
      this.nodes > this.maxNodes ||
      ((this.nodes & 1023) === 0 && Date.now() > this.deadline)
    ) {
      this.aborted = true;
      return 0;
    }
    // The game can only have just been ended by the previous mover, so the side to move lost.
    if (this.result !== 0) return this.result === DRAW ? 0 : -(WIN_SCORE - ply);
    if (depth === 0) {
      this.horizon = true;
      return this.player === X ? this.evalForX() : -this.evalForX();
    }

    const lo = this.hashLo;
    const hi = this.hashHi;
    const slot = lo & TT_MASK;
    // The move that was best here in the previous (shallower) iteration is tried first: it is
    // usually still best, and a good first move is what makes alpha-beta prune. `generate`
    // re-checks legality, so a (vanishingly unlikely) key collision costs nothing but ordering.
    const first = ttLo[slot] === lo && ttHi[slot] === hi ? ttMove[slot] : NO_MOVE;

    const active = this.active;
    const n = this.generate(ply, first);
    const base = ply * 81;
    let best = -INF;
    let bestMove = NO_MOVE;
    for (let i = 0; i < n; i += 1) {
      const m = this.moveBuf[base + i];
      this.make(m);
      const v = -this.search(depth - 1, ply + 1, -beta, -alpha);
      this.unmake(m, active, lo, hi);
      if (this.aborted) return 0;
      if (v > best) {
        best = v;
        bestMove = m;
        if (v > alpha) alpha = v;
        if (alpha >= beta) break;
      }
    }

    ttLo[slot] = lo;
    ttHi[slot] = hi;
    ttMove[slot] = bestMove;
    return best;
  }
}

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

/**
 * Static (no look-ahead) heuristic score of an unfinished position from `me`'s point of view.
 * Exposed for tests and analysis; `chooseAiMove` is the entry point for playing.
 */
export function evaluatePosition(state: GameState, me: Player): number {
  const x = new Search(state).evalForX();
  return me === 'X' ? x : -x;
}

/**
 * Run the `hard` search and report what it found. Returns `null` when there are no legal moves.
 *
 * Iterative deepening: every candidate move is searched to depth 1, then all to depth 2, and so
 * on until a {@link AiLimits limit} runs out. The result comes from the deepest *completed*
 * depth, so candidates are always compared at equal depth.
 */
export function searchBestMove(state: GameState, limits: AiLimits = {}): SearchResult | null {
  const s = new Search(state);
  let ordered = state.winner ? [] : s.rootMoves();
  if (ordered.length === 0) return null;

  s.maxNodes = limits.maxNodes ?? DEFAULT_MAX_NODES;
  s.deadline = Date.now() + (limits.maxTimeMs ?? DEFAULT_MAX_TIME_MS);
  const maxDepth = Math.min(limits.maxDepth ?? 81, 81);
  ttMove.fill(NO_MOVE);

  const [active, lo, hi] = s.saved();
  let best = ordered[0];
  let value = 0;
  let completed = 0;

  for (let depth = 1; depth <= maxDepth; depth += 1) {
    let iterBest = ordered[0];
    let iterVal = -INF;
    s.horizon = false;

    for (const m of ordered) {
      s.make(m);
      const val = -s.search(depth - 1, 1, -INF, -iterVal);
      s.unmake(m, active, lo, hi);
      if (s.aborted) break;
      if (val > iterVal) {
        iterVal = val;
        iterBest = m;
      }
    }

    // An interrupted iteration compared moves at unequal depths — discard it.
    if (s.aborted) break;
    best = iterBest;
    value = iterVal;
    completed = depth;
    // Stop once the outcome is proven, or every line reached the end of the game: deeper
    // iterations could not change the answer.
    if (iterVal >= WIN_THRESHOLD || iterVal <= -WIN_THRESHOLD || !s.horizon) break;
    // Search the current best first next time: tighter alpha-beta bounds, faster iterations.
    ordered = [iterBest, ...ordered.filter((m) => m !== iterBest)];
  }

  return {
    move: { board: (best / 9) | 0, cell: best % 9 },
    value: value === 0 ? 0 : value, // negamax can produce -0
    depth: completed,
    nodes: s.nodes,
  };
}

/**
 * Choose a move for the current player.
 *
 * - `easy`   — mostly random among legal moves (but always grabs an immediate win). Beatable.
 * - `medium` — the `hard` search, but only two plies deep: sound one move at a time, no plans.
 * - `hard`   — {@link searchBestMove}: iterative-deepening alpha-beta, bounded by {@link AiLimits}.
 *
 * Returns `null` only when there are no legal moves (the game is over). `rng` is injectable
 * for deterministic testing.
 */
export function chooseAiMove(
  state: GameState,
  difficulty: Difficulty = 'hard',
  rng: () => number = Math.random,
  limits: AiLimits = {},
): Move | null {
  const moves = getLegalMoves(state);
  if (moves.length === 0) return null;

  const me = state.currentPlayer;

  // Always take an immediate game-winning move, regardless of difficulty.
  for (const m of moves) {
    if (applyMove(state, m.board, m.cell).winner === me) return m;
  }

  if (difficulty === 'easy') {
    return moves[Math.floor(rng() * moves.length)];
  }

  const bounded =
    difficulty === 'medium'
      ? { ...limits, maxDepth: Math.min(limits.maxDepth ?? MEDIUM_DEPTH, MEDIUM_DEPTH) }
      : limits;
  return searchBestMove(state, bounded)?.move ?? moves[0];
}
