// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Difficulty, GameState } from '@mtt/engine';
import { DIFFICULTY_LABEL, applyMove, createGame, isLegalMove } from '@mtt/engine';
import { generateRoomCode, isValidRoomCode, normalizeRoomCode } from '@mtt/protocol';
import { requestAiMove } from './ai/aiClient';
import { Landing } from './components/Landing';
import { GameScreen } from './components/GameScreen';
import { ResultModal } from './components/ResultModal';
import { RulesModal } from './components/RulesModal';
import { OnlineMenu } from './online/OnlineMenu';
import { OnlineGame } from './online/OnlineGame';
import { JoinName } from './online/JoinName';
import {
  getRoomFromUrl,
  getStoredName,
  hasStoredName,
  setRoomInUrl,
  storeName,
} from './online/useOnlineGame';
import { installThemeVars } from './theme';

installThemeVars();

type Mode = 'two-player' | 'vs-computer' | 'online';
type Screen = 'landing' | 'game' | 'online-menu' | 'online-join' | 'online-game';

/** localStorage flag: the rules explainer has auto-shown once already. */
const SEEN_RULES_KEY = 'mtt.seenRules';

/** The human is always X when playing the computer. */
const HUMAN: 'X' = 'X';

export function App() {
  // A `?room=CODE` link (e.g. shared by a friend) auto-joins that room on load.
  // A first-time joiner (no saved name) gets a name-entry step before the board.
  const initialRoom = getRoomFromUrl();
  const initialScreen: Screen = initialRoom
    ? hasStoredName()
      ? 'online-game'
      : 'online-join'
    : 'landing';

  const [screen, setScreen] = useState<Screen>(initialScreen);
  const [mode, setMode] = useState<Mode>(initialRoom ? 'online' : 'two-player');
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [state, setState] = useState<GameState>(createGame);
  // The computer is "thinking" exactly when it is its turn. Derived, not stored: a stored flag
  // can disagree with the board (and once did, leaving the board locked on the human's turn).
  const thinking =
    screen === 'game' &&
    mode === 'vs-computer' &&
    state.winner === null &&
    state.currentPlayer !== HUMAN;
  // Whether the player has dismissed the result dialog (game stays over).
  const [resultDismissed, setResultDismissed] = useState(false);
  // The rules explainer (also openable any time via the "?" button).
  const [rulesOpen, setRulesOpen] = useState(false);

  // Online play: persisted display name + the active room code.
  const [name, setName] = useState(getStoredName);
  const [onlineCode, setOnlineCode] = useState(initialRoom);

  // Bumped on every new game / mode change so an in-flight AI computation from
  // a previous game can detect it is stale and bail out before committing.
  const genRef = useRef(0);
  // Guards the once-per-player auto-open of the rules explainer (belt-and-braces
  // alongside the localStorage flag, in case storage is unavailable).
  const autoShownRef = useRef(false);

  // Open the rules explainer automatically the first time a player starts a game.
  const maybeAutoShowRules = useCallback(() => {
    if (autoShownRef.current) return;
    try {
      if (localStorage.getItem(SEEN_RULES_KEY)) {
        autoShownRef.current = true;
        return;
      }
      localStorage.setItem(SEEN_RULES_KEY, '1');
    } catch {
      // Storage unavailable — the ref still prevents repeat opens this session.
    }
    autoShownRef.current = true;
    setRulesOpen(true);
  }, []);

  const startGame = useCallback(
    (nextMode: 'two-player' | 'vs-computer') => {
      genRef.current += 1;
      setMode(nextMode);
      setState(createGame());
      setResultDismissed(false);
      setScreen('game');
      maybeAutoShowRules();
    },
    [maybeAutoShowRules],
  );

  const resetGame = useCallback(() => {
    genRef.current += 1;
    setState(createGame());
    setResultDismissed(false);
  }, []);

  const goHome = useCallback(() => {
    genRef.current += 1;
    setRoomInUrl(null);
    setScreen('landing');
  }, []);

  const changeName = useCallback((next: string) => {
    setName(next);
    storeName(next);
  }, []);

  const openOnlineMenu = useCallback(() => {
    setMode('online');
    setOnlineCode('');
    setRoomInUrl(null);
    setScreen('online-menu');
  }, []);

  // Host a new room: generate a short code, then connect (the hook joins on open).
  const createOnline = useCallback(() => {
    const code = generateRoomCode();
    setOnlineCode(code);
    setRoomInUrl(code);
    setScreen('online-game');
  }, []);

  const joinOnline = useCallback((code: string) => {
    const normalized = normalizeRoomCode(code);
    if (!isValidRoomCode(normalized)) return;
    setOnlineCode(normalized);
    setRoomInUrl(normalized);
    setScreen('online-game');
  }, []);

  // Leave the active room and return to the online menu (unmounts the hook,
  // which sends `leave` and closes the socket).
  const leaveOnline = useCallback(() => {
    setOnlineCode('');
    setRoomInUrl(null);
    setScreen('online-menu');
  }, []);

  // Apply a human (or 2-player) move. Checked against the latest state inside the updater, so
  // a click can never be played as the computer's move, however the renders interleave.
  const handlePlay = useCallback(
    (board: number, cell: number) => {
      setState((prev) => {
        if (mode === 'vs-computer' && prev.currentPlayer !== HUMAN) return prev;
        if (!isLegalMove(prev, board, cell)) return prev;
        return applyMove(prev, board, cell);
      });
    },
    [mode],
  );

  // Whenever it is the computer's turn, compute its move in a Web Worker so the search never
  // blocks the page. The board is locked meanwhile (`thinking`).
  useEffect(() => {
    if (!thinking) return;

    const gen = genRef.current;
    let cancelled = false;

    // A short floor so the human's mark paints and settles before the reply lands.
    const minDelay = new Promise((resolve) => setTimeout(resolve, 220));
    void Promise.all([requestAiMove(state, difficulty), minDelay]).then(([move]) => {
      // A reset / home / new mode happened while we were thinking — abandon.
      if (cancelled || gen !== genRef.current) return;
      if (!move) return;
      setState((prev) => {
        // Re-validate against the latest state before committing.
        if (gen !== genRef.current) return prev;
        if (!isLegalMove(prev, move.board, move.cell)) return prev;
        return applyMove(prev, move.board, move.cell);
      });
    });

    return () => {
      cancelled = true;
    };
  }, [thinking, state, difficulty]);

  const modeLabel =
    mode === 'two-player'
      ? '2 Players'
      : `vs Computer · ${DIFFICULTY_LABEL[difficulty]}`;

  const result = state.winner; // 'X' | 'O' | 'draw' | null

  return (
    <div className="app">
      {screen === 'landing' && (
        <Landing
          difficulty={difficulty}
          onChangeDifficulty={setDifficulty}
          onStartTwoPlayer={() => startGame('two-player')}
          onStartVsComputer={() => startGame('vs-computer')}
          name={name}
          onChangeName={changeName}
          onPlayOnline={openOnlineMenu}
        />
      )}

      {screen === 'online-menu' && (
        <OnlineMenu
          name={name}
          onChangeName={changeName}
          onCreate={createOnline}
          onJoin={joinOnline}
          onBack={goHome}
        />
      )}

      {screen === 'online-join' && (
        <JoinName
          code={onlineCode}
          name={name}
          onChangeName={changeName}
          onJoin={() => setScreen('online-game')}
          onBack={goHome}
        />
      )}

      {screen === 'online-game' && (
        <OnlineGame
          code={onlineCode}
          name={name}
          onLeave={leaveOnline}
          onGameStart={maybeAutoShowRules}
        />
      )}

      {screen === 'game' && (
        <>
          <GameScreen
            state={state}
            modeLabel={modeLabel}
            thinking={thinking}
            onPlay={handlePlay}
            onReset={resetGame}
            onHome={goHome}
          />
          {result !== null && !resultDismissed && (
            <ResultModal
              outcome={result}
              state={state}
              onPlayAgain={resetGame}
              onHome={goHome}
              onDismiss={() => setResultDismissed(true)}
            />
          )}
        </>
      )}

      {rulesOpen && <RulesModal onClose={() => setRulesOpen(false)} />}
    </div>
  );
}
