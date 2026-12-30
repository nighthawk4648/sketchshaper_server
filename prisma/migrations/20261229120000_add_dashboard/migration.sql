-- AlterTable
ALTER TABLE `SiteUser` ADD COLUMN `source` VARCHAR(100) NULL;

-- CreateTable
CREATE TABLE `DayCount` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `kind` VARCHAR(20) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `day` DATE NOT NULL,
    `count` INTEGER NOT NULL DEFAULT 1,

    UNIQUE INDEX `DayCount_kind_name_day_key`(`kind`, `name`, `day`),
    INDEX `DayCount_kind_day_idx`(`kind`, `day`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `MemberStep` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `site_user_id` INTEGER NOT NULL,
    `step` VARCHAR(20) NOT NULL,
    `count` INTEGER NOT NULL DEFAULT 1,
    `asset_id` INTEGER NULL,
    `first_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `MemberStep_site_user_id_step_key`(`site_user_id`, `step`),
    INDEX `MemberStep_step_first_at_idx`(`step`, `first_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SiteError` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `fingerprint` CHAR(40) NOT NULL,
    `place` VARCHAR(10) NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `detail` VARCHAR(300) NOT NULL,
    `path` VARCHAR(191) NOT NULL,
    `ref` VARCHAR(6) NULL,
    `first_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `last_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `solved_at` DATETIME(3) NULL,

    UNIQUE INDEX `SiteError_fingerprint_key`(`fingerprint`),
    INDEX `SiteError_last_at_idx`(`last_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SiteErrorDay` (
    `error_id` INTEGER NOT NULL,
    `day` DATE NOT NULL,
    `count` INTEGER NOT NULL DEFAULT 1,

    PRIMARY KEY (`error_id`, `day`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `DashboardNote` (
    `name` VARCHAR(60) NOT NULL,
    `value` VARCHAR(100) NOT NULL,

    PRIMARY KEY (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `MemberStep` ADD CONSTRAINT `MemberStep_site_user_id_fkey` FOREIGN KEY (`site_user_id`) REFERENCES `SiteUser`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SiteErrorDay` ADD CONSTRAINT `SiteErrorDay_error_id_fkey` FOREIGN KEY (`error_id`) REFERENCES `SiteError`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Members who downloaded already, with their newest model
INSERT INTO `MemberStep` (`site_user_id`, `step`, `count`, `asset_id`, `first_at`, `last_at`)
SELECT d.`site_user_id`, 'downloaded', COUNT(*),
    (SELECT n.`asset_id` FROM `AssetDownload` n WHERE n.`site_user_id` = d.`site_user_id` ORDER BY n.`created_at` DESC, n.`id` DESC LIMIT 1),
    MIN(d.`created_at`), MAX(d.`created_at`)
FROM `AssetDownload` d
GROUP BY d.`site_user_id`;

-- What photo searches looked for. "off" guesses are not things we could make, and test accounts are not counted.
INSERT INTO `DayCount` (`kind`, `name`, `day`, `count`)
SELECT 'photo', p.`guess`, DATE(p.`created_at`), COUNT(*)
FROM `PhotoSearch` p
LEFT JOIN `SiteUser` u ON u.`id` = p.`site_user_id`
WHERE p.`guess_kind` IN ('have', 'missing') AND (u.`is_test` IS NULL OR u.`is_test` = false)
GROUP BY p.`guess`, DATE(p.`created_at`);
