-- What Google's URL inspection last said about each page of the sitemap

CREATE TABLE `PageCheck` (
    `path` VARCHAR(191) NOT NULL,
    `state` VARCHAR(80) NOT NULL,
    `checked_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`path`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
