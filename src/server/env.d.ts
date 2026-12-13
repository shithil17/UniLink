interface Env {
  ADMIN_CONTACT_EMAIL?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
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
    SCREEN_FORCE_REVIEW?: string;
    GEMINI_API_KEY?: string;
    GEMINI_MODEL?: string;
  }
}
