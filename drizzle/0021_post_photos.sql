-- Photos of any post type (after 0020_rides_module.sql). One row per stored R2 object.
-- Written by hand like 0019 and 0020: drizzle-kit's snapshot does not know the tables those added, so
-- `db:generate` would re-emit them. `target_type` is the post type key and `target_id` the post's id;
-- there is no foreign key because each post type has its own table.

CREATE TABLE `post_photos` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`target_type` text NOT NULL,
	`target_id` integer NOT NULL,
	`key` text NOT NULL,
	`position` integer NOT NULL,
	`width` integer NOT NULL,
	`height` integer NOT NULL,
	`bytes` integer NOT NULL,
	CONSTRAINT "post_photos_position_check" CHECK("post_photos"."position" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `post_photos_key_unique` ON `post_photos` (`key`);--> statement-breakpoint
CREATE INDEX `post_photos_target_idx` ON `post_photos` (`target_type`,`target_id`);
