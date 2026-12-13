// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import CgpaPage from "./CgpaPage";

type MockRecognitionResult = ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;

class MockSpeechRecognition {
  static latest: MockSpeechRecognition | null = null;
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((event: { results: MockRecognitionResult }) => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn(() => this.onend?.());

  constructor() {
    MockSpeechRecognition.latest = this;
  }
}

class MockSpeechSynthesisUtterance {
  lang = "";
  rate = 0;
  voice: SpeechSynthesisVoice | null = null;
  readonly text: string;

  constructor(text: string) {
    this.text = text;
  }
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  MockSpeechRecognition.latest = null;
});

describe("CgpaPage voice and text assistant", () => {
  it("keeps dictated text for review until Send is explicitly submitted", async () => {
    const speak = vi.fn();
    vi.stubGlobal("isSecureContext", true);
    vi.stubGlobal("SpeechRecognition", MockSpeechRecognition);
    vi.stubGlobal("SpeechSynthesisUtterance", MockSpeechSynthesisUtterance);
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [],
      cancel: vi.fn(),
      speak,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: string }) => ({
        ok: true,
        json: async () =>
          url === "/api/cgpa/coach"
            ? { reply: `Answer to: ${JSON.parse(init?.body ?? "{}").question}` }
            : {
                attempts: [],
                enrolledCourses: [],
                retakeComparisons: [],
                targetCgpa: 3.5,
                profile: { prior_credits: 0, prior_cgpa: 0 },
              },
      })),
    );

    render(<CgpaPage />);
    await screen.findByText("CGPA & Retake Chat");

    fireEvent.click(screen.getByRole("button", { name: "Voice" }));
    const recognition = MockSpeechRecognition.latest;
    expect(recognition?.start).toHaveBeenCalledOnce();

    const input = screen.getByPlaceholderText(
      "Speak to edit before Enter...",
    ) as HTMLTextAreaElement;
    Object.defineProperty(input, "scrollHeight", {
      configurable: true,
      get: () => (input.value.length > 30 ? 260 : 72),
    });
    const transcript = "What is my target and how do I reach a waiver?";
    const result = Object.assign([{ transcript }], { isFinal: true });
    act(() => recognition?.onresult?.({ results: [result] }));
    expect(input.value).toBe(transcript);
    expect(input.style.height).toBe("260px");
    expect(input.style.overflowY).toBe("hidden");

    act(() => recognition?.onend?.());
    expect(recognition?.start).toHaveBeenCalledTimes(2);
    expect(input.value).toBe(transcript);
    expect(screen.queryByText("What is my target?")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(recognition?.stop).toHaveBeenCalledOnce());
    expect(input.value).toBe(transcript);
    expect(input.placeholder).toBe("Type or speak...");
    expect(screen.getAllByText(transcript)).toHaveLength(1);
    expect(speak).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "What is my waiver status?" } });
    expect(input.style.height).toBe("72px");
    expect(input.style.overflowY).toBe("hidden");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("What is my waiver status?")).toBeTruthy();
    expect(await screen.findByText("Answer to: What is my waiver status?")).toBeTruthy();
    expect(speak).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const edit = document.querySelector("textarea");
    expect(edit).not.toBeNull();
    fireEvent.change(edit as HTMLTextAreaElement, { target: { value: "What is my target?" } });
    fireEvent.click(screen.getByRole("button", { name: "Save & Ask" }));
    expect(await screen.findByText("Answer to: What is my target?")).toBeTruthy();
    expect(speak).toHaveBeenCalledTimes(2);

    fireEvent.change(input, { target: { value: "What is my waiver plan?" } });
    const shiftEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input.dispatchEvent(shiftEnter);
    });
    expect(shiftEnter.defaultPrevented).toBe(false);
    expect(screen.getAllByText("What is my waiver plan?")).toHaveLength(1);

    const enter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input.dispatchEvent(enter);
    });
    expect(enter.defaultPrevented).toBe(true);
    expect(await screen.findByText("What is my waiver plan?")).toBeTruthy();

    expect(speak).toHaveBeenCalledTimes(3);
  });
});
