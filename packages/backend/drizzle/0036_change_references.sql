CREATE TABLE `change_references` (
	`id` text PRIMARY KEY NOT NULL,
	`change_id` text NOT NULL,
	`repo_id` text NOT NULL,
	`ref` text,
	`commit_sha` text,
	`path` text NOT NULL,
	`error` text,
	`created_at` integer NOT NULL,
	`fetched_at` integer,
	FOREIGN KEY (`change_id`) REFERENCES `changes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `change_references_change_repo` ON `change_references` (`change_id`,`repo_id`);