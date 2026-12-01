-- AlterTable
ALTER TABLE `customer_devices` ADD COLUMN `contractNumber` VARCHAR(30) NULL,
    ADD COLUMN `contractedAt` DATETIME(3) NULL,
    ADD COLUMN `freeChangesUntil` DATE NULL,
    ADD COLUMN `isExternal` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `legacyCode` VARCHAR(10) NULL,
    ADD COLUMN `line` VARCHAR(20) NULL,
    ADD COLUMN `notes` TEXT NULL,
    ADD COLUMN `offer` VARCHAR(255) NULL,
    ADD COLUMN `paymentTerms` VARCHAR(120) NULL,
    ADD COLUMN `paymentType` ENUM('CASH', 'INSTALLMENTS', 'FOLLOW_UP_CARD') NULL,
    ADD COLUMN `price` DECIMAL(12, 2) NULL,
    ADD COLUMN `salesRep` VARCHAR(80) NULL;

-- AlterTable
ALTER TABLE `customers` ADD COLUMN `blacklistReason` VARCHAR(191) NULL,
    ADD COLUMN `isBlacklisted` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `notes` TEXT NULL;

-- AlterTable
ALTER TABLE `maintenance_records` ADD COLUMN `tdsIn` INTEGER NULL,
    ADD COLUMN `tdsOut` INTEGER NULL;

-- AlterTable
ALTER TABLE `products` ADD COLUMN `stage` INTEGER NULL;

-- CreateTable
CREATE TABLE `customer_activities` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `customerId` INTEGER NOT NULL,
    `deviceId` INTEGER NULL,
    `occurredAt` DATETIME(3) NOT NULL,
    `kind` ENUM('FOLLOW_UP', 'COLLECTION', 'COMPLAINT', 'WAITING', 'OFFER', 'INSTALLATION', 'MAINTENANCE', 'CONTRACT', 'BLACKLIST', 'REJECTED', 'NOTE') NOT NULL,
    `text` TEXT NOT NULL,
    `amount` DECIMAL(12, 2) NULL,
    `staffName` VARCHAR(80) NULL,
    `createdById` INTEGER NULL,
    `serviceRequestId` INTEGER NULL,
    `isLegacy` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `customer_activities_customerId_occurredAt_idx`(`customerId`, `occurredAt`),
    INDEX `customer_activities_deviceId_occurredAt_idx`(`deviceId`, `occurredAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `installment_plans` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `deviceId` INTEGER NOT NULL,
    `total` DECIMAL(12, 2) NOT NULL,
    `downPayment` DECIMAL(12, 2) NOT NULL,
    `installmentCount` INTEGER NOT NULL,
    `installmentAmount` DECIMAL(12, 2) NOT NULL,
    `startsAt` DATE NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `installment_plans_deviceId_key`(`deviceId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `installments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `planId` INTEGER NOT NULL,
    `seq` INTEGER NOT NULL,
    `dueAt` DATE NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `paidAmount` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `paidAt` DATETIME(3) NULL,
    `paymentId` INTEGER NULL,
    `note` VARCHAR(191) NULL,

    INDEX `installments_dueAt_idx`(`dueAt`),
    UNIQUE INDEX `installments_planId_seq_key`(`planId`, `seq`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `customer_devices_line_idx` ON `customer_devices`(`line`);

-- AddForeignKey
ALTER TABLE `customer_activities` ADD CONSTRAINT `customer_activities_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `customers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_activities` ADD CONSTRAINT `customer_activities_deviceId_fkey` FOREIGN KEY (`deviceId`) REFERENCES `customer_devices`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_activities` ADD CONSTRAINT `customer_activities_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `installment_plans` ADD CONSTRAINT `installment_plans_deviceId_fkey` FOREIGN KEY (`deviceId`) REFERENCES `customer_devices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `installments` ADD CONSTRAINT `installments_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `installment_plans`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
