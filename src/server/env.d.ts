// Worker secrets that are optional: with any of the three VAPID values unset, web push is off.
// Set with `wrangler secret put` (see `vp run push:keys`) and in the git-ignored `.dev.vars`.
// GEMINI_API_KEY is optional; without it the CGPA coach uses its built-in reader.
//
// SCREEN_FORCE_REVIEW is test-only: the exact value "1" holds every post that passes the screening rules
// for a moderator, so the review queue can be exercised before a real model exists. Leave it unset
// everywhere else, production above all.
//
// ADMIN_CONTACT_EMAIL is a plain var (wrangler.jsonc `vars`, set per environment in that file): the address a banned
// user is told to write to. Empty or unset means the login message names no address.
interface Env {
  ADMIN_CONTACT_EMAIL?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  SCREEN_FORCE_REVIEW?: string;
  // GEMINI_API_KEY (secret) / GEMINI_MODEL (optional var) power Rides AI Auto-Pilot command parsing.
  // Without a key, typed commands still work through the built-in parser; voice commands need the key.
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
}

declare namespace Cloudflare {
  interface Env {
    ADMIN_CONTACT_EMAIL?: string;
    VAPID_PUBLIC_KEY?: string;
    VAPID_PRIVATE_KEY?: string;
    VAPID_SUBJECT?: string;
    GEMINI_API_KEY?: string;
    GEMINI_MODEL?: string;
    SCREEN_FORCE_REVIEW?: string;
    GEMINI_API_KEY?: string;
    GEMINI_MODEL?: string;
  }
}
