ALTER TABLE `workflow_versions` ADD `number` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `workflow_versions` SET `number` = (
	SELECT count(*) FROM `workflow_versions` AS `earlier`
	WHERE `earlier`.`workflow_name` = `workflow_versions`.`workflow_name`
		AND (`earlier`.`created_at`, `earlier`.`id`) <= (`workflow_versions`.`created_at`, `workflow_versions`.`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_workflow_versions_name_number` ON `workflow_versions` (`workflow_name`,`number`);
