// @vitest-environment happy-dom
import { zodResolver } from "@hookform/resolvers/zod";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FormProvider, useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { contactsInput } from "../../../shared/schemas/common";
import { ContactInput } from "./ContactInput";

afterEach(cleanup);

const schema = z.object({ contacts: contactsInput });

function Harness({
  initial,
  onSubmit,
}: {
  initial: { phone: string; whatsapp: string; messenger: string };
  onSubmit: (v: unknown) => void;
}) {
  const form = useForm({ defaultValues: { contacts: initial }, resolver: zodResolver(schema) });
  return (
    <FormProvider {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)}>
        <ContactInput />
        <button type="submit">Send</button>
      </form>
    </FormProvider>
  );
}

const empty = { phone: "", whatsapp: "", messenger: "" };
const whatsapp = () => screen.getByLabelText(/WhatsApp number or link/) as HTMLInputElement;

describe("ContactInput WhatsApp switch", () => {
  it("mirrors the phone into a read-only WhatsApp field and submits both", async () => {
    const onSubmit = vi.fn();
    render(<Harness initial={empty} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("switch", { name: "I use this number on WhatsApp" }));
    fireEvent.change(screen.getByLabelText("Phone number"), { target: { value: "01712 345678" } });
    await waitFor(() => expect(whatsapp().value).toBe("01712 345678"));
    expect(whatsapp().readOnly).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    const { contacts } = onSubmit.mock.calls[0]![0] as { contacts: Record<string, string> };
    expect(contacts.phone).toBe("+8801712345678");
    expect(contacts.whatsapp).toBe("https://wa.me/8801712345678");
  });

  it("makes the field editable again when switched off", () => {
    render(<Harness initial={empty} onSubmit={() => {}} />);
    const toggle = screen.getByRole("switch", { name: "I use this number on WhatsApp" });
    fireEvent.click(toggle);
    expect(whatsapp().readOnly).toBe(true);
    fireEvent.click(toggle);
    expect(whatsapp().readOnly).toBe(false);
    fireEvent.change(whatsapp(), { target: { value: "01812 345678" } });
    expect(whatsapp().value).toBe("01812 345678");
  });

  it("starts on in an edit when the saved WhatsApp link is the phone's own", () => {
    render(
      <Harness
        initial={{
          phone: "+8801712345678",
          whatsapp: "https://wa.me/8801712345678",
          messenger: "",
        }}
        onSubmit={() => {}}
      />,
    );
    expect(
      screen
        .getByRole("switch", { name: "I use this number on WhatsApp" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(whatsapp().readOnly).toBe(true);
  });

  it("starts off when the saved WhatsApp is a different number", () => {
    render(
      <Harness
        initial={{
          phone: "+8801712345678",
          whatsapp: "https://wa.me/8801812345678",
          messenger: "",
        }}
        onSubmit={() => {}}
      />,
    );
    expect(
      screen
        .getByRole("switch", { name: "I use this number on WhatsApp" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(whatsapp().readOnly).toBe(false);
  });
});
