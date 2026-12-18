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

export function parseGeminiResponse(text: string): unknown {
  const response = text.trim();
  const fenced = /^(`{3,})[^\r\n]*\r?\n([\s\S]*?)\r?\n(`{3,})[ \t]*$/u.exec(response);
  const json = fenced && fenced[3].length >= fenced[1].length ? fenced[2] : response;
  return JSON.parse(json.trim());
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
