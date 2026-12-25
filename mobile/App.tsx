// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { palette } from '@mtt/theme';
import type { Difficulty } from '@mtt/engine';
import { LandingScreen } from './src/screens/LandingScreen';
import { GameScreen } from './src/screens/GameScreen';
import { JoinNameScreen } from './src/screens/JoinNameScreen';
import { OnlineMenuScreen } from './src/screens/OnlineMenuScreen';
import { OnlineGameScreen } from './src/screens/OnlineGameScreen';
import { TurnstileModal } from './src/components/TurnstileModal';
import type { Mode } from './src/useGame';
import {
  IS_DEV_SERVER,
  exchangeTurnstileToken,
  hasSessionToken,
  sessionTokenExpiresAt,
} from './src/online/auth';
import { loadName, saveName } from './src/online/identity';
import { parseRoomFromUrl } from './src/online/links';

type Screen =
  | { name: 'landing' }
  | { name: 'game'; mode: Mode }
  | { name: 'online-menu' }
  | { name: 'join-name'; code: string }
  | { name: 'online-game'; code: string };

/**
 * The sign-in gate. `code` is the room to enter once a session token is minted, or `null` when
 * refreshing the token for the room we are already in.
 */
type Gate =
  | { phase: 'hidden' }
  | { phase: 'challenging'; code: string | null; attempt: number }
  | { phase: 'failed'; code: string | null; attempt: number };

const GATE_HIDDEN: Gate = { phase: 'hidden' };

/** How long to wait before offering a token refresh again after it was dismissed or failed. */
const REFRESH_RETRY_MS = 60_000;

export default function App() {
  const [screen, setScreen] = useState<Screen>({ name: 'landing' });
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [name, setName] = useState('');

  // The sign-in gate (Turnstile → session token), as one state rather than a set of flags.
  // `code` is the room to enter once a token is minted; `null` means this is a background
  // refresh for a room we are already in.
  const [gate, setGate] = useState<Gate>(GATE_HIDDEN);
  // The latest gate, for callbacks that act on it without being re-created each time.
  const gateRef = useRef(gate);
  gateRef.current = gate;
  // Bumped on every freshly minted token, to schedule its refresh.
  const [tokenVersion, setTokenVersion] = useState(0);
  // After a refresh was dismissed or failed, the earliest time to offer it again.
  const [refreshNotBefore, setRefreshNotBefore] = useState(0);

  // Identifies the current gate attempt. Cancelling bumps it, so a token exchange that was
  // already in flight can tell it was abandoned and must not enter the room.
  const gateRun = useRef(0);

  // Latest name for the (mount-bound) deep-link listener to read without re-subscribing.
  const nameRef = useRef(name);
  nameRef.current = name;

  const changeName = useCallback((next: string) => {
    setName(next);
    void saveName(next);
  }, []);

  // Enter a room, minting a session token first if we don't already hold one.
  const goConnect = useCallback((code: string) => {
    if (!code) return;
    if (hasSessionToken()) {
      setScreen({ name: 'online-game', code });
    } else {
      gateRun.current += 1;
      setGate({ phase: 'challenging', code, attempt: gateRun.current });
    }
  }, []);

  // Mount: load the saved name, then process any room deep link (cold start), and listen for
  // links that arrive while running. A shared link routes through name-entry if no name is set.
  useEffect(() => {
    let active = true;

    const routeToJoin = (code: string, knownName: string) => {
      if (!code) return;
      if (knownName.trim()) goConnect(code);
      else setScreen({ name: 'join-name', code });
    };

    (async () => {
      const stored = await loadName();
      if (!active) return;
      if (stored) setName(stored);
      const url = await Linking.getInitialURL();
      if (!active) return;
      routeToJoin(parseRoomFromUrl(url), stored ?? '');
    })();

    const sub = Linking.addEventListener('url', ({ url }) => {
      routeToJoin(parseRoomFromUrl(url), nameRef.current);
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, [goConnect]);

  // While in a room, re-mint the token as it expires so the socket's later reconnects (say,
  // after the app sat in the background overnight) aren't rejected by the connect gate. If the
  // refresh is dismissed or fails it is offered again a minute later, never dropped.
  const inRoom = screen.name === 'online-game';
  useEffect(() => {
    if (!inRoom) return;
    const expiresAt = sessionTokenExpiresAt();
    if (expiresAt === 0) return; // No token (a dev server without the gate) — nothing to refresh.
    const at = Math.max(expiresAt, refreshNotBefore);
    const id = setTimeout(
      () => {
        // If the gate is already up (say, for a deep link to another room), leave it and its
        // in-flight exchange alone: that sign-in mints the token this refresh wanted anyway.
        if (gateRef.current.phase !== 'hidden') return;
        gateRun.current += 1;
        setGate({ phase: 'challenging', code: null, attempt: gateRun.current });
      },
      Math.max(0, at - Date.now()),
    );
    return () => clearTimeout(id);
  }, [inRoom, tokenVersion, refreshNotBefore]);

  // --- Gate outcomes -----------------------------------------------------------
  /** Close the gate; `enter` goes into the room it was raised for (none for a refresh). */
  const closeGate = useCallback((enter: boolean) => {
    const g = gateRef.current;
    gateRun.current += 1;
    setGate(GATE_HIDDEN);
    if (g.phase === 'hidden') return;
    if (enter && g.code) setScreen({ name: 'online-game', code: g.code });
    // A refresh that didn't produce a token is tried again later.
    if (!g.code && !hasSessionToken()) setRefreshNotBefore(Date.now() + REFRESH_RETRY_MS);
  }, []);

  const failGate = useCallback(() => {
    setGate((g) => (g.phase === 'challenging' ? { ...g, phase: 'failed' } : g));
  }, []);

  const handleTurnstileToken = useCallback(
    async (token: string) => {
      const run = gateRun.current;
      try {
        await exchangeTurnstileToken(token);
      } catch {
        // The server refused the challenge or could not be reached. Entering the room now
        // would only loop on a rejected connection, so say so and offer a retry.
        if (run === gateRun.current) failGate();
        return;
      }
      setTokenVersion((v) => v + 1);
      if (run !== gateRun.current) return; // Cancelled while the exchange was in flight.
      closeGate(true);
    },
    [closeGate, failGate],
  );

  const retryGate = useCallback(() => {
    gateRun.current += 1;
    setGate((g) =>
      g.phase === 'failed' ? { phase: 'challenging', code: g.code, attempt: gateRun.current } : g,
    );
  }, []);

  const cancelGate = useCallback(() => closeGate(false), [closeGate]);
  const continueWithoutToken = useCallback(() => closeGate(true), [closeGate]);

  let content: React.ReactNode;
  switch (screen.name) {
    case 'landing':
      content = (
        <LandingScreen
          difficulty={difficulty}
          onChangeDifficulty={setDifficulty}
          onStart={(mode) => setScreen({ name: 'game', mode })}
          name={name}
          onChangeName={changeName}
          onStartOnline={() => setScreen({ name: 'online-menu' })}
        />
      );
      break;
    case 'game':
      content = (
        <GameScreen
          // Remount on mode change so the game hook resets cleanly.
          key={screen.mode}
          mode={screen.mode}
          difficulty={difficulty}
          onHome={() => setScreen({ name: 'landing' })}
        />
      );
      break;
    case 'online-menu':
      content = (
        <OnlineMenuScreen
          name={name}
          onChangeName={changeName}
          onConnect={goConnect}
          onHome={() => setScreen({ name: 'landing' })}
        />
      );
      break;
    case 'join-name':
      content = (
        <JoinNameScreen
          code={screen.code}
          name={name}
          onChangeName={changeName}
          onJoin={() => goConnect(screen.code)}
          onBack={() => setScreen({ name: 'landing' })}
        />
      );
      break;
    case 'online-game':
      content = (
        <OnlineGameScreen
          // Remount the socket hook when the room code changes.
          key={screen.code}
          code={screen.code}
          onHome={() => setScreen({ name: 'online-menu' })}
        />
      );
      break;
  }

  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.root}>
        {/* The app draws edge to edge: the status bar sits over the page's own background. */}
        <StatusBar style="dark" />
        {content}
        <TurnstileModal
          visible={gate.phase !== 'hidden'}
          failed={gate.phase === 'failed'}
          attempt={gate.phase === 'hidden' ? 0 : gate.attempt}
          onToken={handleTurnstileToken}
          onError={failGate}
          onRetry={retryGate}
          onCancel={cancelGate}
          // A dev server runs with the connect gate off, so it can be entered without a token.
          onContinueAnyway={IS_DEV_SERVER ? continueWithoutToken : undefined}
        />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: palette.bg,
  },
});
