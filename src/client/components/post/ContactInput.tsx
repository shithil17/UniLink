import { useFormContext } from "react-hook-form";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { ContactKind } from "../../../shared/contact";

const FIELDS: { kind: ContactKind; label: string; placeholder: string; type: "tel" | "url" }[] = [
  { kind: "phone", label: "Phone", placeholder: "+8801712345678", type: "tel" },
  {
    kind: "whatsapp",
    label: "WhatsApp link",
    placeholder: "https://wa.me/8801712345678",
    type: "url",
  },
  {
    kind: "messenger",
    label: "Messenger or Facebook link",
    placeholder: "https://m.me/yourname",
    type: "url",
  },
];

/**
 * The three contact fields every post form shares. Render it inside a React Hook Form provider whose
 * values hold `contacts: { phone, whatsapp, messenger }` and whose resolver uses `contactsInput`
 * (through the post's schema). Format and "at least one" errors come from the schema and are toasted
 * by the form's `toastFirstFieldError`; nothing is drawn inline except the hint under the group.
 */
export function ContactInput() {
  const { register, formState } = useFormContext<{ contacts: Record<ContactKind, string> }>();
  const errors = formState.errors.contacts;
  return (
    <FieldGroup>
      {FIELDS.map(({ kind, label, placeholder, type }) => (
        <Field key={kind} data-invalid={Boolean(errors?.[kind])}>
          <FieldLabel htmlFor={`contact-${kind}`}>{label}</FieldLabel>
          <Input
            id={`contact-${kind}`}
            type={type}
            inputMode={type === "tel" ? "tel" : "url"}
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
