import { app } from "./app";
import { scheduled } from "./cron";

// The chat room's Durable Object class must be exported from the Worker's entry module.
export { ChatRoom } from "./chat/ChatRoom";

export default {
  fetch: app.fetch,
  // Cron Triggers fire in UTC; the jobs live in cron.ts.
  scheduled,
} satisfies ExportedHandler<Env>;
