import "server-only";

import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { cache } from "react";
import sampleLibrary from "../fixtures/sample-library.json";
import {
  fillMissingTitles, isTerminal, nextEntryTimestamp, refreshTitles, titleCopy, titleExpiryCutoff, titleMatch,
  withinLibraryBudget, type Scheduler, type TitleReference,
} from "./catalogue-maintenance";
import { getDb } from "./db";
import { databaseErrorCode } from "./db/errors";
import { demoAddCount, entries, episodeTicks, seasonRatings, titles } from "./db/schema";
import { inTransaction } from "./db/transaction";
import { DEMO_ADD_LIMIT } from "./demo-path";
import { demoCanAct, reserveDemoLookup, reserveDemoSearch } from "./demo";
import {
  addEntryInput, entryKey, saveEntryFieldInput, saveShowEditsInput, searchQuery, showProgressInput, showStatusInput,
  updateEntryInput, type ShowProgressInput, type UntickConfirmation,
} from "./entry-input";
import type { LibraryQuery } from "./library-query";
import { countAccountOperation } from "./rate-limit";
import { readSession } from "./session";
import { correctShowCopies, eligibleSeasonRatings } from "./show-copies";
import { airedTicks, allAiredEpisodesTicked, hasAired, insertTicks, tickedEpisodeIds, type TickCopy } from "./show-progress";
import { catalogueRatingColumns, copiedRatingColumns, type CopiedEpisodeRating } from "./show-ratings";
import {
  checkTitle, getSeasonEpisodes, getShowCatalog, getShowEpisodeLists, getShowEpisodeRange,
  getShowSeasonMembership, getShowSeasonSummary,
  getTitleDetails, posterUrl, searchTitles, TmdbError, type CatalogTitle,
  type SeasonEpisodes, type ShowSeason,
} from "./tmdb";

export { sweepProgress, sweepTitles } from "./catalogue-maintenance";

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

async function requireUser() {
  const session = await getSession();
  if (!session) throw new UnauthorizedError();
  return session.user;
}

async function requireUserId() {
  return (await requireUser()).id;
}

type EntryOwner = Awaited<ReturnType<typeof requireUser>>;

function inEntryTransaction<T>(
  db: ReturnType<typeof getDb>, owner: EntryOwner, work: Parameters<typeof inTransaction<T>>[1],
) {
  return inTransaction(db, async (tx) => {
    if (!demoCanAct(owner.demoExpiresAt)) throw new UnauthorizedError();
    const result = await work(tx);
    if (!demoCanAct(owner.demoExpiresAt)) throw new UnauthorizedError();
    return result;
  });
}

type StoredEntry = typeof entries.$inferSelect;
export type Entry = Omit<StoredEntry, "sweepNewSeason" | keyof FavouriteFields>;
export type LibraryEntry = Entry & { lookupLimit?: DemoLookupLimited; title: CatalogTitle | null };
type ProgressLabel = "Caught up" | "New episode" | "New season" | null;
type ShowCardExtra = { kind: "favourite-episode"; label: string }
  | { kind: "favourite-season"; seasonNumber: number }
  | { kind: "top-rated-episode"; seasonNumber: number; episodeNumber: number; rating: number }
  | { kind: "top-rated-season"; seasonNumber: number; rating: number };
export type LibraryListItem = LibraryEntry & { progress: string | null; progressLabel: ProgressLabel; showExtras?: ShowCardExtra[] };
export type LibraryListing<Item = LibraryListItem> = { lookupLimit?: DemoLookupLimited; items: Item[]; total: number; page: number; pageCount: number };
type StoredTitle = typeof titles.$inferSelect;
type SampleEntry = Pick<Entry, "mediaType" | "tmdbId" | "status" | "rating" | "take">;
export type SearchResult = CatalogTitle & { logged: boolean; entryId: string | null };
export type SavedEntry = Entry & Pick<FavouriteFields, "favouriteEpisodeTmdbId" | "favouriteSeasonTmdbId">;
export type EntryObservation = Pick<Entry, "progressRevision" | "status" | "updatedAt" | "headerRevision" | "rating" | "take">;
export type ProgressEntry = EntryObservation & Pick<SavedEntry, "favouriteEpisodeTmdbId" | "favouriteSeasonTmdbId">;
type EntrySuccess = { ok: true; entry: SavedEntry };
export type EntryResult =
  | EntrySuccess
  | { ok: false; error: "invalid-input" | "entry-not-found" | "title-not-found" | "title-unavailable" };
type ProgressEntryResult = EntryResult | DemoLookupLimited;
type ProgressSuccess = EntrySuccess & { coverage: TickObservation[] };
type ProgressWriteResult = ProgressSuccess | Extract<ProgressEntryResult, { ok: false }>;
type FavouriteResult =
  | (EntrySuccess & { entry: FavouriteFields })
  | Extract<ProgressEntryResult, { ok: false }>
  | { ok: false; error: "stale-progress" };
type SeasonTie = { seasons: { seasonNumber: number; tmdbSeasonId: number }[]; progressRevision: number };
export type SeasonRatingObservation = { id: number; rating: number | null; hidden?: true; observedAt: Date };
type RateSeasonResult = Extract<ProgressEntryResult, { ok: false }> | (EntrySuccess & { seasonRating: SeasonRatingObservation; seasonTie?: SeasonTie });
type UntickConfirmationNeeded = { ok: false; error: "confirm-needed"; confirmation: UntickConfirmation };
type UntickResult = ProgressWriteResult
  | { ok: false; error: "stale-progress" }
  | (UntickConfirmationNeeded & { episodeLabel: string; rating: number });
export type UntickFromHereResult =
  | (ProgressSuccess & { deletedTmdbEpisodeIds: number[] })
  | Extract<ProgressEntryResult, { ok: false }>
  | { ok: false; error: "stale-progress" }
  | (UntickConfirmationNeeded & { episodeRatingCount: number });
export type UpdateEntryResult = ProgressEntryResult
  | { ok: false; error: "caught-up" | "on-watchlist" }
  | {
    ok: false; error: "confirm-needed"; tickCount: number; seasonRatingCount: number;
    episodeRatingCount: number; progressRevision: number; headerRevision: number; clearsRating?: true; clearsTake?: true; clearsFavourites?: true;
  };
type StatusResult = ProgressSuccess | Extract<UpdateEntryResult, { ok: false }>;
type SaveEntryFieldResult =
  | EntrySuccess
  | { ok: false; error: "invalid-input" | "entry-not-found" | "on-watchlist" };

function ownedEntry(userId: string, id: string) {
  return and(eq(entries.userId, userId), eq(entries.id, id));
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
  const viewer = await requireUser();
  const userId = viewer.id;
  const budget = readBudget(viewer);
  if (!entryKey.safeParse({ id }).success) return null;
  const read = () => getDb().select(libraryColumns).from(entries).leftJoin(titles, titleJoin)
    .where(ownedEntry(userId, id));
  let [row] = await read();
  if (row && !row.title) {
    await fillMissingTitles([{ mediaType: row.entry.mediaType, tmdbId: row.entry.tmdbId }], getDb(), undefined, budget.beforeFetch);
    [row] = await read();
  }
  if (!row) return null;
  const entry = libraryEntry(row, titleExpiryCutoff());
  return budget.refusal ? { ...entry, lookupLimit: budget.refusal } : entry;
}

const byName = new Intl.Collator("en", { sensitivity: "base" });
const unknownYear = Number.MAX_SAFE_INTEGER;
function compareTitles(a: { title: CatalogTitle | null }, b: { title: CatalogTitle | null }) {
  if (!a.title || !b.title) return Number(!a.title) - Number(!b.title);
  return byName.compare(a.title.name, b.title.name)
    || (a.title.year ?? unknownYear) - (b.title.year ?? unknownYear);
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

function libraryEntry({ entry, title }: { entry: StoredEntry; title: StoredTitle | null }, cutoff: Date): LibraryEntry & FavouriteFields {
  const { favouriteEpisodeVerifiedAt, favouriteSeasonVerifiedAt } = entry;
  return {
    ...entry,
    ...(favouriteEpisodeVerifiedAt && favouriteEpisodeVerifiedAt < cutoff ? emptyFavouriteEpisodeCopy : {}),
    ...(favouriteSeasonVerifiedAt && favouriteSeasonVerifiedAt < cutoff ? emptyFavouriteSeasonCopy : {}),
    title: readTitle(title, cutoff),
  };
}

function readFavourites(entry: FavouriteFields) {
  return {
    favouriteEpisode: entry.favouriteEpisodeTmdbId === null ? null : {
      tmdbEpisodeId: entry.favouriteEpisodeTmdbId, seasonNumber: entry.favouriteEpisodeSeason,
      episodeNumber: entry.favouriteEpisodeNumber, name: entry.favouriteEpisodeName,
    },
    favouriteSeason: entry.favouriteSeasonTmdbId === null ? null : {
      tmdbSeasonId: entry.favouriteSeasonTmdbId, seasonNumber: entry.favouriteSeasonNumber,
    },
  };
}

type ShowEpisode = SeasonEpisodes["episodes"][number] & { aired: boolean; ticked: boolean; rating: number | null; savedTick?: VisibleTick };
export type CatalogueEpisode = Pick<ShowEpisode, "id" | "episodeNumber" | "name" | "airDate" | "aired">;
type RatedShowSeason = ShowSeason & { aired: boolean; rating: number | null; savedRating: number | null; ratingHidden?: true; ratingObservedAt: Date; fetchedAt?: Date; catalogueEpisodes?: CatalogueEpisode[] };
type VisibleTick = { tmdbEpisodeId: number; seasonNumber: number; episodeNumber: number };

export type TickObservation = { tmdbEpisodeId: number; tick: VisibleTick | null; observedAt: Date | null };

type ShowSeasonList = { seasonNumber: number; episodes: ShowEpisode[]; unavailable: boolean; fetchedAt: Date | null };
export type ShowSeasonRead = ShowSeasonList & EntryObservation & { lookupLimit?: DemoLookupLimited; watchlistAt?: Date; coverage: TickObservation[]; seasonCount: number | null; seasonCountAt: Date | null; seasonRating?: SeasonRatingObservation };
export type ShowRead = {
  lookupLimit?: DemoLookupLimited;
  header: LibraryEntry;
  seasons: (RatedShowSeason & { airedCount: number | null })[];
  specials: RatedShowSeason | null;
  openSeason: ShowSeasonList | null;
  ticks: VisibleTick[];
  coverage: TickObservation[];
  catalogueAt: Date | null;
  completeAt: Date | null;
  seasonCount: number | null;
  seasonCountAt: Date | null;
  progress: string | null;
  nextEpisode: Pick<ShowEpisode, "id" | "seasonNumber" | "episodeNumber" | "name"> | null;
  airedCount: number | null;
  tickedCount: number;
  progressLabel: ProgressLabel;
  unavailable: boolean;
  ratingsGrid: ReturnType<typeof readFavourites> & {
    source: "catalogue" | "copies";
    columns: ReturnType<typeof catalogueRatingColumns>;
  };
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

export async function getShowTitle(id: string): Promise<string | null> {
  const session = await getSession();
  if (!session || !entryKey.safeParse({ id }).success) return null;
  const [row] = await readShowEntry(getDb(), ownedShow(session.user.id, id));
  return row ? readTitle(row.title, titleExpiryCutoff())?.name ?? null : null;
}

function readShowCatalog(tmdbId: number, budget: ReturnType<typeof readBudget>, titleVersion?: string) {
  if (!budget.beforeFetch && !titleVersion) return availableFromTmdb(getShowCatalog(tmdbId));
  return availableFromTmdb(getShowCatalog(tmdbId, true, titleVersion, budget.beforeFetch));
}

async function availableFromTmdb<T>(load: Promise<T>) {
  try {
    return await load;
  } catch (error) {
    if (error instanceof TmdbError) return null;
    throw error;
  }
}

function tickOwner(entry: Pick<Entry, "id" | "userId"> | Pick<typeof entries, "id" | "userId">) {
  return and(eq(episodeTicks.entryId, entry.id), eq(episodeTicks.userId, entry.userId));
}

function usableTickCopy(cutoff: Date, includeUnaired = false) {
  return and(
    gte(episodeTicks.verifiedAt, cutoff), includeUnaired
      ? or(isNull(episodeTicks.missingAt), eq(episodeTicks.missingAt, episodeTicks.verifiedAt))
      : isNull(episodeTicks.missingAt),
    gte(episodeTicks.seasonNumber, 1), isNotNull(episodeTicks.episodeNumber),
  );
}

async function lockedObservedAt(db: Pick<ReturnType<typeof getDb>, "execute">) {
  const { rows: [row] } = await db.execute<{ observedAt: string }>(sql`SELECT clock_timestamp() AS "observedAt"`);
  return new Date(row.observedAt);
}

async function readShowTicks(db: Pick<ReturnType<typeof getDb>, "select" | "execute">, entry: Entry, cutoff: Date) {
  const visible = usableTickCopy(cutoff, true);
  const rows = await db.select({
    tmdbEpisodeId: episodeTicks.tmdbEpisodeId, seasonNumber: episodeTicks.seasonNumber,
    episodeNumber: episodeTicks.episodeNumber, aired: sql<boolean>`${episodeTicks.missingAt} IS NULL`,
    rating: episodeTicks.rating, visible: sql<boolean>`${visible}`,
    observedAt: sql<Date>`clock_timestamp() AT TIME ZONE 'UTC'`.mapWith(entries.updatedAt),
  }).from(episodeTicks).where(tickOwner(entry))
    .orderBy(episodeTicks.seasonNumber, episodeTicks.episodeNumber, episodeTicks.tmdbEpisodeId);
  const ticks: (VisibleTick & { aired: boolean })[] = [];
  const ratings = new Map<number, number>();
  const copiedRatings: CopiedEpisodeRating[] = [];
  const coverage = new Map<number, TickObservation>();
  // The database clock orders the locked observations, including visibility changes at a fixed catalogue stamp.
  const readAt = rows[0]?.observedAt ?? await lockedObservedAt(db);
  for (const { visible, aired, tmdbEpisodeId, seasonNumber, episodeNumber, rating, observedAt } of rows) {
    coverage.set(tmdbEpisodeId, { tmdbEpisodeId, observedAt, tick: visible && aired && seasonNumber !== null && episodeNumber !== null
      ? { tmdbEpisodeId, seasonNumber, episodeNumber } : null });
    if (rating !== null) ratings.set(tmdbEpisodeId, rating);
    if (!visible || seasonNumber === null || episodeNumber === null) continue;
    const tick = { tmdbEpisodeId, seasonNumber, episodeNumber };
    ticks.push({ ...tick, aired });
    if (aired && rating !== null) copiedRatings.push({ ...tick, rating });
  }
  return { ticks, ratings, copiedRatings, coverage, readAt };
}

function coveredEpisodes(coverage: Map<number, TickObservation>, ids: number[]) {
  return ids.map(tmdbEpisodeId => coverage.get(tmdbEpisodeId) ?? { tmdbEpisodeId, tick: null, observedAt: null });
}

function readSeasonRating(id: number, saved: typeof seasonRatings.$inferSelect | undefined, cutoff: Date, observedAt: Date): SeasonRatingObservation {
  const hidden = saved && (!saved.verifiedAt || saved.verifiedAt < cutoff);
  return {
    id, rating: saved?.rating ?? null,
    // An expired copy is superseded by any newly verified, usable copy.
    observedAt: hidden ? cutoff : saved?.verifiedAt ?? observedAt,
    ...(hidden ? { hidden: true } : {}),
  };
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

function episodeStates(
  list: SeasonEpisodes, ticks: Map<number, VisibleTick & { aired: boolean }>, ratings: Map<number, number>, today: string,
): ShowEpisode[] {
  return list.episodes.map((episode) => {
    const tick = ticks.get(episode.id);
    const ticked = tick?.seasonNumber === episode.seasonNumber && tick.episodeNumber === episode.episodeNumber;
    return {
      ...episode,
      ...(tick?.aired && !ticked ? { savedTick: {
        tmdbEpisodeId: tick.tmdbEpisodeId, seasonNumber: tick.seasonNumber, episodeNumber: tick.episodeNumber,
      } } : {}),
      aired: hasAired(episode.airDate, today),
      ticked,
      rating: ratings.get(episode.id) ?? null,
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
  const owner = await requireUser();
  const userId = owner.id;
  if (!entryKey.safeParse({ id }).success) return null;
  const db = getDb();
  const match = ownedShow(userId, id);
  const [candidate] = await readShowEntry(db, match);
  if (!candidate) return null;

  const { tmdbId } = candidate.entry;
  const budget = readBudget(owner);
  const [cached] = await Promise.all([
    readShowCatalog(tmdbId, budget),
    readTitle(candidate.title, titleExpiryCutoff()) ? undefined : fillMissingTitles([{ mediaType: "tv", tmdbId }], db, undefined, budget.beforeFetch),
  ]);
  const title = candidate.title;
  // Keep the newer catalogue shared across reads until the original cache catches up.
  const catalogue = cached && title?.checkedAt && catalogueLagsTitle(airedTicks(cached.lists), title)
    ? await readShowCatalog(tmdbId, budget, title.checkedAt.toISOString()) ?? cached
    : cached;

  return inEntryTransaction(db, owner, async (tx) => {
    const [row] = await readShowEntry(tx, match).for("update", { of: entries });
    if (!row || row.entry.tmdbId !== tmdbId) return null;
    const cutoff = titleExpiryCutoff();
    const lists = catalogue?.lists ?? [];
    const regular = lists.filter(({ seasonNumber }) => seasonNumber >= 1);
    const complete = catalogue && regular.length === catalogue.seasons.filter(({ seasonNumber }) => seasonNumber >= 1).length;
    let entry = row.entry;
    if (catalogue) {
      await correctShowCopies(tx, match, regular, complete ? catalogue.fetchedAt : undefined);
      if (entry.favouriteEpisodeTmdbId !== null || entry.favouriteSeasonTmdbId !== null) {
        [entry] = await tx.select().from(entries).where(match);
      }
    }
    const { ticks: savedTicks, ratings: episodeRatings, copiedRatings, coverage, readAt } = await readShowTicks(tx, entry, cutoff);
    const ticks = savedTicks.flatMap(({ aired, ...tick }) => aired ? [tick] : []);
    const ratings = catalogue ? await tx.select().from(seasonRatings).where(and(eq(seasonRatings.entryId, id), eq(seasonRatings.userId, userId))) : [];

    const header = libraryEntry({ ...row, entry }, cutoff);
    const today = new Date().toISOString().slice(0, 10);
    const ratingById = new Map(ratings.map((rating) => [rating.tmdbSeasonId, rating]));
    const listsByNumber = new Map(lists.map((list) => [list.seasonNumber, list]));
    const airedBySeason = new Map(lists.map(({ seasonNumber, episodes }) => [
      seasonNumber, episodes.filter(({ airDate }) => hasAired(airDate, today)),
    ]));
    const seasonList = (catalogue?.seasons ?? []).map((season) => {
      const rating = ratingById.get(season.id);
      const observation = readSeasonRating(season.id, rating, cutoff, readAt);
      const list = listsByNumber.get(season.seasonNumber);
      return {
        ...season,
        aired: !!airedBySeason.get(season.seasonNumber)?.length,
        rating: rating?.seasonNumber === season.seasonNumber && !observation.hidden ? observation.rating : null,
        savedRating: observation.rating, ratingHidden: observation.hidden, ratingObservedAt: observation.observedAt,
        fetchedAt: list?.fetchedAt,
        catalogueEpisodes: list?.episodes.map(({ id, episodeNumber, name, airDate }) => ({ id, episodeNumber, name, airDate, aired: hasAired(airDate, today) })),
      };
    });
    const seasons = seasonList.filter(({ seasonNumber }) => seasonNumber >= 1).map((season) => ({
      ...season, airedCount: airedBySeason.get(season.seasonNumber)?.length ?? null,
    }));
    const specials = seasonList.find(({ seasonNumber }) => seasonNumber === 0) ?? null;
    const useTitleSummary = header.title && row.title?.refreshedAt
      && (!catalogue || row.title.refreshedAt > catalogue.fetchedAt);
    const seasonCount = useTitleSummary ? row.title?.seasonCount ?? seasons.length : catalogue ? seasons.length : null;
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
        seasonNumber: list.seasonNumber, episodes: episodeStates(list, tickById, episodeRatings, today),
        unavailable: false, fetchedAt: list.fetchedAt,
      }
      : null;
    const unavailable = !catalogue || (!complete && !lists.length);
    return {
      header, seasons, specials, openSeason, ticks, progress, nextEpisode, seasonCount,
      ...(budget.refusal && { lookupLimit: budget.refusal }),
      seasonCountAt: useTitleSummary ? row.title?.refreshedAt ?? null : catalogue?.fetchedAt ?? null,
      coverage: [...coverage.values()], catalogueAt: catalogue?.fetchedAt ?? null,
      completeAt: complete ? regular.reduce((oldest, list) => list.fetchedAt < oldest ? list.fetchedAt : oldest, catalogue.fetchedAt) : null,
      airedCount: complete ? aired.length : null, tickedCount: ticks.length,
      progressLabel: readProgressLabel(entry, header.title ? row.title?.airingStatus ?? null : null),
      unavailable,
      ratingsGrid: {
        ...readFavourites(header),
        source: unavailable ? "copies" : "catalogue",
        columns: unavailable ? copiedRatingColumns(copiedRatings)
          : catalogueRatingColumns(seasons, listsByNumber, today, episodeRatings),
      },
    };
  });
}

/** Loads an owned show's episode lists into the shared TMDB cache ahead of its page; false when it isn't theirs. */
export async function warmShow(id: string) {
  const viewer = await requireUser();
  const userId = viewer.id;
  const budget = readBudget(viewer);
  if (!entryKey.safeParse({ id }).success) return false;
  const [row] = await getDb().select({ tmdbId: entries.tmdbId }).from(entries).where(ownedShow(userId, id));
  if (!row) return false;
  await readShowCatalog(row.tmdbId, budget);
  return true;
}

export async function getShowSeason(id: string, seasonNumber: number): Promise<ShowSeasonRead | null> {
  const owner = await requireUser();
  if (!entryKey.safeParse({ id }).success
    || !Number.isInteger(seasonNumber) || seasonNumber < 0 || seasonNumber > 2_147_483_647) return null;

  const db = getDb();
  const match = ownedShow(owner.id, id);
  const [candidate] = await db.select().from(entries).where(match);
  if (!candidate) return null;
  const { tmdbId } = candidate;
  const budget = readBudget(owner);
  const summary = await availableFromTmdb(getShowSeasonSummary(tmdbId, budget.beforeFetch));
  let list: SeasonEpisodes | null | undefined;
  let seasonCount = summary?.seasons.filter(season => season.seasonNumber >= 1).length ?? null;
  let seasonCountAt = summary?.fresh?.fetchedAt ?? null;
  if (summary) {
    const season = summary.seasons.find((season) => season.seasonNumber === seasonNumber);
    if (!season) return null;
    if (summary.fresh || budget.beforeFetch) {
      list = await availableFromTmdb(getSeasonEpisodes(tmdbId, season, budget.beforeFetch));
    } else {
      const catalogue = await availableFromTmdb(getShowCatalog(tmdbId, false));
      if (catalogue) {
        list = catalogue.lists.find(season => season.seasonNumber === seasonNumber);
        seasonCount = catalogue.seasons.filter(season => season.seasonNumber >= 1).length;
        seasonCountAt = catalogue.fetchedAt;
      }
    }
  }

  return inEntryTransaction(db, owner, async (tx) => {
    const [entry] = await tx.select().from(entries).where(match).for("update");
    if (!entry || entry.tmdbId !== tmdbId) return null;
    const revision = {
      seasonNumber, progressRevision: entry.progressRevision, status: entry.status, updatedAt: entry.updatedAt,
      headerRevision: entry.headerRevision, rating: entry.rating, take: entry.take,
      ...(entry.status === "watchlist" ? { watchlistAt: entry.updatedAt } : {}),
    };
    if (!list) return {
      ...revision, ...(budget.refusal && { lookupLimit: budget.refusal }),
      episodes: [], unavailable: true, fetchedAt: null, coverage: [], seasonCount, seasonCountAt,
    };
    await correctShowCopies(tx, match, [list]);
    const cutoff = titleExpiryCutoff();
    const { ticks, ratings, coverage, readAt } = await readShowTicks(tx, entry, cutoff);
    const [savedSeason] = await tx.select().from(seasonRatings).where(and(eq(seasonRatings.entryId, id), eq(seasonRatings.userId, owner.id), eq(seasonRatings.tmdbSeasonId, list.id)));
    const tickById = new Map(ticks.map((tick) => [tick.tmdbEpisodeId, tick]));
    return {
      ...revision, episodes: episodeStates(list, tickById, ratings, new Date().toISOString().slice(0, 10)),
      unavailable: false, fetchedAt: list.fetchedAt, seasonCount, seasonCountAt,
      coverage: coveredEpisodes(coverage, list.episodes.map(episode => episode.id)),
      seasonRating: readSeasonRating(list.id, savedSeason, cutoff, readAt),
    };
  });
}

function usableTitle(cutoff: Date) {
  return and(eq(titles.state, "ok"), gte(titles.refreshedAt, cutoff));
}

type AccountStatsViewKey = "all" | keyof typeof storedMedium;
type RankedTitle = { entryId: string; mediaType: Entry["mediaType"]; name: string; rating: number };
type EpisodeLookup = VisibleTick & { tmdbId: number };
type RankedEpisode = EpisodeLookup & { entryId: string; showName: string; rating: number };
type AccountStatsView = {
  count: number;
  averageRating: number | null;
  histogram: number[];
  topTitles: RankedTitle[];
  topEpisodes: RankedEpisode[];
};
export type AccountStats = {
  statusCounts: Record<Entry["status"], number>;
  episodeRatings: { count: number; averageRating: number | null };
  views: Record<AccountStatsViewKey, AccountStatsView>;
};

function accountRanks(order: SQL[]) {
  const orderBy = sql.join(order, sql`, `);
  return {
    allRank: sql<number>`row_number() over (order by ${orderBy})`.mapWith(Number).as("all_rank"),
    mediumRank: sql<number>`row_number() over (partition by ${titles.medium} order by ${orderBy})`
      .mapWith(Number).as("medium_rank"),
  };
}

/** Ratings and rounded averages are in tenths. Each histogram index is a whole-number rating. */
export async function getAccountStats(): Promise<AccountStats> {
  const userId = await requireUserId();
  const cutoff = titleExpiryCutoff();
  const ownEntries = eq(entries.userId, userId);
  const currentTitle = and(titleJoin, usableTitle(cutoff));
  const ratedTitle = and(inArray(entries.status, ["watching", "watched"]), isNotNull(entries.rating));
  const bucket = sql<number | null>`case when ${ratedTitle} then ${entries.rating} / 10 end`.as("bucket");
  const nameOrder = sql`${titles.sortName} collate "C" asc nulls last`;

  return inTransaction(getDb(), async (tx) => {
    const titleCounts = await tx.select({
      status: entries.status, medium: titles.medium, bucket, count: count(),
      ratingSum: sql<number>`coalesce(sum(${entries.rating}) filter (where ${ratedTitle}), 0)`.mapWith(Number),
    }).from(entries).leftJoin(titles, currentTitle).where(ownEntries)
      .groupBy((columns) => [columns.status, columns.medium, columns.bucket]);

    const ownRatings = and(ownEntries, isNotNull(episodeTicks.rating));
    const [episodeRatings] = await tx.select({
      count: count(),
      averageRating: sql<number | null>`round(avg(${episodeTicks.rating}))`.mapWith(Number),
    }).from(episodeTicks).innerJoin(entries, tickOwner(entries)).where(ownRatings);

    const rankedTitles = tx.select({
      entryId: entries.id, mediaType: entries.mediaType, name: titles.name, medium: titles.medium,
      rating: sql<number>`${entries.rating}`.as("rating"),
      ...accountRanks([desc(entries.rating), nameOrder, asc(entries.id)]),
    }).from(entries).leftJoin(titles, currentTitle).where(and(ownEntries, ratedTitle)).as("ranked_titles");
    const topTitles = await tx.select().from(rankedTitles)
      .where(or(lte(rankedTitles.allRank, 5), and(isNotNull(rankedTitles.medium), lte(rankedTitles.mediumRank, 5))))
      .orderBy(rankedTitles.allRank);

    // The ranking uses the same current copies as the library's top-rated episode line.
    const rankedEpisodes = tx.select({
      entryId: entries.id, tmdbId: entries.tmdbId, tmdbEpisodeId: episodeTicks.tmdbEpisodeId, medium: titles.medium,
      showName: sql<string>`${titles.name}`.as("show_name"),
      seasonNumber: sql<number>`${episodeTicks.seasonNumber}`.as("season_number"),
      episodeNumber: sql<number>`${episodeTicks.episodeNumber}`.as("episode_number"),
      rating: sql<number>`${episodeTicks.rating}`.as("rating"),
      ...accountRanks([
        desc(episodeTicks.rating), nameOrder, asc(episodeTicks.seasonNumber), asc(episodeTicks.episodeNumber),
        asc(entries.id), asc(episodeTicks.tmdbEpisodeId),
      ]),
    }).from(episodeTicks).innerJoin(entries, tickOwner(entries)).innerJoin(titles, currentTitle)
      .where(and(ownRatings, eq(entries.mediaType, "tv"), usableTickCopy(cutoff))).as("ranked_episodes");
    const topEpisodes = await tx.select().from(rankedEpisodes)
      .where(or(lte(rankedEpisodes.allRank, 5), lte(rankedEpisodes.mediumRank, 5)))
      .orderBy(rankedEpisodes.allRank);

    function view(key: AccountStatsViewKey): AccountStatsView {
      const histogram = Array<number>(11).fill(0);
      let count = 0;
      let ratingSum = 0;
      let ratedCount = 0;
      for (const row of titleCounts) {
        if (key !== "all" && row.medium !== storedMedium[key]) continue;
        count += row.count;
        if (row.bucket === null) continue;
        histogram[row.bucket] += row.count;
        ratingSum += row.ratingSum;
        ratedCount += row.count;
      }
      const includes = (row: { allRank: number; mediumRank: number; medium: StoredTitle["medium"] }) =>
        key === "all" ? row.allRank <= 5 : row.medium === storedMedium[key] && row.mediumRank <= 5;
      return {
        count, averageRating: ratedCount ? Math.round(ratingSum / ratedCount) : null, histogram,
        topTitles: topTitles.filter(includes).map(({ entryId, mediaType, name, rating }) => ({
          entryId, mediaType, name: name ?? "Title unavailable right now", rating,
        })),
        topEpisodes: topEpisodes.filter(includes).map(({
          entryId, tmdbId, tmdbEpisodeId, showName, seasonNumber, episodeNumber, rating,
        }) => ({ entryId, tmdbId, tmdbEpisodeId, showName, seasonNumber, episodeNumber, rating })),
      };
    }

    const statusCounts = { watchlist: 0, watching: 0, watched: 0 };
    for (const row of titleCounts) statusCounts[row.status] += row.count;
    return { statusCounts, episodeRatings, views: { all: view("all"), film: view("film"), tv: view("tv"), anime: view("anime") } };
  }, { readOnlySnapshot: true });
}

/** Pass rows from all views together to share lookups. Results preserve their order and fields. */
export async function getEpisodeNames<Row extends EpisodeLookup>(
  rows: readonly Row[],
): Promise<(Row & { name: string | null; stillUrl: string | null })[]> {
  if (!rows.length) return [];

  const seasonKey = ({ tmdbId, seasonNumber }: EpisodeLookup) => `${tmdbId}:${seasonNumber}`;
  const seasons = new Map<string, Pick<EpisodeLookup, "tmdbId" | "seasonNumber">>();
  for (const row of rows) {
    const { tmdbId, seasonNumber } = row;
    seasons.set(seasonKey(row), { tmdbId, seasonNumber });
    if (seasons.size === 10) break;
  }
  // One cached full-show read per show (debate O4): it also warms the show page.
  const shows = [...new Set([...seasons.values()].map(({ tmdbId }) => tmdbId))];
  const { beforeFetch } = readBudget(await requireUser());
  const catalogues = await withinLibraryBudget(shows, (tmdbId) =>
    getShowEpisodeLists(tmdbId, { cached: true, beforeFetch }).catch(() => []), () => []);
  const byShow = new Map(shows.map((tmdbId, index) => [tmdbId, catalogues[index]]));
  const bySeason = new Map([...seasons].map(([key, { tmdbId, seasonNumber }]) => [
    key, byShow.get(tmdbId)?.find((list) => list.seasonNumber === seasonNumber)?.episodes ?? [],
  ]));
  return rows.map((row) => {
    const episode = bySeason.get(seasonKey(row))?.find(({ id }) => id === row.tmdbEpisodeId);
    return { ...row, name: episode?.name ?? null, stillUrl: episode?.stillUrl ?? null };
  });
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

function showCardExtras(
  item: LibraryEntry & FavouriteFields, progress: string | null,
  topEpisode: { seasonNumber: number | null; episodeNumber: number | null; rating: number | null } | null,
  topSeason: { seasonNumber: number | null; rating: number } | null,
): ShowCardExtra[] {
  if (item.status === "watchlist" || (item.status === "watching" && progress === null)) return [];
  const { favouriteEpisode: episode, favouriteSeason: season } = readFavourites(item);
  let favouriteEpisode: ShowCardExtra | null = null;
  if (episode?.seasonNumber != null && episode.episodeNumber != null) {
    const position = `S${episode.seasonNumber}E${episode.episodeNumber}`;
    favouriteEpisode = { kind: "favourite-episode", label: episode.name ? `${position} · ${episode.name}` : position };
  }
  const favouriteSeason: ShowCardExtra | null = season?.seasonNumber != null
    ? { kind: "favourite-season", seasonNumber: season.seasonNumber } : null;
  const ratedEpisode: ShowCardExtra | null = topEpisode?.seasonNumber != null
    && topEpisode.episodeNumber != null && topEpisode.rating != null
    ? { kind: "top-rated-episode", seasonNumber: topEpisode.seasonNumber,
      episodeNumber: topEpisode.episodeNumber, rating: topEpisode.rating } : null;
  const ratedSeason: ShowCardExtra | null = topSeason?.seasonNumber != null
    ? { kind: "top-rated-season", seasonNumber: topSeason.seasonNumber, rating: topSeason.rating } : null;
  if (item.take) {
    const extra = favouriteEpisode ?? favouriteSeason ?? ratedEpisode ?? ratedSeason;
    return extra ? [extra] : [];
  }
  return [favouriteEpisode ?? ratedEpisode, favouriteSeason ?? (favouriteEpisode ? null : ratedSeason)]
    .filter((extra) => extra !== null);
}

export async function listLibrary(query: LibraryQuery, schedule: Scheduler = after): Promise<LibraryListing> {
  const viewer = await requireUser();
  const userId = viewer.id;
  const budget = readBudget(viewer);
  const db = getDb();
  const owner = eq(entries.userId, userId);
  const missing = (reader: Pick<typeof db, "select">) =>
    reader.select({ mediaType: entries.mediaType, tmdbId: entries.tmdbId })
    .from(entries).leftJoin(titles, titleJoin).where(and(owner, isNull(titles.tmdbId)));

  const read = () => inTransaction(db, async (tx) => {
    const cutoff = titleExpiryCutoff();
    const where = and(owner, libraryFilters(query, cutoff));
    const order = libraryOrder(query.sort, cutoff);
    const ranked = tx.$with("ranked").as(tx.select({
      id: entries.id, rank: sql`row_number() over (order by ${sql.join(order, sql`, `)})`.as("rank"),
    }).from(entries).leftJoin(titles, titleJoin).where(where));
    const summary = tx.$with("summary").as(tx.select({
      total: count().as("total"), hasMissing: sql<boolean>`exists (${missing(tx)})`.as("has_missing"),
    }).from(ranked));
    const lastPage = sql`greatest(1, ceil(${summary.total}::numeric / ${pageSize}))`;
    const beforePage = sql`(least(${query.page}::numeric, ${lastPage}) - 1) * ${pageSize}`;
    const paged = tx.select({ id: ranked.id, rank: ranked.rank }).from(ranked)
      .where(sql`${ranked.rank} > ${beforePage} and ${ranked.rank} <= ${beforePage} + ${pageSize}`).as("paged");
    const usableEntryTick = and(eq(entries.mediaType, "tv"), tickOwner(entries), usableTickCopy(cutoff));
    const latest = tx.select({ seasonNumber: episodeTicks.seasonNumber, episodeNumber: episodeTicks.episodeNumber })
      .from(episodeTicks).where(usableEntryTick)
      .orderBy(desc(episodeTicks.seasonNumber), desc(episodeTicks.episodeNumber)).limit(1).as("latest_tick");
    const topEpisode = tx.select({
      seasonNumber: episodeTicks.seasonNumber, episodeNumber: episodeTicks.episodeNumber, rating: episodeTicks.rating,
    }).from(episodeTicks).where(and(usableEntryTick, isNotNull(episodeTicks.rating)))
      .orderBy(desc(episodeTicks.rating), asc(episodeTicks.seasonNumber), asc(episodeTicks.episodeNumber))
      .limit(1).as("top_rated_episode");
    const topSeason = tx.select({ seasonNumber: seasonRatings.seasonNumber, rating: seasonRatings.rating })
      .from(seasonRatings).where(and(eq(entries.mediaType, "tv"),
        eligibleSeasonRatings(entries.id, entries.userId, cutoff)))
      .orderBy(desc(seasonRatings.rating), asc(seasonRatings.seasonNumber)).limit(1).as("top_rated_season");
    const rows = await tx.with(ranked, summary).select({
      ...libraryColumns, latest: { seasonNumber: latest.seasonNumber, episodeNumber: latest.episodeNumber },
      topEpisode: { seasonNumber: topEpisode.seasonNumber, episodeNumber: topEpisode.episodeNumber, rating: topEpisode.rating },
      topSeason: { seasonNumber: topSeason.seasonNumber, rating: topSeason.rating },
      total: summary.total, hasMissing: summary.hasMissing,
    }).from(summary).leftJoinLateral(paged, sql`true`).leftJoin(entries, eq(entries.id, paged.id))
      .leftJoin(titles, titleJoin).leftJoinLateral(latest, sql`true`)
      .leftJoinLateral(topEpisode, sql`true`).leftJoinLateral(topSeason, sql`true`).orderBy(paged.rank);
    const { total, hasMissing } = rows[0];
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(query.page, pageCount);
    const items = rows.flatMap((row) => {
      if (!row.entry) return [];
      const item = libraryEntry({ entry: row.entry, title: row.title }, cutoff);
      const seasonCount = item.title ? row.title?.seasonCount ?? null : null;
      const progress = item.status === "watching" ? showProgress(row.latest, seasonCount) : null;
      return [{
        ...item, progress,
        progressLabel: readProgressLabel(row.entry, item.title ? row.title?.airingStatus ?? null : null),
        ...(item.mediaType === "tv" ? { showExtras: showCardExtras(item, progress, row.topEpisode, row.topSeason) } : {}),
      }];
    });
    return { hasMissing, listing: { items, total, page, pageCount } };
  }, { readOnlySnapshot: true });

  const first = await read();
  let listing = first.listing;
  let deferMissing = false;
  if (first.hasMissing && budget.beforeFetch) {
    // Reserve on a committed connection before fetching, outside the library fill transaction.
    await fillMissingTitles(await missing(db), db, undefined, budget.beforeFetch);
    ({ listing } = await read());
  } else if (first.hasMissing) {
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
    ({ listing } = await read());
  }
  refreshTitles(userId, schedule, deferMissing, budget.beforeFetch);
  return budget.refusal ? { ...listing, lookupLimit: budget.refusal } : listing;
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
const emptyFavouriteEpisodeCopy = {
  favouriteEpisodeSeason: null, favouriteEpisodeNumber: null, favouriteEpisodeName: null, favouriteEpisodeVerifiedAt: null,
};
const emptyFavouriteSeasonCopy = { favouriteSeasonNumber: null, favouriteSeasonVerifiedAt: null };
const emptyFavouriteEpisode = {
  ...emptyFavouriteEpisodeCopy, favouriteEpisodeTmdbId: null, favouriteEpisodeObservedAt: null, favouriteEpisodeMissing: null,
};
const emptyFavouriteSeason = {
  ...emptyFavouriteSeasonCopy, favouriteSeasonTmdbId: null, favouriteSeasonObservedAt: null, favouriteSeasonMissing: null,
};
type FavouriteFields = Pick<StoredEntry, keyof typeof emptyFavouriteEpisode | keyof typeof emptyFavouriteSeason>;

async function saveEntryFields(
  db: Pick<ReturnType<typeof getDb>, "update">,
  entry: StoredEntry,
  { status, rating, take, ...favourites }: Partial<EditableFields & FavouriteFields>,
  progressChanged: boolean,
  ticksChanged = progressChanged,
) {
  const headerChanged = (rating !== undefined && rating !== entry.rating)
    || (take !== undefined && take !== entry.take);
  if (!progressChanged && !headerChanged && (status === undefined || status === entry.status)) return entry;
  const [saved] = await db.update(entries).set({
    status, rating, take, ...favourites,
    progressRevision: progressChanged ? sql`${entries.progressRevision} + 1` : undefined,
    headerRevision: headerChanged ? sql`${entries.headerRevision} + 1` : undefined,
    sweepNewSeason: ticksChanged || (status !== undefined && status !== "watching") ? null : undefined,
    // Field-only edits leave the entry timestamp alone (AC16).
    updatedAt: status === undefined ? sql`${entries.updatedAt}` : nextEntryTimestamp,
  }).where(eq(entries.id, entry.id)).returning();
  return saved;
}

export { DEMO_ADD_LIMIT };
const demoAddLimitReached = {
  ok: false,
  error: "demo-add-limit",
  message: `The demo includes ${DEMO_ADD_LIMIT} adds, and you've used them all.`,
} as const;
type DemoLookupLimited = {
  ok: false; error: "rate-limited"; status: 429; retryAfter: number; message: string;
};

function demoLookupLimited(retryAfter: number): DemoLookupLimited {
  return { ok: false, error: "rate-limited", status: 429, retryAfter, message: "Too many title lookups, try again later" };
}

class DemoLookupLimitError extends Error {
  constructor(readonly retryAfter: number) {
    super("Demo lookup budget exhausted");
  }
}

async function reserveTitleLookup() {
  const retryAfter = await reserveDemoLookup().catch(() => 60);
  if (retryAfter > 0) throw new DemoLookupLimitError(retryAfter);
}

function readBudget(owner: EntryOwner) {
  let refusal: DemoLookupLimited | undefined;
  async function reserve() {
    try {
      await reserveTitleLookup();
    } catch (error) {
      if (!(error instanceof DemoLookupLimitError)) throw error;
      refusal = demoLookupLimited(error.retryAfter);
      throw new TmdbError("unavailable");
    }
  }
  return { beforeFetch: owner.demoExpiresAt ? reserve : undefined, get refusal() { return refusal; } };
}

async function readDemoAdds(db: Pick<ReturnType<typeof getDb>, "select">, userId: string) {
  const [usage] = await db.select({ count: demoAddCount.count }).from(demoAddCount).where(eq(demoAddCount.userId, userId));
  return usage?.count ?? 0;
}

/** The signed-in demo's deadline (ms) and adds left, for its banner; null for a real account. Read-only. */
export const getDemoStatus = cache(async () => {
  const user = (await getSession())?.user;
  if (!user?.demoExpiresAt) return null;
  const used = await readDemoAdds(getDb(), user.id);
  return { endsAt: new Date(user.demoExpiresAt).getTime(), addsLeft: Math.max(0, DEMO_ADD_LIMIT - used) };
});

export async function addEntry(input: unknown): Promise<EntryResult | typeof demoAddLimitReached | DemoLookupLimited> {
  const owner = await requireUser();
  const userId = owner.id;
  const parsed = addEntryInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid-input" };

  const { mediaType, tmdbId } = parsed.data;
  const db = getDb();
  const match = and(eq(entries.userId, userId), titleMatch(mediaType, tmdbId));
  const [existing] = await db.select().from(entries).where(match);
  if (existing) return { ok: true, entry: existing };
  if (owner.demoExpiresAt) {
    const used = await readDemoAdds(db, userId).catch(() => null);
    if (used === null) return demoLookupLimited(60);
    if (used >= DEMO_ADD_LIMIT) return demoAddLimitReached;
  } else {
    try {
      await enforceAccountLimit(userId, "add", db);
    } catch (error) {
      if (error instanceof RateLimitError) return demoLookupLimited(error.retryAfterSeconds);
      if (error instanceof RateLimitUnavailableError) return demoLookupLimited(60);
      throw error;
    }
  }

  const beforeFetch = owner.demoExpiresAt ? reserveTitleLookup : undefined;
  let checkedTitle;
  let copies: TickCopy[] = [];
  try {
    // Adds always verify the title live. Reserve separately for each missing episode batch.
    if (beforeFetch) await beforeFetch();
    checkedTitle = await checkTitle(mediaType, tmdbId);
    if (mediaType === "tv" && parsed.data.status === "watched") {
      copies = airedTicks(await getShowEpisodeLists(tmdbId, { beforeFetch }));
    }
  } catch (error) {
    if (error instanceof DemoLookupLimitError) return demoLookupLimited(error.retryAfter);
    if (error instanceof TmdbError) {
      return { ok: false, error: !checkedTitle && error.code === "not-found" ? "title-not-found" : "title-unavailable" };
    }
    throw error;
  }

  return inEntryTransaction(db, owner, async (tx) => {
    if (owner.demoExpiresAt) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`demo-add:${userId}`}, 0))`);
      const [existing] = await tx.select().from(entries).where(match);
      if (existing) return { ok: true, entry: existing };
      if (await readDemoAdds(tx, userId) >= DEMO_ADD_LIMIT) return demoAddLimitReached;
    }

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
        if (owner.demoExpiresAt) {
          await tx.insert(demoAddCount).values({ userId, count: 1 }).onConflictDoUpdate({
            target: demoAddCount.userId,
            set: { count: sql`${demoAddCount.count} + 1` },
          });
        }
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
  const owner = await requireUser();
  const parsed = updateEntryInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid-input" };

  return saveEntryChanges(owner, parsed.data, false);
}

export async function saveEntryField(id: unknown, field: unknown, value: unknown): Promise<SaveEntryFieldResult> {
  const owner = await requireUser();
  const parsed = saveEntryFieldInput.safeParse({ id, field, value });
  if (!parsed.success) return { ok: false, error: "invalid-input" };

  const change = parsed.data;
  const match = ownedEntry(owner.id, change.id);
  return inEntryTransaction(getDb(), owner, async (tx) => {
    const [entry] = await tx.select().from(entries).where(match).for("update");
    if (!entry) return { ok: false, error: "entry-not-found" };
    if (entry.status === "watchlist") return { ok: false, error: "on-watchlist" };
    const fields = change.field === "rating" ? { rating: change.value } : { take: change.value };
    return { ok: true, entry: await saveEntryFields(tx, entry, fields, false) };
  });
}

export async function setShowStatus(id: string, status: Entry["status"], progressRevision?: number, headerRevision?: number): Promise<StatusResult> {
  const owner = await requireUser();
  const parsed = showStatusInput.safeParse({ id, status, progressRevision, headerRevision });
  if (!parsed.success) return { ok: false, error: "invalid-input" };
  return saveEntryChanges(owner, parsed.data);
}

export async function saveShowEdits(input: unknown): Promise<UpdateEntryResult> {
  const owner = await requireUser();
  const parsed = saveShowEditsInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid-input" };
  return saveEntryChanges(owner, parsed.data);
}

async function saveEntryChanges(
  owner: EntryOwner,
  { id, status, progressRevision, headerRevision, rating, take }: Partial<EditableFields> & { id: string; progressRevision?: number; headerRevision?: number },
  showOnly = true,
): Promise<StatusResult> {
  const db = getDb();
  const userId = owner.id;
  const match = showOnly ? ownedShow(userId, id) : ownedEntry(userId, id)!;
  const beforeFetch = owner.demoExpiresAt ? reserveTitleLookup : undefined;
  const needsWatchedEpisodes = (entry: Entry) =>
    entry.mediaType === "tv" && status === "watched" && entry.status !== "watched";
  let candidate: StoredEntry | undefined;
  if (status === "watched") {
    [candidate] = await db.select().from(entries).where(match);
    if (!candidate) return { ok: false, error: "entry-not-found" };
    if (!needsWatchedEpisodes(candidate)) candidate = undefined;
  }

  for (;;) {
    let lists;
    try {
      lists = candidate && await availableFromTmdb(getShowEpisodeLists(candidate.tmdbId, { beforeFetch }));
    } catch (error) {
      if (error instanceof DemoLookupLimitError) return demoLookupLimited(error.retryAfter);
      throw error;
    }
    const result = await inEntryTransaction<StatusResult | { retry: StoredEntry }>(db, owner, async (tx) => {
      const [entry] = await tx.select().from(entries).where(match).for("update");
      if (!entry) return { ok: false, error: "entry-not-found" };
      if (status === undefined && entry.status === "watchlist") return { ok: false, error: "on-watchlist" };

      let changed = false;
      let coverage: TickObservation[] = [];
      if (needsWatchedEpisodes(entry)) {
        // Another tab can leave Watched after the first read. Release the lock before fetching.
        if (lists === null) return { ok: false, error: "title-unavailable" };
        if (!lists) return { retry: entry };
        await correctShowCopies(tx, match, lists);
        const copies = airedTicks(lists);
        changed = await insertTicks(tx, entry, copies);
        coverage = coveredEpisodes((await readShowTicks(tx, entry, titleExpiryCutoff())).coverage, copies.map(copy => copy.tmdbEpisodeId));
      } else if (entry.mediaType === "tv" && status === "watching" && entry.status !== "watching") {
        if (!lists && await tx.$count(episodeTicks, eq(episodeTicks.entryId, id))) {
          return lists === null ? { ok: false, error: "title-unavailable" } : { retry: entry };
        }
        if (lists && allAiredEpisodesTicked(airedTicks(lists), await tickedEpisodeIds(tx, id))) return { ok: false, error: "caught-up" };
      } else if (status === "watchlist") {
        const tickMatch = eq(episodeTicks.entryId, id);
        const ratingMatch = eq(seasonRatings.entryId, id);
        const [counts] = await tx.select({
          tickCount: tx.$count(episodeTicks, tickMatch),
          seasonRatingCount: tx.$count(seasonRatings, ratingMatch),
          episodeRatingCount: tx.$count(episodeTicks, and(tickMatch, isNotNull(episodeTicks.rating))),
        }).from(entries).where(match);
        const clearsFavourites = entry.favouriteEpisodeTmdbId !== null || entry.favouriteSeasonTmdbId !== null;
        changed = counts.tickCount > 0 || counts.seasonRatingCount > 0 || clearsFavourites;
        const clearsRating = entry.rating !== null;
        const clearsTake = Boolean(entry.take);
        const requiresConfirm = changed || clearsRating || clearsTake;
        const matches = entry.progressRevision === progressRevision && entry.headerRevision === headerRevision;
        const stale = (progressRevision !== undefined && entry.progressRevision !== progressRevision)
          || (headerRevision !== undefined && entry.headerRevision !== headerRevision);
        if ((requiresConfirm && !matches) || (stale && entry.status !== "watchlist")) {
          return {
            ok: false, error: "confirm-needed", ...counts,
            ...(clearsRating ? { clearsRating: true } : {}), ...(clearsTake ? { clearsTake: true } : {}),
            ...(clearsFavourites ? { clearsFavourites: true } : {}),
            progressRevision: entry.progressRevision, headerRevision: entry.headerRevision,
          };
        }
        if (changed) {
          await tx.delete(episodeTicks).where(tickMatch);
          await tx.delete(seasonRatings).where(ratingMatch);
        }
      }
      const fields = status === "watchlist"
        ? { status, rating: null, take: null, ...emptyFavouriteEpisode, ...emptyFavouriteSeason }
        : { status, rating, take };
      return { ok: true, entry: await saveEntryFields(tx, entry, fields, changed), coverage };
    });

    if (!("retry" in result)) return result;
    candidate = result.retry;
  }
}

type TickSnapshot =
  | { range: Awaited<ReturnType<typeof getShowEpisodeRange>>; throughSeason: number }
  | { fresh: Awaited<ReturnType<typeof getShowSeasonSummary>>["fresh"] };

type ProgressChange =
  | {
    kind: "tick"; copies: TickCopy[]; observed: SeasonEpisodes[]; snapshot: TickSnapshot;
    episodeRating?: { tmdbEpisodeId: number; value: number | null };
  }
  | {
    kind: "untick"; tmdbEpisodeIds: number[]; episodeLabel?: string;
    anchor: Omit<UntickConfirmation, "progressRevision" | "tickIds">; confirmation?: UntickConfirmation;
  }
  | { kind: "rate-season"; season: SeasonEpisodes; rating: number | null }
  | { kind: "favourite-episode"; episode: SeasonEpisodes["episodes"][number]; fetchedAt: Date }
  | { kind: "favourite-season"; season: SeasonEpisodes; progressRevision?: number };

async function resolveProgressChange(
  tmdbId: number, { operation, input }: ShowProgressInput, beforeFetch?: typeof reserveTitleLookup,
): Promise<ProgressChange | null> {
  const { seasonNumber } = input;
  if (operation === "untick-from") {
    const seasons = await getShowEpisodeLists(tmdbId, { fromSeason: seasonNumber, beforeFetch });
    const episodes = seasons.flatMap((season) => season.episodes);
    const index = episodes.findIndex((episode) =>
      episode.seasonNumber === seasonNumber && episode.id === input.tmdbEpisodeId);
    const { confirmation, ...anchor } = input;
    return index < 0 ? null : {
      kind: "untick", tmdbEpisodeIds: episodes.slice(index).map(({ id }) => id),
      anchor: { operation, ...anchor }, confirmation,
    };
  }

  const membership = await getShowSeasonMembership(tmdbId, beforeFetch);
  const summary = membership.seasons.find((season) => season.seasonNumber === seasonNumber);
  if (!summary || ("tmdbSeasonId" in input && summary.id !== input.tmdbSeasonId)) return null;
  const throughSeason = operation === "tick-up-to" || operation === "tick-up-to-season";
  const range = throughSeason && !beforeFetch
    ? await getShowEpisodeRange(tmdbId, seasonNumber, membership.fresh) : null;
  const seasons = range?.lists ?? (throughSeason
    ? await getShowEpisodeLists(tmdbId, { throughSeason: seasonNumber, beforeFetch })
    : [await getSeasonEpisodes(tmdbId, summary, beforeFetch)]);
  const snapshot = range ? { range, throughSeason: seasonNumber } : { fresh: membership.fresh };
  const season = seasons.find((season) => season.seasonNumber === seasonNumber);
  if (!season) return null;

  if (operation === "untick") {
    const episode = season.episodes.find(({ id }) => id === input.tmdbEpisodeId);
    const { confirmation, ...anchor } = input;
    return episode ? {
      kind: "untick", tmdbEpisodeIds: [episode.id], episodeLabel: `S${seasonNumber}E${episode.episodeNumber}`,
      anchor: { operation, ...anchor }, confirmation,
    } : null;
  }

  const copies = airedTicks(seasons);
  if ("tmdbSeasonId" in input) {
    if (season.id !== input.tmdbSeasonId) return null;
    if (operation === "rate-season") return copies.length ? { kind: "rate-season", season, rating: input.rating } : null;
    if (operation === "favourite-season") {
      return copies.length ? { kind: "favourite-season", season, progressRevision: input.progressRevision } : null;
    }
    return { kind: "tick", copies, observed: seasons, snapshot };
  }

  const index = copies.findIndex((episode) =>
    episode.seasonNumber === seasonNumber && episode.tmdbEpisodeId === input.tmdbEpisodeId);
  if (index < 0) return null;
  if (operation === "favourite-episode") {
    const episode = season.episodes.find(({ id }) => id === input.tmdbEpisodeId);
    return episode ? { kind: "favourite-episode", episode, fetchedAt: season.fetchedAt } : null;
  }
  if (operation === "rate-episode") {
    return {
      kind: "tick", copies: input.rating === null ? [] : [copies[index]], observed: seasons, snapshot,
      episodeRating: { tmdbEpisodeId: input.tmdbEpisodeId, value: input.rating },
    };
  }
  return operation === "tick-up-to"
    ? { kind: "tick", copies: copies.slice(0, index + 1), observed: seasons, snapshot }
    : { kind: "tick", copies: [copies[index]], observed: seasons, snapshot };
}

type ProgressResult = UntickResult | UntickFromHereResult | RateSeasonResult | FavouriteResult;
function changeShowProgress(operation: "untick-from", input: unknown): Promise<UntickFromHereResult>;
function changeShowProgress(operation: "untick", input: unknown): Promise<UntickResult>;
function changeShowProgress(operation: "rate-season", input: unknown): Promise<RateSeasonResult>;
function changeShowProgress(operation: "favourite-episode" | "favourite-season", input: unknown): Promise<FavouriteResult>;
function changeShowProgress(operation: "tick" | "tick-up-to" | "tick-up-to-season" | "mark-season" | "rate-episode", input: unknown): Promise<ProgressWriteResult>;
async function changeShowProgress(operation: ShowProgressInput["operation"], input: unknown): Promise<ProgressResult> {
  try {
    return await performShowProgress(operation, input);
  } catch (error) {
    if (error instanceof DemoLookupLimitError) return demoLookupLimited(error.retryAfter);
    throw error;
  }
}

async function performShowProgress(operation: ShowProgressInput["operation"], input: unknown): Promise<ProgressResult> {
  const owner = await requireUser();
  const beforeFetch = owner.demoExpiresAt ? reserveTitleLookup : undefined;
  const userId = owner.id;
  const parsed = showProgressInput.safeParse({ operation, input });
  if (!parsed.success) return { ok: false, error: "invalid-input" };

  const { id } = parsed.data.input;
  const db = getDb();
  const match = ownedShow(userId, id);
  const [candidate] = await db.select().from(entries).where(match);
  if (!candidate) return { ok: false, error: "entry-not-found" };
  if (candidate.status === "watchlist"
    && (operation === "rate-episode" || operation === "favourite-episode" || operation === "favourite-season")) {
    return { ok: false, error: "invalid-input" };
  }

  let change;
  try {
    change = await resolveProgressChange(candidate.tmdbId, parsed.data, beforeFetch);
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
      const catalogue = await availableFromTmdb(getShowEpisodeLists(candidate.tmdbId, { cached: true, beforeFetch }));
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
          const fresh = await availableFromTmdb(getShowEpisodeLists(candidate.tmdbId, { beforeFetch }));
          refreshed = true;
          if (fresh) allAired = airedTicks(fresh);
        } else {
          allAired = airedTicks([...bySeason.values()]);
        }
      }
    }
  }

  const save = () => inEntryTransaction<ProgressResult | null>(db, owner, async (tx) => {
    const [entry] = await tx.select().from(entries).where(match).for("update");
    if (!entry || entry.tmdbId !== candidate.tmdbId) return { ok: false, error: "entry-not-found" };

    if (change.kind === "favourite-episode" || change.kind === "favourite-season") {
      if (entry.status === "watchlist") return { ok: false, error: "invalid-input" };
      let fields: Partial<FavouriteFields>;
      if (change.kind === "favourite-episode") {
        const { episode, fetchedAt } = change;
        fields = entry.favouriteEpisodeTmdbId === episode.id ? emptyFavouriteEpisode : {
          ...emptyFavouriteEpisode, favouriteEpisodeTmdbId: episode.id, favouriteEpisodeSeason: episode.seasonNumber,
          favouriteEpisodeNumber: episode.episodeNumber, favouriteEpisodeName: episode.name || null,
          favouriteEpisodeVerifiedAt: fetchedAt, favouriteEpisodeObservedAt: fetchedAt,
        };
      } else {
        const { season, progressRevision } = change;
        if (progressRevision !== undefined && progressRevision !== entry.progressRevision) {
          return { ok: false, error: "stale-progress" };
        }
        fields = entry.favouriteSeasonTmdbId === season.id ? emptyFavouriteSeason : {
          ...emptyFavouriteSeason, favouriteSeasonTmdbId: season.id, favouriteSeasonNumber: season.seasonNumber,
          favouriteSeasonVerifiedAt: season.fetchedAt, favouriteSeasonObservedAt: season.fetchedAt,
        };
      }
      return { ok: true, entry: await saveEntryFields(tx, entry, fields, true, false) };
    }

    let ticksChanged = false;
    let ratingChanged = false;
    let tiedSeasons: SeasonTie["seasons"] | undefined;
    let status = entry.status;
    let deletedTmdbEpisodeIds: number[] | undefined;
    let coverage: TickObservation[] = [];
    if (change.kind === "tick") {
      const { episodeRating } = change;
      if (episodeRating && status === "watchlist") return { ok: false, error: "invalid-input" };
      let complete = allAired;
      if (complete) {
        const [title] = await tx.select().from(titles).where(and(eq(titles.mediaType, "tv"), eq(titles.tmdbId, entry.tmdbId)));
        if (title && catalogueLagsTitle(complete, title)) {
          // Real accounts refresh outside the row lock; demos keep the cached validation
          // and avoid inferring Watched from a catalogue known to lag the title.
          if (!refreshed && !beforeFetch) return null;
          complete = undefined;
        }
      }
      if (episodeRating && episodeRating.value !== null) {
        await correctShowCopies(tx, match, change.observed, undefined, {
          tmdbEpisodeId: episodeRating.tmdbEpisodeId, cutoff: titleExpiryCutoff(),
        });
      } else if (operation !== "tick" && !episodeRating) {
        await correctShowCopies(tx, match, change.observed);
      }
      ticksChanged = await insertTicks(tx, entry, change.copies);
      if (ticksChanged) {
        if (complete) status = allAiredEpisodesTicked(complete, await tickedEpisodeIds(tx, id)) ? "watched" : "watching";
        else if (status === "watchlist") status = "watching";
      }
      if (episodeRating) {
        const { tmdbEpisodeId, value } = episodeRating;
        const rated = await tx.update(episodeTicks).set({ rating: value }).where(and(
          eq(episodeTicks.entryId, id), eq(episodeTicks.tmdbEpisodeId, tmdbEpisodeId),
          sql`${episodeTicks.rating} IS DISTINCT FROM ${value}`,
        )).returning({ id: episodeTicks.id });
        ratingChanged = rated.length > 0;
      }
      if (change.copies.length) coverage = coveredEpisodes((await readShowTicks(tx, entry, titleExpiryCutoff())).coverage, change.copies.map(copy => copy.tmdbEpisodeId));
    } else if (change.kind === "untick") {
      const tickMatch = and(
        eq(episodeTicks.entryId, id),
        sql`${episodeTicks.tmdbEpisodeId} IN (
          SELECT value::integer FROM jsonb_array_elements_text(${JSON.stringify(change.tmdbEpisodeIds)}::jsonb)
        )`,
      );
      const targeted = await tx.select({ id: episodeTicks.id, rating: episodeTicks.rating }).from(episodeTicks).where(tickMatch);
      const rated = targeted.flatMap(({ rating }) => rating === null ? [] : [rating]);
      const { anchor, confirmation } = change;
      const { progressRevision } = entry;
      const tickIds = targeted.map(({ id }) => id).sort();
      const matches = confirmation && confirmation.id === id && confirmation.operation === anchor.operation
        && confirmation.seasonNumber === anchor.seasonNumber && confirmation.tmdbEpisodeId === anchor.tmdbEpisodeId
        && confirmation.tickIds.length === tickIds.length
        && [...confirmation.tickIds].sort().every((tickId, index) => tickId === tickIds[index]);
      if (rated.length && (!matches || confirmation.progressRevision !== progressRevision)) {
        const prompt = { ok: false, error: "confirm-needed", confirmation: { ...anchor, progressRevision, tickIds } } as const;
        return change.episodeLabel
          ? { ...prompt, episodeLabel: change.episodeLabel, rating: rated[0] }
          : { ...prompt, episodeRatingCount: rated.length };
      }
      if (confirmation && !matches) return { ok: false, error: "stale-progress" };
      const removed = await tx.delete(episodeTicks).where(tickMatch).returning({ id: episodeTicks.tmdbEpisodeId });
      if (operation === "untick-from") deletedTmdbEpisodeIds = removed.map(({ id }) => id);
      coverage = coveredEpisodes(new Map(), change.tmdbEpisodeIds);
      ticksChanged = removed.length > 0;
      if (ticksChanged && status === "watched") status = "watching";
    } else {
      if (status === "watchlist") return { ok: false, error: "invalid-input" };
      const { season, rating } = change;
      await correctShowCopies(tx, match, [season]);
      if (rating === null) {
        const removed = await tx.delete(seasonRatings).where(and(
          eq(seasonRatings.entryId, id), eq(seasonRatings.tmdbSeasonId, season.id),
        )).returning({ id: seasonRatings.id });
        ratingChanged = removed.length > 0;
      } else {
        const values = { seasonNumber: season.seasonNumber, verifiedAt: season.fetchedAt, rating };
        const rated = await tx.insert(seasonRatings).values({ entryId: id, userId, tmdbSeasonId: season.id, ...values })
          .onConflictDoUpdate({
            target: [seasonRatings.entryId, seasonRatings.tmdbSeasonId],
            set: { rating },
            setWhere: ne(seasonRatings.rating, rating),
          }).returning({ id: seasonRatings.id });
        ratingChanged = rated.length > 0;
        if (ratingChanged && entry.favouriteSeasonTmdbId === null) {
          const top = await tx.select({
            seasonNumber: sql<number>`${seasonRatings.seasonNumber}`,
            tmdbSeasonId: seasonRatings.tmdbSeasonId, rating: seasonRatings.rating,
          }).from(seasonRatings).where(eligibleSeasonRatings(id, userId, titleExpiryCutoff()))
            .orderBy(desc(seasonRatings.rating), asc(seasonRatings.seasonNumber), asc(seasonRatings.tmdbSeasonId));
          const tied = top.filter((row) => row.rating === rating);
          if (top[0]?.rating === rating && tied.length > 1 && tied.some(({ tmdbSeasonId }) => tmdbSeasonId === season.id)) {
            tiedSeasons = tied.map(({ seasonNumber, tmdbSeasonId }) => ({ seasonNumber, tmdbSeasonId }));
          }
        }
      }
    }
    const saved = await saveEntryFields(tx, entry, { status }, ticksChanged || ratingChanged, ticksChanged);
    if (deletedTmdbEpisodeIds) return { ok: true, entry: saved, deletedTmdbEpisodeIds, coverage };
    if (change.kind === "rate-season") {
      const [rating] = await tx.select().from(seasonRatings).where(and(eq(seasonRatings.entryId, id), eq(seasonRatings.userId, userId), eq(seasonRatings.tmdbSeasonId, change.season.id)));
      return { ok: true, entry: saved, seasonRating: readSeasonRating(change.season.id, rating, titleExpiryCutoff(), await lockedObservedAt(tx)),
        ...(tiedSeasons ? { seasonTie: { seasons: tiedSeasons, progressRevision: saved.progressRevision } } : {}) };
    }
    return { ok: true, entry: saved, coverage };
  });

  for (;;) {
    const result = await save();
    if (result) return result;
    const fresh = await availableFromTmdb(getShowEpisodeLists(candidate.tmdbId, { beforeFetch }));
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

export function rateEpisode(input: unknown) {
  return changeShowProgress("rate-episode", input);
}

export function setFavouriteEpisode(input: unknown) {
  return changeShowProgress("favourite-episode", input);
}

export function setFavouriteSeason(input: unknown) {
  return changeShowProgress("favourite-season", input);
}

export async function deleteEntry(input: unknown): Promise<EntryResult> {
  const owner = await requireUser();
  const parsed = entryKey.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid-input" };

  const db = getDb();
  const remove = (tx: Pick<typeof db, "delete">) => tx.delete(entries).where(ownedEntry(owner.id, parsed.data.id)).returning();
  const [entry] = await (owner.demoExpiresAt ? inEntryTransaction(db, owner, remove) : remove(db));
  return entry ? { ok: true, entry } : { ok: false, error: "entry-not-found" };
}

const ACCOUNT_LIMIT = 30;
const ACCOUNT_WINDOW_MS = 60_000;

async function enforceAccountLimit(userId: string, operation: "search" | "add", db = getDb()) {
  const bucket = await countAccountOperation(userId, operation, ACCOUNT_WINDOW_MS, db).catch((error: unknown) => {
    throw new RateLimitUnavailableError(error);
  });

  if (bucket.count > ACCOUNT_LIMIT) {
    const remainingMs = bucket.windowStart + ACCOUNT_WINDOW_MS - Date.now();
    throw new RateLimitError(Math.max(1, Math.ceil(remainingMs / 1000)));
  }
}

export async function searchEntries(query: string | null): Promise<SearchResult[] | null> {
  const owner = await requireUser().catch((error: unknown) => {
    if (error instanceof UnauthorizedError) throw error;
    throw new RateLimitUnavailableError(error);
  });
  const parsed = searchQuery.safeParse(query);
  if (!parsed.success) return null;

  await enforceAccountLimit(owner.id, "search");
  if (owner.demoExpiresAt) {
    const retryAfter = await reserveDemoSearch().catch((error: unknown) => {
      throw new RateLimitUnavailableError(error);
    });
    if (retryAfter > 0) throw new RateLimitError(retryAfter);
  }
  const titles = await searchTitles(parsed.data, readBudget(owner).beforeFetch);
  if (titles.length === 0) return [];

  const logged = await getDb().select({ id: entries.id, mediaType: entries.mediaType, tmdbId: entries.tmdbId })
    .from(entries)
    .where(and(eq(entries.userId, owner.id), or(...titles.map(({ mediaType, id }) => titleMatch(mediaType, id)))));
  return titles.map((title) => {
    const match = logged.find(({ mediaType, tmdbId }) => mediaType === title.mediaType && tmdbId === title.id);
    return { ...title, logged: Boolean(match), entryId: match?.id ?? null };
  });
}
