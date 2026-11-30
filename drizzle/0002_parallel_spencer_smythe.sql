CREATE TABLE `folders` (
	`id` char(36) NOT NULL,
	`household_id` char(36) NOT NULL,
	`name` varchar(80) NOT NULL,
	`slug` varchar(80) NOT NULL,
	`is_system` boolean NOT NULL DEFAULT false,
	`sort_order` int NOT NULL DEFAULT 100,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `folders_id` PRIMARY KEY(`id`),
	CONSTRAINT `folders_household_slug_uq` UNIQUE(`household_id`,`slug`)
);
--> statement-breakpoint
CREATE TABLE `recipe_folders` (
	`recipe_id` char(36) NOT NULL,
	`folder_id` char(36) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `recipe_folders_pair_uq` UNIQUE(`recipe_id`,`folder_id`)
);
--> statement-breakpoint
ALTER TABLE `folders` ADD CONSTRAINT `folders_household_id_households_id_fk` FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recipe_folders` ADD CONSTRAINT `recipe_folders_recipe_id_recipes_id_fk` FOREIGN KEY (`recipe_id`) REFERENCES `recipes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recipe_folders` ADD CONSTRAINT `recipe_folders_folder_id_folders_id_fk` FOREIGN KEY (`folder_id`) REFERENCES `folders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `folders_household_idx` ON `folders` (`household_id`);--> statement-breakpoint
CREATE INDEX `recipe_folders_folder_idx` ON `recipe_folders` (`folder_id`);