import "server-only";

import { eq, sql } from "drizzle-orm";
import type { getDb } from "./db/index.ts";
import { episodeTicks, type entries } from "./db/schema.ts";
import type { SeasonEpisodes } from "./tmdb/index.ts";

type Entry = typeof entries.$inferSelect;

export function hasAired(date: string | null, today: string) {
  return date !== null && date <= today;
}

export function airedTicks(seasons: SeasonEpisodes[], today = new Date().toISOString().slice(0, 10)) {
  return seasons.flatMap(({ fetchedAt, episodes }) => episodes
    .filter(({ seasonNumber, airDate }) => seasonNumber >= 1 && hasAired(airDate, today))
    .map(({ id, seasonNumber, episodeNumber }) => ({
      tmdbEpisodeId: id, seasonNumber, episodeNumber, verifiedAt: fetchedAt,
    })));
}

export type TickCopy = ReturnType<typeof airedTicks>[number];

export async function insertTicks(
  db: Pick<ReturnType<typeof getDb>, "execute">,
  entry: Pick<Entry, "id" | "userId">,
  copies: TickCopy[],
) {
  if (copies.length === 0) return false;
  // One bound payload keeps the insert within PostgreSQL's parameter limit even for very long shows.
  const { rows: [result] } = await db.execute<{ changed: boolean }>(sql`
    WITH added AS (
      INSERT INTO ${episodeTicks} (id, entry_id, user_id, tmdb_episode_id, season_number, episode_number, verified_at)
      SELECT gen_random_uuid()::text, ${entry.id}, ${entry.userId}, "tmdbEpisodeId", "seasonNumber",
        "episodeNumber", "verifiedAt"
      FROM jsonb_to_recordset(${JSON.stringify(copies)}::jsonb) AS episode(
        "tmdbEpisodeId" integer, "seasonNumber" integer, "episodeNumber" integer, "verifiedAt" timestamp
      )
      ON CONFLICT (entry_id, tmdb_episode_id) DO NOTHING
      RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM added) AS changed
  `);
  return result.changed;
}

export async function tickedEpisodeIds(
  db: Pick<ReturnType<typeof getDb>, "select">, id: string,
) {
  const ticks = await db.select({ id: episodeTicks.tmdbEpisodeId }).from(episodeTicks).where(eq(episodeTicks.entryId, id));
  return new Set(ticks.map((tick) => tick.id));
}

export function allAiredEpisodesTicked(aired: TickCopy[], ticked: Set<number>) {
  return aired.length > 0 && aired.every(({ tmdbEpisodeId }) => ticked.has(tmdbEpisodeId));
}
