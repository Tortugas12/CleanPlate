CREATE TABLE `grocery_items` (
	`id` char(36) NOT NULL,
	`household_id` char(36) NOT NULL,
	`name` varchar(160) NOT NULL,
	`normalized_name` varchar(160) NOT NULL,
	`quantity` decimal(8,2),
	`unit` varchar(40),
	`aisle` varchar(64) NOT NULL DEFAULT 'Other',
	`is_checked` boolean NOT NULL DEFAULT false,
	`source_recipe_ids` json NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `grocery_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `households` (
	`id` char(36) NOT NULL,
	`name` varchar(120) NOT NULL,
	`invite_code` varchar(8) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `households_id` PRIMARY KEY(`id`),
	CONSTRAINT `households_invite_code_unique` UNIQUE(`invite_code`)
);
--> statement-breakpoint
CREATE TABLE `meal_plan_entries` (
	`id` char(36) NOT NULL,
	`household_id` char(36) NOT NULL,
	`plan_date` varchar(10) NOT NULL,
	`meal_type` enum('breakfast','lunch','dinner') NOT NULL,
	`recipe_id` char(36) NOT NULL,
	`servings_override` decimal(6,2),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `meal_plan_entries_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `pantry_items` (
	`id` char(36) NOT NULL,
	`household_id` char(36) NOT NULL,
	`name` varchar(160) NOT NULL,
	`normalized_name` varchar(160) NOT NULL,
	`category` varchar(64) NOT NULL DEFAULT 'Other',
	`in_stock` boolean NOT NULL DEFAULT true,
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `pantry_items_id` PRIMARY KEY(`id`),
	CONSTRAINT `pantry_household_norm_uq` UNIQUE(`household_id`,`normalized_name`)
);
--> statement-breakpoint
CREATE TABLE `recipes` (
	`id` char(36) NOT NULL,
	`household_id` char(36) NOT NULL,
	`created_by` char(36),
	`title` varchar(255) NOT NULL,
	`source_url` text,
	`source_type` enum('web','youtube','tiktok','instagram','manual') NOT NULL DEFAULT 'manual',
	`image_path` varchar(255),
	`servings` decimal(6,2) NOT NULL DEFAULT '4.00',
	`prep_minutes` int,
	`cook_minutes` int,
	`ingredients` json NOT NULL,
	`steps` json NOT NULL,
	`tags` json NOT NULL,
	`is_favorite` boolean NOT NULL DEFAULT false,
	`notes` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `recipes_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` char(36) NOT NULL,
	`household_id` char(36) NOT NULL,
	`email` varchar(255) NOT NULL,
	`display_name` varchar(100) NOT NULL,
	`password_hash` varchar(255) NOT NULL,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_email_unique` UNIQUE(`email`)
);
--> statement-breakpoint
ALTER TABLE `grocery_items` ADD CONSTRAINT `grocery_items_household_id_households_id_fk` FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `meal_plan_entries` ADD CONSTRAINT `meal_plan_entries_household_id_households_id_fk` FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `meal_plan_entries` ADD CONSTRAINT `meal_plan_entries_recipe_id_recipes_id_fk` FOREIGN KEY (`recipe_id`) REFERENCES `recipes`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `pantry_items` ADD CONSTRAINT `pantry_items_household_id_households_id_fk` FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recipes` ADD CONSTRAINT `recipes_household_id_households_id_fk` FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `recipes` ADD CONSTRAINT `recipes_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_household_id_households_id_fk` FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `grocery_household_idx` ON `grocery_items` (`household_id`);--> statement-breakpoint
CREATE INDEX `meal_plan_household_date_idx` ON `meal_plan_entries` (`household_id`,`plan_date`);--> statement-breakpoint
CREATE INDEX `recipes_household_idx` ON `recipes` (`household_id`);--> statement-breakpoint
CREATE INDEX `users_household_idx` ON `users` (`household_id`);