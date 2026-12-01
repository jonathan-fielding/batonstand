CREATE TABLE `repos` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`root_path` text NOT NULL,
	`remote_url` text,
	`default_branch` text DEFAULT 'main' NOT NULL,
	`display_order` integer DEFAULT 0 NOT NULL,
	`hidden` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `repos_root_path_unique` ON `repos` (`root_path`);--> statement-breakpoint
CREATE TABLE `session_events` (
	`session_id` text NOT NULL,
	`session_index` integer NOT NULL,
	`event_id` text NOT NULL,
	`event_type` text NOT NULL,
	`content` text NOT NULL,
	`received_at` integer NOT NULL,
	`reverted_at` integer,
	PRIMARY KEY(`session_id`, `session_index`),
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "session_events_type_check" CHECK("session_events"."event_type" in ('userMessage', 'agent', 'checkpointCreated'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_events_session_event_unique` ON `session_events` (`session_id`,`event_id`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`agent_type` text NOT NULL,
	`model` text,
	`title` text,
	`status` text DEFAULT 'idle' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "sessions_status_check" CHECK("sessions"."status" in ('idle', 'running', 'waiting_for_user', 'error'))
);
--> statement-breakpoint
CREATE INDEX `sessions_workspace_id_idx` ON `sessions` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`repo_id` text NOT NULL,
	`name` text NOT NULL,
	`branch` text NOT NULL,
	`directory_path` text NOT NULL,
	`state` text DEFAULT 'initializing' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`archived_at` integer,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "workspaces_state_check" CHECK("workspaces"."state" in ('initializing', 'setting_up', 'ready', 'failed', 'archived'))
);
--> statement-breakpoint
CREATE INDEX `workspaces_repo_id_idx` ON `workspaces` (`repo_id`);