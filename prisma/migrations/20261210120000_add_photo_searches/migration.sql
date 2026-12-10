-- CreateTable
CREATE TABLE `PhotoSearch` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `area` BOOLEAN NOT NULL,
    `guess` VARCHAR(100) NOT NULL,
    `guess_kind` VARCHAR(10) NOT NULL,
    `margin` DOUBLE NOT NULL,
    `best_score` DOUBLE NULL,
    `results` INTEGER NOT NULL,
    `first_sub_category` VARCHAR(191) NULL,
    `outcome` VARCHAR(20) NOT NULL,
    `thumb` MEDIUMBLOB NOT NULL,

    INDEX `PhotoSearch_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
