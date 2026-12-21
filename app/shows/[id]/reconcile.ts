import type { Status } from "@/app/library/badges";
import type { CatalogueEpisode, EntryObservation, ProgressEntry, SeasonRatingObservation, ShowSeasonRead, TickObservation as ServerTick } from "@/lib/dal";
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


type Version = Pick<EntryObservation, "progressRevision" | "updatedAt">;
type StatusEntry = Pick<EntryObservation, keyof Version | "status">;
type HeaderFields = Pick<EntryObservation, "headerRevision" | "rating" | "take">;
export type { ProgressEntry } from "@/lib/dal";
type Observed<T> = { value: T; revision: number; at?: number };
type TickObservation = Observed<Tick | null>;
type Favourites = { episode: number | null; season: number | null };

export type Confirmation =
  | { kind: "progress"; change: Change; entry: ProgressEntry; coverage: ServerTick[] }
  | { kind: "episode-rating"; episode: Tick; value: number | null; entry: ProgressEntry; coverage: ServerTick[] }
  | { kind: "season-rating"; id: number; value: number | null; entry: ProgressEntry; observation: SeasonRatingObservation }
  | { kind: "favourites"; entry: ProgressEntry }
  | { kind: "header-rating"; value: number | null; entry: ProgressEntry }
  | { kind: "header-take"; value: string | null; entry: ProgressEntry };

type Confirmed = {
  ticks: ReadonlyMap<number, TickObservation>;
  episodeRatings: ReadonlyMap<number, Observed<number | null>>;
  seasonRatings: ReadonlyMap<number, Observed<SeasonRatingObservation>>;
  favourites: Observed<Favourites> | null;
  header: HeaderFields | null;
  status: StatusEntry | null;
  reset: StatusEntry | null;
};

type CatalogueGroup = { at: number; order: number; columns: RatingColumn[]; episodes: CatalogueEpisode[] | null };

export type Reconciliation = {
  page?: ShowView;
  pending: ReadonlyMap<symbol, Change>;
  cataloguePage?: ShowView;
  catalogueColumns: ReadonlyMap<number, CatalogueGroup>;
  completeSeasons: ReadonlySet<number>;
  catalogueOrder: number;
  completeAt: number;
  seasonCountObservation: { value: number | null; at: number };
  confirmed: Confirmed;
};

export const emptyReconciliation: Reconciliation = {
  pending: new Map(),
  completeAt: -1, completeSeasons: new Set(), catalogueOrder: 0, seasonCountObservation: { value: null, at: -1 },
  catalogueColumns: new Map(),
  confirmed: {
    ticks: new Map(), episodeRatings: new Map(), seasonRatings: new Map(),
    favourites: null, header: null, status: null, reset: null,
  },
};

const compareVersion = (a: Version, b: Version) =>
  a.progressRevision - b.progressRevision || +a.updatedAt - +b.updatedAt;
export const fetchedAt = (list: SeasonList) => list.fetchedAt?.getTime() ?? 0;
export const SPECIALS = 0;

export function needsSeasonRead(list: Loaded | undefined, at: number, requestedAt?: number) {
  if (requestedAt !== undefined && requestedAt >= at) return false;
  return !list || list.state === "failed" || (list.state === "ready" && at > fetchedAt(list.list));
}

function observe<T>(kept: Observed<T> | null | undefined, value: T, revision: number, at?: number): Observed<T> {
  return kept && (kept.revision > revision || (kept.revision === revision && (kept.at ?? -1) > (at ?? -1))) ? kept : { value, revision, at };
}

function sinceReset<T>(observations: ReadonlyMap<number, Observed<T>>, revision: number) {
  return new Map([...observations].filter(([, seen]) => seen.revision >= revision));
}

function rememberEntry(confirmed: Confirmed, entry: EntryObservation): Confirmed {
  const { status, progressRevision, updatedAt, headerRevision, rating, take } = entry;
  const version = { status, progressRevision, updatedAt };
  const reset = status === "watchlist" && (!confirmed.reset || compareVersion(version, confirmed.reset) > 0)
    ? version : confirmed.reset;
  if (reset && reset.progressRevision > (confirmed.reset?.progressRevision ?? -1)) {
    confirmed = {
      ...confirmed,
      ticks: sinceReset(confirmed.ticks, reset.progressRevision),
      episodeRatings: sinceReset(confirmed.episodeRatings, reset.progressRevision),
      seasonRatings: sinceReset(confirmed.seasonRatings, reset.progressRevision),
      favourites: confirmed.favourites && confirmed.favourites.revision >= reset.progressRevision ? confirmed.favourites : null,
    };
  }
  return {
    ...confirmed,
    status: !confirmed.status || compareVersion(version, confirmed.status) >= 0 ? version : confirmed.status,
    header: !confirmed.header || headerRevision > confirmed.header.headerRevision
      ? { headerRevision, rating, take } : confirmed.header,
    reset,
  };
}

function receiveTicks(ticks: Map<number, TickObservation>, coverage: ServerTick[], revision: number) {
  for (const { tmdbEpisodeId: id, tick, observedAt } of coverage) {
    const value = tick && { id, seasonNumber: tick.seasonNumber, episodeNumber: tick.episodeNumber };
    ticks.set(id, observe(ticks.get(id), value, revision, observedAt?.getTime()));
  }
}

function rememberColumns(groups: Map<number, CatalogueGroup>, number: number, group: CatalogueGroup, completeAt: number, members: ReadonlySet<number>) {
  if (group.at <= completeAt && !members.has(number)) return;
  const kept = groups.get(number);
  if (!kept || group.at > kept.at || (group.at === kept.at && group.order >= kept.order)) groups.set(number, group);
}

function listColumns(list: SeasonList): RatingColumn[] {
  const cells = list.episodes.map(({ id, episodeNumber, aired, rating }): RatingCell => {
    const position = { tmdbEpisodeId: id, episodeNumber };
    if (!aired) return { ...position, state: "unaired", rating: null };
    return rating === null ? { ...position, state: "unrated", rating } : { ...position, state: "rated", rating };
  });
  return wrapColumns(list.seasonNumber, cells);
}

/** Store observations before accepting the page: even an older partial page may cover a different episode. */
export function receivePage(state: Reconciliation, show: ShowView): Reconciliation {
  const order = state.catalogueOrder + 1;
  const { header, ratingsGrid: grid } = show;
  const revision = header.progressRevision;
  const confirmed = rememberEntry(state.confirmed, header);
  const observesProgress = revision >= (confirmed.reset?.progressRevision ?? -1);
  const episodeRatings = new Map(confirmed.episodeRatings);
  const columnsBySeason = new Map<number, RatingColumn[]>();
  for (const column of grid.columns) {
    const number = column.seasonNumber;
    const columns = columnsBySeason.get(number);
    if (columns) columns.push(column);
    else columnsBySeason.set(number, [column]);
    for (const cell of column.cells) if (observesProgress && cell.state !== "unaired") {
      episodeRatings.set(cell.tmdbEpisodeId, observe(episodeRatings.get(cell.tmdbEpisodeId), cell.rating, revision));
    }
  }
  for (const one of observesProgress ? show.openSeason?.episodes ?? [] : []) {
    episodeRatings.set(one.id, observe(episodeRatings.get(one.id), one.rating, revision));
  }
  const seasonRatings = new Map(confirmed.seasonRatings);
  const catalogueColumns = new Map(state.catalogueColumns);
  const complete = show.completeAt !== null && +show.completeAt >= state.completeAt;
  const completeAt = complete ? +show.completeAt! : state.completeAt;
  const completeSeasons = complete ? new Set(show.seasons.map(season => season.seasonNumber)) : state.completeSeasons;
  const incomingSeasons = new Map(show.seasons.map(season => [season.seasonNumber, season]));
  const cataloguePage = !show.unavailable && (!state.cataloguePage || +(show.catalogueAt ?? 0) >= +(state.cataloguePage.catalogueAt ?? 0))
    ? { ...show, seasons: show.completeAt || !state.cataloguePage ? show.seasons : [
      ...show.seasons, ...state.cataloguePage.seasons.filter(kept => !incomingSeasons.has(kept.seasonNumber)),
    ].sort((a, b) => a.seasonNumber - b.seasonNumber) } : state.cataloguePage;
  for (const [number, group] of catalogueColumns) {
    if (group.at <= completeAt && !completeSeasons.has(number)) catalogueColumns.delete(number);
  }
  for (const season of show.seasons) {
    const observation = { id: season.id, rating: season.savedRating, hidden: season.ratingHidden, observedAt: season.ratingObservedAt };
    if (observesProgress) seasonRatings.set(season.id, observe(seasonRatings.get(season.id), observation, revision, +observation.observedAt));
    const columns = columnsBySeason.get(season.seasonNumber) ?? [];
    if (grid.source !== "catalogue") continue;
    if (season.catalogueEpisodes || (columns.length && !columns[0].unavailable) || (season.fetchedAt && season.airedCount === 0)) {
      rememberColumns(catalogueColumns, season.seasonNumber, {
        at: +(season.fetchedAt ?? columns[0]?.fetchedAt ?? 0), order,
        columns, episodes: season.catalogueEpisodes ?? null,
      }, completeAt, completeSeasons);
    }
  }
  const open = show.openSeason;
  if (open && !open.unavailable && !columnsBySeason.has(open.seasonNumber)
    && !incomingSeasons.get(open.seasonNumber)?.catalogueEpisodes) {
    rememberColumns(catalogueColumns, open.seasonNumber, { at: fetchedAt(open), order, columns: listColumns(open), episodes: open.episodes }, completeAt, completeSeasons);
  }
  const favourites = observesProgress ? observe(confirmed.favourites, {
    episode: grid.favouriteEpisode?.tmdbEpisodeId ?? null, season: grid.favouriteSeason?.tmdbSeasonId ?? null,
  }, revision) : confirmed.favourites;
  const ticks = new Map(confirmed.ticks);
  // A page observes the complete set of visible saved ticks. Copy stamps order changes
  // in visibility at the same progress revision, including a saved copy marked missing.
  const covered = new Set(show.coverage.map(one => one.tmdbEpisodeId));
  for (const [id, seen] of ticks) {
    if (!covered.has(id) && (revision > seen.revision || show.completeAt)) {
      ticks.set(id, observe(ticks.get(id), null, revision, show.completeAt?.getTime()));
    }
  }
  if (observesProgress) receiveTicks(ticks, show.coverage, revision);
  const accept = !state.page || compareVersion(header, state.page.header) >= 0;
  const at = +(show.seasonCountAt ?? 0);
  const seasonCountObservation = show.seasonCount !== null && at >= state.seasonCountObservation.at
    ? { value: show.seasonCount, at } : state.seasonCountObservation;
  return { ...state, page: accept ? show : state.page, cataloguePage, catalogueColumns, completeAt, completeSeasons, catalogueOrder: order, seasonCountObservation,
    confirmed: { ...confirmed, episodeRatings, seasonRatings, favourites, ticks } };
}

/** A season read states the saved tick and rating independently of the catalogue row. */
export function receiveRead(state: Reconciliation, list: ShowSeasonRead, order = state.catalogueOrder + 1): Reconciliation {
  const confirmed = rememberEntry(state.confirmed, list);
  const revision = list.progressRevision;
  const episodeRatings = new Map(confirmed.episodeRatings);
  const seasonRatings = new Map(confirmed.seasonRatings);
  const ticks = new Map(confirmed.ticks);
  const catalogueColumns = new Map(state.catalogueColumns);
  if (list.seasonNumber !== SPECIALS && !list.unavailable) {
    if (revision >= (confirmed.reset?.progressRevision ?? -1)) {
      for (const one of list.episodes) episodeRatings.set(one.id, observe(episodeRatings.get(one.id), one.rating, revision));
      if (revision >= (state.page?.header.progressRevision ?? -1)) receiveTicks(ticks, list.coverage, revision);
      if (list.seasonRating) {
        const { id, observedAt } = list.seasonRating;
        seasonRatings.set(id, observe(seasonRatings.get(id), list.seasonRating, revision, +observedAt));
      }
    }
    rememberColumns(catalogueColumns, list.seasonNumber, { at: fetchedAt(list), order, columns: listColumns(list), episodes: list.episodes }, state.completeAt, state.completeSeasons);
  }
  const at = +(list.seasonCountAt ?? -1);
  const seasonCountObservation = list.seasonCount !== null && list.seasonCountAt !== null && at >= state.seasonCountObservation.at
    ? { value: list.seasonCount, at } : state.seasonCountObservation;
  return { ...state, catalogueColumns, catalogueOrder: Math.max(state.catalogueOrder, order), seasonCountObservation, confirmed: { ...confirmed, episodeRatings, seasonRatings, ticks } };
}

/** Every successful reply carries the full entry observation. Store the fields it actually changed per ID. */
export function confirmWrite(state: Reconciliation, write: Confirmation): Reconciliation {
  const { entry } = write;
  const revision = entry.progressRevision;
  const confirmed = rememberEntry(state.confirmed, entry);
  if (revision < (confirmed.reset?.progressRevision ?? -1)) return { ...state, confirmed };
  const favourites = observe(confirmed.favourites, {
    episode: entry.favouriteEpisodeTmdbId, season: entry.favouriteSeasonTmdbId,
  }, revision);
  const episodeRatings = new Map(confirmed.episodeRatings);
  const seasonRatings = new Map(confirmed.seasonRatings);
  const ticks = new Map(confirmed.ticks);
  if (write.kind === "episode-rating") {
    episodeRatings.set(write.episode.id, observe(episodeRatings.get(write.episode.id), write.value, revision));
  }
  if (write.kind === "season-rating") {
    seasonRatings.set(write.id, observe(seasonRatings.get(write.id), write.observation, revision, +write.observation.observedAt));
  }
  if ("coverage" in write) {
    if (write.kind === "progress" && (write.change.kind === "untick" || write.change.kind === "untick-from")) {
      for (const { tmdbEpisodeId } of write.coverage) {
        episodeRatings.set(tmdbEpisodeId, observe(episodeRatings.get(tmdbEpisodeId), null, revision));
      }
    }
    if (revision >= (state.page?.header.progressRevision ?? -1)) receiveTicks(ticks, write.coverage, revision);
  }
  return { ...state, confirmed: { ...confirmed, ticks, episodeRatings, seasonRatings, favourites } };
}

/** Retire this guess and the overlapping parts of earlier guesses. Later clicks still replay on top. */
export function retirePending(state: Reconciliation, token: symbol, acknowledged?: Change, coverage: ServerTick[] = []): Reconciliation {
  const pending = new Map(state.pending);
  if (acknowledged && pending.has(token)) {
    const ids = coverage.map(({ tmdbEpisodeId }) => tmdbEpisodeId);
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


/** Resolve moved IDs across all accepted season observations, including unaired episodes. */
export function catalogueEpisodes({ catalogueColumns }: Pick<Reconciliation, "catalogueColumns">) {
  const episodes = new Map<number, { id: number; seasonNumber: number; episodeNumber: number; aired: boolean; name?: string; airDate?: string | null; at: number }>();
  for (const [seasonNumber, group] of [...catalogueColumns].sort(([, a], [, b]) => b.at - a.at || b.order - a.order)) {
    const members = group.episodes ?? group.columns.flatMap(column => column.cells.map(cell => ({
      id: cell.tmdbEpisodeId, episodeNumber: cell.episodeNumber, aired: cell.state !== "unaired",
    })));
    for (const member of members) {
      if (!episodes.has(member.id)) episodes.set(member.id, { ...member, seasonNumber, at: group.at });
    }
  }
  return episodes;
}

/** Wrap the accepted usable seasons, retaining a placeholder where no list was observed. */
export function recoverRatingsGrid(
  grid: ShowView["ratingsGrid"], state: Pick<Reconciliation, "catalogueColumns">,
): ShowView["ratingsGrid"] {
  if (grid.source === "copies") return grid;
  const episodes = catalogueEpisodes(state);
  const columns = grid.columns.filter(column => column.unavailable && !state.catalogueColumns.has(column.seasonNumber));
  for (const [season, group] of state.catalogueColumns) {
    const cells = group.columns.flatMap(column => column.cells).filter(cell => episodes.get(cell.tmdbEpisodeId)?.seasonNumber === season);
    if (cells.some(cell => cell.state !== "unaired")) columns.push(...wrapColumns(season, cells));
  }
  return { ...grid, columns: columns.sort((a, b) => a.seasonNumber - b.seasonNumber || a.firstEpisodeNumber - b.firstEpisodeNumber) };
}

/** Reconcile confirmed observations, then replay outstanding progress clicks. */
export function reconcile(show: ShowView, state: Reconciliation) {
  const { page = show, pending, confirmed } = state;
  const { header } = page;
  const pageRevision = header.progressRevision;
  const reset = confirmed.reset;
  const resetAt = reset?.progressRevision ?? -1;
  const ticks = new Map<number, Tick>();
  for (const [id, seen] of confirmed.ticks) {
    if (seen.revision >= resetAt && seen.value) ticks.set(id, seen.value);
  }
  const base = { ticks, status: confirmed.status?.status ?? header.status };
  const progress = [...pending.values()].reduce(apply, base);
  const ratingOf = (id: number) => {
    const seen = confirmed.episodeRatings.get(id);
    return !seen || seen.revision < resetAt ? null : seen.value;
  };
  const seasonRating = (season: Season) => {
    const seen = confirmed.seasonRatings.get(season.id);
    return !seen || seen.revision < resetAt || seen.value.hidden ? null : seen.value.rating;
  };
  const favourites = confirmed.favourites && confirmed.favourites.revision >= resetAt
    ? confirmed.favourites.value : { episode: null, season: null };
  const fields = confirmed.header ?? header;
  return {
    page, cataloguePage: state.cataloguePage ?? page, seasonCount: state.seasonCountObservation.value, revision: confirmed.status?.progressRevision ?? pageRevision,
    base, progress, ratingOf, seasonRating, favourites, headerRating: fields.rating, headerTake: fields.take,
    statusSaving: [...pending.values()].some(({ kind }) => kind === "status"),
  };
}
