import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  CHAT_SOCKET_CLOSED_CODE,
  CHAT_SOCKET_PING,
  CHAT_SOCKET_PONG,
  CHAT_SOCKET_REPLACED_CODE,
  type ChatEvent,
} from "../../shared/schemas/chat";
import {
  CHAT_PING_INTERVAL_MS,
  CHAT_PONG_TIMEOUT_MS,
  CHAT_RECONNECT_BASE_MS,
  CHAT_RECONNECT_MAX_MS,
  CHAT_STABLE_OPEN_MS,
  createChatSocket,
  reconnectDelay,
  type SocketLike,
} from "./chatSocket";

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  sent: string[] = [];
  closedWith: number | undefined;
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number) {
    this.closedWith = code;
  }
  open() {
    this.onopen?.({});
  }
  receive(data: unknown) {
    this.onmessage?.({ data });
  }
  serverClose(code: number) {
    this.onclose?.({ code });
  }
}

const message: ChatEvent = {
  type: "message",
  message: {
    id: 1,
    clientId: "00000000-0000-4000-8000-000000000001",
    username: "ann",
    body: "hi",
    createdAt: 1,
    expiresAt: 2,
    replyTo: null,
    reactions: [],
    myReaction: null,
    attachments: [],
  },
};

function setup(sessionStillValid = true) {
  const events: ChatEvent[] = [];
  const status: boolean[] = [];
  const opens = vi.fn();
  const onSessionClosed = vi.fn(() => Promise.resolve(sessionStillValid));
  const failed = vi.fn();
  const socket = createChatSocket({
    url: () => "ws://test/socket",
    onEvent: (e) => events.push(e),
    onOpen: opens,
    onStatus: (open) => status.push(open),
    onSessionClosed,
    onFailedToOpen: failed,
    createSocket: (url) => new FakeSocket(url),
    random: () => 0.5,
  });
  return { socket, events, status, opens, onSessionClosed, failed };
}
const last = () => FakeSocket.all[FakeSocket.all.length - 1];

beforeEach(() => {
  FakeSocket.all = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("reconnectDelay", () => {
  it("doubles up to the cap with jitter inside the upper half", () => {
    expect(reconnectDelay(0, () => 0)).toBe(CHAT_RECONNECT_BASE_MS / 2);
    expect(reconnectDelay(0, () => 1)).toBe(CHAT_RECONNECT_BASE_MS);
    expect(reconnectDelay(2, () => 1)).toBe(CHAT_RECONNECT_BASE_MS * 4);
    expect(reconnectDelay(20, () => 1)).toBe(CHAT_RECONNECT_MAX_MS);
    expect(reconnectDelay(20, () => 0)).toBe(CHAT_RECONNECT_MAX_MS / 2);
  });
});

describe("createChatSocket", () => {
  it("connects only while visible and closes when hidden", () => {
    const { socket, status } = setup();
    expect(FakeSocket.all).toHaveLength(0);
    socket.setVisible(true);
    expect(FakeSocket.all).toHaveLength(1);
    last().open();
    socket.setVisible(false);
    expect(last().closedWith).toBe(1000);
    expect(status).toEqual([true, false]);
    vi.advanceTimersByTime(CHAT_RECONNECT_MAX_MS * 2);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("validates events: valid ones pass, pong, junk and bad shapes are ignored", () => {
    const { socket, events } = setup();
    socket.setVisible(true);
    last().open();
    last().receive(JSON.stringify(message));
    last().receive(CHAT_SOCKET_PONG);
    last().receive("{not json");
    last().receive(JSON.stringify({ type: "removed", id: "x" }));
    last().receive(JSON.stringify({ type: "nope" }));
    last().receive(new ArrayBuffer(2));
    expect(events).toEqual([message]);
  });

  it("calls onOpen on every open, so the room resyncs each time", () => {
    const { socket, opens } = setup();
    socket.setVisible(true);
    last().open();
    last().serverClose(1006);
    vi.advanceTimersByTime(CHAT_RECONNECT_MAX_MS);
    last().open();
    expect(opens).toHaveBeenCalledTimes(2);
  });

  it("backs off exponentially after drops and restarts after a stable open", () => {
    const { socket } = setup();
    socket.setVisible(true);
    last().serverClose(1006); // never opened
    vi.advanceTimersByTime(CHAT_RECONNECT_BASE_MS * 0.75 - 1);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(2);
    last().serverClose(1006);
    // Second retry: twice the base, so the jittered wait is 1.5 x base.
    vi.advanceTimersByTime(CHAT_RECONNECT_BASE_MS * 1.5 - 1);
    expect(FakeSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(3);
    // A stable open resets the backoff.
    last().open();
    vi.advanceTimersByTime(CHAT_STABLE_OPEN_MS);
    last().serverClose(1006);
    vi.advanceTimersByTime(CHAT_RECONNECT_BASE_MS * 0.75);
    expect(FakeSocket.all).toHaveLength(4);
  });

  it("does not reset the backoff when the socket drops before it was stable", () => {
    const { socket } = setup();
    socket.setVisible(true);
    last().serverClose(1006);
    vi.advanceTimersByTime(CHAT_RECONNECT_BASE_MS);
    last().open();
    vi.advanceTimersByTime(CHAT_STABLE_OPEN_MS - 1);
    last().serverClose(1006);
    vi.advanceTimersByTime(CHAT_RECONNECT_BASE_MS * 0.75);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("pings, and treats a missing pong as a dead socket and reconnects", () => {
    const { socket, status } = setup();
    socket.setVisible(true);
    const first = last();
    first.open();
    vi.advanceTimersByTime(CHAT_PING_INTERVAL_MS);
    expect(first.sent).toEqual([CHAT_SOCKET_PING]);
    vi.advanceTimersByTime(CHAT_PONG_TIMEOUT_MS);
    expect(first.closedWith).toBeUndefined();
    expect(status.at(-1)).toBe(false);
    vi.advanceTimersByTime(CHAT_RECONNECT_BASE_MS);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("a pong keeps the connection", () => {
    const { socket } = setup();
    socket.setVisible(true);
    const first = last();
    first.open();
    vi.advanceTimersByTime(CHAT_PING_INTERVAL_MS);
    first.receive(CHAT_SOCKET_PONG);
    vi.advanceTimersByTime(CHAT_PONG_TIMEOUT_MS * 3);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("stays closed after a replaced close until the screen is shown again", () => {
    const { socket } = setup();
    socket.setVisible(true);
    last().open();
    last().serverClose(CHAT_SOCKET_REPLACED_CODE);
    vi.advanceTimersByTime(CHAT_RECONNECT_MAX_MS * 3);
    expect(FakeSocket.all).toHaveLength(1);
    socket.setVisible(true);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("asks the session first on a session close and reconnects only when it is fine", async () => {
    const ok = setup(true);
    ok.socket.setVisible(true);
    last().open();
    last().serverClose(CHAT_SOCKET_CLOSED_CODE);
    expect(ok.onSessionClosed).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(CHAT_RECONNECT_MAX_MS);
    expect(FakeSocket.all).toHaveLength(2);

    FakeSocket.all = [];
    const lost = setup(false);
    lost.socket.setVisible(true);
    last().open();
    last().serverClose(CHAT_SOCKET_CLOSED_CODE);
    await vi.advanceTimersByTimeAsync(CHAT_RECONNECT_MAX_MS * 2);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("showing the screen again skips a pending backoff", () => {
    const { socket } = setup();
    socket.setVisible(true);
    last().serverClose(1006);
    socket.setVisible(false);
    socket.setVisible(true);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("destroy closes the socket and stops reconnecting", () => {
    const { socket } = setup();
    socket.setVisible(true);
    last().open();
    socket.destroy();
    expect(last().closedWith).toBe(1000);
    vi.advanceTimersByTime(CHAT_RECONNECT_MAX_MS * 2);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("checks over HTTP when a socket closes before it ever opened, and keeps retrying", () => {
    const { socket, failed } = setup();
    socket.setVisible(true);
    last().serverClose(1006);
    expect(failed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(CHAT_RECONNECT_MAX_MS);
    expect(FakeSocket.all).toHaveLength(2);
    last().open();
    last().serverClose(1006);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("reconnect() drops the open socket and goes through the backoff, which keeps growing", () => {
    const { socket } = setup();
    socket.setVisible(true);
    last().open();
    socket.reconnect();
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(reconnectDelay(0, () => 0.5));
    expect(FakeSocket.all).toHaveLength(2);
    last().open();
    socket.reconnect();
    // The second wait is the longer one: the attempt counter was not reset by the short open.
    vi.advanceTimersByTime(reconnectDelay(0, () => 0.5));
    expect(FakeSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(reconnectDelay(1, () => 0.5));
    expect(FakeSocket.all).toHaveLength(3);
  });
});
