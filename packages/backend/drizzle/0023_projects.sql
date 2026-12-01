CREATE TABLE `project_repos` (
	`project_id` text NOT NULL,
	`repo_id` text NOT NULL,
	`position` integer NOT NULL,
	PRIMARY KEY(`project_id`, `repo_id`),
	FOREIGN KEY (`project_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `workspace_checkouts` (
	`workspace_id` text NOT NULL,
	`folder` text NOT NULL,
	`repo_id` text NOT NULL,
	`branch` text NOT NULL,
	`target_branch` text NOT NULL,
	`position` integer NOT NULL,
	`archive` text,
	PRIMARY KEY(`workspace_id`, `folder`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `repos` ADD `kind` text DEFAULT 'repository' NOT NULL;