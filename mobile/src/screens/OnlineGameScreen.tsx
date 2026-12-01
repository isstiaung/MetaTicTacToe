// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, Share, Text, View, useWindowDimensions } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { palette, space } from '@mtt/theme';
import { boardScore, type Player } from '@mtt/engine';
import { hasConnectionTrouble } from '@mtt/client';
import { MatchStats } from '../components/MatchStats';
import { MetaBoard } from '../components/MetaBoard';
import { ResultOverlay } from '../components/ResultOverlay';
import { RulesModal } from '../components/RulesModal';
import { Score } from '../components/Score';
import { Button } from '../components/Button';
import { roomShareUrl } from '../online/links';
import { useOnlineGame } from '../online/useOnlineGame';
import { loadRulesSeen, markRulesSeen } from '../prefs';
import { ClaimWin, MoveTimer, SeatBadge, TopBar } from './OnlineGameParts';
import { styles } from './OnlineGameScreen.styles';

interface OnlineGameScreenProps {
  /** The room code to connect to (remounts the hook when it changes via `key`). */
  code: string;
  onHome: () => void;
}

export function OnlineGameScreen({ code, onHome }: OnlineGameScreenProps) {
  const game = useOnlineGame(code);
  const {
    phase,
    rejected,
    state,
    status,
    you,
    players,
    rematch,
    connected,
    code: roomCode,
    turnDeadline,
    claimableAt,
    forfeit,
    error,
    sendMove,
    sendRematch,
    sendClaim,
    leave,
  } = game;

  // Auto-show the rules once per install, the moment the first online game becomes playable
  // (the server leaves the opening move untimed so there is time to read them).
  const [showRules, setShowRules] = useState(false);
  const playing = status === 'playing';
  useEffect(() => {
    if (!playing) return;
    let active = true;
    loadRulesSeen().then((seen) => {
      if (active && !seen) {
        setShowRules(true);
        void markRulesSeen();
      }
    });
    return () => {
      active = false;
    };
  }, [playing]);

  const { width } = useWindowDimensions();
  const boardWidth = Math.min(width - space.lg * 2, 420);

  // Whether the user has dismissed the end-of-game overlay (game stays over).
  // Resets automatically once a rematch starts (the winner clears).
  const [resultDismissed, setResultDismissed] = useState(false);
  useEffect(() => {
    if (!state.winner) setResultDismissed(false);
  }, [state.winner]);

  const [codeCopied, setCodeCopied] = useState(false);

  const handleHome = useCallback(() => {
    leave();
    onHome();
  }, [leave, onHome]);

  const shareCode = useCallback(() => {
    Share.share({
      message: `Join my MetaTicTacToe game! Room code: ${roomCode}\n${roomShareUrl(roomCode)}`,
    }).catch(() => {
      // Share dismissed / unavailable — ignore.
    });
  }, [roomCode]);

  const copyCode = useCallback(async () => {
    try {
      await Clipboard.setStringAsync(roomCode);
      setCodeCopied(true);
      setTimeout(() => setCodeCopied(false), 1500);
    } catch {
      // Clipboard unavailable — ignore.
    }
  }, [roomCode]);

  // --- Refused: the room already has two players ------------------------------
  if (rejected) {
    return (
      <View style={styles.container}>
        <TopBar onHome={handleHome} />
        <View style={styles.lobbyBody}>
          <Text style={styles.lobbyTitle} allowFontScaling={false}>
            This game is full
          </Text>
          <Text style={styles.lobbySub} allowFontScaling={false}>
            {error ?? 'This game already has two players.'}
          </Text>
          <Text style={styles.lobbySub} allowFontScaling={false}>
            Ask your friend for a new code, or start a game of your own.
          </Text>
        </View>
        <View style={styles.footer}>
          <Button label="Back" variant="secondary" onPress={handleHome} />
        </View>
      </View>
    );
  }

  // --- Lobby / waiting -------------------------------------------------------
  if (status === 'waiting' || you === null) {
    return (
      <View style={styles.container}>
        <TopBar onHome={handleHome} />
        <View style={styles.lobbyBody}>
          <Text style={styles.lobbyTitle} allowFontScaling={false}>
            {phase === 'joined'
              ? 'Waiting for opponent…'
              : phase === 'joining'
                ? 'Joining game…'
                : 'Connecting…'}
          </Text>
          <Text style={styles.lobbySub} allowFontScaling={false}>
            Share this code so a friend can join.
          </Text>

          <Pressable
            onPress={shareCode}
            style={styles.codeChip}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={`Room code ${roomCode}. Tap to share.`}
          >
            <Text style={styles.codeChipText} allowFontScaling={false}>
              {roomCode}
            </Text>
            <Text style={styles.codeChipHint} allowFontScaling={false}>
              Tap to share
            </Text>
          </Pressable>

          <View style={styles.lobbyActions}>
            <Button label="Share invite" variant="secondary" onPress={shareCode} />
            <Button
              label={codeCopied ? 'Copied!' : 'Copy code'}
              variant="ghost"
              onPress={copyCode}
            />
          </View>

          <Text style={styles.connNote} allowFontScaling={false}>
            {connected ? 'Connected to room' : 'Connecting…'}
          </Text>
          {hasConnectionTrouble(game) ? (
            <Text style={styles.errorNote} allowFontScaling={false}>
              Can’t reach the game server. Still trying — check your connection.
            </Text>
          ) : null}
          {error ? (
            <Text style={styles.errorNote} allowFontScaling={false}>
              {error}
            </Text>
          ) : null}

          <Text style={styles.finePrint} allowFontScaling={false}>
            Inactive rooms are freed after 6 hours.
          </Text>
        </View>

        <View style={styles.footer}>
          <Button label="Cancel" variant="ghost" onPress={handleHome} />
        </View>
      </View>
    );
  }

  // --- Playing / ended -------------------------------------------------------
  const current = state.currentPlayer;
  const turnColor = current === 'X' ? palette.x : palette.o;
  const turnSoft = current === 'X' ? palette.xSoft : palette.oSoft;

  const nameOf = (seat: Player): string =>
    players[seat]?.name?.trim() || `Player ${seat}`;
  const opponentSeat: Player | null = you ? (you === 'X' ? 'O' : 'X') : null;
  const opponent = opponentSeat ? players[opponentSeat] : undefined;

  const yourTurn = status === 'playing' && you !== null && current === you;
  const boardLocked = !(yourTurn && connected);

  // Connection note priority: my socket down > opponent gone.
  let connNote: string | null = null;
  if (!connected) connNote = 'Reconnecting…';
  else if (opponent && !opponent.connected) connNote = 'Opponent disconnected…';

  // When over, surface the result + score (e.g. "Alice (X) wins! · X 4–2 O").
  const score = boardScore(state);
  let resultText: string | null = null;
  if (state.winner === 'draw') resultText = 'Draw';
  else if (state.winner === 'X') resultText = `${nameOf('X')} wins!`;
  else if (state.winner === 'O') resultText = `${nameOf('O')} wins!`;
  const overLine = resultText ? `${resultText} · X ${score.X}–${score.O} O` : null;

  const forced = state.activeBoard !== null && !state.winner;
  let statusLine: string;
  if (overLine) statusLine = overLine;
  else if (!you) statusLine = 'Joining…';
  else if (yourTurn) statusLine = forced ? 'Play in the highlighted board' : 'Play anywhere';
  else statusLine = `Waiting for ${opponentSeat ? nameOf(opponentSeat) : 'opponent'}…`;

  const turnText = resultText
    ? resultText
    : yourTurn
      ? 'Your move'
      : `${current === you ? 'You' : nameOf(current)} to move`;

  // Rematch: show "Waiting…" once we've asked but the other side hasn't; otherwise say
  // whether the opponent has asked, or has left.
  const youAsked = you ? rematch[you] : false;
  const oppAsked = opponentSeat ? rematch[opponentSeat] : false;
  const rematchPending = youAsked && !oppAsked;
  const opponentName = opponentSeat ? nameOf(opponentSeat) : 'Your opponent';
  const opponentOnline = opponent?.connected ?? false;
  const rematchLabel = oppAsked && !youAsked ? 'Accept rematch' : 'Rematch';
  let rematchNote: string | undefined;
  if (state.winner && !youAsked) {
    // While our own link is down a request can't be sent: disable the button and say why.
    if (!connected) rematchNote = 'Reconnecting…';
    else if (!opponentOnline) rematchNote = `${opponentName} has left the room.`;
    else if (oppAsked) rematchNote = `${opponentName} wants a rematch!`;
  }
  const forfeitNote = forfeit ? `${nameOf(forfeit)} left the game.` : undefined;

  // Opponent offline mid-game: after a grace period we may end it as a win by forfeit.
  const canClaim = status === 'playing' && connected && opponent !== undefined && !opponentOnline;

  return (
    <View style={styles.container}>
      <TopBar onHome={handleHome} />

      {/* Players header */}
      <View style={styles.playersRow}>
        <SeatBadge
          label={nameOf('X')}
          seat="X"
          isYou={you === 'X'}
          active={current === 'X' && !state.winner}
          connected={players.X?.connected ?? false}
        />
        <Score state={state} />
        <SeatBadge
          label={nameOf('O')}
          seat="O"
          isYou={you === 'O'}
          active={current === 'O' && !state.winner}
          connected={players.O?.connected ?? false}
          alignEnd
        />
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Turn indicator + status */}
        <View style={styles.statusBlock}>
          {state.winner ? (
            <View style={[styles.turnPill, { backgroundColor: palette.surfaceAlt }]}>
              <Text style={[styles.turnText, { color: palette.ink }]} allowFontScaling={false}>
                {turnText}
              </Text>
            </View>
          ) : (
            <View style={[styles.turnPill, { backgroundColor: turnSoft }]}>
              <View style={[styles.turnDot, { backgroundColor: turnColor }]} />
              <Text style={[styles.turnText, { color: turnColor }]} allowFontScaling={false}>
                {turnText}
              </Text>
            </View>
          )}
          {!state.winner && status === 'playing' && turnDeadline !== null ? (
            <MoveTimer deadline={turnDeadline} seat={current} />
          ) : null}
          <Text style={styles.statusText} allowFontScaling={false}>
            {connNote ?? statusLine}
          </Text>
          {canClaim && claimableAt !== null ? (
            <ClaimWin claimableAt={claimableAt} onClaim={sendClaim} />
          ) : null}
          {state.winner && forfeitNote ? (
            <Text style={styles.statusText} allowFontScaling={false}>
              {forfeitNote}
            </Text>
          ) : null}
          {/* With the result overlay closed, keep the rematch reachable here. */}
          {state.winner && resultDismissed && !youAsked ? (
            <>
              <View style={styles.statusActions}>
                <Button
                  label={rematchLabel}
                  variant="secondary"
                  onPress={sendRematch}
                  disabled={!connected}
                />
                <Button
                  label="Show result"
                  variant="ghost"
                  onPress={() => setResultDismissed(false)}
                />
              </View>
              {rematchNote ? (
                <Text style={styles.statusText} allowFontScaling={false}>
                  {rematchNote}
                </Text>
              ) : null}
            </>
          ) : null}
        </View>

        {/* Board (locked unless it's your turn and you're connected) */}
        <View style={styles.boardWrap} pointerEvents={boardLocked ? 'none' : 'auto'}>
          <MetaBoard state={state} width={boardWidth} onPressCell={sendMove} />
        </View>

        {/* Live match stats */}
        <MatchStats state={state} names={{ X: players.X?.name, O: players.O?.name }} you={you} />

        {error ? (
          <Text style={styles.errorNote} allowFontScaling={false}>
            {error}
          </Text>
        ) : null}

        <Text style={styles.finePrint} allowFontScaling={false}>
          Inactive rooms are freed after 6 hours.
        </Text>
      </ScrollView>

      {/* Result + rematch. The "Play again" button asks for a rematch; once we've
          asked (but the opponent hasn't), a pending notice layers over the overlay. */}
      <ResultOverlay
        winner={resultDismissed ? null : state.winner}
        state={state}
        players={{ X: players.X?.name, O: players.O?.name }}
        onPlayAgain={sendRematch}
        onHome={handleHome}
        onDismiss={() => setResultDismissed(true)}
        playAgainLabel={rematchLabel}
        playAgainDisabled={!connected}
        note={rematchNote}
        subtitle={forfeitNote}
      />
      <RulesModal visible={showRules} onClose={() => setShowRules(false)} />
      <Modal
        visible={Boolean(state.winner) && rematchPending}
        transparent
        animationType="fade"
        onRequestClose={handleHome}
      >
        <View style={styles.rematchBackdrop} pointerEvents="box-none">
          <View style={styles.rematchCard}>
            <Text style={styles.rematchText} allowFontScaling={false}>
              {opponentOnline
                ? 'Waiting for opponent to accept rematch…'
                : `Waiting for ${opponentName} to come back…`}
            </Text>
            <Button label="Cancel" variant="ghost" onPress={handleHome} />
          </View>
        </View>
      </Modal>
    </View>
  );
}
