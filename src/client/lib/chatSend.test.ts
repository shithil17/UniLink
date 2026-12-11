import { describe, expect, it } from "vite-plus/test";
import { ApiError, OfflineError } from "./api";
import { classifySendFailure } from "./chatSend";

describe("classifySendFailure", () => {
  it("keeps a message that never reached the server or hit a server error as unsent", () => {
    expect(classifySendFailure(new OfflineError())).toEqual({ kind: "unsent" });
    expect(classifySendFailure(new ApiError(500, null))).toEqual({ kind: "unsent" });
  });

  it("reads refused, cooldown, rate limit and reply gone as answers with the server's words", () => {
    for (const [status, error] of [
      [422, "message_refused"],
      [429, "cooldown"],
      [400, "reply_unavailable"],
    ] as const) {
      expect(
        classifySendFailure(new ApiError(status, { error, message: "Say it nicely." })),
      ).toEqual({
        kind: "refused",
        message: "Say it nicely.",
      });
    }
  });

  it("reads a mute with its end and reason", () => {
    expect(
      classifySendFailure(
        new ApiError(403, { error: "muted", message: "Muted.", until: 5, reason: "spam" }),
      ),
    ).toEqual({ kind: "muted", message: "Muted.", mute: { until: 5, reason: "spam" } });
  });

  it("reads a retry of a deleted or expired message as gone, so its text is not restored", () => {
    expect(
      classifySendFailure(new ApiError(410, { error: "message_gone", message: "It is gone." })),
    ).toEqual({ kind: "gone", message: "It is gone." });
  });

  it("hands a lost session to the app", () => {
    expect(classifySendFailure(new ApiError(401, null))).toEqual({ kind: "session" });
  });
});
