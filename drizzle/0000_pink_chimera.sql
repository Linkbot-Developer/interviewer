CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`actor` text NOT NULL,
	`action` text NOT NULL,
	`candidate_id` text,
	`job_id` text,
	`detail` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_candidate` ON `audit_log` (`candidate_id`);--> statement-breakpoint
CREATE INDEX `audit_created` ON `audit_log` (`created_at`);--> statement-breakpoint
CREATE TABLE `candidates` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`token_hash` text NOT NULL,
	`token_expires_at` integer NOT NULL,
	`token_consumed_at` integer,
	`session_hash` text,
	`status` text DEFAULT 'invited' NOT NULL,
	`consent_at` integer,
	`mode` text,
	`started_at` integer,
	`last_seen_at` integer,
	`paused_ms` integer DEFAULT 0 NOT NULL,
	`completed_at` integer,
	`ended_reason` text,
	`state` text,
	`decision` text,
	`decision_at` integer,
	`decision_by` text,
	`note` text,
	`reviewer_scores` text,
	`purge_after` integer,
	`deleted_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `candidates_token_hash` ON `candidates` (`token_hash`);--> statement-breakpoint
CREATE INDEX `candidates_job` ON `candidates` (`job_id`);--> statement-breakpoint
CREATE TABLE `integrity_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`candidate_id` text NOT NULL,
	`type` text NOT NULL,
	`t_ms` integer NOT NULL,
	`detail` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`candidate_id`) REFERENCES `candidates`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `integrity_candidate` ON `integrity_events` (`candidate_id`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`seniority` text NOT NULL,
	`length_minutes` integer NOT NULL,
	`language` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`guide` text NOT NULL,
	`guide_source` text DEFAULT 'template' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `reports` (
	`candidate_id` text PRIMARY KEY NOT NULL,
	`report` text NOT NULL,
	`source` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`candidate_id`) REFERENCES `candidates`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`agency_name` text DEFAULT 'Your agency' NOT NULL,
	`logo` text,
	`accent_color` text DEFAULT '#2f5bea' NOT NULL,
	`retention_days` integer DEFAULT 30 NOT NULL,
	`updated_at` integer
);
--> statement-breakpoint
CREATE TABLE `turns` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`candidate_id` text NOT NULL,
	`seq` integer NOT NULL,
	`role` text NOT NULL,
	`round_id` text NOT NULL,
	`text` text NOT NULL,
	`t_ms` integer NOT NULL,
	`duration_ms` integer,
	`source` text,
	FOREIGN KEY (`candidate_id`) REFERENCES `candidates`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `turns_candidate_seq` ON `turns` (`candidate_id`,`seq`);