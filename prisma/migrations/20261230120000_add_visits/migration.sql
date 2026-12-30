-- Our own visitor count for the dashboard: no IP address, account or full browser string is kept

CREATE TABLE `Visit` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `visitor` CHAR(22) NOT NULL,
    `started_at` DATETIME(3) NOT NULL,
    `last_at` DATETIME(3) NOT NULL,
    `is_new` BOOLEAN NOT NULL,
    `source` VARCHAR(100) NULL,
    `first_path` VARCHAR(191) NOT NULL,
    `country` CHAR(2) NULL,
    `device` VARCHAR(10) NOT NULL,
    `browser` VARCHAR(20) NOT NULL,
    `views` INTEGER NOT NULL DEFAULT 0,
    `seconds` INTEGER NOT NULL DEFAULT 0,

    INDEX `Visit_started_at_idx`(`started_at`),
    INDEX `Visit_visitor_last_at_idx`(`visitor`, `last_at`),
    INDEX `Visit_last_at_idx`(`last_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `PageView` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `visit_id` INTEGER NOT NULL,
    `key` CHAR(22) NOT NULL,
    `path` VARCHAR(191) NOT NULL,
    `at` DATETIME(3) NOT NULL,
    `seconds` INTEGER NOT NULL DEFAULT 0,

    UNIQUE INDEX `PageView_key_key`(`key`),
    INDEX `PageView_at_idx`(`at`),
    INDEX `PageView_visit_id_idx`(`visit_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `VisitAction` (
    `visit_id` INTEGER NOT NULL,
    `action` VARCHAR(20) NOT NULL,
    `count` INTEGER NOT NULL DEFAULT 1,

    PRIMARY KEY (`visit_id`, `action`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `PageView` ADD CONSTRAINT `PageView_visit_id_fkey` FOREIGN KEY (`visit_id`) REFERENCES `Visit`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `VisitAction` ADD CONSTRAINT `VisitAction_visit_id_fkey` FOREIGN KEY (`visit_id`) REFERENCES `Visit`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `SiteUser` ADD COLUMN `first_page` VARCHAR(191) NULL;
