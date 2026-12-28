DROP TABLE `sidebar_groups`;--> statement-breakpoint
DROP TABLE `sidebar_sections`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_repos` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'repository' NOT NULL,
	`root_path` text NOT NULL,
	`remote_url` text,
	`default_branch` text DEFAULT 'main' NOT NULL,
	`setup_script` text,
	`archive_script` text,
	`run_script` text,
	`preview_urls` text DEFAULT '[]' NOT NULL,
	`run_mode` text DEFAULT 'concurrent' NOT NULL,
	`actions` text DEFAULT '[]' NOT NULL,
	`excluded_mcp_servers` text DEFAULT '[]' NOT NULL,
	`excluded_extensions` text DEFAULT '[]' NOT NULL,
	`spotlight_testing` integer DEFAULT false NOT NULL,
	`delete_branch_on_archive` integer,
	`archive_on_merge` integer,
	`prompts` text DEFAULT '{}' NOT NULL,
	`file_include_globs` text,
	`display_order` integer DEFAULT 0 NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_repos`("id", "name", "kind", "root_path", "remote_url", "default_branch", "setup_script", "archive_script", "run_script", "preview_urls", "run_mode", "actions", "excluded_mcp_servers", "excluded_extensions", "spotlight_testing", "delete_branch_on_archive", "archive_on_merge", "prompts", "file_include_globs", "display_order", "hidden", "created_at", "updated_at") SELECT "id", "name", "kind", "root_path", "remote_url", "default_branch", "setup_script", "archive_script", "run_script", "preview_urls", "run_mode", "actions", "excluded_mcp_servers", "excluded_extensions", "spotlight_testing", "delete_branch_on_archive", "archive_on_merge", "prompts", "file_include_globs", "display_order", "hidden", "created_at", "updated_at" FROM `repos`;--> statement-breakpoint
DROP TABLE `repos`;--> statement-breakpoint
ALTER TABLE `__new_repos` RENAME TO `repos`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `repos_root_path_unique` ON `repos` (`root_path`);--> statement-breakpoint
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
	`manual_status` text,
	`last_activity_at` integer,
	`last_viewed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`archived_at` integer,
	`archive` text,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`change_id`) REFERENCES `changes`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "workspaces_state_check" CHECK("__new_workspaces"."state" in ('initializing', 'setting_up', 'ready', 'failed', 'archived'))
);
--> statement-breakpoint
INSERT INTO `__new_workspaces`("id", "repo_id", "change_id", "change_position", "depends_on", "name", "title", "branch", "directory_path", "target_branch", "state", "error", "warnings", "init_log_path", "setup_log_path", "tracked_file_count", "port", "manual_status", "last_activity_at", "last_viewed_at", "created_at", "updated_at", "archived_at", "archive") SELECT "id", "repo_id", "change_id", "change_position", "depends_on", "name", "title", "branch", "directory_path", "target_branch", "state", "error", "warnings", "init_log_path", "setup_log_path", "tracked_file_count", "port", "manual_status", "last_activity_at", "last_viewed_at", "created_at", "updated_at", "archived_at", "archive" FROM `workspaces`;--> statement-breakpoint
DROP TABLE `workspaces`;--> statement-breakpoint
ALTER TABLE `__new_workspaces` RENAME TO `workspaces`;--> statement-breakpoint
CREATE INDEX `workspaces_repo_id_idx` ON `workspaces` (`repo_id`);--> statement-breakpoint
CREATE INDEX `workspaces_change_id_idx` ON `workspaces` (`change_id`);