-- Files and direct shares for resource sharing. Additive for existing data: every existing
-- resource_submissions row is copied as a link (kind 'link', same url), with its id kept, so
-- resource_requests.accepted_submission_id still points at it. The table is rebuilt because SQLite
-- cannot drop NOT NULL from `url` in place. D1 runs a migration in one transaction, so foreign keys
-- are deferred rather than switched off.
PRAGMA defer_foreign_keys = on;
--> statement-breakpoint
CREATE TABLE `__new_resource_submissions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`request_id` integer NOT NULL,
	`author_id` integer NOT NULL,
	`kind` text DEFAULT 'link' NOT NULL,
	`url` text,
	`note` text,
	`status` text DEFAULT 'pending_review' NOT NULL,
	`moderation_category` text,
	`moderation_flags` text,
	`moderation_confidence` real,
	`moderation_model` text,
	`moderation_appealed_at` integer,
	`rejected_at` integer,
	`received_at` integer,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	`deleted_by` integer,
	FOREIGN KEY (`request_id`) REFERENCES `resource_requests`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`deleted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "resource_submissions_status_check" CHECK("__new_resource_submissions"."status" in ('published', 'pending_review', 'rejected')),
	CONSTRAINT "resource_submissions_kind_check" CHECK(("__new_resource_submissions"."kind" = 'link' and "__new_resource_submissions"."url" is not null) or ("__new_resource_submissions"."kind" = 'file' and "__new_resource_submissions"."url" is null))
);
--> statement-breakpoint
INSERT INTO `__new_resource_submissions`("id", "request_id", "author_id", "kind", "url", "note", "status", "moderation_category", "moderation_flags", "moderation_confidence", "moderation_model", "moderation_appealed_at", "rejected_at", "received_at", "created_at", "deleted_at", "deleted_by") SELECT "id", "request_id", "author_id", 'link', "url", "note", "status", "moderation_category", "moderation_flags", "moderation_confidence", "moderation_model", "moderation_appealed_at", "rejected_at", NULL, "created_at", "deleted_at", "deleted_by" FROM `resource_submissions`;
--> statement-breakpoint
DROP TABLE `resource_submissions`;
--> statement-breakpoint
ALTER TABLE `__new_resource_submissions` RENAME TO `resource_submissions`;
--> statement-breakpoint
PRAGMA defer_foreign_keys = off;
--> statement-breakpoint
CREATE INDEX `resource_submissions_status_id_idx` ON `resource_submissions` (`status`,`id`);
--> statement-breakpoint
CREATE INDEX `resource_submissions_request_idx` ON `resource_submissions` (`request_id`,`id`);
--> statement-breakpoint
CREATE INDEX `resource_submissions_author_idx` ON `resource_submissions` (`author_id`,`request_id`);
--> statement-breakpoint
CREATE INDEX `users_admission_year_idx` ON `users` (`admission_year`,`id`);
--> statement-breakpoint
CREATE TABLE `resource_shares` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`author_id` integer NOT NULL,
	`kind` text NOT NULL,
	`url` text,
	`note` text,
	`status` text DEFAULT 'pending_review' NOT NULL,
	`moderation_category` text,
	`moderation_flags` text,
	`moderation_confidence` real,
	`moderation_model` text,
	`moderation_appealed_at` integer,
	`client_key` text NOT NULL,
	`expires_at` integer NOT NULL,
	`withdrawn_at` integer,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	`deleted_by` integer,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`deleted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "resource_shares_status_check" CHECK("resource_shares"."status" in ('published', 'pending_review', 'rejected')),
	CONSTRAINT "resource_shares_kind_check" CHECK(("resource_shares"."kind" = 'link' and "resource_shares"."url" is not null) or ("resource_shares"."kind" = 'file' and "resource_shares"."url" is null))
);
--> statement-breakpoint
CREATE INDEX `resource_shares_status_id_idx` ON `resource_shares` (`status`,`id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `resource_shares_client_key_idx` ON `resource_shares` (`author_id`,`client_key`);
--> statement-breakpoint
CREATE INDEX `resource_shares_author_idx` ON `resource_shares` (`author_id`,`id`);
--> statement-breakpoint
CREATE INDEX `resource_shares_created_idx` ON `resource_shares` (`created_at`);
--> statement-breakpoint
CREATE TABLE `resource_share_recipients` (
	`share_id` integer NOT NULL,
	`recipient_id` integer NOT NULL,
	`opened_at` integer,
	`received_at` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`share_id`, `recipient_id`),
	FOREIGN KEY (`share_id`) REFERENCES `resource_shares`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`recipient_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `resource_share_recipients_recipient_idx` ON `resource_share_recipients` (`recipient_id`,`share_id`);
--> statement-breakpoint
CREATE TABLE `resource_files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`uploader_id` integer,
	`purpose` text NOT NULL,
	`request_id` integer,
	`submission_id` integer,
	`share_id` integer,
	`object_key` text NOT NULL,
	`name` text NOT NULL,
	`content_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`upload_expires_at` integer NOT NULL,
	`stored_at` integer,
	`attached_at` integer,
	`purge_after` integer,
	`purged_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`uploader_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`request_id`) REFERENCES `resource_requests`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`submission_id`) REFERENCES `resource_submissions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`share_id`) REFERENCES `resource_shares`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "resource_files_status_check" CHECK("resource_files"."status" in ('pending', 'stored', 'failed', 'purged')),
	CONSTRAINT "resource_files_purpose_check" CHECK("resource_files"."purpose" in ('submission', 'share')),
	CONSTRAINT "resource_files_size_check" CHECK("resource_files"."size_bytes" > 0),
	CONSTRAINT "resource_files_parent_check" CHECK("resource_files"."submission_id" is null or "resource_files"."share_id" is null)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `resource_files_object_key_idx` ON `resource_files` (`object_key`);
--> statement-breakpoint
CREATE INDEX `resource_files_submission_idx` ON `resource_files` (`submission_id`);
--> statement-breakpoint
CREATE INDEX `resource_files_share_idx` ON `resource_files` (`share_id`);
--> statement-breakpoint
CREATE INDEX `resource_files_uploader_idx` ON `resource_files` (`uploader_id`,`status`);
--> statement-breakpoint
CREATE INDEX `resource_files_purge_idx` ON `resource_files` (`status`,`purge_after`);
--> statement-breakpoint
CREATE INDEX `resource_files_upload_expiry_idx` ON `resource_files` (`status`,`upload_expires_at`);
