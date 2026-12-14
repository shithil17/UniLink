import { Hono } from "hono";
import { authRoutes } from "./features/auth/routes";
import { attemptRoutes } from "./features/attempts/routes";
import { chatRoutes } from "./features/chat/routes";
import { cgpaRoutes } from "./features/cgpa/routes";
import { routineRoutes } from "./features/routine/routes";
import { courseRoutes, studentCourseRoutes } from "./features/courses/routes";
import { facultyRoutes } from "./features/faculty/routes";
import { healthRoutes } from "./features/health/routes";
import { helpRoutes } from "./features/help/routes";
import { inboxRoutes } from "./features/inbox/routes";
import { adminRoutes } from "./features/mod/adminRoutes";
import { modRoutes } from "./features/mod/routes";
import { reportRoutes } from "./features/mod/reportRoutes";
import { lostFoundRoutes } from "./features/lostfound/routes";
import { photoRoutes } from "./features/photos/routes";
import { pushRoutes } from "./features/push/routes";
import { resourceRoutes } from "./features/resources/routes";
import { ridesRoutes } from "./features/rides/routes";
import { sessionLoader } from "./middleware/session";
import type { AppEnv } from "./middleware/types";

export const app = new Hono<AppEnv>()
  .basePath("/api")
  .use(sessionLoader)
  .route("/health", healthRoutes)
  .route("/help", helpRoutes)
  .route("/auth", authRoutes)
  .route("/courses", courseRoutes)
  .route("/attempts", attemptRoutes)
  .route("/cgpa", cgpaRoutes)
  .route("/chat", chatRoutes)
  .route("/routine", routineRoutes)
  .route("/student-courses", studentCourseRoutes)
  .route("/faculty", facultyRoutes)
  .route("/inbox", inboxRoutes)
  .route("/lostfound", lostFoundRoutes)
  .route("/photos", photoRoutes)
  .route("/push", pushRoutes)
  .route("/reports", reportRoutes)
  .route("/resources", resourceRoutes)
  .route("/rides", ridesRoutes)
  .route("/mod", modRoutes)
  .route("/admin", adminRoutes);

export type AppType = typeof app;
