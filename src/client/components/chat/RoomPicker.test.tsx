// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { RoomPickerSheet } from "./RoomPicker";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const rooms = {
  courses: [
    { code: "CSE225", latestAt: Date.now() - 60_000 },
    { code: "MAT120", latestAt: Date.now() - 3 * 86_400_000 },
  ],
  programs: [
    { programCode: "42", programName: "BS in CSE" },
    { programCode: "50", programName: "MS in CSE" },
  ],
};

function renderPicker(onPick = vi.fn()) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(rooms)),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RoomPickerSheet open current="program:42" onPick={onPick} onClose={() => {}} />
    </QueryClientProvider>,
  );
  return onPick;
}

describe("RoomPickerSheet", () => {
  it("lists every program, marks the current one and picks another", async () => {
    const onPick = renderPicker();
    const current = (await screen.findByRole("button", { name: /BS in CSE/ })) as HTMLElement;
    expect(current.getAttribute("aria-current")).toBe("true");
    expect(within(current).getByText("Current room")).toBeTruthy();
    const other = screen.getByRole("button", { name: /MS in CSE/ });
    expect(other.getAttribute("aria-current")).toBeNull();
    fireEvent.click(other);
    expect(onPick).toHaveBeenCalledWith({ kind: "program", program: "50" });
  });

  it("filters by what is typed and says when nothing matches", async () => {
    renderPicker();
    await screen.findByRole("button", { name: /BS in CSE/ });
    fireEvent.change(screen.getByLabelText("Search rooms"), { target: { value: "ms" } });
    expect(screen.queryByRole("button", { name: /BS in CSE/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /CSE225/ })).toBeNull();
    expect(screen.getByRole("button", { name: /MS in CSE/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search rooms"), { target: { value: "zzz" } });
    expect(screen.getByText("No room matches that.")).toBeTruthy();
  });

  it("lists course rooms with a recent message and opens one by its code", async () => {
    const onPick = renderPicker();
    const course = await screen.findByRole("button", { name: /CSE225/ });
    expect(within(course).getByText("Last message today")).toBeTruthy();
    fireEvent.click(course);
    expect(onPick).toHaveBeenCalledWith({ kind: "course", code: "CSE225" });
  });

  it("offers to open a well-formed course code that is not listed, in any case or spacing", async () => {
    const onPick = renderPicker();
    await screen.findByRole("button", { name: /CSE225/ });
    fireEvent.change(screen.getByLabelText("Search rooms"), { target: { value: "cse 327l" } });
    fireEvent.click(await screen.findByRole("button", { name: /Open CSE327/ }));
    expect(onPick).toHaveBeenCalledWith({ kind: "course", code: "CSE327" });
  });

  it("does not offer a second way in for a listed code or for text that is not a code", async () => {
    renderPicker();
    await screen.findByRole("button", { name: /CSE225/ });
    fireEvent.change(screen.getByLabelText("Search rooms"), { target: { value: "cse225" } });
    expect(screen.queryByRole("button", { name: /^Open / })).toBeNull();
    fireEvent.change(screen.getByLabelText("Search rooms"), { target: { value: "elect1" } });
    expect(screen.queryByRole("button", { name: /^Open / })).toBeNull();
    expect(screen.getByText("No room matches that.")).toBeTruthy();
  });
});
