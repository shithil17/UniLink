import { z } from "zod";

/** Where the Help screen sends students who need an admin. `email` is null when none is set. */
export const helpContact = z.object({
  email: z.string().min(1).nullable(),
});

export type HelpContact = z.infer<typeof helpContact>;
