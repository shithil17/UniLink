/**
 * FRONTEND / API: Auto-Pilot calls (preview a command, confirm it, list / pause / cancel rules).
 * The server identifies the student from the session cookie; every response is validated with the
 * shared Zod schemas.
 */
import { z } from "zod";
import { ApiError, OfflineError } from "@/lib/api";
import {
  autoPilotDraft,
  autoPilotRule,
  type AutoPilotDraft,
  type AutoPilotRole,
} from "../../../shared/schemas/autopilot";

async function call<T extends z.ZodType>(
  method: "GET" | "POST" | "PATCH",
  path: string,
  schema: T,
  body?: unknown,
): Promise<z.infer<T>> {
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`/api/rides${path}`, {
      method,
      headers: {
        accept: "application/json",
        // For FormData the browser sets the multipart boundary itself.
        ...(body === undefined || isForm ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
  } catch (err) {
    if (err instanceof TypeError) throw new OfflineError();
    throw err;
  }
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, json);
  return schema.parse(json);
}

export const autopilotApi = {
  list: () => call("GET", "/autopilot", z.array(autoPilotRule)),
  previewText: (role: AutoPilotRole, text: string) =>
    call("POST", "/autopilot/preview", autoPilotDraft, { role, text }),
  previewVoice: (role: AutoPilotRole, audio: Blob, filename: string) => {
    const form = new FormData();
    form.append("role", role);
    form.append("audio", audio, filename);
    return call("POST", "/autopilot/preview", autoPilotDraft, form);
  },
  create: (draft: AutoPilotDraft) => call("POST", "/autopilot", autoPilotRule, { draft }),
  setStatus: (id: number, status: "active" | "paused" | "cancelled") =>
    call("PATCH", `/autopilot/${id}`, autoPilotRule, { status }),
};
