import {
  CHAT_SOCKET_CLOSED_CODE,
  CHAT_SOCKET_PING,
  CHAT_SOCKET_REPLACED_CODE,
  chatEvent,
  type ChatEvent,
} from "../../shared/schemas/chat";

// ceiling: after a drop the first retry waits up to a second and each next one doubles, to this cap.
// A deploy drops every socket at once, so the wait is randomised (see `reconnectDelay`) to spread the
// reconnects out. Revisit if rooms are slow to come back after a deploy.
export const CHAT_RECONNECT_BASE_MS = 1000;
export const CHAT_RECONNECT_MAX_MS = 30_000;

// ceiling: a connection must stay open this long before the backoff starts over, so a server that
// accepts and immediately drops sockets cannot be hammered at the base delay. Revisit if recovery
// after a flaky network feels slow.
export const CHAT_STABLE_OPEN_MS = 10_000;

// ceiling: the keepalive pings this often and waits this long for the answer. The room answers
// without waking from hibernation, so it costs nothing on the server. In `vp dev` a server-side
// close frame never reaches the page, so this is also how a dead socket is noticed there. Revisit if
// dead connections linger or the pings show up in usage.
export const CHAT_PING_INTERVAL_MS = 25_000;
export const CHAT_PONG_TIMEOUT_MS = 10_000;

// ceiling: "Reconnecting..." only shows once the socket has been down this long, so a quick
// reconnect (a tab switch, a deploy blip) does not flash it. Revisit if people miss the state.
export const CHAT_RECONNECTING_DELAY_MS = 2000;

/** How long to wait before retry number `attempt` (0 for the first): half the capped backoff plus a random half. */
export function reconnectDelay(attempt: number, random: () => number): number {
  const ceiling = Math.min(CHAT_RECONNECT_MAX_MS, CHAT_RECONNECT_BASE_MS * 2 ** attempt);
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

/** The part of `WebSocket` the manager uses, so a test can pass a fake. */
export type SocketLike = {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
};

export type ChatSocketOptions = {
  url: () => string;
  onEvent: (event: ChatEvent) => void;
  /** Every time a socket opens (also the first): the caller resyncs the room over HTTP. */
  onOpen: () => void;
  /** True while a socket is open. */
  onStatus: (open: boolean) => void;
  /**
   * The server ended the socket because the session or rights changed (close code 4001). Resolves
   * true when the session is still fine and the socket should reconnect, false to stay down.
   */
  onSessionClosed: () => Promise<boolean>;
  /**
   * A socket closed without ever opening (the upgrade was refused, or the network blocks sockets).
   * The caller checks over HTTP: a lost session goes to login, and the room still updates at the
   * backoff's pace.
   */
  onFailedToOpen?: () => void;
  createSocket?: (url: string) => SocketLike;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  random?: () => number;
};

export type ChatSocket = {
  /** The screen's visibility. Showing it connects (and ends a "replaced" pause); hiding it closes the socket. */
  setVisible: (visible: boolean) => void;
  /**
   * Drops the open socket and goes through the normal backoff reconnect (the attempt counter keeps
   * growing). For when something the socket depends on, such as the resync after it opened, failed.
   */
  reconnect: () => void;
  /** Unmount: closes the socket and cancels every timer. */
  destroy: () => void;
};

/**
 * The room's live socket, outside React. It connects only while visible, reconnects with
 * exponential backoff and random jitter, pings to find a dead connection, validates every event with
 * the shared schema and ignores `pong` and anything invalid. A socket closed as "replaced" (this
 * user has too many open) stays closed until the screen is next shown. One closed for a changed
 * session first asks `onSessionClosed` before it reconnects.
 */
export function createChatSocket(options: ChatSocketOptions): ChatSocket {
  const createSocket =
    options.createSocket ?? ((url: string) => new WebSocket(url) as unknown as SocketLike);
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((id) => clearTimeout(id as number));
  const random = options.random ?? Math.random;

  let visible = false;
  let destroyed = false;
  let replaced = false;
  let socket: SocketLike | null = null;
  let opened = false;
  let attempt = 0;
  let reconnectTimer: unknown = null;
  let stableTimer: unknown = null;
  let pingTimer: unknown = null;
  let pongTimer: unknown = null;

  const clearAll = () => {
    for (const t of [reconnectTimer, stableTimer, pingTimer, pongTimer]) {
      if (t !== null) clearTimer(t);
    }
    reconnectTimer = stableTimer = pingTimer = pongTimer = null;
  };

  const detach = (ws: SocketLike) => {
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
  };

  function scheduleReconnect() {
    if (destroyed || !visible || replaced || reconnectTimer !== null) return;
    reconnectTimer = setTimer(
      () => {
        reconnectTimer = null;
        connect();
      },
      reconnectDelay(attempt, random),
    );
    attempt += 1;
  }

  function onClosed(code: number) {
    clearAll();
    socket = null;
    const neverOpened = !opened;
    opened = false;
    options.onStatus(false);
    if (neverOpened && code !== CHAT_SOCKET_REPLACED_CODE && code !== CHAT_SOCKET_CLOSED_CODE) {
      options.onFailedToOpen?.();
    }
    if (code === CHAT_SOCKET_REPLACED_CODE) {
      replaced = true;
      return;
    }
    if (code === CHAT_SOCKET_CLOSED_CODE) {
      void options.onSessionClosed().then(
        (again) => {
          if (again) scheduleReconnect();
        },
        () => scheduleReconnect(),
      );
      return;
    }
    scheduleReconnect();
  }

  function armKeepalive(ws: SocketLike) {
    pingTimer = setTimer(function ping() {
      try {
        ws.send(CHAT_SOCKET_PING);
      } catch {
        // The close handler takes it from here.
      }
      pongTimer = setTimer(() => {
        // No answer in time: the connection is dead even though no close frame arrived.
        pongTimer = null;
        if (socket !== ws) return;
        detach(ws);
        try {
          ws.close();
        } catch {
          // Already gone.
        }
        onClosed(1006);
      }, CHAT_PONG_TIMEOUT_MS);
    }, CHAT_PING_INTERVAL_MS);
  }

  function connect() {
    if (destroyed || !visible || replaced || socket) return;
    let ws: SocketLike;
    try {
      ws = createSocket(options.url());
    } catch {
      scheduleReconnect();
      return;
    }
    socket = ws;
    opened = false;
    ws.onopen = () => {
      if (socket !== ws) return;
      opened = true;
      stableTimer = setTimer(() => {
        stableTimer = null;
        attempt = 0;
      }, CHAT_STABLE_OPEN_MS);
      armKeepalive(ws);
      options.onStatus(true);
      options.onOpen();
    };
    ws.onmessage = (event) => {
      if (socket !== ws) return;
      // Any frame proves the connection is alive: wait a full interval before the next ping.
      if (pongTimer !== null) clearTimer(pongTimer);
      pongTimer = null;
      if (pingTimer !== null) clearTimer(pingTimer);
      armKeepalive(ws);
      if (typeof event.data !== "string") return;
      let json: unknown;
      try {
        json = JSON.parse(event.data);
      } catch {
        return;
      }
      const parsed = chatEvent.safeParse(json);
      if (parsed.success) options.onEvent(parsed.data);
    };
    ws.onclose = (event) => {
      if (socket === ws) onClosed(event.code);
    };
    ws.onerror = () => {
      // A close always follows an error.
    };
  }

  return {
    setVisible(next) {
      if (destroyed) return;
      visible = next;
      if (next) {
        replaced = false;
        // The person is back: a pending backoff is skipped so the room is live at once.
        if (reconnectTimer !== null && !socket) {
          clearTimer(reconnectTimer);
          reconnectTimer = null;
        }
        connect();
      } else {
        clearAll();
        if (socket) {
          const ws = socket;
          socket = null;
          detach(ws);
          try {
            ws.close(1000);
          } catch {
            // Already gone.
          }
          options.onStatus(false);
        }
      }
    },
    reconnect() {
      if (destroyed || !visible || !socket) return;
      const ws = socket;
      detach(ws);
      try {
        ws.close();
      } catch {
        // Already gone.
      }
      onClosed(1006);
    },
    destroy() {
      destroyed = true;
      clearAll();
      if (socket) {
        const ws = socket;
        socket = null;
        detach(ws);
        try {
          ws.close(1000);
        } catch {
          // Already gone.
        }
      }
    },
  };
}
