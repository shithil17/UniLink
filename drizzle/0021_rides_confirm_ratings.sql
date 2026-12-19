-- Rides: one rating per side per trip, the 60-second confirmation window for Auto-Pilot matches,
-- and a flag on bids that Auto-Pilot placed (so a won auto-bid also needs the driver to confirm).
ALTER TABLE `rides` ADD `passenger_rating` integer;--> statement-breakpoint
ALTER TABLE `rides` ADD `driver_rating` integer;--> statement-breakpoint
ALTER TABLE `rides` ADD `confirm_deadline` integer;--> statement-breakpoint
ALTER TABLE `rides` ADD `passenger_confirmed_at` integer;--> statement-breakpoint
ALTER TABLE `rides` ADD `driver_confirmed_at` integer;--> statement-breakpoint
ALTER TABLE `rides` ADD `cancel_reason` text;--> statement-breakpoint
ALTER TABLE `ride_bids` ADD `is_auto` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `rides_confirm_idx` ON `rides` (`status`,`confirm_deadline`);
