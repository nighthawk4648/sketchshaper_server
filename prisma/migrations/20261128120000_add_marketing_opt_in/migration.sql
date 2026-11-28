-- AlterTable
ALTER TABLE `SiteUser` ADD COLUMN `marketing_opt_in` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `marketing_opt_in_at` DATETIME(3) NULL;
