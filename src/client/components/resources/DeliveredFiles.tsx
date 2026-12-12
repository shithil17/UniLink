import { DownloadIcon, FileIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { fileDownloadUrl, fileStateLine } from "@/lib/resources";
import { fileSizeWords } from "../../../shared/resourceFiles";
import type { ResourceFileMeta } from "../../../shared/schemas/resources";

// This display is shared by request responses and direct shares. It shows metadata returned by the
// API, and the download link points back through the Worker so session and recipient checks still run.
/**
 * Files someone sent, one row each: name, size and until when it can be downloaded. `canDownload`
 * shows a Download link on available files; it is a plain link to the authorised download route (the
 * session cookie goes with it), so the browser saves the file and the app never renders it. An
 * expired or removed file keeps its name but loses the link.
 */
export function DeliveredFiles({
  files,
  canDownload,
}: {
  files: ResourceFileMeta[];
  canDownload: boolean;
}) {
  if (files.length === 0) return null;
  return (
    <ul aria-label="Files" className="overflow-hidden rounded-row bg-app">
      {files.map((f) => {
        const available = f.state === "available";
        return (
          <li
            key={f.id}
            className="grid min-h-[56px] grid-cols-[auto_1fr_auto] items-center gap-3 border-t border-line px-3 py-2 first:border-t-0"
          >
            <FileIcon aria-hidden strokeWidth={1.75} className="size-5 text-faint" />
            <span className="grid min-w-0 gap-0.5">
              <span
                className={`truncate text-[15px] font-medium ${available ? "text-ink" : "text-soft"}`}
              >
                {f.name}
              </span>
              <span className="text-[13px] leading-[1.3] text-soft tabular-nums">
                {fileSizeWords(f.size)} · {fileStateLine(f)}
              </span>
            </span>
            {canDownload && available ? (
              <a
                href={fileDownloadUrl(f.id)}
                download={f.name}
                rel="noopener"
                className={buttonVariants({
                  variant: "outline",
                  size: "sm",
                  className: "max-sm:size-11 max-sm:rounded-full max-sm:px-0",
                })}
                aria-label={`Download ${f.name}`}
              >
                <DownloadIcon aria-hidden strokeWidth={1.75} />
                <span className="max-sm:sr-only">Download</span>
              </a>
            ) : (
              <span />
            )}
          </li>
        );
      })}
    </ul>
  );
}
