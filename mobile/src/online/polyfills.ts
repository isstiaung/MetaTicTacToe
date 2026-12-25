// SPDX-License-Identifier: MIT

/**
 * The one browser global `partysocket` needs that React Native does not provide.
 *
 * In React Native, `partysocket` re-dispatches every server message as
 * `new MessageEvent(type, init)`. React Native 0.88 has `Event` and `EventTarget` (0.85 had
 * neither, and the app crashed on launch) but no global `MessageEvent`, so without this the
 * first message from the server throws and the session never leaves "connecting". Import this
 * module before `partysocket`.
 */
const scope = globalThis as { MessageEvent?: unknown };

if (typeof scope.MessageEvent === 'undefined') {
  scope.MessageEvent = class MessageEvent extends Event {
    readonly data: unknown;

    constructor(type: string, init?: { data?: unknown }) {
      super(type);
      this.data = init?.data;
    }
  };
}
