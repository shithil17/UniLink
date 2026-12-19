import "@/index.css";
import { cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { MessageList, type MessageListApi } from "@/components/chat/MessageList";
import { buildRows } from "@/lib/chatView";
import { onPhone, PHONES } from "@/test/layout";
import type { ChatMessage } from "../../shared/schemas/chat";

afterEach(cleanup);

const NOW = Date.now();
const message = (id: number): ChatMessage => ({
  id,
  clientId: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
  username: "alice",
  body: `message number ${id}`,
  createdAt: NOW - (200 - id) * 60_000,
  expiresAt: NOW + 86_400_000,
  replyTo: null,
  reactions: [],
  myReaction: null,
  attachments: [],
});
const noop = () => {};
const bubble = {
  me: "me_user",
  canJump: () => true,
  onActions: noop,
  onReact: noop,
  onRetry: noop,
  onDiscard: noop,
};

const list = (ids: number[], api: React.RefObject<MessageListApi | null>) => (
  <div style={{ height: 480, display: "flex", flexDirection: "column" }}>
    <MessageList
      rows={buildRows(ids.map(message), [], "me_user", NOW)}
      hasOlder={false}
      loadingOlder={false}
      onLoadOlder={noop}
      bubble={bubble}
      apiRef={api}
    />
  </div>
);

const inView = (id: number) => {
  const scroller = document.querySelector<HTMLElement>("[role=log]")!.getBoundingClientRect();
  const row = document.querySelector(`[data-message-id="${id}"]`)!.getBoundingClientRect();
  return row.top >= scroller.top - 1 && row.bottom <= scroller.bottom + 1;
};

describe("opening a room at a linked message", () => {
  it("keeps the linked message in view through the resync that follows", async () => {
    await onPhone(PHONES.find((p) => p.width === 390)!);
    const api = createRef<MessageListApi | null>();
    const ids = Array.from({ length: 60 }, (_, i) => i + 1);
    const view = render(list(ids, api));
    await new Promise((r) => setTimeout(r, 50));

    expect(api.current?.reveal(10)).toBe(true);
    // The socket opening resyncs the room a moment later: the same messages, new objects, one more.
    view.rerender(list([...ids, 61], api));
    await new Promise((r) => setTimeout(r, 1200));
    expect(inView(10)).toBe(true);
  });
});
