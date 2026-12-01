// SPDX-License-Identifier: MIT

/**
 * Adapter tests for `server.ts`: the parts that depend on live connections (which socket is bound
 * to which player) and therefore can't be covered by the pure `room.ts` reducer tests.
 * `partyserver` is replaced by a minimal in-memory stand-in; storage is a Map.
 */
import { describe, it, expect, vi } from 'vitest';
import type { ServerMessage } from '@mtt/protocol';

vi.mock('partyserver', () => {
  class Server {
    static options = {};
    name = 'ABCD';
    /** Open connections by id — the test harness adds and removes them. */
    connections = new Map<string, unknown>();
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
    getConnections() {
      return this.connections.values();
    }
    broadcast(msg: string) {
      for (const c of this.connections.values()) (c as { send: (m: string) => void }).send(msg);
    }
  }
  return { Server, routePartykitRequest: vi.fn(async () => null) };
});

const { GameServer, default: worker } = await import('./server');

type Conn = Parameters<InstanceType<typeof GameServer>['onClose']>[0];

class FakeConnection {
  state: { playerId?: string } | undefined;
  sent: ServerMessage[] = [];
  constructor(public id: string) {}
  send(msg: string) {
    this.sent.push(JSON.parse(msg) as ServerMessage);
  }
  setState(state: { playerId?: string }) {
    this.state = state;
  }
  closed: { code?: number; reason?: string } | null = null;
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
  }
  lastSync() {
    const sync = [...this.sent].reverse().find((m) => m.type === 'sync');
    if (sync?.type !== 'sync') throw new Error('no sync received');
    return sync;
  }
  seats() {
    return this.sent.flatMap((m) => (m.type === 'assigned' ? [m.you] : []));
  }
  errors() {
    return this.sent.flatMap((m) => (m.type === 'error' ? [m.code] : []));
  }
}

function fakeStorage() {
  const data = new Map<string, unknown>();
  let alarm: number | null = null;
  return {
    get: async (key: string) => structuredClone(data.get(key)),
    put: async (key: string, value: unknown) => void data.set(key, structuredClone(value)),
    deleteAll: async () => {
      data.clear();
      alarm = null;
    },
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => void (alarm = at),
  };
}

function harness() {
  const storage = fakeStorage();
  const server = new GameServer({ storage } as never, {} as never);
  const live = (server as unknown as { connections: Map<string, FakeConnection> }).connections;
  let nextId = 0;
  return {
    async open() {
      const conn = new FakeConnection(`c${(nextId += 1)}`);
      live.set(conn.id, conn);
      await server.onConnect(conn as unknown as Conn);
      return conn;
    },
    /** Close as the runtime does: the handler runs, then the socket is gone. */
    async close(conn: FakeConnection) {
      await server.onClose(conn as unknown as Conn);
      live.delete(conn.id);
    },
    send(conn: FakeConnection, msg: unknown) {
      return server.onMessage(conn as unknown as Conn, typeof msg === 'string' ? msg : JSON.stringify(msg));
    },
    /** When the Durable Object alarm is set to fire, or null. */
    alarm: () => storage.getAlarm(),
    /** Fire the alarm as the runtime would. */
    fireAlarm: () => server.onAlarm(),
    /** The persisted room, or undefined once it has been freed. */
    stored: () => storage.get('room'),
  };
}

const join = (playerId: string, name: string) => ({ type: 'join', playerId, name });

describe('message validation', () => {
  it('rejects malformed frames and unknown types with bad_message', async () => {
    const h = harness();
    const a = await h.open();
    await h.send(a, 'not json');
    await h.send(a, { type: 'bogus' });
    await h.send(a, null);
    expect(a.errors()).toEqual(['bad_message', 'bad_message', 'bad_message']);
  });

  it('never stores or broadcasts a non-string name', async () => {
    const h = harness();
    const a = await h.open();
    const b = await h.open();
    await h.send(a, { type: 'join', playerId: 'p1', name: { evil: true } });
    expect(a.errors()).toEqual(['bad_message']);
    await h.send(b, join('p2', 'Bob'));
    expect(b.lastSync().players).toEqual({ X: { name: 'Bob', connected: true } });
  });
});

describe('connection-aware presence', () => {
  it('keeps a reconnected player online when the stale socket closes late', async () => {
    const h = harness();
    const alice = await h.open();
    const bob = await h.open();
    await h.send(alice, join('p1', 'Alice'));
    await h.send(bob, join('p2', 'Bob'));

    // Bob's phone switches networks: a new socket rejoins before the old one is noticed dead.
    const bobAgain = await h.open();
    await h.send(bobAgain, join('p2', 'Bob'));
    await h.close(bob);

    expect(alice.lastSync().players.O?.connected).toBe(true);
    expect(alice.lastSync().claimableAt).toBeNull();
  });

  it('marks a player offline when their last connection closes', async () => {
    const h = harness();
    const alice = await h.open();
    const bob = await h.open();
    await h.send(alice, join('p1', 'Alice'));
    await h.send(bob, join('p2', 'Bob'));
    await h.close(bob);
    expect(alice.lastSync().players.O?.connected).toBe(false);
    expect(alice.lastSync().claimableAt).not.toBeNull();
  });

  it('ignores a leave from one of two open tabs', async () => {
    const h = harness();
    const alice = await h.open();
    const bobTab1 = await h.open();
    const bobTab2 = await h.open();
    await h.send(alice, join('p1', 'Alice'));
    await h.send(bobTab1, join('p2', 'Bob'));
    await h.send(bobTab2, join('p2', 'Bob'));

    await h.send(bobTab1, { type: 'leave' });
    await h.close(bobTab1);
    expect(alice.lastSync().players.O?.connected).toBe(true);

    await h.send(bobTab2, { type: 'leave' });
    expect(alice.lastSync().players.O?.connected).toBe(false);
  });

  it('does not let one socket hold both seats', async () => {
    const h = harness();
    const a = await h.open();
    await h.send(a, join('p1', 'Alice'));
    await h.send(a, join('p1-alt', 'Alice'));
    expect(a.errors()).toEqual(['bad_message']);

    const friend = await h.open();
    await h.send(friend, join('p2', 'Bob'));
    expect(friend.seats()).toEqual(['O']);
  });
});

describe('who is sent the room state', () => {
  it('sends nothing on connect — a room code alone is not enough to watch a game', async () => {
    const h = harness();
    const alice = await h.open();
    const bob = await h.open();
    await h.send(alice, join('p1', 'Alice'));
    await h.send(bob, join('p2', 'Bob'));

    const lurker = await h.open();
    await h.send(alice, { type: 'move', board: 4, cell: 4 });
    expect(lurker.sent).toEqual([]);
    expect(bob.lastSync().game.lastMove).toEqual({ board: 4, cell: 4 });
  });

  it('keeps a refused third player in the dark too', async () => {
    const h = harness();
    const alice = await h.open();
    const bob = await h.open();
    const carol = await h.open();
    await h.send(alice, join('p1', 'Alice'));
    await h.send(bob, join('p2', 'Bob'));
    await h.send(carol, join('p3', 'Carol'));
    await h.send(alice, { type: 'move', board: 4, cell: 4 });

    expect(carol.sent).toEqual([
      { type: 'error', code: 'room_full', message: 'This game already has two players.' },
    ]);
  });

  it('sends a joiner their seat first, then the state', async () => {
    const h = harness();
    const alice = await h.open();
    await h.send(alice, join('p1', 'Alice'));
    expect(alice.sent.map((m) => m.type)).toEqual(['assigned', 'sync']);
  });

  it('stops sending to a socket once it has left', async () => {
    const h = harness();
    const alice = await h.open();
    const bob = await h.open();
    await h.send(alice, join('p1', 'Alice'));
    await h.send(bob, join('p2', 'Bob'));
    await h.send(bob, { type: 'leave' });
    const seen = bob.sent.length;
    await h.send(alice, { type: 'move', board: 4, cell: 4 });
    expect(bob.sent.length).toBe(seen);
  });
});

describe('alarm (move clock + idle cleanup)', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;

  async function playing(h: ReturnType<typeof harness>) {
    const alice = await h.open();
    const bob = await h.open();
    await h.send(alice, join('p1', 'Alice'));
    await h.send(bob, join('p2', 'Bob'));
    await h.send(alice, { type: 'move', board: 4, cell: 4 }); // starts the clock (opening is untimed)
    return { alice, bob };
  }

  it('arms the move deadline while a game is being watched', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const h = harness();
      const { alice } = await playing(h);
      expect(alice.lastSync().turnDeadline).toBe(1_000_000 + 2 * MIN);
      expect(await h.alarm()).toBe(1_000_000 + 2 * MIN);
    } finally {
      vi.useRealTimers();
    }
  });

  it('auto-plays for a player who runs out of time, then re-arms for the next turn', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const h = harness();
      const { alice, bob } = await playing(h);
      vi.setSystemTime(1_000_000 + 2 * MIN);
      await h.fireAlarm();

      const sync = alice.lastSync();
      expect(sync.game.currentPlayer).toBe('X'); // O was moved for
      expect(sync.game.lastMove?.board).toBe(4); // …in the board X routed them to
      expect(bob.lastSync()).toEqual(sync);
      expect(await h.alarm()).toBe(1_000_000 + 4 * MIN);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does nothing if it fires before any deadline is due', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const h = harness();
      const { alice } = await playing(h);
      const before = alice.sent.length;
      vi.setSystemTime(1_000_000 + MIN);
      await h.fireAlarm();
      expect(alice.sent.length).toBe(before);
      expect(await h.alarm()).toBe(1_000_000 + 2 * MIN);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pauses the move clock once nobody is connected, leaving only the cleanup alarm', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const h = harness();
      const { alice, bob } = await playing(h);
      await h.close(alice);
      await h.close(bob);
      expect(await h.alarm()).toBe(1_000_000 + 6 * HOUR);

      // A returning player gets a fresh clock rather than an instant auto-move.
      vi.setSystemTime(1_000_000 + HOUR);
      const back = await h.open();
      await h.send(back, join('p2', 'Bob'));
      expect(back.lastSync().game.lastMove).toEqual({ board: 4, cell: 4 });
      expect(back.lastSync().turnDeadline).toBe(1_000_000 + HOUR + 2 * MIN);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps auto-playing while one player is still there to watch', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const h = harness();
      const { alice, bob } = await playing(h);
      await h.close(bob);
      vi.setSystemTime(1_000_000 + 2 * MIN);
      await h.fireAlarm();
      expect(alice.lastSync().game.currentPlayer).toBe('X');
    } finally {
      vi.useRealTimers();
    }
  });

  it('frees a room that has been idle for six hours, so its code starts fresh', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const h = harness();
      const alice = await h.open();
      await h.send(alice, join('p1', 'Alice'));
      expect(await h.alarm()).toBe(1_000_000 + 6 * HOUR);

      vi.setSystemTime(1_000_000 + 6 * HOUR);
      await h.fireAlarm();
      expect(await h.alarm()).toBeNull();
      expect(await h.stored()).toBeUndefined();
      // Alice's tab was still open: her socket is closed (so her client rejoins) and unbound
      // (so that close does not touch the room that replaces this one).
      expect(alice.closed).toEqual({ code: 1001, reason: 'room expired' });
      expect(alice.state).toEqual({});

      // The same code now belongs to whoever joins next.
      const dave = await h.open();
      await h.send(dave, join('p9', 'Dave'));
      expect(dave.seats()).toEqual(['X']);
      expect(dave.lastSync().players).toEqual({ X: { name: 'Dave', connected: true } });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('rematch', () => {
  it('re-sends each player their swapped seat', async () => {
    const h = harness();
    const alice = await h.open();
    const bob = await h.open();
    await h.send(alice, join('p1', 'Alice'));
    await h.send(bob, join('p2', 'Bob'));

    // End the game quickly: Bob drops, and Alice claims once the grace period is over.
    await h.close(bob);
    vi.useFakeTimers({ now: Date.now() + 61_000 });
    try {
      await h.send(alice, { type: 'claim' });
    } finally {
      vi.useRealTimers();
    }
    expect(alice.lastSync()).toMatchObject({ status: 'ended', forfeit: 'O' });

    const bobBack = await h.open();
    await h.send(bobBack, join('p2', 'Bob'));
    await h.send(alice, { type: 'rematch' });
    await h.send(bobBack, { type: 'rematch' });

    expect(alice.seats().at(-1)).toBe('O');
    expect(bobBack.seats().at(-1)).toBe('X');
    expect(alice.lastSync()).toMatchObject({ status: 'playing', forfeit: null });
    expect(alice.lastSync().players).toMatchObject({ X: { name: 'Bob' }, O: { name: 'Alice' } });
  });
});

describe('POST /auth', () => {
  const post = (env: Record<string, string>) =>
    worker.fetch(
      new Request('https://party.example/auth', { method: 'POST', body: '{}' }),
      env as never,
    );

  it('returns a placeholder token in dev (no secrets)', async () => {
    const res = await post({});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ token: 'dev' });
  });

  it('refuses to mint tokens when AUTH_SECRET is set without TURNSTILE_SECRET', async () => {
    const res = await post({ AUTH_SECRET: 'secret' });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'turnstile_not_configured' });
  });
});
