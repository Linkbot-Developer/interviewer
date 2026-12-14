CREATE TABLE `agreement_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`period_start` text NOT NULL,
	`period_end` text NOT NULL,
	`competency_id` text NOT NULL,
	`statistic` text NOT NULL,
	`n_pairs` integer NOT NULL,
	`raters` integer NOT NULL,
	`estimate` real,
	`ci_low` real,
	`ci_high` real,
	`retention_days` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agreement_snapshots_day` ON `agreement_snapshots` (`period_end`,`competency_id`,`statistic`);--> statement-breakpoint
CREATE TABLE `ai_views` (
	`id` text PRIMARY KEY NOT NULL,
	`candidate_id` text NOT NULL,
	`viewer_key` text NOT NULL,
	`first_at` integer NOT NULL,
	FOREIGN KEY (`candidate_id`) REFERENCES `candidates`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_views_candidate_viewer` ON `ai_views` (`candidate_id`,`viewer_key`);--> statement-breakpoint
CREATE TABLE `ratings` (
	`id` text PRIMARY KEY NOT NULL,
	`candidate_id` text NOT NULL,
	`job_id` text NOT NULL,
	`competency_id` text NOT NULL,
	`score` integer,
	`rater_email` text NOT NULL,
	`rater_user_id` text,
	`role` text NOT NULL,
	`saw_ai_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`candidate_id`) REFERENCES `candidates`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`job_id`) REFERENCES `jobs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ratings_candidate` ON `ratings` (`candidate_id`);--> statement-breakpoint
CREATE INDEX `ratings_job_role` ON `ratings` (`job_id`,`role`);--> statement-breakpoint
ALTER TABLE `candidates` ADD `second_rating` text;--> statement-breakpoint
ALTER TABLE `candidates` ADD `second_rating_draw` real;--> statement-breakpoint
ALTER TABLE `jobs` ADD `review_mode` text DEFAULT 'rate_first' NOT NULL;--> statement-breakpoint
CREATE TRIGGER `ratings_append_only` BEFORE UPDATE ON `ratings` BEGIN SELECT RAISE(ABORT, 'ratings are append-only'); END;--> statement-breakpoint
CREATE TRIGGER `ai_views_append_only` BEFORE UPDATE ON `ai_views` BEGIN SELECT RAISE(ABORT, 'ai_views are append-only'); END;
