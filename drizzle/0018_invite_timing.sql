CREATE TABLE `calendar_feeds` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_email` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_feeds_token_hash` ON `calendar_feeds` (`token_hash`);--> statement-breakpoint
CREATE INDEX `calendar_feeds_owner` ON `calendar_feeds` (`owner_email`);--> statement-breakpoint
ALTER TABLE `candidates` ADD `timing` text DEFAULT 'anytime' NOT NULL;--> statement-breakpoint
ALTER TABLE `candidates` ADD `pick_windows` text;