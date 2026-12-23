// SPDX-License-Identifier: MIT

/**
 * Cloudflare Workers adapter (via partyserver). One Durable Object instance == one match room.
 *
 * It stays intentionally thin: it parses messages, delegates every decision to the pure `reduce`
 * in `room.ts` (which reuses `@mtt/engine`), persists the room to DO storage so it survives
 * hibernation/eviction, and fans out replies and the room state (to seated players only). All testable logic lives in `room.ts`.
 *
 * The Durable Object binding is named `Main`, which partyserver maps to the default party "main"
 * that partysocket uses — so the web and mobile clients connect unchanged.
 *
 * Abuse prevention (see `auth.ts`): the `fetch` handler exposes a `/auth` endpoint that trades a
 * Cloudflare Turnstile solve for a short-lived session token, and `onBeforeConnect` rejects any
 * socket that doesn't carry a valid one, or that names something other than a room code — before a
 * Durable Object is created. Both the `/auth` mint and the connection are rate-limited per IP. The gate is active only when its secrets are
 * configured, so local `wrangler dev` stays open and zero-config.
 */
import { Server, routePartykitRequest } from 'partyserver';
import type { Connection } from 'partyserver';
import { isValidRoomCode } from '@mtt/protocol';
import type { ServerMessage } from '@mtt/protocol';
import {
  applyTimeout,
  createRoom,
  disconnect,
  reduce,
  ROOM_TTL_MS,
  seatOfPlayer,
  syncMessage,
  type RoomState,
} from './room';
import { parseClientMessage } from './messages';
import { authorizeConnection, issueSessionToken, verifyTurnstile } from './auth';

/** Cloudflare's rate-limit binding surface (configured under `ratelimits` in wrangler.jsonc). */
interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface Env {
  Main: DurableObjectNamespace;
  /** Per-IP cap on session-token minting (the expensive, abuse-prone path). */
  AUTH_LIMITER?: RateLimit;
  /** Per-IP cap on socket connections (blunts connection floods). */
  CONNECT_LIMITER?: RateLimit;
  /** Turnstile secret key (set via `wrangler secret put`). Unset → challenge check skipped (dev). */
  TURNSTILE_SECRET?: string;
  /** HMAC secret for session tokens (set via `wrangler secret put`). Unset → gate disabled (dev). */
  AUTH_SECRET?: string;
  /** Allowed browser origin for `/auth` CORS. Defaults to `*`. */
  WEB_ORIGIN?: string;
}

/** Session tokens last long enough to outlive any single match, so reconnects never re-challenge. */
const SESSION_TTL_SECONDS = 12 * 60 * 60;

/** Per-connection state (survives WebSocket hibernation). */
interface ConnState {
  playerId?: string;
  /**
   * Identifies this socket, set when it joins. A connection's `id` cannot do that: it is
   * partysocket's `_pk`, which a client keeps across reconnects, so the socket that replaces a
   * dead one arrives with the same `id`.
   */
  socket?: string;
}

/** What tells two sockets apart. Sockets bound before `socket` existed fall back to their id. */
const socketKey = (c: Connection<ConnState>): string => c.state?.socket ?? c.id;

export class GameServer extends Server<Env> {
  // Hibernate idle rooms so two players thinking between moves cost ~nothing.
  static options = { hibernate: true };

  private room?: RoomState;

  private async getRoom(): Promise<RoomState> {
    if (!this.room) {
      const stored = await this.ctx.storage.get<RoomState>('room');
      // Coalesce fields added after launch so rooms persisted before they existed
      // load with defined (null) values rather than `undefined`.
      this.room = stored
        ? { ...stored, turnDeadline: stored.turnDeadline ?? null, forfeit: stored.forfeit ?? null }
        : createRoom(this.name);
    }
    return this.room;
  }

  private async persist(): Promise<void> {
    if (this.room) await this.ctx.storage.put('room', this.room);
  }

  /**
   * Whether a connection other than `except` is still bound to `playerId`. A player can briefly
   * hold two: after a network switch the client reconnects and rejoins on a new socket while the
   * server has yet to notice the old one died — its late close must not mark them offline.
   */
  private hasOtherConnection(playerId: string, except: Connection<ConnState>): boolean {
    const self = socketKey(except);
    for (const c of this.getConnections<ConnState>()) {
      if (socketKey(c) !== self && c.state?.playerId === playerId) return true;
    }
    return false;
  }

  /**
   * Bind `conn` to `playerId` once its join is accepted, and retire the socket it replaces.
   *
   * A reconnecting client reuses its connection id, and has only one live socket at a time. So
   * an older socket with this id, bound to this player, is the one the client gave up on — the
   * server just hasn't seen it close yet. Unbind and close it now: when its close does arrive
   * it is nobody's, and can neither mark the player offline nor hold their seat after a leave.
   */
  private bind(conn: Connection<ConnState>, playerId: string): void {
    const socket = conn.state?.socket ?? crypto.randomUUID();
    conn.setState({ playerId, socket });
    for (const c of this.getConnections<ConnState>()) {
      if (c.id === conn.id && c.state?.playerId === playerId && c.state.socket !== socket) {
        c.setState({});
        c.close(1000, 'replaced by a newer connection');
      }
    }
  }

  /**
   * Free the room: wipe its storage (which clears the alarm too) so the code is reusable, and
   * close every socket still attached to it.
   */
  private async freeRoom(): Promise<void> {
    await this.ctx.storage.deleteAll();
    this.room = undefined;
    // A tab left open all this time still holds a socket bound to a seat that no longer
    // exists, and would never hear from the room again. Close it: the client reconnects and
    // joins whatever room the code now names, like anyone else arriving.
    for (const c of this.getConnections<ConnState>()) {
      c.setState({});
      c.close(1001, 'room expired');
    }
  }

  /** True while at least one seat is connected — the move clock only runs then. */
  private someoneConnected(room: RoomState): boolean {
    return Boolean(room.seats.X?.connected || room.seats.O?.connected);
  }

  /** When the move clock is live, the absolute time it lapses; else null. */
  private moveDeadline(room: RoomState): number | null {
    return room.status === 'playing' && room.turnDeadline !== null && this.someoneConnected(room)
      ? room.turnDeadline
      : null;
  }

  /**
   * Keep the single Durable Object alarm in lockstep with the room. Two timers
   * share it: the per-move clock (when a game is live with someone watching) and
   * the idle-room cleanup ({@link ROOM_TTL_MS} after the last action). We always
   * have a cleanup alarm pending, and arm for the earliest of the two.
   */
  private async syncAlarm(): Promise<void> {
    const room = this.room;
    if (!room) return;
    const cleanupAt = room.lastActivityAt + ROOM_TTL_MS;
    const move = this.moveDeadline(room);
    const next = move !== null ? Math.min(move, cleanupAt) : cleanupAt;
    const existing = await this.ctx.storage.getAlarm();
    if (existing !== next) await this.ctx.storage.setAlarm(next);
  }

  /**
   * Fired by the runtime for whichever shared deadline came due:
   *
   * 1. **Cleanup** — the room has been idle for {@link ROOM_TTL_MS}, or was never
   *    joined at all: free it (see `freeRoom`) and stop.
   * 2. **Move clock** — the current player ran out of time: auto-play an `easy`
   *    move, broadcast it, and re-arm for the next turn.
   *
   * The `+1_000` slack absorbs the runtime firing a hair early; if neither
   * deadline is actually due we just re-arm via `syncAlarm`.
   */
  async onAlarm(): Promise<void> {
    // Woken with nothing in memory and nothing stored: this code was only ever connected to,
    // never joined (a room is stored on its first message). `getRoom` would make a brand-new
    // room that looks active, and the cleanup alarm would re-arm every six hours for good.
    if (!this.room && (await this.ctx.storage.get('room')) === undefined) {
      await this.freeRoom();
      return;
    }

    const room = await this.getRoom();
    const now = Date.now();

    if (now + 1_000 >= room.lastActivityAt + ROOM_TTL_MS) {
      // Idle too long.
      await this.freeRoom();
      return;
    }

    const move = this.moveDeadline(room);
    if (move !== null && now + 1_000 >= move) {
      const result = applyTimeout(room, now);
      this.room = result.room;
      if (result.broadcast) this.broadcastSync();
      await this.persist();
    }

    await this.syncAlarm();
  }

  async onConnect(_conn: Connection<ConnState>) {
    // Nothing is sent yet: the room's state goes only to seated players (see `broadcastSync`),
    // so a connection learns it by sending `join` and being given a seat.
    await this.getRoom();
    // Ensure a cleanup alarm exists even for a connect-only room (no join yet).
    await this.syncAlarm();
  }

  /**
   * Send the room's state to every connection that holds a seat. Connections that have not
   * joined — or were refused because the room is full — get nothing, so knowing a room code is
   * not enough to watch a game.
   */
  private broadcastSync(): void {
    const room = this.room;
    if (!room) return;
    const sync = JSON.stringify(syncMessage(room));
    for (const c of this.getConnections<ConnState>()) {
      if (c.state?.playerId && seatOfPlayer(room, c.state.playerId)) c.send(sync);
    }
  }

  async onMessage(sender: Connection<ConnState>, raw: string | ArrayBuffer) {
    const msg = typeof raw === 'string' ? parseClientMessage(raw) : null;
    if (!msg) {
      const error: ServerMessage = { type: 'error', code: 'bad_message', message: 'Malformed message.' };
      sender.send(JSON.stringify(error));
      return;
    }

    const room = await this.getRoom();
    const connPlayerId = sender.state?.playerId;

    if (msg.type === 'leave' && connPlayerId) {
      // This socket is done; unbind it so its close doesn't count again. The player only goes
      // offline if this was their last connection (e.g. not one of two open tabs).
      sender.setState({});
      if (this.hasOtherConnection(connPlayerId, sender)) return;
    }

    const result = reduce(room, connPlayerId, msg, Date.now());
    this.room = result.room;

    // Bind the connection to its player id once a join is accepted (an `assigned` reply).
    if (msg.type === 'join' && result.reply.some((m) => m.type === 'assigned')) {
      this.bind(sender, msg.playerId);
    }

    for (const m of result.reply) sender.send(JSON.stringify(m));
    if (result.reseated) this.sendSeats();
    if (result.broadcast) this.broadcastSync();
    await this.persist();
    await this.syncAlarm();
  }

  /** Tell every joined connection which seat it now holds (seats swap on a rematch). */
  private sendSeats(): void {
    const room = this.room;
    if (!room) return;
    for (const c of this.getConnections<ConnState>()) {
      const seat = c.state?.playerId ? seatOfPlayer(room, c.state.playerId) : undefined;
      if (seat) {
        const assigned: ServerMessage = { type: 'assigned', you: seat, code: room.code };
        c.send(JSON.stringify(assigned));
      }
    }
  }

  async onClose(conn: Connection<ConnState>) {
    const playerId = conn.state?.playerId;
    if (!playerId) return;
    // A newer connection already holds this player (a reconnect raced ahead of this close).
    if (this.hasOtherConnection(playerId, conn)) return;
    const room = await this.getRoom();
    const result = disconnect(room, playerId, Date.now());
    this.room = result.room;
    if (result.broadcast) this.broadcastSync();
    await this.persist();
    // If that was the last connection, syncAlarm pauses the clock; otherwise it
    // keeps running so the remaining player still gets an auto-move on timeout.
    await this.syncAlarm();
  }
}

function corsHeaders(env: Env): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': env.WEB_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

function json(data: unknown, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/**
 * `POST /auth` — trade a Turnstile token for a session token. Rate-limited per IP. In production
 * the Turnstile check runs; in dev (no secrets) it's skipped and a placeholder token is returned
 * (the connect gate is also disabled there, so any value passes). Half-configured —
 * `AUTH_SECRET` without `TURNSTILE_SECRET` — it refuses (503) rather than mint free tokens.
 */
async function handleAuth(request: Request, env: Env): Promise<Response> {
  const cors = corsHeaders(env);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method !== 'POST') {
    return json({ error: 'method_not_allowed' }, 405, cors);
  }

  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const limited = await env.AUTH_LIMITER?.limit({ key: ip });
  if (limited && !limited.success) return json({ error: 'rate_limited' }, 429, cors);

  let turnstileToken = '';
  try {
    const body = (await request.json()) as { turnstileToken?: string };
    turnstileToken = body.turnstileToken ?? '';
  } catch {
    // Missing/invalid body — falls through; rejected below if Turnstile is required.
  }

  if (env.TURNSTILE_SECRET) {
    const human = await verifyTurnstile(turnstileToken, env.TURNSTILE_SECRET, ip);
    if (!human) return json({ error: 'challenge_failed' }, 403, cors);
  } else if (env.AUTH_SECRET) {
    // Gate on but no challenge configured: minting real tokens for anyone would make the gate
    // look active while letting everyone through. Fail closed until TURNSTILE_SECRET is set.
    return json({ error: 'turnstile_not_configured' }, 503, cors);
  }

  const token = env.AUTH_SECRET
    ? await issueSessionToken(env.AUTH_SECRET, SESSION_TTL_SECONDS)
    : 'dev';
  return json({ token }, 200, cors);
}

/**
 * Reject the socket upgrade (pre-Durable-Object) unless it names a real room code, is under the
 * rate cap, and is authorized. Every room name is its own Durable Object, so only the codes the
 * clients can produce are let through — not any string a caller cares to invent.
 */
async function gateConnection(request: Request, env: Env, room: string): Promise<Response | void> {
  if (!isValidRoomCode(room)) return new Response('unknown room', { status: 404 });

  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const limited = await env.CONNECT_LIMITER?.limit({ key: ip });
  if (limited && !limited.success) return new Response('rate limited', { status: 429 });

  const ok = await authorizeConnection(request.url, env.AUTH_SECRET);
  if (!ok) return new Response('unauthorized', { status: 401 });
  // returning void lets routePartykitRequest establish the connection
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/auth') return handleAuth(request, env);
    return (
      (await routePartykitRequest(request, env, {
        onBeforeConnect: (req, lobby) => gateConnection(req, env, lobby.name),
      })) || new Response('Not Found', { status: 404 })
    );
  },
} satisfies ExportedHandler<Env>;
