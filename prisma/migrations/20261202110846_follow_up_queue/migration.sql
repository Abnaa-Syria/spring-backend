-- AlterTable
ALTER TABLE `customer_activities` ADD COLUMN `callOutcome` ENUM('BOOKED', 'NO_ANSWER', 'POSTPONED', 'WRONG_NUMBER', 'SWITCHED_COMPANY', 'REFUSED') NULL;

-- AlterTable
ALTER TABLE `customer_devices` ADD COLUMN `followUpAt` DATETIME(3) NULL,
    ADD COLUMN `lastActivityAt` DATETIME(3) NULL;

-- CreateIndex
CREATE INDEX `customer_devices_status_nextMaintenanceAt_idx` ON `customer_devices`(`status`, `nextMaintenanceAt`);

-- Backfill: last contact per device from its activity log.
UPDATE `customer_devices` d
  JOIN (SELECT `deviceId`, MAX(`occurredAt`) AS last FROM `customer_activities` WHERE `deviceId` IS NOT NULL GROUP BY `deviceId`) a
    ON a.`deviceId` = d.`id`
   SET d.`lastActivityAt` = a.last;
