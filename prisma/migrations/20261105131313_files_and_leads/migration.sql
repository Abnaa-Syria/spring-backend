-- AlterTable
ALTER TABLE `leads` ADD COLUMN `closedAt` DATETIME(3) NULL,
    ADD COLUMN `outcomeNote` TEXT NULL;

-- AlterTable
ALTER TABLE `stored_files` ADD COLUMN `isPublic` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `originalName` VARCHAR(191) NULL;
