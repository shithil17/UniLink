import { limits } from "../limits";

export interface GeminiRequest {
  apiKey: string;
  model: string;
  system: string;
  question: string;
  timeoutMs: number;
  fetchFn?: typeof fetch; // tests pass a fake
}

export interface GeminiClient {
  generate(request: GeminiRequest): Promise<string>;
}

export class FakeGeminiClient implements GeminiClient {
  readonly requests: GeminiRequest[] = [];
  private readonly respond: (request: GeminiRequest) => string | Promise<string>;

  constructor(respond: (request: GeminiRequest) => string | Promise<string>) {
    this.respond = respond;
  }

  async generate(request: GeminiRequest): Promise<string> {
    this.requests.push(request);
    return this.respond(request);
  }
}

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

function stripGeminiCodeFence(text: string): string {
  const response = text.trim();
  const lines = response.split(/\r?\n/);
  const opening = /^(`{3,})[^\r\n]*$/.exec(lines[0] ?? "");
  const closing = /^[ \t]*(`{3,})[ \t]*$/.exec(lines.at(-1) ?? "");
  if (!opening || !closing || closing[1].length < opening[1].length) return response;
  return lines.slice(1, -1).join("\n").trim();
}

export function parseGeminiResponse(text: string): unknown {
  return JSON.parse(stripGeminiCodeFence(text));
}

/** One Gemini call. Throws on any failure, and the caller falls back to the built-in answer. */
export const askGemini: GeminiClient["generate"] = async (req) => {
  const doFetch = req.fetchFn ?? fetch;
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: req.system }] },
    contents: [{ role: "user", parts: [{ text: req.question }] }],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: limits.coach.maxTokens,
      responseMimeType: "application/json",
    },
  });

  const send = async () =>
    doFetch(`${ENDPOINT}/${encodeURIComponent(req.model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": req.apiKey },
      body,
      signal: AbortSignal.timeout(req.timeoutMs),
    });

  let res = await send();
  for (let retry = 0; res.status === 503 && retry < limits.coach.gemini503Retries; retry++) {
    res = await send();
  }
  if (!res.ok) throw new Error(`Gemini returned HTTP ${res.status}`);

  const json = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const text = (json.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim();
  if (!text) throw new Error("Gemini returned no text");
  return text;
};
