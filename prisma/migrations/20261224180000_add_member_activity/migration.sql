-- AlterTable
ALTER TABLE `SiteUser` ADD COLUMN `is_test` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `PhotoSearch` ADD COLUMN `site_user_id` INTEGER NULL;

-- CreateTable
CREATE TABLE `AssetDownload` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `site_user_id` INTEGER NOT NULL,
    `asset_id` INTEGER NOT NULL,
    `source` VARCHAR(10) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AssetDownload_site_user_id_created_at_idx`(`site_user_id`, `created_at`),
    INDEX `AssetDownload_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `PhotoSearch_site_user_id_created_at_idx` ON `PhotoSearch`(`site_user_id`, `created_at`);

-- AddForeignKey
ALTER TABLE `PhotoSearch` ADD CONSTRAINT `PhotoSearch_site_user_id_fkey` FOREIGN KEY (`site_user_id`) REFERENCES `SiteUser`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssetDownload` ADD CONSTRAINT `AssetDownload_site_user_id_fkey` FOREIGN KEY (`site_user_id`) REFERENCES `SiteUser`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssetDownload` ADD CONSTRAINT `AssetDownload_asset_id_fkey` FOREIGN KEY (`asset_id`) REFERENCES `Asset`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
