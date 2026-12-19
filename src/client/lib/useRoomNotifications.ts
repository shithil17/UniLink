import { useCallback, useEffect, useRef, useState } from "react";
import { chatNotificationsResult } from "../../shared/schemas/chat";
import { apiPut, errorMessage, queryString } from "./api";
import { toast } from "./toast";

/**
 * The "Notifications on/off" switch of a course room. `serverOff` comes from the room's first page
 * (undefined: nothing to switch, as in a program room or for a mod outside the course). A tap flips the
 * state at once and sends the wanted state; a failure puts it back and says why in a toast. Taps
 * while one is in flight are ignored. The switch only stops mention and reply notifications: the
 * unread dot stays, which the toast says.
 */
export function useRoomNotifications(code: string, serverOff: boolean | undefined) {
  const [off, setOff] = useState<boolean | undefined>(serverOff);
  const busy = useRef(false);

  // The server's answer (the room opening or resyncing) is the truth, unless a change is in flight.
  useEffect(() => {
    if (!busy.current) setOff(serverOff);
  }, [serverOff]);

  const toggle = useCallback(async () => {
    if (off === undefined || busy.current) return;
    const next = !off;
    busy.current = true;
    setOff(next);
    try {
      await apiPut(
        `/api/chat/rooms/notifications${queryString({ course: code })}`,
        chatNotificationsResult,
        { on: !next },
      );
      toast.success(
        next
          ? `Notifications off for ${code}. You'll still see the unread dot.`
          : `Notifications on for ${code}.`,
      );
    } catch (err) {
      setOff(!next);
      toast.error(errorMessage(err));
    } finally {
      busy.current = false;
    }
  }, [code, off]);

  return { off, toggle };
}
