import "server-only";

import { and, eq, or, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import sampleLibrary from "../fixtures/sample-library.json";
import { getAuth } from "./auth";
import { getDb } from "./db";
import { entries, searchRateLimit } from "./db/schema";
import { addEntryInput, entryKey, searchQuery, updateEntryInput } from "./entry-input";
import { checkTitle, getTitleDetails, searchTitles, TmdbError, type CatalogTitle } from "./tmdb";

const getSession = cache(async () => {
  const requestHeaders = await headers();
  return getAuth().api.getSession({ headers: requestHeaders });
});

export const verifySession = cache(async () => {
  const session = await getSession();
  if (!session) redirect("/sign-in");

  return { userId: session.user.id };
});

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
  const [entry] = await getDb().select().from(entries).where(ownedEntry(userId, id));
  return entry ? resolveTitle(entry) : null;
}

const byName = new Intl.Collator("en", { sensitivity: "base" });
const unknownYear = Number.MAX_SAFE_INTEGER;
const LIBRARY_DISPLAY_BUDGET_MS = 2500;

async function resolveLibrary<T extends TitleReference>(rows: T[]) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<void>((resolve) => {
    timeout = setTimeout(resolve, LIBRARY_DISPLAY_BUDGET_MS);
  });
  const library = await Promise.all(rows.map((entry) => Promise.race([
    resolveTitle(entry),
    budget.then(() => ({ ...entry, title: null })),
  ]))).finally(() => clearTimeout(timeout));
  return library.sort((a, b) => {
    if (!a.title || !b.title) return Number(!a.title) - Number(!b.title);
    return byName.compare(a.title.name, b.title.name)
      || (a.title.year ?? unknownYear) - (b.title.year ?? unknownYear);
  });
}

export async function listEntries(): Promise<LibraryEntry[]> {
  const userId = await requireUserId();
  const rows = await getDb().select().from(entries).where(eq(entries.userId, userId));
  return resolveLibrary(rows);
}

export async function listSampleEntries() {
  const rows = (sampleLibrary.entries as SampleEntry[]).map((entry) => ({
    ...entry,
    id: `sample-${entry.mediaType}-${entry.tmdbId}`,
  }));
  return resolveLibrary(rows);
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

  try {
    await checkTitle(mediaType, tmdbId);
  } catch (error) {
    if (error instanceof TmdbError) {
      return { ok: false, error: error.code === "not-found" ? "title-not-found" : "title-unavailable" };
    }
    throw error;
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const [inserted] = await db.insert(entries).values({ ...parsed.data, userId })
      .onConflictDoNothing({ target: [entries.userId, entries.mediaType, entries.tmdbId] })
      .returning();
    if (inserted) return { ok: true, entry: inserted };

    const [winner] = await db.select().from(entries).where(match);
    if (winner) return { ok: true, entry: winner };
    // If the winning entry was deleted before the read, try the verified insert again.
  }
  throw new Error("Could not save the entry after three attempts");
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
  const now = Date.now();
  const expired = sql`${searchRateLimit.windowStart} <= ${now - SEARCH_WINDOW_MS}`;
  let bucket;
  try {
    [bucket] = await getDb().insert(searchRateLimit)
      .values({ userId, operation: "search", windowStart: now, count: 1 })
      .onConflictDoUpdate({
        target: [searchRateLimit.userId, searchRateLimit.operation],
        set: {
          windowStart: sql`case when ${expired} then excluded.window_start else ${searchRateLimit.windowStart} end`,
          count: sql`case when ${expired} then 1 else ${searchRateLimit.count} + 1 end`,
        },
      })
      .returning({ count: searchRateLimit.count, windowStart: searchRateLimit.windowStart });
    if (!bucket) throw new Error("Search rate limit returned no bucket");
  } catch (error) {
    throw new RateLimitUnavailableError(error);
  }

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
