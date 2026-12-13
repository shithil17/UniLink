import { FlagIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ReportSheet, type ReportTarget } from "./ReportSheet";

/**
 * "Report" on any post: a quiet button that opens the report sheet and files through `POST /api/reports`.
 * `what` names the post in the sheet ("ride", "listing"). Don't show it to the post's own author:
 * the server refuses a report on your own post.
 */
export function ReportButton({ target, what }: { target: ReportTarget; what: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        <FlagIcon aria-hidden strokeWidth={1.75} />
        Report this {what}
      </Button>
      <ReportSheet target={open ? target : null} what={what} onClose={() => setOpen(false)} />
    </>
  );
}
