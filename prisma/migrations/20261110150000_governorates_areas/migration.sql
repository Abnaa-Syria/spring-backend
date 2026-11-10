-- Governorates become a managed table (seeded with Egypt's 27), with areas inside each one.
CREATE TABLE `governorates` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(60) NOT NULL,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `serviceEnabled` BOOLEAN NOT NULL DEFAULT true,
    `deliveryEnabled` BOOLEAN NOT NULL DEFAULT true,
    `deliveryFee` DECIMAL(10, 2) NOT NULL DEFAULT 0,
    `freeDeliveryOver` DECIMAL(12, 2) NULL,
    `deliveryDays` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `governorates_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `governorates` (`name`, `sortOrder`, `updatedAt`) VALUES
    ('القاهرة', 10, CURRENT_TIMESTAMP(3)),
    ('الجيزة', 20, CURRENT_TIMESTAMP(3)),
    ('الإسكندرية', 30, CURRENT_TIMESTAMP(3)),
    ('القليوبية', 40, CURRENT_TIMESTAMP(3)),
    ('الشرقية', 50, CURRENT_TIMESTAMP(3)),
    ('الدقهلية', 60, CURRENT_TIMESTAMP(3)),
    ('الغربية', 70, CURRENT_TIMESTAMP(3)),
    ('المنوفية', 80, CURRENT_TIMESTAMP(3)),
    ('البحيرة', 90, CURRENT_TIMESTAMP(3)),
    ('كفر الشيخ', 100, CURRENT_TIMESTAMP(3)),
    ('دمياط', 110, CURRENT_TIMESTAMP(3)),
    ('بورسعيد', 120, CURRENT_TIMESTAMP(3)),
    ('الإسماعيلية', 130, CURRENT_TIMESTAMP(3)),
    ('السويس', 140, CURRENT_TIMESTAMP(3)),
    ('الفيوم', 150, CURRENT_TIMESTAMP(3)),
    ('بني سويف', 160, CURRENT_TIMESTAMP(3)),
    ('المنيا', 170, CURRENT_TIMESTAMP(3)),
    ('أسيوط', 180, CURRENT_TIMESTAMP(3)),
    ('سوهاج', 190, CURRENT_TIMESTAMP(3)),
    ('قنا', 200, CURRENT_TIMESTAMP(3)),
    ('الأقصر', 210, CURRENT_TIMESTAMP(3)),
    ('أسوان', 220, CURRENT_TIMESTAMP(3)),
    ('البحر الأحمر', 230, CURRENT_TIMESTAMP(3)),
    ('الوادي الجديد', 240, CURRENT_TIMESTAMP(3)),
    ('مطروح', 250, CURRENT_TIMESTAMP(3)),
    ('شمال سيناء', 260, CURRENT_TIMESTAMP(3)),
    ('جنوب سيناء', 270, CURRENT_TIMESTAMP(3));

-- Keep whatever was already configured per governorate.
UPDATE `governorates` g JOIN `service_zones` z ON z.`governorate` = g.`name`
SET g.`serviceEnabled` = z.`serviceEnabled`, g.`deliveryEnabled` = z.`deliveryEnabled`,
    g.`deliveryFee` = z.`deliveryFee`, g.`freeDeliveryOver` = z.`freeDeliveryOver`,
    g.`deliveryDays` = z.`deliveryDays`;

DROP TABLE `service_zones`;

CREATE TABLE `service_areas` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `governorateId` INTEGER NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `sortOrder` INTEGER NOT NULL DEFAULT 0,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `serviceEnabled` BOOLEAN NULL,
    `deliveryEnabled` BOOLEAN NULL,
    `deliveryFee` DECIMAL(10, 2) NULL,
    `deliveryDays` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `service_areas_governorateId_name_key`(`governorateId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `service_areas` ADD CONSTRAINT `service_areas_governorateId_fkey` FOREIGN KEY (`governorateId`) REFERENCES `governorates`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `addresses` ADD COLUMN `areaId` INTEGER NULL;
ALTER TABLE `addresses` ADD CONSTRAINT `addresses_areaId_fkey` FOREIGN KEY (`areaId`) REFERENCES `service_areas`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `technicians` ADD COLUMN `areaIds` JSON NULL;
