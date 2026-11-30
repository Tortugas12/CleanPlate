CREATE TABLE `extraction_jobs` (
	`id` char(36) NOT NULL,
	`household_id` char(36) NOT NULL,
	`user_id` char(36) NOT NULL,
	`source_type` varchar(24) NOT NULL,
	`source_label` varchar(500) NOT NULL,
	`payload_json` longtext NOT NULL,
	`status` varchar(24) NOT NULL DEFAULT 'queued',
	`stage` varchar(32) NOT NULL DEFAULT 'queued',
	`percent` int NOT NULL DEFAULT 0,
	`message` varchar(500) NOT NULL DEFAULT 'Queued...',
	`tokens_generated` int NOT NULL DEFAULT 0,
	`model` varchar(120),
	`result_json` longtext,
	`error` text,
	`created_at` timestamp NOT NULL DEFAULT (now()),
	`started_at` timestamp,
	`completed_at` timestamp,
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `extraction_jobs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `push_subscriptions` (
	`id` char(36) NOT NULL,
	`household_id` char(36) NOT NULL,
	`user_id` char(36) NOT NULL,
	`endpoint` text NOT NULL,
	`endpoint_hash` varchar(64) NOT NULL,
	`p256dh` varchar(255) NOT NULL,
	`auth` varchar(255) NOT NULL,
	`user_agent` varchar(255),
	`created_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `push_subscriptions_id` PRIMARY KEY(`id`),
	CONSTRAINT `push_subscriptions_endpoint_hash_unique` UNIQUE(`endpoint_hash`)
);
--> statement-breakpoint
ALTER TABLE `extraction_jobs` ADD CONSTRAINT `extraction_jobs_household_id_households_id_fk` FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `extraction_jobs` ADD CONSTRAINT `extraction_jobs_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `push_subscriptions` ADD CONSTRAINT `push_subscriptions_household_id_households_id_fk` FOREIGN KEY (`household_id`) REFERENCES `households`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `push_subscriptions` ADD CONSTRAINT `push_subscriptions_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `extraction_jobs_household_idx` ON `extraction_jobs` (`household_id`);--> statement-breakpoint
CREATE INDEX `extraction_jobs_status_idx` ON `extraction_jobs` (`status`);--> statement-breakpoint
CREATE INDEX `extraction_jobs_created_idx` ON `extraction_jobs` (`created_at`);--> statement-breakpoint
CREATE INDEX `push_subs_household_idx` ON `push_subscriptions` (`household_id`);--> statement-breakpoint
CREATE INDEX `push_subs_user_idx` ON `push_subscriptions` (`user_id`);