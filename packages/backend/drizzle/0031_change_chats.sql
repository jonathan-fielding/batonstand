-- Chats can belong to a whole change instead of one workspace. Rebuilt with foreign keys off
-- (see runMigrations), so dropping the old table deletes no chat's events.
CREATE TABLE `__new_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text,
	`change_id` text,
	`agent_type` text NOT NULL,
	`model` text,
	`title` text,
	`status` text DEFAULT 'idle' NOT NULL,
	`harness_session_id` text,
	`queue_paused` integer DEFAULT false NOT NULL,
	`usage_limit` text,
	`closed_at` integer,
	`unread` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`change_id`) REFERENCES `changes`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "sessions_owner_check" CHECK(("__new_sessions"."workspace_id" is null) <> ("__new_sessions"."change_id" is null)),
	CONSTRAINT "sessions_status_check" CHECK("__new_sessions"."status" in ('idle', 'running', 'waiting_for_user', 'error'))
);
--> statement-breakpoint
INSERT INTO `__new_sessions`("id", "workspace_id", "change_id", "agent_type", "model", "title", "status", "harness_session_id", "queue_paused", "usage_limit", "closed_at", "unread", "created_at", "updated_at") SELECT "id", "workspace_id", NULL, "agent_type", "model", "title", "status", "harness_session_id", "queue_paused", "usage_limit", "closed_at", "unread", "created_at", "updated_at" FROM `sessions`;--> statement-breakpoint
DROP TABLE `sessions`;--> statement-breakpoint
ALTER TABLE `__new_sessions` RENAME TO `sessions`;--> statement-breakpoint
CREATE INDEX `sessions_workspace_id_idx` ON `sessions` (`workspace_id`);--> statement-breakpoint
CREATE INDEX `sessions_change_id_idx` ON `sessions` (`change_id`);