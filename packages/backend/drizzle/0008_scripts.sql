ALTER TABLE `repos` ADD `archive_script` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `run_script` text;--> statement-breakpoint
ALTER TABLE `repos` ADD `run_mode` text DEFAULT 'concurrent' NOT NULL;--> statement-breakpoint
ALTER TABLE `repos` ADD `actions` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `terminals` ADD `action_id` text;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `port` integer;--> statement-breakpoint
-- Workspaces made before this get their ports now.
UPDATE `workspaces` SET `port` = 55000 + 10 * (SELECT count(*) FROM `workspaces` AS `earlier` WHERE `earlier`.rowid < `workspaces`.rowid);
