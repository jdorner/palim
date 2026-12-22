CREATE TABLE `hitl_task_files` (
	`task_id` text NOT NULL,
	`id` text NOT NULL,
	`path` text NOT NULL,
	`name` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	PRIMARY KEY(`task_id`, `id`)
);
