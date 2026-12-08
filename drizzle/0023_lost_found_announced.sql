-- Lost and found: when a found post's possible-match notices went out (after 0022_lost_found.sql).
-- Written by hand like 0019 to 0022. Null means not announced yet; the notice is sent once, guarded by
-- `UPDATE ... WHERE announced_at IS NULL`, so an approve, edit and approve again does not tell people twice.

ALTER TABLE `lost_found_posts` ADD `announced_at` integer;--> statement-breakpoint
-- Found posts already published were announced when they went live.
UPDATE `lost_found_posts` SET `announced_at` = `updated_at` WHERE `type` = 'found' AND `status` = 'published';
