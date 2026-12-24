-- AlterTable
ALTER TABLE `Gallery` ADD COLUMN `title` VARCHAR(191) NOT NULL DEFAULT '',
    ADD COLUMN `made_by` VARCHAR(191) NOT NULL DEFAULT '',
    ADD COLUMN `alt` VARCHAR(191) NOT NULL DEFAULT '',
    ADD COLUMN `is_shown` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `position` INTEGER NOT NULL DEFAULT 0;

-- Keep today's newest-first order
UPDATE `Gallery` SET `position` = -`id`;

-- CreateTable
CREATE TABLE `GalleryAsset` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `gallery_id` INTEGER NOT NULL,
    `asset_id` INTEGER NOT NULL,
    `position` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `GalleryAsset_gallery_id_idx`(`gallery_id`),
    INDEX `GalleryAsset_asset_id_idx`(`asset_id`),
    UNIQUE INDEX `GalleryAsset_gallery_id_asset_id_key`(`gallery_id`, `asset_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `GalleryAsset` ADD CONSTRAINT `GalleryAsset_gallery_id_fkey` FOREIGN KEY (`gallery_id`) REFERENCES `Gallery`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `GalleryAsset` ADD CONSTRAINT `GalleryAsset_asset_id_fkey` FOREIGN KEY (`asset_id`) REFERENCES `Asset`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
