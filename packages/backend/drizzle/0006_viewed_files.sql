CREATE TABLE `viewed_files` (
	`workspace_id` text NOT NULL,
	`path` text NOT NULL,
	`version` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `path`),
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
