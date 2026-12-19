-- Course chat rooms. Additive and in place: the columns are added with ALTER TABLE ... ADD, never a
-- table rebuild, because a rebuild of chat_messages would cascade-delete chat_reactions. Existing
-- rows are program-room messages with the 24-hour life they were sent under.
ALTER TABLE `chat_messages` ADD `room_key` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `chat_messages` ADD `expires_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `chat_messages` SET `room_key` = 'program:' || `program_code`, `expires_at` = `created_at` + 86400000;--> statement-breakpoint
DROP INDEX `chat_messages_room_idx`;--> statement-breakpoint
DROP INDEX `chat_messages_created_idx`;--> statement-breakpoint
CREATE INDEX `chat_messages_room_key_idx` ON `chat_messages` (`room_key`,`id`);--> statement-breakpoint
CREATE INDEX `chat_messages_expires_idx` ON `chat_messages` (`expires_at`);
