CREATE TABLE `workflow_bindings` (
	`workflow_name` text PRIMARY KEY NOT NULL,
	`approved_version_id` text,
	`auto_start` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE `workflow_versions` ADD `approved_by` text;
--> statement-breakpoint
ALTER TABLE `workflow_versions` ADD `approved_at` integer;
--> statement-breakpoint
ALTER TABLE `workflow_versions` ADD `origin` text;
--> statement-breakpoint
ALTER TABLE `workflow_runs` ADD `test_run` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `user_sessions` ADD `origin` text DEFAULT 'login' NOT NULL;
