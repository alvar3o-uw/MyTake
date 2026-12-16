BEGIN;
TRUNCATE titles;
UPDATE entries SET favourite_episode_season = NULL, favourite_episode_number = NULL,
  favourite_episode_name = NULL, favourite_episode_verified_at = NULL,
  favourite_season_number = NULL, favourite_season_verified_at = NULL
WHERE favourite_episode_verified_at IS NOT NULL OR favourite_season_verified_at IS NOT NULL;
UPDATE episode_ticks SET season_number = NULL, episode_number = NULL, verified_at = NULL, missing_at = NULL;
UPDATE season_ratings SET season_number = NULL, verified_at = NULL;
COMMIT;
