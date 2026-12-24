ALTER TABLE `portal_submissions` ADD `title` text DEFAULT '' NOT NULL;
--> statement-breakpoint
UPDATE `portal_submissions` SET `title` = `workflow`;
--> statement-breakpoint
DELETE FROM `portal_submissions` WHERE `run_id` NOT IN (SELECT `id` FROM `workflow_runs`);
--> statement-breakpoint
CREATE INDEX `idx_portal_submissions_run` ON `portal_submissions` (`run_id`);
--> statement-breakpoint
CREATE INDEX `idx_portal_submissions_user` ON `portal_submissions` (`user_id`,`submitted_at`);
--> statement-breakpoint
CREATE TABLE `portal_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`submission_id` text NOT NULL,
	`body` text NOT NULL,
	`files` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_portal_messages_submission` ON `portal_messages` (`submission_id`,`created_at`);
