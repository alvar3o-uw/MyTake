UPDATE titles
SET refreshed_at = (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - interval '31 days'
WHERE state = 'ok' AND is_romaji = true;
