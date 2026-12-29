CREATE TABLE `workflow_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`workflow_name` text NOT NULL,
	`hash` text NOT NULL,
	`definition` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_workflow_versions_name_hash` ON `workflow_versions` (`workflow_name`,`hash`);
--> statement-breakpoint
ALTER TABLE `workflow_runs` ADD `version_id` text;
--> statement-breakpoint
CREATE INDEX `idx_workflow_runs_version` ON `workflow_runs` (`version_id`);
