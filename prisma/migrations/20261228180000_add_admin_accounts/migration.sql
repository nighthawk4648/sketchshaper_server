-- AlterTable
ALTER TABLE `User` ADD COLUMN `name` VARCHAR(100) NULL,
    ADD COLUMN `full_access` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `areas` VARCHAR(100) NOT NULL DEFAULT '',
    ADD COLUMN `can_delete` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `last_seen_at` DATETIME(3) NULL,
    MODIFY `password` VARCHAR(191) NULL;

-- CreateTable
CREATE TABLE `AdminToken` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `token_hash` CHAR(64) NOT NULL,
    `type` VARCHAR(20) NOT NULL,
    `admin_id` INTEGER NOT NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `AdminToken_token_hash_key`(`token_hash`),
    INDEX `AdminToken_admin_id_idx`(`admin_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AdminLog` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `admin_id` INTEGER NULL,
    `admin_name` VARCHAR(254) NOT NULL,
    `action` VARCHAR(20) NOT NULL,
    `item` VARCHAR(255) NOT NULL DEFAULT '',
    `item_id` INTEGER NULL,
    `place` VARCHAR(100) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AdminLog_created_at_idx`(`created_at`),
    INDEX `AdminLog_admin_id_created_at_idx`(`admin_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AdminToken` ADD CONSTRAINT `AdminToken_admin_id_fkey` FOREIGN KEY (`admin_id`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AdminLog` ADD CONSTRAINT `AdminLog_admin_id_fkey` FOREIGN KEY (`admin_id`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- Accounts that already exist keep everything they had
UPDATE `User` SET `full_access` = true;
