CREATE TABLE `applications` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`mode` text DEFAULT 'combined' NOT NULL,
	`stages` text,
	`status` text DEFAULT 'active' NOT NULL,
	`closed_at` integer,
	`purge_after` integer,
	`created_at` integer NOT NULL,
	`deleted_at` integer,
	`idempotency_key` text,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `applications_job` ON `applications` (`job_id`);--> statement-breakpoint
CREATE INDEX `applications_purge` ON `applications` (`purge_after`);--> statement-breakpoint
CREATE UNIQUE INDEX `applications_idem` ON `applications` (`job_id`,`idempotency_key`);--> statement-breakpoint
ALTER TABLE `candidates` ADD `application_id` text REFERENCES applications(id);--> statement-breakpoint
ALTER TABLE `candidates` ADD `stage_index` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `candidates` ADD `stage_id` text;--> statement-breakpoint
ALTER TABLE `candidates` ADD `open_at` integer;--> statement-breakpoint
ALTER TABLE `candidates` ADD `close_at` integer;--> statement-breakpoint
ALTER TABLE `candidates` ADD `cancelled_at` integer;--> statement-breakpoint
ALTER TABLE `candidates` ADD `missed_at` integer;--> statement-breakpoint
ALTER TABLE `candidates` ADD `unlocked_at` integer;--> statement-breakpoint
ALTER TABLE `candidates` ADD `unlocked_by` text;--> statement-breakpoint
CREATE UNIQUE INDEX `candidates_app_stage` ON `candidates` (`application_id`,`stage_index`) WHERE "candidates"."cancelled_at" IS NULL;--> statement-breakpoint
ALTER TABLE `jobs` ADD `stage_mode` text DEFAULT 'combined' NOT NULL;--> statement-breakpoint
ALTER TABLE `jobs` ADD `stages` text;--> statement-breakpoint
-- Backfill: one combined, single-stage application per existing candidate row. Identity stays on the row; nothing else is touched.
INSERT INTO `applications` (`id`, `job_id`, `mode`, `stages`, `status`, `closed_at`, `purge_after`, `created_at`, `deleted_at`)
SELECT 'ap_' || `id`, `job_id`, 'combined', NULL,
  CASE `decision` WHEN 'reject' THEN 'rejected' WHEN 'shortlist' THEN 'shortlisted' ELSE 'active' END,
  NULL, CASE WHEN `deleted_at` IS NOT NULL THEN NULL ELSE `purge_after` END, `created_at`, `deleted_at`
FROM `candidates` WHERE `application_id` IS NULL;--> statement-breakpoint
UPDATE `candidates` SET `application_id` = 'ap_' || `id` WHERE `application_id` IS NULL;