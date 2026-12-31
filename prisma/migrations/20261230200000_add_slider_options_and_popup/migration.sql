-- Slider options (rich titles, buttons, focus point, order, days) and the pop-up advert

-- An empty `title` means the name as it is, so slides saved by the server before this one keep working
ALTER TABLE `Slider` ADD COLUMN `title` TEXT NULL,
    ADD COLUMN `button_text` VARCHAR(40) NOT NULL DEFAULT '',
    ADD COLUMN `button_link` VARCHAR(500) NOT NULL DEFAULT '',
    ADD COLUMN `button_color` VARCHAR(10) NOT NULL DEFAULT 'green',
    ADD COLUMN `place` VARCHAR(10) NOT NULL DEFAULT 'low',
    ADD COLUMN `focus_x` INTEGER NOT NULL DEFAULT 50,
    ADD COLUMN `focus_y` INTEGER NOT NULL DEFAULT 50,
    ADD COLUMN `is_shown` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `position` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `first_day` DATE NULL,
    ADD COLUMN `last_day` DATE NULL;

-- The slides that are there already keep their look: text in the middle, in the order of their ids
UPDATE `Slider` SET `place` = 'middle', `position` = `id`;

CREATE TABLE `HomeSlider` (
    `id` INTEGER NOT NULL DEFAULT 1,
    `is_on` BOOLEAN NOT NULL DEFAULT true,
    `version` INTEGER NOT NULL DEFAULT 1,
    `text` VARCHAR(500) NOT NULL,
    `movement` VARCHAR(10) NOT NULL DEFAULT 'slide',
    `seconds` INTEGER NOT NULL DEFAULT 6,
    `arrows` BOOLEAN NOT NULL DEFAULT false,
    `shade` VARCHAR(10) NOT NULL DEFAULT 'medium',

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- The one text under the headline is the first slide's
INSERT INTO `HomeSlider` (`id`, `text`) VALUES (1, COALESCE(
    (SELECT LEFT(`short_description`, 500) FROM `Slider` ORDER BY `id` LIMIT 1),
    'A library of high-quality SketchUp 3D models, textures, and plugins for architects, interior designers, and 3D artists.'
));

CREATE TABLE `Popup` (
    `id` INTEGER NOT NULL DEFAULT 1,
    `is_on` BOOLEAN NOT NULL DEFAULT true,
    `round` INTEGER NOT NULL DEFAULT 1,
    `version` INTEGER NOT NULL DEFAULT 1,
    `image` VARCHAR(191) NOT NULL DEFAULT '',
    `alt` VARCHAR(191) NOT NULL DEFAULT '',
    `small_line` VARCHAR(80) NOT NULL DEFAULT '',
    `title` TEXT NOT NULL,
    `text` TEXT NOT NULL,
    `button_text` VARCHAR(40) NOT NULL DEFAULT '',
    `button_link` VARCHAR(500) NOT NULL DEFAULT '',
    `layout` VARCHAR(10) NOT NULL DEFAULT 'top',
    `size` VARCHAR(10) NOT NULL DEFAULT 'medium',
    `place` VARCHAR(10) NOT NULL DEFAULT 'middle',
    `colors` VARCHAR(10) NOT NULL DEFAULT 'green',
    `own_bg` VARCHAR(7) NOT NULL DEFAULT '#15201a',
    `own_text` VARCHAR(7) NOT NULL DEFAULT '#eef3e6',
    `own_button` VARCHAR(7) NOT NULL DEFAULT '#4fdb86',
    `audience` VARCHAR(10) NOT NULL DEFAULT 'free',
    `often` VARCHAR(10) NOT NULL DEFAULT 'once',
    `days` INTEGER NOT NULL DEFAULT 3,
    `pages` VARCHAR(10) NOT NULL DEFAULT 'all',
    `delay` INTEGER NOT NULL DEFAULT 4,
    `first_day` DATE NULL,
    `last_day` DATE NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Today's new year pop-up
INSERT INTO `Popup` (`id`, `image`, `small_line`, `title`, `text`, `button_text`, `button_link`) VALUES (
    1,
    '/assets/promo/new-year.webp',
    'New year offer',
    '[[{"t":"50% off","c":"gold"},{"t":" every plan"}]]',
    '[[{"t":"Get every PRO model for "},{"t":"$5","s":true},{"t":" "},{"t":"$2.50","b":true},{"t":" for your first month, or "},{"t":"$50","s":true},{"t":" "},{"t":"$25","b":true},{"t":" for your first year."}]]',
    'See the plans',
    '/pricing'
);
