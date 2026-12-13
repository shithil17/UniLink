import { FileIcon, PaperclipIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api";
import {
  canResend,
  fileRefusal,
  fileRulesLine,
  sendUpload,
  startUpload,
  type UploadTarget,
} from "@/lib/resources";
import { toast } from "@/lib/toast";
import { fileSizeWords, RESOURCE_FILE_ACCEPT } from "../../../shared/resourceFiles";
import { RESOURCE_FILES_PER_DELIVERY, type UploadIntent } from "../../../shared/schemas/resources";

type Item = {
  key: string;
  file: File;
  intent: UploadIntent | null;
  progress: number;
  status: "uploading" | "done" | "failed";
  fileId: number | null;
  /** The server kept the upload, so a retry resends the bytes to the same intent. */
  resendable: boolean;
};

// The upload widget owns only temporary browser state: the selected File, progress, and server upload
// intent. Its parent receives verified D1 file ids only after the Worker has stored and inspected the
// bytes; the parent then includes those ids in the request response or direct-share mutation.
export type UploadState = { fileIds: number[]; busy: boolean; failed: boolean };

const statusLine = (item: Item) =>
  item.status === "done"
    ? "Uploaded"
    : item.status === "failed"
      ? "Didn't upload"
      : `Uploading ${Math.round(item.progress * 100)}%`;

/**
 * Picks and uploads files for a delivery, one row each with progress, Retry after a failure and
 * Remove (Cancel while it is still uploading). A file only counts once the server has stored and
 * checked it; `onChange` reports those ids and whether anything is still running or failed, so the
 * form can wait. The browser refuses an unsupported or oversized file before uploading it, and the
 * server checks it again. Rows keep their height while their status changes.
 */
export function FileUploader({
  target,
  onChange,
  disabled = false,
}: {
  target: UploadTarget;
  onChange: (state: UploadState) => void;
  disabled?: boolean;
}) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const aborts = useRef(new Map<string, AbortController>());

  // `onChange` should be stable (a state setter), so this runs when the list changes.
  useEffect(() => {
    onChange({
      fileIds: items.flatMap((i) => (i.fileId === null ? [] : [i.fileId])),
      busy: items.some((i) => i.status === "uploading"),
      failed: items.some((i) => i.status === "failed"),
    });
  }, [items, onChange]);

  // Abort anything still running if the form goes away.
  useEffect(() => {
    const running = aborts.current;
    return () => {
      for (const a of running.values()) a.abort();
    };
  }, []);

  const patch = (key: string, change: Partial<Item>) =>
    setItems((list) => list.map((i) => (i.key === key ? { ...i, ...change } : i)));

  const upload = async (item: Item) => {
    // Keep retries tied to one server intent where possible. If a response was lost after R2 stored
    // the bytes, the server can return the same completed upload instead of creating a duplicate.
    const abort = new AbortController();
    aborts.current.set(item.key, abort);
    patch(item.key, { status: "uploading", progress: 0 });
    let intent = item.resendable ? item.intent : null;
    try {
      intent ??= await startUpload(item.file, target);
      patch(item.key, { intent });
      const stored = await sendUpload(
        intent,
        item.file,
        (progress) => patch(item.key, { progress }),
        abort.signal,
      );
      patch(item.key, { status: "done", progress: 1, fileId: stored.id, resendable: false });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      patch(item.key, { status: "failed", resendable: intent !== null && canResend(err) });
      toast.error(`${item.file.name}: ${errorMessage(err)}`);
    } finally {
      aborts.current.delete(item.key);
    }
  };

  const add = (files: FileList | null) => {
    // Client-side checks are a convenience only; the Worker repeats them before storage and before
    // attaching a file to a delivery. The delivery cap also mirrors the contract the server enforces.
    if (!files) return;
    const room = RESOURCE_FILES_PER_DELIVERY - items.length;
    const picked = [...files];
    if (picked.length > room) {
      toast.error(`Send at most ${RESOURCE_FILES_PER_DELIVERY} files at once.`);
    }
    const fresh: Item[] = [];
    for (const file of picked.slice(0, Math.max(0, room))) {
      const refusal = fileRefusal(file);
      if (refusal) {
        toast.error(refusal);
        continue;
      }
      fresh.push({
        key: crypto.randomUUID(),
        file,
        intent: null,
        progress: 0,
        status: "uploading",
        fileId: null,
        resendable: false,
      });
    }
    setItems((list) => [...list, ...fresh]);
    for (const item of fresh) void upload(item);
  };

  const remove = (item: Item) => {
    aborts.current.get(item.key)?.abort();
    setItems((list) => list.filter((i) => i.key !== item.key));
  };

  return (
    <div className="grid gap-3">
      <input
        ref={input}
        id={inputId}
        type="file"
        multiple
        accept={RESOURCE_FILE_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          add(e.currentTarget.files);
          e.currentTarget.value = "";
        }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={disabled || items.length >= RESOURCE_FILES_PER_DELIVERY}
          onClick={() => input.current?.click()}
        >
          <PaperclipIcon aria-hidden strokeWidth={1.75} />
          Add files
        </Button>
        <span className="text-[13px] leading-[1.4] text-soft tabular-nums">
          {items.length} / {RESOURCE_FILES_PER_DELIVERY} files
        </span>
      </div>
      <p className="text-[13px] leading-[1.4] text-soft">{fileRulesLine()}</p>
      {items.length > 0 ? (
        <ul aria-label="Files to send" className="overflow-hidden rounded-row bg-app">
          {items.map((item) => (
            <li
              key={item.key}
              className="grid min-h-[60px] grid-cols-[auto_1fr_auto] items-center gap-3 border-t border-line px-3 py-2.5 first:border-t-0"
            >
              <FileIcon aria-hidden strokeWidth={1.75} className="size-5 text-faint" />
              <span className="grid min-w-0 gap-1">
                <span className="truncate text-[15px] font-medium text-ink">{item.file.name}</span>
                <span className="text-[13px] leading-[1.3] text-soft tabular-nums">
                  {fileSizeWords(item.file.size)} ·{" "}
                  <span aria-live="polite">{statusLine(item)}</span>
                </span>
                <span
                  role="progressbar"
                  aria-label={`${item.file.name} upload`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(item.progress * 100)}
                  className="h-1 overflow-hidden rounded-full bg-track"
                >
                  <span
                    className="block h-full origin-left bg-brand transition-transform duration-200"
                    style={{
                      transform: `scaleX(${item.status === "failed" ? 0 : item.progress})`,
                    }}
                  />
                </span>
              </span>
              <span className="flex items-center gap-1">
                {item.status === "failed" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`Retry ${item.file.name}`}
                    onClick={() => void upload(item)}
                  >
                    <RotateCcwIcon aria-hidden strokeWidth={1.75} />
                    Retry
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={
                    item.status === "uploading"
                      ? `Cancel ${item.file.name}`
                      : `Remove ${item.file.name}`
                  }
                  onClick={() => remove(item)}
                >
                  <XIcon aria-hidden strokeWidth={1.75} />
                </Button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
