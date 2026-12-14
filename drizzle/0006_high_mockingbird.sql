CREATE TABLE `calendar_events` (
	`id` text PRIMARY KEY NOT NULL,
	`candidate_id` text NOT NULL,
	`provider` text NOT NULL,
	`event_id` text NOT NULL,
	`calendar_id` text NOT NULL,
	`starts_at` integer NOT NULL,
	`ends_at` integer NOT NULL,
	`time_zone` text NOT NULL,
	`created_at` integer NOT NULL,
	`cancelled_at` integer,
	FOREIGN KEY (`candidate_id`) REFERENCES `candidates`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `calendar_events_candidate` ON `calendar_events` (`candidate_id`);--> statement-breakpoint
ALTER TABLE `candidates` ADD `kind` text DEFAULT 'ai' NOT NULL;--> statement-breakpoint
ALTER TABLE `candidates` ADD `meeting_provider` text;--> statement-breakpoint
ALTER TABLE `candidates` ADD `meeting_ref` text;--> statement-breakpoint
ALTER TABLE `candidates` ADD `meeting_at` integer;--> statement-breakpoint
ALTER TABLE `candidates` ADD `consent_declined_at` integer;--> statement-breakpoint
ALTER TABLE `candidates` ADD `transcript_imported_at` integer;--> statement-breakpoint
ALTER TABLE `candidates` ADD `transcript_source` text;--> statement-breakpoint
ALTER TABLE `settings` ADD `transcript_providers` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `settings` ADD `calendar_provider` text;