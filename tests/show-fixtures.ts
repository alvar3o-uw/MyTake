// Shared fixtures for the show page's view tests (F5 slice 5). Names, ids and dates are made up (no TMDB data in git).
import type { entries } from "@/lib/db/schema";
import type { RatingCell } from "@/lib/rating-columns";
import type { ShowSeasonRead, TickObservation, SeasonRatingObservation } from "@/lib/dal";
import type { ShowView } from "@/app/shows/[id]/types";

export const seasonFetchedAt = new Date("2026-12-12");

export const SHOW_ID = "0b6c9a52-6f0e-4d7c-9a51-5d0f2f4f0b01";

type Episode = ShowView["openSeason"] extends infer S ? S extends { episodes: (infer E)[] } ? E : never : never;

export function episode(seasonNumber: number, episodeNumber: number, name: string, airDate: string | null, ticked = false): Episode {
  return {
    id: seasonNumber * 100 + episodeNumber + 1000,
    seasonNumber,
    episodeNumber,
    name,
    airDate,
    stillUrl: null,
    overview: null,
    aired: airDate !== null && airDate <= "2026-12-12",
    ticked,
    rating: null,
  };
}

export const seasonOne = [
  episode(1, 1, "Pilot Light", "2022-02-17", true),
  episode(1, 2, "Folded Corners", "2022-02-24", true),
  episode(1, 3, "Paper Trail", "2022-03-03", true),
];

export const seasonTwo = [
  episode(2, 1, "Second Draft", "2025-01-16", true),
  episode(2, 2, "Crease", "2025-01-23", true),
  episode(2, 3, "Attic Window", "2025-01-30"),
  episode(2, 4, "Margins", "2027-02-06"),
];

export const specialsList = [episode(0, 1, "Behind the Folds", "2021-12-15")];

const tick = ({ id, seasonNumber, episodeNumber }: Episode) => ({ tmdbEpisodeId: id, seasonNumber, episodeNumber });

export const pageCoverage = (ticks: ShowView["ticks"], observedAt = seasonFetchedAt): TickObservation[] =>
  ticks.map(tick => ({ tmdbEpisodeId: tick.tmdbEpisodeId, tick, observedAt }));
export const tickCoverage = (episodes: Episode[], observedAt = seasonFetchedAt): TickObservation[] =>
  pageCoverage(episodes.map(tick), observedAt);
export const untickCoverage = (ids: number[]): TickObservation[] =>
  ids.map(tmdbEpisodeId => ({ tmdbEpisodeId, tick: null, observedAt: null }));
export const readCoverage = (episodes: Episode[], observedAt: Date | null = seasonFetchedAt): TickObservation[] =>
  episodes.map(one => ({ tmdbEpisodeId: one.id, tick: one.savedTick ?? (one.aired && one.ticked ? tick(one) : null), observedAt: one.ticked || one.savedTick ? observedAt : null }));
export const seasonRatingObservation = (id: number, rating: number | null, observedAt = seasonFetchedAt): SeasonRatingObservation => ({ id, rating, observedAt });
export const allAired = [...seasonOne, ...seasonTwo.filter(one => one.aired)];

/** Watching, partly ticked: S1 complete (folded), S2 open with the next episode (S2E3), S3 unaired, one special. */
export const watching: ShowView = {
  coverage: tickCoverage([...seasonOne, ...seasonTwo.slice(0, 2)]),
  catalogueAt: seasonFetchedAt, completeAt: seasonFetchedAt, seasonCount: 3, seasonCountAt: seasonFetchedAt,
  header: {
    id: SHOW_ID, mediaType: "tv", tmdbId: 98124002, status: "watching", rating: 91, progressRevision: 1, headerRevision: 0,
    updatedAt: new Date("2026-12-12T00:00:00Z"),
    take: "Office satire that turns into a thriller.",
    title: { mediaType: "tv", id: 98124002, name: "Paper Maze", isRomaji: false, year: 2022, medium: "TV",
      posterUrl: "https://image.tmdb.org/t/p/w500/folded-street.jpg", stillUrl: null },
  },
  seasons: [
    { id: 701, seasonNumber: 1, name: "Season 1", episodeCount: 3, airedCount: 3, airDate: "2022-02-17", aired: true, rating: 88, savedRating: 88, ratingObservedAt: seasonFetchedAt },
    { id: 702, seasonNumber: 2, name: "Season 2", episodeCount: 4, airedCount: 3, airDate: "2025-01-16", aired: true, rating: null, savedRating: null, ratingObservedAt: seasonFetchedAt },
    { id: 703, seasonNumber: 3, name: "Season 3", episodeCount: 0, airedCount: 0, airDate: null, aired: false, rating: null, savedRating: null, ratingObservedAt: seasonFetchedAt },
  ],
  specials: { id: 700, seasonNumber: 0, name: "Specials", episodeCount: 1, airDate: "2021-12-15", aired: true, rating: null, savedRating: null, ratingObservedAt: seasonFetchedAt },
  openSeason: { seasonNumber: 2, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonTwo },
  ticks: [...seasonOne, ...seasonTwo.slice(0, 2)].map(tick),
  progress: "S2E2",
  nextEpisode: { id: seasonTwo[2].id, seasonNumber: 2, episodeNumber: 3, name: "Attic Window" },
  airedCount: 6,
  tickedCount: 5,
  progressLabel: null,
  unavailable: false,
  ratingsGrid: {
    source: "catalogue", columns: [],
    favouriteEpisode: null, favouriteSeason: null,
  },
};

/** Watched with a new season: every tick in S1, S2 aired since. */
export const watchedNewSeason: ShowView = {
  ...watching,
  coverage: tickCoverage(seasonOne),
  header: { ...watching.header, status: "watched" },
  openSeason: { seasonNumber: 2, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonTwo.map((one) => ({ ...one, ticked: false })) },
  ticks: seasonOne.map(tick),
  progress: "S1E3",
  nextEpisode: { id: seasonTwo[0].id, seasonNumber: 2, episodeNumber: 1, name: "Second Draft" },
  tickedCount: 3,
  progressLabel: null,
};

/** Watchlist: no ticks, no season ratings. */
export const watchlist: ShowView = {
  ...watching,
  coverage: [],
  header: { ...watching.header, status: "watchlist", rating: null },
  seasons: watching.seasons.map((season) => ({ ...season, rating: null, savedRating: null, ratingObservedAt: seasonFetchedAt })),
  openSeason: { seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonOne.map((one) => ({ ...one, ticked: false })) },
  ticks: [],
  progress: null,
  nextEpisode: { id: seasonOne[0].id, seasonNumber: 1, episodeNumber: 1, name: "Pilot Light" },
  tickedCount: 0,
};

/** An ended show, every aired episode ticked: no next episode. */
export const finished: ShowView = {
  ...watching,
  coverage: tickCoverage(seasonOne), seasonCount: 1,
  header: { ...watching.header, status: "watched" },
  seasons: watching.seasons.slice(0, 1),
  openSeason: { seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, episodes: seasonOne },
  ticks: seasonOne.map(tick),
  progress: "S1E3",
  nextEpisode: null,
  airedCount: 3,
  tickedCount: 3,
};

/** One long season: progress reads "Ep 3"; no specials. */
export const oneSeason: ShowView = {
  ...watching,
  coverage: tickCoverage(seasonOne), seasonCount: 1,
  seasons: [{ id: 801, seasonNumber: 1, name: "Season 1", episodeCount: 4, airedCount: 4, airDate: "2022-02-17", aired: true, rating: null, savedRating: null, ratingObservedAt: seasonFetchedAt }],
  specials: null,
  openSeason: {
    seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false,
    episodes: [...seasonOne, episode(1, 4, "Long Fold", "2022-03-10")],
  },
  ticks: seasonOne.map(tick),
  progress: "Ep 3",
  nextEpisode: { id: 1104, seasonNumber: 1, episodeNumber: 4, name: "Long Fold" },
  airedCount: 4,
  tickedCount: 3,
};

/** TMDB down: no seasons, the ticks with their copied numbers. */
export const tmdbDown: ShowView = {
  ...watching,
  catalogueAt: null, completeAt: null,
  seasons: [],
  specials: null,
  openSeason: null,
  nextEpisode: null,
  airedCount: null,
  unavailable: true,
};

export const seasonReadFields = {
  seasonCount: 3, seasonCountAt: seasonFetchedAt,
  status: watching.header.status, updatedAt: watching.header.updatedAt,
  headerRevision: watching.header.headerRevision, rating: watching.header.rating, take: watching.header.take,
};

// S1E1 8.2, S1E2 7.4, S1E3 ticked and unrated; S2E1 9.6 (the favourite episode), S2E2 ticked and unrated, S2E3 aired
// and unticked, S2E4 not aired. Season 1 (8.8) is the favourite season.
export const rate = <E extends { rating: number | null }>(one: E, rating: number | null) => ({ ...one, rating });
export const ratedOne = [rate(seasonOne[0], 82), rate(seasonOne[1], 74), seasonOne[2]];
export const ratedTwo = [rate(seasonTwo[0], 96), ...seasonTwo.slice(1)];
export const cell = (one: Episode): RatingCell => one.aired && one.rating !== null
  ? { tmdbEpisodeId: one.id, episodeNumber: one.episodeNumber, state: "rated" as const, rating: one.rating }
  : { tmdbEpisodeId: one.id, episodeNumber: one.episodeNumber, state: one.aired ? "unrated" as const : "unaired" as const, rating: null };
export const rated: ShowView = {
  ...watching,
  openSeason: { ...watching.openSeason!, episodes: ratedTwo },
  ratingsGrid: {
    source: "catalogue",
    columns: [
      { seasonNumber: 1, firstEpisodeNumber: 1, unavailable: false, fetchedAt: seasonFetchedAt, cells: ratedOne.map(cell) },
      { seasonNumber: 2, firstEpisodeNumber: 1, unavailable: false, fetchedAt: seasonFetchedAt, cells: ratedTwo.map(cell) },
    ],
    favouriteEpisode: { tmdbEpisodeId: ratedTwo[0].id, seasonNumber: 2, episodeNumber: 1, name: "Second Draft" },
    favouriteSeason: { tmdbSeasonId: 701, seasonNumber: 1 },
  },
};

export const seasonOneRead: ShowSeasonRead = { ...seasonReadFields, seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, progressRevision: 1, episodes: ratedOne, coverage: readCoverage(ratedOne), seasonRating: seasonRatingObservation(701, 88) };

export function favourites(episodeId: number | null, seasonId: number | null) {
  const one = [...seasonOne, ...seasonTwo].find(episode => episode.id === episodeId);
  const season = watching.seasons.find(season => season.id === seasonId);
  return {
    favouriteEpisodeTmdbId: episodeId, favouriteSeasonTmdbId: seasonId,
    favouriteEpisodeSeason: one?.seasonNumber ?? null,
    favouriteEpisodeNumber: one?.episodeNumber ?? null,
    favouriteEpisodeName: one?.name ?? null,
    favouriteEpisodeVerifiedAt: episodeId === null ? null : seasonFetchedAt,
    favouriteEpisodeObservedAt: episodeId === null ? null : seasonFetchedAt,
    favouriteEpisodeMissing: null,
    favouriteSeasonNumber: season?.seasonNumber ?? null,
    favouriteSeasonVerifiedAt: seasonId === null ? null : seasonFetchedAt,
    favouriteSeasonObservedAt: seasonId === null ? null : seasonFetchedAt,
    favouriteSeasonMissing: null,
  };
}

export function ratedEntry(fields: Partial<typeof entries.$inferSelect> = {}): typeof entries.$inferSelect {
  const { title: _title, ...header } = watching.header;
  void _title;
  const cleared = fields.status === "watchlist" || (fields.rating === null && fields.take === null);
  return {
    ...header, userId: "u1", createdAt: watching.header.updatedAt, progressRevision: 2, sweepNewSeason: null,
    headerRevision: (fields.rating !== undefined && fields.rating !== header.rating)
      || (fields.take !== undefined && fields.take !== header.take) ? 1 : 0,
    ...favourites(cleared ? null : 1201, cleared ? null : 701), ...fields,
  };
}
