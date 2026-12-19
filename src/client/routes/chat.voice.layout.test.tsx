import "@/index.css";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AppLayout } from "@/components/layout/AppLayout";
import { ChatScreen } from "@/components/chat/ChatScreen";
import { releasePreviews } from "@/lib/chatFiles";
import { installFakeAudio, installFakeMedia, removeFakeMedia } from "@/test/fakeMedia";
import { onPhone, PHONES, sidewaysOverflow } from "@/test/layout";
import type { Me } from "../../shared/schemas/auth";
import type { ChatAttachment, ChatMessage } from "../../shared/schemas/chat";

vi.mock("@/components/pwa/UpdatePrompt", () => ({ UpdatePrompt: () => null }));
vi.mock("@/components/pwa/InstallHint", () => ({ InstallHint: () => null }));

const me = {
  username: "abcdefghij_klmnopqrs",
  role: "student",
  admissionYear: 22,
  programCode: "42",
  mustChangePassword: false,
} as Me;

const NOW = Date.now();
const PEAKS = "0123456789abcdefghijklmnopqrstuvutsrqponmlkjihgf";
const voice = (id: number, durationMs: number, peaks: string | null): ChatAttachment => ({
  id,
  kind: "voice",
  name: "Voice note.m4a",
  size: 9000,
  contentType: "audio/mp4",
  width: null,
  height: null,
  durationMs,
  peaks,
});
const message = (
  id: number,
  username: string,
  body: string,
  attachments: ChatAttachment[],
): ChatMessage => ({
  id,
  clientId: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
  username,
  body,
  createdAt: NOW - (10 - id) * 60_000,
  expiresAt: NOW + 86_400_000,
  replyTo: null,
  reactions: [],
  myReaction: null,
  attachments,
});

const items: ChatMessage[] = [
  ...Array.from({ length: 6 }, (_, i) =>
    message(i + 1, i % 2 ? me.username : "another_student_with_a_long_name", `Message ${i}`, []),
  ),
  message(20, "another_student_with_a_long_name", "", [voice(1, 125_000, PEAKS)]),
  message(21, me.username, "", [voice(2, 4000, null)]),
];

class IdleSocket {
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

let skew = 0;

beforeEach(() => {
  skew = 0;
  installFakeMedia({ supported: ["audio/mp4"] });
  installFakeAudio();
  const real = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => real() + skew);
  vi.stubGlobal("WebSocket", IdleSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.startsWith("/api/chat/messages")) {
        return new Response(
          JSON.stringify({
            room: { kind: "course", code: "CSE225", name: "CSE225" },
            muted: null,
            items: [...items].reverse(),
            nextCursor: null,
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Promise<Response>(() => {});
    }),
  );
});
afterEach(() => {
  cleanup();
  releasePreviews();
  removeFakeMedia();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("data-theme");
});

async function renderCourse() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false } },
  });
  client.setQueryData(["me"], me);
  client.setQueryData(["inbox", "unread-count"], { count: 0, chatLatestId: null, courseChats: [] });
  const root = createRootRoute({
    component: () => (
      <AppLayout>
        <Outlet />
      </AppLayout>
    ),
  });
  const chat = createRoute({
    getParentRoute: () => root,
    path: "/chat/course/$code",
    component: () => <ChatScreen room={{ kind: "course", code: "CSE225" }} />,
  });
  const router = createRouter({
    routeTree: root.addChildren([chat]),
    history: createMemoryHistory({ initialEntries: ["/chat/course/CSE225"] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByLabelText("Message");
  await waitFor(() =>
    expect(screen.getAllByRole("group", { name: /^Voice note/ })).toHaveLength(2),
  );
}

/** The composer's whole box: the one with the top hairline that holds the field or the voice row. */
const composerBox = () =>
  screen
    .getByRole("button", {
      name: /Record a voice note|Send message|Stop recording|Send voice note/,
    })
    .closest<HTMLElement>("div.border-t")!;
const rect = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { top: r.top, right: r.right, bottom: r.bottom, left: r.left, h: r.height, w: r.width };
};

describe.each(PHONES.filter((p) => [320, 360, 390].includes(p.width)))(
  "Voice notes on $name ($width px)",
  (phone) => {
    it("keeps the composer's exact height, and its end buttons in place, from idle to recording to review", async () => {
      await onPhone(phone);
      await renderCourse();
      const idleBox = rect(composerBox());
      const idleLeading = rect(screen.getByRole("button", { name: "Attach files" }));
      const idleTrailing = rect(screen.getByRole("button", { name: "Record a voice note" }));
      expect(idleTrailing.w).toBeGreaterThanOrEqual(44);

      fireEvent.click(screen.getByRole("button", { name: "Record a voice note" }));
      const stop = await screen.findByRole("button", { name: "Stop recording" });
      expect(rect(composerBox()).h).toBe(idleBox.h);
      expect(rect(composerBox()).top).toBe(idleBox.top);
      expect(rect(stop)).toEqual(idleTrailing);
      // The live waveform has room, stays inside the field, and has drawn bars (the dots of silence at least).
      const live = document.querySelector("canvas")!;
      const field = live.parentElement!.getBoundingClientRect();
      expect(live.getBoundingClientRect().width).toBeGreaterThan(60);
      expect(live.getBoundingClientRect().right).toBeLessThanOrEqual(field.right);
      await new Promise((r) => setTimeout(r, 300));
      const pixels = live
        .getContext("2d")!
        .getImageData(0, 0, live.width, live.height)
        .data.some((v, i) => i % 4 === 3 && v > 0);
      expect(pixels).toBe(true);
      const clock = live.nextElementSibling as HTMLElement;
      expect(clock.textContent).toMatch(/^0:0\d/);
      expect(clock.scrollWidth).toBeLessThanOrEqual(clock.clientWidth);
      expect(rect(screen.getByRole("button", { name: "Cancel recording" }))).toEqual(idleLeading);
      expect(sidewaysOverflow()).toEqual([]);

      skew += 65_000;
      fireEvent.click(stop);
      const send = await screen.findByRole("button", { name: "Send voice note" });
      expect(rect(composerBox()).h).toBe(idleBox.h);
      expect(rect(composerBox()).top).toBe(idleBox.top);
      expect(rect(send)).toEqual(idleTrailing);
      expect(rect(screen.getByRole("button", { name: "Delete voice note" }))).toEqual(idleLeading);
      // The player fits in the room between the two buttons.
      const player = screen.getAllByRole("group", { name: /^Voice note/ }).at(-1)!;
      const box = rect(player);
      expect(box.left).toBeGreaterThanOrEqual(idleLeading.right);
      expect(box.right).toBeLessThanOrEqual(idleTrailing.left);
      expect(rect(within(player).getByRole("slider")).w).toBeGreaterThan(60);
      // Seeking moves the fill and the thumb, never the box.
      fireEvent.change(within(player).getByRole("slider"), { target: { value: "2000" } });
      expect(rect(player)).toEqual(box);
      expect(sidewaysOverflow()).toEqual([]);

      fireEvent.click(screen.getByRole("button", { name: "Delete voice note" }));
      await screen.findByLabelText("Message");
      expect(rect(composerBox()).h).toBe(idleBox.h);
    });

    it("turns the clock red for the last 10 seconds without moving or resizing anything", async () => {
      await onPhone(phone);
      await renderCourse();
      fireEvent.click(screen.getByRole("button", { name: "Record a voice note" }));
      await screen.findByRole("button", { name: "Stop recording" });
      const live = document.querySelector("canvas")!;
      const clock = live.nextElementSibling as HTMLElement;
      const before = { clock: rect(clock), canvas: rect(live), box: rect(composerBox()) };
      expect(clock.className).not.toContain("text-danger");
      skew += 112_000;
      await waitFor(() => expect(clock.textContent).toMatch(/^1:5/));
      expect(clock.className).toContain("text-danger");
      expect({ clock: rect(clock), canvas: rect(live), box: rect(composerBox()) }).toEqual(before);
      expect(sidewaysOverflow()).toEqual([]);
    });

    it("keeps a voice bubble inside the screen and its player the same size while it loads", async () => {
      await onPhone(phone);
      await renderCourse();
      const players = screen.getAllByRole("group", { name: /^Voice note/ });
      const before = players.map((p) => rect(p));
      expect(before.every((b) => b.h === 44)).toBe(true);
      expect(sidewaysOverflow()).toEqual([]);
      fireEvent.click(screen.getAllByRole("button", { name: "Play voice note" })[0]!);
      await new Promise((r) => setTimeout(r, 100));
      expect(players.map((p) => rect(p))).toEqual(before);
      // The waveform has room beside the button and the time, in a bubble too.
      for (const p of players) {
        expect(rect(within(p).getByRole("slider")).w).toBeGreaterThan(100);
        expect(p.querySelectorAll("div.justify-between > span").length).toBeGreaterThan(10);
      }
      // 125 s of recording still fits its time: "2:05" is as wide as the box it sits in.
      const time = screen.getByText("2:05");
      expect(time.scrollWidth).toBeLessThanOrEqual(time.clientWidth);
    });
  },
);
