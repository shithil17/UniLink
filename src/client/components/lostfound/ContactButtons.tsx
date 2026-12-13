import { useMutation } from "@tanstack/react-query";
import { MessageCircleIcon, PhoneIcon, UserRoundIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { apiGet, errorMessage } from "@/lib/api";
import { contactLinks, type ContactLink } from "@/lib/lostFound";
import { toast } from "@/lib/toast";
import type { ContactKind } from "../../../shared/contact";
import { contacts } from "../../../shared/schemas/common";

const ICONS: Record<ContactKind, typeof PhoneIcon> = {
  phone: PhoneIcon,
  whatsapp: MessageCircleIcon,
  messenger: UserRoundIcon,
};

/**
 * "Show contact details" for someone else's post. The details load only after the tap (the server
 * rate-limits it), then show as buttons that open the dialer, WhatsApp or Messenger. A refusal,
 * including the rate limit, is a toast.
 */
export function ContactButtons({ postId }: { postId: number }) {
  const reveal = useMutation({
    mutationFn: () => apiGet(`/api/lostfound/${postId}/contact`, contacts),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const links: ContactLink[] = reveal.data ? contactLinks(reveal.data) : [];

  if (!reveal.data) {
    return (
      <Button className="w-full" loading={reveal.isPending} onClick={() => reveal.mutate()}>
        Show contact details
      </Button>
    );
  }
  return (
    <ul className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
      {links.map(({ kind, label, href }) => {
        const Icon = ICONS[kind];
        return (
          <li key={kind} className="sm:flex-auto">
            <a
              href={href}
              {...(kind === "phone" ? {} : { target: "_blank", rel: "noopener noreferrer" })}
              className={buttonVariants({ variant: "outline", className: "w-full px-4" })}
            >
              <Icon aria-hidden strokeWidth={1.75} />
              {label}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
