import { rideLimits } from "../limits";
import { RideError } from "../repos/rides";

export interface AiEnv {
  GEMINI_API_KEY?: string;
  /** Optional override, e.g. when Google retires the default model. */
  GEMINI_MODEL?: string;
}

export interface GeminiContentAdapter {
  generateJson(env: AiEnv, system: string, parts: unknown[]): Promise<string>;
}

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

export function createGeminiContentAdapter(): GeminiContentAdapter {
  return {
    async generateJson(env, system, parts) {
      const key = env.GEMINI_API_KEY;
      if (!key) {
        throw new RideError(
          "ai_not_configured",
          400,
          "GEMINI_API_KEY set kora nai. Local e .dev.vars file e GEMINI_API_KEY=... dao ar dev server restart koro (production e: wrangler secret put GEMINI_API_KEY).",
        );
      }

      const model = (env.GEMINI_MODEL ?? "").trim() || DEFAULT_GEMINI_MODEL;
      let res: Response;
      try {
        res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: "POST",
            headers: { "content-type": "application/json", "x-goog-api-key": key },
            // No sampling parameters (temperature etc.): newer Gemini models ignore or reject them.
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system }] },
              contents: [{ role: "user", parts }],
              generationConfig: { responseMimeType: "application/json" },
            }),
            signal: AbortSignal.timeout(rideLimits.aiTimeoutMs),
          },
        );
      } catch (err) {
        const timedOut =
          err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
        throw new RideError(
          "ai_failed",
          400,
          timedOut
            ? "AI onek deri korche. Ektu pore abar chesta koro."
            : "AI service e connect kora gelo na.",
        );
      }

      if (!res.ok) {
        const detail = (await res.text().catch(() => "")).slice(0, 300);
        console.error(`Auto-Pilot Gemini HTTP ${res.status}: ${detail}`);
        const hint =
          res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404
            ? "GEMINI_API_KEY ba GEMINI_MODEL check koro."
            : "Ektu pore abar chesta koro.";
        throw new RideError("ai_failed", 400, `AI service error (HTTP ${res.status}). ${hint}`);
      }

      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
      };
      return (data.candidates?.[0]?.content?.parts ?? [])
        .filter((p) => !p.thought && typeof p.text === "string")
        .map((p) => p.text)
        .join("");
    },
  };
}

/** Test fake: no network calls, returns scripted or default JSON string. */
export function createFakeGeminiContentAdapter(
  handler?: (env: AiEnv, system: string, parts: unknown[]) => string | Promise<string>,
): GeminiContentAdapter {
  return {
    async generateJson(env, system, parts) {
      if (handler) return handler(env, system, parts);
      return JSON.stringify({
        transcript: "kal sondha 6 tay uttara",
        destinationAreas: ["uttara"],
        pickupAreas: ["nsu"],
        sectors: [],
        rideType: "bike",
        fareBdt: null,
        fareMode: null,
        actionMode: "auto_accept",
        strategy: "lowest_fare",
        when: { isNow: false, dayOffset: 1, hour24: 18, minute: 0, toleranceMin: null },
      });
    },
  };
}
