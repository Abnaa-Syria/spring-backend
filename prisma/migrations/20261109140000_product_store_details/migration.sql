-- AlterTable
ALTER TABLE `products` ADD COLUMN `subtitleAr` VARCHAR(160) NULL,
    ADD COLUMN `features` JSON NULL,
    ADD COLUMN `specs` JSON NULL;
