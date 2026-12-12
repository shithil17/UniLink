import { describe, expect, it } from "vite-plus/test";
import type { FileForDownload } from "../../repos/resourceFiles";
import { attachmentDisposition, downloadDecision } from "./access";

// These tests exercise the privacy decision before R2 is read: recipients and owners may get a live
// file, strangers get the same answer as a missing file, and expired bytes are reported as gone.
// REVIEW: the staff case below documents the current broad moderator/admin access noted in access.ts.
const NOW = 1_000_000;
const base: FileForDownload = {
  id: 1,
  uploaderId: 10,
  purpose: "share",
  requestId: null,
  submissionId: null,
  shareId: 5,
  objectKey: "resource-files/x",
  name: "notes.pdf",
  contentType: "application/pdf",
  sizeBytes: 10,
  status: "stored",
  uploadExpiresAt: NOW,
  storedAt: NOW,
  attachedAt: NOW,
  purgeAfter: NOW + 1000,
  purgedAt: null,
  createdAt: NOW,
  submission: null,
  share: { authorId: 10, status: "published", deletedAt: null, withdrawnAt: null },
};
const student = (id: number) => ({ id, role: "student" as const });

describe("downloadDecision", () => {
  it("lets a recipient, the uploader and staff download a live share's file", () => {
    expect(downloadDecision(base, student(20), true, NOW)).toBe("ok");
    expect(downloadDecision(base, student(10), false, NOW)).toBe("ok");
    expect(downloadDecision(base, { id: 30, role: "mod" }, false, NOW)).toBe("ok");
  });

  it("answers not_found to everyone else, the same as a missing file", () => {
    expect(downloadDecision(base, student(20), false, NOW)).toBe("not_found");
  });

  it("closes a withdrawn, held or removed share to its recipients", () => {
    const withdrawn = { ...base, share: { ...base.share!, withdrawnAt: NOW } };
    const held = { ...base, share: { ...base.share!, status: "pending_review" } };
    const removed = { ...base, share: { ...base.share!, deletedAt: NOW } };
    for (const f of [withdrawn, held, removed]) {
      expect(downloadDecision(f, student(20), true, NOW)).toBe("not_found");
    }
    expect(downloadDecision(removed, student(10), false, NOW)).toBe("not_found");
  });

  it("says gone to someone allowed once the file is due or purged", () => {
    expect(downloadDecision({ ...base, purgeAfter: NOW }, student(20), true, NOW)).toBe("gone");
    expect(downloadDecision({ ...base, status: "purged" }, student(20), true, NOW)).toBe("gone");
    // Staff can still open a due file until the purge deletes it.
    expect(
      downloadDecision({ ...base, purgeAfter: NOW }, { id: 1, role: "admin" }, false, NOW),
    ).toBe("ok");
  });

  it("lets only the requester download a submission's file", () => {
    const sub: FileForDownload = {
      ...base,
      purpose: "submission",
      shareId: null,
      submissionId: 3,
      share: null,
      submission: {
        authorId: 10,
        status: "published",
        deletedAt: null,
        rejectedAt: null,
        requestAuthorId: 40,
        requestDeletedAt: null,
      },
    };
    expect(downloadDecision(sub, student(40), false, NOW)).toBe("ok");
    expect(downloadDecision(sub, student(41), false, NOW)).toBe("not_found");
    expect(
      downloadDecision(
        { ...sub, submission: { ...sub.submission!, rejectedAt: NOW } },
        student(40),
        false,
        NOW,
      ),
    ).toBe("not_found");
  });
});

describe("attachmentDisposition", () => {
  it("is always an attachment, with a safe ASCII fallback and the real name encoded", () => {
    const value = attachmentDisposition('নোট "1".pdf');
    expect(value.startsWith("attachment;")).toBe(true);
    expect(value).toContain('filename="___ _1_.pdf"');
    expect(value).toContain("filename*=UTF-8''");
    expect(value).not.toContain('"1"');
  });
});
