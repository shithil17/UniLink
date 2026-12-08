import { useFormContext } from "react-hook-form";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { ContactKind } from "../../../shared/contact";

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
  const { register, formState } = useFormContext<{
    contacts: Partial<Record<ContactKind, string>>;
  }>();
  const errors = formState.errors.contacts;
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
            {...register(`contacts.${kind}`)}
          />
          <FieldError errors={[errors?.[kind]]} />
        </Field>
      ))}
      <FieldDescription>
        Add at least one. Only students who are signed in can open your contact details.
      </FieldDescription>
    </FieldGroup>
  );
}
