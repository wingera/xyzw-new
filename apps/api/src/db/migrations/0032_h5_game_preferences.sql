CREATE TABLE `h5_game_preferences` (
	`user_id` text NOT NULL,
	`server_id` integer NOT NULL,
	`game_role_id` text NOT NULL,
	`settings` text NOT NULL,
	PRIMARY KEY(`user_id`, `server_id`, `game_role_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
