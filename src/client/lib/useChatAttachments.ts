import { useCallback, useEffect, useRef, useState } from "react";
import { planChatUpload } from "../../shared/chatFiles";
import type { ChatAttachment, chatUploadIntent } from "../../shared/schemas/chat";
import type { z } from "zod";
import { errorMessage } from "./api";
import {
  CHAT_FILES_PER_MESSAGE,
  dropPreview,
  isPickedImage,
  pickRefusal,
  previewOf,
  rememberPreview,
  sendChatUpload,
  startChatUpload,
} from "./chatFiles";
import { encodePhoto, PhotoEncodeError } from "./imageEncode";
import { canResend } from "./resources";
import { toast } from "./toast";

// ceiling: photos are encoded and files uploaded this many at a time, so a phone picking five files
// does not hold five encodes and five uploads in memory at once. Revisit if uploads feel slow on wifi.
const MAX_PARALLEL = 2;

type Intent = z.infer<typeof chatUploadIntent>;

/** One picked file on its way to being an attachment. */
export type AttachmentItem = {
  key: string;
  kind: "file" | "image";
  name: string;
  size: number;
  status: "queued" | "preparing" | "uploading" | "done" | "failed";
  progress: number;
  /** The picked file; null for one restored after a refusal (it is already uploaded). */
  file: File | null;
  /** The WebP made from a picked image, kept so a retry does not encode again. */
  blob: Blob | null;
  /** An object URL of that WebP, for the thumbnail. */
  previewUrl: string | null;
  /** Kept after a failure the server can pick up from, so a retry sends the bytes to the same set-up. */
  intent: Intent | null;
  attachment: ChatAttachment | null;
};

const running = (i: AttachmentItem) => i.status === "preparing" || i.status === "uploading";
const waiting = (i: AttachmentItem) => i.status === "queued" || running(i);

const cancelled = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

/**
 * The files picked for the message being written in a course room: refusing what can't go early,
 * turning photos into WebP, setting up and sending each upload (a couple at a time) with progress,
 * Retry after a failure and Remove (which aborts a running one). A file only counts once the server has
 * stored and checked it. `code` is the room's course code.
 */
export function useChatAttachments(code: string) {
  const [items, setItems] = useState<AttachmentItem[]>([]);
  const itemsRef = useRef(items);
  const codeRef = useRef(code);
  const aborts = useRef(new Map<string, AbortController>());
  const started = useRef(new Set<string>());
  useEffect(() => {
    itemsRef.current = items;
    codeRef.current = code;
  });

  const patch = useCallback(
    (key: string, change: Partial<AttachmentItem>) =>
      setItems((list) => list.map((i) => (i.key === key ? { ...i, ...change } : i))),
    [],
  );

  const run = useCallback(
    async (item: AttachmentItem) => {
      const abort = new AbortController();
      aborts.current.set(item.key, abort);
      let intent = item.intent;
      try {
        let body: Blob | null = item.blob ?? item.file;
        let size = item.size;
        if (item.kind === "image" && !item.blob && item.file) {
          patch(item.key, { status: "preparing", progress: 0 });
          const photo = await encodePhoto(item.file);
          if (abort.signal.aborted) return;
          // The photo's size is its WebP's, so the shared size rule is applied to that.
          const plan = planChatUpload({ kind: "image", name: item.name, size: photo.blob.size });
          if (!plan.ok) throw new PhotoEncodeError(plan.message);
          size = photo.blob.size;
          body = photo.blob;
          patch(item.key, {
            blob: photo.blob,
            size,
            previewUrl: URL.createObjectURL(photo.blob),
          });
        }
        if (!body) return;
        patch(item.key, { status: "uploading", progress: 0 });
        intent ??= await startChatUpload(codeRef.current, {
          kind: item.kind,
          name: item.name,
          size,
        });
        const stored = await sendChatUpload(
          intent,
          body,
          (progress) => patch(item.key, { progress }),
          abort.signal,
        );
        const url = itemsRef.current.find((i) => i.key === item.key)?.previewUrl;
        if (url) rememberPreview(stored.id, url);
        patch(item.key, { status: "done", progress: 1, attachment: stored, intent: null });
      } catch (err) {
        if (cancelled(err) || abort.signal.aborted) return;
        // The server kept a pending upload it can still take the bytes for: a retry reuses it.
        const keep = intent !== null && canResend(err);
        patch(item.key, { status: "failed", intent: keep ? intent : null });
        toast.error(
          `${item.name}: ${err instanceof PhotoEncodeError ? err.message : errorMessage(err)}`,
        );
      } finally {
        aborts.current.delete(item.key);
        started.current.delete(item.key);
      }
    },
    [patch],
  );

  // Starts what is waiting while fewer than the limit are running.
  useEffect(() => {
    let active = items.filter(running).length;
    for (const item of items) {
      if (item.status !== "queued" || started.current.has(item.key) || active >= MAX_PARALLEL) {
        continue;
      }
      active += 1;
      started.current.add(item.key);
      void run(item);
    }
  }, [items, run]);

  const freeOf = (item: AttachmentItem) => {
    aborts.current.get(item.key)?.abort();
    if (item.attachment) dropPreview(item.attachment.id);
    else if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  };

  const add = useCallback((files: readonly File[]) => {
    if (files.length === 0) return;
    const room = Math.max(0, CHAT_FILES_PER_MESSAGE - itemsRef.current.length);
    if (files.length > room) {
      toast.error(`You can attach up to ${CHAT_FILES_PER_MESSAGE} files to a message.`);
    }
    const fresh: AttachmentItem[] = [];
    for (const file of files.slice(0, room)) {
      const refusal = pickRefusal(file);
      if (refusal) {
        toast.error(refusal);
        continue;
      }
      fresh.push({
        key: crypto.randomUUID(),
        kind: isPickedImage(file) ? "image" : "file",
        name: file.name,
        size: file.size,
        status: "queued",
        progress: 0,
        file,
        blob: null,
        previewUrl: null,
        intent: null,
        attachment: null,
      });
    }
    if (fresh.length > 0) setItems((list) => [...list, ...fresh]);
  }, []);

  const remove = useCallback((key: string) => {
    const item = itemsRef.current.find((i) => i.key === key);
    if (item) freeOf(item);
    setItems((list) => list.filter((i) => i.key !== key));
  }, []);

  const retry = useCallback(
    (key: string) => patch(key, { status: "queued", progress: 0 }),
    [patch],
  );

  /** Puts already-stored attachments back (a refused message), as many as fit. */
  const restore = useCallback((attachments: readonly ChatAttachment[]) => {
    const room = Math.max(0, CHAT_FILES_PER_MESSAGE - itemsRef.current.length);
    const back: AttachmentItem[] = attachments.slice(0, room).map((a) => ({
      key: crypto.randomUUID(),
      kind: a.kind === "image" ? "image" : "file",
      name: a.name,
      size: a.size,
      status: "done",
      progress: 1,
      file: null,
      blob: null,
      previewUrl: previewOf(a.id) ?? null,
      intent: null,
      attachment: a,
    }));
    if (back.length > 0) setItems((list) => [...list, ...back]);
  }, []);

  /** The message was sent: the picked files now belong to it. Their local copies stay for its bubble. */
  const release = useCallback(() => setItems([]), []);

  /** Aborts what is running and forgets everything (muted, or leaving). */
  const reset = useCallback(() => {
    for (const item of itemsRef.current) freeOf(item);
    setItems([]);
  }, []);

  // Leaving the room: stop what is running. Finished photos keep their copy until the room frees them.
  useEffect(() => {
    const live = aborts.current;
    return () => {
      for (const abort of live.values()) abort.abort();
      for (const item of itemsRef.current) {
        if (!item.attachment && item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
    };
  }, []);

  return {
    items,
    add,
    remove,
    retry,
    restore,
    release,
    reset,
    /** Something is still being prepared or uploaded. */
    busy: items.some(waiting),
    failed: items.some((i) => i.status === "failed"),
    /** The stored attachments, in the order they were picked. */
    ready: items.flatMap((i) => (i.attachment ? [i.attachment] : [])),
  };
}
