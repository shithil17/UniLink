import { ArrowDownIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type RefObject,
} from "react";
import { MessageBubble } from "@/components/chat/MessageBubble";
import { Button } from "@/components/ui/button";
import { focusRing } from "@/components/ui/focus";
import type { ChatRow } from "@/lib/chatView";

// ceiling: closer to the bottom than this counts as "at the bottom" (the list stays pinned), and
// closer to the top than the second figure loads the next older page before the person reaches it.
// Revisit if the list feels sticky or the older page arrives visibly late.
const NEAR_BOTTOM_PX = 80;
const LOAD_OLDER_PX = 240;
// ceiling: how long the original of a reply stays marked after a jump to it.
const HIGHLIGHT_MS = 1600;
// ceiling: the log announces new messages only once it has been quiet this long after the first
// load or an older page, so history is never read out. Revisit if screen reader users miss the first message.
const QUIET_MS = 600;

/** What the screen can ask of the list. */
export type MessageListApi = {
  /** Scrolls a loaded message into view, marks it for a moment and gives it focus. False when it is not on screen. */
  reveal: (id: number) => boolean;
};

/**
 * The scrolling list of rows (the only thing on the chat screen that scrolls). It opens at the
 * bottom and stays pinned there while the person is at the bottom (also when the keyboard or the
 * composer resizes it). Scrolled up, it never moves under their finger: whatever row was at the top
 * of the view is kept in place when rows arrive above (an older page, an expiry) or below. A new
 * message from someone else shows a floating "New messages" button instead. Their own message always
 * scrolls into view. The column is capped for reading width; the scrollbar stays at the screen edge.
 *
 * `role="log"` announces additions politely, and is switched off while history loads so it is not
 * read out.
 */
export function MessageList({
  rows,
  hasOlder,
  loadingOlder,
  onLoadOlder,
  topNote,
  bubble,
  apiRef,
}: {
  rows: ChatRow[];
  apiRef?: RefObject<MessageListApi | null>;
  /** Said once, above the oldest message, when there is nothing older to load. */
  topNote?: string;
  hasOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  /** What every bubble needs besides its row. */
  bubble: Pick<
    ComponentProps<typeof MessageBubble>,
    "me" | "canJump" | "onActions" | "onReact" | "onRetry" | "onDiscard"
  >;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const anchor = useRef<{ key: string; top: number } | null>(null);
  const prevLast = useRef<string | null>(null);
  const lastKey = rows.at(-1)?.key ?? null;
  // The newest message from someone else: what "New messages" is about (my own, pending or failed
  // bubbles at the end must not hide it).
  const latestOther = rows.findLast((r) => r.kind !== "day" && !r.mine)?.key ?? null;
  const latestOtherRef = useRef(latestOther);
  const [atBottom, setAtBottom] = useState(true);
  const [seenKey, setSeenKey] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [armed, setArmed] = useState(false);

  // The row at the top of the view and where it sits, so it can be put back after a change.
  const captureAnchor = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    for (const child of el.querySelectorAll<HTMLElement>("[data-row-key]")) {
      const box = child.getBoundingClientRect();
      if (box.bottom > top) {
        anchor.current = { key: child.dataset.rowKey ?? "", top: box.top - top };
        return;
      }
    }
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    pinned.current = near;
    setAtBottom(near);
    if (near) setSeenKey(latestOtherRef.current);
    captureAnchor();
    if (el.scrollTop < LOAD_OLDER_PX && hasOlder && !loadingOlder) {
      setArmed(false);
      onLoadOlder();
    }
  };

  // Rows changed: pin, or hold the view where it was.
  useLayoutEffect(() => {
    latestOtherRef.current = latestOther;
    const el = scroller.current;
    if (!el) return;
    const first = prevLast.current === null;
    const last = rows.at(-1);
    const appended = !first && lastKey !== prevLast.current;
    if (first || pinned.current || (appended && last?.kind !== "day" && last?.mine)) {
      scrollToBottom();
      pinned.current = true;
    } else if (anchor.current) {
      const target = el.querySelector<HTMLElement>(`[data-row-key="${anchor.current.key}"]`);
      if (target) {
        const shift =
          target.getBoundingClientRect().top - el.getBoundingClientRect().top - anchor.current.top;
        el.scrollTop += shift;
      }
    }
    prevLast.current = lastKey;
    captureAnchor();
  }, [rows, lastKey, latestOther, scrollToBottom, captureAnchor]);

  // Stay pinned when the list itself is resized (the on-screen keyboard, a growing composer).
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) scrollToBottom();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollToBottom]);

  // Quiet for a moment after mount and after each older page, so history is not announced.
  useEffect(() => {
    if (loadingOlder) return;
    const id = setTimeout(() => setArmed(true), QUIET_MS);
    return () => clearTimeout(id);
  }, [loadingOlder]);

  useEffect(() => {
    if (highlight === null) return;
    const id = setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => clearTimeout(id);
  }, [highlight]);

  const jump = useCallback((id: number, instant = false) => {
    const target = scroller.current?.querySelector(`[data-message-id="${id}"]`);
    if (!target) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ block: "center", behavior: instant || reduced ? "instant" : "smooth" });
    setHighlight(id);
  }, []);

  // A linked message (a notification's deep link): the same mark as jumping to a quoted original, but
  // the scroll is instant (a smooth one would still be moving when the next resync re-runs the row
  // effect and aborts it), the list stops following the bottom first, and the view's anchor is taken
  // at once so a resync or a row growing above holds the linked row in place.
  // Focus goes to the message so a screen reader reads it; nothing moves for that.
  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {
      reveal: (id) => {
        const target = scroller.current?.querySelector<HTMLElement>(`[data-message-id="${id}"]`);
        if (!target) return false;
        pinned.current = false;
        jump(id, true);
        captureAnchor();
        target.focus({ preventScroll: true });
        return true;
      },
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, jump, captureAnchor]);

  const showNew = !atBottom && latestOther !== null && latestOther !== seenKey;

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scroller}
        onScroll={onScroll}
        role="log"
        tabIndex={0}
        aria-label="Messages"
        aria-live={armed && !loadingOlder ? "polite" : "off"}
        aria-relevant="additions"
        aria-busy={loadingOlder}
        className={`h-full overflow-y-auto overscroll-contain [overflow-anchor:none] ${focusRing} focus-visible:-outline-offset-3`}
      >
        <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-end px-4 pt-3 pb-3">
          {topNote && !hasOlder ? (
            <p className="mt-1 mb-2 text-center text-[13px] leading-[1.3] text-faint">{topNote}</p>
          ) : null}
          {rows.map((row) =>
            row.kind === "day" ? (
              <div
                key={row.key}
                data-row-key={row.key}
                className="mt-4 mb-1 flex justify-center first:mt-1"
              >
                <span className="rounded-full bg-surface px-3 py-1 text-xs leading-none font-semibold text-soft">
                  {row.label}
                </span>
              </div>
            ) : (
              <div key={row.key}>
                <MessageBubble
                  row={row}
                  highlighted={row.kind === "message" && row.message.id === highlight}
                  onJump={jump}
                  {...bubble}
                />
              </div>
            ),
          )}
        </div>
      </div>
      {loadingOlder ? (
        <p className="pointer-events-none absolute inset-x-0 top-2 flex justify-center">
          <span className="rounded-full bg-surface px-3 py-1.5 text-xs leading-none font-semibold text-soft shadow-float">
            Loading earlier messages
          </span>
        </p>
      ) : null}
      <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
        {showNew ? (
          <Button
            size="sm"
            className="pointer-events-auto rounded-full shadow-float"
            onClick={() => {
              scrollToBottom();
              pinned.current = true;
            }}
          >
            <ArrowDownIcon aria-hidden="true" />
            New messages
          </Button>
        ) : null}
      </div>
    </div>
  );
}
