import { useState } from "react";
import { Field, FieldLabel } from "@/components/ui/field";
import { RadioChip, RadioGroup } from "@/components/ui/radio-group";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useMuteUser, useUserAction } from "@/lib/mod";
import { muteConfirm, userActionConfirm } from "@/lib/modConfirm";
import { toast } from "@/lib/toast";
import { useConfirm } from "@/lib/useConfirm";
import {
  CHAT_MUTE_LENGTHS,
  CHAT_MUTE_LENGTH_KEYS,
  type ChatMuteLength,
} from "../../../shared/schemas/chat";
import type { Role } from "../../../shared/modPolicy";
import { ReasonForm } from "./ReasonForm";

export type MuteTarget = { id: number; username: string; role: Role };

/**
 * Mute or unmute someone in chat, from the user sheet or from a message. Muting asks how long and why,
 * unmuting only why; the confirm sheet says what will happen and only its button sends. The person's
 * chat reacts at once (the server closes their sockets, and they reconnect muted).
 */
export function MuteSheet({
  user,
  mode,
  onClose,
  onDone,
}: {
  user: MuteTarget | null;
  mode: "mute" | "unmute";
  onClose: () => void;
  /** After the request worked and the sheet closed itself. */
  onDone?: () => void;
}) {
  return (
    <Sheet open={user !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="bottom">
        {user ? (
          <MuteForm key={user.id} user={user} mode={mode} onClose={onClose} onDone={onDone} />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function MuteForm({
  user,
  mode,
  onClose,
  onDone,
}: {
  user: MuteTarget;
  mode: "mute" | "unmute";
  onClose: () => void;
  onDone?: () => void;
}) {
  const mute = useMuteUser();
  const userAction = useUserAction();
  const confirm = useConfirm();
  const [length, setLength] = useState<ChatMuteLength>("1d");
  const muting = mode === "mute";

  return (
    <>
      <SheetHeader>
        <SheetTitle>{muting ? `Mute ${user.username}` : `Unmute ${user.username}`}</SheetTitle>
        <SheetDescription>
          {muting
            ? "They can still read and report in chat, but can't send messages or react."
            : "They can send messages and react in chat again."}
        </SheetDescription>
      </SheetHeader>
      <div className="space-y-4 px-5 pb-4">
        {muting ? (
          <Field>
            <FieldLabel id="mute-length-label">How long</FieldLabel>
            <RadioGroup
              aria-labelledby="mute-length-label"
              value={length}
              onValueChange={(v) => setLength(v as ChatMuteLength)}
              className="grid-cols-3 gap-1.5"
            >
              {CHAT_MUTE_LENGTH_KEYS.map((key) => (
                <RadioChip key={key} value={key} aria-label={CHAT_MUTE_LENGTHS[key].label}>
                  <span aria-hidden className="text-[15px] leading-none font-semibold">
                    {CHAT_MUTE_LENGTHS[key].label}
                  </span>
                </RadioChip>
              ))}
            </RadioGroup>
          </Field>
        ) : null}
        <ReasonForm
          id={`mute-reason-${user.id}`}
          submitLabel={muting ? "Mute" : "Unmute"}
          variant={muting ? "destructive" : "default"}
          hint={
            muting
              ? "They see it next to when the mute ends. It also goes in the audit log."
              : "It goes in the audit log."
          }
          onCancel={onClose}
          onSubmit={(reason) =>
            confirm.ask({
              ...(muting
                ? muteConfirm(user, { length, reason })
                : userActionConfirm("unmute", user, reason)),
              run: async () => {
                if (muting) await mute.mutateAsync({ id: user.id, length, reason });
                else await userAction.mutateAsync({ id: user.id, action: "unmute", reason });
                toast.success(muting ? "User muted" : "User unmuted");
                onClose();
                onDone?.();
              },
            })
          }
        />
      </div>
      {confirm.element}
    </>
  );
}
