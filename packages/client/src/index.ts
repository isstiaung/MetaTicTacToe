// SPDX-License-Identifier: MIT

export {
  CONNECTION_TROUBLE_AFTER,
  hasConnectionTrouble,
  initialOnlineState,
  toView,
  transition,
} from './session';
export type {
  Intent,
  OnlineEffect,
  OnlineEvent,
  OnlinePhase,
  OnlineState,
  OnlineView,
  RoomSnapshot,
  TransitionResult,
} from './session';

export { createOnlineClient } from './client';
export type { Identity, OnlineClient, OnlineClientDeps, SocketLike } from './client';

export {
  EXPIRY_MARGIN_MS,
  FALLBACK_LIFETIME_MS,
  authBaseUrl,
  createTokenStore,
  decodeExpMs,
  isLocalHost,
} from './token';
export type { FetchLike, TokenRecord, TokenStore, TokenStoreDeps } from './token';
