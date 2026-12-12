import { zodResolver } from "@hookform/resolvers/zod";
import { FileUpIcon, LinkIcon } from "lucide-react";
import { useState } from "react";
import { useForm, useWatch, type UseFormRegisterReturn } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioChip, RadioGroup } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { fileKeepNotice, toastPostFailure, useSubmitLink } from "@/lib/resources";
import { toastFirstFieldError } from "@/lib/formErrors";
import { toast } from "@/lib/toast";
import { driveUrl, RESOURCE_NOTE_MAX_LENGTH } from "../../../shared/schemas/resources";
import { FileUploader, type UploadState } from "./FileUploader";

export type DeliveryChoice = "link" | "file";

/**
 * How something is delivered: a Drive or Docs link, or uploaded files. Two tiles in one radio group,
 * so the choice is keyboard and screen-reader friendly. The form below shows only the chosen kind,
 * and each kind is its own form, so a stale link can never go out with files.
 */
export function DeliveryPicker({
  value,
  onChange,
  disabled,
}: {
  value: DeliveryChoice;
  onChange: (choice: DeliveryChoice) => void;
  disabled?: boolean;
}) {
  return (
    <RadioGroup
      aria-label="How to send it"
      value={value}
      onValueChange={(v) => onChange(v as DeliveryChoice)}
      className="grid-cols-2"
      disabled={disabled}
    >
      <RadioChip value="link" aria-label="Share a Drive link">
        <LinkIcon aria-hidden strokeWidth={1.75} className="size-5" />
        <span className="text-[15px] font-semibold">Share a Drive link</span>
      </RadioChip>
      <RadioChip value="file" aria-label="Upload a file">
        <FileUpIcon aria-hidden strokeWidth={1.75} className="size-5" />
        <span className="text-[15px] font-semibold">Upload a file</span>
      </RadioChip>
    </RadioGroup>
  );
}

const noteField = z
  .string()
  .trim()
  .max(RESOURCE_NOTE_MAX_LENGTH, `Keep the note under ${RESOURCE_NOTE_MAX_LENGTH} characters`);
const linkForm = z.object({ url: driveUrl, note: noteField });
const fileForm = z.object({ note: noteField });

/** The shared note field, with its counter. */
export function NoteField({
  id,
  registered,
  value,
  invalid,
  error,
}: {
  id: string;
  registered: UseFormRegisterReturn<"note">;
  value: string;
  invalid: boolean;
  error: { message?: string } | undefined;
}) {
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={id}>Note (optional)</FieldLabel>
      <Textarea
        id={id}
        placeholder="What is in it, for example Midterm notes, Spring 2026"
        aria-invalid={invalid}
        {...registered}
      />
      <FieldDescription className="tabular-nums">
        {value.length} / {RESOURCE_NOTE_MAX_LENGTH}
      </FieldDescription>
      <FieldError errors={[error]} />
    </Field>
  );
}

/**
 * Answers someone's request with a Google Drive or Docs link, or with uploaded files, plus an optional
 * note. Only the student who asked can open the link or download the files, with the sender's username.
 */
export function SubmitForm({ requestId }: { requestId: number }) {
  const [choice, setChoice] = useState<DeliveryChoice>("link");
  return (
    <div className="grid gap-5">
      <DeliveryPicker value={choice} onChange={setChoice} />
      {choice === "link" ? (
        <LinkSubmit requestId={requestId} />
      ) : (
        // Keyed so switching away and back starts with a clean list.
        <FileSubmit key="file" requestId={requestId} />
      )}
    </div>
  );
}

function sentToast(status: string, what: "link" | "files") {
  toast.success(
    status === "pending_review"
      ? `${what === "link" ? "Link" : "Files"} saved. They go to the student once a moderator approves them.`
      : what === "link"
        ? "Link sent. You'll get a notification if it is accepted."
        : "Files sent. You'll get a notification when they're received.",
  );
}

function LinkSubmit({ requestId }: { requestId: number }) {
  const send = useSubmitLink(requestId);
  const form = useForm({ resolver: zodResolver(linkForm), defaultValues: { url: "", note: "" } });
  const { errors } = form.formState;
  const note = useWatch({ control: form.control, name: "note" }) ?? "";

  const submit = form.handleSubmit((values) => {
    send.mutate(
      { kind: "link", url: values.url, note: values.note },
      {
        onSuccess: (link) => {
          sentToast(link.status, "link");
          form.reset();
        },
        onError: toastPostFailure,
      },
    );
  }, toastFirstFieldError);

  return (
    <form onSubmit={submit} noValidate>
      <FieldGroup>
        <Field data-invalid={Boolean(errors.url)}>
          <FieldLabel htmlFor="link-url">Link</FieldLabel>
          <Input
            id="link-url"
            type="url"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="https://drive.google.com/..."
            aria-invalid={Boolean(errors.url)}
            {...form.register("url")}
          />
          <FieldDescription>
            A Google Drive or Google Docs link. Set it so anyone with the link can open it: UniLink
            can't check that for you.
          </FieldDescription>
          <FieldError errors={[errors.url]} />
        </Field>
        <NoteField
          id="link-note"
          registered={form.register("note")}
          value={note}
          invalid={Boolean(errors.note)}
          error={errors.note}
        />
        <Button type="submit" loading={send.isPending}>
          Send link
        </Button>
      </FieldGroup>
    </form>
  );
}

function FileSubmit({ requestId }: { requestId: number }) {
  const send = useSubmitLink(requestId);
  const [upload, setUpload] = useState<UploadState>({ fileIds: [], busy: false, failed: false });
  const [round, setRound] = useState(0);
  const form = useForm({ resolver: zodResolver(fileForm), defaultValues: { note: "" } });
  const { errors } = form.formState;
  const note = useWatch({ control: form.control, name: "note" }) ?? "";

  const submit = form.handleSubmit((values) => {
    if (upload.busy) {
      toast.error("Wait for the files to finish uploading.");
      return;
    }
    if (upload.failed) {
      toast.error("A file didn't upload. Retry it or remove it.");
      return;
    }
    if (upload.fileIds.length === 0) {
      toast.error("Add a file first.");
      return;
    }
    // The file bytes are uploaded first; this call then attaches the verified upload IDs to this
    // request and starts the same moderation/notification lifecycle as a link response.
    send.mutate(
      { kind: "file", fileIds: upload.fileIds, note: values.note },
      {
        onSuccess: (sent) => {
          sentToast(sent.status, "files");
          form.reset();
          // A fresh uploader: the sent files are attached now and can't be sent again.
          setRound((r) => r + 1);
        },
        onError: toastPostFailure,
      },
    );
  }, toastFirstFieldError);

  return (
    <form onSubmit={submit} noValidate>
      <FieldGroup>
        <Field>
          <FieldLabel>Files</FieldLabel>
          <FileUploader
            key={round}
            target={{ purpose: "submission", requestId }}
            onChange={setUpload}
            disabled={send.isPending}
          />
          <FieldDescription>{fileKeepNotice()}</FieldDescription>
        </Field>
        <NoteField
          id="file-note"
          registered={form.register("note")}
          value={note}
          invalid={Boolean(errors.note)}
          error={errors.note}
        />
        <Button type="submit" loading={send.isPending} disabled={upload.busy}>
          Send files
        </Button>
      </FieldGroup>
    </form>
  );
}
