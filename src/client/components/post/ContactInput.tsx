import { useEffect, useId, useState } from "react";
import { useFormContext } from "react-hook-form";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { normalizeWhatsapp, type ContactKind } from "../../../shared/contact";

const FIELDS: { kind: ContactKind; label: string; placeholder: string; type: "tel" | "text" }[] = [
  { kind: "phone", label: "Phone number", placeholder: "01712 345678", type: "tel" },
  {
    kind: "whatsapp",
    label: "WhatsApp number or link",
    placeholder: "01712 345678 or wa.me link",
    type: "text",
  },
  {
    kind: "messenger",
    label: "Messenger or Facebook profile",
    placeholder: "Profile link or username",
    type: "text",
  },
];

/**
 * The three contact fields every post form shares. Render it inside a React Hook Form provider whose
 * values hold `contacts: { phone, whatsapp, messenger }` and whose resolver uses `contactsInput`
 * (through the post's schema). Typed freely; the schema normalizes it on save. Format and "at least one" errors come from the schema and are toasted
 * by the form's `toastFirstFieldError`; nothing is drawn inline except the hint under the group.
 */
export function ContactInput() {
  const { register, formState, watch, getValues, setValue } = useFormContext<{
    contacts: Partial<Record<ContactKind, string>>;
  }>();
  const errors = formState.errors.contacts;
  const switchLabelId = useId();
  // Off by default (the number is only shared on WhatsApp when the student says so); an edit starts
  // on when the saved WhatsApp link is the phone number's own wa.me form.
  const [sameNumber, setSameNumber] = useState(() => {
    const { phone, whatsapp } = getValues("contacts");
    const mirrored = phone?.trim() ? normalizeWhatsapp(phone) : null;
    return Boolean(mirrored) && normalizeWhatsapp(whatsapp ?? "") === mirrored;
  });
  const phone = watch("contacts.phone") ?? "";
  useEffect(() => {
    if (sameNumber) setValue("contacts.whatsapp", phone, { shouldDirty: true });
  }, [sameNumber, phone, setValue]);
  return (
    <FieldGroup>
      {FIELDS.map(({ kind, label, placeholder, type }) => (
        <Field key={kind} data-invalid={Boolean(errors?.[kind])}>
          <FieldLabel htmlFor={`contact-${kind}`}>{label}</FieldLabel>
          <Input
            id={`contact-${kind}`}
            type={type}
            inputMode={type === "tel" ? "tel" : "text"}
            autoCapitalize="none"
            spellCheck={false}
            autoComplete="off"
            placeholder={placeholder}
            aria-invalid={Boolean(errors?.[kind])}
            readOnly={kind === "whatsapp" && sameNumber}
            className="read-only:bg-tint read-only:text-soft"
            {...register(`contacts.${kind}`)}
          />
          <FieldError errors={[errors?.[kind]]} />
          {kind === "phone" ? (
            <div className="flex items-center justify-between gap-3">
              <span id={switchLabelId} className="text-[15px] text-ink">
                I use this number on WhatsApp
              </span>
              <Switch
                aria-labelledby={switchLabelId}
                checked={sameNumber}
                onCheckedChange={setSameNumber}
              />
            </div>
          ) : null}
        </Field>
      ))}
      <FieldDescription>
        Add at least one. Only students who are signed in can open your contact details.
      </FieldDescription>
    </FieldGroup>
  );
}
