-- CreateTable
CREATE TABLE `TeamMember` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `owner_id` INTEGER NOT NULL,
    `email` VARCHAR(254) NOT NULL,
    `added_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `TeamMember_email_idx`(`email`),
    UNIQUE INDEX `TeamMember_owner_id_email_key`(`owner_id`, `email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `TeamMember` ADD CONSTRAINT `TeamMember_owner_id_fkey` FOREIGN KEY (`owner_id`) REFERENCES `SiteUser`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
