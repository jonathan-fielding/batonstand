ALTER TABLE `sessions` ADD `closed_at` integer;--> statement-breakpoint
ALTER TABLE `sessions` ADD `unread` integer DEFAULT false NOT NULL;