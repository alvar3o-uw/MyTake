import type { Status } from "@/app/library/badges";
import type { SavedEntry, ShowSeasonRead } from "@/lib/dal";
import { wrapColumns, type RatingCell, type RatingColumn } from "../../../lib/rating-columns";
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
type StatusEntry = Version & { status: Status };
type HeaderFields = Pick<SavedEntry, "headerRevision" | "rating" | "take">;
export type ProgressEntry = StatusEntry & HeaderFields & Pick<SavedEntry, "favouriteEpisodeTmdbId" | "favouriteSeasonTmdbId">;
type Observed<T> = { value: T; revision: number };
type TickObservation = Observed<Tick | null> & { catalogueAt: number | null };
type Favourites = { episode: number | null; season: number | null };

export type Confirmation =
  | { kind: "progress"; change: Change; entry: ProgressEntry }
  | { kind: "episode-rating"; episode: Tick; value: number | null; entry: ProgressEntry }
  | { kind: "season-rating"; id: number; value: number | null; entry: ProgressEntry }
  | { kind: "favourites"; entry: ProgressEntry }
  | { kind: "header-rating"; value: number | null; entry: ProgressEntry }
  | { kind: "header-take"; value: string | null; entry: ProgressEntry };

type Confirmed = {
  ticks: ReadonlyMap<number, TickObservation>;
  episodeRatings: ReadonlyMap<number, Observed<number | null>>;
  seasonRatings: ReadonlyMap<number, Observed<number | null>>;
  favourites: Observed<Favourites> | null;
  header: HeaderFields | null;
  status: StatusEntry | null;
  reset: StatusEntry | null;
  watchedRevision: number;
};

export type Reconciliation = {
  page?: ShowView;
  pending: ReadonlyMap<symbol, Change>;
  readSeasons: ReadonlySet<number>;
  catalogueColumns: ReadonlyMap<number, RatingColumn[]>;
  confirmed: Confirmed;
};

export const emptyReconciliation: Reconciliation = {
  pending: new Map(),
  readSeasons: new Set(),
  catalogueColumns: new Map(),
  confirmed: {
    ticks: new Map(), episodeRatings: new Map(), seasonRatings: new Map(),
    favourites: null, header: null, status: null, reset: null, watchedRevision: -1,
  },
};

const compareVersion = (a: Version, b: Version) =>
  a.progressRevision - b.progressRevision || +a.updatedAt - +b.updatedAt;
export const fetchedAt = (list: SeasonList) => list.fetchedAt?.getTime() ?? 0;
export const SPECIALS = 0;

function observe<T>(kept: Observed<T> | null | undefined, value: T, revision: number): Observed<T> {
  return kept && kept.revision > revision ? kept : { value, revision };
}

function rememberEntry(confirmed: Confirmed, entry: StatusEntry & HeaderFields): Confirmed {
  const { status, progressRevision, updatedAt, headerRevision, rating, take } = entry;
  const version = { status, progressRevision, updatedAt };
  return {
    ...confirmed,
    status: !confirmed.status || compareVersion(version, confirmed.status) >= 0 ? version : confirmed.status,
    header: !confirmed.header || headerRevision > confirmed.header.headerRevision
      ? { headerRevision, rating, take } : confirmed.header,
    reset: status === "watchlist" && (!confirmed.reset || compareVersion(version, confirmed.reset) > 0)
      ? version : confirmed.reset,
  };
}

function rememberTick(ticks: Map<number, TickObservation>, id: number, value: Tick | null, revision: number, catalogueAt: number | null) {
  const kept = ticks.get(id);
  if (kept && (kept.revision > revision || (kept.revision === revision && (kept.catalogueAt ?? -1) > (catalogueAt ?? -1)))) return;
  ticks.set(id, { value, revision, catalogueAt });
}

function newerThanPage(seen: TickObservation, id: number, page: ShowView) {
  if (seen.revision !== page.header.progressRevision) return seen.revision > page.header.progressRevision;
  const column = page.ratingsGrid.columns.find(column => column.cells.some(cell => cell.tmdbEpisodeId === id));
  const pageCatalogueAt = column?.fetchedAt?.getTime() ?? page.openSeason?.fetchedAt?.getTime() ?? 0;
  return seen.catalogueAt !== null && seen.catalogueAt > pageCatalogueAt;
}

/** Store observations before accepting the page: even an older partial page may cover a different episode. */
export function receivePage(state: Reconciliation, show: ShowView): Reconciliation {
  const { header, ratingsGrid: grid } = show;
  const revision = header.progressRevision;
  const confirmed = rememberEntry(state.confirmed, header);
  const episodeRatings = new Map(confirmed.episodeRatings);
  for (const column of grid.columns) {
    for (const cell of column.cells) if (cell.state !== "unaired") {
      episodeRatings.set(cell.tmdbEpisodeId, observe(episodeRatings.get(cell.tmdbEpisodeId), cell.rating, revision));
    }
  }
  for (const one of show.openSeason?.episodes ?? []) {
    episodeRatings.set(one.id, observe(episodeRatings.get(one.id), one.rating, revision));
  }
  const seasonRatings = new Map(confirmed.seasonRatings);
  const catalogueColumns = new Map(state.catalogueColumns);
  for (const season of show.seasons) {
    seasonRatings.set(season.id, observe(seasonRatings.get(season.id), season.rating, revision));
    const columns = grid.columns.filter(column => column.seasonNumber === season.seasonNumber);
    const kept = catalogueColumns.get(season.seasonNumber);
    if (grid.source === "catalogue" && columns.length && !columns[0].unavailable
      && (!kept || +(columns[0].fetchedAt ?? 0) >= +(kept[0].fetchedAt ?? 0))) {
      catalogueColumns.set(season.seasonNumber, columns);
    }
  }
  const favourites = observe(confirmed.favourites, {
    episode: grid.favouriteEpisode?.tmdbEpisodeId ?? null, season: grid.favouriteSeason?.tmdbSeasonId ?? null,
  }, revision);
  const accept = !state.page || compareVersion(header, state.page.header) >= 0;
  return {
    ...state, page: accept ? show : state.page, catalogueColumns,
    confirmed: {
      ...confirmed, episodeRatings, seasonRatings, favourites,
      // The page contains the complete visible tick snapshot, even during a catalogue outage.
      ticks: accept ? new Map([...confirmed.ticks].filter(([id, seen]) => newerThanPage(seen, id, show))) : confirmed.ticks,
    },
  };
}

/** A season read covers its episode IDs, including null ratings and ticks at a different saved position. */
export function receiveRead(state: Reconciliation, list: ShowSeasonRead): Reconciliation {
  const confirmed = rememberEntry(state.confirmed, list);
  const revision = list.progressRevision;
  const episodeRatings = new Map(confirmed.episodeRatings);
  const ticks = new Map(confirmed.ticks);
  if (list.seasonNumber !== SPECIALS && !list.unavailable) {
    for (const one of list.episodes) {
      episodeRatings.set(one.id, observe(episodeRatings.get(one.id), one.rating, revision));
      const tick = one.savedTick
        ? { id: one.id, seasonNumber: one.savedTick.seasonNumber, episodeNumber: one.savedTick.episodeNumber }
        : one.ticked && one.aired ? asTick(one) : null;
      if (revision >= (state.page?.header.progressRevision ?? -1)) rememberTick(ticks, one.id, tick, revision, fetchedAt(list));
    }
  }
  return { ...state, readSeasons: list.unavailable ? state.readSeasons : new Set(state.readSeasons).add(list.seasonNumber),
    confirmed: { ...confirmed, episodeRatings, ticks } };
}

/** Every successful reply carries the full entry observation. Store the fields it actually changed per ID. */
export function confirmWrite(state: Reconciliation, write: Confirmation): Reconciliation {
  const { entry } = write;
  const revision = entry.progressRevision;
  const confirmed = rememberEntry(state.confirmed, entry);
  const favourites = observe(confirmed.favourites, {
    episode: entry.favouriteEpisodeTmdbId, season: entry.favouriteSeasonTmdbId,
  }, revision);
  const episodeRatings = new Map(confirmed.episodeRatings);
  const seasonRatings = new Map(confirmed.seasonRatings);
  const ticks = new Map(confirmed.ticks);
  const change = progressChange(write);
  const watched = change.kind === "status" && change.status === "watched";
  const watchedRevision = watched ? Math.max(confirmed.watchedRevision, revision) : confirmed.watchedRevision;
  if (write.kind === "episode-rating") {
    episodeRatings.set(write.episode.id, observe(episodeRatings.get(write.episode.id), write.value, revision));
  }
  if (write.kind === "season-rating") {
    seasonRatings.set(write.id, observe(seasonRatings.get(write.id), write.value, revision));
  }
  if (change.kind === "untick") {
    for (const id of change.ids) episodeRatings.set(id, observe(episodeRatings.get(id), null, revision));
  }
  if (revision > (state.page?.header.progressRevision ?? -1) && revision >= watchedRevision) {
    if (change.kind === "untick") {
      for (const id of change.ids) rememberTick(ticks, id, null, revision, null);
    } else if (change.kind === "tick" || change.kind === "status") {
      for (const episode of change.episodes ?? []) rememberTick(ticks, episode.id, episode, revision, null);
    }
  }
  return {
    ...state, confirmed: { ...confirmed, ticks, episodeRatings, seasonRatings, favourites, watchedRevision },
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
      if (acknowledged.kind === "status" && (acknowledged.cleared || acknowledged.status === "watched")) {
        pending.set(earlier, { kind: "tick", episodes: [] });
      } else if (guess.kind === "untick") {
        pending.set(earlier, { ...guess, ids: guess.ids.filter((id) => !ids.includes(id)) });
      } else if (guess.kind === "untick-from") {
        pending.set(earlier, { ...guess, except: [...guess.except ?? [], ...ids] });
      } else if (guess.kind === "tick") {
        pending.set(earlier, { ...guess, episodes: guess.episodes.filter(({ id }) => !ids.includes(id)) });
      } else {
        pending.set(earlier, { ...guess, status: acknowledged.kind === "status" ? undefined : guess.status,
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

export const byAiring = (a: Tick, b: Tick) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber;
export const asTick = ({ id, seasonNumber, episodeNumber }: Episode): Tick => ({ id, seasonNumber, episodeNumber });


/** Use the freshest catalogue columns, then resolve moved IDs before wrapping the numbered cells. */
export function recoverRatingsGrid(
  grid: ShowView["ratingsGrid"], lists: Record<number, Loaded>,
  { readSeasons, catalogueColumns }: Pick<Reconciliation, "readSeasons" | "catalogueColumns">,
): ShowView["ratingsGrid"] {
  if (grid.source === "copies") return grid;
  const groups = new Map<number, RatingColumn[]>();
  for (const column of grid.columns) {
    const group = groups.get(column.seasonNumber) ?? [];
    group.push(column);
    groups.set(column.seasonNumber, group);
  }
  for (const [season, columns] of groups) {
    const kept = catalogueColumns.get(season);
    if (kept && !columns[0].unavailable) groups.set(season, kept);
    const loaded = lists[season];
    if (!readSeasons.has(season) || loaded?.state !== "ready" || loaded.list.unavailable) continue;
    const { list } = loaded;
    const first = kept?.[0] ?? columns[0];
    if (!first.unavailable && first.fetchedAt && +first.fetchedAt >= fetchedAt(list)) {
      groups.set(season, kept ?? columns);
      continue;
    }
    if (!columns[0].unavailable && !first.fetchedAt) continue;
    if (!list.episodes.some(({ aired }) => aired)) {
      groups.delete(season);
      continue;
    }
    const cells = list.episodes.map(({ id, episodeNumber, aired, rating }): RatingCell => {
      const position = { tmdbEpisodeId: id, episodeNumber };
      if (!aired) return { ...position, state: "unaired", rating: null };
      return rating === null ? { ...position, state: "unrated", rating } : { ...position, state: "rated", rating };
    });
    groups.set(season, wrapColumns(season, cells).map(column => ({ ...column, fetchedAt: list.fetchedAt ?? undefined })));
  }
  const seen = new Set<number>();
  const columns = [...groups.values()]
    .sort((a, b) => +(b[0].fetchedAt ?? 0) - +(a[0].fetchedAt ?? 0))
    .flatMap(group => {
      if (group[0].unavailable) return group;
      const cells = group.flatMap(column => column.cells).filter(cell => {
        if (seen.has(cell.tmdbEpisodeId)) return false;
        seen.add(cell.tmdbEpisodeId);
        return true;
      });
      return wrapColumns(group[0].seasonNumber, cells);
    }).sort((a, b) => a.seasonNumber - b.seasonNumber || a.firstEpisodeNumber - b.firstEpisodeNumber);
  return { ...grid, columns };
}

/** Reconcile confirmed observations, then replay outstanding progress clicks. */
export function reconcile(show: ShowView, state: Reconciliation) {
  if (!state.page || compareVersion(show.header, state.page.header) > 0) state = receivePage(state, show);
  const { page = show, pending, confirmed } = state;
  const { header } = page;
  const pageRevision = header.progressRevision;
  const reset = confirmed.reset;
  const resetAt = reset?.progressRevision ?? -1;
  const ticks = new Map<number, Tick>();
  if (!reset || compareVersion(reset, header) <= 0) {
    for (const { tmdbEpisodeId: id, seasonNumber, episodeNumber } of page.ticks) {
      ticks.set(id, { id, seasonNumber, episodeNumber });
    }
  }
  for (const [id, seen] of confirmed.ticks) {
    if (!newerThanPage(seen, id, page) || seen.revision < resetAt
      || (seen.value === null && seen.revision < confirmed.watchedRevision)) continue;
    if (seen.value) ticks.set(id, seen.value);
    else ticks.delete(id);
  }
  const base = { ticks, status: confirmed.status?.status ?? header.status };
  const progress = [...pending.values()].reduce(apply, base);
  const ratingOf = (id: number) => {
    const seen = confirmed.episodeRatings.get(id);
    return !seen || seen.revision < resetAt ? null : seen.value;
  };
  const seasonRating = (season: Season) => {
    const seen = confirmed.seasonRatings.get(season.id);
    return !seen || seen.revision < resetAt ? null : seen.value;
  };
  const favourites = confirmed.favourites && confirmed.favourites.revision >= resetAt
    ? confirmed.favourites.value : { episode: null, season: null };
  const fields = confirmed.header ?? header;
  return {
    page, revision: confirmed.status?.progressRevision ?? pageRevision,
    base, progress, ratingOf, seasonRating, favourites, headerRating: fields.rating, headerTake: fields.take,
    statusSaving: [...pending.values()].some(({ kind }) => kind === "status"),
  };
}
