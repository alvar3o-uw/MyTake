import "server-only";

import { and, asc, count, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import sampleLibrary from "../fixtures/sample-library.json";
import { getAuth } from "./auth";
import { getDb } from "./db";
import { entries, titles } from "./db/schema";
import { addEntryInput, entryKey, searchQuery, updateEntryInput } from "./entry-input";
import type { LibraryQuery } from "./library-query";
import { countAccountOperation } from "./rate-limit";
import { checkTitle, getTitleDetails, posterUrl, searchTitles, TmdbError, type CatalogTitle } from "./tmdb";

const getSession = cache(async () => {
  const requestHeaders = await headers();
  return getAuth().api.getSession({ headers: requestHeaders });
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
  const session = await getAuth().api.getSession({ headers: requestHeaders, query: { disableRefresh: true } });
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
  return row ? libraryEntry(row) : null;
}

const byName = new Intl.Collator("en", { sensitivity: "base" });
const unknownYear = Number.MAX_SAFE_INTEGER;
const LIBRARY_DISPLAY_BUDGET_MS = 2500;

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

function titleCopy({ name, isRomaji, year, medium, posterPath }: Awaited<ReturnType<typeof checkTitle>>) {
  const sortName = name.normalize("NFKD").replace(/\p{Mark}/gu, "").toLowerCase()
    .replace(/[łøæœßđıþ]/g, (letter) => latinFold[letter]);
  const now = new Date();
  return { state: "ok" as const, name, sortName, isRomaji, year, medium, posterPath, refreshedAt: now, checkedAt: now };
}

async function fillMissingTitles(keys: TitleReference[]) {
  const lookups = keys.map((key) => ({ key, startedAt: null as Date | null }));
  const copies = await withinLibraryBudget<typeof lookups[number], typeof titles.$inferInsert>(
    lookups,
    async (lookup, signal) => {
      const { key } = lookup;
      try {
        const title = await checkTitle(key.mediaType, key.tmdbId, {
          signal, onStart: () => { lookup.startedAt = new Date(); },
        });
        return { ...key, ...titleCopy(title) };
      } catch (error) {
        if (!(error instanceof TmdbError)) throw error;
        return { ...key, state: error.code === "not-found" ? "gone" : "pending", checkedAt: new Date() };
      }
    },
    ({ key, startedAt }) => ({ ...key, state: "pending", checkedAt: startedAt }),
  );

  // Use the same write order across owners and stay below PostgreSQL's bind parameter limit.
  copies.sort((a, b) => a.mediaType.localeCompare(b.mediaType) || a.tmdbId - b.tmdbId);
  const batchSize = 1000;
  for (let start = 0; start < copies.length; start += batchSize) {
    // A concurrent fill or add may already have written this title.
    await getDb().insert(titles).values(copies.slice(start, start + batchSize)).onConflictDoNothing();
  }
}

function readTitle(row: StoredTitle | null): CatalogTitle | null {
  if (row?.state !== "ok" || row.name === null || row.isRomaji === null || row.medium === null) return null;
  return {
    mediaType: row.mediaType, id: row.tmdbId, name: row.name, isRomaji: row.isRomaji,
    year: row.year, medium: row.medium, posterUrl: posterUrl(row.posterPath), stillUrl: null,
  };
}

const libraryColumns = { entry: entries, title: titles };
const titleJoin = and(eq(entries.mediaType, titles.mediaType), eq(entries.tmdbId, titles.tmdbId));
const pageSize = 24;
const storedMedium = { film: "Film", tv: "TV", anime: "Anime" } as const;

function libraryEntry({ entry, title }: { entry: Entry; title: StoredTitle | null }): LibraryEntry {
  return { ...entry, title: readTitle(title) };
}

function libraryFilters({ medium, status, unrated }: LibraryQuery) {
  return and(
    medium ? and(eq(titles.state, "ok"), eq(titles.medium, storedMedium[medium])) : undefined,
    status ? eq(entries.status, status) : undefined,
    unrated ? and(inArray(entries.status, ["watching", "watched"]), isNull(entries.rating)) : undefined,
  );
}

function libraryOrder(sort: LibraryQuery["sort"]) {
  // The title payload constraint leaves both sort_name and year null for unavailable titles.
  if (sort === "title") return [sql`${titles.sortName} collate "C" asc nulls last`, asc(titles.year), asc(entries.id)];
  const recent = [desc(entries.createdAt), desc(entries.id)];
  return sort === "recent" ? recent : [sql`${entries.rating} desc nulls last`, ...recent];
}

export async function listLibrary(query: LibraryQuery): Promise<LibraryListing> {
  const userId = await requireUserId();
  const db = getDb();
  const owner = eq(entries.userId, userId);
  const missing = await db.select({ mediaType: entries.mediaType, tmdbId: entries.tmdbId })
    .from(entries).leftJoin(titles, titleJoin).where(and(owner, isNull(titles.tmdbId)));
  if (missing.length) await fillMissingTitles(missing);

  const where = and(owner, libraryFilters(query));
  return db.transaction(async (tx) => {
    const [{ total }] = await tx.select({ total: count() }).from(entries).leftJoin(titles, titleJoin).where(where);
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(query.page, pageCount);
    const rows = await tx.select(libraryColumns).from(entries).leftJoin(titles, titleJoin).where(where)
      .orderBy(...libraryOrder(query.sort)).limit(pageSize).offset((page - 1) * pageSize);
    return { items: rows.map(libraryEntry), total, page, pageCount };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function entryPage(query: LibraryQuery, entryId: string) {
  const userId = await requireUserId();
  if (!entryKey.safeParse({ id: entryId }).success) return null;

  const db = getDb();
  const matches = sql<boolean>`coalesce(${libraryFilters(query) ?? sql`true`}, false)`;
  const order = sql.join(libraryOrder(query.sort), sql`, `);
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

  return db.transaction(async (tx) => {
    const copy = titleCopy(checkedTitle);
    await tx.insert(titles).values({ mediaType, tmdbId, ...copy })
      .onConflictDoUpdate({ target: [titles.mediaType, titles.tmdbId], set: copy });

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
