// SPDX-License-Identifier: MIT

/** Styles for the online game screen and its parts (`OnlineGameParts.tsx`). */
import { StyleSheet, type TextStyle } from 'react-native';
import { palette, radius, shadow, space, typography } from '@mtt/theme';

/** ~14% tint of `palette.danger` (#E5484D) for the urgent move-timer background. */
export const URGENT_TIMER_BG = 'rgba(229, 72, 77, 0.14)';

export const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: space.lg,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: space.md,
  },
  backBtn: {
    paddingVertical: space.xs,
    paddingRight: space.md,
  },
  backText: {
    fontSize: typography.size.md,
    color: palette.inkSoft,
    fontWeight: typography.weight.medium as TextStyle['fontWeight'],
  },
  topBarRightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
  },
  modeLabel: {
    fontSize: typography.size.sm,
    color: palette.muted,
    fontWeight: typography.weight.medium as TextStyle['fontWeight'],
  },

  // Lobby
  lobbyBody: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.md,
  },
  lobbyTitle: {
    fontSize: typography.size.lg,
    fontWeight: typography.weight.bold as TextStyle['fontWeight'],
    color: palette.ink,
  },
  lobbySub: {
    fontSize: typography.size.sm,
    color: palette.inkSoft,
    textAlign: 'center',
    marginBottom: space.sm,
  },
  codeChip: {
    backgroundColor: palette.surface,
    borderWidth: 1,
    borderColor: palette.lineStrong,
    borderRadius: radius.lg,
    paddingVertical: space.lg,
    paddingHorizontal: space.xxl,
    alignItems: 'center',
    gap: space.xs,
  },
  codeChipText: {
    fontSize: typography.size.xxl,
    fontWeight: typography.weight.bold as TextStyle['fontWeight'],
    color: palette.ink,
    letterSpacing: 8,
  },
  codeChipHint: {
    fontSize: typography.size.xs,
    color: palette.muted,
    letterSpacing: 0.5,
  },
  lobbyActions: {
    alignSelf: 'stretch',
    gap: space.sm,
    paddingHorizontal: space.xl,
    marginTop: space.xs,
  },
  connNote: {
    fontSize: typography.size.sm,
    color: palette.muted,
    marginTop: space.sm,
  },
  errorNote: {
    fontSize: typography.size.sm,
    color: palette.danger,
    textAlign: 'center',
    paddingVertical: space.xs,
  },
  finePrint: {
    fontSize: typography.size.xs,
    color: palette.muted,
    textAlign: 'center',
  },

  // Players header
  playersRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    marginBottom: space.md,
  },
  seatBadge: {
    flex: 1,
    gap: 2,
  },
  seatBadgeEnd: {
    alignItems: 'flex-end',
  },
  seatNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    maxWidth: '100%',
  },
  seatDot: {
    width: 8,
    height: 8,
    borderRadius: radius.pill,
  },
  seatName: {
    fontSize: typography.size.md,
    fontWeight: typography.weight.semibold as TextStyle['fontWeight'],
    color: palette.ink,
    flexShrink: 1,
  },
  seatSeat: {
    fontSize: typography.size.xs,
    fontWeight: typography.weight.bold as TextStyle['fontWeight'],
  },

  // Scrollable play area
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: space.lg,
    paddingBottom: space.lg,
  },

  // Turn + status
  statusBlock: {
    alignItems: 'center',
    gap: space.sm,
  },
  turnPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
    paddingHorizontal: space.lg,
    borderRadius: radius.pill,
  },
  turnDot: {
    width: 10,
    height: 10,
    borderRadius: radius.pill,
  },
  turnText: {
    fontSize: typography.size.md,
    fontWeight: typography.weight.semibold as TextStyle['fontWeight'],
  },
  moveTimer: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 5,
    paddingVertical: space.xs,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
  },
  moveTimerTime: {
    fontSize: typography.size.md,
    fontWeight: typography.weight.bold as TextStyle['fontWeight'],
    fontVariant: ['tabular-nums'],
  },
  moveTimerUnit: {
    fontSize: typography.size.xs,
    fontWeight: typography.weight.semibold as TextStyle['fontWeight'],
    opacity: 0.7,
  },
  statusActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: space.sm,
    marginTop: space.xs,
  },
  statusText: {
    fontSize: typography.size.sm,
    color: palette.inkSoft,
  },

  boardWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: {
    paddingVertical: space.lg,
  },

  rematchBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: space.xl,
  },
  rematchCard: {
    backgroundColor: palette.surface,
    borderRadius: radius.lg,
    paddingVertical: space.lg,
    paddingHorizontal: space.lg,
    gap: space.sm,
    alignItems: 'center',
    shadowColor: shadow.card.shadowColor,
    shadowOpacity: shadow.card.shadowOpacity,
    shadowRadius: shadow.card.shadowRadius,
    shadowOffset: shadow.card.shadowOffset,
    elevation: shadow.card.elevation,
  },
  rematchText: {
    fontSize: typography.size.sm,
    color: palette.inkSoft,
    textAlign: 'center',
  },
});
