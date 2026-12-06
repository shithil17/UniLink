-- The earlier prototype `rides` table (seat-listing stub) is replaced by the confirmed-trips table below.
DROP TABLE IF EXISTS `rides`;--> statement-breakpoint
CREATE TABLE `ride_bids` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`request_id` integer NOT NULL,
	`driver_id` integer NOT NULL,
	`counter_fare_bdt` integer NOT NULL,
	`note` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`request_id`) REFERENCES `ride_requests`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`driver_id`) REFERENCES `ride_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ride_bids_request_driver_uq` ON `ride_bids` (`request_id`,`driver_id`);--> statement-breakpoint
CREATE INDEX `ride_bids_driver_idx` ON `ride_bids` (`driver_id`,`status`);--> statement-breakpoint
CREATE TABLE `ride_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ride_id` integer NOT NULL,
	`sender_id` integer NOT NULL,
	`body` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`ride_id`) REFERENCES `rides`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sender_id`) REFERENCES `ride_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ride_messages_ride_idx` ON `ride_messages` (`ride_id`,`id`);--> statement-breakpoint
CREATE TABLE `ride_offers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`driver_id` integer NOT NULL,
	`origin_label` text NOT NULL,
	`origin_lat` real NOT NULL,
	`origin_lng` real NOT NULL,
	`destination_label` text NOT NULL,
	`destination_lat` real NOT NULL,
	`destination_lng` real NOT NULL,
	`distance_km` real NOT NULL,
	`vehicle_type` text NOT NULL,
	`seats_total` integer NOT NULL,
	`seats_available` integer NOT NULL,
	`departure_at` integer NOT NULL,
	`per_seat_fare_bdt` integer NOT NULL,
	`note` text,
	`status` text DEFAULT 'open' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`driver_id`) REFERENCES `ride_users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ride_offers_seats_chk" CHECK("ride_offers"."seats_available" >= 0 AND "ride_offers"."seats_available" <= "ride_offers"."seats_total")
);
--> statement-breakpoint
CREATE INDEX `ride_offers_feed_idx` ON `ride_offers` (`status`,`departure_at`);--> statement-breakpoint
CREATE INDEX `ride_offers_driver_idx` ON `ride_offers` (`driver_id`,`status`);--> statement-breakpoint
CREATE TABLE `ride_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`passenger_id` integer NOT NULL,
	`pickup_label` text NOT NULL,
	`pickup_lat` real NOT NULL,
	`pickup_lng` real NOT NULL,
	`destination_label` text NOT NULL,
	`destination_lat` real NOT NULL,
	`destination_lng` real NOT NULL,
	`distance_km` real NOT NULL,
	`ride_type` text NOT NULL,
	`timing_mode` text NOT NULL,
	`scheduled_at` integer,
	`offered_fare_bdt` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`passenger_id`) REFERENCES `ride_users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ride_requests_feed_idx` ON `ride_requests` (`status`,`ride_type`,`created_at`);--> statement-breakpoint
CREATE INDEX `ride_requests_passenger_idx` ON `ride_requests` (`passenger_id`,`status`);--> statement-breakpoint
CREATE TABLE `ride_users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`student_id` text NOT NULL,
	`email` text NOT NULL,
	`phone` text NOT NULL,
	`vehicle_type` text,
	`vehicle_model` text,
	`plate_number` text,
	`rating` real DEFAULT 5 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ride_users_student_id_unique` ON `ride_users` (`student_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ride_users_email_unique` ON `ride_users` (`email`);--> statement-breakpoint
CREATE TABLE `rides` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`request_id` integer,
	`offer_id` integer,
	`passenger_id` integer NOT NULL,
	`driver_id` integer NOT NULL,
	`agreed_fare_bdt` integer NOT NULL,
	`ride_type` text NOT NULL,
	`pickup_label` text NOT NULL,
	`pickup_lat` real NOT NULL,
	`pickup_lng` real NOT NULL,
	`destination_label` text NOT NULL,
	`destination_lat` real NOT NULL,
	`destination_lng` real NOT NULL,
	`distance_km` real NOT NULL,
	`scheduled_at` integer,
	`status` text DEFAULT 'matched' NOT NULL,
	`cancelled_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`request_id`) REFERENCES `ride_requests`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`offer_id`) REFERENCES `ride_offers`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`passenger_id`) REFERENCES `ride_users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`driver_id`) REFERENCES `ride_users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cancelled_by`) REFERENCES `ride_users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "rides_source_chk" CHECK(("rides"."request_id" IS NULL) <> ("rides"."offer_id" IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rides_request_uq` ON `rides` (`request_id`);--> statement-breakpoint
CREATE INDEX `rides_passenger_idx` ON `rides` (`passenger_id`,`status`);--> statement-breakpoint
CREATE INDEX `rides_driver_idx` ON `rides` (`driver_id`,`status`);