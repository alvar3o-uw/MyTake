import "server-only";

import { sql, type SQL } from "drizzle-orm";
import type { getDb } from "./db";
import { entries, episodeTicks, seasonRatings } from "./db/schema";
import type { SeasonEpisodes } from "./tmdb";

type CopyWriter = Pick<ReturnType<typeof getDb>, "execute">;

export async function correctShowCopies(db: CopyWriter, scope: SQL, lists: SeasonEpisodes[], completeAt?: Date) {
  const regular = lists.filter(({ seasonNumber }) => seasonNumber >= 1);
  if (!regular.length && !completeAt) return;
  const today = new Date().toISOString().slice(0, 10);
  const episodes = regular.flatMap(({ episodes, fetchedAt }) => episodes.map(({ id, seasonNumber, episodeNumber, airDate }) =>
    ({ id, seasonNumber, episodeNumber, fetchedAt, aired: airDate !== null && airDate <= today })));
  const seasons = regular.map(({ id, seasonNumber, fetchedAt }) => ({ id, seasonNumber, fetchedAt }));
  // Absence is only as recent as the oldest observation in a complete regular-season snapshot.
  const missingAt = completeAt && regular.reduce(
    (oldest, { fetchedAt }) => fetchedAt < oldest ? fetchedAt : oldest, completeAt,
  );
  await db.execute(sql`
    WITH scoped AS (
      SELECT id, user_id FROM ${entries} WHERE ${scope}
      ORDER BY id FOR NO KEY UPDATE
    ), observed AS (
      SELECT DISTINCT ON (id) id, "seasonNumber", "episodeNumber", "fetchedAt", aired
      FROM jsonb_to_recordset(${JSON.stringify(episodes)}::jsonb) AS episode(
        id integer, "seasonNumber" integer, "episodeNumber" integer, "fetchedAt" timestamp, aired boolean
      )
      ORDER BY id, "fetchedAt" DESC
    ), candidates AS (
      SELECT tick.id, observed.id AS present, "seasonNumber", "episodeNumber", "fetchedAt", aired
      FROM ${episodeTicks} tick
      JOIN scoped ON scoped.id = tick.entry_id AND scoped.user_id = tick.user_id
      LEFT JOIN observed ON observed.id = tick.tmdb_episode_id
    ), corrected AS (
      UPDATE ${episodeTicks} tick
      SET season_number = CASE WHEN present IS NULL THEN tick.season_number ELSE "seasonNumber" END,
          episode_number = CASE WHEN present IS NULL THEN tick.episode_number ELSE "episodeNumber" END,
          verified_at = coalesce("fetchedAt", tick.verified_at),
          -- Equal stamps identify a confirmed unaired episode. Absence has a newer stamp.
          missing_at = CASE WHEN present IS NULL THEN stamp.missing_at WHEN NOT aired THEN "fetchedAt" END
      FROM candidates CROSS JOIN (SELECT ${missingAt?.toISOString() ?? null}::timestamp AS missing_at) stamp
      WHERE tick.id = candidates.id
        AND (coalesce(greatest(tick.verified_at, tick.missing_at), '-infinity'::timestamp)
          < coalesce("fetchedAt", stamp.missing_at)
          OR (aired AND tick.verified_at = "fetchedAt" AND tick.missing_at = tick.verified_at))
    )
    UPDATE ${seasonRatings} rating SET season_number = "seasonNumber", verified_at = "fetchedAt"
    FROM scoped CROSS JOIN jsonb_to_recordset(${JSON.stringify(seasons)}::jsonb) AS season(
      id integer, "seasonNumber" integer, "fetchedAt" timestamp
    )
    WHERE rating.entry_id = scoped.id AND rating.user_id = scoped.user_id AND rating.tmdb_season_id = season.id
      AND (rating.verified_at IS NULL OR rating.verified_at < "fetchedAt")
  `);
}
