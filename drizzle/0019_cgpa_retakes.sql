-- CGPA & Retake ROI Lab module tables (after 0018_ban_reason.sql)
-- Prefixed with `cgpa_` to avoid table collision with course map's `attempts` table.
-- Every user-owned row requires an explicit authenticated `user_id`.

CREATE TABLE IF NOT EXISTS `cgpa_attempts` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `course_code` text NOT NULL,
  `course_title` text NOT NULL,
  `term` text NOT NULL,
  `grade` text NOT NULL,
  `grade_point` real NOT NULL,
  `credits` integer DEFAULT 3 NOT NULL,
  `faculty` text NOT NULL,
  `retake_status` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cgpa_attempts_user_idx` ON `cgpa_attempts` (`user_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cgpa_enrolled_courses` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `code` text NOT NULL,
  `title` text NOT NULL,
  `credits` integer DEFAULT 3 NOT NULL,
  `section` integer DEFAULT 1 NOT NULL,
  `faculty` text NOT NULL,
  `schedule` text NOT NULL,
  `room` text NOT NULL,
  `term` text DEFAULT 'Fall 2026',
  `created_at` text DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cgpa_enrolled_courses_user_idx` ON `cgpa_enrolled_courses` (`user_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cgpa_user_goals` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `target_cgpa` real DEFAULT 3.5 NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cgpa_user_goals_user_idx` ON `cgpa_user_goals` (`user_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `cgpa_user_profile` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `name` text DEFAULT '' NOT NULL,
  `student_id` text DEFAULT '' NOT NULL,
  `department` text DEFAULT 'CSE' NOT NULL,
  `current_week` integer DEFAULT 1 NOT NULL,
  `total_weeks` integer DEFAULT 14 NOT NULL,
  `prior_credits` integer DEFAULT 0 NOT NULL,
  `prior_cgpa` real DEFAULT 0.0 NOT NULL,
  `updated_at` text DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `cgpa_user_profile_user_idx` ON `cgpa_user_profile` (`user_id`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `retake_comparisons` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text NOT NULL,
  `retake_course_code` text NOT NULL,
  `retake_credits` integer NOT NULL,
  `retake_current_grade` text NOT NULL,
  `retake_current_gp` real NOT NULL,
  `retake_target_grade` text NOT NULL,
  `retake_target_gp` real NOT NULL,
  `new_course_code` text NOT NULL,
  `new_credits` integer NOT NULL,
  `new_expected_grade` text NOT NULL,
  `new_expected_gp` real NOT NULL,
  `retake_gain` real NOT NULL,
  `new_course_gain` real NOT NULL,
  `winner` text NOT NULL,
  `created_at` text DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `retake_comparisons_user_idx` ON `retake_comparisons` (`user_id`);