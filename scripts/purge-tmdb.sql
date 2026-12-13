BEGIN;
TRUNCATE titles;
UPDATE episode_ticks SET season_number = NULL, episode_number = NULL, verified_at = NULL, missing_at = NULL;
UPDATE season_ratings SET season_number = NULL, verified_at = NULL;
COMMIT;
