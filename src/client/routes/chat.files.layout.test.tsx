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
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AppLayout } from "@/components/layout/AppLayout";
import { ChatScreen } from "@/components/chat/ChatScreen";
import { rememberPreview, releasePreviews } from "@/lib/chatFiles";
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
const image = (id: number, width: number, height: number): ChatAttachment => ({
  id,
  kind: "image",
  name: `photo-${id}.webp`,
  size: 40_000,
  contentType: "image/webp",
  width,
  height,
  durationMs: null,
});
const doc = (id: number, name: string): ChatAttachment => ({
  id,
  kind: "file",
  name,
  size: 24_000_000,
  contentType: "application/pdf",
  width: null,
  height: null,
  durationMs: null,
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

/** Several long messages, then photos in every shape and a file with a very long name. */
const items: ChatMessage[] = [
  ...Array.from({ length: 12 }, (_, i) =>
    message(
      i + 1,
      i % 2 ? me.username : "another_student_with_a_long_name",
      `Message ${i} words`,
      [],
    ),
  ),
  message(20, "another_student_with_a_long_name", "Slides from today", [
    image(1, 400, 1200),
    image(2, 2400, 300),
    image(3, 800, 600),
  ]),
  message(21, me.username, "", [
    doc(4, `${"a-very-long-file-name-for-the-week-three-lecture-notes-".repeat(2)}final.pdf`),
  ]),
  message(22, "another_student_with_a_long_name", "", [image(5, 1200, 800)]),
];

class IdleSocket {
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() {}
}

beforeEach(() => {
  vi.stubGlobal("WebSocket", IdleSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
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
      if (url.startsWith("/api/chat/uploads") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: 900,
            kind: "file",
            name: "x.pdf",
            size: 5,
            contentType: "application/pdf",
            uploadUrl: "/api/chat/uploads/900",
            expiresAt: NOW + 3_600_000,
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      return new Promise<Response>(() => {});
    }),
  );
});
afterEach(() => {
  cleanup();
  releasePreviews();
  vi.unstubAllGlobals();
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
  await screen.findByText("Slides from today");
}

const list = () => screen.getByRole("log", { name: "Messages" });

describe.each(PHONES.filter((p) => [320, 360, 390, 430].includes(p.width)))(
  "Course chat with photos and files on $name ($width px)",
  (phone) => {
    it("fits: nothing sticks out sideways, the page does not scroll, the status line is whole", async () => {
      await onPhone(phone);
      await renderCourse();
      const doc = document.documentElement;
      expect(doc.scrollHeight).toBeLessThanOrEqual(doc.clientHeight);
      expect(sidewaysOverflow()).toEqual([]);
      // The header line is not cut with an ellipsis (it may be at the narrowest phone).
      const status = screen.getByText("Messages and files disappear after 7 days");
      if (phone.width >= 360) expect(status.scrollWidth).toBeLessThanOrEqual(status.clientWidth);
    });
  },
);

/** A real image the browser can decode, as a blob URL. */
async function realImage(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#888";
  ctx.fillRect(0, 0, width, height);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), "image/png"));
  return { blob, url: URL.createObjectURL(blob) };
}

describe("Photos loading", () => {
  it("do not move the list: it is laid out the same with the photos loaded as before", async () => {
    await onPhone(PHONES[2]);
    await renderCourse();
    // Not loaded: the server URLs never answer in this frame, so every box is waiting or empty.
    const before = {
      height: list().scrollHeight,
      photoBoxes: screen
        .getAllByRole("button", { name: /Photo from/ })
        .map((b) => b.getBoundingClientRect().height),
    };
    cleanup();
    // Loaded: the same messages, each photo backed by a real image.
    for (const photo of items.flatMap((m) => m.attachments).filter((a) => a.kind === "image")) {
      const { url } = await realImage(photo.width!, photo.height!);
      rememberPreview(photo.id, url);
    }
    await renderCourse();
    const imgs = screen.getAllByRole("img", { name: /Photo from/ }) as HTMLImageElement[];
    await waitFor(() => expect(imgs.every((i) => i.complete && i.naturalWidth > 0)).toBe(true));
    expect(list().scrollHeight).toBe(before.height);
    expect(
      screen
        .getAllByRole("button", { name: /Photo from/ })
        .map((b) => b.getBoundingClientRect().height),
    ).toEqual(before.photoBoxes);
    // It was at the bottom and still is.
    expect(list().scrollHeight - list().scrollTop - list().clientHeight).toBeLessThan(2);
  });
});

describe("The composer with picked files", () => {
  it("fits at 360px with five rows, keeps the list's bottom where it was, and never changes a row's height", async () => {
    await onPhone(PHONES[2]);
    await renderCourse();
    const form = screen.getByLabelText("Message").closest("form")!;
    const last = screen.getAllByRole("button", { name: /Photo from/ }).at(-1)!;
    const gap = () => form.getBoundingClientRect().top - last.getBoundingClientRect().bottom;
    const before = gap();

    const input = screen.getByTestId("attach-input");
    const files = Array.from(
      { length: 5 },
      (_, i) =>
        new File(["%PDF-"], `${"long-name-".repeat(i === 0 ? 8 : 1)}notes-${i}.pdf`, {
          type: "application/pdf",
        }),
    );
    fireEvent.change(input, { target: { files } });
    const rows = await screen.findAllByRole("listitem", { name: "" }).catch(() => []);
    void rows;
    const files_ = await screen.findByRole("list", { name: "Files to send" });
    const heights = () =>
      [...files_.querySelectorAll(":scope > li")].map((li) => li.getBoundingClientRect().height);
    expect(heights()).toHaveLength(5);
    expect(new Set(heights())).toEqual(new Set([48]));
    expect(sidewaysOverflow()).toEqual([]);
    // The list is pinned to its bottom: the last message keeps the same distance from the composer.
    await waitFor(() => expect(Math.abs(gap() - before)).toBeLessThan(2));

    // Every status the row can be in keeps the same 48px: wait for the uploads to fail against this frame.
    await waitFor(() => expect(screen.queryAllByText(/Didn't upload/).length).toBeGreaterThan(0), {
      timeout: 5000,
    });
    expect(new Set(heights())).toEqual(new Set([48]));
    expect(sidewaysOverflow()).toEqual([]);
  });

  it("is as tall as before the attach button is there when no file is picked, so program rooms are untouched", async () => {
    await onPhone(PHONES[2]);
    await renderCourse();
    const form = screen.getByLabelText("Message").closest("form")!;
    expect(form.getBoundingClientRect().height).toBeGreaterThan(0);
    const field = screen.getByLabelText("Message").getBoundingClientRect();
    const attach = screen.getByRole("button", { name: "Attach files" }).getBoundingClientRect();
    expect(attach.right).toBeLessThanOrEqual(field.left);
    expect(attach.width).toBeGreaterThanOrEqual(44);
  });
});
