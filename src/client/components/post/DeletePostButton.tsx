import { Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { apiDelete } from "@/lib/api";
import { toast } from "@/lib/toast";
import { useConfirm } from "@/lib/useConfirm";
import { z } from "zod";

/**
 * The author's "Delete" on their own post, behind a confirm sheet. `path` is the type's
 * `DELETE /api/<type>/:id`. A failed request is toasted by the sheet, which stays open for a retry;
 * on success the post is gone for everyone, a toast says so and `onDeleted` runs (navigate away,
 * refresh the lists).
 */
export function DeletePostButton({
  path,
  what,
  onDeleted,
}: {
  path: `/api/${string}`;
  what: string;
  onDeleted: () => void;
}) {
  const { ask, element } = useConfirm();
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="text-danger hover:bg-danger-soft active:bg-danger-soft"
        onClick={() =>
          ask({
            title: `Delete this ${what}`,
            confirmLabel: `Delete ${what}`,
            destructive: true,
            lead: `This removes your ${what} for everyone straight away. You can't undo it.`,
            facts: [],
            effects: ["Nobody can see it or its contact details any more."],
            run: async () => {
              await apiDelete(path, z.object({ ok: z.literal(true) }));
              toast.success(`Your ${what} was deleted.`);
              onDeleted();
            },
          })
        }
      >
        <Trash2Icon aria-hidden strokeWidth={1.75} />
        Delete this {what}
      </Button>
      {element}
    </>
  );
}
