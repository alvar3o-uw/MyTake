import type { Status } from "@/app/library/badges";
import type { ShowSeasonRead } from "@/lib/dal";
import { wrapColumns, type RatingCell } from "../../../lib/rating-columns";
import type { FavouriteEntry } from "./ratings";
import type { Episode, Loaded, Season, SeasonList } from "./season-list";
import type { ShowView } from "./types";

export type Tick = { id: number; seasonNumber: number; episodeNumber: number };
type Progress = { ticks: Map<number, Tick>; status: Status };
export type Change =
  | { kind: "tick"; episodes: Tick[] }
  | { kind: "untick"; ids: number[] }
  | { kind: "untick-from"; from: Tick; except?: number[] }
  | { kind: "status"; status?: Status; cleared?: boolean; episodes?: Tick[] };

type Version = Pick<ShowView["header"], "progressRevision" | "updatedAt">;
export type ProgressEntry = Version & { status: Status };
type Saved = { change: Change; entry: ProgressEntry };
type Observed<T> = { value: T; revision: number };
type Favourites = { episode: number | null; season: number | null };

export type Confirmation =
  | { kind: "progress"; change: Change; entry: ProgressEntry }
  | { kind: "episode-rating"; episode: Tick; value: number | null; entry: ProgressEntry }
  | { kind: "season-rating"; id: number; value: number | null; entry: ProgressEntry }
  | { kind: "favourites"; entry: FavouriteEntry }
  | { kind: "header-rating"; value: number | null; entry: Version }
  | { kind: "header-take"; value: string | null; entry: Version };

type Confirmed = {
  progress: Saved[];
  episodeRatings: ReadonlyMap<number, Observed<number | null>>;
  seasonRatings: ReadonlyMap<number, Observed<number | null>>;
  favourites: Observed<Favourites> | null;
  headerRating?: Observed<number | null>;
  headerTake?: Observed<string | null>;
  reset: ProgressEntry | null;
};

export type Reconciliation = {
  page?: ShowView;
  pending: ReadonlyMap<symbol, Change>;
  reads: Record<number, ShowSeasonRead>;
  confirmed: Confirmed;
};

export const emptyReconciliation: Reconciliation = {
  pending: new Map(),
  reads: {},
  confirmed: {
    progress: [], episodeRatings: new Map(), seasonRatings: new Map(), favourites: null, reset: null,
  },
};

const compareVersion = (a: Version, b: Version) =>
  a.progressRevision - b.progressRevision || +a.updatedAt - +b.updatedAt;
export const fetchedAt = (list: SeasonList) => list.fetchedAt?.getTime() ?? 0;
export const SPECIALS = 0;

function rememberReset(confirmed: Confirmed, entry: ProgressEntry): Confirmed {
  return entry.status === "watchlist" && (!confirmed.reset || compareVersion(entry, confirmed.reset) > 0)
    ? { ...confirmed, reset: entry }
    : confirmed;
}

/** A new page retires the progress patches and season ratings it has caught up with. */
export function receivePage(state: Reconciliation, show: ShowView): Reconciliation {
  const confirmed = rememberReset(state.confirmed, show.header);
  if (state.page && compareVersion(show.header, state.page.header) < 0) return { ...state, confirmed };
  return {
    ...state,
    page: show,
    confirmed: {
      ...confirmed,
      progress: confirmed.progress.filter(({ entry }) => compareVersion(entry, show.header) > 0),
      seasonRatings: new Map([...confirmed.seasonRatings].filter(([, seen]) => seen.revision > show.header.progressRevision)),
      headerRating: undefined,
      headerTake: undefined,
    },
  };
}

/** Keep the progress observation independent of the displayed catalogue rows. */
export function receiveRead(state: Reconciliation, list: ShowSeasonRead): Reconciliation {
  if (list.watchlistAt) {
    state = { ...state, confirmed: rememberReset(state.confirmed, {
      status: "watchlist", progressRevision: list.progressRevision, updatedAt: list.watchlistAt,
    }) };
  }
  const season = list.seasonNumber;
  const kept = state.reads[season];
  if (season === SPECIALS || list.unavailable
    || (kept && (list.progressRevision - kept.progressRevision || fetchedAt(list) - fetchedAt(kept)) < 0)) {
    return state;
  }
  return { ...state, reads: { ...state.reads, [season]: list } };
}

function observe<T>(kept: Observed<T> | null | undefined, value: T, revision: number): Observed<T> {
  return kept && kept.revision > revision ? kept : { value, revision };
}

/** Keep the highest confirmed observation of each field, regardless of reply order. */
export function confirmWrite(state: Reconciliation, write: Confirmation): Reconciliation {
  const confirmed = state.confirmed;
  const revision = write.entry.progressRevision;
  if (write.kind === "header-rating" || write.kind === "header-take") {
    const field = write.kind === "header-rating"
      ? { headerRating: { value: write.value, revision } }
      : { headerTake: { value: write.value, revision } };
    return { ...state, confirmed: { ...confirmed, ...field } };
  }
  const change = progressChange(write);
  const next = rememberReset({
    ...confirmed,
    progress: [...confirmed.progress, { change, entry: write.entry }],
  }, write.entry);
  if (write.kind === "favourites") {
    const value = {
      episode: write.entry.favouriteEpisodeTmdbId ?? null,
      season: write.entry.favouriteSeasonTmdbId ?? null,
    };
    return { ...state, confirmed: { ...next, favourites: observe(confirmed.favourites, value, revision) } };
  }
  if (write.kind === "season-rating") {
    const seasonRatings = new Map(confirmed.seasonRatings)
      .set(write.id, observe(confirmed.seasonRatings.get(write.id), write.value, revision));
    return { ...state, confirmed: { ...next, seasonRatings } };
  }

  const episodeRatings = new Map(confirmed.episodeRatings);
  if (write.kind === "episode-rating") {
    episodeRatings.set(write.episode.id, observe(episodeRatings.get(write.episode.id), write.value, revision));
  }
  // An untick takes its episodes' ratings with it (Q1).
  if (change.kind === "untick") {
    for (const id of change.ids) episodeRatings.set(id, observe(episodeRatings.get(id), null, revision));
  }
  const cleared = change.kind === "status" && change.cleared;
  return {
    ...state,
    confirmed: {
      ...next,
      episodeRatings,
      headerRating: cleared ? undefined : confirmed.headerRating,
      headerTake: cleared ? undefined : confirmed.headerTake,
    },
  };
}

// A rating ticks its episode. Clear and other fields leave ticks alone.
export function progressChange(write: Confirmation): Change {
  if (write.kind === "progress") return write.change;
  return { kind: "tick", episodes: write.kind === "episode-rating" && write.value !== null ? [write.episode] : [] };
}

/** Retire this guess and the overlapping parts of earlier guesses. Later clicks still replay on top. */
export function retirePending(state: Reconciliation, token: symbol, acknowledged?: Change): Reconciliation {
  const pending = new Map(state.pending);
  if (acknowledged && pending.has(token)) {
    const ids = acknowledged.kind === "untick" ? acknowledged.ids
      : acknowledged.kind === "untick-from" ? [] : (acknowledged.episodes ?? []).map(({ id }) => id);
    for (const [earlier, guess] of pending) {
      if (earlier === token) break;
      if (acknowledged.kind === "status" && acknowledged.cleared) {
        pending.set(earlier, { kind: "tick", episodes: [] });
      } else if (guess.kind === "untick") {
        pending.set(earlier, { ...guess, ids: guess.ids.filter((id) => !ids.includes(id)) });
      } else if (guess.kind === "untick-from") {
        pending.set(earlier, { ...guess, except: [...guess.except ?? [], ...ids] });
      } else if (guess.kind === "tick") {
        pending.set(earlier, { ...guess, episodes: guess.episodes.filter(({ id }) => !ids.includes(id)) });
      } else {
        pending.set(earlier, { ...guess, status: undefined,
          episodes: guess.episodes?.filter(({ id }) => !ids.includes(id)) });
      }
    }
  }
  pending.delete(token);
  return { ...state, pending };
}

function apply(progress: Progress, change: Change): Progress {
  if (change.kind === "status") {
    const ticks = change.cleared ? new Map<number, Tick>() : new Map(progress.ticks);
    // Watched ticks every aired episode (AC11k): the ones this page has show at once.
    for (const episode of change.episodes ?? []) ticks.set(episode.id, episode);
    return { status: change.status ?? progress.status, ticks };
  }
  const ticks = new Map(progress.ticks);
  if (change.kind === "untick" || change.kind === "untick-from") {
    let removed = false;
    for (const [id, tick] of progress.ticks) {
      const gone = change.kind === "untick" ? change.ids.includes(id)
        : byAiring(tick, change.from) >= 0 && !change.except?.includes(id);
      if (gone) removed = ticks.delete(id) || removed;
    }
    // Unticking an episode of a Watched show moves it to Watching (R10).
    return { ticks, status: removed && progress.status === "watched" ? "watching" : progress.status };
  }
  let added = false;
  for (const episode of change.episodes) {
    if (ticks.has(episode.id)) continue;
    ticks.set(episode.id, episode);
    added = true;
  }
  // Ticking an episode of a Watchlist show moves it to Watching (R1).
  return { ticks, status: added && progress.status === "watchlist" ? "watching" : progress.status };
}

/** A season read confirms tick state for the episode IDs it observed. */
function merge(progress: Progress, list: SeasonList): Progress {
  const ticks = new Map(progress.ticks);
  for (const episode of list.episodes) {
    ticks.delete(episode.id);
    if (episode.ticked) ticks.set(episode.id, asTick(episode));
  }
  return { ...progress, ticks };
}

function fromServer(show: ShowView): Progress {
  return {
    status: show.header.status,
    ticks: new Map(show.ticks.map(({ tmdbEpisodeId: id, seasonNumber, episodeNumber }) =>
      [id, { id, seasonNumber, episodeNumber }])),
  };
}

export const byAiring = (a: Tick, b: Tick) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber;
export const asTick = ({ id, seasonNumber, episodeNumber }: Episode): Tick => ({ id, seasonNumber, episodeNumber });

/** Fill an unavailable grid season using the same usable catalogue rows as Seasons. */
export function recoverRatingsGrid(
  grid: ShowView["ratingsGrid"], lists: Record<number, Loaded>, reads: Reconciliation["reads"],
): ShowView["ratingsGrid"] {
  if (grid.source === "copies") return grid;
  const columns = grid.columns.flatMap((column) => {
    const loaded = lists[column.seasonNumber];
    if (!column.unavailable || !reads[column.seasonNumber] || loaded?.state !== "ready" || loaded.list.unavailable) return [column];
    const episodes = loaded.list.episodes;
    if (!episodes.some(({ aired }) => aired)) return [];
    return wrapColumns(column.seasonNumber, episodes.map(({ id, episodeNumber, aired, rating }): RatingCell => {
      const position = { tmdbEpisodeId: id, episodeNumber };
      if (!aired) return { ...position, state: "unaired", rating: null };
      return rating === null ? { ...position, state: "unrated", rating } : { ...position, state: "rated", rating };
    }));
  });
  return { ...grid, columns };
}

/** Reconcile the page, season observations and confirmed writes, then replay outstanding progress clicks. */
export function reconcile(show: ShowView, { page, pending, reads, confirmed }: Reconciliation) {
  if (page && compareVersion(page.header, show.header) > 0) show = page;
  const { header, ratingsGrid: grid } = show;
  const pageRevision = header.progressRevision;
  const reset = confirmed.reset;
  const resetAt = Math.max(reset?.progressRevision ?? -1, header.status === "watchlist" ? pageRevision : -1);
  const saved = confirmed.progress.filter(({ entry }) => compareVersion(entry, header) > 0);
  const steps = [
    ...saved.map(({ change, entry }) => ({
      revision: entry.progressRevision,
      updatedAt: +entry.updatedAt,
      run: (now: Progress) => ({
        ...(entry.progressRevision > pageRevision ? apply(now, change) : now),
        status: entry.status,
      }),
    })),
    ...Object.values(reads).flatMap((read) =>
      read.progressRevision > pageRevision
        ? [{ revision: read.progressRevision, updatedAt: Infinity, run: (now: Progress) => merge(now, read) }]
        : []),
    ...(reset && compareVersion(reset, header) > 0 ? [{
      revision: reset.progressRevision, updatedAt: +reset.updatedAt,
      run: () => ({ ticks: new Map<number, Tick>(), status: "watchlist" as const }),
    }] : []),
  ];
  // At the same progress revision a season read's ticks supersede the write's local patch.
  const base = steps.sort((a, b) => a.revision - b.revision || a.updatedAt - b.updatedAt)
    .reduce((now, step) => step.run(now), fromServer(show));
  const progress = [...pending.values()].reduce(apply, base);

  // Episode ratings: the newest observation of each episode wins, including a cleared rating.
  const best = new Map<number, Observed<number | null>>();
  const see = (id: number, value: number | null, revision: number) => {
    best.set(id, observe(best.get(id), value, revision));
  };
  for (const column of grid.columns) {
    for (const cell of column.cells) if (cell.state !== "unaired") see(cell.tmdbEpisodeId, cell.rating, pageRevision);
  }
  for (const one of show.openSeason?.episodes ?? []) see(one.id, one.rating, pageRevision);
  for (const read of Object.values(reads)) {
    for (const one of read.episodes) see(one.id, one.rating, read.progressRevision);
  }
  for (const [id, { value, revision }] of confirmed.episodeRatings) see(id, value, revision);
  const ratingOf = (episodeId: number) => {
    const seen = best.get(episodeId);
    return !seen || seen.revision < resetAt ? null : seen.value;
  };

  const pageFavourites: Observed<Favourites> = {
    value: { episode: grid.favouriteEpisode?.tmdbEpisodeId ?? null, season: grid.favouriteSeason?.tmdbSeasonId ?? null },
    revision: pageRevision,
  };
  const latestFavourites = confirmed.favourites && confirmed.favourites.revision >= pageRevision
    ? confirmed.favourites : pageFavourites;
  const favourites = latestFavourites.revision < resetAt ? { episode: null, season: null } : latestFavourites.value;
  const seasonRating = (season: Season) => {
    const local = confirmed.seasonRatings.get(season.id);
    const latest = local && local.revision >= pageRevision ? local : {
      value: show.seasons.find(({ id }) => id === season.id)?.rating ?? null, revision: pageRevision,
    };
    return latest.revision < resetAt ? null : latest.value;
  };
  const fieldsCleared = reset && compareVersion(reset, header) > 0;
  const headerRating = confirmed.headerRating ? confirmed.headerRating.value : fieldsCleared ? null : header.rating;
  const headerTake = confirmed.headerTake ? confirmed.headerTake.value : fieldsCleared ? null : header.take;

  return {
    base, progress, ratingOf, seasonRating, favourites, headerRating, headerTake,
    statusSaving: [...pending.values()].some(({ kind }) => kind === "status"),
  };
}
