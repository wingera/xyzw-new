CREATE TABLE `snow_batches` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`role_id` text NOT NULL,
	`request_id` text NOT NULL,
	`active` integer NOT NULL,
	`last_sent_at` text,
	`snapshot` text NOT NULL,
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `snow_request` ON `snow_batches` (`role_id`,`request_id`);--> statement-breakpoint
CREATE INDEX `snow_latest` ON `snow_batches` (`role_id`,`id`);--> statement-breakpoint
CREATE INDEX `snow_pace` ON `snow_batches` (`role_id`,`last_sent_at`);