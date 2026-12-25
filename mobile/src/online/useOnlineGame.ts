// SPDX-License-Identifier: MIT

/**
 * Online (internet PvP) game hook.
 *
 * The connection lifecycle and wire protocol live in `@mtt/client` — an explicit state machine
 * (`idle → connecting → joining → joined`, or `rejected`) shared with the web app and unit tested
 * there. This hook only supplies the React Native parts: a `partysocket` connection, the identity
 * persisted in AsyncStorage, and a React subscription. The server is AUTHORITATIVE: the UI renders
 * the `sync` it broadcasts and never calls `applyMove` itself.
 *
 * Reconnection: `partysocket` auto-reconnects, which covers the app being backgrounded, and the
 * client re-sends `join` on every open so the server re-binds the socket to our existing seat.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import './polyfills';
import { PartySocket } from 'partysocket';
import { createOnlineClient, toView } from '@mtt/client';
import type { OnlineView } from '@mtt/client';
import { currentSessionToken } from './auth';
import { PARTYKIT_HOST } from './config';
import { loadName, loadPlayerId, newId } from './identity';

/** What the online screen renders: the session view plus the actions a player can take. */
export interface UseOnlineGame extends OnlineView {
  /** Send a move intent (server validates turn + legality). */
  sendMove: (board: number, cell: number) => void;
  /** Ask for (or accept) a rematch. */
  sendRematch: () => void;
  /** Claim the win because the opponent has been offline too long. */
  sendClaim: () => void;
  /** Leave the room and tear down the socket. Safe to call more than once. */
  leave: () => void;
}

export function useOnlineGame(code: string): UseOnlineGame {
  const [client] = useState(() =>
    createOnlineClient({
      // Loaded once per session, before the socket opens, and reused for every (re)join.
      identity: async () => {
        const [playerId, name] = await Promise.all([loadPlayerId(), loadName()]);
        return { playerId, name };
      },
      // `query` runs on every (re)connect: attach the cached session token so the server's
      // connect gate lets us through. The token is minted before this screen is shown.
      openSocket: (room) =>
        new PartySocket({
          host: PARTYKIT_HOST,
          room,
          // The connection's own id. Given here because `partysocket` would otherwise make one
          // with the global `crypto`, which React Native does not have — it throws, and the
          // socket never opens.
          id: newId(),
          query: async () => ({ token: currentSessionToken() }),
        }),
    }),
  );

  // Connect on mount / code change; leave (telling the server) on unmount.
  useEffect(() => {
    client.connect(code);
    return () => client.leave();
  }, [client, code]);

  const session = useSyncExternalStore(client.subscribe, client.getState);
  const view = useMemo(() => toView(session), [session]);

  const sendMove = useCallback(
    (board: number, cell: number) => client.send({ type: 'move', board, cell }),
    [client],
  );
  const sendRematch = useCallback(() => client.send({ type: 'rematch' }), [client]);
  const sendClaim = useCallback(() => client.send({ type: 'claim' }), [client]);

  return { ...view, code, sendMove, sendRematch, sendClaim, leave: client.leave };
}
