CREATE TABLE `sidebar_sections` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`icon` text,
	`sort_order` real DEFAULT 0 NOT NULL,
	`collapsed` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `workspaces` ADD `pinned_at` integer;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `section_id` text REFERENCES sidebar_sections(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `sort_order` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `last_activity_at` integer;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `last_viewed_at` integer;--> statement-breakpoint
CREATE INDEX `workspaces_section_id_idx` ON `workspaces` (`section_id`);