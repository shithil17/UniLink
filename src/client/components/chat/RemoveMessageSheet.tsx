import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ReasonForm } from "@/components/mod/ReasonForm";
import { useRemoveChatMessage } from "@/lib/mod";
import { removeChatMessageConfirm } from "@/lib/modConfirm";
import { toast } from "@/lib/toast";
import { useConfirm } from "@/lib/useConfirm";
import type { ChatMessage } from "../../../shared/schemas/chat";

/** A mod removes one message from the room: a reason for the audit log, then the confirm sheet. */
export function RemoveMessageSheet({
  message,
  onClose,
}: {
  message: ChatMessage | null;
  onClose: () => void;
}) {
  return (
    <Sheet open={message !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="bottom">
        {message ? <RemoveForm key={message.id} message={message} onClose={onClose} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function RemoveForm({ message, onClose }: { message: ChatMessage; onClose: () => void }) {
  const remove = useRemoveChatMessage();
  const confirm = useConfirm();
  return (
    <>
      <SheetHeader>
        <SheetTitle>Remove this message</SheetTitle>
        <SheetDescription>
          It disappears for everyone in the room and any reports on it close. An admin can reverse
          it from the audit log.
        </SheetDescription>
      </SheetHeader>
      <div className="px-5 pb-4">
        <ReasonForm
          id={`remove-message-${message.id}`}
          submitLabel="Remove message"
          variant="destructive"
          hint="The author sees this reason in their inbox. It also goes in the audit log."
          onCancel={onClose}
          onSubmit={(reason) =>
            confirm.ask({
              ...removeChatMessageConfirm(message, reason),
              run: async () => {
                await remove.mutateAsync({ id: message.id, reason });
                toast.success("Message removed");
                onClose();
              },
            })
          }
        />
      </div>
      {confirm.element}
    </>
  );
}
