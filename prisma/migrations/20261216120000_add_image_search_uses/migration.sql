-- CreateTable
CREATE TABLE `ImageSearchUse` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `site_user_id` INTEGER NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ImageSearchUse_site_user_id_created_at_idx`(`site_user_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ImageSearchUse` ADD CONSTRAINT `ImageSearchUse_site_user_id_fkey` FOREIGN KEY (`site_user_id`) REFERENCES `SiteUser`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
