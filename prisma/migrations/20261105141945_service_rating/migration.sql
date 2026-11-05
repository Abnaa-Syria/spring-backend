-- AlterTable
ALTER TABLE `service_requests` ADD COLUMN `ratedAt` DATETIME(3) NULL,
    ADD COLUMN `rating` INTEGER NULL,
    ADD COLUMN `ratingComment` TEXT NULL;
