// SPDX-License-Identifier: MIT

import { describe, it, expect } from 'vitest';
import { applyMove, createGame } from '@mtt/engine';
import type { RoomStatus, Seat, ServerMessage } from '@mtt/protocol';
import {
  hasConnectionTrouble,
  initialOnlineState,
  toView,
  transition,
} from './session';
import type { OnlineEffect, OnlineEvent, OnlineState } from './session';

type Sync = Extract<ServerMessage, { type: 'sync' }>;

function sync(over: Partial<Sync> = {}): Sync {
  return {
    type: 'sync',
    status: 'waiting',
    game: createGame(),
    players: {},
    rematch: { X: false, O: false },
    turnDeadline: null,
    claimableAt: null,
    forfeit: null,
    ...over,
  };
}

const assigned = (you: Seat): ServerMessage => ({ type: 'assigned', you, code: 'ABCD' });
const server = (msg: ServerMessage): OnlineEvent => ({ type: 'server', msg });
const playing = (status: RoomStatus = 'playing') =>
  sync({
    status,
    players: { X: { name: 'Ann', connected: true }, O: { name: 'Bo', connected: true } },
  });

/** Feed events in order; return the final state and every effect emitted along the way. */
function run(events: OnlineEvent[], from: OnlineState = initialOnlineState) {
  let state = from;
  const effects: OnlineEffect[] = [];
  for (const event of events) {
    const r = transition(state, event);
    state = r.state;
    effects.push(...r.effects);
  }
  return { state, effects };
}

const CONNECT: OnlineEvent = { type: 'connect', code: 'ABCD' };
const OPEN: OnlineEvent = { type: 'socket_open' };
const CLOSE: OnlineEvent = { type: 'socket_close' };
const seated = (you: Seat = 'X') => run([CONNECT, OPEN, server(assigned(you)), server(playing())]).state;

describe('connecting and joining', () => {
  it('starts idle with an empty view', () => {
    const v = toView(initialOnlineState);
    expect(v).toMatchObject({ phase: 'idle', code: '', you: null, connected: false, status: 'waiting' });
    expect(v.state).toEqual(createGame());
  });

  it('connect opens a socket; open sends join; assigned seats us', () => {
    const a = run([CONNECT]);
    expect(a.state).toEqual({ phase: 'connecting', code: 'ABCD', failures: 0 });
    expect(a.effects).toEqual([{ type: 'open_socket', code: 'ABCD' }]);

    const b = run([OPEN], a.state);
    expect(b.state.phase).toBe('joining');
    expect(b.effects).toEqual([{ type: 'send_join' }]);
    expect(toView(b.state)).toMatchObject({ connected: true, you: null });

    const c = run([server(assigned('O')), server(playing())], b.state);
    expect(toView(c.state)).toMatchObject({
      phase: 'joined',
      you: 'O',
      connected: true,
      status: 'playing',
      code: 'ABCD',
    });
    expect(c.effects).toEqual([]);
  });

  it('accepts a sync that arrives before the seat is assigned', () => {
    const { state } = run([CONNECT, OPEN, server(playing('waiting')), server(assigned('X'))]);
    expect(toView(state)).toMatchObject({ phase: 'joined', you: 'X', status: 'waiting' });
    expect(toView(state).players.X?.name).toBe('Ann');
  });

  it('counts failed attempts and reports trouble after three', () => {
    const { state } = run([CONNECT, CLOSE, CLOSE]);
    expect(toView(state).failures).toBe(2);
    expect(hasConnectionTrouble(toView(state))).toBe(false);
    const third = run([CLOSE], state).state;
    expect(hasConnectionTrouble(toView(third))).toBe(true);
    // An open socket alone does not clear it — a server that accepts and then drops us is still
    // trouble — but a seat does.
    const reopened = run([OPEN], third).state;
    expect(toView(reopened).failures).toBe(3);
    expect(toView(run([CLOSE], reopened).state).failures).toBe(4);
    expect(toView(run([server(assigned('X'))], reopened).state).failures).toBe(0);
  });

  it('a drop while joining goes back to connecting', () => {
    const { state } = run([CONNECT, OPEN, CLOSE]);
    expect(state).toEqual({ phase: 'connecting', code: 'ABCD', failures: 1 });
  });

  it('reports trouble when the connection keeps opening and then dropping', () => {
    const { state } = run([CONNECT, OPEN, CLOSE, OPEN, CLOSE, OPEN, CLOSE]);
    expect(hasConnectionTrouble(toView(state))).toBe(true);
  });

  it('reports trouble at once when a socket could not even be created', () => {
    const { state, effects } = run([CONNECT, { type: 'connect_failed' }]);
    expect(toView(state)).toMatchObject({ phase: 'connecting', failures: 3 });
    expect(hasConnectionTrouble(toView(state))).toBe(true);
    expect(effects).toEqual([{ type: 'open_socket', code: 'ABCD' }]);
    // It means nothing outside `connecting`.
    const s = seated();
    expect(transition(s, { type: 'connect_failed' })).toEqual({ state: s, effects: [] });
  });

  it('ignores server frames when no socket is open', () => {
    for (const from of [initialOnlineState, run([CONNECT]).state, run([CLOSE], seated()).state]) {
      const r = transition(from, server(assigned('O')));
      expect(r).toEqual({ state: from, effects: [] });
    }
  });
});

describe('rejection', () => {
  const full: ServerMessage = { type: 'error', code: 'room_full', message: 'This game already has two players.' };

  it('room_full while joining is terminal and closes the socket without a leave', () => {
    const { state, effects } = run([CONNECT, OPEN, server(playing()), server(full)]);
    expect(state).toEqual({
      phase: 'rejected',
      code: 'ABCD',
      reason: 'room_full',
      message: 'This game already has two players.',
    });
    expect(effects[effects.length - 1]).toEqual({ type: 'close_socket', leave: false });
    const v = toView(state);
    expect(v).toMatchObject({ rejected: true, connected: false, you: null, error: full.message });
    // The room we were refused is not ours to watch.
    expect(v.status).toBe('waiting');
    expect(v.players).toEqual({});
  });

  it('stays rejected through stray socket events, and leave needs no second close', () => {
    const rejected = run([CONNECT, OPEN, server(full)]).state;
    expect(run([OPEN, CLOSE, server(playing())], rejected).state).toBe(rejected);
    expect(run([{ type: 'leave' }], rejected)).toEqual({ state: initialOnlineState, effects: [] });
  });

  it('room_full on a reconnect (our room was freed and taken by others) is a rejection too', () => {
    const { state, effects } = run([CLOSE, OPEN, server(full)], seated('O'));
    expect(state).toMatchObject({ phase: 'rejected', reason: 'room_full' });
    expect(effects).toEqual([{ type: 'send_join' }, { type: 'close_socket', leave: false }]);
    expect(toView(state)).toMatchObject({ you: null, connected: false, status: 'waiting' });
  });

  it('can connect again after a rejection', () => {
    const rejected = run([CONNECT, OPEN, server(full)]).state;
    const r = run([{ type: 'connect', code: 'WXYZ' }], rejected);
    expect(r.state).toEqual({ phase: 'connecting', code: 'WXYZ', failures: 0 });
    expect(r.effects).toEqual([{ type: 'open_socket', code: 'WXYZ' }]);
  });
});

describe('reconnecting', () => {
  it('keeps the seat and the board while the link is down, then rejoins on open', () => {
    const down = run([CLOSE], seated('O'));
    expect(toView(down.state)).toMatchObject({ phase: 'joined', you: 'O', connected: false, status: 'playing' });
    expect(down.effects).toEqual([]);

    const up = run([OPEN], down.state);
    expect(up.effects).toEqual([{ type: 'send_join' }]);
    expect(toView(up.state)).toMatchObject({ you: 'O', connected: true });
  });

  it('re-sends join when the server says not_joined', () => {
    const before = seated();
    const r = transition(before, server({ type: 'error', code: 'not_joined', message: 'Join first.' }));
    expect(r.effects).toEqual([{ type: 'send_join' }]);
    expect(r.state).toBe(before);
    expect(toView(r.state).error).toBeNull();
  });
});

describe('intents', () => {
  const move: OnlineEvent = { type: 'intent', msg: { type: 'move', board: 4, cell: 4 } };

  it('sends over a live seated connection', () => {
    expect(transition(seated(), move).effects).toEqual([{ type: 'send', msg: { type: 'move', board: 4, cell: 4 } }]);
  });

  it('drops intents when not seated or while the link is down (never queues them)', () => {
    const cases = [
      initialOnlineState,
      run([CONNECT]).state,
      run([CONNECT, OPEN]).state,
      run([CLOSE], seated()).state,
    ];
    for (const from of cases) {
      for (const msg of [move.msg, { type: 'rematch' }, { type: 'claim' }] as const) {
        expect(transition(from, { type: 'intent', msg })).toEqual({ state: from, effects: [] });
      }
    }
  });
});

describe('notices', () => {
  const notTurn: ServerMessage = { type: 'error', code: 'not_your_turn', message: "It's not your turn." };

  it('surfaces a server error, and the next intent clears it', () => {
    const noted = run([server(notTurn)], seated()).state;
    expect(toView(noted).error).toBe("It's not your turn.");
    const next = run([{ type: 'intent', msg: { type: 'rematch' } }], noted).state;
    expect(toView(next).error).toBeNull();
  });

  it('keeps the notice across a sync that changes nothing, clears it once the game moves on', () => {
    const noted = run([server(notTurn)], seated()).state;
    const same = run([server(playing())], noted).state;
    expect(toView(same).error).toBe("It's not your turn.");

    const moved = run([server({ ...playing(), game: applyMove(createGame(), 4, 4) })], same).state;
    expect(toView(moved).error).toBeNull();

    const ended = run([server(playing('ended'))], noted).state;
    expect(toView(ended).error).toBeNull();
  });

  it('a reconnect clears the notice', () => {
    const noted = run([server(notTurn)], seated()).state;
    expect(toView(run([CLOSE, OPEN], noted).state).error).toBeNull();
  });
});

describe('rematch seat swap', () => {
  it('clears stale rematch flags the moment the seat changes', () => {
    // We (X) asked for a rematch; the opponent accepts. The server sends our new seat first and
    // the new game's sync second. In between, the old flags must not read as "O asked".
    const asked = run([server({ ...playing('ended'), rematch: { X: true, O: false } })], seated('X')).state;
    const swapped = run([server(assigned('O'))], asked).state;
    expect(toView(swapped)).toMatchObject({ you: 'O', rematch: { X: false, O: false } });
  });

  it('leaves the flags alone when the same seat is re-assigned (a plain reconnect)', () => {
    const asked = run([server({ ...playing('ended'), rematch: { X: true, O: false } })], seated('X')).state;
    const same = run([CLOSE, OPEN, server(assigned('X'))], asked).state;
    expect(toView(same).rematch).toEqual({ X: true, O: false });
  });
});

describe('leaving and switching rooms', () => {
  it('leave closes with a goodbye and goes idle; a second leave is a no-op', () => {
    const r = run([{ type: 'leave' }], seated());
    expect(r).toEqual({ state: initialOnlineState, effects: [{ type: 'close_socket', leave: true }] });
    expect(transition(r.state, { type: 'leave' })).toEqual({ state: initialOnlineState, effects: [] });
  });

  it('connecting to another room leaves the current one first', () => {
    const r = run([{ type: 'connect', code: 'WXYZ' }], seated());
    expect(r.effects).toEqual([
      { type: 'close_socket', leave: true },
      { type: 'open_socket', code: 'WXYZ' },
    ]);
    expect(toView(r.state)).toMatchObject({ phase: 'connecting', code: 'WXYZ', you: null });
  });
});

describe('invariants over random event sequences', () => {
  it('never produces an inconsistent view or an effect that makes no sense for the phase', () => {
    let seed = 42;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      return (seed >>> 0) % n;
    };
    const events: OnlineEvent[] = [
      CONNECT,
      { type: 'connect', code: 'WXYZ' },
      { type: 'leave' },
      OPEN,
      CLOSE,
      { type: 'connect_failed' },
      server(assigned('X')),
      server(assigned('O')),
      server(playing()),
      server(playing('ended')),
      server({ type: 'error', code: 'room_full', message: 'full' }),
      server({ type: 'error', code: 'not_joined', message: 'join' }),
      server({ type: 'error', code: 'illegal_move', message: 'no' }),
      { type: 'intent', msg: { type: 'move', board: 0, cell: 0 } },
      { type: 'intent', msg: { type: 'rematch' } },
    ];

    let state = initialOnlineState;
    for (let i = 0; i < 20_000; i += 1) {
      const before = state;
      const { state: next, effects } = transition(state, events[rnd(events.length)]);
      state = next;
      const v = toView(state);

      expect(v.you !== null).toBe(v.phase === 'joined');
      expect(v.rejected).toBe(v.phase === 'rejected');
      if (v.connected) expect(['joining', 'joined']).toContain(v.phase);
      if (v.phase === 'idle') expect(v.code).toBe('');
      if (v.phase === 'idle' || v.phase === 'connecting' || v.phase === 'rejected') {
        expect(v.status).toBe('waiting'); // no room data without an open, accepted connection
      }
      for (const e of effects) {
        if (e.type === 'send') expect(toView(before)).toMatchObject({ phase: 'joined', connected: true });
        if (e.type === 'send_join') expect(v.connected).toBe(true);
        if (e.type === 'open_socket') expect(v).toMatchObject({ phase: 'connecting', code: e.code });
        if (e.type === 'close_socket') expect(toView(before).phase).not.toBe('idle');
      }
    }
  });
});
