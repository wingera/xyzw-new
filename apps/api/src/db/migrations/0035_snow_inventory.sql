CREATE TABLE `snow_inventory` (
	`role_id` text NOT NULL,
	`activity_id` integer NOT NULL,
	`items` text NOT NULL,
	`sampled_at` text NOT NULL,
	PRIMARY KEY(`role_id`, `activity_id`),
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE cascade
);
