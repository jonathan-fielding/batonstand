CREATE TABLE `pull_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`github_repo` text NOT NULL,
	`number` integer NOT NULL,
	`url` text NOT NULL,
	`linked_by` text NOT NULL,
	`linked_at` integer NOT NULL,
	`title` text,
	`state` text,
	`draft` integer,
	`head_ref` text,
	`base_ref` text,
	`fetched_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pull_requests_workspace_pr_unique` ON `pull_requests` (`workspace_id`,`github_repo`,`number`);