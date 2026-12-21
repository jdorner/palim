CREATE TABLE `portal_uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`target` text NOT NULL,
	`field` text NOT NULL,
	`name` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_portal_uploads_user` ON `portal_uploads` (`user_id`);
--> statement-breakpoint
CREATE INDEX `idx_portal_uploads_created` ON `portal_uploads` (`created_at`);
--> statement-breakpoint
CREATE TABLE `portal_submissions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`workflow` text NOT NULL,
	`client_key` text NOT NULL,
	`run_id` text NOT NULL,
	`submitted_at` integer NOT NULL,
	CONSTRAINT `uq_portal_submissions_key` UNIQUE(`user_id`,`workflow`,`client_key`)
);
