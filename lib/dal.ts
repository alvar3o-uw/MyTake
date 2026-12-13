import "server-only";

import { and, asc, count, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { cache } from "react";
import sampleLibrary from "../fixtures/sample-library.json";
import { getDb } from "./db";
import { databaseErrorCode } from "./db/errors";
import { entries, titles } from "./db/schema";
import { inTransaction } from "./db/transaction";
import { addEntryInput, entryKey, searchQuery, updateEntryInput } from "./entry-input";
import type { LibraryQuery } from "./library-query";
import { countAccountOperation } from "./rate-limit";
import { readSession } from "./session";
import { checkTitle, fetchTitleForRefresh, getTitleDetails, posterUrl, searchTitles, TmdbError, type CatalogTitle } from "./tmdb";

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

export type Entry = typeof entries.$inferSelect;
export type LibraryEntry = Entry & { title: CatalogTitle | null };
export type LibraryListing<Item = LibraryEntry> = { items: Item[]; total: number; page: number; pageCount: number };
type StoredTitle = typeof titles.$inferSelect;
type SampleEntry = Pick<Entry, "mediaType" | "tmdbId" | "status" | "rating" | "take">;
type TitleReference = Pick<Entry, "mediaType" | "tmdbId">;
type Scheduler = (task: () => Promise<void>) => void;
export type SearchResult = CatalogTitle & { logged: boolean; entryId: string | null };
export type EntryResult =
  | { ok: true; entry: Entry }
  | { ok: false; error: "invalid-input" | "entry-not-found" | "title-not-found" | "title-unavailable" };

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

function titleCopy({
  name, isRomaji, year, medium, posterPath, lastAiredSeason, seasonCount,
}: Awaited<ReturnType<typeof checkTitle>>) {
  const sortName = name.normalize("NFKD").replace(/\p{Mark}/gu, "").toLowerCase()
    .replace(/[łøæœßđıþ]/g, (letter) => latinFold[letter]);
  const now = new Date();
  return {
    state: "ok" as const, name, sortName, isRomaji, year, medium, posterPath,
    lastAiredSeason: lastAiredSeason ?? null, seasonCount: seasonCount ?? null,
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
        refreshedAt: sql`excluded.refreshed_at`,
        // Invalidate even a claim made in the same millisecond.
        checkedAt: sql`greatest(excluded.checked_at, ${titles.checkedAt} + interval '1 millisecond')`,
      },
      setWhere: sql`excluded.state = 'ok' AND ${titles.state} <> 'ok'`,
    });
  }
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
    try {
      const { title, ...details } = await fetchTitleForRefresh(mediaType, tmdbId, signal);
      copy = { ...titleCopy({ ...title, ...details }), checkedAt: stamp };
    } catch (error) {
      if (!(error instanceof TmdbError)) throw error;
      if (error.code === "unavailable") {
        counts.failed++;
        return;
      }
      copy = {
        state: "gone" as const, name: null, sortName: null, isRomaji: null,
        year: null, medium: null, posterPath: null, lastAiredSeason: null, seasonCount: null, refreshedAt: null,
      };
    }
    const [written] = await inTransaction(db, async (tx) => tx.update(titles).set(copy).where(and(
      eq(titles.mediaType, mediaType), eq(titles.tmdbId, tmdbId), eq(titles.checkedAt, stamp),
    )).returning({ state: titles.state }), { signal });
    if (written) counts[written.state === "ok" ? "refreshed" : "gone"]++;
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
    const { rows: [expired] } = await inTransaction(getDb(), (tx) =>
      tx.execute<{ deleted: number }>(sql`
        WITH removed AS (
          DELETE FROM titles WHERE refreshed_at < ${sql.param(titleExpiryCutoff(), titles.refreshedAt)}
          RETURNING 1
        )
        SELECT count(*)::int AS deleted FROM removed
      `), { signal });
    expiredCount = expired.deleted;
  });
  return { ...counts, deleted: counts.deleted + expiredCount };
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
    const rows = await tx.select(libraryColumns).from(entries).leftJoin(titles, titleJoin).where(where)
      .orderBy(...libraryOrder(query.sort, cutoff)).limit(pageSize).offset((page - 1) * pageSize);
    return { items: rows.map((row) => libraryEntry(row, cutoff)), total, page, pageCount };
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
  try {
    checkedTitle = await checkTitle(mediaType, tmdbId);
  } catch (error) {
    if (error instanceof TmdbError) {
      return { ok: false, error: error.code === "not-found" ? "title-not-found" : "title-unavailable" };
    }
    throw error;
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
      if (inserted) return { ok: true, entry: inserted };

      const [winner] = await tx.select().from(entries).where(match);
      if (winner) return { ok: true, entry: winner };
      // If the winning entry was deleted before the read, try the verified insert again.
    }
    throw new Error("Could not save the entry after three attempts");
  });
}

export async function updateEntry(input: unknown): Promise<EntryResult> {
  const userId = await requireUserId();
  const parsed = updateEntryInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid-input" };

  const { id, ...fields } = parsed.data;
  const [entry] = await getDb().update(entries).set(fields).where(ownedEntry(userId, id)).returning();
  return entry ? { ok: true, entry } : { ok: false, error: "entry-not-found" };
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
