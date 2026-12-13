import "server-only";

import { cacheLife } from "next/cache";
import { requestTmdb, TmdbError } from "./request";

export { TmdbError } from "./request";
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

export function posterUrl(path: string | null) {
  return path ? `${imageBase}/w500${path}` : null;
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

function airDate(value: unknown) {
  const date = string(value ?? "");
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new TmdbError("unavailable");
  return date || null;
}

function titleFields(mediaType: MediaType, row: Record<string, unknown>) {
  const { id } = row;
  const keys = titleKeys[mediaType];
  const original = string(row[keys.original]).trim();
  const language = string(row.original_language);
  const date = string(row[keys.date] ?? "");
  const poster = string(row.poster_path ?? "");
  const backdrop = string(row.backdrop_path ?? "");
  if (!positiveId(id) || !original || (date && !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
    throw new TmdbError("unavailable");
  }
  if ([poster, backdrop].some(path => path && !/^\/[\w.-]+\.(?:jpe?g|png|webp)$/i.test(path))) {
    throw new TmdbError("unavailable");
  }

  return {
    mediaType,
    id,
    original,
    language,
    year: date ? Number(date.slice(0, 4)) : null,
    posterPath: poster || null,
    stillUrl: backdrop ? `${imageBase}/w1280${backdrop}` : null,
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
    if (positiveId(episode_count) && typeof air_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(air_date)
      && air_date <= today && season_number > (lastAiredSeason ?? 0)) lastAiredSeason = season_number;
  }
  if (seasonCount > 32_767 || (lastAiredSeason ?? 0) > 32_767) return {};
  return { lastAiredSeason, seasonCount };
}

async function fetchTitle(
  mediaType: MediaType, id: number, priority: "library" | "interactive",
  signal?: AbortSignal,
) {
  if ((mediaType !== "movie" && mediaType !== "tv") || !positiveId(id)) throw new TmdbError("not-found");
  const fetchedAt = new Date();
  const row = object(await requestTmdb({
    path: `/3/${mediaType}/${id}`,
    params: { append_to_response: "translations,alternative_titles" },
    title: true,
  }, priority, signal));
  const fields = titleFields(mediaType, row);
  if (fields.id !== id) throw new TmdbError("unavailable");
  const genreIds = list(row.genres).map(genre => object(genre).id);
  if (!genreIds.every(positiveId)) throw new TmdbError("unavailable");
  const countries = list(row.origin_country).map(string);
  const { name, isRomaji } = displayName(fields, row);
  const seasonRows = mediaType === "tv" && Array.isArray(row.seasons) ? row.seasons : undefined;
  const summary = seasonRows ? summarizeSeasons(seasonRows) : {};
  return {
    title: catalogTitle(fields, genreIds.includes(16), countries, name, isRomaji),
    posterPath: fields.posterPath, summary, seasonRows, fetchedAt,
  };
}

// Include priority in the cache key so search never joins a queued library lookup.
async function cachedTitle(mediaType: MediaType, id: number, priority: "library" | "interactive") {
  "use cache: remote";
  cacheLife({ revalidate: 86400, expire: 2592000 });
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

function getCachedTitle(mediaType: MediaType, id: number, priority: "library" | "interactive") {
  return cachedTitle(mediaType, id, priority).catch(restoreTmdbError);
}

export function getTitleDetails(mediaType: MediaType, id: number) {
  return getCachedTitle(mediaType, id, "library");
}

export async function checkTitle(mediaType: MediaType, id: number, signal?: AbortSignal) {
  const { title, posterPath, summary } = await fetchTitle(
    mediaType, id, signal ? "library" : "interactive", signal,
  );
  return { ...title, posterPath, ...summary };
}

export function fetchTitleForRefresh(mediaType: MediaType, id: number, signal: AbortSignal) {
  return fetchTitle(mediaType, id, "library", signal);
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

async function getShowSeasons(tmdbId: number, signal: AbortSignal) {
  tmdbInteger(tmdbId);
  const fetchedAt = new Date();
  const row = object(await requestTmdb({ path: `/3/tv/${tmdbId}`, params: {} }, "library", signal));
  if (row.id !== tmdbId) throw new TmdbError("unavailable");
  return { seasons: showSeasons(row.seasons), fetchedAt };
}

function compactSeason(value: unknown, seasonNumber: number, fetchedAt: Date) {
  const season = object(value);
  if (season.season_number !== seasonNumber) throw new TmdbError("unavailable");
  const episodes = list(season.episodes).map((value) => {
    const episode = object(value);
    if (episode.season_number !== seasonNumber) throw new TmdbError("unavailable");
    return {
      id: tmdbInteger(episode.id),
      seasonNumber,
      episodeNumber: tmdbInteger(episode.episode_number),
      name: string(episode.name),
      airDate: airDate(episode.air_date),
    };
  });
  return {
    id: tmdbInteger(season.id),
    seasonNumber,
    fetchedAt,
    episodes: episodes.sort((a, b) => a.episodeNumber - b.episodeNumber),
  };
}

export type SeasonEpisodes = ReturnType<typeof compactSeason>;

async function cachedSeasonEpisodes(tmdbId: number, seasonNumber: number) {
  "use cache: remote";
  cacheLife({ revalidate: 86400, expire: 2592000 });
  const fetchedAt = new Date();
  const season = await requestTmdb({
    path: `/3/tv/${tmdbId}/season/${seasonNumber}`, params: {}, title: true,
  }, "library");
  return compactSeason(season, seasonNumber, fetchedAt);
}

export async function getSeasonEpisodes(tmdbId: number, seasonNumber: number) {
  tmdbInteger(tmdbId);
  tmdbInteger(seasonNumber, 0);
  return cachedSeasonEpisodes(tmdbId, seasonNumber).catch(restoreTmdbError);
}

const EPISODE_LIST_BUDGET_MS = 10_000;
const TMDB_APPEND_LIMIT = 20;

async function fetchSeasonBatch(tmdbId: number, seasons: ShowSeason[], signal: AbortSignal) {
  const keys = seasons.map(({ seasonNumber }) => `season/${seasonNumber}`);
  const fetchedAt = new Date();
  const body = object(await requestTmdb({
    path: `/3/tv/${tmdbId}`, params: { append_to_response: keys.join(",") },
  }, "library", signal));
  if (body.id !== tmdbId) throw new TmdbError("unavailable");
  return seasons.map(({ id, seasonNumber }, index) => {
    const season = compactSeason(body[keys[index]], seasonNumber, fetchedAt);
    if (season.id !== id) throw new TmdbError("unavailable");
    return season;
  });
}

async function fetchShowCatalog(tmdbId: number, throughSeason: number) {
  const deadline = performance.now() + EPISODE_LIST_BUDGET_MS;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(EPISODE_LIST_BUDGET_MS)]);
  try {
    const { seasons, fetchedAt } = await getShowSeasons(tmdbId, signal);
    const requested = seasons.filter(({ seasonNumber }) => seasonNumber >= 1 && seasonNumber <= throughSeason);
    const batches = [];
    for (let start = 0; start < requested.length; start += TMDB_APPEND_LIMIT) {
      batches.push(fetchSeasonBatch(tmdbId, requested.slice(start, start + TMDB_APPEND_LIMIT), signal));
    }
    const lists = (await Promise.all(batches)).flat();
    if (signal.aborted || performance.now() >= deadline) throw new TmdbError("unavailable");
    return { seasons, lists, fetchedAt };
  } finally {
    controller.abort();
  }
}

export async function getShowEpisodeLists(tmdbId: number, throughSeason = Infinity) {
  return (await fetchShowCatalog(tmdbId, throughSeason)).lists;
}

async function cachedShowCatalog(tmdbId: number) {
  "use cache: remote";
  cacheLife({ revalidate: 86400, expire: 2592000 });
  return fetchShowCatalog(tmdbId, Infinity);
}

export function getShowCatalog(tmdbId: number) {
  return cachedShowCatalog(tmdbId).catch(restoreTmdbError);
}

export async function refreshShowEpisodeLists(
  tmdbId: number, seasonRows: unknown[], priority: number[], signal: AbortSignal,
) {
  const regular = showSeasons(seasonRows).filter(({ seasonNumber }) => seasonNumber >= 1);
  const byNumber = new Map(regular.map((season) => [season.seasonNumber, season]));
  const selected = [...new Set([...priority, ...byNumber.keys()])]
    .flatMap((number) => byNumber.get(number) ?? []).slice(0, TMDB_APPEND_LIMIT);
  const lists = selected.length ? await fetchSeasonBatch(tmdbId, selected, signal) : [];
  return { lists, complete: selected.length === regular.length };
}

export async function searchTitles(query: string): Promise<CatalogTitle[]> {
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
        return await getCachedTitle(mediaType, fields.id, "interactive");
      }
      return catalogTitle(fields, animation, countries, name);
    } catch (error) {
      if (error instanceof TmdbError) return null;
      throw error;
    }
  }));

  const titles = results.filter(title => title !== null);
  if ((droppedRow || hits.length) && !titles.length) throw new TmdbError("unavailable");
  return titles;
}
