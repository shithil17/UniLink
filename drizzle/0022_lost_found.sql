-- Lost and found posts (after 0021_post_photos.sql). Written by hand like 0019 to 0021: drizzle-kit's
-- snapshot does not know the tables those added, so `db:generate` would re-emit them.
-- `status` is the screening result (moderation columns); `state` is the item: open or resolved.

CREATE TABLE `lost_found_posts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`author_id` integer NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`category` text NOT NULL,
	`description` text NOT NULL,
	`place` text NOT NULL,
	`date` text NOT NULL,
	`phone` text,
	`whatsapp` text,
	`messenger` text,
	`verification_detail` text,
	`state` text DEFAULT 'open' NOT NULL,
	`resolved_at` integer,
	`expires_at` integer NOT NULL,
	`renewals` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'pending_review' NOT NULL,
	`moderation_category` text,
	`moderation_flags` text,
	`moderation_confidence` real,
	`moderation_model` text,
	`moderation_appealed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	`deleted_by` integer,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`deleted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "lost_found_posts_status_check" CHECK("lost_found_posts"."status" in ('published', 'pending_review', 'rejected')),
	CONSTRAINT "lost_found_posts_type_check" CHECK("lost_found_posts"."type" in ('lost', 'found')),
	CONSTRAINT "lost_found_posts_category_check" CHECK("lost_found_posts"."category" in ('id_or_card', 'wallet', 'phone', 'laptop_or_charger', 'bag', 'keys', 'books_or_notes', 'other')),
	CONSTRAINT "lost_found_posts_state_check" CHECK("lost_found_posts"."state" in ('open', 'resolved')),
	CONSTRAINT "lost_found_posts_date_check" CHECK("lost_found_posts"."date" glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	CONSTRAINT "lost_found_posts_verification_check" CHECK("lost_found_posts"."verification_detail" is null or "lost_found_posts"."type" = 'found'),
	CONSTRAINT "lost_found_posts_contact_check" CHECK("lost_found_posts"."phone" is not null or "lost_found_posts"."whatsapp" is not null or "lost_found_posts"."messenger" is not null),
	CONSTRAINT "lost_found_posts_renewals_check" CHECK("lost_found_posts"."renewals" between 0 and 1),
	CONSTRAINT "lost_found_posts_resolved_check" CHECK(("lost_found_posts"."state" = 'resolved') = ("lost_found_posts"."resolved_at" is not null))
);
--> statement-breakpoint
CREATE INDEX `lost_found_posts_status_id_idx` ON `lost_found_posts` (`status`,`id`);--> statement-breakpoint
CREATE INDEX `lost_found_posts_open_idx` ON `lost_found_posts` (`state`,`expires_at`);--> statement-breakpoint
CREATE INDEX `lost_found_posts_category_idx` ON `lost_found_posts` (`category`,`state`,`expires_at`);--> statement-breakpoint
CREATE INDEX `lost_found_posts_author_idx` ON `lost_found_posts` (`author_id`,`id`);--> statement-breakpoint
CREATE INDEX `lost_found_posts_resolved_idx` ON `lost_found_posts` (`resolved_at`);--> statement-breakpoint
CREATE INDEX `lost_found_posts_deleted_idx` ON `lost_found_posts` (`deleted_at`);
