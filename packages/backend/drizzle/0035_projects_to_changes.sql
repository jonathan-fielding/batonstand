-- A project's workspace becomes a change of one workspace per repository, on the same folders and branches.
CREATE TABLE `__project_split` (`old_id` text NOT NULL, `repo_id` text NOT NULL, `folder` text NOT NULL, `position` integer NOT NULL, `new_id` text NOT NULL, `first` integer DEFAULT 0 NOT NULL);
--> statement-breakpoint
INSERT INTO `__project_split` (`old_id`, `repo_id`, `folder`, `position`, `new_id`)
SELECT c.`workspace_id`, c.`repo_id`, c.`folder`, c.`position`,
  lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' ||
  substr('89ab', 1 + abs(random()) % 4, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6)))
FROM `workspace_checkouts` c
JOIN `workspaces` w ON w.`id` = c.`workspace_id`
JOIN `repos` r ON r.`id` = w.`repo_id`
JOIN `repos` cr ON cr.`id` = c.`repo_id`
WHERE r.`kind` = 'project';
--> statement-breakpoint
UPDATE `__project_split` SET `first` = 1 WHERE `new_id` IN (
  SELECT (SELECT s2.`new_id` FROM `__project_split` s2 WHERE s2.`old_id` = s.`old_id` ORDER BY s2.`position`, s2.`folder` LIMIT 1)
  FROM `__project_split` s
);
--> statement-breakpoint
UPDATE `changes` SET
  `title` = coalesce(`title`, (SELECT coalesce(w.`title`, w.`name`) FROM `workspaces` w WHERE w.`change_id` = `changes`.`id` AND w.`id` IN (SELECT `old_id` FROM `__project_split`) LIMIT 1)),
  `breaking` = '[]'
WHERE `id` IN (SELECT w.`change_id` FROM `workspaces` w WHERE w.`id` IN (SELECT `old_id` FROM `__project_split`));
--> statement-breakpoint
INSERT INTO `workspaces` (`id`, `repo_id`, `change_id`, `change_position`, `depends_on`, `name`, `title`, `branch`, `directory_path`, `target_branch`, `state`, `error`, `warnings`, `init_log_path`, `setup_log_path`, `tracked_file_count`, `port`, `manual_status`, `last_activity_at`, `last_viewed_at`, `created_at`, `updated_at`, `archived_at`, `archive`)
SELECT s.`new_id`, s.`repo_id`, w.`change_id`, w.`change_position` + s.`position`, NULL, s.`folder`, NULL, c.`branch`,
  w.`directory_path` || '/' || s.`folder`, c.`target_branch`, w.`state`, w.`error`, w.`warnings`,
  CASE WHEN s.`first` = 1 THEN w.`init_log_path` END, CASE WHEN s.`first` = 1 THEN w.`setup_log_path` END, NULL,
  CASE WHEN s.`first` = 1 THEN w.`port` END, w.`manual_status`, w.`last_activity_at`, w.`last_viewed_at`,
  w.`created_at`, w.`updated_at`, w.`archived_at`,
  -- The files saved on archiving were named after the old workspace: restoring starts from the saved commit.
  CASE WHEN c.`archive` IS NOT NULL THEN json_set(c.`archive`, '$.files', json('false')) END
FROM `__project_split` s
JOIN `workspaces` w ON w.`id` = s.`old_id`
JOIN `workspace_checkouts` c ON c.`workspace_id` = s.`old_id` AND c.`folder` = s.`folder`;
--> statement-breakpoint
UPDATE `sessions` SET `workspace_id` = (SELECT s.`new_id` FROM `__project_split` s WHERE s.`old_id` = `sessions`.`workspace_id` AND s.`first` = 1)
WHERE `workspace_id` IN (SELECT `old_id` FROM `__project_split`);
--> statement-breakpoint
UPDATE `artifacts` SET `workspace_id` = (SELECT s.`new_id` FROM `__project_split` s WHERE s.`old_id` = `artifacts`.`workspace_id` AND s.`first` = 1)
WHERE `workspace_id` IN (SELECT `old_id` FROM `__project_split`);
--> statement-breakpoint
UPDATE `pull_requests` SET `workspace_id` = coalesce(
  (SELECT s.`new_id` FROM `__project_split` s JOIN `repos` r ON r.`id` = s.`repo_id`
    WHERE s.`old_id` = `pull_requests`.`workspace_id` AND r.`remote_url` IS NOT NULL
      AND instr(lower(r.`remote_url`), lower(`pull_requests`.`github_repo`)) > 0
    ORDER BY s.`position` LIMIT 1),
  (SELECT s.`new_id` FROM `__project_split` s WHERE s.`old_id` = `pull_requests`.`workspace_id` AND s.`first` = 1))
WHERE `workspace_id` IN (SELECT `old_id` FROM `__project_split`);
--> statement-breakpoint
UPDATE `spotlights` SET `workspace_id` = (SELECT s.`new_id` FROM `__project_split` s WHERE s.`old_id` = `spotlights`.`workspace_id` AND s.`repo_id` = `spotlights`.`repo_id`)
WHERE `workspace_id` IN (SELECT `old_id` FROM `__project_split`)
  AND EXISTS (SELECT 1 FROM `__project_split` s WHERE s.`old_id` = `spotlights`.`workspace_id` AND s.`repo_id` = `spotlights`.`repo_id`);
--> statement-breakpoint
-- A project workspace that never got its checkouts: its chats stay with its change, the rest goes.
UPDATE `sessions` SET `change_id` = (SELECT w.`change_id` FROM `workspaces` w WHERE w.`id` = `sessions`.`workspace_id`), `workspace_id` = NULL
WHERE `workspace_id` IN (SELECT w.`id` FROM `workspaces` w JOIN `repos` r ON r.`id` = w.`repo_id` WHERE r.`kind` = 'project');
--> statement-breakpoint
DELETE FROM `artifact_versions` WHERE `artifact_id` IN (SELECT a.`id` FROM `artifacts` a JOIN `workspaces` w ON w.`id` = a.`workspace_id` JOIN `repos` r ON r.`id` = w.`repo_id` WHERE r.`kind` = 'project');
--> statement-breakpoint
DELETE FROM `artifacts` WHERE `workspace_id` IN (SELECT w.`id` FROM `workspaces` w JOIN `repos` r ON r.`id` = w.`repo_id` WHERE r.`kind` = 'project');
--> statement-breakpoint
DELETE FROM `pull_requests` WHERE `workspace_id` IN (SELECT w.`id` FROM `workspaces` w JOIN `repos` r ON r.`id` = w.`repo_id` WHERE r.`kind` = 'project');
--> statement-breakpoint
DELETE FROM `viewed_files` WHERE `workspace_id` IN (SELECT w.`id` FROM `workspaces` w JOIN `repos` r ON r.`id` = w.`repo_id` WHERE r.`kind` = 'project');
--> statement-breakpoint
DELETE FROM `review_comments` WHERE `workspace_id` IN (SELECT w.`id` FROM `workspaces` w JOIN `repos` r ON r.`id` = w.`repo_id` WHERE r.`kind` = 'project');
--> statement-breakpoint
DELETE FROM `terminals` WHERE `workspace_id` IN (SELECT w.`id` FROM `workspaces` w JOIN `repos` r ON r.`id` = w.`repo_id` WHERE r.`kind` = 'project');
--> statement-breakpoint
DELETE FROM `spotlights` WHERE `workspace_id` IN (SELECT w.`id` FROM `workspaces` w JOIN `repos` r ON r.`id` = w.`repo_id` WHERE r.`kind` = 'project');
--> statement-breakpoint
DELETE FROM `workspaces` WHERE `repo_id` IN (SELECT `id` FROM `repos` WHERE `kind` = 'project');
--> statement-breakpoint
DELETE FROM `spotlights` WHERE `repo_id` IN (SELECT `id` FROM `repos` WHERE `kind` = 'project');
--> statement-breakpoint
DELETE FROM `repos` WHERE `kind` = 'project';
--> statement-breakpoint
DROP TABLE `__project_split`;
--> statement-breakpoint
DROP TABLE `project_repos`;--> statement-breakpoint
DROP TABLE `workspace_checkouts`;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `kind`;