CREATE TABLE `gold_ledger` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` integer NOT NULL,
	`match_id` text,
	`change` integer NOT NULL,
	`balance_after` integer NOT NULL,
	`reason` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `gold_ledger_user` ON `gold_ledger` (`user_id`);--> statement-breakpoint
CREATE INDEX `gold_ledger_match` ON `gold_ledger` (`match_id`);--> statement-breakpoint
ALTER TABLE `match_players` ADD `gold_change` integer;--> statement-breakpoint
ALTER TABLE `matches` ADD `stake` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `gold` integer DEFAULT 100000 NOT NULL;