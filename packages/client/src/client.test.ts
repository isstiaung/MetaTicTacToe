// SPDX-License-Identifier: MIT

import { describe, it, expect } from 'vitest';
import { createGame } from '@mtt/engine';
import type { ClientMessage, ServerMessage } from '@mtt/protocol';
import { createOnlineClient } from './client';
import type { Identity, SocketLike } from './client';
import { hasConnectionTrouble, toView } from './session';

type Listener = (event: { data?: unknown }) => void;

/** An in-memory stand-in for a reconnecting WebSocket, driven by the test. */
class FakeSocket implements SocketLike {
  readyState = 0;
  sent: ClientMessage[] = [];
  closed = false;
  private listeners = new Map<string, Set<Listener>>();

  constructor(public code: string) {}

  send(data: string) {
    if (this.closed) throw new Error('send after close');
    this.sent.push(JSON.parse(data) as ClientMessage);
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  addEventListener(type: string, l: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(l);
  }
  removeEventListener(type: string, l: Listener) {
    this.listeners.get(type)?.delete(l);
  }
  listenerCount() {
    return [...this.listeners.values()].reduce((n, s) => n + s.size, 0);
  }

  private emit(type: string, event: { data?: unknown } = {}) {
    for (const l of [...(this.listeners.get(type) ?? [])]) l(event);
  }
  open() {
    this.readyState = 1;
    this.emit('open');
  }
  drop() {
    this.readyState = 3;
    this.emit('close');
  }
  receive(msg: ServerMessage | string) {
    this.emit('message', { data: typeof msg === 'string' ? msg : JSON.stringify(msg) });
  }
}

const last = <T>(items: T[]): T => items[items.length - 1];

const ME: Identity = { playerId: 'p-1', name: 'Ann' };
const JOIN: ClientMessage = { type: 'join', playerId: 'p-1', name: 'Ann' };
const sync: ServerMessage = {
  type: 'sync',
  status: 'playing',
  game: createGame(),
  players: { X: { name: 'Ann', connected: true }, O: { name: 'Bo', connected: true } },
  rematch: { X: false, O: false },
  turnDeadline: null,
  claimableAt: null,
  forfeit: null,
};

/** Let the identity promise (and anything chained on it) settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function setup(identity: () => Identity | Promise<Identity> = () => ME) {
  const sockets: FakeSocket[] = [];
  let identityCalls = 0;
  const client = createOnlineClient({
    openSocket(code) {
      const s = new FakeSocket(code);
      sockets.push(s);
      return s;
    },
    identity() {
      identityCalls += 1;
      return identity();
    },
  });
  let notified = 0;
  client.subscribe(() => (notified += 1));
  return {
    client,
    sockets,
    view: () => toView(client.getState()),
    identityCalls: () => identityCalls,
    notified: () => notified,
  };
}

async function seated() {
  const t = setup();
  t.client.connect('ABCD');
  await flush();
  const socket = t.sockets[0];
  socket.open();
  socket.receive({ type: 'assigned', you: 'X', code: 'ABCD' });
  socket.receive(sync);
  return { ...t, socket };
}

describe('createOnlineClient', () => {
  it('opens a socket for the room and sends join as the first frame', async () => {
    const t = setup();
    t.client.connect('ABCD');
    expect(t.view().phase).toBe('connecting');
    await flush();
    expect(t.sockets.map((s) => s.code)).toEqual(['ABCD']);

    t.sockets[0].open();
    expect(t.sockets[0].sent).toEqual([JOIN]);
    expect(t.view()).toMatchObject({ phase: 'joining', connected: true });
  });

  it('renders what the server sends', async () => {
    const t = await seated();
    expect(t.view()).toMatchObject({ phase: 'joined', you: 'X', status: 'playing', connected: true });
    expect(t.view().players.O?.name).toBe('Bo');
  });

  it('notifies subscribers on change, and stops after unsubscribe', async () => {
    const t = setup();
    let extra = 0;
    const off = t.client.subscribe(() => (extra += 1));
    t.client.connect('ABCD');
    expect(extra).toBe(1);
    off();
    await flush();
    t.sockets[0].open();
    expect(extra).toBe(1);
    expect(t.notified()).toBe(2);
  });

  it('sends intents only while seated on a live socket', async () => {
    const t = await seated();
    t.client.send({ type: 'move', board: 4, cell: 4 });
    expect(last(t.socket.sent)).toEqual({ type: 'move', board: 4, cell: 4 });

    t.socket.drop();
    const before = t.socket.sent.length;
    t.client.send({ type: 'rematch' });
    t.client.send({ type: 'move', board: 0, cell: 0 });
    expect(t.socket.sent.length).toBe(before);
  });

  it('rejoins with the same identity on every reconnect, resolving identity once', async () => {
    const t = await seated();
    t.socket.drop();
    expect(t.view()).toMatchObject({ phase: 'joined', you: 'X', connected: false });
    t.socket.open(); // the reconnecting socket re-opens itself
    expect(t.socket.sent.filter((m) => m.type === 'join')).toEqual([JOIN, JOIN]);
    expect(t.view().connected).toBe(true);
    expect(t.identityCalls()).toBe(1);
  });

  it('re-sends join when the server reports not_joined', async () => {
    const t = await seated();
    t.socket.receive({ type: 'error', code: 'not_joined', message: 'Join first.' });
    expect(t.socket.sent.filter((m) => m.type === 'join')).toHaveLength(2);
  });

  it('on room_full: shows the rejection and closes the socket for good, without a leave', async () => {
    const t = setup();
    t.client.connect('ABCD');
    await flush();
    const socket = t.sockets[0];
    socket.open();
    socket.receive({ type: 'error', code: 'room_full', message: 'This game already has two players.' });

    expect(t.view()).toMatchObject({ phase: 'rejected', rejected: true, error: 'This game already has two players.' });
    expect(socket.closed).toBe(true);
    expect(socket.sent).toEqual([JOIN]);
    expect(socket.listenerCount()).toBe(0);
  });

  it('leave says goodbye once, closes, detaches, and is idempotent', async () => {
    const t = await seated();
    t.client.leave();
    t.client.leave();
    expect(t.socket.sent.filter((m) => m.type === 'leave')).toHaveLength(1);
    expect(t.socket.closed).toBe(true);
    expect(t.socket.listenerCount()).toBe(0);
    expect(t.view().phase).toBe('idle');
  });

  it('does not try to say goodbye over a socket that is not open', async () => {
    const t = await seated();
    t.socket.drop();
    t.client.leave();
    expect(t.socket.sent.some((m) => m.type === 'leave')).toBe(false);
    expect(t.socket.closed).toBe(true);
  });

  it('opens no socket if we leave before identity has loaded', async () => {
    let resolve!: (id: Identity) => void;
    const t = setup(() => new Promise<Identity>((r) => (resolve = r)));
    t.client.connect('ABCD');
    await flush();
    t.client.leave();
    resolve(ME);
    await flush();
    expect(t.sockets).toHaveLength(0);
    expect(t.view().phase).toBe('idle');
  });

  it('survives connect → leave → connect in one tick (React StrictMode) with a single socket', async () => {
    const t = setup();
    t.client.connect('ABCD');
    t.client.leave();
    t.client.connect('ABCD');
    await flush();
    expect(t.sockets).toHaveLength(1);
    t.sockets[0].open();
    expect(t.sockets[0].sent).toEqual([JOIN]);
  });

  it('switching rooms leaves the old socket and resolves identity afresh', async () => {
    const t = await seated();
    t.client.connect('WXYZ');
    await flush();
    expect(last(t.socket.sent)).toEqual({ type: 'leave' });
    expect(t.socket.closed).toBe(true);
    expect(t.sockets.map((s) => s.code)).toEqual(['ABCD', 'WXYZ']);
    expect(t.identityCalls()).toBe(2);

    // Late events from the old socket no longer reach the machine.
    t.socket.receive({ type: 'assigned', you: 'O', code: 'ABCD' });
    expect(t.view()).toMatchObject({ phase: 'connecting', code: 'WXYZ', you: null });
  });

  it('ignores frames that are not valid server messages', async () => {
    const t = await seated();
    const before = t.client.getState();
    for (const junk of ['not json', 'null', '42', '{"type":"bogus"}', '{}']) t.socket.receive(junk);
    expect(t.client.getState()).toBe(before);
  });

  it('reports trouble, instead of hanging silently, when identity cannot be loaded', async () => {
    const t = setup(() => Promise.reject(new Error('storage exploded')));
    t.client.connect('ABCD');
    await flush();
    expect(t.sockets).toHaveLength(0);
    expect(t.view().phase).toBe('connecting');
    expect(hasConnectionTrouble(t.view())).toBe(true);
  });

  it('reports trouble when the socket cannot be created', async () => {
    const client = createOnlineClient({
      identity: () => ME,
      openSocket() {
        throw new Error('no WebSocket here');
      },
    });
    client.connect('ABCD');
    await flush();
    expect(hasConnectionTrouble(toView(client.getState()))).toBe(true);
  });
});
