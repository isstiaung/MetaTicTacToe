// SPDX-License-Identifier: MIT

/**
 * The online session as an explicit state machine.
 *
 * A client is always in exactly one {@link OnlinePhase}. `transition` is the only place a phase
 * changes: it is pure — it takes the current state and one event and returns the next state plus
 * the side effects to perform — so every path (connect, reconnect, rejection, rematch seat swap)
 * is unit-testable without a socket. `client.ts` is the thin driver that performs the effects.
 *
 *   idle ──connect──▶ connecting ──socket_open──▶ joining ──assigned──▶ joined (link up)
 *                         ▲                          │                     │  ▲
 *                         └──────socket_close────────┘        socket_close │  │ socket_open
 *                                                    │                     ▼  │ (re-sends join)
 *                                    error room_full ▼                  joined (link down)
 *                                                 rejected
 *
 *   `leave` returns to `idle` from anywhere.
 *
 * The server is authoritative: the client never applies a move itself. It sends intents and
 * renders the `sync` it gets back.
 */
import { createGame } from '@mtt/engine';
import type { GameState } from '@mtt/engine';
import type {
  ClientMessage,
  RematchState,
  RoomPlayers,
  RoomStatus,
  Seat,
  ServerMessage,
} from '@mtt/protocol';

/** The shared room state, as last broadcast by the server. */
export interface RoomSnapshot {
  status: RoomStatus;
  game: GameState;
  players: RoomPlayers;
  rematch: RematchState;
  turnDeadline: number | null;
  claimableAt: number | null;
  forfeit: Seat | null;
}

export type OnlineState =
  /** Not in a room. */
  | { phase: 'idle' }
  /** Socket not open yet (first attempt or a retry) and no seat held. `failures` counts closes. */
  | { phase: 'connecting'; code: string; failures: number }
  /** Socket open, `join` sent, waiting for the server to assign a seat. */
  | {
      phase: 'joining';
      code: string;
      /** Carried over from `connecting`: only a seat, not a mere open socket, clears it. */
      failures: number;
      room: RoomSnapshot | null;
      notice: string | null;
    }
  /** Seated. `link` is `down` while the socket is reconnecting; the seat is kept. */
  | {
      phase: 'joined';
      code: string;
      you: Seat;
      link: 'up' | 'down';
      room: RoomSnapshot | null;
      /** A transient message from the server about our last intent (e.g. "It's not your turn."). */
      notice: string | null;
    }
  /** The server refused the seat. Terminal until the caller connects again or leaves. */
  | { phase: 'rejected'; code: string; reason: 'room_full'; message: string };

export type OnlinePhase = OnlineState['phase'];

/** An intent the player can express once seated. */
export type Intent = Extract<ClientMessage, { type: 'move' | 'rematch' | 'claim' }>;

export type OnlineEvent =
  | { type: 'connect'; code: string }
  | { type: 'leave' }
  | { type: 'socket_open' }
  | { type: 'socket_close' }
  /** The socket could not even be created (e.g. the player's identity failed to load). */
  | { type: 'connect_failed' }
  | { type: 'server'; msg: ServerMessage }
  | { type: 'intent'; msg: Intent };

export type OnlineEffect =
  /** Open a socket to this room. */
  | { type: 'open_socket'; code: string }
  /** Send `join` with our identity (the driver owns the identity). */
  | { type: 'send_join' }
  | { type: 'send'; msg: Intent }
  /** Close the socket, first telling the server we are leaving if `leave` is set. */
  | { type: 'close_socket'; leave: boolean };

export interface TransitionResult {
  state: OnlineState;
  effects: OnlineEffect[];
}

export const initialOnlineState: OnlineState = { phase: 'idle' };

const NO_REMATCH: RematchState = { X: false, O: false };

const stay = (state: OnlineState): TransitionResult => ({ state, effects: [] });

function snapshot(msg: Extract<ServerMessage, { type: 'sync' }>): RoomSnapshot {
  return {
    status: msg.status,
    game: msg.game,
    players: msg.players,
    rematch: msg.rematch,
    turnDeadline: msg.turnDeadline,
    claimableAt: msg.claimableAt,
    forfeit: msg.forfeit,
  };
}

/** Whether the game moved on between two snapshots (so a notice about the old position is stale). */
function progressed(before: RoomSnapshot | null, after: RoomSnapshot): boolean {
  if (!before) return false;
  const a = before.game.lastMove;
  const b = after.game.lastMove;
  const sameMove = a === b || (a !== null && b !== null && a.board === b.board && a.cell === b.cell);
  return before.status !== after.status || !sameMove;
}

function onServer(state: OnlineState, msg: ServerMessage): TransitionResult {
  // Server frames only mean something while a socket is open.
  if (state.phase !== 'joining' && !(state.phase === 'joined' && state.link === 'up')) {
    return stay(state);
  }

  switch (msg.type) {
    case 'assigned': {
      // A new seat mid-session means a rematch just swapped X and O. The `sync` describing the
      // new game arrives in the next frame; until then the old rematch flags would be read
      // against the new seat ("you asked" becomes "they asked"), so clear them now.
      const swapped = state.phase === 'joined' && state.you !== msg.you;
      const room = swapped && state.room ? { ...state.room, rematch: NO_REMATCH } : state.room;
      return stay({
        phase: 'joined',
        code: state.code,
        you: msg.you,
        link: 'up',
        room,
        notice: null,
      });
    }

    case 'sync': {
      const room = snapshot(msg);
      const notice = progressed(state.room, room) ? null : state.notice;
      return stay({ ...state, room, notice });
    }

    case 'error': {
      if (msg.code === 'not_joined') {
        // The server lost our seat binding (e.g. a reconnect race) — announce ourselves again.
        return { state, effects: [{ type: 'send_join' }] };
      }
      // Refused a seat — on first joining, or on a reconnect to a room that was freed and has
      // since been taken by two other players. Either way this is no longer our game.
      if (msg.code === 'room_full') {
        return {
          state: { phase: 'rejected', code: state.code, reason: 'room_full', message: msg.message },
          effects: [{ type: 'close_socket', leave: false }],
        };
      }
      return stay({ ...state, notice: msg.message });
    }
  }
}

/** The next state, and the side effects to perform, for one event. Pure. */
export function transition(state: OnlineState, event: OnlineEvent): TransitionResult {
  switch (event.type) {
    case 'connect': {
      const effects: OnlineEffect[] = [];
      if (state.phase !== 'idle' && state.phase !== 'rejected') {
        effects.push({ type: 'close_socket', leave: true });
      }
      effects.push({ type: 'open_socket', code: event.code });
      return { state: { phase: 'connecting', code: event.code, failures: 0 }, effects };
    }

    case 'leave': {
      if (state.phase === 'idle') return stay(state);
      // A rejected session already closed its socket.
      const effects: OnlineEffect[] =
        state.phase === 'rejected' ? [] : [{ type: 'close_socket', leave: true }];
      return { state: initialOnlineState, effects };
    }

    case 'socket_open': {
      if (state.phase === 'connecting') {
        return {
          state: {
            phase: 'joining',
            code: state.code,
            failures: state.failures,
            room: null,
            notice: null,
          },
          effects: [{ type: 'send_join' }],
        };
      }
      if (state.phase === 'joined') {
        // Reconnected: reclaim the same seat (the server matches us by player id).
        return { state: { ...state, link: 'up', notice: null }, effects: [{ type: 'send_join' }] };
      }
      return stay(state);
    }

    case 'socket_close': {
      if (state.phase === 'connecting') return stay({ ...state, failures: state.failures + 1 });
      if (state.phase === 'joining') {
        // Opened but dropped before we got a seat: that is still a failed attempt.
        return stay({ phase: 'connecting', code: state.code, failures: state.failures + 1 });
      }
      if (state.phase === 'joined') return stay({ ...state, link: 'down' });
      return stay(state);
    }

    case 'connect_failed': {
      // Nothing will retry this by itself (there is no socket to reconnect), so report trouble
      // straight away rather than leave the player on "Connecting…".
      if (state.phase !== 'connecting') return stay(state);
      return stay({ ...state, failures: Math.max(state.failures + 1, CONNECTION_TROUBLE_AFTER) });
    }

    case 'server':
      return onServer(state, event.msg);

    case 'intent': {
      // Intents are only sent over a live, seated connection. Anything else is dropped rather
      // than queued: a move queued across a reconnect would arrive before `join` and be refused.
      if (state.phase !== 'joined' || state.link !== 'up') return stay(state);
      return { state: { ...state, notice: null }, effects: [{ type: 'send', msg: event.msg }] };
    }
  }
}

// ---------------------------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------------------------

/** What a screen needs to render an online session, with defaults filled in. */
export interface OnlineView {
  phase: OnlinePhase;
  /** The room code this session is for ('' when idle). */
  code: string;
  /** Authoritative game state (a fresh game until the first `sync`). */
  state: GameState;
  status: RoomStatus;
  /** Our seat, once the server has assigned one. */
  you: Seat | null;
  players: RoomPlayers;
  rematch: RematchState;
  /** Whether the socket is currently open. */
  connected: boolean;
  /** Epoch-ms deadline for the current move (the server auto-plays on lapse), or null. */
  turnDeadline: number | null;
  /** Epoch-ms from which we may claim the win (opponent offline that long), or null. */
  claimableAt: number | null;
  /** The seat that lost by forfeit, or null. */
  forfeit: Seat | null;
  /** A human-readable message to surface: the rejection reason, or the latest notice. */
  error: string | null;
  /** The server refused us a seat (the room already has two players). */
  rejected: boolean;
  /** Connection attempts that have failed in a row before we ever got a seat. */
  failures: number;
}

const EMPTY_GAME = createGame();
const EMPTY_PLAYERS: RoomPlayers = {};

/** Project the machine state onto the flat shape the screens render. Pure. */
export function toView(state: OnlineState): OnlineView {
  const room = state.phase === 'joining' || state.phase === 'joined' ? state.room : null;
  return {
    phase: state.phase,
    code: state.phase === 'idle' ? '' : state.code,
    state: room?.game ?? EMPTY_GAME,
    status: room?.status ?? 'waiting',
    you: state.phase === 'joined' ? state.you : null,
    players: room?.players ?? EMPTY_PLAYERS,
    rematch: room?.rematch ?? NO_REMATCH,
    connected: state.phase === 'joining' || (state.phase === 'joined' && state.link === 'up'),
    turnDeadline: room?.turnDeadline ?? null,
    claimableAt: room?.claimableAt ?? null,
    forfeit: room?.forfeit ?? null,
    error:
      state.phase === 'rejected'
        ? state.message
        : state.phase === 'joining' || state.phase === 'joined'
          ? state.notice
          : null,
    rejected: state.phase === 'rejected',
    failures: state.phase === 'connecting' || state.phase === 'joining' ? state.failures : 0,
  };
}

/** After this many failed attempts in a row, tell the player rather than spin forever. */
export const CONNECTION_TROUBLE_AFTER = 3;

/** True once connecting has failed often enough that the player should be told. */
export function hasConnectionTrouble(view: Pick<OnlineView, 'failures'>): boolean {
  return view.failures >= CONNECTION_TROUBLE_AFTER;
}
