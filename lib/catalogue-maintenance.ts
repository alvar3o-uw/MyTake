import "server-only";

import { and, eq, gte, isNull, ne, or, sql } from "drizzle-orm";
import fixture from "../fixtures/demo-library.json" with { type: "json" };
import { getDb } from "./db/index.ts";
import { databaseErrorCode } from "./db/errors.ts";
import { entries, episodeTicks, seasonRatings, titles } from "./db/schema.ts";
import { inTransaction } from "./db/transaction.ts";
import { correctShowCopies } from "./show-copies.ts";
import { airedTicks, allAiredEpisodesTicked, tickedEpisodeIds } from "./show-progress.ts";
import { type BeforeFetch, checkTitle, fetchTitleForRefresh, refreshShowEpisodeLists, LookupRefused, TmdbError } from "./tmdb/index.ts";

export type TitleReference = Pick<typeof entries.$inferSelect, "mediaType" | "tmdbId">;
export type Scheduler = (task: () => Promise<void>) => void;

const fixtureTitles = fixture.entries.map(({ mediaType, tmdbId }): TitleReference =>
  ({ mediaType: mediaType as TitleReference["mediaType"], tmdbId }));
const fixtureTitleKeys = sql.join(fixtureTitles.map(({ mediaType, tmdbId }) =>
  sql`(${mediaType}::text, ${tmdbId}::integer)`), sql`, `);
const TITLE_BATCH_SIZE = 8;

export function titleMatch(mediaType: TitleReference["mediaType"], tmdbId: number) {
  return and(eq(entries.mediaType, mediaType), eq(entries.tmdbId, tmdbId));
}

export function isTerminal(airingStatus: string | null) {
  return airingStatus === "Ended" || airingStatus === "Canceled";
}

// Status can change without a progress revision. Keep its timestamp strictly ordered under the entry lock.
export const nextEntryTimestamp = sql`greatest(clock_timestamp() AT TIME ZONE 'UTC', ${entries.updatedAt} + interval '1 millisecond')`;

const LIBRARY_DISPLAY_BUDGET_MS = 2500;
const DAY_MS = 86_400_000;
const FILM_REFRESH_AGE_MS = 30 * DAY_MS;
const TV_REFRESH_AGE_MS = 7 * DAY_MS;
const SHOW_COPY_REFRESH_AGE_MS = 30 * DAY_MS;
const TITLE_EXPIRY_MS = 150 * DAY_MS;
const TITLE_CLAIM_LEASE_MS = 120_000;
const TITLE_REFRESH_BUDGET_MS = 45_000;
// Leave time for expiry within the cron's 60-second route duration.
const TITLE_EXPIRY_BUDGET_MS = 13_000;

export function titleExpiryCutoff() {
  return new Date(Date.now() - TITLE_EXPIRY_MS);
}

export async function withinLibraryBudget<T, R>(
  rows: T[],
  load: (row: T, signal: AbortSignal) => Promise<R>,
  fallback: (row: T) => R,
) {
  const deadline = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<void>((resolve) => {
    timeout = setTimeout(() => {
      deadline.abort();
      resolve();
    }, LIBRARY_DISPLAY_BUDGET_MS);
  });
  return Promise.all(rows.map((row) => Promise.race([
    load(row, deadline.signal),
    budget.then(() => fallback(row)),
  ]))).finally(() => {
    clearTimeout(timeout);
    deadline.abort();
  });
}

const latinFold: Record<string, string> = { ł: "l", ø: "o", æ: "ae", œ: "oe", ß: "ss", đ: "d", ı: "i", þ: "th" };

type CheckedTitle = Awaited<ReturnType<typeof checkTitle>>;

function titleAiringCopy({ lastEpisodeToAir, nextEpisodeToAir, airingStatus, inProduction }:
  Pick<CheckedTitle, "lastEpisodeToAir" | "nextEpisodeToAir" | "airingStatus" | "inProduction"> = {}) {
  return {
    lastAiredEpisodeSeason: lastEpisodeToAir?.seasonNumber ?? null,
    lastAiredEpisodeNumber: lastEpisodeToAir?.episodeNumber ?? null,
    lastAiredEpisodeAirDate: lastEpisodeToAir?.airDate ?? null,
    nextEpisodeSeason: nextEpisodeToAir?.seasonNumber ?? null,
    nextEpisodeNumber: nextEpisodeToAir?.episodeNumber ?? null,
    nextEpisodeAirDate: nextEpisodeToAir?.airDate ?? null,
    airingStatus: airingStatus ?? null,
    inProduction: inProduction ?? null,
  };
}

export function titleCopy({ name, isRomaji, year, medium, posterPath, lastAiredSeason, seasonCount, ...detail }: CheckedTitle) {
  const sortName = name.normalize("NFKD").replace(/\p{Mark}/gu, "").toLowerCase()
    .replace(/[łøæœßđıþ]/g, (letter) => latinFold[letter]);
  const now = new Date();
  return {
    state: "ok" as const, name, sortName, isRomaji, year, medium, posterPath,
    lastAiredSeason: lastAiredSeason ?? null, seasonCount: seasonCount ?? null,
    ...titleAiringCopy(detail),
    refreshedAt: now, checkedAt: now,
  };
}

export async function fillMissingTitles(
  keys: TitleReference[], db: Pick<ReturnType<typeof getDb>, "insert"> = getDb(), replaceBefore?: Date, beforeFetch?: BeforeFetch,
) {
  const pending = (key: TitleReference) => ({ ...key, state: "pending" as const });
  const results = await withinLibraryBudget<TitleReference, typeof titles.$inferInsert | null>(
    keys,
    async (key, signal) => {
      try {
        return { ...key, ...titleCopy(await checkTitle(key.mediaType, key.tmdbId, signal, beforeFetch)) };
      } catch (error) {
        if (!(error instanceof TmdbError)) throw error;
        if (error instanceof LookupRefused) return null;
        if (signal.aborted) return pending(key);
        return { ...key, state: error.code === "not-found" ? "gone" : "pending", checkedAt: new Date() };
      }
    },
    pending,
  );

  // Use the same write order across owners and stay below PostgreSQL's bind parameter limit.
  const copies = results.filter(copy => copy !== null);
  copies.sort((a, b) => a.mediaType.localeCompare(b.mediaType) || a.tmdbId - b.tmdbId);
  const batchSize = 1000;
  for (let start = 0; start < copies.length; start += batchSize) {
    await db.insert(titles).values(copies.slice(start, start + batchSize)).onConflictDoUpdate({
      target: [titles.mediaType, titles.tmdbId],
      set: {
        state: "ok",
        name: sql`excluded.name`,
        sortName: sql`excluded.sort_name`,
        isRomaji: sql`excluded.is_romaji`,
        year: sql`excluded.year`,
        medium: sql`excluded.medium`,
        posterPath: sql`excluded.poster_path`,
        lastAiredSeason: sql`excluded.last_aired_season`,
        seasonCount: sql`excluded.season_count`,
        lastAiredEpisodeSeason: sql`excluded.last_aired_episode_season`,
        lastAiredEpisodeNumber: sql`excluded.last_aired_episode_number`,
        lastAiredEpisodeAirDate: sql`excluded.last_aired_episode_air_date`,
        nextEpisodeSeason: sql`excluded.next_episode_season`,
        nextEpisodeNumber: sql`excluded.next_episode_number`,
        nextEpisodeAirDate: sql`excluded.next_episode_air_date`,
        airingStatus: sql`excluded.airing_status`,
        inProduction: sql`excluded.in_production`,
        refreshedAt: sql`excluded.refreshed_at`,
        // Invalidate even a claim made in the same millisecond.
        checkedAt: sql`greatest(excluded.checked_at, ${titles.checkedAt} + interval '1 millisecond')`,
      },
      setWhere: sql`excluded.state = 'ok' AND (${titles.state} <> 'ok'
        OR ${titles.refreshedAt} < ${sql.param(replaceBefore ?? titleExpiryCutoff(), titles.refreshedAt)})`,
    });
  }
}

export async function warmDemoTitles(db: ReturnType<typeof getDb>) {
  const startedAt = new Date();
  for (let start = 0; start < fixtureTitles.length; start += TITLE_BATCH_SIZE) {
    await fillMissingTitles(fixtureTitles.slice(start, start + TITLE_BATCH_SIZE), db, startedAt);
  }
  const ready = await db.$count(titles, and(
    sql`(${titles.mediaType}, ${titles.tmdbId}) IN (${fixtureTitleKeys})`,
    eq(titles.state, "ok"),
    gte(titles.refreshedAt, startedAt),
  ));
  if (ready !== fixtureTitles.length) {
    throw new Error(`Only ${ready} of ${fixtureTitles.length} demo titles are ready. Run the warm-up again.`);
  }
  return ready;
}

async function refreshShowCopies(tmdbId: number, seasonRows: unknown[], fetchedAt: Date, signal: AbortSignal, beforeFetch?: BeforeFetch) {
  const db = getDb();
  const cutoff = new Date(Date.now() - SHOW_COPY_REFRESH_AGE_MS).toISOString();
  const scope = titleMatch("tv", tmdbId)!;
  const { rows: [due] } = await inTransaction(db, (tx) => tx.execute<{
    numbers: (number | null)[]; episodeIds: number[]; seasonIds: number[];
  }>(sql`
    WITH scoped AS (
      SELECT id, favourite_episode_tmdb_id, favourite_episode_season, favourite_episode_observed_at,
        favourite_season_tmdb_id, favourite_season_number, favourite_season_observed_at
      FROM ${entries} WHERE ${scope}
    ), due_favourites AS (
      SELECT favourite.* FROM scoped CROSS JOIN LATERAL (VALUES
        (favourite_episode_season, favourite_episode_observed_at, favourite_episode_tmdb_id, NULL::integer),
        (favourite_season_number, favourite_season_observed_at, NULL::integer, favourite_season_tmdb_id)
      ) favourite(season_number, observed, episode_id, season_id)
      WHERE favourite.observed < ${cutoff}::timestamp
    ), copies AS (
      SELECT season_number, greatest(verified_at, missing_at) AS observed
      FROM ${episodeTicks} JOIN scoped ON entry_id = scoped.id WHERE season_number IS NOT NULL
      UNION ALL
      SELECT season_number, verified_at FROM ${seasonRatings} JOIN scoped ON entry_id = scoped.id WHERE season_number IS NOT NULL
      UNION ALL
      SELECT season_number, observed FROM due_favourites
    )
    SELECT ARRAY(SELECT season_number FROM copies WHERE observed < ${cutoff}::timestamp
      GROUP BY season_number ORDER BY season_number IS NOT NULL, min(observed), season_number LIMIT 20) AS numbers,
      ARRAY(SELECT DISTINCT episode_id FROM due_favourites WHERE episode_id IS NOT NULL) AS "episodeIds",
      ARRAY(SELECT DISTINCT season_id FROM due_favourites WHERE season_id IS NOT NULL) AS "seasonIds"
  `), { signal });
  if (!due.numbers.length) return;

  try {
    const priority = due.numbers.filter((number) => number !== null);
    // A retained favourite ID with no copy can have moved to any season.
    const fullSnapshotAt = priority.length < due.numbers.length ? fetchedAt : undefined;
    let { lists, complete } = await refreshShowEpisodeLists(tmdbId, seasonRows, priority, signal, fullSnapshotAt, beforeFetch);
    if (!complete && (due.episodeIds.length || due.seasonIds.length)) {
      const episodes = new Set(lists.flatMap(({ episodes }) => episodes.map(({ id }) => id)));
      const seasons = new Set(lists.map(({ id }) => id));
      if (due.episodeIds.some((id) => !episodes.has(id)) || due.seasonIds.some((id) => !seasons.has(id))) {
        try {
          ({ lists, complete } = await refreshShowEpisodeLists(tmdbId, seasonRows, [], signal, fetchedAt, beforeFetch));
        } catch (error) {
          if (!(error instanceof TmdbError)) throw error;
          // The bounded observations can still update copies if the full refresh fails.
        }
      }
    }
    if (signal.aborted) return;
    await inTransaction(db, (tx) => correctShowCopies(tx, scope, lists, complete ? fetchedAt : undefined), { signal });
  } catch (error) {
    if (!(error instanceof TmdbError)) throw error;
  }
}

async function fetchTitleCopy(mediaType: TitleReference["mediaType"], tmdbId: number, signal: AbortSignal, beforeFetch?: BeforeFetch) {
  const catalogue = await fetchTitleForRefresh(mediaType, tmdbId, signal, beforeFetch);
  const { title, posterPath, summary } = catalogue;
  return { catalogue, copy: titleCopy({ ...title, posterPath, ...summary }) };
}

async function refreshTitleBatch(signal: AbortSignal, userId?: string, beforeFetch?: BeforeFetch) {
  const db = getDb();
  const stamp = new Date();
  const leaseCutoff = new Date(stamp.getTime() - TITLE_CLAIM_LEASE_MS);
  const filmCutoff = new Date(stamp.getTime() - FILM_REFRESH_AGE_MS);
  const tvCutoff = new Date(stamp.getTime() - TV_REFRESH_AGE_MS);
  const dueCutoff = sql`CASE WHEN t.media_type = 'tv' THEN ${sql.param(tvCutoff, titles.refreshedAt)}::timestamp
    ELSE ${sql.param(filmCutoff, titles.refreshedAt)}::timestamp END`;
  const ownerPending = userId === undefined ? sql`false` : sql`t.state = 'pending' AND EXISTS (
    SELECT 1 FROM entries e WHERE e.user_id = ${userId}
      AND (e.media_type, e.tmdb_id) = (t.media_type, t.tmdb_id)
  )`;
  // Keep the claim and orphan deletion in one statement. The two writes target disjoint keys.
  const { rows } = await inTransaction(db, (tx) =>
    tx.execute<TitleReference & { deleted: boolean; ownerPending: boolean; checkedAt: string | null }>(sql`
    WITH due AS (
      SELECT t.media_type, t.tmdb_id, t.checked_at, ${ownerPending} AS owner_pending, (
        (t.media_type, t.tmdb_id) IN (${fixtureTitleKeys}) OR EXISTS (
          SELECT 1 FROM entries e WHERE (e.media_type, e.tmdb_id) = (t.media_type, t.tmdb_id)
        )
      ) AS in_use
      FROM titles t
      WHERE (t.checked_at IS NULL OR t.checked_at < ${sql.param(leaseCutoff, titles.checkedAt)})
        AND (t.state = 'pending'
          OR (t.state = 'ok' AND t.refreshed_at < ${dueCutoff})
          OR (t.state = 'gone' AND t.checked_at < ${dueCutoff}))
      ORDER BY owner_pending DESC, t.checked_at ASC NULLS FIRST, t.media_type, t.tmdb_id
      LIMIT ${TITLE_BATCH_SIZE}
      FOR UPDATE OF t SKIP LOCKED
    ), claimed AS (
      UPDATE titles t SET checked_at = ${sql.param(stamp, titles.checkedAt)}
      FROM due
      WHERE (t.media_type, t.tmdb_id) = (due.media_type, due.tmdb_id) AND due.in_use
      RETURNING t.media_type, t.tmdb_id, due.checked_at, due.owner_pending, false AS deleted
    ), removed AS (
      DELETE FROM titles t USING due
      WHERE (t.media_type, t.tmdb_id) = (due.media_type, due.tmdb_id) AND NOT due.in_use
      RETURNING t.media_type, t.tmdb_id, due.checked_at, due.owner_pending, true AS deleted
    )
    SELECT media_type AS "mediaType", tmdb_id AS "tmdbId", deleted, checked_at::text AS "checkedAt", owner_pending AS "ownerPending"
    FROM (SELECT * FROM claimed UNION ALL SELECT * FROM removed) batch
    ORDER BY owner_pending DESC, checked_at ASC NULLS FIRST, media_type, tmdb_id
  `), { signal });

  const counts = { refreshed: 0, gone: 0, failed: 0, deleted: 0 };
  let refused = false;
  const results = await Promise.allSettled(rows.map(async ({ mediaType, tmdbId, deleted, checkedAt }) => {
    if (deleted) {
      counts.deleted++;
      return;
    }
    let copy;
    let catalogue: Awaited<ReturnType<typeof fetchTitleForRefresh>> | undefined;
    try {
      const fresh = await fetchTitleCopy(mediaType, tmdbId, signal, beforeFetch);
      catalogue = fresh.catalogue;
      copy = { ...fresh.copy, checkedAt: stamp };
    } catch (error) {
      if (!(error instanceof TmdbError)) throw error;
      if (error instanceof LookupRefused) {
        refused = true;
        copy = { checkedAt: sql`${checkedAt}::timestamp` };
      } else if (error.code === "unavailable") {
        counts.failed++;
        return;
      } else copy = {
        state: "gone" as const, name: null, sortName: null, isRomaji: null,
        year: null, medium: null, posterPath: null, lastAiredSeason: null, seasonCount: null, refreshedAt: null,
        ...titleAiringCopy(),
      };
    }
    const [written] = await inTransaction(db, async (tx) => tx.update(titles).set(copy).where(and(
      eq(titles.mediaType, mediaType), eq(titles.tmdbId, tmdbId), eq(titles.checkedAt, stamp),
    )).returning({ state: titles.state }), { signal });
    if (written && "state" in copy) {
      if (catalogue?.seasonRows && !signal.aborted) {
        await refreshShowCopies(tmdbId, catalogue.seasonRows, catalogue.fetchedAt, signal, beforeFetch);
      }
      counts[written.state === "ok" ? "refreshed" : "gone"]++;
    }
  }));
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      counts.failed++;
      const { mediaType, tmdbId } = rows[index];
      console.error("Could not refresh title", `${mediaType}/${tmdbId}`, databaseErrorCode(result.reason) ?? "Unexpected error");
    }
  });
  return { count: rows.length, refused, ownerPending: rows.some((row) => row.ownerPending), counts };
}

export function refreshTitles(userId: string, schedule: Scheduler, deferMissing: boolean, beforeFetch?: BeforeFetch) {
  schedule(async () => {
    try {
      await refreshDueTitles(userId, deferMissing, beforeFetch);
    } catch {
      console.error("Could not refresh library titles");
    }
  });
}

async function refreshDueTitles(userId?: string, deferMissing = false, beforeFetch?: BeforeFetch) {
  const deadline = Date.now() + TITLE_REFRESH_BUDGET_MS;
  const signal = AbortSignal.timeout(TITLE_REFRESH_BUDGET_MS);
  if (deferMissing) {
    await inTransaction(getDb(), (tx) => tx.execute(sql`
      INSERT INTO titles (media_type, tmdb_id, state)
      SELECT e.media_type, e.tmdb_id, 'pending' FROM entries e
      WHERE e.user_id = ${userId}
      ORDER BY e.media_type, e.tmdb_id
      ON CONFLICT DO NOTHING
    `), { signal });
  }
  const counts = { refreshed: 0, gone: 0, failed: 0, deleted: 0 };
  while (!signal.aborted && Date.now() < deadline) {
    const batch = await refreshTitleBatch(signal, userId, beforeFetch);
    if (!batch.count || batch.refused) break;
    counts.refreshed += batch.counts.refreshed;
    counts.gone += batch.counts.gone;
    counts.failed += batch.counts.failed;
    counts.deleted += batch.counts.deleted;
    if (userId !== undefined && !batch.ownerPending) break;
  }
  return counts;
}

export async function sweepTitles() {
  let expiredCount = 0;
  const counts = await refreshDueTitles().finally(async () => {
    const signal = AbortSignal.timeout(TITLE_EXPIRY_BUDGET_MS);
    const cutoff = titleExpiryCutoff();
    const db = getDb();
    const { rows: [expired] } = await inTransaction(db, (tx) =>
      tx.execute<{ deleted: number }>(sql`
        WITH expired_ticks AS (
          UPDATE ${episodeTicks} SET season_number = NULL, episode_number = NULL, verified_at = NULL
          WHERE verified_at < ${sql.param(cutoff, episodeTicks.verifiedAt)}
        ), expired_ratings AS (
          UPDATE ${seasonRatings} SET season_number = NULL, verified_at = NULL
          WHERE verified_at < ${sql.param(cutoff, seasonRatings.verifiedAt)}
        ), removed AS (
          DELETE FROM titles WHERE refreshed_at < ${sql.param(cutoff, titles.refreshedAt)}
          RETURNING 1
        )
        SELECT count(*)::int AS deleted FROM removed
      `), { signal });
    expiredCount = expired.deleted;
    // Release the title and child-row locks before taking entry locks.
    await inTransaction(db, (tx) => tx.execute(sql`
      WITH expired AS (
        SELECT id, favourite_episode_verified_at < ${sql.param(cutoff, entries.favouriteEpisodeVerifiedAt)} AS episode,
          favourite_season_verified_at < ${sql.param(cutoff, entries.favouriteSeasonVerifiedAt)} AS season
        FROM ${entries}
        WHERE favourite_episode_verified_at < ${sql.param(cutoff, entries.favouriteEpisodeVerifiedAt)}
          OR favourite_season_verified_at < ${sql.param(cutoff, entries.favouriteSeasonVerifiedAt)}
        ORDER BY id FOR NO KEY UPDATE
      )
      UPDATE ${entries} entry SET
        favourite_episode_season = CASE WHEN expired.episode THEN NULL ELSE entry.favourite_episode_season END,
        favourite_episode_number = CASE WHEN expired.episode THEN NULL ELSE entry.favourite_episode_number END,
        favourite_episode_name = CASE WHEN expired.episode THEN NULL ELSE entry.favourite_episode_name END,
        favourite_episode_verified_at = CASE WHEN expired.episode THEN NULL ELSE entry.favourite_episode_verified_at END,
        favourite_season_number = CASE WHEN expired.season THEN NULL ELSE entry.favourite_season_number END,
        favourite_season_verified_at = CASE WHEN expired.season THEN NULL ELSE entry.favourite_season_verified_at END
      FROM expired WHERE entry.id = expired.id
    `), { signal });
  });
  return { ...counts, deleted: counts.deleted + expiredCount };
}

const PROGRESS_BUDGET_MS = 50_000;
type ProgressTitle = {
  tmdbId: number; checkedAt: string | null; lastSeason: number | null; lastEpisode: number | null;
};

async function refreshTitleProgress(
  db: ReturnType<typeof getDb>,
  { tmdbId, checkedAt, lastSeason, lastEpisode }: ProgressTitle,
  startedAt: Date,
  today: string,
  signal: AbortSignal,
  checkDeadline: () => void,
) {
  const titleVersion = and(
    eq(titles.mediaType, "tv"), eq(titles.tmdbId, tmdbId),
    sql`${titles.checkedAt} IS NOT DISTINCT FROM ${checkedAt}::timestamp`,
    or(isNull(titles.progressAttemptedAt), sql`${titles.progressAttemptedAt} < ${sql.param(startedAt, titles.progressAttemptedAt)}`),
  );
  try {
    const fresh = await fetchTitleCopy("tv", tmdbId, signal);
    checkDeadline();
    const { seasonRows, fetchedAt } = fresh.catalogue;
    if (!seasonRows) throw new TmdbError("unavailable");
    const { lists } = await refreshShowEpisodeLists(tmdbId, seasonRows, [], signal, fetchedAt);
    checkDeadline();

    const aired = airedTicks(lists, today);
    const latest = aired.at(-1);
    return await inTransaction(db, async (tx) => {
      // The title version protects against overlapping title writes. Lock it before locking entries.
      const [written] = await tx.update(titles).set({
        ...fresh.copy,
        checkedAt: sql`greatest(${sql.param(fresh.copy.checkedAt, titles.checkedAt)}, ${titles.checkedAt} + interval '1 millisecond')`,
        progressAttemptedAt: startedAt, progressCheckedAt: startedAt, progressWasAiring: !isTerminal(fresh.copy.airingStatus),
        progressLastSeason: latest?.seasonNumber ?? null, progressLastEpisode: latest?.episodeNumber ?? null,
      }).where(titleVersion).returning({ tmdbId: titles.tmdbId });
      if (!written) return { checked: 0, moved: 0, failed: 0 };

      const scope = titleMatch("tv", tmdbId)!;
      await correctShowCopies(tx, and(scope, ne(entries.status, "watchlist"))!, lists, fetchedAt);
      const watched = await tx.select({ id: entries.id }).from(entries)
        .where(and(scope, eq(entries.status, "watched"))).orderBy(entries.id).for("update");
      let moved = 0;
      for (const { id } of watched) {
        checkDeadline();
        const ticked = await tickedEpisodeIds(tx, id);
        if (!ticked.size || allAiredEpisodesTicked(aired, ticked)) continue;
        const missing = aired.filter(({ tmdbEpisodeId }) => !ticked.has(tmdbEpisodeId));
        if (!missing.length) continue;
        const latestTick = aired.findLast(({ tmdbEpisodeId }) => ticked.has(tmdbEpisodeId));
        const previousSeason = lastSeason ?? latestTick?.seasonNumber;
        const previousEpisode = lastEpisode ?? latestTick?.episodeNumber ?? 0;
        const newlyAired = previousSeason === undefined ? undefined : missing.find(({ seasonNumber, episodeNumber }) =>
          seasonNumber > previousSeason || (seasonNumber === previousSeason && episodeNumber > previousEpisode));
        await tx.update(entries).set({
          status: "watching",
          sweepNewSeason: newlyAired ? latestTick !== undefined && newlyAired.seasonNumber > latestTick.seasonNumber : null,
          progressRevision: sql`${entries.progressRevision} + 1`,
          updatedAt: nextEntryTimestamp,
        }).where(eq(entries.id, id));
        moved++;
      }
      checkDeadline();
      return { checked: 1, moved, failed: 0 };
    }, { signal });
  } catch (error) {
    checkDeadline();
    const code = databaseErrorCode(error);
    if (!(error instanceof TmdbError) && !/^(22...|23...|40...|55P03|57014)$/.test(code ?? "")) throw error;
    // Record the failure after rollback. A title row still locked elsewhere can be skipped for this run.
    await inTransaction(db, (tx) => tx.execute(sql`
      WITH target AS (SELECT tmdb_id FROM titles WHERE ${titleVersion} FOR UPDATE SKIP LOCKED)
      UPDATE titles SET progress_attempted_at = ${sql.param(startedAt, titles.progressAttemptedAt)}
      FROM target WHERE titles.media_type = 'tv' AND titles.tmdb_id = target.tmdb_id
    `), { signal });
    return { checked: 0, moved: 0, failed: 1 };
  }
}

export async function sweepProgress() {
  const startedAt = new Date();
  const today = startedAt.toISOString().slice(0, 10);
  const deadline = startedAt.getTime() + PROGRESS_BUDGET_MS;
  const controller = new AbortController();
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), PROGRESS_BUDGET_MS);
  const checkDeadline = () => {
    if (Date.now() >= deadline) controller.abort();
    signal.throwIfAborted();
  };
  const counts = { checked: 0, moved: 0, failed: 0 };
  const failed = new Set<number>();
  try {
    const db = getDb();
    await inTransaction(db, (tx) => tx.execute(sql`
      INSERT INTO titles (media_type, tmdb_id, state)
      SELECT DISTINCT e.media_type, e.tmdb_id, 'pending' FROM entries e
      WHERE e.media_type = 'tv' AND e.status <> 'watchlist'
        AND NOT EXISTS (SELECT 1 FROM titles t WHERE (t.media_type, t.tmdb_id) = (e.media_type, e.tmdb_id))
      ORDER BY e.tmdb_id
      ON CONFLICT DO NOTHING
    `), { signal });
    while (true) {
      checkDeadline();
      const { rows } = await inTransaction(db, (tx) => tx.execute<ProgressTitle>(sql`
        WITH queued AS (
          SELECT t.tmdb_id AS "tmdbId", t.checked_at::text AS "checkedAt",
            t.progress_last_season AS "lastSeason", t.progress_last_episode AS "lastEpisode", priority.due,
            row_number() OVER (
              PARTITION BY priority.due ORDER BY t.progress_attempted_at ASC NULLS FIRST, t.tmdb_id
            ) AS position
          FROM titles t CROSS JOIN LATERAL (SELECT
            coalesce(t.next_episode_air_date <= ${today}::date AND
              (t.progress_checked_at IS NULL OR t.next_episode_air_date > t.progress_checked_at::date
                OR (t.next_episode_season, t.next_episode_number) >
                  (coalesce(t.progress_last_season, 0), coalesce(t.progress_last_episode, 0))), false)
            OR coalesce((t.last_aired_episode_season, t.last_aired_episode_number) >
              (coalesce(t.progress_last_season, 0), coalesce(t.progress_last_episode, 0))
              AND t.progress_checked_at IS NOT NULL, false) AS due
          ) priority
          WHERE t.media_type = 'tv'
            AND (t.progress_attempted_at IS NULL OR t.progress_attempted_at < ${sql.param(startedAt, titles.progressAttemptedAt)})
            AND (t.progress_attempted_at = t.progress_checked_at OR t.progress_attempted_at IS NULL
              OR t.progress_attempted_at <= ${sql.param(startedAt, titles.progressAttemptedAt)}::timestamp - interval '36 hours')
            AND t.tmdb_id NOT IN (
              SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify([...failed])}::jsonb)
            )
            AND (priority.due OR coalesce(t.progress_was_airing, true) OR t.airing_status NOT IN ('Ended', 'Canceled'))
            AND EXISTS (
              SELECT 1 FROM entries e WHERE e.media_type = 'tv' AND e.tmdb_id = t.tmdb_id AND e.status <> 'watchlist'
            )
        )
        SELECT "tmdbId", "checkedAt", "lastSeason", "lastEpisode" FROM queued
        ORDER BY (position - 1) / CASE WHEN due THEN 2 ELSE 1 END, due DESC, position
        LIMIT 8
      `), { signal });
      if (!rows.length) break;
      for (const row of rows) {
        checkDeadline();
        const result = await refreshTitleProgress(db, row, startedAt, today, signal, checkDeadline);
        if (result.failed) failed.add(row.tmdbId);
        counts.checked += result.checked;
        counts.moved += result.moved;
        counts.failed += result.failed;
      }
    }
    return { ...counts, deadlineReached: false };
  } catch (error) {
    if (!signal.aborted) throw error;
    return { ...counts, deadlineReached: true };
  } finally {
    clearTimeout(timer);
  }
}
