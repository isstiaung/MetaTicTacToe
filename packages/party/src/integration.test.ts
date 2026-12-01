// SPDX-License-Identifier: MIT

/**
 * End-to-end tests of online play without a network: real `@mtt/client` drivers talk to the real
 * `GameServer` (and so the real room reducer and rules engine) over in-memory sockets. Only
 * `partyserver` and Durable Object storage are stand-ins. This is the test that fails if the
 * client and the server ever disagree about the protocol.
 */
import { describe, it, expect, vi } from 'vitest';
import { chooseAiMove, getLegalMoves } from '@mtt/engine';
import { createOnlineClient, toView } from '@mtt/client';
import type { OnlineClient, SocketLike } from '@mtt/client';

vi.mock('partyserver', () => {
  class Server {
    static options = {};
    name = 'ABCD';
    connections = new Map<string, unknown>();
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
    getConnections() {
      return this.connections.values();
    }
  }
  return { Server, routePartykitRequest: vi.fn(async () => null) };
});

const { GameServer } = await import('./server');

type Conn = Parameters<InstanceType<typeof GameServer>['onClose']>[0];
type Listener = (event: { data?: unknown }) => void;

function world() {
  const data = new Map<string, unknown>();
  let alarm: number | null = null;
  const storage = {
    get: async (key: string) => structuredClone(data.get(key)),
    put: async (key: string, value: unknown) => void data.set(key, structuredClone(value)),
    deleteAll: async () => {
      data.clear();
      alarm = null;
    },
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => void (alarm = at),
  };
  const server = new GameServer({ storage } as never, {} as never);
  const live = (server as unknown as { connections: Map<string, unknown> }).connections;
  // The server handles one event at a time, as a Durable Object does.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = (work: () => Promise<unknown>) => (queue = queue.then(work));
  let nextId = 0;

  /** One network connection: the client's socket on one side, the server's on the other. */
  class Wire implements SocketLike {
    readyState = 0;
    private listeners = new Map<string, Set<Listener>>();
    private conn = {
      id: `c${(nextId += 1)}`,
      state: undefined as { playerId?: string } | undefined,
      send: (msg: string) => this.emit('message', { data: msg }),
      setState(state: { playerId?: string }) {
        this.state = state;
      },
    };

    constructor() {
      this.connect();
    }

    private emit(type: string, event: { data?: unknown } = {}) {
      for (const l of [...(this.listeners.get(type) ?? [])]) l(event);
    }
    private connect() {
      enqueue(async () => {
        live.set(this.conn.id, this.conn);
        await server.onConnect(this.conn as unknown as Conn);
        this.readyState = 1;
        this.emit('open');
      });
    }

    send(data: string) {
      const conn = this.conn;
      enqueue(() => server.onMessage(conn as unknown as Conn, data));
    }
    close() {
      this.drop(false);
    }
    addEventListener(type: string, l: Listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type)!.add(l);
    }
    removeEventListener(type: string, l: Listener) {
      this.listeners.get(type)?.delete(l);
    }

    /** Lose the connection; with `reconnect`, come back on a fresh one like partysocket does. */
    drop(reconnect: boolean) {
      if (this.readyState !== 1) return;
      this.readyState = 3;
      const old = this.conn;
      enqueue(async () => {
        await server.onClose(old as unknown as Conn);
        live.delete(old.id);
      });
      this.emit('close');
      if (reconnect) {
        this.conn = { ...old, id: `c${(nextId += 1)}`, state: undefined };
        this.conn.send = (msg: string) => this.emit('message', { data: msg });
        this.connect();
      }
    }
  }

  function player(playerId: string, name: string) {
    const wires: Wire[] = [];
    const client = createOnlineClient({
      identity: () => ({ playerId, name }),
      openSocket() {
        const wire = new Wire();
        wires.push(wire);
        return wire;
      },
    });
    return {
      client,
      view: () => toView(client.getState()),
      wire: () => wires[wires.length - 1],
    };
  }

  /** Wait until the server has handled everything sent so far, and replies have landed. */
  async function settle() {
    for (let i = 0; i < 5; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await queue;
    }
  }

  return { player, settle };
}

type Player = ReturnType<ReturnType<typeof world>['player']>;

async function startGame() {
  const w = world();
  const ann = w.player('id-ann', 'Ann');
  const bo = w.player('id-bo', 'Bo');
  ann.client.connect('ABCD');
  await w.settle();
  bo.client.connect('ABCD');
  await w.settle();
  return { ...w, ann, bo };
}

/** Whoever's turn it is plays one move chosen by `pick`. */
async function playOne(
  w: { settle: () => Promise<void> },
  players: Player[],
  pick: (client: OnlineClient, v: ReturnType<Player['view']>) => void,
) {
  const mover = players.find((p) => p.view().you === p.view().state.currentPlayer)!;
  pick(mover.client, mover.view());
  await w.settle();
}

describe('online play, client ↔ server', () => {
  it('seats the first player as X and shows them the lobby', async () => {
    const w = world();
    const ann = w.player('id-ann', 'Ann');
    ann.client.connect('ABCD');
    await w.settle();
    expect(ann.view()).toMatchObject({
      phase: 'joined',
      you: 'X',
      status: 'waiting',
      connected: true,
      players: { X: { name: 'Ann', connected: true } },
    });
  });

  it('plays a whole game to the same result on both screens', async () => {
    const { ann, bo, settle } = await startGame();
    expect(ann.view()).toMatchObject({ you: 'X', status: 'playing' });
    expect(bo.view()).toMatchObject({ you: 'O', status: 'playing' });

    let moves = 0;
    while (ann.view().status === 'playing') {
      await playOne({ settle }, [ann, bo], (client, v) => {
        const m = chooseAiMove(v.state, 'easy', () => 0.37)!;
        client.send({ type: 'move', board: m.board, cell: m.cell });
      });
      moves += 1;
      expect(bo.view().state).toEqual(ann.view().state);
      expect(moves).toBeLessThanOrEqual(81);
    }
    expect(ann.view().status).toBe('ended');
    expect(ann.view().state.winner).not.toBeNull();
    expect(bo.view().state.winner).toBe(ann.view().state.winner);
  });

  it('refuses an out-of-turn move and an illegal move, telling only the sender', async () => {
    const { ann, bo, settle } = await startGame();
    bo.client.send({ type: 'move', board: 0, cell: 0 });
    await settle();
    expect(bo.view().error).toBe("It's not your turn.");
    expect(ann.view().error).toBeNull();
    expect(ann.view().state.lastMove).toBeNull();

    ann.client.send({ type: 'move', board: 4, cell: 0 });
    await settle();
    expect(bo.view().error).toBeNull(); // the game moved on, so Bo's notice is stale
    bo.client.send({ type: 'move', board: 5, cell: 5 }); // must play in board 0
    await settle();
    expect(bo.view().error).toBe('That move is not allowed.');
    expect(getLegalMoves(bo.view().state).every((m) => m.board === 0)).toBe(true);
  });

  it('turns a third player away without showing them the game', async () => {
    const { ann, settle, player } = await startGame();
    ann.client.send({ type: 'move', board: 4, cell: 4 });
    const cy = player('id-cy', 'Cy');
    cy.client.connect('ABCD');
    await settle();

    expect(cy.view()).toMatchObject({
      phase: 'rejected',
      rejected: true,
      you: null,
      error: 'This game already has two players.',
    });
    expect(cy.view().state.lastMove).toBeNull();
    expect(cy.view().players).toEqual({});
    expect(cy.wire().readyState).toBe(3);
    // The two players are unaffected.
    expect(ann.view()).toMatchObject({ status: 'playing', players: { O: { connected: true } } });
  });

  it('keeps the seat and the position across a dropped connection', async () => {
    const { ann, bo, settle } = await startGame();
    ann.client.send({ type: 'move', board: 4, cell: 4 });
    await settle();

    bo.wire().drop(true);
    expect(bo.view()).toMatchObject({ phase: 'joined', you: 'O', connected: false });
    // A move tapped while reconnecting is dropped, not queued ahead of the rejoin.
    bo.client.send({ type: 'move', board: 4, cell: 0 });
    await settle();

    expect(bo.view()).toMatchObject({ you: 'O', connected: true, error: null });
    expect(bo.view().state.lastMove).toEqual({ board: 4, cell: 4 });
    expect(ann.view().players.O?.connected).toBe(true);

    bo.client.send({ type: 'move', board: 4, cell: 0 });
    await settle();
    expect(ann.view().state.lastMove).toEqual({ board: 4, cell: 0 });
  });

  it('shows the opponent as offline when they leave, and lets them come back', async () => {
    const { ann, bo, settle } = await startGame();
    bo.client.leave();
    await settle();
    expect(bo.view().phase).toBe('idle');
    expect(ann.view().players.O?.connected).toBe(false);
    expect(ann.view().claimableAt).not.toBeNull();

    bo.client.connect('ABCD');
    await settle();
    expect(bo.view()).toMatchObject({ phase: 'joined', you: 'O' });
    expect(ann.view().players.O?.connected).toBe(true);
    expect(ann.view().claimableAt).toBeNull();
  });

  it('rematch swaps seats, and neither screen ever shows the other player’s request as its own', async () => {
    const { ann, bo, settle } = await startGame();
    while (ann.view().status === 'playing') {
      await playOne({ settle }, [ann, bo], (client, v) => {
        const m = chooseAiMove(v.state, 'easy', () => 0.11)!;
        client.send({ type: 'move', board: m.board, cell: m.cell });
      });
    }

    // Watch every state Ann's screen passes through during the swap.
    const seen: { you: string | null; iAsked: boolean; theyAsked: boolean }[] = [];
    ann.client.subscribe(() => {
      const v = ann.view();
      if (!v.you) return;
      const them = v.you === 'X' ? 'O' : 'X';
      seen.push({ you: v.you, iAsked: v.rematch[v.you], theyAsked: v.rematch[them] });
    });

    ann.client.send({ type: 'rematch' });
    await settle();
    expect(ann.view().rematch).toEqual({ X: true, O: false });
    expect(bo.view().rematch).toEqual({ X: true, O: false });

    bo.client.send({ type: 'rematch' });
    await settle();
    expect(ann.view()).toMatchObject({ you: 'O', status: 'playing', rematch: { X: false, O: false } });
    expect(bo.view()).toMatchObject({ you: 'X', status: 'playing' });
    expect(ann.view().state.lastMove).toBeNull();
    // Ann asked; at no point did her screen claim the opponent had asked instead.
    expect(seen.some((s) => s.theyAsked)).toBe(false);
  });

  it('a player who asks for a rematch and then leaves cannot be "accepted" into an empty game', async () => {
    const { ann, bo, settle } = await startGame();
    while (ann.view().status === 'playing') {
      await playOne({ settle }, [ann, bo], (client, v) => {
        const m = chooseAiMove(v.state, 'easy', () => 0.73)!;
        client.send({ type: 'move', board: m.board, cell: m.cell });
      });
    }
    ann.client.send({ type: 'rematch' });
    await settle();
    ann.client.leave();
    await settle();
    expect(bo.view().rematch).toEqual({ X: false, O: false });

    bo.client.send({ type: 'rematch' });
    await settle();
    expect(bo.view().status).toBe('ended');
  });
});
