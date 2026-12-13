import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import type { ResourceShareView } from "../../../shared/schemas/resources";
import { MemoryFileStore, r2FileStore } from "../../adapters/fileStore";
import { app } from "../../app";
import { cronJobs, runCronJobs } from "../../cron";
import { getDb } from "../../db/client";
import { limits } from "../../limits";
import { SESSION_COOKIE } from "../../middleware/session";
import { softDelete } from "../../softDelete";
import { createTestSession, createTestUser } from "../../test/factories";

// These are end-to-end Worker tests over the test D1 and R2 bindings. They prove the student-visible
// flow from upload intent to private download, direct or request-based delivery, inbox event, receipt,
// moderation, and scheduled cleanup—not just that individual helper functions return expected values.
const db = () => getDb(env.DB);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const store = () => r2FileStore(env.RESOURCE_FILES);

type Person = { id: number; token: string; username: string };

async function person(
  opts: {
    role?: "student" | "mod" | "admin";
    fresh?: boolean;
    banned?: boolean;
    admissionYear?: number;
  } = {},
): Promise<Person> {
  const user = await createTestUser(db(), {
    role: opts.role ?? "student",
    createdAt: opts.fresh ? Date.now() : Date.now() - 2 * DAY,
    admissionYear: opts.admissionYear ?? 22,
    ...(opts.banned ? { bannedAt: Date.now() } : {}),
  });
  return { id: user.id, token: await createTestSession(db(), user.id), username: user.username };
}

async function call(method: string, path: string, who: Person | null, body?: unknown) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (who) headers.cookie = `${SESSION_COOKIE}=${who.token}`;
  return app.request(
    path,
    { method, headers, body: body === undefined ? undefined : JSON.stringify(body) },
    env,
  );
}

async function put(path: string, who: Person, bytes: Uint8Array, length = bytes.length) {
  return app.request(
    path,
    {
      method: "PUT",
      headers: {
        cookie: `${SESSION_COOKIE}=${who.token}`,
        "content-type": "application/octet-stream",
        "content-length": String(length),
      },
      body: bytes,
    },
    env,
  );
}

const PDF = new TextEncoder().encode("%PDF-1.7\n% course notes\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4,
]);

type Intent = { id: number; uploadUrl: string; name: string; contentType: string };

async function startUpload(
  who: Person,
  body: { purpose: "submission" | "share"; requestId?: number; name?: string; size?: number },
) {
  return call("POST", "/api/resources/uploads", who, {
    name: "notes.pdf",
    size: PDF.length,
    ...body,
  });
}

/** Sets up and sends a PDF; returns the file id. */
async function uploadPdf(
  who: Person,
  target: { purpose: "submission"; requestId: number } | { purpose: "share" },
) {
  const res = await startUpload(who, target);
  expect(res.status).toBe(201);
  const intent = await res.json<Intent>();
  const sent = await put(intent.uploadUrl, who, PDF);
  expect(sent.status).toBe(200);
  return intent.id;
}

async function makeRequest(who: Person) {
  const res = await call("POST", "/api/resources/requests", who, {
    courseCode: "CSE115",
    expiresAt: Date.now() + 7 * DAY,
  });
  expect(res.status).toBe(201);
  return res.json<{ id: number }>();
}

const fileRow = (id: number) =>
  env.DB.prepare("SELECT * FROM resource_files WHERE id = ?").bind(id).first<{
    object_key: string;
    status: string;
    purge_after: number | null;
    submission_id: number | null;
    share_id: number | null;
  }>();

const inbox = async (userId: number) =>
  (
    await env.DB.prepare("SELECT type, payload FROM notifications WHERE user_id = ? ORDER BY id")
      .bind(userId)
      .all<{ type: string; payload: string }>()
  ).results;

const shareBody = (
  usernames: string[],
  delivery: { kind: "link"; url: string } | { kind: "file"; fileIds: number[] },
  extra: Record<string, unknown> = {},
) => ({
  recipients: { usernames, expectedCount: usernames.length },
  delivery,
  clientKey: crypto.randomUUID(),
  ...extra,
});

const drive = "https://drive.google.com/file/d/abc/view";

beforeEach(async () => {
  for (const table of [
    "resource_files",
    "resource_share_recipients",
    "resource_shares",
    "resource_submissions",
    "resource_requests",
    "notifications",
    "audit_log",
    "reports",
    "rate_limits",
    "sessions",
    "users",
  ]) {
    await env.DB.prepare(`DELETE FROM ${table}`).run();
  }
});

describe("uploads", () => {
  it("needs a signed-in user", async () => {
    expect((await call("POST", "/api/resources/uploads", null, {})).status).toBe(401);
    expect((await call("GET", "/api/resources/files/1", null)).status).toBe(401);
    expect((await call("POST", "/api/resources/shares", null, {})).status).toBe(401);
  });

  it("stores a checked file under a server-made key that never leaves the server", async () => {
    const uploader = await person();
    const res = await startUpload(uploader, { purpose: "share" });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain("resource-files/");
    const intent = JSON.parse(text) as Intent;
    expect(intent.contentType).toBe("application/pdf");
    const sent = await put(intent.uploadUrl, uploader, PDF);
    expect(sent.status).toBe(200);
    expect(await sent.text()).not.toContain("resource-files/");
    const row = await fileRow(intent.id);
    expect(row?.status).toBe("stored");
    expect(await env.RESOURCE_FILES.head(row!.object_key)).not.toBeNull();
  });

  it("refuses unsupported, empty and oversized files before anything is stored", async () => {
    const uploader = await person();
    for (const body of [
      { name: "setup.exe" },
      { name: "slides.pptm" },
      { name: "page.html" },
      { name: "noext" },
      { size: 0 },
      { size: limits.resourceFiles.maxBytes + 1 },
    ]) {
      expect((await startUpload(uploader, { purpose: "share", ...body })).status).toBe(400);
    }
    const n = await env.DB.prepare("SELECT count(*) AS n FROM resource_files").first<{
      n: number;
    }>();
    expect(n?.n).toBe(0);
  });

  it("cleans an unsafe file name", async () => {
    const uploader = await person();
    const res = await startUpload(uploader, {
      purpose: "share",
      name: "../../etc/‮notes<1>.pdf",
    });
    expect(res.status).toBe(201);
    expect((await res.json<Intent>()).name).toBe("notes_1_.pdf");
  });

  it("deletes a file whose bytes don't match its type, and the upload can't be reused", async () => {
    const uploader = await person();
    const intent = await (
      await startUpload(uploader, { purpose: "share", size: PNG.length })
    ).json<Intent>();
    const res = await put(intent.uploadUrl, uploader, PNG);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "file_rejected" });
    const row = await fileRow(intent.id);
    expect(row?.status).toBe("failed");
    expect(await env.RESOURCE_FILES.head(row!.object_key)).toBeNull();
    expect((await put(intent.uploadUrl, uploader, PNG)).status).toBe(409);
  });

  it("refuses a body whose length differs from what was set up", async () => {
    const uploader = await person();
    const intent = await (await startUpload(uploader, { purpose: "share" })).json<Intent>();
    const res = await put(intent.uploadUrl, uploader, PDF.slice(0, 10));
    expect(res.status).toBe(400);
    expect((await fileRow(intent.id))?.status).toBe("pending");
  });

  it("answers a repeated completion with the same file, and someone else's upload is a 404", async () => {
    const uploader = await person();
    const other = await person();
    const intent = await (await startUpload(uploader, { purpose: "share" })).json<Intent>();
    expect((await put(intent.uploadUrl, other, PDF)).status).toBe(404);
    const first = await put(intent.uploadUrl, uploader, PDF);
    const again = await put(intent.uploadUrl, uploader, PDF);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(await first.json());
  });

  it("refuses an upload past its window", async () => {
    const uploader = await person();
    const intent = await (await startUpload(uploader, { purpose: "share" })).json<Intent>();
    await env.DB.prepare("UPDATE resource_files SET upload_expires_at = 1 WHERE id = ?")
      .bind(intent.id)
      .run();
    expect((await put(intent.uploadUrl, uploader, PDF)).status).toBe(409);
  });

  it("is refused for a new account, and for the requester's own or a closed request", async () => {
    const fresh = await person({ fresh: true });
    expect((await startUpload(fresh, { purpose: "share" })).status).toBe(429);
    const requester = await person();
    const request = await makeRequest(requester);
    expect(
      (await startUpload(requester, { purpose: "submission", requestId: request.id })).status,
    ).toBe(400);
    await env.DB.prepare("UPDATE resource_requests SET expires_at = 1 WHERE id = ?")
      .bind(request.id)
      .run();
    const helper = await person();
    expect(
      (await startUpload(helper, { purpose: "submission", requestId: request.id })).status,
    ).toBe(409);
  });

  it("counts bytes against the daily cap", async () => {
    const uploader = await person();
    const big = limits.resourceFiles.maxBytes;
    const allowed = Math.floor(limits.resourceFiles.bytesPerUserPerDay / big);
    for (let i = 0; i < allowed; i++) {
      expect((await startUpload(uploader, { purpose: "share", size: big })).status).toBe(201);
    }
    const over = await startUpload(uploader, { purpose: "share", size: big });
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ error: "upload_quota" });
  });
});

describe("files sent to a request", () => {
  async function fileResponse() {
    const requester = await person();
    const helper = await person();
    const request = await makeRequest(requester);
    const fileId = await uploadPdf(helper, { purpose: "submission", requestId: request.id });
    const res = await call("POST", `/api/resources/requests/${request.id}/submissions`, helper, {
      kind: "file",
      fileIds: [fileId],
      note: "Week 1 to 6",
    });
    expect(res.status).toBe(201);
    const submission = await res.json<{ id: number; kind: string; url: null; files: unknown[] }>();
    return { requester, helper, request, fileId, submission };
  }

  it("shows the requester the files, and lets only the requester, the uploader and mods download", async () => {
    const { requester, helper, fileId, submission } = await fileResponse();
    expect(submission).toMatchObject({ kind: "file", url: null });
    expect(submission.files).toHaveLength(1);
    const mine = await (
      await call("GET", "/api/resources/requests/mine", requester)
    ).json<{
      items: { submissions: { kind: string; files: { id: number; state: string }[] }[] }[];
    }>();
    expect(mine.items[0].submissions[0]).toMatchObject({ kind: "file" });
    expect(mine.items[0].submissions[0].files[0]).toMatchObject({ id: fileId, state: "available" });

    const download = await call("GET", `/api/resources/files/${fileId}`, requester);
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toContain("attachment");
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    expect(download.headers.get("cache-control")).toContain("no-store");
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(PDF);

    expect((await call("GET", `/api/resources/files/${fileId}`, helper)).status).toBe(200);
    const mod = await person({ role: "mod" });
    expect((await call("GET", `/api/resources/files/${fileId}`, mod)).status).toBe(200);
    const stranger = await person();
    const denied = await call("GET", `/api/resources/files/${fileId}`, stranger);
    expect(denied.status).toBe(404);
    expect(await denied.json()).toEqual({ error: "not_found" });
    // A file that does not exist reads exactly the same.
    expect(await (await call("GET", "/api/resources/files/999999", stranger)).json()).toEqual({
      error: "not_found",
    });
  });

  it("refuses files that are someone else's, already sent, or for another purpose", async () => {
    const { requester, helper, request, fileId } = await fileResponse();
    // Already attached.
    const again = await call("POST", `/api/resources/requests/${request.id}/submissions`, helper, {
      kind: "file",
      fileIds: [fileId],
    });
    expect(again.status).toBe(409);
    // A share upload can't answer a request.
    const shareFile = await uploadPdf(helper, { purpose: "share" });
    const wrong = await call("POST", `/api/resources/requests/${request.id}/submissions`, helper, {
      kind: "file",
      fileIds: [shareFile],
    });
    expect(wrong.status).toBe(409);
    // Someone else's upload.
    const other = await person();
    const theirs = await uploadPdf(other, { purpose: "submission", requestId: request.id });
    const stolen = await call("POST", `/api/resources/requests/${request.id}/submissions`, helper, {
      kind: "file",
      fileIds: [theirs],
    });
    expect(stolen.status).toBe(409);
    void requester;
  });

  it("refuses a body that mixes a link and files, and still takes an old link body", async () => {
    const requester = await person();
    const helper = await person();
    const request = await makeRequest(requester);
    const mixed = await call("POST", `/api/resources/requests/${request.id}/submissions`, helper, {
      kind: "file",
      url: drive,
    });
    expect(mixed.status).toBe(400);
    const old = await call("POST", `/api/resources/requests/${request.id}/submissions`, helper, {
      url: drive,
    });
    expect(old.status).toBe(201);
    expect(await old.json()).toMatchObject({ kind: "link", url: drive });
  });

  it("marks files received once, tells the uploader once, and brings the purge forward", async () => {
    const { requester, helper, fileId, submission } = await fileResponse();
    const before = Date.now();
    const first = await call(
      "POST",
      `/api/resources/submissions/${submission.id}/received`,
      requester,
    );
    expect(first.status).toBe(200);
    const second = await call(
      "POST",
      `/api/resources/submissions/${submission.id}/received`,
      requester,
    );
    expect(second.status).toBe(200);
    const received = (await inbox(helper.id)).filter((n) => n.type === "resource_received");
    expect(received).toHaveLength(1);
    expect(Object.keys(JSON.parse(received[0].payload))).toEqual(["requestId"]);
    const row = await fileRow(fileId);
    expect(row!.purge_after!).toBeLessThanOrEqual(
      Date.now() + limits.resourceFiles.receivedGraceMs,
    );
    expect(row!.purge_after!).toBeGreaterThanOrEqual(before + limits.resourceFiles.receivedGraceMs);
    // Only the requester can mark it.
    expect(
      (await call("POST", `/api/resources/submissions/${submission.id}/received`, helper)).status,
    ).toBe(404);
  });

  it("deletes turned-down files on the next purge and keeps the history", async () => {
    const { requester, fileId, submission } = await fileResponse();
    expect(
      (await call("POST", `/api/resources/submissions/${submission.id}/reject`, requester)).status,
    ).toBe(200);
    const key = (await fileRow(fileId))!.object_key;
    await runCronJobs(db(), Date.now() + 1000, cronJobs, env, { files: store() });
    expect(await env.RESOURCE_FILES.head(key)).toBeNull();
    expect((await fileRow(fileId))?.status).toBe("purged");
    expect((await call("GET", `/api/resources/files/${fileId}`, requester)).status).toBe(404);
  });

  it("purges the files of a request the cron deleted, and their rows", async () => {
    const { request, fileId } = await fileResponse();
    const key = (await fileRow(fileId))!.object_key;
    await env.DB.prepare("UPDATE resource_requests SET expires_at = 1 WHERE id = ?")
      .bind(request.id)
      .run();
    await runCronJobs(db(), Date.now(), cronJobs, env, { files: store() });
    expect(await env.RESOURCE_FILES.head(key)).toBeNull();
    expect(await fileRow(fileId)).toBeNull();
  });

  it("stops serving a removed submission's files at once, and purges them after the grace", async () => {
    const { requester, fileId, submission } = await fileResponse();
    const mod = await person({ role: "mod" });
    await softDelete(db(), {
      actor: mod.id,
      targetType: "resource_submission",
      targetId: submission.id,
      reason: "Not course material",
    });
    expect((await call("GET", `/api/resources/files/${fileId}`, requester)).status).toBe(404);
    const key = (await fileRow(fileId))!.object_key;
    await runCronJobs(db(), Date.now(), cronJobs, env, { files: store() });
    expect(await env.RESOURCE_FILES.head(key)).not.toBeNull();
    await runCronJobs(
      db(),
      Date.now() + limits.resourceFiles.removedGraceMs + 1000,
      cronJobs,
      env,
      {
        files: store(),
      },
    );
    expect(await env.RESOURCE_FILES.head(key)).toBeNull();
  });
});

describe("direct shares", () => {
  it("sends a link to each recipient, privately, and a retry with the same key sends nothing new", async () => {
    const sender = await person();
    const a = await person();
    const b = await person();
    const body = shareBody([a.username, b.username, a.username], { kind: "link", url: drive });
    body.recipients.expectedCount = 2;
    const res = await call("POST", "/api/resources/shares", sender, body);
    expect(res.status).toBe(201);
    const share = await res.json<ResourceShareView>();
    expect(share).toMatchObject({ mine: true, recipientCount: 2, receivedCount: 0, url: drive });
    expect(JSON.stringify(share)).not.toContain(a.username);

    const retry = await call("POST", "/api/resources/shares", sender, body);
    expect(retry.status).toBe(200);
    expect((await retry.json<ResourceShareView>()).id).toBe(share.id);

    for (const r of [a, b]) {
      const notes = await inbox(r.id);
      expect(notes.map((n) => n.type)).toEqual(["resource_shared"]);
      expect(JSON.parse(notes[0].payload)).toEqual({ shareId: share.id });
      const view = await (
        await call("GET", `/api/resources/shares/${share.id}`, r)
      ).json<ResourceShareView>();
      expect(view).toMatchObject({
        mine: false,
        sender: sender.username,
        url: drive,
        recipientCount: null,
        receivedCount: null,
      });
      expect(JSON.stringify(view)).not.toContain(r === a ? b.username : a.username);
    }
    const stranger = await person();
    expect((await call("GET", `/api/resources/shares/${share.id}`, stranger)).status).toBe(404);
  });

  it("refuses the sender as a recipient, an unknown or banned student, and a changed count", async () => {
    const sender = await person();
    const a = await person();
    const banned = await person({ banned: true });
    const self = await call(
      "POST",
      "/api/resources/shares",
      sender,
      shareBody([sender.username], { kind: "link", url: drive }),
    );
    expect(self.status).toBe(400);
    const gone = await call(
      "POST",
      "/api/resources/shares",
      sender,
      shareBody([a.username, banned.username, "nobody-here"], { kind: "link", url: drive }),
    );
    expect(gone.status).toBe(409);
    expect(await gone.json()).toMatchObject({
      error: "recipients_changed",
      unavailable: [banned.username, "nobody-here"],
    });
    const body = shareBody([a.username], { kind: "link", url: drive });
    body.recipients.expectedCount = 3;
    const changed = await call("POST", "/api/resources/shares", sender, body);
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error: "recipients_changed", count: 1 });
    const empty = await call("POST", "/api/resources/shares", sender, {
      recipients: { usernames: [], expectedCount: 1 },
      delivery: { kind: "link", url: drive },
      clientKey: crypto.randomUUID(),
    });
    expect(empty.status).toBe(400);
    const shortener = await call(
      "POST",
      "/api/resources/shares",
      sender,
      shareBody([a.username], { kind: "link", url: "https://bit.ly/abc123" }),
    );
    expect(shortener.status).toBe(400);
    expect(await inbox(a.id)).toEqual([]);
  });

  it("previews and sends to a batch without listing its members, leaving out the sender and banned students", async () => {
    const sender = await person({ admissionYear: 23 });
    const m1 = await person({ admissionYear: 23 });
    const m2 = await person({ admissionYear: 23 });
    await person({ admissionYear: 23, banned: true });
    await person({ admissionYear: 24 });
    const summary = await (await call("GET", "/api/resources/batches/23", sender)).json();
    expect(summary).toEqual({ year: 23, count: 2 });
    // Naming a batch member as well does not count them twice.
    const preview = await call("POST", "/api/resources/shares/preview", sender, {
      usernames: [m1.username],
      batchYear: 23,
    });
    expect(await preview.json()).toEqual({ count: 2, unavailable: [] });
    const res = await call("POST", "/api/resources/shares", sender, {
      recipients: { usernames: [m1.username], batchYear: 23, expectedCount: 2 },
      delivery: { kind: "link", url: drive },
      clientKey: crypto.randomUUID(),
    });
    expect(res.status).toBe(201);
    expect(await res.text()).not.toContain(m2.username);
    expect((await inbox(m2.id)).map((n) => n.type)).toEqual(["resource_shared"]);
  });

  it("keeps a multi-recipient file until everyone has it, then purges it after the grace", async () => {
    const sender = await person();
    const a = await person();
    const b = await person();
    const fileId = await uploadPdf(sender, { purpose: "share" });
    const res = await call(
      "POST",
      "/api/resources/shares",
      sender,
      shareBody([a.username, b.username], { kind: "file", fileIds: [fileId] }),
    );
    expect(res.status).toBe(201);
    const share = await res.json<ResourceShareView>();

    expect((await call("POST", `/api/resources/shares/${share.id}/received`, a)).status).toBe(200);
    expect((await call("POST", `/api/resources/shares/${share.id}/received`, a)).status).toBe(200);
    // B still needs it: still downloadable, and the sender has not been told yet.
    expect((await call("GET", `/api/resources/files/${fileId}`, b)).status).toBe(200);
    expect((await inbox(sender.id)).filter((n) => n.type === "resource_received")).toHaveLength(0);
    await runCronJobs(
      db(),
      Date.now() + limits.resourceFiles.receivedGraceMs + 1000,
      cronJobs,
      env,
      {
        files: store(),
      },
    );
    expect((await fileRow(fileId))?.status).toBe("stored");

    expect((await call("POST", `/api/resources/shares/${share.id}/received`, b)).status).toBe(200);
    const told = (await inbox(sender.id)).filter((n) => n.type === "resource_received");
    expect(told).toHaveLength(1);
    expect(JSON.parse(told[0].payload)).toEqual({ shareId: share.id });
    const sent = await (
      await call("GET", `/api/resources/shares/${share.id}`, sender)
    ).json<ResourceShareView>();
    expect(sent).toMatchObject({ recipientCount: 2, receivedCount: 2 });

    const key = (await fileRow(fileId))!.object_key;
    await runCronJobs(
      db(),
      Date.now() + limits.resourceFiles.receivedGraceMs + 1000,
      cronJobs,
      env,
      {
        files: store(),
      },
    );
    expect(await env.RESOURCE_FILES.head(key)).toBeNull();
    expect((await call("GET", `/api/resources/files/${fileId}`, a)).status).toBe(410);
    // The history stays, naming the file as expired.
    const after = await (
      await call("GET", `/api/resources/shares/${share.id}`, a)
    ).json<ResourceShareView>();
    expect(after.files[0]).toMatchObject({ id: fileId, state: "expired", availableUntil: null });
    expect(after.state).toBe("expired");
  });

  it("withdraws a share: recipients lose the link and the files", async () => {
    const sender = await person();
    const a = await person();
    const fileId = await uploadPdf(sender, { purpose: "share" });
    const share = await (
      await call(
        "POST",
        "/api/resources/shares",
        sender,
        shareBody([a.username], { kind: "file", fileIds: [fileId] }),
      )
    ).json<ResourceShareView>();
    expect((await call("POST", `/api/resources/shares/${share.id}/withdraw`, a)).status).toBe(404);
    expect((await call("POST", `/api/resources/shares/${share.id}/withdraw`, sender)).status).toBe(
      200,
    );
    expect((await call("GET", `/api/resources/files/${fileId}`, a)).status).toBe(404);
    const view = await (
      await call("GET", `/api/resources/shares/${share.id}`, a)
    ).json<ResourceShareView>();
    expect(view).toMatchObject({ state: "withdrawn" });
    expect(view.files[0].state).toBe("removed");
  });

  it("is reportable by a recipient only, and a removal hides its content", async () => {
    const sender = await person();
    const a = await person();
    const share = await (
      await call(
        "POST",
        "/api/resources/shares",
        sender,
        shareBody([a.username], { kind: "link", url: drive }),
      )
    ).json<ResourceShareView>();
    const stranger = await person();
    const reason = "Not course material";
    expect(
      (
        await call("POST", "/api/reports", stranger, {
          targetType: "resource_share",
          targetId: share.id,
          reason,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call("POST", "/api/reports", a, {
          targetType: "resource_share",
          targetId: share.id,
          reason,
        })
      ).status,
    ).toBe(201);
    const mod = await person({ role: "mod" });
    expect(
      await softDelete(db(), {
        actor: mod.id,
        targetType: "resource_share",
        targetId: share.id,
        reason,
      }),
    ).toEqual({ ok: true });
    const view = await (
      await call("GET", `/api/resources/shares/${share.id}`, a)
    ).json<ResourceShareView>();
    expect(view).toMatchObject({ state: "removed", url: null, note: null, files: [] });
    const removed = (await inbox(sender.id)).find((n) => n.type === "content_removed");
    expect(JSON.parse(removed!.payload)).toEqual({ kind: "resource_share", reason });
  });

  it("lists sent and received shares for their owner only", async () => {
    const sender = await person();
    const a = await person();
    await call(
      "POST",
      "/api/resources/shares",
      sender,
      shareBody([a.username], { kind: "link", url: drive }),
    );
    const sent = await (
      await call("GET", "/api/resources/shares/sent", sender)
    ).json<{ items: ResourceShareView[] }>();
    const received = await (
      await call("GET", "/api/resources/shares/received", a)
    ).json<{ items: ResourceShareView[] }>();
    expect(sent.items).toHaveLength(1);
    expect(received.items).toHaveLength(1);
    expect(
      (
        await (
          await call("GET", "/api/resources/shares/received", sender)
        ).json<{ items: unknown[] }>()
      ).items,
    ).toEqual([]);
  });
});

describe("student search", () => {
  it("returns usernames only, needs two characters, and leaves out the searcher and banned users", async () => {
    const me = await createTestUser(db(), { username: "zz_me", createdAt: Date.now() - 2 * DAY });
    const token = await createTestSession(db(), me.id);
    const self: Person = { id: me.id, token, username: me.username };
    await createTestUser(db(), { username: "zz_ana", createdAt: 1 });
    await createTestUser(db(), { username: "zz_bob", createdAt: 1, bannedAt: Date.now() });
    expect((await call("GET", "/api/resources/students?q=z", self)).status).toBe(400);
    const res = await call("GET", "/api/resources/students?q=ZZ", self);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [{ username: "zz_ana" }] });
  });
});

describe("file purge", () => {
  it("removes abandoned uploads and keeps rows when storage fails", async () => {
    const uploader = await person();
    const pending = await (await startUpload(uploader, { purpose: "share" })).json<Intent>();
    const stored = await uploadPdf(uploader, { purpose: "share" });
    const later = Date.now() + 2 * limits.resourceFiles.uploadWindowMs;

    const failing = new MemoryFileStore();
    failing.failing = true;
    const failed = await runCronJobs(db(), later, cronJobs, env, { files: failing });
    expect(failed["resource_files:due"]).toBeUndefined();
    expect((await fileRow(stored))?.status).toBe("stored");

    const key = (await fileRow(stored))!.object_key;
    const ok = await runCronJobs(db(), later, cronJobs, env, { files: store() });
    expect(ok["resource_files:due"]).toBe(2);
    expect(await fileRow(pending.id)).toBeNull();
    expect(await fileRow(stored)).toBeNull();
    expect(await env.RESOURCE_FILES.head(key)).toBeNull();
  });

  it("deletes old share history with the cron, after its files", async () => {
    const sender = await person();
    const a = await person();
    const fileId = await uploadPdf(sender, { purpose: "share" });
    const share = await (
      await call(
        "POST",
        "/api/resources/shares",
        sender,
        shareBody([a.username], { kind: "file", fileIds: [fileId] }),
      )
    ).json<ResourceShareView>();
    await runCronJobs(db(), Date.now() + limits.resourceShares.keepMs + DAY, cronJobs, env, {
      files: store(),
    });
    expect((await call("GET", `/api/resources/shares/${share.id}`, a)).status).toBe(404);
    expect(await fileRow(fileId)).toBeNull();
  });
});
