-- Supported by: any number of logos, and one row for the words and the look

-- SupportedBy is left as it is, so the server before this one keeps working
CREATE TABLE `SupportedLogo` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(80) NOT NULL,
    `url` VARCHAR(500) NOT NULL DEFAULT '',
    `image` VARCHAR(191) NOT NULL,
    `is_shown` BOOLEAN NOT NULL DEFAULT true,
    `zoom` INTEGER NOT NULL DEFAULT 100,
    `back` VARCHAR(10) NOT NULL DEFAULT 'same',
    `last_day` DATE NULL,
    `order` INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `SupportedSection` (
    `id` INTEGER NOT NULL DEFAULT 1,
    `version` INTEGER NOT NULL DEFAULT 1,
    `is_on` BOOLEAN NOT NULL DEFAULT true,
    `title` VARCHAR(80) NOT NULL DEFAULT '',
    `text` VARCHAR(190) NOT NULL DEFAULT '',
    `button_on` BOOLEAN NOT NULL DEFAULT false,
    `button_text` VARCHAR(40) NOT NULL DEFAULT 'Become a supporter',
    `button_link` VARCHAR(500) NOT NULL DEFAULT '/contact',
    `layout` VARCHAR(10) NOT NULL DEFAULT 'still',
    `speed` VARCHAR(10) NOT NULL DEFAULT 'normal',
    `card` VARCHAR(10) NOT NULL DEFAULT 'dark',
    `size` VARCHAR(10) NOT NULL DEFAULT 'medium',
    `colour` VARCHAR(10) NOT NULL DEFAULT 'own',
    `align` VARCHAR(10) NOT NULL DEFAULT 'center',
    `cols` INTEGER NOT NULL DEFAULT 5,
    `phone` INTEGER NOT NULL DEFAULT 3,
    `ticks` BOOLEAN NOT NULL DEFAULT true,
    `glow` BOOLEAN NOT NULL DEFAULT true,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `SupportedSection` (`id`) VALUES (1);

-- The words of the first row, on one line and cut to length
UPDATE `SupportedSection` AS `s`
JOIN (SELECT `title`, `short_description` FROM `SupportedBy` ORDER BY `id` LIMIT 1) AS `first`
SET `s`.`title` = LEFT(REPLACE(REPLACE(`first`.`title`, CHAR(13), ''), CHAR(10), ' '), 80),
    `s`.`text` = LEFT(REPLACE(REPLACE(`first`.`short_description`, CHAR(13), ''), CHAR(10), ' '), 190);

-- Every picture of every row, in order
INSERT INTO `SupportedLogo` (`name`, `image`, `order`)
SELECT CASE
        WHEN `image` LIKE 'we-have-a-seat-for-you%' THEN 'We Have a Seat for You'
        WHEN `image` LIKE 'imageTwo-1752643538461%' THEN 'Crate & Barrel'
        WHEN `image` LIKE 'imageThree-1752643538461%' THEN 'IKEA'
        WHEN `image` LIKE 'imageFour-1752643538462%' THEN 'Wayfair'
        WHEN `image` LIKE 'imageFive-1752643538462%' THEN 'SketchUp'
        ELSE 'Supporter'
    END,
    `image`,
    `row_id` * 5 + `slot`
FROM (
    SELECT `id` AS `row_id`, 1 AS `slot`, `imageOne` AS `image` FROM `SupportedBy`
    UNION ALL SELECT `id`, 2, `imageTwo` FROM `SupportedBy`
    UNION ALL SELECT `id`, 3, `imageThree` FROM `SupportedBy`
    UNION ALL SELECT `id`, 4, `imageFour` FROM `SupportedBy`
    UNION ALL SELECT `id`, 5, `imageFive` FROM `SupportedBy`
) AS `pictures`
WHERE `image` NOT IN ('', 'undefined')
ORDER BY `row_id`, `slot`;
