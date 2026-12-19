import {
  DownloadIcon,
  FileIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  FilmIcon,
  ImageOffIcon,
  PresentationIcon,
} from "lucide-react";
import { useRef, useState, type CSSProperties } from "react";
import { VoicePlayer } from "@/components/chat/VoicePlayer";
import { Lightbox } from "@/components/post/PhotoGallery";
import { Button } from "@/components/ui/button";
import { focusRing } from "@/components/ui/focus";
import { errorMessage } from "@/lib/api";
import { downloadChatFile, photoBoxRatio, photoSrc } from "@/lib/chatFiles";
import { toast } from "@/lib/toast";
import { cn } from "cn";
import { extensionOf, fileSizeWords, resourceFileType } from "../../../shared/resourceFiles";
import type { ChatAttachment } from "../../../shared/schemas/chat";

/** One column of attachments is this wide at most; a narrower bubble shrinks it. */
const COLUMN = "w-64 max-w-full";

/** A photo that fades in over a box that already has its shape; a quiet note if it never loads. */
function PhotoTile({
  attachment,
  alt,
  className,
  style,
  tileRef,
  onOpen,
}: {
  attachment: ChatAttachment;
  alt: string;
  className?: string;
  style?: CSSProperties;
  tileRef: (el: HTMLButtonElement | null) => void;
  onOpen: () => void;
}) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  if (state === "failed") {
    return (
      <div
        role="img"
        aria-label="Photo unavailable"
        style={style}
        className={cn(
          "flex flex-col items-center justify-center gap-1 overflow-hidden rounded-control bg-tint text-[13px] leading-[1.3] text-faint",
          className,
        )}
      >
        <ImageOffIcon aria-hidden="true" strokeWidth={1.75} className="size-5" />
        Photo unavailable
      </div>
    );
  }
  return (
    <button
      ref={tileRef}
      type="button"
      aria-haspopup="dialog"
      onClick={onOpen}
      style={style}
      className={cn(
        "relative block cursor-zoom-in overflow-hidden rounded-control bg-tint",
        focusRing,
        className,
      )}
    >
      <img
        ref={(el) => {
          // A cached photo can finish before React attaches `onLoad`.
          if (el?.complete && el.naturalWidth > 0) setState("ready");
        }}
        src={photoSrc(attachment.id)}
        width={attachment.width ?? undefined}
        height={attachment.height ?? undefined}
        alt={alt}
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={() => setState("ready")}
        onError={() => setState("failed")}
        className={cn(
          "size-full object-cover transition-opacity duration-200 ease-ui-out select-none motion-reduce:transition-none",
          state === "ready" ? "opacity-100" : "opacity-0",
        )}
      />
    </button>
  );
}

/** The photos of a message: one box in its own shape, or a tidy two-column grid for two to five. */
function Photos({ photos, author }: { photos: ChatAttachment[]; author: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const tiles = useRef<(HTMLButtonElement | null)[]>([]);
  const alt = `Photo from ${author}`;
  const lone = photos.length === 1;
  return (
    <>
      <div className={cn(COLUMN, lone ? null : "grid grid-cols-2 gap-1")}>
        {photos.map((photo, i) => {
          const odd = !lone && photos.length % 2 === 1 && i === photos.length - 1;
          return (
            <PhotoTile
              key={photo.id}
              attachment={photo}
              alt={alt}
              tileRef={(el) => {
                tiles.current[i] = el;
              }}
              onOpen={() => setOpen(i)}
              className={lone ? "w-full" : odd ? "col-span-2 aspect-[2/1]" : "aspect-square"}
              style={
                lone
                  ? { aspectRatio: photoBoxRatio(photo.width ?? 1, photo.height ?? 1) }
                  : undefined
              }
            />
          );
        })}
      </div>
      <Lightbox
        open={open !== null}
        onClose={() => setOpen(null)}
        returnFocus={(at) => tiles.current[at] ?? null}
        photos={photos.map((p) => ({
          key: `chat-${p.id}`,
          width: p.width ?? 1,
          height: p.height ?? 1,
          src: photoSrc(p.id),
        }))}
        start={open ?? 0}
        label={alt}
      />
    </>
  );
}

const ICON_CLASS = "size-5 shrink-0 text-soft";

/** The icon of a file's type: a document, slides, a sheet, a video, or a plain file. */
function FileTypeIcon({ file }: { file: ChatAttachment }) {
  const props = { "aria-hidden": true, strokeWidth: 1.75, className: ICON_CLASS } as const;
  switch (resourceFileType(file.name)?.kind) {
    case "pdf":
    case "document":
      return <FileTextIcon {...props} />;
    case "slides":
      return <PresentationIcon {...props} />;
    case "sheet":
      return <FileSpreadsheetIcon {...props} />;
    case "video":
      return <FilmIcon {...props} />;
    default:
      return <FileIcon {...props} />;
  }
}

/** One file as a row: its type, name, size and a Download button. A failed download is a toast. */
function FileRow({ file, canDownload }: { file: ChatAttachment; canDownload: boolean }) {
  const [saving, setSaving] = useState(false);
  const ext = extensionOf(file.name).toUpperCase();
  return (
    <li className="flex min-h-14 items-center gap-3 border-t border-line first:border-t-0">
      <FileTypeIcon file={file} />
      <span className="grid min-w-0 flex-1 gap-0.5 py-1.5">
        <span className="truncate text-[15px] leading-[1.3] font-medium">{file.name}</span>
        <span className="truncate text-[13px] leading-[1.3] text-soft tabular-nums">
          {ext ? `${ext} · ` : ""}
          {fileSizeWords(file.size)}
        </span>
      </span>
      {canDownload ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Download ${file.name}`}
          loading={saving}
          onClick={() => {
            setSaving(true);
            downloadChatFile(file)
              .catch((err: unknown) => toast.error(errorMessage(err)))
              .finally(() => setSaving(false));
          }}
        >
          <DownloadIcon aria-hidden="true" strokeWidth={1.75} />
        </Button>
      ) : (
        <span aria-hidden="true" className="size-11 shrink-0" />
      )}
    </li>
  );
}

/**
 * What a message carries besides its text: photos (opening full screen on a tap), voice notes with
 * their player, and then files as rows with a Download button. Used in the room's bubbles and in the
 * mod queue and reports. Photos reserve their shape from the stored size, so nothing moves as
 * they load. `canDownload` is false for a message still being sent, whose files have no address yet.
 */
export function MessageAttachments({
  attachments,
  author,
  canDownload = true,
}: {
  attachments: readonly ChatAttachment[];
  /** The username the photos are described as coming from. */
  author: string;
  canDownload?: boolean;
}) {
  const photos = attachments.filter((a) => a.kind === "image");
  const voices = attachments.filter((a) => a.kind === "voice");
  const files = attachments.filter((a) => a.kind === "file");
  if (photos.length === 0 && voices.length === 0 && files.length === 0) return null;
  return (
    <div className="grid justify-items-start gap-1.5">
      {photos.length > 0 ? <Photos photos={photos} author={author} /> : null}
      {voices.map((v) => (
        <div key={v.id} className={COLUMN}>
          <VoicePlayer durationMs={v.durationMs ?? 0} file={v} />
        </div>
      ))}
      {files.length > 0 ? (
        <ul aria-label="Files" className={COLUMN}>
          {files.map((f) => (
            <FileRow key={f.id} file={f} canDownload={canDownload} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
