CREATE TABLE `spotlights` (
	`repo_id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`original_id` text NOT NULL,
	`synced_tree` text NOT NULL,
	`synced_head` text NOT NULL,
	`stopping` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `repos` ADD `spotlight_testing` integer DEFAULT false NOT NULL;