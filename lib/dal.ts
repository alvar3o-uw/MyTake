import "server-only";

import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { cache } from "react";
import sampleLibrary from "../fixtures/sample-library.json";
import { getDb } from "./db";
import { databaseErrorCode } from "./db/errors";
import { entries, episodeTicks, seasonRatings, titles } from "./db/schema";
import { inTransaction } from "./db/transaction";
import { addEntryInput, entryKey, saveEntryFieldInput, saveShowEditsInput, searchQuery, showProgressInput, showStatusInput, updateEntryInput, type ShowProgressInput } from "./entry-input";
import type { LibraryQuery } from "./library-query";
import { countAccountOperation } from "./rate-limit";
import { readSession } from "./session";
import { correctShowCopies } from "./show-copies";
import { airedTicks, allAiredEpisodesTicked, hasAired, insertTicks, tickedEpisodeIds, type TickCopy } from "./show-progress";
import {
  checkTitle, fetchTitleForRefresh, getSeasonEpisodes, getShowCatalog, getShowEpisodeLists, getShowEpisodeRange, getShowSeasonSummary,
  getTitleDetails, posterUrl, refreshShowEpisodeLists, searchTitles, TmdbError, type CatalogTitle,
  type SeasonEpisodes, type ShowSeason,
} from "./tmdb";

const getSession = cache(async () => {
  const requestHeaders = await headers();
  return readSession({ headers: requestHeaders });
});

async function requireSession() {
  const session = await getSession();
  if (!session) redirect("/sign-in");
  return session;
}

export const verifySession = cache(async () => {
  const session = await requireSession();
  return { userId: session.user.id };
});

/** Read the email for the confirmation page's switch warning without refreshing the session. */
export async function getSignedInEmail() {
  const requestHeaders = await headers();
  const session = await readSession({ headers: requestHeaders, query: { disableRefresh: true } });
  return session?.user.email ?? null;
}

export async function getAccount() {
  const session = await requireSession();
  return { email: session.user.email };
}

export class UnauthorizedError extends Error {
  constructor() {
    super("Unauthorized");
  }
}

export class RateLimitError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("Search rate limit exceeded");
  }
}

export class RateLimitUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Search rate limit unavailable", { cause });
  }
}

async function requireUserId() {
  const session = await getSession();
  if (!session) throw new UnauthorizedError();
  return session.user.id;
}

type StoredEntry = typeof entries.$inferSelect;
export type Entry = Omit<StoredEntry, "sweepNewSeason">;
export type LibraryEntry = Entry & { title: CatalogTitle | null };
type ProgressLabel = "Caught up" | "New episode" | "New season" | null;
export type LibraryListItem = LibraryEntry & { progress: string | null; progressLabel: ProgressLabel };
export type LibraryListing<Item = LibraryListItem> = { items: Item[]; total: number; page: number; pageCount: number };
type StoredTitle = typeof titles.$inferSelect;
type SampleEntry = Pick<Entry, "mediaType" | "tmdbId" | "status" | "rating" | "take">;
type TitleReference = Pick<Entry, "mediaType" | "tmdbId">;
type Scheduler = (task: () => Promise<void>) => void;
export type SearchResult = CatalogTitle & { logged: boolean; entryId: string | null };
export type EntryResult =
  | { ok: true; entry: Entry }
  | { ok: false; error: "invalid-input" | "entry-not-found" | "title-not-found" | "title-unavailable" };
export type UntickFromHereResult =
  | { ok: true; entry: Entry; deletedTmdbEpisodeIds: number[] }
  | Extract<EntryResult, { ok: false }>;
export type UpdateEntryResult = EntryResult
  | { ok: false; error: "caught-up" | "on-watchlist" }
  | { ok: false; error: "confirm-needed"; tickCount: number; seasonRatingCount: number; progressRevision: number };
type SaveEntryFieldResult =
  | { ok: true; entry: Entry }
  | { ok: false; error: "invalid-input" | "entry-not-found" | "on-watchlist" };

function ownedEntry(userId: string, id: string) {
  return and(eq(entries.userId, userId), eq(entries.id, id));
}

function titleMatch(mediaType: Entry["mediaType"], tmdbId: number) {
  return and(eq(entries.mediaType, mediaType), eq(entries.tmdbId, tmdbId));
}

async function resolveTitle<T extends TitleReference>(entry: T) {
  try {
    return { ...entry, title: await getTitleDetails(entry.mediaType, entry.tmdbId) };
  } catch (error) {
    if (error instanceof TmdbError) return { ...entry, title: null };
    throw error;
  }
}

export async function getEntry(id: string): Promise<LibraryEntry | null> {
  const userId = await requireUserId();
  if (!entryKey.safeParse({ id }).success) return null;
  const read = () => getDb().select(libraryColumns).from(entries).leftJoin(titles, titleJoin)
    .where(ownedEntry(userId, id));
  let [row] = await read();
  if (row && !row.title) {
    await fillMissingTitles([{ mediaType: row.entry.mediaType, tmdbId: row.entry.tmdbId }]);
    [row] = await read();
  }
  return row ? libraryEntry(row, titleExpiryCutoff()) : null;
}

const byName = new Intl.Collator("en", { sensitivity: "base" });
const unknownYear = Number.MAX_SAFE_INTEGER;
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

function titleExpiryCutoff() {
  return new Date(Date.now() - TITLE_EXPIRY_MS);
}

async function withinLibraryBudget<T, R>(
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

function compareTitles(a: { title: CatalogTitle | null }, b: { title: CatalogTitle | null }) {
  if (!a.title || !b.title) return Number(!a.title) - Number(!b.title);
  return byName.compare(a.title.name, b.title.name)
    || (a.title.year ?? unknownYear) - (b.title.year ?? unknownYear);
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

function titleCopy({ name, isRomaji, year, medium, posterPath, lastAiredSeason, seasonCount, ...detail }: CheckedTitle) {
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

async function fillMissingTitles(keys: TitleReference[], db: Pick<ReturnType<typeof getDb>, "insert"> = getDb()) {
  const pending = (key: TitleReference) => ({ ...key, state: "pending" as const });
  const copies = await withinLibraryBudget<TitleReference, typeof titles.$inferInsert>(
    keys,
    async (key, signal) => {
      try {
        return { ...key, ...titleCopy(await checkTitle(key.mediaType, key.tmdbId, signal)) };
      } catch (error) {
        if (!(error instanceof TmdbError)) throw error;
        if (signal.aborted) return pending(key);
        return { ...key, state: error.code === "not-found" ? "gone" : "pending", checkedAt: new Date() };
      }
    },
    pending,
  );

  // Use the same write order across owners and stay below PostgreSQL's bind parameter limit.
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
        OR ${titles.refreshedAt} < ${sql.param(titleExpiryCutoff(), titles.refreshedAt)})`,
    });
  }
}

async function refreshShowCopies(tmdbId: number, seasonRows: unknown[], fetchedAt: Date, signal: AbortSignal) {
  const db = getDb();
  const cutoff = new Date(Date.now() - SHOW_COPY_REFRESH_AGE_MS).toISOString();
  const scope = titleMatch("tv", tmdbId)!;
  const { rows } = await inTransaction(db, (tx) => tx.execute<{ number: number }>(sql`
    WITH scoped AS (SELECT id FROM ${entries} WHERE ${scope}), copies AS (
      SELECT season_number, greatest(verified_at, missing_at) AS observed
      FROM ${episodeTicks} JOIN scoped ON entry_id = scoped.id
      UNION ALL
      SELECT season_number, verified_at FROM ${seasonRatings} JOIN scoped ON entry_id = scoped.id
    )
    SELECT season_number AS number FROM copies WHERE observed < ${cutoff}::timestamp AND season_number IS NOT NULL
    GROUP BY season_number ORDER BY min(observed), season_number LIMIT 20
  `), { signal });
  if (!rows.length) return;

  try {
    const { lists, complete } = await refreshShowEpisodeLists(tmdbId, seasonRows, rows.map(({ number }) => number), signal);
    await inTransaction(db, (tx) => correctShowCopies(tx, scope, lists, complete ? fetchedAt : undefined), { signal });
  } catch (error) {
    if (!(error instanceof TmdbError)) throw error;
  }
}

async function fetchTitleCopy(mediaType: Entry["mediaType"], tmdbId: number, signal: AbortSignal) {
  const catalogue = await fetchTitleForRefresh(mediaType, tmdbId, signal);
  const { title, posterPath, summary } = catalogue;
  return { catalogue, copy: titleCopy({ ...title, posterPath, ...summary }) };
}

async function refreshTitleBatch(signal: AbortSignal, userId?: string) {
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
    tx.execute<TitleReference & { deleted: boolean; ownerPending: boolean }>(sql`
    WITH due AS (
      SELECT t.media_type, t.tmdb_id, t.checked_at, ${ownerPending} AS owner_pending, EXISTS (
        SELECT 1 FROM entries e WHERE (e.media_type, e.tmdb_id) = (t.media_type, t.tmdb_id)
      ) AS in_use
      FROM titles t
      WHERE (t.checked_at IS NULL OR t.checked_at < ${sql.param(leaseCutoff, titles.checkedAt)})
        AND (t.state = 'pending'
          OR (t.state = 'ok' AND t.refreshed_at < ${dueCutoff})
          OR (t.state = 'gone' AND t.checked_at < ${dueCutoff}))
      ORDER BY owner_pending DESC, t.checked_at ASC NULLS FIRST, t.media_type, t.tmdb_id
      LIMIT 8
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
    SELECT media_type AS "mediaType", tmdb_id AS "tmdbId", deleted, owner_pending AS "ownerPending"
    FROM (SELECT * FROM claimed UNION ALL SELECT * FROM removed) batch
    ORDER BY owner_pending DESC, checked_at ASC NULLS FIRST, media_type, tmdb_id
  `), { signal });

  const counts = { refreshed: 0, gone: 0, failed: 0, deleted: 0 };
  const results = await Promise.allSettled(rows.map(async ({ mediaType, tmdbId, deleted }) => {
    if (deleted) {
      counts.deleted++;
      return;
    }
    let copy;
    let catalogue: Awaited<ReturnType<typeof fetchTitleForRefresh>> | undefined;
    try {
      const fresh = await fetchTitleCopy(mediaType, tmdbId, signal);
      catalogue = fresh.catalogue;
      copy = { ...fresh.copy, checkedAt: stamp };
    } catch (error) {
      if (!(error instanceof TmdbError)) throw error;
      if (error.code === "unavailable") {
        counts.failed++;
        return;
      }
      copy = {
        state: "gone" as const, name: null, sortName: null, isRomaji: null,
        year: null, medium: null, posterPath: null, lastAiredSeason: null, seasonCount: null, refreshedAt: null,
        ...titleAiringCopy(),
      };
    }
    const [written] = await inTransaction(db, async (tx) => tx.update(titles).set(copy).where(and(
      eq(titles.mediaType, mediaType), eq(titles.tmdbId, tmdbId), eq(titles.checkedAt, stamp),
    )).returning({ state: titles.state }), { signal });
    if (written) {
      counts[written.state === "ok" ? "refreshed" : "gone"]++;
      if (catalogue?.seasonRows && !signal.aborted) {
        await refreshShowCopies(tmdbId, catalogue.seasonRows, catalogue.fetchedAt, signal);
      }
    }
  }));
  results.forEach((result, index) => {
    if (result.status === "rejected") {
      counts.failed++;
      const { mediaType, tmdbId } = rows[index];
      console.error("Could not refresh title", `${mediaType}/${tmdbId}`, databaseErrorCode(result.reason) ?? "Unexpected error");
    }
  });
  return { count: rows.length, ownerPending: rows.some((row) => row.ownerPending), counts };
}

function refreshTitles(userId: string, schedule: Scheduler, deferMissing: boolean) {
  schedule(async () => {
    try {
      await refreshDueTitles(userId, deferMissing);
    } catch {
      console.error("Could not refresh library titles");
    }
  });
}

async function refreshDueTitles(userId?: string, deferMissing = false) {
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
    const batch = await refreshTitleBatch(signal, userId);
    if (!batch.count) break;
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
    const { rows: [expired] } = await inTransaction(getDb(), (tx) =>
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

function readTitle(row: StoredTitle | null, cutoff: Date): CatalogTitle | null {
  if (row?.state !== "ok" || !row.refreshedAt || row.refreshedAt < cutoff
    || row.name === null || row.isRomaji === null || row.medium === null) return null;
  return {
    mediaType: row.mediaType, id: row.tmdbId, name: row.name, isRomaji: row.isRomaji,
    year: row.year, medium: row.medium, posterUrl: posterUrl(row.posterPath), stillUrl: null,
  };
}

const libraryColumns = { entry: entries, title: titles };
const titleJoin = and(eq(entries.mediaType, titles.mediaType), eq(entries.tmdbId, titles.tmdbId));
const pageSize = 24;
const storedMedium = { film: "Film", tv: "TV", anime: "Anime" } as const;

function libraryEntry({ entry, title }: { entry: Entry; title: StoredTitle | null }, cutoff: Date): LibraryEntry {
  return { ...entry, title: readTitle(title, cutoff) };
}

type ShowEpisode = SeasonEpisodes["episodes"][number] & { aired: boolean; ticked: boolean };
type RatedShowSeason = ShowSeason & { aired: boolean; rating: number | null };
type VisibleTick = { tmdbEpisodeId: number; seasonNumber: number; episodeNumber: number };

type ShowSeasonList = { seasonNumber: number; episodes: ShowEpisode[]; unavailable: boolean; fetchedAt: Date | null };
export type ShowSeasonRead = ShowSeasonList & { progressRevision: number };
export type ShowRead = {
  header: LibraryEntry;
  seasons: (RatedShowSeason & { airedCount: number | null })[];
  specials: RatedShowSeason | null;
  openSeason: ShowSeasonList | null;
  ticks: VisibleTick[];
  progress: string | null;
  nextEpisode: Pick<ShowEpisode, "id" | "seasonNumber" | "episodeNumber" | "name"> | null;
  airedCount: number | null;
  tickedCount: number;
  progressLabel: ProgressLabel;
  unavailable: boolean;
};

function ownedShow(userId: string, id: string) {
  return and(ownedEntry(userId, id), eq(entries.mediaType, "tv"))!;
}

export async function hasOwnedShow(userId: string, id: string) {
  if (!entryKey.safeParse({ id }).success) return false;
  const [row] = await getDb().select({ id: entries.id }).from(entries).where(ownedShow(userId, id));
  return !!row;
}

function readShowEntry(db: Pick<ReturnType<typeof getDb>, "select">, match: ReturnType<typeof ownedShow>) {
  return db.select(libraryColumns).from(entries).leftJoin(titles, titleJoin).where(match);
}

async function availableFromTmdb<T>(load: Promise<T>) {
  try {
    return await load;
  } catch (error) {
    if (error instanceof TmdbError) return null;
    throw error;
  }
}

function visibleTickFilter(
  entry: Pick<Entry, "id" | "userId"> | Pick<typeof entries, "id" | "userId">, cutoff: Date, includeUnaired = false,
) {
  return and(
    eq(episodeTicks.entryId, entry.id), eq(episodeTicks.userId, entry.userId),
    gte(episodeTicks.verifiedAt, cutoff), includeUnaired
      ? or(isNull(episodeTicks.missingAt), eq(episodeTicks.missingAt, episodeTicks.verifiedAt))
      : isNull(episodeTicks.missingAt),
    gte(episodeTicks.seasonNumber, 1), isNotNull(episodeTicks.episodeNumber),
  );
}

async function visibleTicks(db: Pick<ReturnType<typeof getDb>, "select">, entry: Entry, cutoff: Date) {
  const ticks = await db.select({
    tmdbEpisodeId: episodeTicks.tmdbEpisodeId, seasonNumber: episodeTicks.seasonNumber,
    episodeNumber: episodeTicks.episodeNumber, aired: sql<boolean>`${episodeTicks.missingAt} IS NULL`,
  }).from(episodeTicks).where(visibleTickFilter(entry, cutoff, true))
    .orderBy(episodeTicks.seasonNumber, episodeTicks.episodeNumber, episodeTicks.tmdbEpisodeId);
  return ticks.flatMap(({ aired, ...tick }) =>
    tick.seasonNumber === null || tick.episodeNumber === null
      ? [] : [{ ...tick, seasonNumber: tick.seasonNumber, episodeNumber: tick.episodeNumber, aired }]);
}

function isTerminal(airingStatus: string | null) {
  return airingStatus === "Ended" || airingStatus === "Canceled";
}

function readProgressLabel(entry: StoredEntry, airingStatus: string | null): ProgressLabel {
  if (entry.mediaType !== "tv") return null;
  if (entry.status === "watching" && entry.sweepNewSeason !== null) {
    return entry.sweepNewSeason ? "New season" : "New episode";
  }
  return entry.status === "watched" && airingStatus && !isTerminal(airingStatus) ? "Caught up" : null;
}

function showProgress(
  latest: Pick<typeof episodeTicks.$inferSelect, "seasonNumber" | "episodeNumber"> | null,
  seasonCount: number | null,
) {
  if (latest?.seasonNumber == null || latest.episodeNumber === null) return null;
  const { seasonNumber, episodeNumber } = latest;
  return seasonCount === 1 ? `Ep ${episodeNumber}` : `S${seasonNumber}E${episodeNumber}`;
}

function episodeStates(list: SeasonEpisodes, ticks: Map<number, VisibleTick>, today: string): ShowEpisode[] {
  return list.episodes.map((episode) => {
    const tick = ticks.get(episode.id);
    return {
      ...episode,
      aired: hasAired(episode.airDate, today),
      ticked: tick?.seasonNumber === episode.seasonNumber && tick.episodeNumber === episode.episodeNumber,
    };
  });
}

function catalogueLagsTitle(aired: TickCopy[], title: StoredTitle) {
  const covers = (season: number | null, episode?: number | null) => season === null
    || aired.some(({ seasonNumber, episodeNumber }) => seasonNumber === season
      && (episode == null || episodeNumber === episode));
  const today = new Date().toISOString().slice(0, 10);
  return !covers(title.lastAiredSeason)
    || !covers(title.progressLastSeason, title.progressLastEpisode)
    || ((!title.lastAiredEpisodeAirDate || hasAired(title.lastAiredEpisodeAirDate, today))
      && !covers(title.lastAiredEpisodeSeason, title.lastAiredEpisodeNumber));
}

export async function getShow(id: string): Promise<ShowRead | null> {
  const userId = await requireUserId();
  if (!entryKey.safeParse({ id }).success) return null;
  const db = getDb();
  const match = ownedShow(userId, id);
  const [candidate] = await readShowEntry(db, match);
  if (!candidate) return null;

  const { tmdbId } = candidate.entry;
  const [cached] = await Promise.all([
    availableFromTmdb(getShowCatalog(tmdbId)),
    readTitle(candidate.title, titleExpiryCutoff()) ? undefined : fillMissingTitles([{ mediaType: "tv", tmdbId }]),
  ]);
  const title = candidate.title;
  // Keep the newer catalogue shared across reads until the original cache catches up.
  const catalogue = cached && title?.checkedAt && catalogueLagsTitle(airedTicks(cached.lists), title)
    ? await availableFromTmdb(getShowCatalog(tmdbId, true, title.checkedAt.toISOString())) ?? cached
    : cached;

  return inTransaction(db, async (tx) => {
    const [row] = await readShowEntry(tx, match).for("update", { of: entries });
    if (!row || row.entry.tmdbId !== tmdbId) return null;
    const cutoff = titleExpiryCutoff();
    const lists = catalogue?.lists ?? [];
    const regular = lists.filter(({ seasonNumber }) => seasonNumber >= 1);
    const complete = catalogue && regular.length === catalogue.seasons.filter(({ seasonNumber }) => seasonNumber >= 1).length;
    if (catalogue) await correctShowCopies(tx, match, regular, complete ? catalogue.fetchedAt : undefined);
    const savedTicks = await visibleTicks(tx, row.entry, cutoff);
    const ticks = savedTicks.flatMap(({ aired, ...tick }) => aired ? [tick] : []);
    const ratings = catalogue ? await tx.select().from(seasonRatings).where(and(
      eq(seasonRatings.entryId, id), eq(seasonRatings.userId, userId), gte(seasonRatings.verifiedAt, cutoff),
    )) : [];

    const header = libraryEntry(row, cutoff);
    const today = new Date().toISOString().slice(0, 10);
    const ratingById = new Map(ratings.map((rating) => [rating.tmdbSeasonId, rating]));
    const listsByNumber = new Map(lists.map((list) => [list.seasonNumber, list]));
    const airedBySeason = new Map(lists.map(({ seasonNumber, episodes }) => [
      seasonNumber, episodes.filter(({ airDate }) => hasAired(airDate, today)),
    ]));
    const seasonList = (catalogue?.seasons ?? []).map((season) => {
      const rating = ratingById.get(season.id);
      return {
        ...season,
        aired: !!airedBySeason.get(season.seasonNumber)?.length,
        rating: rating?.seasonNumber === season.seasonNumber ? rating.rating : null,
      };
    });
    const seasons = seasonList.filter(({ seasonNumber }) => seasonNumber >= 1).map((season) => ({
      ...season, airedCount: airedBySeason.get(season.seasonNumber)?.length ?? null,
    }));
    const specials = seasonList.find(({ seasonNumber }) => seasonNumber === 0) ?? null;
    const useTitleSummary = header.title && row.title?.refreshedAt
      && (!catalogue || row.title.refreshedAt > catalogue.fetchedAt);
    const seasonCount = useTitleSummary ? row.title?.seasonCount ?? seasons.length : seasons.length;
    const latest = ticks.at(-1);
    const progress = showProgress(latest ?? null, seasonCount);

    const tickById = new Map(savedTicks.map((tick) => [tick.tmdbEpisodeId, tick]));
    const aired = regular.flatMap(({ seasonNumber }) => airedBySeason.get(seasonNumber) ?? []);
    const next = aired.find((episode) => !tickById.has(episode.id) && (!latest
      || episode.seasonNumber > latest.seasonNumber
      || (episode.seasonNumber === latest.seasonNumber && episode.episodeNumber > latest.episodeNumber)));
    const nextEpisode = next
      ? { id: next.id, seasonNumber: next.seasonNumber, episodeNumber: next.episodeNumber, name: next.name }
      : null;
    const list = listsByNumber.get(next?.seasonNumber ?? seasons.findLast(({ aired }) => aired)?.seasonNumber ?? -1);
    const openSeason = list
      ? {
        seasonNumber: list.seasonNumber, episodes: episodeStates(list, tickById, today),
        unavailable: false, fetchedAt: list.fetchedAt,
      }
      : null;
    return {
      header, seasons, specials, openSeason, ticks, progress, nextEpisode,
      airedCount: complete ? aired.length : null, tickedCount: ticks.length,
      progressLabel: readProgressLabel(row.entry, header.title ? row.title?.airingStatus ?? null : null),
      unavailable: !catalogue || (!complete && !catalogue.lists.length),
    };
  });
}

export async function getShowSeason(id: string, seasonNumber: number): Promise<ShowSeasonRead | null> {
  const userId = await requireUserId();
  if (!entryKey.safeParse({ id }).success
    || !Number.isInteger(seasonNumber) || seasonNumber < 0 || seasonNumber > 2_147_483_647) return null;

  const db = getDb();
  const match = ownedShow(userId, id);
  const [candidate] = await db.select().from(entries).where(match);
  if (!candidate) return null;
  const { tmdbId } = candidate;
  const summary = await availableFromTmdb(getShowSeasonSummary(tmdbId));
  let list: SeasonEpisodes | null | undefined;
  if (summary) {
    const season = summary.seasons.find((season) => season.seasonNumber === seasonNumber);
    if (!season) return null;
    list = await availableFromTmdb(summary.fresh
      ? getSeasonEpisodes(tmdbId, season)
      : getShowCatalog(tmdbId, false).then(({ lists }) => lists.find((season) => season.seasonNumber === seasonNumber)));
  }

  return inTransaction(db, async (tx) => {
    const [entry] = await tx.select().from(entries).where(match).for("update");
    if (!entry || entry.tmdbId !== tmdbId) return null;
    const revision = { seasonNumber, progressRevision: entry.progressRevision };
    if (!list) return { ...revision, episodes: [], unavailable: true, fetchedAt: null };
    await correctShowCopies(tx, match, [list]);
    const ticks = await visibleTicks(tx, entry, titleExpiryCutoff());
    const tickById = new Map(ticks.map((tick) => [tick.tmdbEpisodeId, tick]));
    return {
      ...revision, episodes: episodeStates(list, tickById, new Date().toISOString().slice(0, 10)),
      unavailable: false, fetchedAt: list.fetchedAt,
    };
  });
}

function usableTitle(cutoff: Date) {
  return and(eq(titles.state, "ok"), gte(titles.refreshedAt, cutoff));
}

function libraryFilters({ medium, status, unrated }: LibraryQuery, cutoff: Date) {
  return and(
    medium ? and(usableTitle(cutoff), eq(titles.medium, storedMedium[medium])) : undefined,
    status ? eq(entries.status, status) : undefined,
    unrated ? and(inArray(entries.status, ["watching", "watched"]), isNull(entries.rating)) : undefined,
  );
}

function libraryOrder(sort: LibraryQuery["sort"], cutoff: Date) {
  if (sort === "title") {
    const usable = usableTitle(cutoff);
    return [
      sql`(case when ${usable} then ${titles.sortName} end) collate "C" asc nulls last`,
      asc(sql`case when ${usable} then ${titles.year} end`),
      asc(entries.id),
    ];
  }
  const recent = [desc(entries.createdAt), desc(entries.id)];
  return sort === "recent" ? recent : [sql`${entries.rating} desc nulls last`, ...recent];
}

export async function listLibrary(query: LibraryQuery, schedule: Scheduler = after): Promise<LibraryListing> {
  const userId = await requireUserId();
  const db = getDb();
  const owner = eq(entries.userId, userId);
  const missing = (reader: Pick<typeof db, "select">) =>
    reader.select({ mediaType: entries.mediaType, tmdbId: entries.tmdbId })
    .from(entries).leftJoin(titles, titleJoin).where(and(owner, isNull(titles.tmdbId)));
  let deferMissing = false;
  if ((await missing(db)).length) {
    let waitingForLock = false;
    try {
      await inTransaction(db, async (tx) => {
        // An overlapping cold view must recheck for missing titles after the first fill commits.
        waitingForLock = true;
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`library-fill:${userId}`}, 0))`);
        waitingForLock = false;
        const keys = await missing(tx);
        if (keys.length) await fillMissingTitles(keys, tx);
      });
    } catch (error) {
      if (!waitingForLock || databaseErrorCode(error) !== "55P03") throw error;
      deferMissing = true;
    }
  }

  const cutoff = titleExpiryCutoff();
  const where = and(owner, libraryFilters(query, cutoff));
  const listing = await inTransaction(db, async (tx) => {
    const [{ total }] = await tx.select({ total: count() }).from(entries).leftJoin(titles, titleJoin).where(where);
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(query.page, pageCount);
    const latest = tx.select({ seasonNumber: episodeTicks.seasonNumber, episodeNumber: episodeTicks.episodeNumber })
      .from(episodeTicks).where(and(eq(entries.mediaType, "tv"), visibleTickFilter(entries, cutoff)))
      .orderBy(desc(episodeTicks.seasonNumber), desc(episodeTicks.episodeNumber)).limit(1).as("latest_tick");
    const rows = await tx.select({
      ...libraryColumns, latest: { seasonNumber: latest.seasonNumber, episodeNumber: latest.episodeNumber },
    }).from(entries).leftJoin(titles, titleJoin).leftJoinLateral(latest, sql`true`).where(where)
      .orderBy(...libraryOrder(query.sort, cutoff)).limit(pageSize).offset((page - 1) * pageSize);
    const items = rows.map((row) => {
      const item = libraryEntry(row, cutoff);
      const seasonCount = item.title ? row.title?.seasonCount ?? null : null;
      return {
        ...item, progress: item.status === "watching" ? showProgress(row.latest, seasonCount) : null,
        progressLabel: readProgressLabel(row.entry, item.title ? row.title?.airingStatus ?? null : null),
      };
    });
    return { items, total, page, pageCount };
  }, { readOnlySnapshot: true });
  refreshTitles(userId, schedule, deferMissing);
  return listing;
}

export async function entryPage(query: LibraryQuery, entryId: string) {
  const userId = await requireUserId();
  if (!entryKey.safeParse({ id: entryId }).success) return null;

  const db = getDb();
  const cutoff = titleExpiryCutoff();
  const matches = sql<boolean>`coalesce(${libraryFilters(query, cutoff) ?? sql`true`}, false)`;
  const order = sql.join(libraryOrder(query.sort, cutoff), sql`, `);
  // Count through each row in the same order as listLibrary, then select the requested entry's rank.
  const ranked = db.select({
    id: entries.id,
    matches: matches.as("matches"),
    rank: sql`row_number() over (order by ${order})`.mapWith(Number).as("rank"),
    filteredRank: sql`count(*) filter (where ${matches}) over (order by ${order} rows unbounded preceding)`
      .mapWith(Number).as("filtered_rank"),
  }).from(entries).leftJoin(titles, titleJoin).where(eq(entries.userId, userId)).as("ranked");
  const [row] = await db.select().from(ranked).where(eq(ranked.id, entryId));
  if (!row) return null;
  return { hidden: !row.matches, page: Math.ceil((row.matches ? row.filteredRank : row.rank) / pageSize) };
}

export async function listSampleEntries() {
  const rows = (sampleLibrary.entries as SampleEntry[]).map((entry) => ({
    ...entry,
    id: `sample-${entry.mediaType}-${entry.tmdbId}`,
  }));
  const library = await withinLibraryBudget(rows, resolveTitle, (entry) => ({ ...entry, title: null }));
  return library.sort(compareTitles);
}

type EditableFields = Pick<Entry, "status" | "rating" | "take">;

// Status can change without a progress revision. Keep its timestamp strictly ordered under the entry lock.
const nextEntryTimestamp = sql`greatest(clock_timestamp() AT TIME ZONE 'UTC', ${entries.updatedAt} + interval '1 millisecond')`;

async function saveEntryFields(
  db: Pick<ReturnType<typeof getDb>, "update">,
  entry: Entry,
  { status, rating, take }: Partial<EditableFields>,
  progressChanged: boolean,
  ticksChanged = progressChanged,
) {
  if (!progressChanged && (status === undefined || status === entry.status)
    && (rating === undefined || rating === entry.rating) && (take === undefined || take === entry.take)) return entry;
  const [saved] = await db.update(entries).set({
    status, rating, take,
    progressRevision: progressChanged ? sql`${entries.progressRevision} + 1` : undefined,
    sweepNewSeason: ticksChanged || (status !== undefined && status !== "watching") ? null : undefined,
    // Field-only edits leave the entry timestamp alone (AC16).
    updatedAt: status === undefined ? sql`${entries.updatedAt}` : nextEntryTimestamp,
  }).where(eq(entries.id, entry.id)).returning();
  return saved;
}

export async function addEntry(input: unknown): Promise<EntryResult> {
  const userId = await requireUserId();
  const parsed = addEntryInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid-input" };

  const { mediaType, tmdbId } = parsed.data;
  const db = getDb();
  const match = and(eq(entries.userId, userId), titleMatch(mediaType, tmdbId));
  const [existing] = await db.select().from(entries).where(match);
  if (existing) return { ok: true, entry: existing };

  let checkedTitle;
  let copies: TickCopy[] = [];
  try {
    checkedTitle = await checkTitle(mediaType, tmdbId);
  } catch (error) {
    if (error instanceof TmdbError) {
      return { ok: false, error: error.code === "not-found" ? "title-not-found" : "title-unavailable" };
    }
    throw error;
  }
  if (mediaType === "tv" && parsed.data.status === "watched") {
    try {
      copies = airedTicks(await getShowEpisodeLists(tmdbId));
    } catch (error) {
      if (error instanceof TmdbError) return { ok: false, error: "title-unavailable" };
      throw error;
    }
  }

  return inTransaction(db, async (tx) => {
    const copy = titleCopy(checkedTitle);
    await tx.insert(titles).values({ mediaType, tmdbId, ...copy })
      .onConflictDoUpdate({
        target: [titles.mediaType, titles.tmdbId],
        // An add in the claim's millisecond still needs to invalidate the compare-and-set.
        set: { ...copy, checkedAt: sql`greatest(excluded.checked_at, ${titles.checkedAt} + interval '1 millisecond')` },
      });

    for (let attempt = 0; attempt < 3; attempt++) {
      const [inserted] = await tx.insert(entries).values({ ...parsed.data, userId })
        .onConflictDoNothing({ target: [entries.userId, entries.mediaType, entries.tmdbId] })
        .returning();
      if (inserted) {
        const changed = await insertTicks(tx, inserted, copies);
        return { ok: true, entry: await saveEntryFields(tx, inserted, inserted, changed) };
      }

      const [winner] = await tx.select().from(entries).where(match);
      if (winner) return { ok: true, entry: winner };
      // If the winning entry was deleted before the read, try the verified insert again.
    }
    throw new Error("Could not save the entry after three attempts");
  });
}

export async function updateEntry(input: unknown): Promise<UpdateEntryResult> {
  const userId = await requireUserId();
  const parsed = updateEntryInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid-input" };

  return saveEntryChanges(userId, parsed.data, false);
}

export async function saveEntryField(id: unknown, field: unknown, value: unknown): Promise<SaveEntryFieldResult> {
  const userId = await requireUserId();
  const parsed = saveEntryFieldInput.safeParse({ id, field, value });
  if (!parsed.success) return { ok: false, error: "invalid-input" };

  const change = parsed.data;
  const match = ownedEntry(userId, change.id);
  return inTransaction(getDb(), async (tx) => {
    const [entry] = await tx.select().from(entries).where(match).for("update");
    if (!entry) return { ok: false, error: "entry-not-found" };
    if (entry.status === "watchlist") return { ok: false, error: "on-watchlist" };
    const fields = change.field === "rating" ? { rating: change.value } : { take: change.value };
    return { ok: true, entry: await saveEntryFields(tx, entry, fields, false) };
  });
}

export async function setShowStatus(id: string, status: Entry["status"], progressRevision?: number): Promise<UpdateEntryResult> {
  const userId = await requireUserId();
  const parsed = showStatusInput.safeParse({ id, status, progressRevision });
  if (!parsed.success) return { ok: false, error: "invalid-input" };
  return saveEntryChanges(userId, parsed.data);
}

export async function saveShowEdits(input: unknown): Promise<UpdateEntryResult> {
  const userId = await requireUserId();
  const parsed = saveShowEditsInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid-input" };
  return saveEntryChanges(userId, parsed.data);
}

async function saveEntryChanges(
  userId: string,
  { id, status, progressRevision, rating, take }: Partial<EditableFields> & { id: string; progressRevision?: number },
  showOnly = true,
): Promise<UpdateEntryResult> {
  const db = getDb();
  const match = showOnly ? ownedShow(userId, id) : ownedEntry(userId, id)!;
  const needsWatchedEpisodes = (entry: Entry) =>
    entry.mediaType === "tv" && status === "watched" && entry.status !== "watched";
  let candidate: Entry | undefined;
  if (status === "watched") {
    [candidate] = await db.select().from(entries).where(match);
    if (!candidate) return { ok: false, error: "entry-not-found" };
    if (!needsWatchedEpisodes(candidate)) candidate = undefined;
  }

  for (;;) {
    const lists = candidate && await availableFromTmdb(getShowEpisodeLists(candidate.tmdbId));
    const result = await inTransaction<UpdateEntryResult | { retry: Entry }>(db, async (tx) => {
      const [entry] = await tx.select().from(entries).where(match).for("update");
      if (!entry) return { ok: false, error: "entry-not-found" };
      if (status === undefined && entry.status === "watchlist") return { ok: false, error: "on-watchlist" };

      let changed = false;
      if (needsWatchedEpisodes(entry)) {
        // Another tab can leave Watched after the first read. Release the lock before fetching.
        if (lists === null) return { ok: false, error: "title-unavailable" };
        if (!lists) return { retry: entry };
        await correctShowCopies(tx, match, lists);
        changed = await insertTicks(tx, entry, airedTicks(lists));
      } else if (entry.mediaType === "tv" && status === "watching" && entry.status !== "watching") {
        if (!lists && await tx.$count(episodeTicks, eq(episodeTicks.entryId, id))) {
          return lists === null ? { ok: false, error: "title-unavailable" } : { retry: entry };
        }
        if (lists && allAiredEpisodesTicked(airedTicks(lists), await tickedEpisodeIds(tx, id))) return { ok: false, error: "caught-up" };
      } else if (entry.mediaType === "tv" && status === "watchlist") {
        const tickMatch = eq(episodeTicks.entryId, id);
        const ratingMatch = eq(seasonRatings.entryId, id);
        const [counts] = await tx.select({
          tickCount: tx.$count(episodeTicks, tickMatch),
          seasonRatingCount: tx.$count(seasonRatings, ratingMatch),
        }).from(entries).where(match);
        changed = counts.tickCount > 0 || counts.seasonRatingCount > 0;
        const stale = progressRevision !== undefined && entry.progressRevision !== progressRevision;
        if ((changed && entry.progressRevision !== progressRevision) || (stale && entry.status !== "watchlist")) {
          return { ok: false, error: "confirm-needed", ...counts, progressRevision: entry.progressRevision };
        }
        if (changed) {
          await tx.delete(episodeTicks).where(tickMatch);
          await tx.delete(seasonRatings).where(ratingMatch);
        }
      }
      const fields = status === "watchlist" ? { status, rating: null, take: null } : { status, rating, take };
      return { ok: true, entry: await saveEntryFields(tx, entry, fields, changed) };
    });

    if (!("retry" in result)) return result;
    candidate = result.retry;
  }
}

type TickSnapshot =
  | { range: Awaited<ReturnType<typeof getShowEpisodeRange>>; throughSeason: number }
  | { fresh: Awaited<ReturnType<typeof getShowSeasonSummary>>["fresh"] };

type ProgressChange =
  | { kind: "tick"; copies: TickCopy[]; observed: SeasonEpisodes[]; snapshot: TickSnapshot }
  | { kind: "untick"; tmdbEpisodeIds: number[] }
  | { kind: "rate"; season: SeasonEpisodes; rating: number | null };

async function resolveProgressChange(tmdbId: number, { operation, input }: ShowProgressInput): Promise<ProgressChange | null> {
  const { seasonNumber } = input;
  if (operation === "untick-from") {
    const seasons = await getShowEpisodeLists(tmdbId, { fromSeason: seasonNumber });
    const episodes = seasons.flatMap((season) => season.episodes);
    const index = episodes.findIndex((episode) =>
      episode.seasonNumber === seasonNumber && episode.id === input.tmdbEpisodeId);
    return index < 0 ? null : { kind: "untick", tmdbEpisodeIds: episodes.slice(index).map(({ id }) => id) };
  }

  const membership = await getShowSeasonSummary(tmdbId);
  const summary = membership.seasons.find((season) => season.seasonNumber === seasonNumber);
  if (!summary || ("tmdbSeasonId" in input && summary.id !== input.tmdbSeasonId)) return null;
  const range = operation === "tick-up-to" || operation === "tick-up-to-season"
    ? await getShowEpisodeRange(tmdbId, seasonNumber, membership.fresh) : null;
  const seasons = range?.lists ?? [await getSeasonEpisodes(tmdbId, summary)];
  const snapshot = range ? { range, throughSeason: seasonNumber } : { fresh: membership.fresh };
  const season = seasons.find((season) => season.seasonNumber === seasonNumber);
  if (!season) return null;

  if (operation === "untick") {
    const episode = season.episodes.find(({ id }) => id === input.tmdbEpisodeId);
    return episode ? { kind: "untick", tmdbEpisodeIds: [episode.id] } : null;
  }

  const copies = airedTicks(seasons);
  if ("tmdbSeasonId" in input) {
    if (season.id !== input.tmdbSeasonId) return null;
    if (operation !== "rate-season") return { kind: "tick", copies, observed: seasons, snapshot };
    return copies.length ? { kind: "rate", season, rating: input.rating } : null;
  }

  const index = copies.findIndex((episode) =>
    episode.seasonNumber === seasonNumber && episode.tmdbEpisodeId === input.tmdbEpisodeId);
  if (index < 0) return null;
  return operation === "tick-up-to"
    ? { kind: "tick", copies: copies.slice(0, index + 1), observed: seasons, snapshot }
    : { kind: "tick", copies: [copies[index]], observed: seasons, snapshot };
}

function changeShowProgress(operation: "untick-from", input: unknown): Promise<UntickFromHereResult>;
function changeShowProgress(operation: Exclude<ShowProgressInput["operation"], "untick-from">, input: unknown): Promise<EntryResult>;
async function changeShowProgress(operation: ShowProgressInput["operation"], input: unknown): Promise<EntryResult | UntickFromHereResult> {
  const userId = await requireUserId();
  const parsed = showProgressInput.safeParse({ operation, input });
  if (!parsed.success) return { ok: false, error: "invalid-input" };

  const { id } = parsed.data.input;
  const db = getDb();
  const match = ownedShow(userId, id);
  const [candidate] = await db.select().from(entries).where(match);
  if (!candidate) return { ok: false, error: "entry-not-found" };

  let change;
  try {
    change = await resolveProgressChange(candidate.tmdbId, parsed.data);
  } catch (error) {
    if (error instanceof TmdbError) {
      return { ok: false, error: error.code === "not-found" ? "invalid-input" : "title-unavailable" };
    }
    throw error;
  }
  if (!change) return { ok: false, error: "invalid-input" };

  let allAired: TickCopy[] | undefined;
  let refreshed = false;
  if (change.kind === "tick" && change.copies.length) {
    const { observed, snapshot } = change;
    if ("range" in snapshot) {
      const remaining = await availableFromTmdb(getShowEpisodeLists(candidate.tmdbId, {
        fromSeason: snapshot.throughSeason + 1, summary: snapshot.range,
      }));
      if (remaining) allAired = airedTicks([...observed, ...remaining]);
    } else {
      const catalogue = await availableFromTmdb(getShowEpisodeLists(candidate.tmdbId, { cached: true }));
      if (catalogue) {
        // The season verified for the write can be newer than the shared catalogue.
        const bySeason = new Map(catalogue.map((season) => [season.seasonNumber, season]));
        for (const season of observed) {
          const cached = bySeason.get(season.seasonNumber);
          if (!cached || season.fetchedAt >= cached.fetchedAt) bySeason.set(season.seasonNumber, season);
        }
        const regular = snapshot.fresh?.seasons.filter(({ seasonNumber }) => seasonNumber >= 1);
        if (regular && (regular.length !== bySeason.size || regular.some(({ seasonNumber, id, episodeCount }) => {
          const list = bySeason.get(seasonNumber);
          return !list || list.id !== id || list.episodes.length < episodeCount;
        }))) {
          const fresh = await availableFromTmdb(getShowEpisodeLists(candidate.tmdbId));
          refreshed = true;
          if (fresh) allAired = airedTicks(fresh);
        } else {
          allAired = airedTicks([...bySeason.values()]);
        }
      }
    }
  }

  const save = () => inTransaction<EntryResult | UntickFromHereResult | null>(db, async (tx) => {
    const [entry] = await tx.select().from(entries).where(match).for("update");
    if (!entry || entry.tmdbId !== candidate.tmdbId) return { ok: false, error: "entry-not-found" };

    let changed;
    let status = entry.status;
    let deletedTmdbEpisodeIds: number[] | undefined;
    if (change.kind === "tick") {
      let complete = allAired;
      if (complete) {
        const [title] = await tx.select().from(titles).where(and(eq(titles.mediaType, "tv"), eq(titles.tmdbId, entry.tmdbId)));
        if (title && catalogueLagsTitle(complete, title)) {
          // Fetch outside the row lock, then compare with the title copy again before writing.
          if (!refreshed) return null;
          complete = undefined;
        }
      }
      if (operation !== "tick") await correctShowCopies(tx, match, change.observed);
      changed = await insertTicks(tx, entry, change.copies);
      if (changed) {
        if (complete) status = allAiredEpisodesTicked(complete, await tickedEpisodeIds(tx, id)) ? "watched" : "watching";
        else if (status === "watchlist") status = "watching";
      }
    } else if (change.kind === "untick") {
      const removed = await tx.delete(episodeTicks).where(and(
        eq(episodeTicks.entryId, id),
        sql`${episodeTicks.tmdbEpisodeId} IN (
          SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify(change.tmdbEpisodeIds)}::jsonb)
        )`,
      )).returning({ id: episodeTicks.tmdbEpisodeId });
      if (operation === "untick-from") deletedTmdbEpisodeIds = removed.map(({ id }) => id);
      changed = removed.length > 0;
      if (changed && status === "watched") status = "watching";
    } else {
      if (status === "watchlist") return { ok: false, error: "invalid-input" };
      const { season, rating } = change;
      await correctShowCopies(tx, match, [season]);
      if (rating === null) {
        const removed = await tx.delete(seasonRatings).where(and(
          eq(seasonRatings.entryId, id), eq(seasonRatings.tmdbSeasonId, season.id),
        )).returning({ id: seasonRatings.id });
        changed = removed.length > 0;
      } else {
        const values = { seasonNumber: season.seasonNumber, verifiedAt: season.fetchedAt, rating };
        const rated = await tx.insert(seasonRatings).values({ entryId: id, userId, tmdbSeasonId: season.id, ...values })
          .onConflictDoUpdate({
            target: [seasonRatings.entryId, seasonRatings.tmdbSeasonId],
            set: { rating },
            setWhere: ne(seasonRatings.rating, rating),
          }).returning({ id: seasonRatings.id });
        changed = rated.length > 0;
      }
    }
    const saved = await saveEntryFields(tx, entry, { status }, changed, changed && change.kind !== "rate");
    return deletedTmdbEpisodeIds ? { ok: true, entry: saved, deletedTmdbEpisodeIds } : { ok: true, entry: saved };
  });

  for (;;) {
    const result = await save();
    if (result) return result;
    const fresh = await availableFromTmdb(getShowEpisodeLists(candidate.tmdbId));
    refreshed = true;
    allAired = fresh ? airedTicks(fresh) : undefined;
  }
}

export function tickEpisode(input: unknown) {
  return changeShowProgress("tick", input);
}

export function untickEpisode(input: unknown) {
  return changeShowProgress("untick", input);
}

export function markSeasonWatched(input: unknown) {
  return changeShowProgress("mark-season", input);
}

export function tickUpToHere(input: unknown) {
  return changeShowProgress("tick-up-to", input);
}

export function untickFromHere(input: unknown) {
  return changeShowProgress("untick-from", input);
}

export function tickUpToSeason(input: unknown) {
  return changeShowProgress("tick-up-to-season", input);
}

export function rateSeason(input: unknown) {
  return changeShowProgress("rate-season", input);
}

export async function deleteEntry(input: unknown): Promise<EntryResult> {
  const userId = await requireUserId();
  const parsed = entryKey.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid-input" };

  const [entry] = await getDb().delete(entries).where(ownedEntry(userId, parsed.data.id)).returning();
  return entry ? { ok: true, entry } : { ok: false, error: "entry-not-found" };
}

const SEARCH_LIMIT = 30;
const SEARCH_WINDOW_MS = 60_000;

async function enforceSearchRateLimit(userId: string) {
  const bucket = await countAccountOperation(userId, "search", SEARCH_WINDOW_MS).catch((error: unknown) => {
    throw new RateLimitUnavailableError(error);
  });

  if (bucket.count > SEARCH_LIMIT) {
    const remainingMs = bucket.windowStart + SEARCH_WINDOW_MS - Date.now();
    throw new RateLimitError(Math.max(1, Math.ceil(remainingMs / 1000)));
  }
}

export async function searchEntries(query: string | null): Promise<SearchResult[] | null> {
  const userId = await requireUserId().catch((error: unknown) => {
    if (error instanceof UnauthorizedError) throw error;
    throw new RateLimitUnavailableError(error);
  });
  const parsed = searchQuery.safeParse(query);
  if (!parsed.success) return null;

  await enforceSearchRateLimit(userId);
  const titles = await searchTitles(parsed.data);
  if (titles.length === 0) return [];

  const logged = await getDb().select({ id: entries.id, mediaType: entries.mediaType, tmdbId: entries.tmdbId })
    .from(entries)
    .where(and(eq(entries.userId, userId), or(...titles.map(({ mediaType, id }) => titleMatch(mediaType, id)))));
  return titles.map((title) => {
    const match = logged.find(({ mediaType, tmdbId }) => mediaType === title.mediaType && tmdbId === title.id);
    return { ...title, logged: Boolean(match), entryId: match?.id ?? null };
  });
}
