CREATE TABLE `workflow_webhook_calls` (
	`run_id` text PRIMARY KEY NOT NULL,
	`call_id` text NOT NULL,
	`response` text
);
--> statement-breakpoint
CREATE INDEX `idx_workflow_webhook_calls_call` ON `workflow_webhook_calls` (`call_id`);
