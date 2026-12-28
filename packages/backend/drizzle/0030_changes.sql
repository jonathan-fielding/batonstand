-- Every workspace gets a change of its own, with the workspace's id, so nothing else has to be
-- looked up. Tables are rebuilt with foreign keys off (see runMigrations), so dropping the old
-- ones deletes nothing that points at them.
CREATE TABLE `changes` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text,
	`goal` text,
	`branch` text,
	`manual_status` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`archived_at` integer
);
--> statement-breakpoint
CREATE TABLE `change_refs` (
	`change_id` text NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	`url` text NOT NULL,
	`title` text,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`change_id`, `kind`, `key`),
	FOREIGN KEY (`change_id`) REFERENCES `changes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `changes` (`id`, `branch`, `created_at`, `updated_at`, `archived_at`)
SELECT `id`, `branch`, `created_at`, `updated_at`, `archived_at` FROM `workspaces`;
--> statement-breakpoint
CREATE TABLE `__new_workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`repo_id` text NOT NULL,
	`change_id` text NOT NULL,
	`change_position` real DEFAULT 0 NOT NULL,
	`depends_on` text,
	`name` text NOT NULL,
	`title` text,
	`branch` text NOT NULL,
	`directory_path` text NOT NULL,
	`target_branch` text DEFAULT 'main' NOT NULL,
	`state` text DEFAULT 'initializing' NOT NULL,
	`error` text,
	`warnings` text DEFAULT '[]' NOT NULL,
	`init_log_path` text,
	`setup_log_path` text,
	`tracked_file_count` integer,
	`port` integer,
	`pinned_at` integer,
	`section_id` text,
	`manual_status` text,
	`sort_order` real DEFAULT 0 NOT NULL,
	`last_activity_at` integer,
	`last_viewed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`archived_at` integer,
	`archive` text,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`change_id`) REFERENCES `changes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`section_id`) REFERENCES `sidebar_sections`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "workspaces_state_check" CHECK("__new_workspaces"."state" in ('initializing', 'setting_up', 'ready', 'failed', 'archived'))
);
--> statement-breakpoint
INSERT INTO `__new_workspaces` ("id", "repo_id", "change_id", "change_position", "depends_on", "name", "title", "branch", "directory_path", "target_branch", "state", "error", "warnings", "init_log_path", "setup_log_path", "tracked_file_count", "port", "pinned_at", "section_id", "manual_status", "sort_order", "last_activity_at", "last_viewed_at", "created_at", "updated_at", "archived_at", "archive")
SELECT "id", "repo_id", "id", 0, NULL, "name", "title", "branch", "directory_path", "target_branch", "state", "error", "warnings", "init_log_path", "setup_log_path", "tracked_file_count", "port", "pinned_at", "section_id", "manual_status", "sort_order", "last_activity_at", "last_viewed_at", "created_at", "updated_at", "archived_at", "archive" FROM `workspaces`;
--> statement-breakpoint
DROP TABLE `workspaces`;
--> statement-breakpoint
ALTER TABLE `__new_workspaces` RENAME TO `workspaces`;
--> statement-breakpoint
CREATE INDEX `workspaces_repo_id_idx` ON `workspaces` (`repo_id`);
--> statement-breakpoint
CREATE INDEX `workspaces_section_id_idx` ON `workspaces` (`section_id`);
--> statement-breakpoint
CREATE INDEX `workspaces_change_id_idx` ON `workspaces` (`change_id`);
