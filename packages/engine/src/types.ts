// SPDX-License-Identifier: MIT

/**
 * Core types for Ultimate / Meta Tic-Tac-Toe.
 *
 * Indexing convention (matches the original Android app, re-based to 0):
 * sub-boards and cells are numbered 0..8 in row-major order:
 *
 *   0 | 1 | 2
 *   --+---+--
 *   3 | 4 | 5
 *   --+---+--
 *   6 | 7 | 8
 */

export type Player = 'X' | 'O';

/** A single cell: a player's mark, or empty. */
export type Cell = Player | null;

/** Outcome of a sub-board or the meta-board: a winner, a draw, or still undecided. */
export type Outcome = Player | 'draw' | null;

export interface SubBoard {
  /** 9 cells, row-major (0..8). */
  cells: Cell[];
  /** `null` = ongoing, `'X'`/`'O'` = won, `'draw'` = full with no winner. */
  winner: Outcome;
}

export interface Move {
  /** Sub-board index, 0..8 (row-major). */
  board: number;
  /** Cell index within the sub-board, 0..8 (row-major). */
  cell: number;
}

export interface GameState {
  /** The nine sub-boards, row-major. */
  boards: SubBoard[];
  /** Whose turn it is. X always moves first. */
  currentPlayer: Player;
  /**
   * The sub-board the next move must be played in, or `null` to mean
   * "any unfinished board" (the free-move exception).
   */
  activeBoard: number | null;
  /** Meta result: `null` ongoing, `'X'`/`'O'` winner, or `'draw'`. */
  winner: Outcome;
  /** The most recent move, or `null` before any move. */
  lastMove: Move | null;
}

/**
 * `easy` plays at random, `medium` looks two plies ahead (its move and your reply), `hard`
 * searches as deep as its time allows.
 */
export type Difficulty = 'easy' | 'medium' | 'hard';

/** Every difficulty, weakest first — the order to offer them in. */
export const DIFFICULTIES: readonly Difficulty[] = ['easy', 'medium', 'hard'];

/** Display names for the difficulties. */
export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
};
