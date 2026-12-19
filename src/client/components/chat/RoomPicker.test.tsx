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
  courses: [],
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
      <RoomPickerSheet open current="42" onPick={onPick} onClose={() => {}} />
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
    expect(onPick).toHaveBeenCalledWith("50");
  });

  it("filters by what is typed and says when nothing matches", async () => {
    renderPicker();
    await screen.findByRole("button", { name: /BS in CSE/ });
    fireEvent.change(screen.getByLabelText("Search programs"), { target: { value: "ms" } });
    expect(screen.queryByRole("button", { name: /BS in CSE/ })).toBeNull();
    expect(screen.getByRole("button", { name: /MS in CSE/ })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search programs"), { target: { value: "zzz" } });
    expect(screen.getByText("No program matches that.")).toBeTruthy();
  });
});
