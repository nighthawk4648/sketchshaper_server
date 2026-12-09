-- CreateTable
CREATE TABLE `ImageVector` (
    `uid` VARCHAR(191) NOT NULL,
    `source` VARCHAR(512) NOT NULL,
    `model` VARCHAR(100) NOT NULL,
    `vector` BLOB NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`uid`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
