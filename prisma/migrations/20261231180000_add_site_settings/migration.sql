-- Application settings: the announcement bar, contact details, the share picture and two texts.
-- The old `Setting` table stays for now.

CREATE TABLE `SiteSettings` (
    `id` INTEGER NOT NULL DEFAULT 1,
    `version` INTEGER NOT NULL DEFAULT 1,
    `bar_on` BOOLEAN NOT NULL DEFAULT true,
    `bar_round` INTEGER NOT NULL DEFAULT 1,
    `bar_strong` VARCHAR(40) NOT NULL DEFAULT '',
    `bar_text` VARCHAR(90) NOT NULL DEFAULT '',
    `bar_link_text` VARCHAR(30) NOT NULL DEFAULT '',
    `bar_link` VARCHAR(500) NOT NULL DEFAULT '',
    `bar_colors` VARCHAR(10) NOT NULL DEFAULT 'green',
    `own_bg` VARCHAR(7) NOT NULL DEFAULT '#162c1f',
    `own_text` VARCHAR(7) NOT NULL DEFAULT '#eef3e6',
    `own_strong` VARCHAR(7) NOT NULL DEFAULT '#e8c96a',
    `bar_who` VARCHAR(10) NOT NULL DEFAULT 'free',
    `bar_pro_text` VARCHAR(60) NOT NULL DEFAULT '',
    `can_close` BOOLEAN NOT NULL DEFAULT false,
    `show_days` BOOLEAN NOT NULL DEFAULT false,
    `first_day` DATE NULL,
    `last_day` DATE NULL,
    `whatsapp_on` BOOLEAN NOT NULL DEFAULT false,
    `whatsapp` VARCHAR(30) NOT NULL DEFAULT '',
    `email` VARCHAR(191) NOT NULL DEFAULT '',
    `share_image` VARCHAR(191) NOT NULL DEFAULT '',
    `footer_text` VARCHAR(300) NOT NULL DEFAULT '',
    `google_text` VARCHAR(300) NOT NULL DEFAULT '',

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- What the website shows today
INSERT INTO `SiteSettings` (`id`, `bar_strong`, `bar_text`, `bar_link_text`, `bar_link`, `bar_pro_text`, `email`, `footer_text`, `google_text`) VALUES (
    1,
    'New year offer:',
    '50% off every plan',
    'See plans',
    '/pricing',
    'Happy New Year 2027',
    'support@sketchshaper.com',
    'A curated cloud library of 1000+ textures and SketchUp-ready 3D models crafted by architectural visualization experts.',
    'Discover free and pro SketchUp 3D models, high-quality textures, and helpful plugins for your next creative project.'
);
