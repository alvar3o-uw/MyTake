import "server-only";

import { getCache } from "@vercel/functions";
import { cacheLife, cacheTag, revalidateTag } from "next/cache.js";
import { requestTmdb, TmdbError } from "./request.ts";

export class LookupRefused extends TmdbError {
  constructor() {
    super("unavailable");
  }
}

export { TmdbError } from "./request.ts";
export type MediaType = "movie" | "tv";
export type CatalogTitle = {
  mediaType: MediaType;
  id: number;
  name: string;
  isRomaji: boolean;
  year: number | null;
  medium: "Film" | "TV" | "Anime";
  posterUrl: string | null;
  stillUrl: string | null;
};

const imageBase = "https://image.tmdb.org/t/p";
const imagePath = /^\/[\w.-]+\.(?:jpe?g|png|webp)$/i;
const tmdbCacheTag = "mytake-tmdb";
const catalogCacheLife = { revalidate: 86400, expire: 2592000 };

export async function expireTmdbCache() {
  await getCache().expireTag(tmdbCacheTag);
  revalidateTag(tmdbCacheTag, { expire: 0 });
}

function requireTmdbAccess() {
  if (!process.env.TMDB_READ_ACCESS_TOKEN) throw new TmdbError("unavailable");
}

function imageUrl(path: string | null, size: "w300" | "w500" | "w1280") {
  return path ? `${imageBase}/${size}${path}` : null;
}

export function posterUrl(path: string | null) {
  return imageUrl(path, "w500");
}

const titleKeys = {
  movie: { name: "title", original: "original_title", date: "release_date", alternatives: "titles" },
  tv: { name: "name", original: "original_name", date: "first_air_date", alternatives: "results" },
} as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function object(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw new TmdbError("unavailable");
  return value;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new TmdbError("unavailable");
  return value;
}

function string(value: unknown): string {
  if (typeof value !== "string") throw new TmdbError("unavailable");
  return value;
}

function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function tmdbInteger(value: unknown, minimum = 1): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > 2_147_483_647) {
    throw new TmdbError("unavailable");
  }
  return value;
}

function calendarDate(value: unknown) {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

function airDate(value: unknown) {
  const date = string(value ?? "");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new TmdbError("unavailable");
  return calendarDate(date);
}

function titleFields(mediaType: MediaType, row: Record<string, unknown>) {
  const { id } = row;
  const keys = titleKeys[mediaType];
  const original = string(row[keys.original]).trim();
  const language = string(row.original_language);
  const date = airDate(row[keys.date]);
  const poster = string(row.poster_path ?? "");
  const backdrop = string(row.backdrop_path ?? "");
  if (!positiveId(id) || !original) {
    throw new TmdbError("unavailable");
  }
  if ([poster, backdrop].some(path => path && !imagePath.test(path))) {
    throw new TmdbError("unavailable");
  }

  return {
    mediaType,
    id,
    original,
    language,
    year: date ? Number(date.slice(0, 4)) : null,
    posterPath: poster || null,
    stillUrl: imageUrl(backdrop, "w1280"),
  };
}

function catalogTitle(
  { original, language, posterPath, ...title }: ReturnType<typeof titleFields>,
  animation: boolean,
  countries: string[],
  name: string,
  isRomaji = false,
): CatalogTitle {
  const display = name || original;
  if (display.includes("\0")) throw new TmdbError("unavailable");
  const medium = animation && (countries.includes("JP") || language === "ja")
    ? "Anime"
    : title.mediaType === "movie" ? "Film" : "TV";
  return { ...title, medium, name: display, isRomaji, posterUrl: posterUrl(posterPath) };
}

function displayName({ mediaType, language, original }: ReturnType<typeof titleFields>, row: Record<string, unknown>) {
  const keys = titleKeys[mediaType];
  const translations = list(object(row.translations).translations).map(object);
  const alternatives = list(object(row.alternative_titles)[keys.alternatives]);
  const us = translations.find(entry => entry.iso_639_1 === "en" && entry.iso_3166_1 === "US");
  const english = us ? string(object(us.data)[keys.name] ?? "").trim() : "";
  if (english || language === "en") return { name: english || original, isRomaji: false };

  for (const entry of alternatives) {
    if (!isObject(entry) || typeof entry.type !== "string" || typeof entry.title !== "string") continue;
    const name = entry.title.trim();
    if (name && /^(?:r[oō]maji|(?:hepburn )?romanization)$/i.test(entry.type.trim())) {
      return { name, isRomaji: true };
    }
  }
  return { name: "", isRomaji: false };
}

function summarizeSeasons(seasons: unknown[]) {
  const today = new Date().toISOString().slice(0, 10);
  let lastAiredSeason: number | null = null;
  let seasonCount = 0;
  for (const season of seasons) {
    if (!isObject(season) || !positiveId(season.season_number)) continue;
    seasonCount++;
    const { air_date, episode_count, season_number } = season;
    const date = calendarDate(air_date);
    if (positiveId(episode_count) && date && date <= today && season_number > (lastAiredSeason ?? 0)) lastAiredSeason = season_number;
  }
  if (seasonCount > 32_767 || (lastAiredSeason ?? 0) > 32_767) return {};
  return { lastAiredSeason, seasonCount };
}

function regularEpisodeToAir(value: unknown) {
  if (!isObject(value)) return null;
  const { season_number, episode_number, air_date } = value;
  if (!positiveId(season_number) || !positiveId(episode_number)
    || season_number > 2_147_483_647 || episode_number > 2_147_483_647) return null;

  return { seasonNumber: season_number, episodeNumber: episode_number, airDate: calendarDate(air_date) };
}

function summarizeAiring(row: Record<string, unknown>) {
  const { last_episode_to_air, next_episode_to_air, status, in_production } = row;
  return {
    lastEpisodeToAir: regularEpisodeToAir(last_episode_to_air),
    nextEpisodeToAir: regularEpisodeToAir(next_episode_to_air),
    airingStatus: typeof status === "string" && !status.includes("\0") ? status.trim() || null : null,
    inProduction: typeof in_production === "boolean" ? in_production : null,
  };
}

async function fetchTitle(
  mediaType: MediaType, id: number, priority: "library" | "interactive",
  signal?: AbortSignal, beforeFetch?: BeforeFetch,
) {
  if ((mediaType !== "movie" && mediaType !== "tv") || !positiveId(id)) throw new TmdbError("not-found");
  const fetchedAt = new Date();
  const row = object(await requestTmdb({
    path: `/3/${mediaType}/${id}`,
    params: { append_to_response: "translations,alternative_titles" },
    title: true, beforeFetch,
  }, priority, signal));
  const fields = titleFields(mediaType, row);
  if (fields.id !== id) throw new TmdbError("unavailable");
  const genreIds = list(row.genres).map(genre => object(genre).id);
  if (!genreIds.every(positiveId)) throw new TmdbError("unavailable");
  const countries = list(row.origin_country).map(string);
  const { name, isRomaji } = displayName(fields, row);
  const seasonRows = mediaType === "tv" && Array.isArray(row.seasons) ? row.seasons : undefined;
  const summary = {
    ...(seasonRows ? summarizeSeasons(seasonRows) : {}),
    ...(mediaType === "tv" ? summarizeAiring(row) : {}),
  };
  return {
    title: catalogTitle(fields, genreIds.includes(16), countries, name, isRomaji),
    posterPath: fields.posterPath, summary, seasonRows, fetchedAt,
  };
}

// Include priority in the cache key so search never joins a queued library lookup.
async function cachedTitle(mediaType: MediaType, id: number, priority: "library" | "interactive") {
  "use cache: remote";
  cacheLife(catalogCacheLife);
  cacheTag(tmdbCacheTag);
  const { title } = await fetchTitle(mediaType, id, priority);
  return title;
}

function restoreTmdbError(error: unknown): never {
  // React can serialize errors crossing the cache boundary with only their digest.
  if (error instanceof Error && "digest" in error) {
    if (error.digest === "MYTAKE_TMDB_not-found") throw new TmdbError("not-found");
    if (error.digest === "MYTAKE_TMDB_unavailable") throw new TmdbError("unavailable");
  }
  throw error;
}

async function getCachedTitle(mediaType: MediaType, id: number, priority: "library" | "interactive") {
  requireTmdbAccess();
  return cachedTitle(mediaType, id, priority).catch(restoreTmdbError);
}

export function getTitleDetails(mediaType: MediaType, id: number) {
  return getCachedTitle(mediaType, id, "library");
}

export async function checkTitle(mediaType: MediaType, id: number, signal?: AbortSignal, beforeFetch?: BeforeFetch) {
  const { title, posterPath, summary, seasonRows, fetchedAt } = await fetchTitle(
    mediaType, id, signal ? "library" : "interactive", signal, beforeFetch,
  );
  // An interactive add supplies membership before that entry has ever been opened.
  if (!signal && seasonRows) {
    try {
      await rememberShowSeasons(id, showSeasons(seasonRows), fetchedAt);
    } catch (error) {
      if (!(error instanceof TmdbError)) throw error;
    }
  }
  return { ...title, posterPath, ...summary };
}

export function fetchTitleForRefresh(mediaType: MediaType, id: number, signal: AbortSignal, beforeFetch?: BeforeFetch) {
  return fetchTitle(mediaType, id, "library", signal, beforeFetch);
}

function showSeasons(rows: unknown) {
  const seasons = list(rows).map((value) => {
    const season = object(value);
    return {
      id: tmdbInteger(season.id),
      seasonNumber: tmdbInteger(season.season_number, 0),
      name: string(season.name ?? ""),
      episodeCount: tmdbInteger(season.episode_count, 0),
      airDate: airDate(season.air_date),
    };
  });
  if (new Set(seasons.map((season) => season.seasonNumber)).size !== seasons.length) {
    throw new TmdbError("unavailable");
  }
  return seasons.sort((a, b) => a.seasonNumber - b.seasonNumber);
}

export type ShowSeason = ReturnType<typeof showSeasons>[number];
type SeasonMembership = Pick<ShowSeason, "id" | "seasonNumber" | "episodeCount">;

function showMembershipKey(tmdbId: number) {
  return `mytake-show-seasons:${tmdbId}`;
}

function showSummaryKey(tmdbId: number) {
  return `mytake-show-summary:${tmdbId}`;
}

async function rememberShowSeasons(tmdbId: number, seasons: ShowSeason[], fetchedAt: Date, rememberMembership = true) {
  const ttl = catalogCacheLife.expire - Math.ceil((Date.now() - fetchedAt.getTime()) / 1000);
  if (ttl <= 0) return;
  const cache = getCache();
  const options = { ttl, tags: [tmdbCacheTag] };
  const writes = [cache.set(showSummaryKey(tmdbId), { seasons, fetchedAt }, options)];
  if (rememberMembership) {
    const membership = seasons.map(({ id, seasonNumber, episodeCount }) => ({ id, seasonNumber, episodeCount }));
    writes.push(cache.set(showMembershipKey(tmdbId), membership, options));
  }
  await Promise.all(writes);
}

type ShowSeasonSummary = { seasons: ShowSeason[]; fetchedAt: Date };
export type BeforeFetch = () => Promise<void>;

async function getShowSeasons(tmdbId: number, signal: AbortSignal, beforeFetch?: BeforeFetch): Promise<ShowSeasonSummary> {
  tmdbInteger(tmdbId);
  const fetchedAt = new Date();
  const row = object(await requestTmdb({ path: `/3/tv/${tmdbId}`, params: {}, beforeFetch }, "library", signal));
  if (row.id !== tmdbId) throw new TmdbError("unavailable");
  return { seasons: showSeasons(row.seasons), fetchedAt };
}

function compactSeason(value: unknown, tmdbId: number, summary: SeasonMembership, fetchedAt: Date, appended = false) {
  const season = object(value);
  const { id, seasonNumber, episodeCount } = summary;
  if (season.season_number !== seasonNumber || ((!appended || season.id !== undefined) && season.id !== id)) {
    throw new TmdbError("unavailable");
  }
  const episodes = list(season.episodes).map((value) => {
    const episode = object(value);
    if (episode.season_number !== seasonNumber || (episode.show_id !== undefined && episode.show_id !== tmdbId)) {
      throw new TmdbError("unavailable");
    }
    const { still_path, overview } = episode;
    return {
      id: tmdbInteger(episode.id),
      seasonNumber,
      episodeNumber: tmdbInteger(episode.episode_number),
      // JSONB rejects NUL and unpaired surrogates. Unicode matching preserves valid pairs.
      name: string(episode.name).replace(/\p{Surrogate}/gu, "").replaceAll("\0", ""),
      airDate: airDate(episode.air_date),
      stillUrl: typeof still_path === "string" && imagePath.test(still_path) ? imageUrl(still_path, "w300") : null,
      overview: typeof overview === "string" && overview ? overview : null,
    };
  });
  if (episodes.length < episodeCount || new Set(episodes.map(({ id }) => id)).size !== episodes.length
    || new Set(episodes.map(({ episodeNumber }) => episodeNumber)).size !== episodes.length) {
    throw new TmdbError("unavailable");
  }
  return {
    id,
    seasonNumber,
    fetchedAt,
    episodes: episodes.sort((a, b) => a.episodeNumber - b.episodeNumber),
  };
}

export type SeasonEpisodes = ReturnType<typeof compactSeason>;

function seasonEpisodesKey(tmdbId: number, seasonNumber: number) {
  return `mytake-show-episodes:${tmdbId}:${seasonNumber}`;
}

async function rememberSeasonEpisodes(tmdbId: number, season: SeasonEpisodes, expire = catalogCacheLife.expire) {
  const ttl = expire - Math.ceil((Date.now() - season.fetchedAt.getTime()) / 1000);
  if (ttl <= 0) return;
  const cache = getCache();
  const key = seasonEpisodesKey(tmdbId, season.seasonNumber);
  const existing = await cache.get(key) as SeasonEpisodes | null;
  if (existing && new Date(existing.fetchedAt) >= season.fetchedAt) return;
  await cache.set(key, season, { ttl, tags: [tmdbCacheTag] });
}

async function readSeasonEpisodes(tmdbId: number, summary: SeasonMembership) {
  const cached = await getCache().get(seasonEpisodesKey(tmdbId, summary.seasonNumber)) as SeasonEpisodes | null;
  if (!cached || cached.id !== summary.id || cached.seasonNumber !== summary.seasonNumber
    || cached.episodes.length < summary.episodeCount) return null;
  return normalizeSeasonEpisodeMedia([{ ...cached, fetchedAt: new Date(cached.fetchedAt) }])[0];
}

const EPISODE_LIST_BUDGET_MS = 10_000;
const TMDB_APPEND_LIMIT = 20;

export async function getShowSeasonSummary(tmdbId: number, beforeFetch?: BeforeFetch) {
  if (!beforeFetch) return getShowSeasonMembership(tmdbId);
  requireTmdbAccess();
  return readShowSummary(tmdbId, beforeFetch);
}

async function readShowSummary(tmdbId: number, beforeFetch: BeforeFetch, titleVersion?: string) {
  const cached = await getCache().get(showSummaryKey(tmdbId)) as ShowSeasonSummary | null;
  if (cached) {
    const fetchedAt = new Date(cached.fetchedAt);
    if (!titleVersion || fetchedAt >= new Date(titleVersion)) {
      return { seasons: cached.seasons, fresh: undefined, fetchedAt };
    }
  }
  return fetchShowSummary(tmdbId, beforeFetch);
}

export async function getShowSeasonMembership(tmdbId: number, beforeFetch?: BeforeFetch) {
  requireTmdbAccess();
  const cached = await getCache().get(showMembershipKey(tmdbId)) as SeasonMembership[] | null;
  if (Array.isArray(cached)) return { seasons: cached, fresh: undefined };
  return fetchShowSummary(tmdbId, beforeFetch);
}

async function fetchShowSummary(tmdbId: number, beforeFetch?: BeforeFetch) {
  const fresh = await getShowSeasons(tmdbId, AbortSignal.timeout(EPISODE_LIST_BUDGET_MS), beforeFetch);
  await rememberShowSeasons(tmdbId, fresh.seasons, fresh.fetchedAt);
  return { ...fresh, fresh };
}

export async function getSeasonEpisodes(tmdbId: number, summary: SeasonMembership, beforeFetch?: BeforeFetch) {
  if (beforeFetch) {
    requireTmdbAccess();
    const cached = await readSeasonEpisodes(tmdbId, summary);
    if (cached) return cached;
  }
  const fetchedAt = new Date();
  const season = await requestTmdb({
    path: `/3/tv/${tmdbId}/season/${summary.seasonNumber}`, params: {}, title: true, beforeFetch,
  }, "library", AbortSignal.timeout(EPISODE_LIST_BUDGET_MS));
  const result = compactSeason(season, tmdbId, summary, fetchedAt);
  if (beforeFetch) await rememberSeasonEpisodes(tmdbId, result);
  return result;
}

async function fetchSeasonBatch(
  tmdbId: number, seasons: SeasonMembership[], signal: AbortSignal, partial: boolean, beforeFetch?: BeforeFetch,
) {
  const keys = seasons.map(({ seasonNumber }) => `season/${seasonNumber}`);
  const fetchedAt = new Date();
  const body = object(await requestTmdb({
    path: `/3/tv/${tmdbId}`, params: { append_to_response: keys.join(",") }, beforeFetch,
  }, "library", signal));
  if (body.id !== tmdbId) throw new TmdbError("unavailable");
  return seasons.flatMap((summary, index) => {
    try {
      return [compactSeason(body[keys[index]], tmdbId, summary, fetchedAt, true)];
    } catch (error) {
      if (partial && error instanceof TmdbError) return [];
      throw error;
    }
  });
}

async function fetchSeasonLists(
  tmdbId: number, requested: SeasonMembership[], signal: AbortSignal, partial: boolean, beforeFetch?: BeforeFetch,
) {
  const batches = [];
  for (let start = 0; start < requested.length; start += TMDB_APPEND_LIMIT) {
    batches.push(fetchSeasonBatch(tmdbId, requested.slice(start, start + TMDB_APPEND_LIMIT), signal, partial, beforeFetch)
      .catch((error: unknown) => {
        if (partial && error instanceof TmdbError) return [];
        throw error;
      }));
  }
  return (await Promise.all(batches)).flat();
}

async function fetchShowCatalog(
  tmdbId: number, includesSeason: (season: ShowSeason) => boolean, partial = false, summary?: ShowSeasonSummary,
  outerSignal?: AbortSignal, beforeFetch?: BeforeFetch,
) {
  const deadline = performance.now() + EPISODE_LIST_BUDGET_MS;
  const controller = new AbortController();
  const signals = [controller.signal, AbortSignal.timeout(EPISODE_LIST_BUDGET_MS)];
  if (outerSignal) signals.push(outerSignal);
  const signal = AbortSignal.any(signals);
  try {
    const { seasons, fetchedAt } = summary ?? await getShowSeasons(tmdbId, signal);
    const requested = seasons.filter(includesSeason);
    const lists = await fetchSeasonLists(tmdbId, requested, signal, partial, beforeFetch);
    if (!partial && (signal.aborted || performance.now() >= deadline)) throw new TmdbError("unavailable");
    return { seasons, lists, fetchedAt };
  } finally {
    controller.abort();
  }
}

export function getShowEpisodeRange(tmdbId: number, throughSeason: number, summary?: ShowSeasonSummary) {
  return fetchShowCatalog(tmdbId, ({ seasonNumber }) => seasonNumber >= 1 && seasonNumber <= throughSeason, false, summary);
}

async function getMeteredEpisodeLists(
  tmdbId: number, seasons: SeasonMembership[], includesSeason: (season: SeasonMembership) => boolean,
  beforeFetch: BeforeFetch, partial = false, titleVersion?: string,
) {
  const requested = seasons.filter(includesSeason);
  const cached = await Promise.all(requested.map((season) => readSeasonEpisodes(tmdbId, season)));
  const version = titleVersion && new Date(titleVersion);
  const missing = requested.filter((_, index) => {
    const saved = cached[index];
    return !saved || (version && saved.fetchedAt < version);
  });
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(EPISODE_LIST_BUDGET_MS)]);
  try {
    const fresh = await fetchSeasonLists(tmdbId, missing, signal, partial, beforeFetch);
    if (signal.aborted) throw new TmdbError("unavailable");
    await Promise.all(fresh.map((season) => rememberSeasonEpisodes(tmdbId, season)));
    const lists = new Map(fresh.map(season => [season.seasonNumber, season]));
    for (const season of cached) {
      if (season && !lists.has(season.seasonNumber)) lists.set(season.seasonNumber, season);
    }
    return [...lists.values()].sort((a, b) => a.seasonNumber - b.seasonNumber);
  } finally {
    controller.abort();
  }
}

export async function getShowEpisodeLists(tmdbId: number, {
  fromSeason = 1, throughSeason = Infinity, summary, cached = false, beforeFetch,
}: { fromSeason?: number; throughSeason?: number; summary?: ShowSeasonSummary; cached?: boolean; beforeFetch?: BeforeFetch } = {}) {
  const includesSeason = ({ seasonNumber }: { seasonNumber: number }) =>
    seasonNumber >= fromSeason && seasonNumber <= throughSeason;
  if (beforeFetch) {
    const { seasons } = await getShowSeasonMembership(tmdbId, beforeFetch);
    return getMeteredEpisodeLists(tmdbId, seasons, includesSeason, beforeFetch);
  }
  if (cached) {
    const { seasons, lists } = await getShowCatalog(tmdbId, false);
    const requested = lists.filter(includesSeason);
    if (requested.length !== seasons.filter(includesSeason).length) throw new TmdbError("unavailable");
    return requested;
  }
  return (await fetchShowCatalog(tmdbId, includesSeason, false, summary)).lists;
}

async function cachedShowCatalog({ tmdbId }: { tmdbId: number; titleVersion?: string }) {
  "use cache: remote";
  cacheTag(tmdbCacheTag);
  const result = await fetchShowCatalog(tmdbId, () => true, true);
  cacheLife(result.lists.length === result.seasons.length
    ? catalogCacheLife
    : { revalidate: 15, expire: 60 });
  return result;
}

type CachedSeasonEpisodes = Omit<SeasonEpisodes, "episodes"> & {
  episodes: (Omit<SeasonEpisodes["episodes"][number], "stillUrl" | "overview">
    & Partial<Pick<SeasonEpisodes["episodes"][number], "stillUrl" | "overview">>)[];
};

export function normalizeSeasonEpisodeMedia(lists: CachedSeasonEpisodes[]): SeasonEpisodes[] {
  return lists.map((list) => ({
    ...list,
    episodes: list.episodes.map((episode) => ({
      ...episode,
      airDate: calendarDate(episode.airDate),
      stillUrl: episode.stillUrl ?? null,
      overview: episode.overview ?? null,
    })),
  }));
}

export async function getShowCatalog(tmdbId: number, rememberMembership = true, titleVersion?: string, beforeFetch?: BeforeFetch) {
  requireTmdbAccess();
  if (beforeFetch) {
    const { seasons, fetchedAt } = await readShowSummary(tmdbId, beforeFetch, titleVersion);
    const lists = await getMeteredEpisodeLists(tmdbId, seasons, () => true, beforeFetch, true, titleVersion);
    return { seasons, lists, fetchedAt };
  }
  const catalog = await cachedShowCatalog({ tmdbId, titleVersion }).catch(restoreTmdbError);
  const lists = normalizeSeasonEpisodeMedia(catalog.lists);
  // Outside the Next cache scope, expose these lists to writes that meter cache misses.
  const expire = lists.length === catalog.seasons.length ? catalogCacheLife.expire : 60;
  await Promise.all(lists.map((season) => rememberSeasonEpisodes(tmdbId, season, expire)));
  const seasons = catalog.seasons.map(season => ({ ...season, airDate: calendarDate(season.airDate) }));
  await rememberShowSeasons(tmdbId, seasons, catalog.fetchedAt, rememberMembership);
  return { ...catalog, seasons, lists };
}

export async function refreshShowEpisodeLists(
  tmdbId: number, seasonRows: unknown[], priority: number[], signal: AbortSignal,
  fullSnapshotAt?: Date, beforeFetch?: BeforeFetch,
) {
  const seasons = showSeasons(seasonRows);
  const regular = seasons.filter(({ seasonNumber }) => seasonNumber >= 1);
  if (fullSnapshotAt) {
    const { lists } = await fetchShowCatalog(tmdbId, () => true, false, { seasons: regular, fetchedAt: fullSnapshotAt }, signal, beforeFetch);
    return { lists, complete: true };
  }
  const byNumber = new Map(regular.map((season) => [season.seasonNumber, season]));
  const selected = [...new Set([...priority, ...byNumber.keys()])]
    .flatMap((number) => byNumber.get(number) ?? []).slice(0, TMDB_APPEND_LIMIT);
  const lists = selected.length ? await fetchSeasonBatch(tmdbId, selected, signal, false, beforeFetch) : [];
  return { lists, complete: selected.length === regular.length };
}

export async function searchTitles(query: string, beforeFetch?: BeforeFetch): Promise<CatalogTitle[]> {
  const response = object(await requestTmdb({
    path: "/3/search/multi",
    params: { query, include_adult: "false", language: "en-US" },
  }));
  let droppedRow = false;
  const hits = list(response.results).flatMap(row => {
    if (!isObject(row) || typeof row.media_type !== "string") {
      droppedRow = true;
      return [];
    }
    const mediaType = row.media_type;
    return mediaType === "movie" || mediaType === "tv" ? [{ mediaType, row } as const] : [];
  }).slice(0, 8);

  let limited = false;
  const results = await Promise.all(hits.map(async ({ mediaType, row }) => {
    try {
      const fields = titleFields(mediaType, row);
      const name = string(row[titleKeys[mediaType].name]).trim();
      const genreIds = list(row.genre_ids);
      if (!genreIds.every(positiveId)) throw new TmdbError("unavailable");
      const animation = genreIds.includes(16);
      const countries = list(row.origin_country ?? []).map(string);

      // Movie search hits can omit origin_country even when details include it.
      if (!name || (fields.language !== "en" && name === fields.original)
        || (animation && fields.language !== "ja" && row.origin_country == null)) {
        if (!beforeFetch) return await getCachedTitle(mediaType, fields.id, "interactive");
        const key = `mytake-search-title:${mediaType}:${fields.id}`;
        const saved = await getCache().get(key) as CatalogTitle | null;
        if (saved) return saved;
        const { title } = await fetchTitle(mediaType, fields.id, "interactive", undefined, async () => {
          try {
            await beforeFetch();
          } catch (error) {
            limited = true;
            throw error;
          }
        });
        await getCache().set(key, title, { ttl: catalogCacheLife.expire, tags: [tmdbCacheTag] });
        return title;
      }
      return catalogTitle(fields, animation, countries, name);
    } catch (error) {
      if (error instanceof TmdbError) return null;
      throw error;
    }
  }));

  const titles = results.filter(title => title !== null);
  if (!limited && (droppedRow || hits.length) && !titles.length) throw new TmdbError("unavailable");
  return titles;
}
