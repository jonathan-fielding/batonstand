ALTER TABLE `repos` ADD `file_include_globs` text;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `target_branch` text DEFAULT 'main' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `error` text;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `warnings` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `init_log_path` text;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `tracked_file_count` integer;