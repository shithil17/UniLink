import { ArrowLeftIcon, ImagePlusIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { encodePhoto, PhotoEncodeError } from "@/lib/imageEncode";
import type { FormPhoto } from "@/lib/photoForm";
import { toast } from "@/lib/toast";
import { PHOTOS_MAX } from "../../../shared/photos";

/**
 * Add, remove and reorder the photos of a post form. The first photo is the cover. `value` holds the
 * kept photos (with their `key`) and the new ones (with their encoded `blob`); the parent sends them
 * with `photoFormData()`. Each pick is resized and encoded to WebP in the browser first, and a photo
 * that cannot be used is a toast. The count line and the three tiles are always rendered, so adding
 * or removing a photo never moves the form.
 *
 * Put any note for the post type (the "cover the ID or card number" reminder) in `children`, above
 * the tiles.
 */
export function PhotoPicker({
  value,
  onChange,
  disabled = false,
  children,
}: {
  value: FormPhoto[];
  onChange: (next: FormPhoto[]) => void;
  disabled?: boolean;
  children?: React.ReactNode;
}) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  });

  // Preview URLs of new photos are released when the form goes away.
  useEffect(
    () => () => {
      for (const p of latest.current) if (p.blob) URL.revokeObjectURL(p.src);
    },
    [],
  );

  async function add(files: FileList | null) {
    if (!files || files.length === 0) return;
    const room = PHOTOS_MAX - value.length;
    if (files.length > room) toast.error(`You can add up to ${PHOTOS_MAX} photos.`);
    setBusy(true);
    const added: FormPhoto[] = [];
    try {
      for (const file of Array.from(files).slice(0, Math.max(0, room))) {
        try {
          const { blob } = await encodePhoto(file);
          added.push({ id: crypto.randomUUID(), src: URL.createObjectURL(blob), blob });
        } catch (err) {
          toast.error(
            err instanceof PhotoEncodeError ? err.message : "That photo couldn't be prepared.",
          );
        }
      }
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
    if (added.length > 0) onChange([...latest.current, ...added].slice(0, PHOTOS_MAX));
  }

  function remove(index: number) {
    const gone = value[index];
    if (gone.blob) URL.revokeObjectURL(gone.src);
    onChange(value.filter((_, i) => i !== index));
  }

  function moveEarlier(index: number) {
    const next = [...value];
    [next[index - 1], next[index]] = [next[index], next[index - 1]];
    onChange(next);
  }

  const full = value.length >= PHOTOS_MAX;
  const slots = Array.from({ length: PHOTOS_MAX }, (_, i) => value.at(i));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={inputId} className="text-[13px] leading-[1.3] font-medium text-ink">
          Photos
        </label>
        <span className="text-[13px] leading-[1.3] text-faint tabular-nums" aria-live="polite">
          {value.length} of {PHOTOS_MAX}
        </span>
      </div>
      {children}
      <ul className="grid grid-cols-3 gap-3">
        {slots.map((photo, index) => (
          <li key={photo?.id ?? `empty-${index}`} className="flex min-w-0 flex-col gap-1">
            {photo ? (
              <div className="relative aspect-square overflow-hidden rounded-row bg-tint">
                <img
                  src={photo.src}
                  alt={`Photo ${index + 1}${index === 0 ? ", the cover" : ""}`}
                  className="size-full object-cover"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  className="absolute top-1 right-1"
                  disabled={disabled}
                  aria-label={`Remove photo ${index + 1}`}
                  onClick={() => remove(index)}
                >
                  <XIcon aria-hidden strokeWidth={1.75} />
                </Button>
              </div>
            ) : index === value.length ? (
              <Button
                type="button"
                variant="secondary"
                className="aspect-square h-auto w-full flex-col rounded-row"
                disabled={disabled || busy || full}
                loading={busy}
                onClick={() => input.current?.click()}
              >
                <ImagePlusIcon aria-hidden strokeWidth={1.75} />
                Add
              </Button>
            ) : (
              <div aria-hidden className="aspect-square rounded-row bg-tint" />
            )}
            {photo && index > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full"
                disabled={disabled}
                onClick={() => moveEarlier(index)}
              >
                <ArrowLeftIcon aria-hidden strokeWidth={1.75} />
                Earlier
              </Button>
            ) : (
              <span className="flex min-h-11 items-center justify-center text-[13px] text-faint">
                {photo ? "Cover" : ""}
              </span>
            )}
          </li>
        ))}
      </ul>
      <input
        ref={input}
        id={inputId}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        tabIndex={-1}
        disabled={disabled || busy || full}
        onChange={(e) => void add(e.target.files)}
      />
    </div>
  );
}
