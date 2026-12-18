import { describe, expect, it, vi } from "vite-plus/test";
import { askGemini, parseGeminiResponse } from "./gemini";

const base = {
  apiKey: "k",
  model: "m",
  system: "sys",
  question: "hi",
  timeoutMs: 1000,
};
const ok = (text: string) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }));

describe("parseGeminiResponse", () => {
  it("parses raw JSON and fenced JSON regardless of the fence label", () => {
    const json = '{"intent":"overview"}';
    expect(parseGeminiResponse(json)).toEqual({ intent: "overview" });

    for (const label of ["json", "reply", "unknown", "UNKNOWN label"]) {
      expect(parseGeminiResponse(` \`\`\` ${label} \t\r\n${json}\r\n \t\`\`\` `)).toEqual({
        intent: "overview",
      });
    }
  });
});

describe("askGemini", () => {
  it("sends the key in a header and returns the text", async () => {
    const fetchFn = vi.fn(async () => ok(" hello "));
    expect(await askGemini({ ...base, fetchFn })).toBe("hello");
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/models/m:generateContent");
    expect(url).not.toContain("key=");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("k");
    if (typeof init.body !== "string") throw new Error("Expected a JSON request body");
    const body = JSON.parse(init.body) as {
      generationConfig: { responseMimeType: string; temperature: number };
    };
    expect(body.generationConfig).toEqual({
      responseMimeType: "application/json",
      temperature: 0,
      maxOutputTokens: expect.any(Number),
    });
  });

  it("retries once on 503, then gives up on other errors", async () => {
    const retry = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(ok("ok"));
    expect(await askGemini({ ...base, fetchFn: retry })).toBe("ok");
    const bad = vi.fn(async () => new Response("", { status: 429 }));
    await expect(askGemini({ ...base, fetchFn: bad })).rejects.toThrow("429");
  });
});
