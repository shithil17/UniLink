import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { LockKeyholeIcon, PlusIcon, SearchIcon, UsersIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { FileUploader, type UploadState } from "@/components/resources/FileUploader";
import { DeliveryPicker, NoteField, type DeliveryChoice } from "@/components/resources/SubmitForm";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioChip, RadioGroup } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, errorMessage } from "@/lib/api";
import { toastFirstFieldError } from "@/lib/formErrors";
import { meQuery } from "@/lib/queries";
import {
  batchLabel,
  batchSummaryQuery,
  batchYears,
  fileKeepNotice,
  recipientPreviewQuery,
  shareConfirm,
  studentSearchQuery,
  toastPostFailure,
  useCreateShare,
} from "@/lib/resources";
import { toast } from "@/lib/toast";
import { useConfirm } from "@/lib/useConfirm";
import { useDebouncedValue } from "@/lib/useDebouncedValue";
import {
  driveUrl,
  RESOURCE_NOTE_MAX_LENGTH,
  RESOURCE_SHARE_RECIPIENTS_MAX,
  RESOURCE_STUDENT_SEARCH_MIN_LENGTH,
} from "../../shared/schemas/resources";

export const Route = createFileRoute("/resources/share")({
  beforeLoad: async ({ context }) => {
    if (!(await context.queryClient.ensureQueryData(meQuery).catch(() => null))) {
      throw redirect({ to: "/login" });
    }
  },
  component: ShareScreen,
});

// This page has two independent decisions: what to send (link or uploaded files) and who should get
// it (usernames and/or an admission-year cohort). The preview count is server-computed, then included
// in the final send so the API can catch membership changes before anyone receives the material.
const panel = "rounded-panel bg-surface p-4 md:rounded-[24px] md:p-5";

const noteField = z
  .string()
  .trim()
  .max(RESOURCE_NOTE_MAX_LENGTH, `Keep the note under ${RESOURCE_NOTE_MAX_LENGTH} characters`);
const shareForm = z.object({ url: z.string(), note: noteField });

function ShareScreen() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const create = useCreateShare();
  const { ask, element } = useConfirm();
  const [choice, setChoice] = useState<DeliveryChoice>("link");
  const [upload, setUpload] = useState<UploadState>({ fileIds: [], busy: false, failed: false });
  const [usernames, setUsernames] = useState<string[]>([]);
  const [batch, setBatch] = useState<number | null>(null);
  // One key per send, kept across retries so a send that timed out is never made twice.
  const [clientKey, setClientKey] = useState(() => crypto.randomUUID());

  const form = useForm({ resolver: zodResolver(shareForm), defaultValues: { url: "", note: "" } });
  const { errors } = form.formState;
  const note = useWatch({ control: form.control, name: "note" }) ?? "";

  const selection = { usernames, ...(batch === null ? {} : { batchYear: batch }) };
  const preview = useQuery(recipientPreviewQuery(selection));
  const picked = usernames.length > 0 || batch !== null;
  const count = picked ? (preview.data?.count ?? null) : 0;

  const submit = form.handleSubmit((values) => {
    // Build one delivery variant so a request cannot accidentally contain both a stale Drive URL and
    // a set of files. File IDs are temporary upload records that the server attaches on successful send.
    let delivery: { kind: "link"; url: string } | { kind: "file"; fileIds: number[] };
    if (choice === "link") {
      const url = driveUrl.safeParse(values.url);
      if (!url.success) {
        form.setError("url", { message: url.error.issues[0]?.message });
        toast.error(url.error.issues[0]?.message ?? "Check the link");
        form.setFocus("url");
        return;
      }
      delivery = { kind: "link", url: url.data };
    } else {
      if (upload.busy) return void toast.error("Wait for the files to finish uploading.");
      if (upload.failed) return void toast.error("A file didn't upload. Retry it or remove it.");
      if (upload.fileIds.length === 0) return void toast.error("Add a file first.");
      delivery = { kind: "file", fileIds: upload.fileIds };
    }
    if (!picked) return void toast.error("Pick at least one student.");
    if (preview.isFetching || count === null) {
      return void toast.error("Checking who it goes to. Try again in a moment.");
    }
    if ((preview.data?.unavailable.length ?? 0) > 0) {
      return void toast.error("Remove the students who can't receive shares first.");
    }
    if (count === 0) return void toast.error("Nobody in that selection can receive it.");
    if (count > RESOURCE_SHARE_RECIPIENTS_MAX) {
      return void toast.error(
        `A share can go to at most ${RESOURCE_SHARE_RECIPIENTS_MAX} students.`,
      );
    }
    const what =
      delivery.kind === "link"
        ? "A Drive link"
        : `${delivery.fileIds.length} file${delivery.fileIds.length === 1 ? "" : "s"}`;
    ask(
      // A confirmation is important here because one action can create many private inbox items.
      shareConfirm(count, what, async () => {
        try {
          const share = await create.mutateAsync({
            recipients: { ...selection, expectedCount: count },
            delivery,
            note: values.note,
            clientKey,
          });
          setClientKey(crypto.randomUUID());
          toast.success(
            share.status === "pending_review"
              ? "Saved. It goes out once a moderator approves it."
              : `Sent to ${count} student${count === 1 ? "" : "s"}.`,
          );
          void navigate({
            to: "/resources/shares/$shareId",
            params: { shareId: String(share.id) },
          });
        } catch (err) {
          if (err instanceof ApiError && err.code === "recipients_changed") {
            // Nothing was sent, so a new key is fine; the preview shows the new count.
            setClientKey(crypto.randomUUID());
            void queryClient.invalidateQueries({ queryKey: ["resources", "preview"] });
          }
          if (err instanceof ApiError && err.status === 429) toastPostFailure(err);
          throw err;
        }
      }),
    );
  }, toastFirstFieldError);

  return (
    <div className="max-w-2xl space-y-5">
      <header>
        <h1 className="text-[28px] leading-[1.15] font-bold tracking-[-0.01em] text-ink md:text-[32px]">
          Share materials
        </h1>
        <p className="mt-1 text-soft">Send a Drive link or files straight to classmates.</p>
      </header>
      <p className="flex items-start gap-2 text-[13px] leading-[1.4] text-soft">
        <LockKeyholeIcon
          aria-hidden
          strokeWidth={1.75}
          className="mt-px size-[18px] shrink-0 text-faint"
        />
        Each student gets it in their inbox with your username. Nobody sees who else got it.
      </p>

      <form onSubmit={submit} noValidate className="space-y-5">
        <section aria-labelledby="what-title" className={panel}>
          <h2 id="what-title" className="pb-3 text-lg leading-[1.3] font-semibold text-ink">
            What
          </h2>
          <FieldGroup>
            <DeliveryPicker value={choice} onChange={setChoice} disabled={create.isPending} />
            {choice === "link" ? (
              <Field data-invalid={Boolean(errors.url)}>
                <FieldLabel htmlFor="share-url">Link</FieldLabel>
                <Input
                  id="share-url"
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
                  A Google Drive or Google Docs link. Set it so anyone with the link can open it.
                </FieldDescription>
                <FieldError errors={[errors.url]} />
              </Field>
            ) : (
              <Field>
                <FieldLabel>Files</FieldLabel>
                <FileUploader
                  target={{ purpose: "share" }}
                  onChange={setUpload}
                  disabled={create.isPending}
                />
                <FieldDescription>{fileKeepNotice()}</FieldDescription>
              </Field>
            )}
            <NoteField
              id="share-note"
              registered={form.register("note")}
              value={note}
              invalid={Boolean(errors.note)}
              error={errors.note}
            />
          </FieldGroup>
        </section>

        <section aria-labelledby="who-title" className={panel}>
          <h2 id="who-title" className="pb-3 text-lg leading-[1.3] font-semibold text-ink">
            Who
          </h2>
          <div className="grid gap-5">
            <StudentSearch
              chosen={usernames}
              onAdd={(u) => {
                if (usernames.length >= RESOURCE_SHARE_RECIPIENTS_MAX) {
                  toast.error(
                    `A share can go to at most ${RESOURCE_SHARE_RECIPIENTS_MAX} students.`,
                  );
                  return;
                }
                setUsernames((list) => (list.includes(u) ? list : [...list, u]));
              }}
            />
            <ChosenStudents
              usernames={usernames}
              unavailable={preview.data?.unavailable ?? []}
              onRemove={(u) => setUsernames((list) => list.filter((x) => x !== u))}
            />
            <BatchPicker value={batch} onChange={setBatch} />
          </div>
        </section>

        <div className="grid gap-3">
          <p
            aria-live="polite"
            className="flex min-h-[1.5em] items-center gap-2 text-[15px] text-ink tabular-nums"
          >
            <UsersIcon aria-hidden strokeWidth={1.75} className="size-5 text-faint" />
            {!picked ? (
              "Pick students or a batch"
            ) : count === null ? (
              <Skeleton className="h-4 w-40" />
            ) : (
              `Sends to ${count} student${count === 1 ? "" : "s"}`
            )}
          </p>
          <Button type="submit" loading={create.isPending} disabled={upload.busy}>
            Review and send
          </Button>
        </div>
      </form>
      {element}
    </div>
  );
}

/** Finds students by the start of their username. Shows usernames only. */
function StudentSearch({ chosen, onAdd }: { chosen: string[]; onAdd: (username: string) => void }) {
  const [text, setText] = useState("");
  const q = useDebouncedValue(text.trim().toLowerCase());
  const ready = q.length >= RESOURCE_STUDENT_SEARCH_MIN_LENGTH;
  const results = useQuery({ ...studentSearchQuery(q), enabled: ready });
  const items = ready ? (results.data?.items ?? []) : [];

  return (
    <Field>
      <FieldLabel htmlFor="student-search">Find students</FieldLabel>
      <div className="relative">
        <SearchIcon
          aria-hidden
          strokeWidth={1.75}
          className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-faint"
        />
        <Input
          id="student-search"
          type="search"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="Username"
          className="pl-11"
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={20}
        />
      </div>
      <FieldDescription aria-live="polite" className="min-h-[1.4em]">
        {!ready
          ? `Type at least ${RESOURCE_STUDENT_SEARCH_MIN_LENGTH} letters of a username.`
          : results.isError
            ? errorMessage(results.error)
            : results.isPending
              ? "Searching…"
              : items.length === 0
                ? "No students found."
                : `${items.length} found`}
      </FieldDescription>
      {items.length > 0 ? (
        <ul
          aria-label="Search results"
          aria-busy={results.isFetching}
          className="overflow-hidden rounded-row bg-app"
        >
          {items.map(({ username }) => {
            const added = chosen.includes(username);
            return (
              <li
                key={username}
                className="flex min-h-[52px] items-center justify-between gap-3 border-t border-line px-3 first:border-t-0"
              >
                <span className="truncate text-[15px] text-ink">{username}</span>
                <Button
                  type="button"
                  size="sm"
                  variant={added ? "ghost" : "secondary"}
                  disabled={added}
                  aria-label={added ? `${username} added` : `Add ${username}`}
                  onClick={() => onAdd(username)}
                >
                  {added ? (
                    "Added"
                  ) : (
                    <>
                      <PlusIcon aria-hidden strokeWidth={1.75} />
                      Add
                    </>
                  )}
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Field>
  );
}

/** The students picked by name, each removable, with any that can't receive shares marked. */
function ChosenStudents({
  usernames,
  unavailable,
  onRemove,
}: {
  usernames: string[];
  unavailable: string[];
  onRemove: (username: string) => void;
}) {
  return (
    <div className="grid gap-2">
      <p className="text-[13px] font-medium text-ink tabular-nums">
        Picked by name: {usernames.length}
      </p>
      {usernames.length === 0 ? (
        <p className="text-[13px] leading-[1.4] text-soft">Nobody yet.</p>
      ) : (
        <ul aria-label="Picked students" className="flex flex-wrap gap-2">
          {usernames.map((u) => {
            const gone = unavailable.includes(u);
            return (
              <li key={u}>
                <span className="inline-flex min-h-10 items-center gap-1 rounded-full bg-brand-soft pr-1 pl-4 text-sm font-medium text-brand-ink">
                  {u}
                  {gone ? (
                    <Badge variant="outline" className="ml-1">
                      Can't receive
                    </Badge>
                  ) : null}
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Remove ${u}`}
                    onClick={() => onRemove(u)}
                  >
                    <XIcon aria-hidden strokeWidth={1.75} />
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * A whole batch: everyone admitted in one year (the two digits a student ID starts with). The server
 * resolves it, so the sender sees a count, never the members.
 */
function BatchPicker({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (year: number | null) => void;
}) {
  const years = batchYears();
  const summary = useQuery({ ...batchSummaryQuery(value ?? 0), enabled: value !== null });
  return (
    <div className="grid gap-2">
      <p id="batch-label" className="text-[13px] font-medium text-ink">
        Batch (optional)
      </p>
      <RadioGroup
        aria-labelledby="batch-label"
        value={value === null ? "none" : String(value)}
        onValueChange={(v) => onChange(v === "none" ? null : Number(v))}
        className="grid-cols-3 sm:grid-cols-5"
      >
        <RadioChip value="none" aria-label="No batch">
          <span className="text-sm font-semibold">None</span>
        </RadioChip>
        {years.map((y) => (
          <RadioChip key={y} value={String(y)} aria-label={batchLabel(y)}>
            <span className="text-sm font-semibold tabular-nums">
              20{String(y).padStart(2, "0")}
            </span>
          </RadioChip>
        ))}
      </RadioGroup>
      <p
        aria-live="polite"
        className="min-h-[1.4em] text-[13px] leading-[1.4] text-soft tabular-nums"
      >
        {value === null
          ? "Pick a year to send to everyone admitted that year."
          : summary.data && summary.data.year === value
            ? `${batchLabel(value)}: ${summary.data.count} student${summary.data.count === 1 ? "" : "s"} on UniLink${summary.data.count > RESOURCE_SHARE_RECIPIENTS_MAX ? `, more than the ${RESOURCE_SHARE_RECIPIENTS_MAX} a share can reach` : ""}.`
            : "Counting…"}
      </p>
    </div>
  );
}
