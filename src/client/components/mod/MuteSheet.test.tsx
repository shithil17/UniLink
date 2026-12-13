// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { MuteSheet } from "./MuteSheet";

vi.mock("@/lib/toast", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const user = { id: 9, username: "rafi_2", role: "student" as const };

function renderSheet(mode: "mute" | "unmute") {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MuteSheet user={user} mode={mode} onClose={onClose} />
    </QueryClientProvider>,
  );
  return { fetchMock, onClose };
}

const confirmSheet = async (title: string) =>
  (await screen.findByRole("heading", { name: title })).closest<HTMLElement>('[role="dialog"]')!;

describe("MuteSheet", () => {
  it("offers every length, sends the picked one with the reason only after confirming", async () => {
    const { fetchMock } = renderSheet("mute");
    for (const label of ["1 hour", "6 hours", "12 hours", "1 day", "1 week", "Until lifted"]) {
      expect(screen.getByRole("radio", { name: label })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("radio", { name: "1 week" }));
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "kept spamming" } });
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    const confirm = await confirmSheet("Mute user");
    expect(within(confirm).getByText("1 week")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: "Mute user" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/mod/users/9/mute");
    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toEqual({
      length: "1w",
      reason: "kept spamming",
    });
  });

  it("needs a reason before it opens the confirm sheet", async () => {
    const { fetchMock } = renderSheet("mute");
    fireEvent.click(screen.getByRole("button", { name: "Mute" }));
    await waitFor(() => expect(screen.getByText(/at least 3 characters/)).toBeTruthy());
    expect(screen.queryByRole("heading", { name: "Mute user" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("unmutes with a reason and no length picker", async () => {
    const { fetchMock } = renderSheet("unmute");
    expect(screen.queryByRole("radio")).toBeNull();
    fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "served the time" } });
    fireEvent.click(screen.getByRole("button", { name: "Unmute" }));
    const confirm = await confirmSheet("Unmute user");
    fireEvent.click(within(confirm).getByRole("button", { name: "Unmute user" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/mod/users/9/unmute");
  });
});
