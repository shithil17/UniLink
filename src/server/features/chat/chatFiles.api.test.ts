import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { courseRoomKey, programRoomKey } from "../../../shared/chatRooms";
import {
  CHAT_FILE_MAX_BYTES,
  CHAT_VOICE_MAX_BYTES,
  CHAT_VOICE_MAX_MS,
} from "../../../shared/chatFiles";
import { PHOTO_MAX_BYTES } from "../../../shared/photos";
import {
  chatAttachment,
  chatPage,
  chatRoomList,
  chatUploadIntent,
  messagePreview,
  type ChatAttachment,
} from "../../../shared/schemas/chat";
import { currentTerm } from "../../../shared/terms";
import { fakeChatBroadcaster } from "../../adapters/chatBroadcaster";
import { r2FileStore, type FileStore } from "../../adapters/fileStore";
import { app } from "../../app";
import { cronJobs, purgeChatFiles, purgeChatMessages, runCronJobs } from "../../cron";
import { getDb } from "../../db/client";
import { limits } from "../../limits";
import { SESSION_COOKIE } from "../../middleware/session";
import { rateLimit } from "../../middleware/rateLimit";
import { chatRepo } from "../../repos/chat";
import { createTestSession, createTestUser } from "../../test/factories";
import { announceChatMessage } from "./service";

const db = () => getDb(env.DB);
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const MB = 1024 * 1024;
const TERM = currentTerm();
const bucket = () => env.RESOURCE_FILES;

type Person = { id: number; token: string; username: string; role: "student" | "mod" | "admin" };

async function person(
  role: Person["role"] = "student",
  over: { createdAt?: number; bannedAt?: number; suffix?: string } = {},
): Promise<Person> {
  const user = await createTestUser(db(), {
    role,
    studentSuffix: over.suffix ?? "042",
    email: `p${Math.random().toString(36).slice(2)}@northsouth.edu`,
    ...(over.createdAt === undefined ? {} : { createdAt: over.createdAt }),
    ...(over.bannedAt === undefined ? {} : { bannedAt: over.bannedAt }),
  });
  return {
    id: user.id,
    token: await createTestSession(db(), user.id),
    username: user.username,
    role,
  };
}

const call = (method: string, path: string, token: string | null, body?: unknown) =>
  app.request(
    path,
    {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );

async function enrol(p: Person, code: string) {
  const row = await env.DB.prepare(
    `INSERT INTO routine_entries (user_id, term_year, term_season, course_code, section, days, start_minutes, end_minutes, room, faculty_initials, created_at)
     VALUES (?, ?, ?, ?, 1, 'MW', 480, 570, 'NAC501', 'XYZ', ?) RETURNING id`,
  )
    .bind(p.id, TERM.year, TERM.season, code, Date.now())
    .first<{ id: number }>();
  return row!.id;
}

// ---- Bytes --------------------------------------------------------------------------------------

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const PDF = new TextEncoder().encode("%PDF-1.7\n% notes\n%%EOF\n");
const EXE = new TextEncoder().encode("MZ\x90\x00 not a pdf at all");
const MP4 = new Uint8Array([0, 0, 0, 24, ...ascii("ftypisom"), 0, 0, 2, 0, ...ascii("isom")]);
const M4A = new Uint8Array([0, 0, 0, 24, ...ascii("ftypM4A "), 0, 0, 0, 0, ...ascii("M4A ")]);
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8]);
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4,
]);

/** A well-formed lossless WebP header of this size: enough for the server's parser. */
function webp(w: number, h: number, withExif = false) {
  const bits = (w - 1) | ((h - 1) << 14);
  const chunk = (tag: string, data: number[]) => [
    ...ascii(tag),
    ...u32(data.length),
    ...data,
    ...(data.length % 2 ? [0] : []),
  ];
  const body = [
    ...ascii("WEBP"),
    ...chunk("VP8L", [0x2f, ...u32(bits)]),
    ...(withExif ? chunk("EXIF", [1, 2, 3, 4]) : []),
  ];
  return new Uint8Array([...ascii("RIFF"), ...u32(body.length), ...body]);
}

// ---- Calls --------------------------------------------------------------------------------------

const course = (code: string) => `?course=${code}`;

type Init = {
  kind?: string;
  name?: string;
  size?: number;
  durationMs?: number;
  peaks?: string;
};
const setUp = (p: Person, code: string, init: Init) =>
  call("POST", `/api/chat/uploads${course(code)}`, p.token, { kind: "file", ...init });

const putBytes = (p: Person, id: number, bytes: Uint8Array, length = bytes.length) =>
  app.request(
    `/api/chat/uploads/${id}`,
    {
      method: "PUT",
      headers: { cookie: `${SESSION_COOKIE}=${p.token}`, "content-length": String(length) },
      body: bytes,
    },
    env,
  );

type Spec = {
  kind?: "file" | "image" | "voice";
  name?: string;
  bytes?: Uint8Array;
  durationMs?: number;
  peaks?: string;
};

/** Sets up and sends the bytes. `id` is the upload; `put` is the PUT response. */
async function upload(p: Person, code: string, spec: Spec = {}) {
  const kind = spec.kind ?? "file";
  const bytes = spec.bytes ?? PDF;
  const name =
    spec.name ?? (kind === "image" ? "photo.webp" : kind === "voice" ? "v.m4a" : "notes.pdf");
  const res = await setUp(p, code, {
    kind,
    name,
    size: bytes.length,
    ...(kind === "voice" ? { durationMs: spec.durationMs ?? 5000 } : {}),
    ...(spec.peaks ? { peaks: spec.peaks } : {}),
  });
  expect(res.status).toBe(201);
  const intent = chatUploadIntent.parse(await res.json());
  const put = await putBytes(p, intent.id, bytes);
  return { id: intent.id, intent, put };
}

/** An upload that stored. */
async function stored(p: Person, code: string, spec: Spec = {}) {
  const u = await upload(p, code, spec);
  expect(u.put.status).toBe(200);
  return u.id;
}

const send = (p: Person, code: string, body: string, fileIds: number[] = [], extra = {}) =>
  call("POST", `/api/chat/messages${course(code)}`, p.token, {
    body,
    clientId: crypto.randomUUID(),
    fileIds,
    ...extra,
  });

const sendJson = async (res: Response) =>
  (await res.json()) as { status: string; message: { id: number; attachments: ChatAttachment[] } };

const list = async (p: Person, code: string) => {
  const res = await call("GET", `/api/chat/messages${course(code)}`, p.token);
  return { res, page: res.ok ? chatPage.parse(await res.json()) : null };
};

const download = (p: Person, id: number, query = "") =>
  call("GET", `/api/chat/files/${id}${query}`, p.token);

const keyOf = async (id: number) =>
  (await env.DB.prepare("SELECT object_key FROM chat_files WHERE id = ?")
    .bind(id)
    .first<{ object_key: string }>())!.object_key;
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
const objectCount = async () => (await bucket().list({ prefix: "chat/" })).objects.length;

const room = (code: string) => courseRoomKey(TERM, code);

let ann: Person;
let bob: Person;

beforeEach(async () => {
  for (const table of [
    "chat_files",
    "chat_reactions",
    "chat_messages",
    "chat_mutes",
    "routine_entries",
    "student_courses",
    "notifications",
    "reports",
    "sessions",
    "users",
    "rate_limits",
    "audit_log",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
  const old = await bucket().list({ prefix: "chat/" });
  if (old.objects.length > 0) await bucket().delete(old.objects.map((o) => o.key));
  ann = await person();
  bob = await person();
  await enrol(ann, "CSE225");
  await enrol(bob, "CSE225");
});

describe("setting up an upload", () => {
  it("refuses a type that is not allowed, with no object and no byte budget spent", async () => {
    for (const name of ["evil.exe", "notes.zip", "macro.docm", "run.js", "noextension"]) {
      const res = await setUp(ann, "CSE225", { name, size: 20 * MB });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("file_type");
    }
    // Five refused 20 MB set-ups would be 100 MB had they counted: four real 25 MB files still fit.
    for (let i = 0; i < 4; i++) {
      expect((await setUp(ann, "CSE225", { name: "a.pdf", size: 25 * MB })).status).toBe(201);
    }
    expect(await count("chat_files")).toBe(4);
  });

  it("refuses a picture sent as a file, and a photo that is not WebP", async () => {
    for (const name of ["a.png", "a.jpg", "a.jpeg", "a.webp"]) {
      const res = await setUp(ann, "CSE225", { kind: "file", name, size: 1000 });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("file_type");
    }
    // As a photo the name's extension does not matter: the stored type is WebP, and the bytes decide.
    const u = await upload(ann, "CSE225", { kind: "image", name: "a.png", bytes: PNG });
    expect(u.intent.name).toBe("a.webp");
    expect(u.put.status).toBe(400);
    expect(await objectCount()).toBe(0);
  });

  it("refuses an oversize file, photo and voice note at set-up", async () => {
    const big = (init: Init) => setUp(ann, "CSE225", init);
    expect((await big({ name: "a.pdf", size: CHAT_FILE_MAX_BYTES + 1 })).status).toBe(400);
    expect((await big({ kind: "image", name: "a.webp", size: PHOTO_MAX_BYTES + 1 })).status).toBe(
      400,
    );
    expect(
      (
        await big({
          kind: "voice",
          name: "v.m4a",
          size: CHAT_VOICE_MAX_BYTES + 1,
          durationMs: 5000,
        })
      ).status,
    ).toBe(400);
    expect((await big({ name: "a.pdf", size: CHAT_FILE_MAX_BYTES })).status).toBe(201);
    expect(await count("chat_files")).toBe(1);
  });

  it("refuses a body that does not match the declared size", async () => {
    const { id } = await upload(ann, "CSE225", { bytes: PDF }).then((u) => ({ id: u.id }));
    // A fresh intent, sent with the wrong length.
    const res = await setUp(ann, "CSE225", { name: "b.pdf", size: PDF.length });
    const intent = chatUploadIntent.parse(await res.json());
    const bad = await putBytes(ann, intent.id, PDF, PDF.length + 1);
    expect(bad.status).toBe(400);
    expect(id).toBeGreaterThan(0);
  });

  it("stops at the daily byte cap per student, then per app", async () => {
    for (let i = 0; i < 4; i++) {
      expect((await setUp(ann, "CSE225", { name: "a.pdf", size: 25 * MB })).status).toBe(201);
    }
    const over = await setUp(ann, "CSE225", { name: "a.pdf", size: 1000 });
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: string }).error).toBe("upload_quota");
    expect(over.headers.get("retry-after")).not.toBeNull();
    // Someone else still has theirs.
    expect((await setUp(bob, "CSE225", { name: "a.pdf", size: 1000 })).status).toBe(201);

    await rateLimit(
      db(),
      "chat:upload-bytes:all",
      limits.chat.files.bytesPerDay,
      DAY,
      Date.now(),
      limits.chat.files.bytesPerDay,
    );
    const paused = await setUp(bob, "CSE225", { name: "a.pdf", size: 1000 });
    expect(paused.status).toBe(429);
    expect(((await paused.json()) as { error: string }).error).toBe("upload_quota");
  });

  it("stops at the hourly upload limit", async () => {
    for (let i = 0; i < limits.chat.files.uploads.limit; i++) {
      expect((await setUp(ann, "CSE225", { name: "a.pdf", size: 10 })).status).toBe(201);
    }
    const res = await setUp(ann, "CSE225", { name: "a.pdf", size: 10 });
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toBe("rate_limited");
  });

  it("is a 404 for a room the student is not in, and a refusal for a program room", async () => {
    const stranger = await person();
    const miss = await setUp(stranger, "CSE225", { name: "a.pdf", size: 10 });
    const none = await setUp(stranger, "NOPE999", { name: "a.pdf", size: 10 });
    expect([miss.status, none.status]).toEqual([404, 404]);
    expect(await miss.text()).toBe(await none.text());

    const program = await call("POST", "/api/chat/uploads", ann.token, {
      kind: "file",
      name: "a.pdf",
      size: 10,
    });
    expect(program.status).toBe(400);
    expect(((await program.json()) as { error: string }).error).toBe("files_unavailable");
    expect(await count("chat_files")).toBe(0);
  });

  it("lets a brand-new account upload, and keeps a muted or banned one out", async () => {
    const fresh = await person("student", { createdAt: Date.now() });
    await enrol(fresh, "CSE225");
    expect((await upload(fresh, "CSE225")).put.status).toBe(200);

    const pending = await setUp(ann, "CSE225", { name: "a.pdf", size: PDF.length });
    const intent = chatUploadIntent.parse(await pending.json());
    await chatRepo(db()).setMute(ann.id, {
      mutedBy: bob.id,
      reason: "spam",
      mutedAt: Date.now(),
      expiresAt: null,
    });
    const muted = await setUp(ann, "CSE225", { name: "a.pdf", size: PDF.length });
    expect(muted.status).toBe(403);
    expect(((await muted.json()) as { error: string }).error).toBe("muted");
    // The bytes of an upload set up before the mute are refused too.
    expect((await putBytes(ann, intent.id, PDF)).status).toBe(403);
    expect(await objectCount()).toBe(1);

    const banned = await person("student", { bannedAt: Date.now() });
    await enrol(banned, "CSE225");
    const res = await setUp(banned, "CSE225", { name: "a.pdf", size: PDF.length });
    // A banned account is signed out.
    expect(res.status).toBe(401);
  });

  it("redacts a student ID or card number in the name, keeping the extension", async () => {
    const id = "2011234042";
    for (const name of [
      `${id}.pdf`,
      `${id}_assignment.pdf`,
      `${id} final.docx`,
      `4111 1111 1111 1111.xlsx`,
    ]) {
      const res = await setUp(ann, "CSE225", { name, size: 100 });
      expect(res.status).toBe(201);
      const intent = chatUploadIntent.parse(await res.json());
      expect(intent.name).not.toMatch(/\d{9}/);
      expect(intent.name).toContain("[redacted]");
      expect(intent.name.endsWith(name.slice(name.lastIndexOf(".")))).toBe(true);
    }
    const row = await env.DB.prepare("SELECT group_concat(name) AS n FROM chat_files").first<{
      n: string;
    }>();
    expect(row!.n).not.toContain(id);
  });
});

describe("storing the bytes", () => {
  it("accepts a real file and says nothing about where it lives", async () => {
    const u = await upload(ann, "CSE225", { bytes: PDF });
    expect(u.put.status).toBe(200);
    const view = chatAttachment.parse(await u.put.json());
    expect(view).toMatchObject({ kind: "file", name: "notes.pdf", contentType: "application/pdf" });
    expect(await bucket().head(await keyOf(u.id))).not.toBeNull();
    expect((await keyOf(u.id)).startsWith("chat/")).toBe(true);
    // A repeat after a timeout gets the same answer and changes nothing.
    const again = await putBytes(ann, u.id, PDF);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(view);
    expect(await objectCount()).toBe(1);
  });

  it("rejects wrong first bytes and removes the object", async () => {
    for (const [name, bytes] of [
      ["a.pdf", EXE],
      ["a.mp4", PDF],
      ["a.docx", PDF],
    ] as const) {
      const u = await upload(ann, "CSE225", { name, bytes });
      expect(u.put.status).toBe(400);
      expect(((await u.put.json()) as { error: string }).error).toBe("file_rejected");
    }
    expect(await objectCount()).toBe(0);
    expect(await count("chat_files")).toBe(3);
    // A failed upload can't be attached or retried.
    const failed = await env.DB.prepare("SELECT id FROM chat_files LIMIT 1").first<{
      id: number;
    }>();
    expect((await send(ann, "CSE225", "x", [failed!.id])).status).toBe(400);
    expect((await putBytes(ann, failed!.id, PDF)).status).toBe(409);
  });

  describe("two PUTs for one upload", () => {
    /** A PUT whose write to R2 waits until `release` is called, so it can finish after another. */
    function held(p: Person, id: number, bytes: Uint8Array) {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let started!: () => void;
      const begun = new Promise<void>((r) => (started = r));
      const slow = {
        put: async (...args: Parameters<R2Bucket["put"]>) => {
          started();
          await gate;
          return bucket().put(...args);
        },
        get: (...args: Parameters<R2Bucket["get"]>) => bucket().get(...args),
        delete: (...args: Parameters<R2Bucket["delete"]>) => bucket().delete(...args),
      };
      const env2 = new Proxy(env, {
        get: (t, k) => (k === "RESOURCE_FILES" ? slow : Reflect.get(t, k)),
      });
      const res = app.request(
        `/api/chat/uploads/${id}`,
        {
          method: "PUT",
          headers: {
            cookie: `${SESSION_COOKIE}=${p.token}`,
            "content-length": String(bytes.length),
          },
          body: bytes,
        },
        env2,
      );
      return { res, begun, release };
    }

    for (const [label, second] of [
      ["valid", new TextEncoder().encode("%PDF-1.7\n".padEnd(30, "y"))],
      ["invalid", EXE],
    ] as const) {
      it(`leaves the stored bytes alone when a slower PUT with ${label} bytes finishes after`, async () => {
        const res = await setUp(ann, "CSE225", { name: "a.pdf", size: second.length });
        const intent = chatUploadIntent.parse(await res.json());
        // One PUT starts and waits before its write reaches R2.
        const slow = held(ann, intent.id, second);
        await slow.begun;
        // Another PUT starts later, with other valid bytes of the same length, and is stored first.
        const first = new TextEncoder().encode("%PDF-1.7\n".padEnd(second.length, "x"));
        expect((await putBytes(ann, intent.id, first)).status).toBe(200);
        const key = await keyOf(intent.id);
        const before = new Uint8Array(await (await bucket().get(key))!.arrayBuffer());
        slow.release();
        await slow.res;
        expect(await keyOf(intent.id)).toBe(key);
        const after = new Uint8Array(await (await bucket().get(key))!.arrayBuffer());
        expect(Array.from(after)).toEqual(Array.from(before));
        // Nothing but the winner's object is left, and the upload is still the stored one.
        expect(await objectCount()).toBe(1);
        const row = await env.DB.prepare("SELECT status FROM chat_files WHERE id = ?")
          .bind(intent.id)
          .first<{ status: string }>();
        expect(row!.status).toBe("stored");
        expect((await download(ann, intent.id)).status).toBe(404); // unattached, not yet sent
        expect((await send(ann, "CSE225", "x", [intent.id])).status).toBe(201);
        const dl = await download(ann, intent.id);
        expect(new Uint8Array(await dl.arrayBuffer())).toEqual(before);
      });
    }
  });

  it("takes only a WebP photo with no hidden data, and reads its size itself", async () => {
    const ok = await upload(ann, "CSE225", { kind: "image", bytes: webp(640, 480) });
    expect(ok.put.status).toBe(200);
    expect(chatAttachment.parse(await ok.put.json())).toMatchObject({
      kind: "image",
      width: 640,
      height: 480,
      contentType: "image/webp",
    });
    const exif = await upload(ann, "CSE225", { kind: "image", bytes: webp(64, 64, true) });
    expect(exif.put.status).toBe(400);
    const huge = await upload(ann, "CSE225", { kind: "image", bytes: webp(5000, 10) });
    expect(huge.put.status).toBe(400);
    const junk = await upload(ann, "CSE225", { kind: "image", bytes: PDF });
    expect(junk.put.status).toBe(400);
    expect(await objectCount()).toBe(1);
  });

  it("is a 404 for someone else's upload, and for an upload to a room the student left", async () => {
    const u = await setUp(ann, "CSE225", { name: "a.pdf", size: PDF.length });
    const intent = chatUploadIntent.parse(await u.json());
    expect((await putBytes(bob, intent.id, PDF)).status).toBe(404);
    await env.DB.prepare("DELETE FROM routine_entries WHERE user_id = ?").bind(ann.id).run();
    expect((await putBytes(ann, intent.id, PDF)).status).toBe(404);
    expect(await objectCount()).toBe(0);
  });
});

describe("voice notes", () => {
  it("accepts audio/mp4 and audio/webm with a server-made name", async () => {
    const m4a = await upload(ann, "CSE225", { kind: "voice", name: "whatever.m4a", bytes: M4A });
    expect(m4a.intent).toMatchObject({ name: "Voice note.m4a", contentType: "audio/mp4" });
    expect(m4a.put.status).toBe(200);
    const webm = await upload(ann, "CSE225", { kind: "voice", name: "x.webm", bytes: WEBM });
    expect(webm.intent).toMatchObject({ name: "Voice note.webm", contentType: "audio/webm" });
    expect(webm.put.status).toBe(200);
  });

  it("refuses over 2 minutes, under 1 second, over 2 MB and a wrong audio type", async () => {
    const v = (init: Init) =>
      setUp(ann, "CSE225", { kind: "voice", name: "v.m4a", size: 1000, durationMs: 5000, ...init });
    expect((await v({ durationMs: CHAT_VOICE_MAX_MS + 1 })).status).toBe(400);
    expect((await v({ durationMs: 500 })).status).toBe(400);
    expect((await setUp(ann, "CSE225", { kind: "voice", name: "v.m4a", size: 1000 })).status).toBe(
      400,
    );
    expect((await v({ size: CHAT_VOICE_MAX_BYTES + 1 })).status).toBe(400);
    for (const name of ["v.mp3", "v.wav", "v.ogg", "v.pdf", "v"]) {
      expect((await v({ name })).status).toBe(400);
    }
    expect((await v({ durationMs: CHAT_VOICE_MAX_MS })).status).toBe(201);
    // Right name, wrong bytes.
    const bad = await upload(ann, "CSE225", { kind: "voice", name: "v.m4a", bytes: PDF });
    expect(bad.put.status).toBe(400);
  });

  it("goes alone: not with text, not with other files, but it can be a reply", async () => {
    const voice = await stored(ann, "CSE225", { kind: "voice", bytes: M4A });
    const other = await stored(ann, "CSE225");
    expect((await send(ann, "CSE225", "with words", [voice])).status).toBe(400);
    expect((await send(ann, "CSE225", "", [voice, other])).status).toBe(400);
    // Refused sends took nothing.
    const first = await send(bob, "CSE225", "question");
    const target = (await sendJson(first)).message.id;
    const reply = await send(ann, "CSE225", "", [voice], { replyToId: target });
    expect(reply.status).toBe(201);
    const msg = (await sendJson(reply)).message as {
      attachments: ChatAttachment[];
      replyTo?: unknown;
    };
    expect(msg.attachments).toHaveLength(1);
    expect(msg.attachments[0].kind).toBe("voice");
    expect(msg.replyTo).toMatchObject({ id: target });
  });
});

describe("voice waveforms", () => {
  const PEAKS = "0123456789abcdefghijklmnopqrstuv0123456789abcdef";

  it("keeps the waveform from set-up through the upload, the send, the listing, the live event and the mod views", async () => {
    const mod = await person("mod");
    const id = await stored(ann, "CSE225", { kind: "voice", bytes: M4A, peaks: PEAKS });
    const sent = await sendJson(await send(ann, "CSE225", "", [id]));
    expect(sent.message.attachments[0]).toMatchObject({ id, peaks: PEAKS });
    const listed = (await list(bob, "CSE225")).page!.items[0].attachments[0];
    expect(listed.peaks).toBe(PEAKS);
    const fake = fakeChatBroadcaster();
    await announceChatMessage(db(), fake, sent.message.id);
    expect(fake.broadcasts[0].event).toMatchObject({
      message: { attachments: [{ id, peaks: PEAKS }] },
    });
    await env.DB.prepare("UPDATE chat_messages SET status = 'pending_review' WHERE id = ?")
      .bind(sent.message.id)
      .run();
    const queue = (await (await call("GET", "/api/mod/queue", mod.token)).json()) as {
      items: { id?: number; attachments: ChatAttachment[] }[];
    };
    expect(queue.items.find((i) => i.id === sent.message.id)?.attachments[0].peaks).toBe(PEAKS);
  });

  it("returns null for a note sent without one, and for older rows", async () => {
    const id = await stored(ann, "CSE225", { kind: "voice", bytes: M4A });
    const sent = await sendJson(await send(ann, "CSE225", "", [id]));
    expect(sent.message.attachments[0].peaks).toBeNull();
  });

  it("refuses a waveform that is the wrong length or not in the alphabet", async () => {
    const v = (peaks: string) =>
      setUp(ann, "CSE225", { kind: "voice", name: "v.m4a", size: 1000, durationMs: 5000, peaks });
    expect((await v(PEAKS.slice(1))).status).toBe(400);
    expect((await v(`${PEAKS}0`)).status).toBe(400);
    expect((await v("Z".repeat(48))).status).toBe(400);
    expect((await v("<script>".padEnd(48, "0"))).status).toBe(400);
    expect((await v(PEAKS)).status).toBe(201);
  });

  it("drops a waveform sent for any other kind", async () => {
    const id = await stored(ann, "CSE225", { peaks: PEAKS });
    const sent = await sendJson(await send(ann, "CSE225", "doc", [id]));
    expect(sent.message.attachments[0].peaks).toBeNull();
  });
});

describe("sending with files", () => {
  it("attaches the files, with or without text, in upload order", async () => {
    const a = await stored(ann, "CSE225", { name: "a.pdf" });
    const b = await stored(ann, "CSE225", { name: "b.pdf" });
    const res = await send(ann, "CSE225", "slides", [b, a]);
    expect(res.status).toBe(201);
    const { message } = await sendJson(res);
    expect(message.attachments.map((x) => x.id)).toEqual([a, b]);
    const bare = await stored(ann, "CSE225", { kind: "image", bytes: webp(10, 20) });
    expect((await send(ann, "CSE225", "", [bare])).status).toBe(201);
    expect((await send(ann, "CSE225", "")).status).toBe(400);
    const page = (await list(bob, "CSE225")).page!;
    expect(page.items.map((m) => m.attachments.length).sort((x, y) => x - y)).toEqual([1, 2]);
  });

  it("refuses a sixth file, a repeated id and someone else's file", async () => {
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) ids.push(await stored(ann, "CSE225"));
    expect((await send(ann, "CSE225", "six", ids)).status).toBe(400);
    expect((await send(ann, "CSE225", "twice", [ids[0], ids[0]])).status).toBe(400);
    expect((await send(bob, "CSE225", "mine now", [ids[0]])).status).toBe(400);
    expect((await send(ann, "CSE225", "five", ids.slice(0, 5))).status).toBe(201);
    expect(await count("chat_messages")).toBe(1);
  });

  it("refuses a file set up for another room, a file not stored, and a program room send", async () => {
    await enrol(ann, "CSE327");
    const other = await stored(ann, "CSE327");
    expect((await send(ann, "CSE225", "wrong room", [other])).status).toBe(400);
    const pending = chatUploadIntent.parse(
      await (await setUp(ann, "CSE225", { name: "a.pdf", size: PDF.length })).json(),
    );
    expect((await send(ann, "CSE225", "not stored", [pending.id])).status).toBe(400);
    expect((await send(ann, "CSE225", "ghost", [99999])).status).toBe(400);

    const mine = await stored(ann, "CSE225");
    const program = await call("POST", "/api/chat/messages", ann.token, {
      body: "files here?",
      clientId: crypto.randomUUID(),
      fileIds: [mine],
    });
    expect(program.status).toBe(400);
    expect(((await program.json()) as { error: string }).error).toBe("files_unavailable");
    expect(await count("chat_messages")).toBe(0);
    // Still free to use in the right room.
    expect((await send(ann, "CSE225", "ok", [mine])).status).toBe(201);
  });

  it("lets only one of two sends have a file, and never a message without it", async () => {
    const file = await stored(ann, "CSE225");
    const results = await Promise.all([
      send(ann, "CSE225", "first", [file]),
      send(ann, "CSE225", "second", [file]),
    ]);
    expect(results.map((r) => r.status).sort((x, y) => x - y)).toEqual([201, 400]);
    expect(await count("chat_messages")).toBe(1);
    const row = await env.DB.prepare(
      "SELECT count(*) AS n FROM chat_files WHERE message_id IS NOT NULL",
    ).first<{ n: number }>();
    expect(row!.n).toBe(1);
    // A later use of the same id is refused too.
    expect((await send(ann, "CSE225", "third", [file])).status).toBe(400);
    expect(await count("chat_messages")).toBe(1);
  });

  it("attaches only the winner's files when two sends share a client id but not their files", async () => {
    const a = await stored(ann, "CSE225");
    const b = await stored(ann, "CSE225");
    const clientId = crypto.randomUUID();
    const sameClient = (id: number) =>
      call("POST", `/api/chat/messages${course("CSE225")}`, ann.token, {
        body: "same",
        clientId,
        fileIds: [id],
      });
    const results = await Promise.all([sameClient(a), sameClient(b)]);
    expect(results.every((r) => r.status === 201 || r.status === 200)).toBe(true);
    expect(await count("chat_messages")).toBe(1);
    const attached = await env.DB.prepare(
      "SELECT count(*) AS n FROM chat_files WHERE message_id IS NOT NULL",
    ).first<{ n: number }>();
    expect(attached!.n).toBe(1);
  });

  it("posts once on a retry of the same client id, even though the files are attached by then", async () => {
    const file = await stored(ann, "CSE225");
    const clientId = crypto.randomUUID();
    const body = { body: "once", clientId, fileIds: [file] };
    const first = await call("POST", `/api/chat/messages${course("CSE225")}`, ann.token, body);
    const second = await call("POST", `/api/chat/messages${course("CSE225")}`, ann.token, body);
    expect([first.status, second.status]).toEqual([201, 201]);
    const a = await sendJson(first);
    const b = await sendJson(second);
    expect(b.message.id).toBe(a.message.id);
    expect(b.message.attachments).toEqual(a.message.attachments);
    expect(await count("chat_messages")).toBe(1);
    // And two at once.
    const file2 = await stored(ann, "CSE225");
    const raceBody = {
      body: "race",
      clientId: "00000000-0000-4000-8000-000000000009",
      fileIds: [file2],
    };
    const both = await Promise.all([
      call("POST", `/api/chat/messages${course("CSE225")}`, ann.token, raceBody),
      call("POST", `/api/chat/messages${course("CSE225")}`, ann.token, raceBody),
    ]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(await count("chat_messages")).toBe(2);
  });

  it("screens the file names with the body", async () => {
    const file = await stored(ann, "CSE225");
    await env.DB.prepare("UPDATE chat_files SET name = 'see http://example.com.pdf' WHERE id = ?")
      .bind(file)
      .run();
    const res = await send(ann, "CSE225", "", [file]);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toBe("message_refused");
  });

  it("keeps the files free when the rules refuse the message, so the fix reuses them", async () => {
    const file = await stored(ann, "CSE225");
    const clientId = crypto.randomUUID();
    const refused = await call("POST", `/api/chat/messages${course("CSE225")}`, ann.token, {
      body: "see http://example.com",
      clientId,
      fileIds: [file],
    });
    expect(refused.status).toBe(422);
    expect(
      (await env.DB.prepare("SELECT message_id FROM chat_files WHERE id = ?")
        .bind(file)
        .first<{ message_id: number | null }>())!.message_id,
    ).toBeNull();
    // The same client id says the same thing again, and the files stay free.
    const again = await call("POST", `/api/chat/messages${course("CSE225")}`, ann.token, {
      body: "see http://example.com",
      clientId,
      fileIds: [file],
    });
    expect(again.status).toBe(422);
    expect(((await again.json()) as { message: string }).message).not.toBe("");
    // The fixed text goes with a new client id and the very same file.
    const fixed = await sendJson(await send(ann, "CSE225", "see the notes", [file]));
    expect(fixed.message.attachments.map((a) => a.id)).toEqual([file]);
  });

  it("repeats a refusal caused by a file name without the file", async () => {
    const file = await stored(ann, "CSE225");
    await env.DB.prepare("UPDATE chat_files SET name = 'see http://example.com.pdf' WHERE id = ?")
      .bind(file)
      .run();
    const clientId = crypto.randomUUID();
    const body = { body: "", clientId, fileIds: [file] };
    const first = await call("POST", `/api/chat/messages${course("CSE225")}`, ann.token, body);
    const again = await call("POST", `/api/chat/messages${course("CSE225")}`, ann.token, body);
    expect([first.status, again.status]).toEqual([422, 422]);
    const b = (await again.json()) as { error: string; message: string };
    // The name is not kept with the refused message, so the wording falls back to the category's.
    expect(b.error).toBe("message_refused");
    expect(b.message).toContain("message");
    expect(await first.json()).toMatchObject({ error: "message_refused" });
  });

  it("names a message with no text by its files, in a quote, the room list and the report label", async () => {
    const photo = await stored(ann, "CSE225", { kind: "image", bytes: webp(8, 8) });
    const voice = await stored(ann, "CSE225", { kind: "voice", bytes: M4A });
    const doc = await stored(ann, "CSE225", { name: "week 3 notes.pdf" });
    const ids: number[] = [];
    for (const f of [photo, voice, doc]) {
      ids.push((await sendJson(await send(ann, "CSE225", "", [f]))).message.id);
    }
    const replies = [];
    for (const id of ids)
      replies.push(await sendJson(await send(bob, "CSE225", "re", [], { replyToId: id })));
    const quotes = replies.map(
      (r) =>
        (r.message as unknown as { replyTo: { message: { body: string } } }).replyTo.message.body,
    );
    expect(quotes).toEqual(["Photo", "Voice note", "week 3 notes.pdf"]);

    const rooms = chatRoomList.parse(
      await (await call("GET", "/api/chat/rooms", ann.token)).json(),
    );
    expect(rooms.rooms.find((r) => r.code === "CSE225")!.latest!.preview).toBe("re");
    await env.DB.prepare("DELETE FROM chat_messages WHERE body = 're'").run();
    const after = chatRoomList.parse(
      await (await call("GET", "/api/chat/rooms", ann.token)).json(),
    );
    expect(after.rooms.find((r) => r.code === "CSE225")!.latest!.preview).toBe("week 3 notes.pdf");
    expect(messagePreview("", [])).toBe("");
    expect(
      messagePreview("", [
        { kind: "image", name: "a.webp" },
        { kind: "image", name: "b.webp" },
      ]),
    ).toBe("2 photos");
  });

  it("includes the attachments in history and in the live event", async () => {
    const file = await stored(ann, "CSE225");
    const { message } = await sendJson(await send(ann, "CSE225", "here", [file]));
    expect((await list(bob, "CSE225")).page!.items[0].attachments).toHaveLength(1);
    const fake = fakeChatBroadcaster();
    await announceChatMessage(db(), fake, message.id);
    expect(fake.broadcasts[0].event).toMatchObject({
      type: "message",
      message: { attachments: [{ id: file, kind: "file", name: "notes.pdf" }] },
    });
  });
});

describe("downloading", () => {
  async function sent(over: Spec = {}) {
    const id = await stored(ann, "CSE225", over);
    const text = over.kind === "voice" ? "" : "x";
    const { message } = await sendJson(await send(ann, "CSE225", text, [id]));
    return { id, messageId: message.id };
  }

  it("serves each kind with its own headers", async () => {
    const photo = (await sent({ kind: "image", bytes: webp(16, 16) })).id;
    const voice = (await sent({ kind: "voice", bytes: M4A })).id;
    const pdf = (await sent()).id;
    const mp4 = (await sent({ name: "clip.mp4", bytes: MP4 })).id;

    const p = await download(bob, photo);
    expect(p.status).toBe(200);
    expect(p.headers.get("content-type")).toBe("image/webp");
    expect(p.headers.get("content-disposition")).toBe("inline");
    const maxAge = Number(/max-age=(\d+)/.exec(p.headers.get("cache-control")!)![1]);
    expect(p.headers.get("cache-control")).toMatch(/^private, max-age=\d+$/);
    expect(maxAge).toBeLessThanOrEqual(limits.chat.courseTtlMs / 1000);
    expect(maxAge).toBeGreaterThan(limits.chat.courseTtlMs / 1000 - 60);
    expect(new Uint8Array(await p.arrayBuffer())).toEqual(webp(16, 16));

    const v = await download(bob, voice);
    expect(v.headers.get("content-type")).toBe("audio/mp4");
    expect(v.headers.get("content-disposition")).toBe("inline");
    expect(v.headers.get("cache-control")).toBe("private, no-store");
    const vd = await download(bob, voice, "?download=1");
    expect(vd.headers.get("content-disposition")).toMatch(
      /^attachment; filename="Voice note\.m4a"/,
    );

    for (const id of [pdf, mp4]) {
      const r = await download(bob, id);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-disposition")).toMatch(/^attachment; /);
      expect(r.headers.get("cache-control")).toBe("private, no-store");
    }
    expect((await download(bob, mp4)).headers.get("content-type")).toBe("video/mp4");

    for (const r of [p, v, vd, await download(bob, pdf)]) {
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
      expect(r.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    }
  });

  it("never caches a photo past its message's expiry", async () => {
    const { id, messageId } = await sent({ kind: "image", bytes: webp(8, 8) });
    await env.DB.prepare("UPDATE chat_messages SET expires_at = ? WHERE id = ?")
      .bind(Date.now() + 90_000, messageId)
      .run();
    const r = await download(bob, id);
    const maxAge = Number(/max-age=(\d+)/.exec(r.headers.get("cache-control")!)![1]);
    expect(maxAge).toBeLessThanOrEqual(90);
  });

  it("is a 404 for anyone outside the room, an unattached file, and a missing id", async () => {
    const { id } = await sent();
    const stranger = await person();
    const loose = await stored(ann, "CSE225");
    expect((await download(stranger, id)).status).toBe(404);
    expect((await download(ann, loose)).status).toBe(404);
    expect((await download(ann, 99999)).status).toBe(404);
    expect((await download(ann, id)).status).toBe(200);
    const unauth = await call("GET", `/api/chat/files/${id}`, null);
    expect(unauth.status).toBe(401);
  });

  it("stops at once when the student leaves the course", async () => {
    const { id } = await sent();
    expect((await download(bob, id)).status).toBe(200);
    await env.DB.prepare("DELETE FROM routine_entries WHERE user_id = ?").bind(bob.id).run();
    expect((await download(bob, id)).status).toBe(404);
    expect((await download(ann, id)).status).toBe(200);
  });

  it("hides a hidden, removed or expired message's files from students but not from a mod", async () => {
    const mod = await person("mod");
    const admin = await person("admin", { suffix: "000" });
    const photo = await sent({ kind: "image", bytes: webp(8, 8) });
    const doc = await sent();
    const old = await sent();

    // Held for review (hidden by reports, or by the screen).
    await env.DB.prepare("UPDATE chat_messages SET status = 'pending_review' WHERE id = ?")
      .bind(photo.messageId)
      .run();
    // Removed by its author.
    expect((await call("DELETE", `/api/chat/messages/${doc.messageId}`, ann.token)).status).toBe(
      200,
    );
    // Past its expiry, still stored.
    await env.DB.prepare("UPDATE chat_messages SET expires_at = ? WHERE id = ?")
      .bind(Date.now() - 1000, old.messageId)
      .run();

    for (const { id } of [photo, doc, old]) {
      // The author included: removed and held messages are not theirs to open either.
      for (const p of [ann, bob]) expect((await download(p, id)).status).toBe(404);
      for (const p of [mod, admin]) {
        const r = await download(p, id);
        expect(r.status).toBe(200);
        expect(r.headers.get("cache-control")).toBe("private, no-store");
      }
    }
    // A removed message exposes nothing: not in the page, and no attachments anywhere in it.
    const page = (await list(bob, "CSE225")).page!;
    expect(page.items.some((m) => m.id === doc.messageId)).toBe(false);
    expect(JSON.stringify(page)).not.toContain("notes.pdf");
  });

  it("limits downloads per hour", async () => {
    const { id } = await sent();
    for (let i = 0; i < limits.chat.files.downloads.limit; i++) {
      await rateLimit(db(), `chat:download:${bob.id}`, limits.chat.files.downloads.limit, HOUR);
    }
    expect((await download(bob, id)).status).toBe(429);
    expect((await download(ann, id)).status).toBe(200);
  });
});

describe("moderation views", () => {
  it("shows a mod the attachments of a held message and of a reported one", async () => {
    const mod = await person("mod");
    const photo = await stored(ann, "CSE225", { kind: "image", bytes: webp(30, 40) });
    const held = (await sendJson(await send(ann, "CSE225", "", [photo]))).message.id;
    await env.DB.prepare("UPDATE chat_messages SET status = 'pending_review' WHERE id = ?")
      .bind(held)
      .run();
    const doc = await stored(ann, "CSE225", { name: "2011234042 cover.pdf" });
    const reported = (await sendJson(await send(ann, "CSE225", "look", [doc]))).message.id;
    expect(
      (
        await call("POST", "/api/reports", bob.token, {
          targetType: "chat_message",
          targetId: reported,
          reason: "not okay",
        })
      ).status,
    ).toBe(201);

    const queue = (await (await call("GET", "/api/mod/queue", mod.token)).json()) as {
      items: {
        kind: string;
        targetType?: string;
        id?: number;
        attachments: ChatAttachment[];
        text?: string[];
      }[];
    };
    const post = queue.items.find((i) => i.kind === "post" && i.id === held)!;
    expect(post.attachments).toMatchObject([{ id: photo, kind: "image", width: 30, height: 40 }]);
    expect(post.text).toEqual([]);

    const reports = (await (await call("GET", "/api/mod/reports", mod.token)).json()) as {
      items: { targetId: string; targetLabel: string; attachments: ChatAttachment[] }[];
    };
    const item = reports.items.find((r) => r.targetId === String(reported))!;
    expect(item.attachments.map((a) => a.id)).toEqual([doc]);
    expect(item.attachments[0].name).toContain("[redacted]");
    // The same view of the queue carries the report row.
    const inQueue = queue.items.find((i) => i.kind === "report");
    expect(inQueue?.attachments).toHaveLength(1);
    expect((await download(mod, doc)).status).toBe(200);
  });

  it("never lets a storage key out, in any response", async () => {
    const mod = await person("mod");
    const bodies: string[] = [];
    const u = await upload(ann, "CSE225", { kind: "image", bytes: webp(8, 8) });
    bodies.push(JSON.stringify(u.intent), await u.put.text());
    const sentRes = await send(ann, "CSE225", "k", [u.id]);
    const messageId = (await sendJson(sentRes.clone())).message.id;
    bodies.push(await sentRes.text());
    await call("POST", "/api/reports", bob.token, {
      targetType: "chat_message",
      targetId: messageId,
      reason: "not okay",
    });
    for (const [token, path] of [
      [bob.token, `/api/chat/messages${course("CSE225")}`],
      [bob.token, "/api/chat/rooms"],
      [mod.token, "/api/mod/queue"],
      [mod.token, "/api/mod/reports"],
    ] as const) {
      bodies.push(await (await call("GET", path, token)).text());
    }
    const key = await keyOf(u.id);
    const download1 = await download(bob, u.id);
    const headers = JSON.stringify([...download1.headers]);
    for (const text of [...bodies, headers]) {
      expect(text).not.toContain(key);
      expect(text).not.toContain(key.slice("chat/".length));
      expect(text).not.toContain("object_key");
      expect(text).not.toContain("objectKey");
    }
  });
});

describe("cleanup", () => {
  const files = (): FileStore => r2FileStore(bucket());
  const run = (now: number, store: FileStore | null = files()) =>
    runCronJobs(db(), now, [purgeChatFiles, purgeChatMessages], env, { files: store });

  async function sentFile() {
    const id = await stored(ann, "CSE225");
    const { message } = await sendJson(await send(ann, "CSE225", "x", [id]));
    return { id, messageId: message.id, key: await keyOf(id) };
  }
  const expire = (messageId: number, at: number) =>
    env.DB.prepare("UPDATE chat_messages SET expires_at = ? WHERE id = ?")
      .bind(at, messageId)
      .run();

  it("keeps the bytes until the message is due, even when it was removed", async () => {
    const f = await sentFile();
    await call("DELETE", `/api/chat/messages/${f.messageId}`, ann.token);
    expect(await run(Date.now() + HOUR)).toMatchObject({});
    expect(await objectCount()).toBe(1);
    expect(await count("chat_files")).toBe(1);
    expect(await count("chat_messages")).toBe(1);
  });

  it("deletes the objects, then the rows, then the message, once due", async () => {
    const f = await sentFile();
    await expire(f.messageId, Date.now() - 1000);
    const removed = await run(Date.now());
    expect(removed["chat_files:due"]).toBe(1);
    expect(removed["chat_messages:purge"]).toBe(1);
    expect(await objectCount()).toBe(0);
    expect(await count("chat_files")).toBe(0);
    expect(await count("chat_messages")).toBe(0);
  });

  it("keeps rows and message when the storage delete fails, and finishes on the next run", async () => {
    const f = await sentFile();
    await expire(f.messageId, Date.now() - 1000);
    const broken: FileStore = {
      ...files(),
      delete: async () => {
        throw new Error("storage down");
      },
    };
    const first = await run(Date.now(), broken);
    expect(first["chat_files:due"]).toBeUndefined();
    // The message purge ran too, and left a message with file rows alone.
    expect(await count("chat_files")).toBe(1);
    expect(await count("chat_messages")).toBe(1);
    expect(await objectCount()).toBe(1);
    await run(Date.now());
    expect(await count("chat_files")).toBe(0);
    expect(await count("chat_messages")).toBe(0);
    expect(await objectCount()).toBe(0);
  });

  it("never deletes a message that still has file rows, whatever order the jobs run in", async () => {
    const f = await sentFile();
    await expire(f.messageId, Date.now() - 1000);
    await runCronJobs(db(), Date.now(), [purgeChatMessages], env, { files: files() });
    expect(await count("chat_messages")).toBe(1);
    expect(f.key).toBeTruthy();
  });

  it("keeps the files of a message with an open report or waiting in the queue", async () => {
    const reported = await sentFile();
    await call("POST", "/api/reports", bob.token, {
      targetType: "chat_message",
      targetId: reported.messageId,
      reason: "not okay",
    });
    expect(await count("reports")).toBe(1);
    const heldFile = await stored(ann, "CSE225");
    const held = (await sendJson(await send(ann, "CSE225", "held", [heldFile]))).message.id;
    await env.DB.prepare("UPDATE chat_messages SET status = 'pending_review' WHERE id = ?")
      .bind(held)
      .run();
    for (const id of [reported.messageId, held]) await expire(id, Date.now() - 1000);
    await run(Date.now());
    expect(await objectCount()).toBe(2);
    expect(await count("chat_files")).toBe(2);
    expect(await count("chat_messages")).toBe(2);
  });

  it("purges uploads never sent after the window and a margin, and orphans", async () => {
    const pending = chatUploadIntent.parse(
      await (await setUp(ann, "CSE225", { name: "a.pdf", size: PDF.length })).json(),
    );
    const unsent = await stored(ann, "CSE225");
    const failed = await upload(ann, "CSE225", { name: "b.pdf", bytes: EXE });
    expect(failed.put.status).toBe(400);
    const sentOne = await sentFile();
    const inFlight = await stored(ann, "CSE225");

    const window = limits.chat.files.uploadWindowMs;
    // Inside the window plus margin: nothing goes, so a send in flight can't race the purge.
    await run(Date.now() + window);
    expect(await count("chat_files")).toBe(5);
    // Well past it: all four unsent go, the sent one stays.
    await run(Date.now() + window + limits.chat.files.purgeMarginMs + 1000);
    expect(await count("chat_files")).toBe(1);
    const left = await env.DB.prepare("SELECT id FROM chat_files").first<{ id: number }>();
    expect(left!.id).toBe(sentOne.id);
    expect(await objectCount()).toBe(1);
    expect([pending.id, unsent, inFlight].every((id) => id !== left!.id)).toBe(true);
  });

  it("treats a file whose message is gone as unsent, and purges it after the window", async () => {
    const f = await sentFile();
    await env.DB.prepare("DELETE FROM chat_messages WHERE id = ?").bind(f.messageId).run();
    const row = await env.DB.prepare("SELECT message_id FROM chat_files WHERE id = ?")
      .bind(f.id)
      .first<{ message_id: number | null }>();
    expect(row!.message_id).toBeNull();
    await run(
      Date.now() + limits.chat.files.uploadWindowMs + limits.chat.files.purgeMarginMs + 1000,
    );
    expect(await count("chat_files")).toBe(0);
    expect(await objectCount()).toBe(0);
  });

  it("still purges text-only messages when the file store is missing", async () => {
    const id = (await sendJson(await send(ann, "CSE225", "just words"))).message.id;
    await expire(id, Date.now() - 1000);
    const removed = await run(Date.now(), null);
    expect(removed["chat_messages:purge"]).toBe(1);
    expect(await count("chat_messages")).toBe(0);
  });

  it("is part of the nightly jobs, before the message purge", () => {
    const names = cronJobs.map((j) => j.name);
    expect(names.indexOf("chat_files:due")).toBeGreaterThan(-1);
    expect(names.indexOf("chat_files:due")).toBeLessThan(names.indexOf("chat_messages:purge"));
  });
});

describe("program chat", () => {
  it("has no files: an upload and a send with files are both refused", async () => {
    const mine = await stored(ann, "CSE225");
    const res = await call("POST", "/api/chat/messages", ann.token, {
      body: "x",
      clientId: crypto.randomUUID(),
      fileIds: [mine],
    });
    expect(res.status).toBe(400);
    const programKey = programRoomKey("42");
    expect(await count("chat_messages")).toBe(0);
    expect(programKey).toBe("program:42");
    expect(room("CSE225")).toContain("CSE225");
  });
});
