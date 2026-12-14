CREATE TABLE `rate_limits` (
	`key` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`reset_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer
);
--> statement-breakpoint
ALTER TABLE `candidates` ADD `turn_started_at` integer;--> statement-breakpoint
ALTER TABLE `candidates` ADD `tts_chars` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `candidates` ADD `stt_calls` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `candidates` ADD `avatar_sessions` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `candidates` ADD `report_status` text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE `candidates` ADD `report_error` text;--> statement-breakpoint
ALTER TABLE `candidates` ADD `report_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `candidates` ADD `report_requested_at` integer;--> statement-breakpoint
ALTER TABLE `candidates` ADD `reopened_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `candidates` ADD `notice_version` text;--> statement-breakpoint
CREATE INDEX `candidates_status` ON `candidates` (`status`);--> statement-breakpoint
CREATE INDEX `candidates_purge` ON `candidates` (`purge_after`);--> statement-breakpoint
ALTER TABLE `jobs` ADD `archived_at` integer;--> statement-breakpoint
UPDATE `candidates` SET `report_status` = 'ready' WHERE `id` IN (SELECT `candidate_id` FROM `reports`);
