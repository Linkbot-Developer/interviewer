CREATE TABLE `blob_deletions` (
	`path` text PRIMARY KEY NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `blob_deletions_next` ON `blob_deletions` (`next_at`);--> statement-breakpoint
CREATE TABLE `recording_pieces` (
	`id` text PRIMARY KEY NOT NULL,
	`candidate_id` text NOT NULL,
	`seq` integer NOT NULL,
	`raw_path` text,
	`path` text,
	`mime` text,
	`started_at` integer,
	`ended_at` integer,
	`duration_ms` integer,
	`bytes` integer,
	`has_video` integer DEFAULT true NOT NULL,
	`playlist` text,
	`unmixed` text,
	`filled` integer DEFAULT 0 NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`candidate_id`) REFERENCES `candidates`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `recording_pieces_candidate_seq` ON `recording_pieces` (`candidate_id`,`seq`);--> statement-breakpoint
CREATE INDEX `recording_pieces_state` ON `recording_pieces` (`state`);--> statement-breakpoint
ALTER TABLE `candidates` ADD `recording` text;--> statement-breakpoint
ALTER TABLE `jobs` ADD `record_session` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `turns` ADD `at` integer;