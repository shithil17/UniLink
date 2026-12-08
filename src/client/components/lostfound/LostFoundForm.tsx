import { zodResolver } from "@hookform/resolvers/zod";
import { InfoIcon } from "lucide-react";
import { useState } from "react";
import { Controller, FormProvider, useForm, useWatch, type Resolver } from "react-hook-form";
import { OptionSelect } from "@/components/courses/OptionSelect";
import { ContactInput } from "@/components/post/ContactInput";
import { PhotoPicker } from "@/components/post/PhotoPicker";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { DateField } from "@/components/ui/date-field";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioChip, RadioGroup } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { toastFirstFieldError } from "@/lib/formErrors";
import {
  CATEGORY_OPTIONS,
  COVER_NUMBER_NOTE,
  ID_WARNING,
  LOST_PROPERTY_NOTE,
  needsCoverNote,
  oldestDay,
  PHOTO_NOTE,
  showsVerification,
  toInput,
  TYPE_LABELS,
  useSavePost,
  VERIFICATION_NOTE,
  type LostFoundFormValues,
} from "@/lib/lostFound";
import type { FormPhoto } from "@/lib/photoForm";
import { toastPostFailure } from "@/lib/resources";
import { toast } from "@/lib/toast";
import { dhakaToday } from "../../../shared/calendar";
import { PLACE_QUICK_PICKS } from "../../../shared/places";
import {
  LOST_FOUND_DESCRIPTION_MAX_LENGTH,
  LOST_FOUND_PLACE_MAX_LENGTH,
  LOST_FOUND_TITLE_MAX_LENGTH,
  LOST_FOUND_VERIFICATION_MAX_LENGTH,
  lostFoundInput,
  type LostFoundDetail,
  type LostFoundInput,
} from "../../../shared/schemas/lostFound";

/**
 * Create or edit a lost-and-found post. Pass `post` (and `contacts`, which only the contact endpoint
 * returns) to edit; the type is then fixed. The form validates with the shared `lostFoundInput`
 * schema, shows the verification field for found posts only, and sends one multipart request with
 * the photos. Every message is a toast.
 */
export function LostFoundForm({
  post,
  photos: initialPhotos = [],
  contacts,
  onSaved,
  onCancel,
}: {
  post?: LostFoundDetail;
  photos?: FormPhoto[];
  contacts?: LostFoundFormValues["contacts"];
  onSaved: (post: LostFoundDetail) => void;
  onCancel: () => void;
}) {
  const editing = Boolean(post);
  const save = useSavePost(post?.id);
  const [photos, setPhotos] = useState<FormPhoto[]>(initialPhotos);
  const [today] = useState(() => dhakaToday());
  const form = useForm<LostFoundFormValues, unknown, LostFoundInput>({
    resolver: zodResolver(lostFoundInput) as Resolver<LostFoundFormValues, unknown, LostFoundInput>,
    defaultValues: {
      type: post?.type ?? "lost",
      title: post?.title ?? "",
      category: post?.category,
      description: post?.description ?? "",
      place: post?.place ?? "",
      date: post?.date ?? today,
      contacts: { phone: "", whatsapp: "", messenger: "", ...contacts },
      verificationDetail: post?.verificationDetail ?? "",
    },
  });
  const { errors } = form.formState;
  const type = useWatch({ control: form.control, name: "type" });
  const category = useWatch({ control: form.control, name: "category" });
  const place = useWatch({ control: form.control, name: "place" }) ?? "";
  const description = useWatch({ control: form.control, name: "description" }) ?? "";

  const submit = form.handleSubmit((values) => {
    save.mutate(
      { input: toInput(values), photos },
      {
        onSuccess: (saved) => {
          toast.success(
            saved.status === "pending_review"
              ? "Saved. It stays hidden while a moderator looks at it."
              : editing
                ? "Your post was updated."
                : "Your post is up.",
          );
          onSaved(saved);
        },
        onError: toastPostFailure,
      },
    );
  }, toastFirstFieldError);

  return (
    <FormProvider {...form}>
      <form onSubmit={submit} noValidate>
        <FieldGroup>
          <p className="flex items-start gap-2 rounded-row bg-tint p-3 text-[13px] leading-[1.4] text-soft">
            <InfoIcon
              aria-hidden
              strokeWidth={1.75}
              className="mt-px size-[18px] shrink-0 text-faint"
            />
            <span>{ID_WARNING}</span>
          </p>
          <Field>
            <FieldLabel id="lf-type-label">What happened</FieldLabel>
            <Controller
              control={form.control}
              name="type"
              render={({ field }) => (
                <RadioGroup
                  aria-labelledby="lf-type-label"
                  value={field.value}
                  disabled={editing}
                  onValueChange={(v) => {
                    field.onChange(v);
                    if (v !== "found") form.setValue("verificationDetail", "");
                  }}
                  className="grid-cols-2 gap-2"
                >
                  <RadioChip value="lost" aria-label="I lost something">
                    <span aria-hidden className="text-[15px] font-semibold">
                      {TYPE_LABELS.lost}
                    </span>
                  </RadioChip>
                  <RadioChip value="found" aria-label="I found something">
                    <span aria-hidden className="text-[15px] font-semibold">
                      {TYPE_LABELS.found}
                    </span>
                  </RadioChip>
                </RadioGroup>
              )}
            />
            {editing ? (
              <FieldDescription>The type can't change after posting.</FieldDescription>
            ) : null}
          </Field>
          <Field data-invalid={Boolean(errors.title)}>
            <FieldLabel htmlFor="lf-title">Title</FieldLabel>
            <Input
              id="lf-title"
              maxLength={LOST_FOUND_TITLE_MAX_LENGTH}
              placeholder="Black wallet, blue water bottle"
              aria-invalid={Boolean(errors.title)}
              {...form.register("title")}
            />
            <FieldError errors={[errors.title]} />
          </Field>
          <Field data-invalid={Boolean(errors.category)}>
            <FieldLabel htmlFor="lf-category">Category</FieldLabel>
            <Controller
              control={form.control}
              name="category"
              render={({ field }) => (
                <OptionSelect
                  id="lf-category"
                  value={field.value ?? null}
                  options={CATEGORY_OPTIONS}
                  placeholder="Pick a category"
                  invalid={Boolean(errors.category)}
                  onChange={field.onChange}
                />
              )}
            />
            <FieldError errors={[errors.category]} />
          </Field>
          <Field data-invalid={Boolean(errors.description)}>
            <FieldLabel htmlFor="lf-description">Description</FieldLabel>
            <Textarea
              id="lf-description"
              maxLength={LOST_FOUND_DESCRIPTION_MAX_LENGTH}
              placeholder="Colour, brand, marks, anything that helps"
              aria-invalid={Boolean(errors.description)}
              {...form.register("description")}
            />
            <FieldDescription className="tabular-nums">
              {description.length} / {LOST_FOUND_DESCRIPTION_MAX_LENGTH}
            </FieldDescription>
            <FieldError errors={[errors.description]} />
          </Field>
          <Field data-invalid={Boolean(errors.place)}>
            <FieldLabel htmlFor="lf-place">Place</FieldLabel>
            <Input
              id="lf-place"
              maxLength={LOST_FOUND_PLACE_MAX_LENGTH}
              placeholder="Library, 2nd floor"
              aria-invalid={Boolean(errors.place)}
              {...form.register("place")}
            />
            <div
              role="group"
              aria-label="Quick picks for the place"
              className="-m-1 flex gap-2 overflow-x-auto p-1 [scrollbar-width:none] md:flex-wrap [&::-webkit-scrollbar]:hidden"
            >
              {PLACE_QUICK_PICKS.map((pick) => (
                <Chip
                  key={pick}
                  className="shrink-0 bg-tint"
                  pressed={place.trim().toLowerCase() === pick.toLowerCase()}
                  onClick={() =>
                    form.setValue("place", pick, { shouldDirty: true, shouldValidate: true })
                  }
                >
                  {pick}
                </Chip>
              ))}
            </div>
            <FieldError errors={[errors.place]} />
          </Field>
          <Field data-invalid={Boolean(errors.date)}>
            <FieldLabel htmlFor="lf-date">Date</FieldLabel>
            <Controller
              control={form.control}
              name="date"
              render={({ field }) => (
                <DateField
                  id="lf-date"
                  ref={field.ref}
                  label={type === "found" ? "Date found" : "Date lost"}
                  value={field.value}
                  onChange={field.onChange}
                  max={today}
                  min={oldestDay(today)}
                  aria-invalid={Boolean(errors.date)}
                />
              )}
            />
            <FieldError errors={[errors.date]} />
          </Field>
          {showsVerification(type) ? (
            <Field data-invalid={Boolean(errors.verificationDetail)}>
              <FieldLabel htmlFor="lf-verification">Verification detail (optional)</FieldLabel>
              <Textarea
                id="lf-verification"
                maxLength={LOST_FOUND_VERIFICATION_MAX_LENGTH}
                aria-invalid={Boolean(errors.verificationDetail)}
                {...form.register("verificationDetail")}
              />
              <FieldDescription>{VERIFICATION_NOTE}</FieldDescription>
              <FieldError errors={[errors.verificationDetail]} />
            </Field>
          ) : null}
          <ContactInput />
          <PhotoPicker value={photos} onChange={setPhotos} disabled={save.isPending}>
            <p className="min-h-[2.8em] text-[13px] leading-[1.4] text-soft">
              {needsCoverNote(category) ? COVER_NUMBER_NOTE : PHOTO_NOTE}
            </p>
          </PhotoPicker>
          <p className="text-[13px] leading-[1.4] text-soft">{LOST_PROPERTY_NOTE}</p>
          <div className="flex flex-col gap-2 border-t border-line pt-5 md:flex-row-reverse">
            <Button type="submit" className="md:min-w-40" loading={save.isPending}>
              {editing ? "Save changes" : "Post"}
            </Button>
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </FieldGroup>
      </form>
    </FormProvider>
  );
}
