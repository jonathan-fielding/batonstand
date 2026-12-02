CREATE TABLE `sidebar_groups` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`icon` text,
	`sort_order` real DEFAULT 0 NOT NULL,
	`collapsed` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `repos` ADD `group_id` text REFERENCES sidebar_groups(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `repos` ADD `group_sort_order` real DEFAULT 0 NOT NULL;