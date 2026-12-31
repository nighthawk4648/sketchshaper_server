-- Social: four types, show/hide, badges and pasted code, and one look for all icons

-- Every new column has a default or is nullable, so the server before this one keeps working
ALTER TABLE `Social` ADD COLUMN `type` VARCHAR(10) NOT NULL DEFAULT 'network',
    ADD COLUMN `is_shown` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `svg` TEXT NULL,
    ADD COLUMN `code` TEXT NULL,
    ADD COLUMN `pieces` TEXT NULL,
    ADD COLUMN `closed` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `box_width` INTEGER NOT NULL DEFAULT 240,
    ADD COLUMN `box_height` INTEGER NOT NULL DEFAULT 56,
    ADD COLUMN `height` VARCHAR(10) NOT NULL DEFAULT 'medium',
    ADD COLUMN `back` VARCHAR(10) NOT NULL DEFAULT 'none',
    MODIFY `url` VARCHAR(500) NOT NULL;

-- What the old panel left behind: the word "undefined" for no picture, and stray tabs or line breaks in links
UPDATE `Social` SET `icon` = '' WHERE `icon` = 'undefined';
UPDATE `Social` SET `url` = TRIM(REPLACE(REPLACE(REPLACE(`url`, CHAR(9), ''), CHAR(10), ''), CHAR(13), ''));

-- An entry with a picture is a badge. Patreon stays hidden, as the website hides it today.
UPDATE `Social` SET `type` = 'badge' WHERE `icon` <> '';
UPDATE `Social` SET `is_shown` = false WHERE `url` LIKE '%patreon.com%';
-- Its text is dark
UPDATE `Social` SET `back` = 'light' WHERE `url` LIKE '%techbehemoths.com%';
UPDATE `Social` SET `order` = `id`;

CREATE TABLE `SocialLook` (
    `id` INTEGER NOT NULL DEFAULT 1,
    `version` INTEGER NOT NULL DEFAULT 1,
    `shape` VARCHAR(10) NOT NULL DEFAULT 'circle',
    `size` VARCHAR(10) NOT NULL DEFAULT 'medium',
    `colors` VARCHAR(10) NOT NULL DEFAULT 'site',
    `contact` BOOLEAN NOT NULL DEFAULT false,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `SocialLook` (`id`) VALUES (1);
