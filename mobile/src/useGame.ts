// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyMove,
  chooseAiMove,
  createGame,
  isLegalMove,
  type Difficulty,
  type GameState,
} from '@mtt/engine';
import { motion } from '@mtt/theme';

/** The local (same-device) game modes. Online play has its own screen and hook. */
export type Mode = 'two-player' | 'vs-computer';

/** Human is always X in vs-computer; the AI plays O. */
const AI_PLAYER = 'O';

/** How long the AI waits before searching: the longest motion in the design, so every one is done. */
const AI_SETTLE_MS = motion.slow;

interface UseGame {
  state: GameState;
  mode: Mode;
  difficulty: Difficulty;
  /** True while the AI move is being computed (taps are blocked). */
  thinking: boolean;
  /** Attempt to play a cell; ignored if illegal or while the AI is thinking. */
  play: (board: number, cell: number) => void;
  /** Reset to a fresh game in the same mode/difficulty. */
  newGame: () => void;
}

export function useGame(mode: Mode, difficulty: Difficulty): UseGame {
  const [state, setState] = useState<GameState>(createGame);
  // The AI is "thinking" exactly when it is its turn. Derived, not stored, so it can never
  // disagree with the board.
  const thinking = mode === 'vs-computer' && !state.winner && state.currentPlayer === AI_PLAYER;

  // Guard so a deferred AI move from a previous game can't land on a new one.
  const generation = useRef(0);

  const newGame = useCallback(() => {
    generation.current += 1;
    setState(createGame());
  }, []);

  const play = useCallback(
    (board: number, cell: number) => {
      setState((prev) => {
        // Checked against the latest state, so a tap can never be played as the AI's move.
        if (mode === 'vs-computer' && prev.currentPlayer === AI_PLAYER) return prev;
        if (!isLegalMove(prev, board, cell)) return prev;
        return applyMove(prev, board, cell);
      });
    },
    [mode],
  );

  // After any state change in vs-computer mode, let the AI move if it's its turn.
  useEffect(() => {
    if (!thinking) return;

    const myGeneration = generation.current;

    // The search can hold the JS thread for ~250ms. Wait out the move's own animations first
    // (the board emphasis is driven from JS), so they finish and the "thinking…" indicator
    // paints before the thread is busy.
    const timer = setTimeout(() => {
      // Bail if a new game started while we were waiting.
      if (myGeneration !== generation.current) return;
      // Search outside the state updater: updaters must be pure and cheap (React may run them
      // twice), and the search is neither — it takes up to ~250ms and `easy` is random.
      const move = chooseAiMove(state, difficulty);
      if (!move) return;
      // Commit only if the board is still the one that was searched.
      setState((prev) => (prev === state ? applyMove(prev, move.board, move.cell) : prev));
    }, AI_SETTLE_MS);

    return () => clearTimeout(timer);
  }, [thinking, difficulty, state]);

  return { state, mode, difficulty, thinking, play, newGame };
}
