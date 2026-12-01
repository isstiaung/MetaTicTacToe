// SPDX-License-Identifier: MIT

/** Small presentational pieces of the online game screen. */
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { palette } from '@mtt/theme';
import type { Player } from '@mtt/engine';
import { Button } from '../components/Button';
import { HelpButton } from '../components/HelpButton';
import { URGENT_TIMER_BG, styles } from './OnlineGameScreen.styles';

/**
 * Live countdown for the current move, ticking once a second off the server's
 * absolute `deadline`. Informational only — the server auto-plays an `easy` move
 * when it lapses, and each `sync` re-supplies the deadline so this self-corrects.
 */
export function MoveTimer({ deadline, seat }: { deadline: number; seat: Player }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [deadline]);

  const remaining = Math.max(0, deadline - now);
  const totalSec = Math.ceil(remaining / 1000);
  const label = `${Math.floor(totalSec / 60)}:${String(totalSec % 60).padStart(2, '0')}`;
  const urgent = remaining <= 15_000;
  const color = urgent ? palette.danger : seat === 'X' ? palette.x : palette.o;
  const bg = urgent ? URGENT_TIMER_BG : seat === 'X' ? palette.xSoft : palette.oSoft;

  return (
    <View style={[styles.moveTimer, { backgroundColor: bg }]}>
      <Text style={[styles.moveTimerTime, { color }]} allowFontScaling={false}>
        {label}
      </Text>
      <Text style={[styles.moveTimerUnit, { color }]} allowFontScaling={false}>
        left
      </Text>
    </View>
  );
}

/**
 * Shown to the player left behind while their opponent is offline mid-game: counts down the
 * grace period, then offers to end the game as a win by forfeit. The server re-checks the time.
 */
export function ClaimWin({ claimableAt, onClaim }: { claimableAt: number; onClaim: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const seconds = Math.ceil((claimableAt - now) / 1000);
  if (seconds > 0) {
    return (
      <Text style={styles.statusText} allowFontScaling={false}>
        If they don’t return, you can claim the win in {seconds}s.
      </Text>
    );
  }
  return (
    <View style={styles.statusActions}>
      <Button label="Claim win" onPress={onClaim} />
    </View>
  );
}

export function TopBar({ onHome }: { onHome: () => void }) {
  return (
    <View style={styles.topBar}>
      <Pressable
        onPress={onHome}
        hitSlop={10}
        style={styles.backBtn}
        accessibilityRole="button"
        accessibilityLabel="Back to home"
      >
        <Text style={styles.backText} allowFontScaling={false}>
          ‹ Home
        </Text>
      </Pressable>
      <View style={styles.topBarRightGroup}>
        <Text style={styles.modeLabel} allowFontScaling={false}>
          Online
        </Text>
        <HelpButton />
      </View>
    </View>
  );
}

export function SeatBadge({
  label,
  seat,
  isYou,
  active,
  connected,
  alignEnd,
}: {
  label: string;
  seat: Player;
  isYou: boolean;
  active: boolean;
  connected: boolean;
  alignEnd?: boolean;
}) {
  const color = seat === 'X' ? palette.x : palette.o;
  return (
    <View style={[styles.seatBadge, alignEnd && styles.seatBadgeEnd]}>
      <View style={styles.seatNameRow}>
        <View
          style={[
            styles.seatDot,
            { backgroundColor: connected ? color : palette.muted },
          ]}
        />
        <Text
          style={[styles.seatName, active && { color }]}
          numberOfLines={1}
          allowFontScaling={false}
        >
          {label}
          {isYou ? ' (you)' : ''}
        </Text>
      </View>
      <Text style={[styles.seatSeat, { color }]} allowFontScaling={false}>
        {seat}
      </Text>
    </View>
  );
}
