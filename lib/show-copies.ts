import "server-only";

import { and, eq, gte, sql, type SQL } from "drizzle-orm";
import type { getDb } from "./db";
import { entries, episodeTicks, seasonRatings } from "./db/schema.ts";
import { hasAired } from "./show-progress.ts";
import type { SeasonEpisodes } from "./tmdb";

type CopyWriter = Pick<ReturnType<typeof getDb>, "execute">;

export function eligibleSeasonRatings(entryId: string | typeof entries.id, userId: string | typeof entries.userId, cutoff: Date) {
  return and(eq(seasonRatings.entryId, entryId), eq(seasonRatings.userId, userId), gte(seasonRatings.verifiedAt, cutoff));
}

export async function correctShowCopies(
  db: CopyWriter, scope: SQL, lists: SeasonEpisodes[], completeAt?: Date,
  repairTick?: { tmdbEpisodeId: number; cutoff: Date },
) {
  const regular = lists.filter(({ seasonNumber }) => seasonNumber >= 1);
  if (!regular.length && !completeAt) return;
  const today = new Date().toISOString().slice(0, 10);
  const episodes = regular.flatMap(({ episodes, fetchedAt }) => episodes
    .filter(({ id }) => !repairTick || id === repairTick.tmdbEpisodeId)
    .map(({ id, seasonNumber, episodeNumber, name, airDate }) =>
      ({ id, seasonNumber, episodeNumber, name: name || null, fetchedAt, aired: hasAired(airDate, today) })));
  const seasons = repairTick ? [] : regular.map(({ id, seasonNumber, fetchedAt, episodes }) => ({
    id, seasonNumber, fetchedAt, aired: episodes.some(({ airDate }) => hasAired(airDate, today)),
  }));
  // Absence is only as recent as the oldest observation in a complete regular-season snapshot.
  const missingAt = completeAt && regular.reduce(
    (oldest, { fetchedAt }) => fetchedAt < oldest ? fetchedAt : oldest, completeAt,
  );
  await db.execute(sql`
    WITH scoped AS (
      SELECT id, user_id, favourite_episode_tmdb_id, favourite_episode_observed_at, favourite_episode_missing,
        favourite_season_tmdb_id, favourite_season_observed_at, favourite_season_missing
      FROM ${entries} WHERE ${scope}
      ORDER BY id FOR NO KEY UPDATE
    ), observed AS (
      SELECT DISTINCT ON (id) id, "seasonNumber", "episodeNumber", name, "fetchedAt", aired
      FROM jsonb_to_recordset(${JSON.stringify(episodes)}::jsonb) AS episode(
        id integer, "seasonNumber" integer, "episodeNumber" integer, name text, "fetchedAt" timestamp, aired boolean
      )
      ORDER BY id, "fetchedAt" DESC
    ), observed_seasons AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(seasons)}::jsonb) AS season(
        id integer, "seasonNumber" integer, "fetchedAt" timestamp, aired boolean
      )
    ), stamp AS (
      SELECT ${missingAt?.toISOString() ?? null}::timestamp AS missing_at
    ), candidates AS (
      SELECT tick.id, observed.id AS present, "seasonNumber", "episodeNumber", "fetchedAt", aired
      FROM ${episodeTicks} tick
      JOIN scoped ON scoped.id = tick.entry_id AND scoped.user_id = tick.user_id
      LEFT JOIN observed ON observed.id = tick.tmdb_episode_id
      ${repairTick ? sql`WHERE observed.id IS NOT NULL AND (
        tick.verified_at < ${repairTick.cutoff.toISOString()}::timestamp OR tick.missing_at IS NOT NULL
        OR tick.season_number IS DISTINCT FROM observed."seasonNumber"
        OR tick.episode_number IS DISTINCT FROM observed."episodeNumber"
      )` : sql``}
    ), corrected AS (
      UPDATE ${episodeTicks} tick
      SET season_number = CASE WHEN present IS NULL THEN tick.season_number ELSE "seasonNumber" END,
          episode_number = CASE WHEN present IS NULL THEN tick.episode_number ELSE "episodeNumber" END,
          verified_at = coalesce("fetchedAt", tick.verified_at),
          -- Equal stamps identify a confirmed unaired episode. Absence has a newer stamp.
          missing_at = CASE WHEN present IS NULL THEN stamp.missing_at WHEN NOT aired THEN "fetchedAt" END
      FROM candidates CROSS JOIN stamp
      WHERE tick.id = candidates.id
        AND (coalesce(greatest(tick.verified_at, tick.missing_at), '-infinity'::timestamp)
          < coalesce("fetchedAt", stamp.missing_at)
          OR (aired AND tick.verified_at = "fetchedAt" AND tick.missing_at = tick.verified_at))
    ), corrected_ratings AS (
      UPDATE ${seasonRatings} rating SET season_number = "seasonNumber", verified_at = "fetchedAt"
      FROM scoped CROSS JOIN observed_seasons season
      WHERE rating.entry_id = scoped.id AND rating.user_id = scoped.user_id AND rating.tmdb_season_id = season.id
        AND (rating.verified_at IS NULL OR rating.verified_at < "fetchedAt")
    ), favourites AS (
      SELECT scoped.id, episode.aired AS episode_aired, season.aired AS season_aired,
        episode."seasonNumber" AS episode_season, episode."episodeNumber" AS episode_number, episode.name,
        season."seasonNumber" AS season_number,
        coalesce(episode."fetchedAt", stamp.missing_at) AS episode_at,
        coalesce(season."fetchedAt", stamp.missing_at) AS season_at,
        -- A partial snapshot can confirm presence or an unaired item. Recovery from confirmed absence
        -- requires a complete snapshot newer than the absence.
        scoped.favourite_episode_observed_at < coalesce(episode."fetchedAt", stamp.missing_at)
          AND (scoped.favourite_episode_missing IS NOT TRUE OR episode.aired IS NOT TRUE
            OR scoped.favourite_episode_observed_at < stamp.missing_at) AS refresh_episode,
        scoped.favourite_season_observed_at < coalesce(season."fetchedAt", stamp.missing_at)
          AND (scoped.favourite_season_missing IS NOT TRUE OR season.aired IS NOT TRUE
            OR scoped.favourite_season_observed_at < stamp.missing_at) AS refresh_season
      FROM scoped CROSS JOIN stamp
      LEFT JOIN observed episode ON episode.id = scoped.favourite_episode_tmdb_id
      LEFT JOIN observed_seasons season ON season.id = scoped.favourite_season_tmdb_id
      WHERE ${!repairTick} AND (scoped.favourite_episode_tmdb_id IS NOT NULL OR scoped.favourite_season_tmdb_id IS NOT NULL)
    )
    UPDATE ${entries} entry SET
      favourite_episode_season = CASE WHEN refresh_episode THEN CASE WHEN episode_aired THEN episode_season END ELSE entry.favourite_episode_season END,
      favourite_episode_number = CASE WHEN refresh_episode THEN CASE WHEN episode_aired THEN episode_number END ELSE entry.favourite_episode_number END,
      favourite_episode_name = CASE WHEN refresh_episode THEN CASE WHEN episode_aired THEN name END ELSE entry.favourite_episode_name END,
      favourite_episode_verified_at = CASE WHEN refresh_episode THEN CASE WHEN episode_aired THEN episode_at END ELSE entry.favourite_episode_verified_at END,
      favourite_episode_observed_at = CASE WHEN refresh_episode THEN episode_at ELSE entry.favourite_episode_observed_at END,
      favourite_episode_missing = CASE WHEN refresh_episode THEN CASE WHEN episode_aired IS NOT TRUE THEN true END ELSE entry.favourite_episode_missing END,
      favourite_season_number = CASE WHEN refresh_season THEN CASE WHEN season_aired THEN season_number END ELSE entry.favourite_season_number END,
      favourite_season_verified_at = CASE WHEN refresh_season THEN CASE WHEN season_aired THEN season_at END ELSE entry.favourite_season_verified_at END,
      favourite_season_observed_at = CASE WHEN refresh_season THEN season_at ELSE entry.favourite_season_observed_at END,
      favourite_season_missing = CASE WHEN refresh_season THEN CASE WHEN season_aired IS NOT TRUE THEN true END ELSE entry.favourite_season_missing END
    FROM favourites WHERE entry.id = favourites.id AND (refresh_episode OR refresh_season)
  `);
}
