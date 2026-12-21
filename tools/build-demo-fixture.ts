import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import type { entries } from "../lib/db/schema.ts";
import { airedTicks } from "../lib/show-progress.ts";
import { fetchTitleForRefresh, refreshShowEpisodeLists, type CatalogTitle } from "../lib/tmdb/index.ts";

type EntryFields = Pick<typeof entries.$inferInsert, "mediaType" | "tmdbId" | "status" | "rating" | "take"> & {
  rating: number | null;
  take: string | null;
};
type EpisodeNumber = [season: number, episode: number];
type SourceEntry = EntryFields & {
  title: string;
  episodes?: {
    seasons: "all" | number[];
    through?: EpisodeNumber;
    expectedTicks?: number;
    rated: boolean | number[];
    alsoRated?: EpisodeNumber[];
  };
  seasonRatings?: Record<number, number>;
  favouriteEpisode?: EpisodeNumber;
  favouriteSeason?: number;
  progress?: "caughtUp" | "newSeason";
  newSeasonNumber?: number;
};

export type DemoSource = { asOf: string; entries: SourceEntry[] };
type EpisodeCopy = Pick<ReturnType<typeof airedTicks>[number], "tmdbEpisodeId" | "seasonNumber" | "episodeNumber">;
type SeasonCopy = { tmdbSeasonId: number; seasonNumber: number };
type DemoEntry = EntryFields & {
  medium: CatalogTitle["medium"];
  sweepNewSeason: true | null;
  favouriteEpisode: EpisodeCopy | null;
  favouriteSeason: SeasonCopy | null;
  ticks: (EpisodeCopy & { rating: number | null })[];
  seasonRatings: (SeasonCopy & { rating: number })[];
};
export type DemoFixture = { observedAt: string; entries: DemoEntry[] };

function episodeRating(tmdbId: number, tmdbEpisodeId: number, center: number) {
  const digest = createHash("sha256").update(`mytake-demo-v1/${tmdbId}/${tmdbEpisodeId}`).digest();
  const offset = digest.readUInt32BE() % 17 - 8;
  return Math.min(100, Math.max(0, center + offset));
}

async function resolveEntry(source: SourceEntry, asOf: string): Promise<DemoEntry> {
  const { mediaType, tmdbId, status, rating, take, episodes, progress } = source;
  const signal = AbortSignal.timeout(20_000);
  const { title, summary, seasonRows, fetchedAt } = await fetchTitleForRefresh(mediaType, tmdbId, signal);
  const entry: DemoEntry = {
    mediaType, tmdbId, medium: title.medium, status, rating, take,
    sweepNewSeason: null, favouriteEpisode: null, favouriteSeason: null, seasonRatings: [], ticks: [],
  };
  if (!episodes && !source.seasonRatings && !source.favouriteEpisode && !source.favouriteSeason && !progress) return entry;
  if (!seasonRows || status === "watchlist") throw new Error("Episode data requires a show outside the Watchlist.");

  const seasonRatings = Object.entries(source.seasonRatings ?? {});
  const tickSeasons = episodes?.seasons;
  const selected = new Set([
    ...(Array.isArray(tickSeasons) ? tickSeasons : []),
    ...seasonRatings.map(([season]) => Number(season)),
    ...(source.favouriteSeason === undefined ? [] : [source.favouriteSeason]),
  ]);
  const allSeasons = tickSeasons === "all" || progress !== undefined;
  const rows = allSeasons ? seasonRows : seasonRows.filter(row =>
    typeof row === "object" && row !== null && "season_number" in row && selected.has(Number(row.season_number)));
  const { lists } = await refreshShowEpisodeLists(tmdbId, rows, [], signal, fetchedAt);
  const bySeason = new Map(lists.map(({ id, seasonNumber }) => [seasonNumber, { tmdbSeasonId: id, seasonNumber }]));
  for (const season of selected) {
    if (!bySeason.has(season)) throw new Error(`TMDB has no S${season}.`);
  }

  const aired = airedTicks(lists, asOf).map(({ tmdbEpisodeId, seasonNumber, episodeNumber }) =>
    ({ tmdbEpisodeId, seasonNumber, episodeNumber }));
  const through = episodes?.through;
  const ticked = episodes ? aired.filter(({ seasonNumber, episodeNumber }) =>
    (tickSeasons === "all" || tickSeasons?.includes(seasonNumber))
    && (!through || seasonNumber < through[0] || (seasonNumber === through[0] && episodeNumber <= through[1]))) : [];
  const tickAt = ([season, number]: EpisodeNumber) => {
    const tick = ticked.find(({ seasonNumber, episodeNumber }) => seasonNumber === season && episodeNumber === number);
    if (!tick) throw new Error(`TMDB does not have an aired, selected S${season}E${number} on ${asOf}.`);
    return tick;
  };

  if (through) {
    tickAt(through);
    for (let number = 1; number < through[1]; number++) tickAt([through[0], number]);
  }
  if (episodes?.expectedTicks !== undefined && ticked.length !== episodes.expectedTicks) {
    throw new Error(`Expected ${episodes.expectedTicks} aired episodes, found ${ticked.length} on ${asOf}.`);
  }

  if (progress === "caughtUp") {
    if (!summary.airingStatus || ["Ended", "Canceled"].includes(summary.airingStatus)) {
      throw new Error(`Caught up requires an airing show, TMDB says ${summary.airingStatus ?? "unknown"}.`);
    }
    if (status !== "watched" || !ticked.length || ticked.length !== aired.length) {
      throw new Error("Caught up requires Watched and every aired episode ticked.");
    }
  }
  if (progress === "newSeason") {
    const latest = ticked.at(-1);
    const firstUnticked = aired.find(tick => !ticked.includes(tick));
    if (status !== "watching" || !latest || !firstUnticked
      || firstUnticked.seasonNumber <= latest.seasonNumber || firstUnticked.seasonNumber !== source.newSeasonNumber) {
      throw new Error(`New season requires an aired S${source.newSeasonNumber} after the ticked seasons.`);
    }
    entry.sweepNewSeason = true;
  }

  entry.seasonRatings = seasonRatings.map(([season, score]) => ({ ...bySeason.get(Number(season))!, rating: score }));
  entry.favouriteSeason = source.favouriteSeason === undefined ? null : bySeason.get(source.favouriteSeason)!;
  entry.favouriteEpisode = source.favouriteEpisode ? tickAt(source.favouriteEpisode) : null;

  const extras = new Set(episodes?.alsoRated?.map(numbers => tickAt(numbers).tmdbEpisodeId));
  const isRated = ({ tmdbEpisodeId, seasonNumber }: EpisodeCopy) =>
    episodes?.rated === true || extras.has(tmdbEpisodeId)
    || (Array.isArray(episodes?.rated) && episodes.rated.includes(seasonNumber));
  const centerFor = (seasonNumber: number) => {
    const center = source.seasonRatings?.[seasonNumber] ?? rating;
    if (center === null) throw new Error(`No season or title rating to use for S${seasonNumber} episodes.`);
    return center;
  };
  const favourite = entry.favouriteEpisode;
  if (favourite && !isRated(favourite)) throw new Error("Favourite episode must be rated.");
  const favouriteRating = favourite ? Math.min(100, centerFor(favourite.seasonNumber) + 8) : null;
  entry.ticks = ticked.map(tick => {
    if (!isRated(tick)) return { ...tick, rating: null };
    if (tick === favourite) return { ...tick, rating: favouriteRating };
    const center = centerFor(tick.seasonNumber);
    const generated = episodeRating(tmdbId, tick.tmdbEpisodeId, center);
    const score = favouriteRating === null ? generated : Math.min(generated, favouriteRating - 1);
    if (score < Math.max(0, center - 8)) {
      throw new Error("Favourite episode cannot rank first within the season rating ranges.");
    }
    return { ...tick, rating: score };
  });
  return entry;
}

export async function buildDemoFixture(source: DemoSource): Promise<DemoFixture> {
  // Use the start of the catalogue reads as the fixture's oldest observation.
  const observedAt = new Date().toISOString();
  const results = await Promise.allSettled(source.entries.map(row => resolveEntry(row, source.asOf).catch((error: unknown) => {
    const label = `${row.title} (${row.mediaType}/${row.tmdbId})`;
    throw new Error(`${label}: ${error instanceof Error ? error.message : "Fixture build failed."}`);
  })));
  const errors = results.flatMap(result => result.status === "rejected" ? [result.reason as Error] : []);
  if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join("\n"));
  return { observedAt, entries: results.flatMap(result => result.status === "fulfilled" ? [result.value] : []) };
}

function formatFixture({ observedAt, entries }: DemoFixture) {
  const rows = entries.map(({ ticks, seasonRatings, ...fields }) => {
    const lines = Object.entries(fields).map(([key, value]) => `      "${key}": ${JSON.stringify(value)}`);
    for (const [key, values] of Object.entries({ seasonRatings, ticks })) {
      const list = values.map(value => `        ${JSON.stringify(value)}`).join(",\n");
      lines.push(`      "${key}": ${values.length ? `[\n${list}\n      ]` : "[]"}`);
    }
    return `    {\n${lines.join(",\n")}\n    }`;
  });
  return `{\n  "observedAt": ${JSON.stringify(observedAt)},\n  "entries": [\n${rows.join(",\n")}\n  ]\n}\n`;
}

if (import.meta.main) {
  try {
    if (!process.env.TMDB_READ_ACCESS_TOKEN) throw new Error("TMDB_READ_ACCESS_TOKEN is required in .env or the environment.");
    const source: DemoSource = JSON.parse(await readFile(new URL("./demo-library-source.json", import.meta.url), "utf8"));
    const fixture = await buildDemoFixture(source);
    await writeFile(new URL("../fixtures/demo-library.json", import.meta.url), formatFixture(fixture));
    console.log(`Wrote fixtures/demo-library.json with ${fixture.entries.length} titles.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Fixture build failed.");
    process.exitCode = 1;
  }
}
