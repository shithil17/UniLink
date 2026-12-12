// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { SubmitForm } from "./SubmitForm";

// The form tests protect the two response paths: exact Google URL rules for links, and required file
// selection/upload state for file responses before the request is submitted.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup() {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SubmitForm requestId={9} />
    </QueryClientProvider>,
  );
  return fetchMock;
}

const typeLink = (value: string) =>
  fireEvent.change(screen.getByLabelText("Link"), { target: { value } });

describe("SubmitForm", () => {
  it.each([
    [
      "http://drive.google.com/file/d/1",
      "plain http",
      "Use a full https Google Drive or Docs link",
    ],
    [
      "https://192.168.0.1/notes.pdf",
      "an IP address",
      "Use a full https Google Drive or Docs link",
    ],
    [
      "https://bit.ly/abc123",
      "a link shortener",
      "Link shorteners aren't allowed. Paste the full Google Drive link instead",
    ],
    [
      "https://www.youtube.com/watch?v=1",
      "another site",
      "Use a Google Drive or Google Docs link (drive.google.com or docs.google.com)",
    ],
    [
      "https://drive.google.com.evil.example.org/file/d/1",
      "a look-alike host",
      "Use a Google Drive or Google Docs link (drive.google.com or docs.google.com)",
    ],
  ])("refuses %s (%s) without sending anything", async (value, _why, message) => {
    const fetchMock = setup();
    typeLink(value);
    fireEvent.click(screen.getByRole("button", { name: "Send link" }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts a link to this request", async () => {
    const fetchMock = setup();
    fetchMock.mockResolvedValue(
      Response.json(
        {
          id: 1,
          kind: "link",
          url: "https://drive.google.com/file/d/1",
          files: [],
          receivedAt: null,
          note: null,
          status: "published",
          decision: "open",
          createdAt: 1,
        },
        { status: 201 },
      ),
    );
    typeLink("https://drive.google.com/file/d/1");
    fireEvent.click(screen.getByRole("button", { name: "Send link" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/resources/requests/9/submissions");
    expect(JSON.parse(init.body as string)).toMatchObject({
      kind: "link",
      url: "https://drive.google.com/file/d/1",
    });
  });

  it("offers a Drive link or a file upload, and shows only the chosen form", async () => {
    setup();
    expect(screen.getByRole("radio", { name: "Share a Drive link" })).toBeTruthy();
    expect(screen.getByLabelText("Link")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Upload a file" }));
    await waitFor(() => expect(screen.queryByLabelText("Link")).toBeNull());
    expect(screen.getByRole("button", { name: "Add files" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send files" })).toBeTruthy();
  });

  it("does not send a file response before any file has uploaded", async () => {
    const fetchMock = setup();
    fireEvent.click(screen.getByRole("radio", { name: "Upload a file" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send files" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
