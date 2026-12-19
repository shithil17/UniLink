-- Rides: the AI Auto-Pilot rules table (driver voice/text commands parsed into match rules).
CREATE TABLE `ride_auto_pilot_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`driver_id` integer NOT NULL,
	`raw_transcript` text NOT NULL,
	`summary` text NOT NULL,
	`destination_keywords_json` text DEFAULT '[]' NOT NULL,
	`pickup_keywords_json` text,
	`min_fare_bdt` integer,
	`ride_type` text,
	`window_start_epoch` integer,
	`window_end_epoch` integer,
	`action_mode` text DEFAULT 'auto_accept' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`matched_ride_id` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`driver_id`) REFERENCES `ride_users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`matched_ride_id`) REFERENCES `rides`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ride_autopilot_driver_status_idx` ON `ride_auto_pilot_rules` (`driver_id`,`status`);--> statement-breakpoint
CREATE INDEX `ride_autopilot_status_window_idx` ON `ride_auto_pilot_rules` (`status`,`window_start_epoch`,`window_end_epoch`);
