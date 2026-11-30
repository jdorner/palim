DROP INDEX IF EXISTS `idx_workflow_runs_name`;--> statement-breakpoint
CREATE INDEX `idx_workflow_runs_name_created` ON `workflow_runs` (`workflow_name`,`created_at`);
