-- Course chat notifications: a person's "Notifications off" switch per room (only the off rows are
-- stored), and at most one unread mention or reply row per person per room. Hand-written: the
-- drizzle snapshots are stale.
CREATE TABLE `chat_room_notifications_off` (
	`user_id` integer NOT NULL,
	`room_key` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `room_key`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `chat_room_notifications_off_created_idx` ON `chat_room_notifications_off` (`created_at`);
--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_chat_unread_uq` ON `notifications` (`user_id`, json_extract(`payload`, '$.roomKey')) WHERE `type` = 'chat_mentioned' AND `read_at` IS NULL;
