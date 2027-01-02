-- Photo searches keep a large copy too, and a deleted photo leaves its row for the numbers
ALTER TABLE `PhotoSearch` MODIFY `thumb` MEDIUMBLOB NULL, ADD COLUMN `photo` MEDIUMBLOB NULL;

-- The answers of the searches that are there now, so there is something to compare with. Test accounts are not counted.
INSERT INTO `DayCount` (`kind`, `name`, `day`, `count`)
SELECT 'photo_answer', s.`answer`, s.`day`, COUNT(*)
FROM (
    SELECT CASE
            WHEN p.`outcome` = 'results' AND p.`best_score` >= 0.7 THEN 'close'
            WHEN p.`outcome` = 'results' THEN 'related'
            WHEN p.`guess_kind` = 'off' THEN 'off'
            WHEN p.`guess_kind` = 'missing' THEN 'missing'
            ELSE 'none'
        END AS `answer`,
        DATE(p.`created_at`) AS `day`
    FROM `PhotoSearch` p
    LEFT JOIN `SiteUser` u ON u.`id` = p.`site_user_id`
    WHERE u.`is_test` IS NULL OR u.`is_test` = false
) s
GROUP BY s.`answer`, s.`day`;
