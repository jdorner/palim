ALTER TABLE `users` ADD `email` text;--> statement-breakpoint
ALTER TABLE `users` ADD `notify_channel` text;--> statement-breakpoint
ALTER TABLE `hitl_tasks` ADD `notify` integer DEFAULT true NOT NULL;--> statement-breakpoint
CREATE TABLE `hitl_notifications` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` text NOT NULL,
	`user_id` text NOT NULL,
	`reason` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_hitl_notifications_next` ON `hitl_notifications` (`next_attempt_at`);
