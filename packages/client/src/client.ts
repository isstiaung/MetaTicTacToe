// SPDX-License-Identifier: MIT

/**
 * The driver for the online session machine: owns the socket and the player's identity, feeds
 * socket events into `transition`, and performs the effects it returns. No React, no DOM, no
 * `partysocket` import — each app supplies its own socket factory and identity source, and wraps
 * `subscribe` / `getState` in a hook.
 */
import type { ClientMessage, ServerMessage } from '@mtt/protocol';
import { initialOnlineState, transition } from './session';
import type { Intent, OnlineEffect, OnlineEvent, OnlineState } from './session';

/** `WebSocket.OPEN`. */
const OPEN = 1;

/** The slice of a (reconnecting) WebSocket the driver uses. `partysocket` satisfies it. */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'close' | 'message', listener: (event: any) => void): void;
  removeEventListener(type: 'open' | 'close' | 'message', listener: (event: any) => void): void;
}

export interface Identity {
  /** Stable per-install id; the server re-seats a reconnecting player by it. */
  playerId: string;
  name: string;
}

export interface OnlineClientDeps {
  /** Open an auto-reconnecting socket to `code`'s room. */
  openSocket(code: string): SocketLike;
  /**
   * Who we are. Resolved once per `connect` and reused for every (re)join of that session, so a
   * reconnect always reclaims the same seat.
   */
  identity(): Identity | Promise<Identity>;
}

export interface OnlineClient {
  getState(): OnlineState;
  /** Call `listener` after every state change. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
  connect(code: string): void;
  /** Leave the room (telling the server, if connected) and go idle. Safe to call repeatedly. */
  leave(): void;
  /** Send a move / rematch / claim. Dropped unless seated on a live connection. */
  send(intent: Intent): void;
}

function parseServerMessage(data: unknown): ServerMessage | null {
  if (typeof data !== 'string') return null;
  try {
    const msg = JSON.parse(data) as { type?: unknown } | null;
    if (msg === null || typeof msg !== 'object') return null;
    return msg.type === 'assigned' || msg.type === 'sync' || msg.type === 'error'
      ? (msg as ServerMessage)
      : null;
  } catch {
    return null;
  }
}

export function createOnlineClient(deps: OnlineClientDeps): OnlineClient {
  let state: OnlineState = initialOnlineState;
  const listeners = new Set<() => void>();

  let socket: SocketLike | null = null;
  let detach: (() => void) | null = null;
  let identity: Identity | null = null;
  /** Bumped whenever the current socket session ends; stale async work checks it and bails. */
  let session = 0;

  function dispatch(event: OnlineEvent): void {
    const result = transition(state, event);
    if (result.state !== state) {
      state = result.state;
      for (const listener of [...listeners]) listener();
    }
    for (const effect of result.effects) perform(effect);
  }

  function sendRaw(msg: ClientMessage): void {
    if (!socket || socket.readyState !== OPEN) return;
    try {
      socket.send(JSON.stringify(msg));
    } catch {
      // The socket died between the check and the send; the close event will follow.
    }
  }

  function closeSocket(leave: boolean): void {
    session += 1;
    identity = null;
    const s = socket;
    if (!s) return;
    if (leave) sendRaw({ type: 'leave' });
    detach?.();
    detach = null;
    socket = null;
    s.close();
  }

  function openSocket(code: string): void {
    session += 1;
    const mine = session;
    Promise.resolve()
      .then(() => deps.identity())
      .then((id) => {
        if (mine !== session) return; // Left (or reconnected elsewhere) while identity loaded.
        identity = id;
        const s = deps.openSocket(code);
        const onOpen = () => dispatch({ type: 'socket_open' });
        const onClose = () => dispatch({ type: 'socket_close' });
        const onMessage = (event: { data?: unknown }) => {
          const msg = parseServerMessage(event.data);
          if (msg) dispatch({ type: 'server', msg });
        };
        s.addEventListener('open', onOpen);
        s.addEventListener('close', onClose);
        s.addEventListener('message', onMessage);
        socket = s;
        detach = () => {
          s.removeEventListener('open', onOpen);
          s.removeEventListener('close', onClose);
          s.removeEventListener('message', onMessage);
        };
      })
      .catch(() => {
        // Identity could not be loaded, or the socket could not be created. Nothing will retry
        // on its own, so tell the machine: the UI then reports trouble instead of spinning.
        if (mine === session) dispatch({ type: 'connect_failed' });
      });
  }

  function perform(effect: OnlineEffect): void {
    switch (effect.type) {
      case 'open_socket':
        openSocket(effect.code);
        break;
      case 'close_socket':
        closeSocket(effect.leave);
        break;
      case 'send_join':
        if (identity) sendRaw({ type: 'join', playerId: identity.playerId, name: identity.name });
        break;
      case 'send':
        sendRaw(effect.msg);
        break;
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    connect: (code) => dispatch({ type: 'connect', code }),
    leave: () => dispatch({ type: 'leave' }),
    send: (msg) => dispatch({ type: 'intent', msg }),
  };
}
