-- Files, photos and voice notes in course rooms. Bytes live in the private R2 bucket under "chat/";
-- this table holds who sent what, where, and when it may be deleted. Hand-written: the drizzle
-- snapshots are stale.
CREATE TABLE `chat_files` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`uploader_id` integer,
	`room_key` text NOT NULL,
	`message_id` integer,
	`kind` text NOT NULL,
	`object_key` text NOT NULL,
	`name` text NOT NULL,
	`content_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`width` integer,
	`height` integer,
	`duration_ms` integer,
	`status` text DEFAULT 'pending' NOT NULL,
	`upload_expires_at` integer NOT NULL,
	`stored_at` integer,
	`attached_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`uploader_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`message_id`) REFERENCES `chat_messages`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "chat_files_kind_check" CHECK("chat_files"."kind" in ('file', 'image', 'voice')),
	CONSTRAINT "chat_files_status_check" CHECK("chat_files"."status" in ('pending', 'stored', 'failed')),
	CONSTRAINT "chat_files_size_check" CHECK("chat_files"."size_bytes" > 0),
	CONSTRAINT "chat_files_stored_check" CHECK("chat_files"."message_id" is null or "chat_files"."status" = 'stored'),
	CONSTRAINT "chat_files_dims_check" CHECK("chat_files"."kind" <> 'image' or "chat_files"."status" <> 'stored' or ("chat_files"."width" > 0 and "chat_files"."height" > 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `chat_files_object_key_idx` ON `chat_files` (`object_key`);--> statement-breakpoint
CREATE INDEX `chat_files_message_idx` ON `chat_files` (`message_id`);--> statement-breakpoint
CREATE INDEX `chat_files_uploader_idx` ON `chat_files` (`uploader_id`,`status`);--> statement-breakpoint
CREATE INDEX `chat_files_unsent_idx` ON `chat_files` (`upload_expires_at`) WHERE "chat_files"."message_id" is null;
