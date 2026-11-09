-- AlterTable
ALTER TABLE `service_requests` ADD COLUMN `serviceFee` DECIMAL(10, 2) NULL;

-- AlterTable
ALTER TABLE `technicians` ADD COLUMN `governorates` JSON NULL;

-- CreateTable
CREATE TABLE `service_zones` (
    `governorate` VARCHAR(40) NOT NULL,
    `serviceEnabled` BOOLEAN NOT NULL DEFAULT true,
    `deliveryEnabled` BOOLEAN NOT NULL DEFAULT true,
    `deliveryFee` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `freeDeliveryOver` DECIMAL(12, 2) NULL,
    `deliveryDays` INTEGER NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`governorate`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

