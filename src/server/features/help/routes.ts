import { Hono } from "hono";
import type { HelpContact } from "../../../shared/schemas/help";
import { requireUser } from "../../middleware/auth";
import type { AppEnv } from "../../middleware/types";

/**
 * The admins' contact address for the Help screen, from the `ADMIN_CONTACT_EMAIL` var. Signed-in
 * only: logged-out and banned users already see it on the sign-in screen.
 */
export const helpRoutes = new Hono<AppEnv>().get("/contact", requireUser, (c) => {
  const email = c.env.ADMIN_CONTACT_EMAIL?.trim() || null;
  return c.json({ email } satisfies HelpContact);
});
