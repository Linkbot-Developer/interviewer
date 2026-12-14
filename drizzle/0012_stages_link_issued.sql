ALTER TABLE `candidates` ADD `link_issued_at` integer;--> statement-breakpoint
-- Every existing session's link was handed out when the invite was created.
UPDATE `candidates` SET `link_issued_at` = `created_at`;--> statement-breakpoint
-- An erased application keeps no plan, dates or key. A database that ran an earlier text of 0011 may hold a tombstone application with a purge date.
UPDATE `applications` SET `stages` = NULL, `closed_at` = NULL, `purge_after` = NULL, `idempotency_key` = NULL WHERE `deleted_at` IS NOT NULL;