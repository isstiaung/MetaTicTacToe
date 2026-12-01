// SPDX-License-Identifier: MIT

/**
 * Online (internet PvP) game hook, plus the web app's identity and room-link helpers.
 *
 * The connection lifecycle and wire protocol live in `@mtt/client` — an explicit state machine
 * (`idle → connecting → joining → joined`, or `rejected`) shared with the mobile app and unit
 * tested there. This hook only supplies the browser-specific parts: a `partysocket` connection,
 * the persisted identity, and a React subscription. The server is authoritative: the UI renders
 * the `sync` it broadcasts and never calls `applyMove` itself.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { PartySocket } from 'partysocket';
import { createOnlineClient, toView } from '@mtt/client';
import type { OnlineView } from '@mtt/client';
import { isValidRoomCode, normalizeRoomCode } from '@mtt/protocol';
import { currentSessionToken } from './auth';

const PARTYKIT_HOST = import.meta.env.VITE_PARTYKIT_HOST ?? '127.0.0.1:1999';

const PLAYER_ID_KEY = 'mtt.playerId';
const NAME_KEY = 'mtt.name';

/** The id for this page load when storage is unavailable — one id, so reconnects keep the seat. */
let ephemeralId: string | null = null;

/**
 * A fresh random id. `crypto.randomUUID` only exists in secure contexts (https or localhost), so
 * a page served over plain http on a LAN address needs the fallback. Never throws.
 */
function newPlayerId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    const part = () => Math.random().toString(36).slice(2, 10);
    return `p_${part()}${part()}${part()}`;
  }
}

/** Read (and lazily create) the stable player id persisted in localStorage. Never throws. */
export function getPlayerId(): string {
  try {
    let id = localStorage.getItem(PLAYER_ID_KEY);
    if (!id) {
      id = newPlayerId();
      localStorage.setItem(PLAYER_ID_KEY, id);
    }
    return id;
  } catch {
    // Private mode / storage disabled: fall back to an id that lasts until the page is closed.
    ephemeralId ??= newPlayerId();
    return ephemeralId;
  }
}

/** Read the persisted display name, defaulting to "Player". */
export function getStoredName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? 'Player';
  } catch {
    return 'Player';
  }
}

/** Whether the player has ever set a display name (vs. the "Player" default). */
export function hasStoredName(): boolean {
  try {
    return (localStorage.getItem(NAME_KEY) ?? '').trim().length > 0;
  } catch {
    return false;
  }
}

/** Persist the display name for future sessions. */
export function storeName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // ignore
  }
}

const ROOM_PARAM = 'room';

/** Read a valid room code from the current URL (`?room=CODE`), or '' if there is none. */
export function getRoomFromUrl(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const code = normalizeRoomCode(params.get(ROOM_PARAM) ?? '');
    return isValidRoomCode(code) ? code : '';
  } catch {
    return '';
  }
}

/** Build a shareable absolute URL that auto-joins the given room code. */
export function roomShareUrl(code: string): string {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set(ROOM_PARAM, code);
    url.hash = '';
    return url.toString();
  } catch {
    return code;
  }
}

/**
 * Reflect the active room in the address bar (`?room=CODE`) without adding a
 * history entry, so a refresh rejoins and the link is always shareable. Pass
 * `null` to clear it (e.g. on leaving the room).
 */
export function setRoomInUrl(code: string | null): void {
  try {
    const url = new URL(window.location.href);
    if (code) url.searchParams.set(ROOM_PARAM, code);
    else url.searchParams.delete(ROOM_PARAM);
    window.history.replaceState(null, '', url.toString());
  } catch {
    // History/URL unavailable — auto-join via link simply won't persist.
  }
}

/** What the online screens render: the session view plus the actions a player can take. */
export interface OnlineGame extends OnlineView {
  sendMove: (board: number, cell: number) => void;
  sendRematch: () => void;
  sendClaim: () => void;
  leave: () => void;
}

/**
 * Connect to the room identified by `code`. Pass an empty `code` to stay
 * disconnected (used before the player holds a session token).
 */
export function useOnlineGame(code: string, name: string): OnlineGame {
  // The latest name, read when a session starts, without reconnecting on each keystroke.
  const nameRef = useRef(name);
  nameRef.current = name;

  const [client] = useState(() =>
    createOnlineClient({
      identity: () => ({ playerId: getPlayerId(), name: nameRef.current }),
      // `query` runs on every (re)connect: attach the cached session token so the server's
      // connect gate lets us through.
      openSocket: (room) =>
        new PartySocket({
          host: PARTYKIT_HOST,
          room,
          query: async () => ({ token: currentSessionToken() }),
        }),
    }),
  );

  // Connect when a code is given; leave (telling the server) when it changes or we unmount.
  useEffect(() => {
    if (!code) return;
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
