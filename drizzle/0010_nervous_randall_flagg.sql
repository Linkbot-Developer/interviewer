DROP INDEX `agreement_snapshots_day`;--> statement-breakpoint
ALTER TABLE `agreement_snapshots` ADD `sa` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `agreement_snapshots` ADD `sb` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `agreement_snapshots` ADD `saa` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `agreement_snapshots` ADD `sbb` real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `agreement_snapshots` ADD `sab` real DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `agreement_snapshots_period` ON `agreement_snapshots` (`period_start`,`period_end`,`competency_id`,`statistic`);