import { useCallback, useEffect, useRef, useState } from "react";
import type { z } from "zod";
import type { ChatAttachment, chatUploadIntent } from "../../shared/schemas/chat";
import { errorMessage } from "./api";
import { dropPreview, rememberVoice, sendChatUpload, startChatUpload, voiceOf } from "./chatFiles";
import { encodePeaks, decodePeaks } from "../../shared/voicePeaks";
import { canResend } from "./resources";
import { toast } from "./toast";
import { useVoiceRecorder } from "./useVoiceRecorder";
import { voiceExtension, voiceFileName } from "./voiceFormat";

type Intent = z.infer<typeof chatUploadIntent>;

const cancelled = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

/**
 * A voice note from the first tap to the stored upload: the recorder, then set-up and `PUT` with
 * progress. A failure keeps the recording in review. A retry reuses what the server already has: the
 * stored upload if the bytes got there, or the set-up it kept when the connection dropped, so nothing
 * is recorded or uploaded twice. `code` is the room's course code.
 */
export function useVoiceNote(code: string) {
  const recorder = useVoiceRecorder();
  const { discard: discardRecording, note, restore: restoreRecording } = recorder;
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const intent = useRef<Intent | null>(null);
  const stored = useRef<ChatAttachment | null>(null);
  const abort = useRef<AbortController | null>(null);
  const busy = useRef(false);

  /** Stops an upload in flight and forgets the set-up and the stored bytes (the note was not sent). */
  const forget = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
    if (stored.current) dropPreview(stored.current.id);
    stored.current = null;
    intent.current = null;
    busy.current = false;
    setUploading(false);
    setProgress(0);
  }, []);

  /** Throws the note away: while recording, in review, or mid-upload. */
  const discard = useCallback(
    (say?: string) => {
      forget();
      discardRecording(say);
    },
    [forget, discardRecording],
  );

  /** The note became a message: its bytes stay for the bubble, and the recorder is free again. */
  const handOff = useCallback(() => {
    stored.current = null;
    intent.current = null;
    discardRecording();
  }, [discardRecording]);

  /** Uploads the note in review. Resolves with the stored attachment, or null after a toast (it stays in review). */
  const upload = useCallback(async (): Promise<ChatAttachment | null> => {
    if (!note || busy.current) return null;
    if (stored.current) return stored.current;
    busy.current = true;
    const mine = new AbortController();
    abort.current = mine;
    setUploading(true);
    setProgress(0);
    try {
      // Await into a local: a discard while set-up is in flight clears the ref, and this attempt's
      // set-up must not be stored back for the next note.
      const made =
        intent.current ??
        (await startChatUpload(code, {
          kind: "voice",
          name: voiceFileName(note.ext),
          size: note.blob.size,
          durationMs: note.durationMs,
          ...(note.peaks ? { peaks: encodePeaks(note.peaks) } : {}),
        }));
      if (mine.signal.aborted) return null;
      intent.current = made;
      const attachment = await sendChatUpload(made, note.blob, setProgress, mine.signal);
      if (mine.signal.aborted) return null;
      stored.current = attachment;
      intent.current = null;
      rememberVoice(attachment.id, note.blob);
      return attachment;
    } catch (err) {
      if (cancelled(err) || mine.signal.aborted) return null;
      // Only a dropped connection leaves a set-up the server can still take the bytes for.
      if (!canResend(err)) intent.current = null;
      toast.error(errorMessage(err));
      return null;
    } finally {
      if (abort.current === mine) {
        abort.current = null;
        busy.current = false;
        setUploading(false);
      }
    }
  }, [code, note]);

  /**
   * Puts a refused voice note back into review, from the copy kept on this device. False when that
   * can't be done (the composer is in use, or the copy is gone).
   */
  const restore = useCallback(
    (attachment: ChatAttachment) => {
      const blob = voiceOf(attachment.id);
      const ext = voiceExtension(attachment.contentType);
      if (!blob || !ext || !attachment.durationMs) return false;
      if (
        !restoreRecording({
          blob,
          ext,
          durationMs: attachment.durationMs,
          peaks: decodePeaks(attachment.peaks),
        })
      )
        return false;
      stored.current = attachment;
      return true;
    },
    [restoreRecording],
  );

  useEffect(
    () => () => {
      abort.current?.abort();
    },
    [],
  );

  return { ...recorder, discard, handOff, upload, restore, uploading, progress };
}
