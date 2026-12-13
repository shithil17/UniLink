CREATE TABLE `chat_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`author_id` integer NOT NULL,
	`program_code` text NOT NULL,
	`body` text NOT NULL,
	`reply_to_id` integer,
	`client_id` text NOT NULL,
	`status` text DEFAULT 'pending_review' NOT NULL,
	`moderation_category` text,
	`moderation_flags` text,
	`moderation_confidence` real,
	`moderation_model` text,
	`moderation_appealed_at` integer,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	`deleted_by` integer,
	FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`deleted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "chat_messages_status_check" CHECK("chat_messages"."status" in ('published', 'pending_review', 'rejected'))
);
--> statement-breakpoint
CREATE INDEX `chat_messages_status_id_idx` ON `chat_messages` (`status`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `chat_messages_client_idx` ON `chat_messages` (`author_id`,`client_id`);--> statement-breakpoint
CREATE INDEX `chat_messages_room_idx` ON `chat_messages` (`program_code`,`id`);--> statement-breakpoint
CREATE INDEX `chat_messages_created_idx` ON `chat_messages` (`created_at`);--> statement-breakpoint
CREATE TABLE `chat_mutes` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`muted_by` integer,
	`reason` text NOT NULL,
	`muted_at` integer NOT NULL,
	`expires_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`muted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `chat_reactions` (
	`message_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`reaction` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`message_id`, `user_id`),
	FOREIGN KEY (`message_id`) REFERENCES `chat_messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chat_reactions_reaction_check" CHECK("chat_reactions"."reaction" in ('like', 'love', 'haha', 'wow', 'sad', 'angry'))
);
