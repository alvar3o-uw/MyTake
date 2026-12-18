"use client";

import { ArrowDown, Check, Grid3x3, List, Pencil } from "lucide-react";
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useTransition, type ReactNode,
} from "react";
import {
  loadShowSeasonAction, markSeasonWatchedAction, saveEntryFieldAction, setFavouriteSeasonAction, setShowStatusAction,
  tickEpisodeAction, tickUpToHereAction, tickUpToSeasonAction, untickEpisodeAction, untickFromHereAction,
} from "@/app/actions/entries";
import {
  CAUGHT_UP_ERROR, Poster, QuoteMark, RATING_ERROR, StatusIcon, statuses, titleMeta,
  UNAVAILABLE, type Status,
} from "@/app/library/badges";
import { useDelayedFlag, useExpiring, useRowMenu } from "@/app/library/hooks";
import {
  confirmAsk, WatchedConfirm, WatchlistConfirm, type ConfirmAsk, type WatchedAsk,
} from "@/app/library/status-confirm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { ShowSeasonRead } from "@/lib/dal";
import type { UntickConfirmation } from "@/lib/entry-input";
import { formatRating, normalizeRatingDecimal, parseRatingInput } from "@/lib/rating-input";
import { cn } from "@/lib/utils";
import { ShowFrame } from "./frame";
import { TiePrompt, UntickConfirm, type SeasonTie, type UntickAsk } from "./prompts";
import {
  RatingContext, RatingsPanel, type EpisodeRef, type FavouriteEntry, type RatingControls, type SavedEntry,
} from "./ratings";
import {
  code, plural, SeasonCard, Specials, type Click, type Episode, type Loaded, type Season, type SeasonList,
} from "./season-list";
import type { ShowView } from "./types";

type Tick = { id: number; seasonNumber: number; episodeNumber: number };
type WriteResult = Awaited<ReturnType<typeof tickEpisodeAction | typeof untickEpisodeAction | typeof untickFromHereAction>>;
type WriteSuccess = Extract<WriteResult, { ok: true }>;
type WriteFailure = Extract<WriteResult, { ok: false }>;

/** What the page shows of your progress: the ticks (by TMDB episode id) and the status, with any change this tab
 *  made on top until the refreshed page has it. */
type Progress = { ticks: Map<number, Tick>; status: Status };
type Change =
  | { kind: "tick"; episodes: Tick[] }
  | { kind: "untick"; ids: number[] }
  | { kind: "untick-from"; from: Tick; except?: number[] }
  | { kind: "status"; status: Status; cleared?: boolean; episodes?: Tick[] };

type Version = Pick<ShowView["header"], "progressRevision" | "updatedAt">;
type Saved = { change: Change; entry: Version & { status: Status } };

/** An episode rating or the show's favourites as some read or save saw them, at that progress revision (AC15). */
type Observed<T> = { value: T; revision: number };
type Favourites = { episode: number | null; season: number | null };

type Catalogue = {
  order: number;
  lists: Record<number, Loaded>;
  reads: Record<number, ShowSeasonRead>;
  requests: Record<number, { token: symbol; order: number }>;
};

const compareVersion = (a: Version, b: Version) =>
  a.progressRevision - b.progressRevision || +a.updatedAt - +b.updatedAt;

// After "Next" scrolls the page or "Tick Up to Season" moves the tools, pointer clicks on the ticks and actions are
// ignored this long, so a double click can't change the row now under the pointer (craft.md's double-click Ban); the
// keyboard is never ignored.
const SCROLL_GUARD_MS = 400;
const SPECIALS = 0;
// "Next" outlines its row this long, then the outline fades (AC11e).
const OUTLINE_MS = 1500;
// Watched's pop (AC11k): each tick pops for 200ms, the last starting 100ms after the first, so 300ms in all; the rows
// keep the attribute a little longer, then lose it, so a season folded and opened later doesn't pop again.
const POP_SPREAD_MS = 100;
const POP_CLEAR_MS = 400;
// A label fades out over this long before it leaves the page (the CSS's 200ms).
const FADE_MS = 200;
const TAKE_LIMIT = 500;

const SAVE_FAILED: Record<string, string> = {
  "title-unavailable": "TMDB isn't answering, try again in a minute.",
  "entry-not-found": "This show is no longer in your library.",
  "title-not-found": "TMDB no longer has this show.",
  "invalid-input": "Reload the page and try again.",
  "on-watchlist": "This show is on your Watchlist now. Reload the page.",
};
const CONNECTION = "Check your connection and try again.";
const LABELS = { "Caught up": "Caught Up", "New episode": "New Episode", "New season": "New Season" } as const;
type Label = (typeof LABELS)[keyof typeof LABELS];

// A rated episode's untick waits for the server's confirm (AC4) instead of showing at once.
const NO_CHANGE: Change = { kind: "tick", episodes: [] };
type View = "seasons" | "ratings";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function failure(prefix: string, result: WriteResult | Awaited<ReturnType<typeof setShowStatusAction>> | null) {
  if (result && !result.ok && result.error === "caught-up") return CAUGHT_UP_ERROR;
  const reason = result && !result.ok ? SAVE_FAILED[result.error] : undefined;
  return `${prefix} ${reason ?? CONNECTION}`;
}

function apply(progress: Progress, change: Change): Progress {
  if (change.kind === "status") {
    const ticks = change.cleared ? new Map<number, Tick>() : new Map(progress.ticks);
    // Watched ticks every aired episode (AC11k): the ones this page has show at once.
    for (const episode of change.episodes ?? []) ticks.set(episode.id, episode);
    return { status: change.status, ticks };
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

const fetchedAt = (list: SeasonList) => list.fetchedAt?.getTime() ?? 0;
const compareCatalogue = (a: { list: SeasonList; order: number }, b: { list: SeasonList; order: number }) =>
  fetchedAt(a.list) - fetchedAt(b.list) || a.order - b.order;

/** Keep the freshest usable TMDB list, including when an action and a page arrive in reverse order. */
function receiveSeason(catalogue: Catalogue, season: number, order: number, list: SeasonList | null): Catalogue {
  const kept = catalogue.lists[season];
  if (kept?.state === "ready" && !kept.list.unavailable
    && (!list || list.unavailable || compareCatalogue({ list, order }, kept) < 0)) {
    return catalogue;
  }
  const loaded: Loaded = list ? { state: "ready", list, order } : { state: "failed" };
  return { ...catalogue, lists: { ...catalogue.lists, [season]: loaded } };
}

function withOpenSeason(catalogue: Catalogue, show: ShowView): Catalogue {
  const list = show.openSeason;
  if (!list) return catalogue;
  const order = catalogue.order + 1;
  return receiveSeason({ ...catalogue, order }, list.seasonNumber, order, list);
}

/** An episode moved in TMDB belongs to its freshest observed list, including while both seasons are open. */
function seasonRows(lists: Catalogue["lists"]): Catalogue["lists"] {
  const seen = new Set<number>();
  const ordered = Object.entries(lists).sort(([, a], [, b]) => {
    if (a.state !== "ready") return b.state === "ready" ? 1 : 0;
    return b.state === "ready" ? compareCatalogue(b, a) : -1;
  });
  return Object.fromEntries(ordered.map(([number, loaded]) => {
    if (loaded.state !== "ready" || loaded.list.unavailable) return [number, loaded];
    const episodes = loaded.list.episodes.filter(({ id }) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    return [number, { ...loaded, list: { ...loaded.list, episodes } }];
  }));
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

const byAiring = (a: Tick, b: Tick) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber;
const asTick = ({ id, seasonNumber, episodeNumber }: Episode): Tick => ({ id, seasonNumber, episodeNumber });

/** The show page (F5): your place in a show. Tick what you've watched, see where you are and what's next. */
export function ShowScreen({ show }: { show: ShowView }) {
  const { header } = show;
  const id = header.id;
  const title = header.title;
  const [, startWrite] = useTransition();
  // Each write keeps its own guess until its reply. Saved patches bridge the wait for the refreshed page.
  const [pending, setPending] = useState<ReadonlyMap<symbol, Change>>(new Map());
  const [saved, setSaved] = useState<Saved[]>([]);
  const statusSaving = [...pending.values()].some(({ kind }) => kind === "status");
  const [ratings, setRatings] = useState<Record<number, number | null>>({});
  const [entrySaved, setEntrySaved] = useState<{ rating?: number | null; take?: string | null }>({});
  // F6: the Seasons | Ratings switch (not in the URL), episode ratings and favourites saved here, and the prompts.
  const [view, setView] = useState<View>("seasons");
  const [savedRatings, setSavedRatings] = useState<ReadonlyMap<number, Observed<number | null>>>(new Map());
  const [savedFavourites, setSavedFavourites] = useState<Observed<Favourites> | null>(null);
  // The last Watchlist move confirmed here: every rating and favourite observed before it is gone (AC8). Kept on its own,
  // since the status patch leaves once the refreshed page arrives, and that page may not cover every season read.
  const [resetAt, setResetAt] = useState(-1);
  const [tie, setTie] = useState<SeasonTie | null>(null);
  const [untickAsk, setUntickAsk] = useState<UntickAsk | null>(null);
  const [seen, setSeen] = useState(show);
  const [catalogue, setCatalogue] = useState(() => withOpenSeason({ order: 0, lists: {}, reads: {}, requests: {} }, show));
  if (show !== seen) {
    setSeen(show);
    setCatalogue((all) => withOpenSeason(all, show));
    setSaved((all) => all.filter(({ entry }) => compareVersion(entry, header) > 0));
    setRatings({});
    setEntrySaved({});
  }

  const loaded = useMemo(() => seasonRows(catalogue.lists), [catalogue.lists]);
  const base = useMemo(() => {
    const pageRevision = show.header.progressRevision;
    const steps = [
      ...saved.filter(({ entry }) => compareVersion(entry, show.header) > 0)
        .map(({ change, entry }) => ({
          revision: entry.progressRevision,
          updatedAt: +entry.updatedAt,
          run: (now: Progress) => ({
            ...(entry.progressRevision > pageRevision ? apply(now, change) : now),
            status: entry.status,
          }),
        })),
      ...Object.values(catalogue.reads).flatMap((read) =>
        read.progressRevision > pageRevision
          ? [{ revision: read.progressRevision, updatedAt: Infinity, run: (now: Progress) => merge(now, read) }]
          : []),
    ];
    // At the same progress revision a season read's ticks supersede the write's local patch.
    return steps.sort((a, b) => a.revision - b.revision || a.updatedAt - b.updatedAt)
      .reduce((now, step) => step.run(now), fromServer(show));
  }, [show, saved, catalogue.reads]);
  const progress = [...pending.values()].reduce(apply, base);

  // Episode ratings and favourites (AC15): every read and save says what it saw at its progress revision, the newest
  // wins, so a late read never brings back a rating cleared here; a Watchlist move saved here clears all before it.
  const pageRevision = header.progressRevision;
  const grid = show.ratingsGrid;
  const clearedAt = resetAt;
  const observedRatings = useMemo(() => {
    const best = new Map<number, Observed<number | null>>();
    const see = (id: number, value: number | null, revision: number) => {
      const kept = best.get(id);
      if (!kept || revision >= kept.revision) best.set(id, { value, revision });
    };
    for (const column of show.ratingsGrid.columns) {
      for (const cell of column.cells) if (cell.state !== "unaired") see(cell.tmdbEpisodeId, cell.rating, pageRevision);
    }
    for (const one of show.openSeason?.episodes ?? []) see(one.id, one.rating, pageRevision);
    for (const read of Object.values(catalogue.reads)) {
      for (const one of read.episodes) see(one.id, one.rating, read.progressRevision);
    }
    for (const [id, { value, revision }] of savedRatings) see(id, value, revision);
    return best;
  }, [show, catalogue.reads, savedRatings, pageRevision]);
  const ratingOf = (episodeId: number) => {
    const seen = observedRatings.get(episodeId);
    return !seen || seen.revision < clearedAt ? null : seen.value;
  };
  const pageFavourites: Observed<Favourites> = {
    value: { episode: grid.favouriteEpisode?.tmdbEpisodeId ?? null, season: grid.favouriteSeason?.tmdbSeasonId ?? null },
    revision: pageRevision,
  };
  const latestFavourites = savedFavourites && savedFavourites.revision >= pageRevision ? savedFavourites : pageFavourites;
  const favourites = latestFavourites.revision < clearedAt ? { episode: null, season: null } : latestFavourites.value;
  const seasonIdOf = (seasonNumber: number) => show.seasons.find((season) => season.seasonNumber === seasonNumber)?.id
    ?? (grid.favouriteSeason?.seasonNumber === seasonNumber ? grid.favouriteSeason.tmdbSeasonId : undefined);
  const isFavouriteSeason = (seasonNumber: number) =>
    favourites.season !== null && seasonIdOf(seasonNumber) === favourites.season;

  function rememberRatings(ids: number[], value: number | null, revision: number) {
    setSavedRatings((all) => {
      const next = new Map(all);
      for (const one of ids) next.set(one, { value, revision });
      return next;
    });
  }

  function rememberFavourites(entry: FavouriteEntry) {
    setSavedFavourites({
      value: { episode: entry.favouriteEpisodeTmdbId ?? null, season: entry.favouriteSeasonTmdbId ?? null },
      revision: entry.progressRevision,
    });
  }

  // Rating an unticked episode ticks it (and may finish the show): the saved entry carries the status.
  function episodeRated(episode: EpisodeRef, value: number | null, entry: SavedEntry) {
    rememberRatings([episode.id], value, entry.progressRevision);
    setSaved((all) => [...all, { change: { kind: "tick", episodes: value === null ? [] : [episode] }, entry }]);
  }

  const [expanded, setExpanded] = useState<Set<number>>(
    () => new Set(show.openSeason ? [show.openSeason.seasonNumber] : []),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const latestWrite = useRef(new Map<string, symbol>());
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
  const [watchedAsk, setWatchedAsk] = useState<WatchedAsk | null>(null);
  // Dismiss the confirmation when Next hides this page in Activity.
  useLayoutEffect(() => () => setWatchedAsk(null), []);
  const focusedRating = useRef<HTMLElement | null>(null);
  const currentStatus = useRef<HTMLButtonElement>(null);
  const watchedStatus = useRef<HTMLButtonElement>(null);
  // "Mark Season Watched" and "Tick Up to Season" saving, by season ("mark-2", "upto-2"): one save per action (C11),
  // the button pending meanwhile (S-5).
  const busy = useRef(new Set<string>());
  const [busyNow, setBusyNow] = useState<ReadonlySet<string>>(new Set());
  const touch = useRowMenu();
  // The season whose fold a pointer click just changed: only its chevron turns (no motion from the keyboard).
  const [turning, setTurning] = useState<number | null>(null);
  const focusTarget = useRef<number | null>(null); // "Next"'s episode, until its row is on the page
  const ticksIgnoredUntil = useRef(0);
  const [outlined, setOutlined] = useState<number | null>(null); // "Next"'s row, outlined for OUTLINE_MS
  const [popping, setPopping] = useState<ReadonlyMap<number, number> | null>(null); // Watched's pop delays, by episode

  const listOf = (seasonNumber: number): Loaded | undefined => loaded[seasonNumber];

  // Every episode this page has, in airing order (regular seasons only).
  const known = useMemo(() => Object.values(loaded)
    .flatMap((one) => (one.state === "ready" && one.list.seasonNumber !== SPECIALS ? one.list.episodes : []))
    .sort(byAiring), [loaded]);

  const ticks = [...progress.ticks.values()].sort(byAiring);
  const latest = show.unavailable ? null : ticks.at(-1) ?? null;
  const oneSeason = show.seasons.length === 1;
  const progressText = show.unavailable
    ? show.progress
    : latest && (oneSeason ? `Ep ${latest.episodeNumber}` : code(latest));
  const tickedCount = show.unavailable ? show.tickedCount : progress.ticks.size;
  const after = (episode: Tick) => !latest || byAiring(episode, latest) > 0;
  const pageNext = show.nextEpisode;
  const nextList = pageNext && listOf(pageNext.seasonNumber);
  const canUsePageNext = pageNext && (nextList?.state !== "ready" || nextList.list.unavailable)
    && !known.some(({ id }) => id === pageNext.id) && !progress.ticks.has(pageNext.id) && after(pageNext);
  const next = show.unavailable ? null
    : known.find((episode) => episode.aired && !progress.ticks.has(episode.id) && after(episode))
      ?? (canUsePageNext ? pageNext : null);

  useEffect(() => {
    function cancelFocusMove() { focusTarget.current = null; }
    document.addEventListener("focusin", cancelFocusMove);
    return () => {
      document.removeEventListener("focusin", cancelFocusMove);
      cancelFocusMove();
    };
  }, []);

  // "Next" (and a season opened for it) scrolls to its row once it's on the page (smoothly, or at once under reduced
  // motion) and focuses its tick (AC11e).
  useEffect(() => {
    const id = focusTarget.current;
    if (id === null) return;
    const tick = document.getElementById(`show-ep-${id}`);
    if (!tick) return;
    focusTarget.current = null;
    ticksIgnoredUntil.current = Date.now() + SCROLL_GUARD_MS;
    tick.closest("li")?.scrollIntoView({ block: "center", behavior: reducedMotion() ? "instant" : "smooth" });
    tick.focus({ preventScroll: true });
  });
  // Its outline clears OUTLINE_MS after the row is on the page (its season may still be loading when Next is pressed).
  useEffect(() => {
    if (outlined === null || !document.getElementById(`show-ep-${outlined}`)) return;
    const timer = setTimeout(() => setOutlined(null), OUTLINE_MS);
    return () => clearTimeout(timer);
  }, [outlined, loaded]);
  useEffect(() => {
    if (!popping) return;
    const timer = setTimeout(() => setPopping(null), POP_CLEAR_MS);
    return () => clearTimeout(timer);
  }, [popping]);

  function setError(key: string, message: string | null) {
    setErrors((all) => {
      const rest = { ...all };
      delete rest[key];
      return message ? { ...rest, [key]: message } : rest;
    });
  }

  async function load(seasonNumber: number) {
    const token = Symbol();
    setCatalogue((all) => {
      const order = all.order + 1;
      const current = all.lists[seasonNumber];
      const lists: Catalogue["lists"] = current?.state === "ready" && !current.list.unavailable
        ? all.lists : { ...all.lists, [seasonNumber]: { state: "loading" } };
      return { ...all, order, lists, requests: { ...all.requests, [seasonNumber]: { token, order } } };
    });
    const list = await loadShowSeasonAction(id, seasonNumber).catch(() => null);
    setCatalogue((all) => {
      const request = all.requests[seasonNumber];
      if (request?.token !== token) return all;
      const requests = { ...all.requests };
      delete requests[seasonNumber];

      // A cached list may still carry newer progress. Keep that observation independent of the displayed rows.
      let reads = all.reads;
      const kept = reads[seasonNumber];
      if (seasonNumber !== SPECIALS && list && !list.unavailable
        && (!kept || (list.progressRevision - kept.progressRevision || fetchedAt(list) - fetchedAt(kept)) >= 0)) {
        reads = { ...reads, [seasonNumber]: list };
      }
      return receiveSeason({ ...all, requests, reads }, seasonNumber, request.order, list);
    });
  }

  function open(seasonNumber: number) {
    setExpanded((all) => new Set(all).add(seasonNumber));
    const current = listOf(seasonNumber);
    if (!current || current.state === "failed") void load(seasonNumber);
  }

  function toggle(seasonNumber: number, byPointer: boolean) {
    setTurning(byPointer ? seasonNumber : null);
    if (!expanded.has(seasonNumber)) return open(seasonNumber);
    setExpanded((all) => {
      const rest = new Set(all);
      rest.delete(seasonNumber);
      return rest;
    });
  }

  function goNext() {
    if (!next) return;
    ticksIgnoredUntil.current = Date.now() + SCROLL_GUARD_MS;
    focusTarget.current = next.id;
    setView("seasons");
    setOutlined(next.id);
    setTurning(null);
    open(next.seasonNumber); // re-renders, so the effect above finds the row (now, or once its season loads)
  }

  function beginWrite(change: Change) {
    const token = Symbol();
    setPending((all) => new Map(all).set(token, change));
    return (acknowledged?: Change) => setPending((all) => {
      const rest = new Map(all);
      if (acknowledged?.kind === "tick") {
        const ids = acknowledged.episodes.map(({ id }) => id);
        // Pending writes are in dispatch order. A saved tick supersedes older untick guesses for those episodes,
        // even after the saved patch is retired by a refreshed page.
        for (const [earlier, guess] of rest) {
          if (earlier === token) break;
          if (guess.kind === "untick") {
            rest.set(earlier, { ...guess, ids: guess.ids.filter((id) => !ids.includes(id)) });
          } else if (guess.kind === "untick-from") {
            rest.set(earlier, { ...guess, except: [...guess.except ?? [], ...ids] });
          }
        }
      }
      rest.delete(token);
      return rest;
    });
  }

  /** A reply swaps just this write's guess for the server's result or rolls it back. */
  function write<Success extends WriteSuccess>(
    key: string, prefix: string, optimistic: Change,
    action: (form: FormData) => Promise<Success | WriteFailure>, fields: Record<string, string | number>,
    done?: (ok: boolean) => void, acknowledged: (result: NoInfer<Success>) => Change = () => optimistic,
    refused?: (result: WriteFailure) => boolean,
  ) {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.set(name, String(value));
    const token = Symbol();
    latestWrite.current.set(key, token);
    setError(key, null);
    const retire = beginWrite(optimistic);
    startWrite(async () => {
      const result = await action(form).catch(() => null);
      if (result?.ok) {
        const change = acknowledged(result);
        retire(change);
        setSaved((all) => [...all, { change, entry: result.entry }]);
        // An untick takes its episodes' ratings with it (Q1).
        if (change.kind === "untick") rememberRatings(change.ids, null, result.entry.progressRevision);
      } else retire();
      if (latestWrite.current.get(key) === token) {
        latestWrite.current.delete(key);
        if (!result?.ok && !(result && refused?.(result))) setError(key, failure(prefix, result));
      }
      done?.(!!result?.ok);
    });
  }

  // Guard the pointer click before the label or tick slot forwards it as a click with detail 0.
  const blocked = (event: Click) => event.detail > 0 && Date.now() < ticksIgnoredUntil.current;

  function tickOne(episode: Episode) {
    if (progress.ticks.has(episode.id)) return untick(episode);
    write(`ep-${episode.id}`, `Couldn't save ${code(episode)}.`, { kind: "tick", episodes: [asTick(episode)] },
      tickEpisodeAction, { id, seasonNumber: episode.seasonNumber, tmdbEpisodeId: episode.id });
  }

  /** A "confirm-needed" reply (AC4): the confirm names the episode and its score, or counts the ratings; Untick sends the
   *  repeat with the server's confirmation, and a repeat refused again asks again with the new words. */
  function askUntick(result: WriteFailure, repeat: (confirmation: UntickConfirmation) => void) {
    if (result.error !== "confirm-needed" || !("confirmation" in result)) return false;
    const { confirmation } = result;
    const confirm = () => repeat(confirmation);
    if ("episodeLabel" in result) {
      setUntickAsk({ title: `Untick ${result.episodeLabel}?`, description: `Its rating ${formatRating(result.rating)} goes too.`, confirm });
    } else {
      const count = result.episodeRatingCount;
      setUntickAsk({
        title: `Untick ${plural(confirmation.tickIds.length, "episode", "episodes")}?`,
        description: `${count === 1 ? "1 rating goes" : `${count} ratings go`} too.`,
        confirm,
      });
    }
    return true;
  }

  function untick(episode: Episode, confirmation?: UntickConfirmation) {
    const change: Change = { kind: "untick", ids: [episode.id] };
    write(`ep-${episode.id}`, `Couldn't save ${code(episode)}.`,
      confirmation || ratingOf(episode.id) === null ? change : NO_CHANGE,
      (form) => untickEpisodeAction(form, confirmation), { id, seasonNumber: episode.seasonNumber, tmdbEpisodeId: episode.id },
      undefined, () => change, (result) => askUntick(result, (next) => untick(episode, next)));
  }

  function tickUpTo(episode: Episode) {
    const before = known.filter((one) => one.aired && byAiring(one, episode) <= 0).map(asTick);
    write(`ep-${episode.id}`, `Couldn't save ${code(episode)}.`, { kind: "tick", episodes: before }, tickUpToHereAction,
      { id, seasonNumber: episode.seasonNumber, tmdbEpisodeId: episode.id });
  }

  function untickFrom(episode: Episode, confirmation?: UntickConfirmation) {
    // The optimistic change guesses by airing order; the server says which ticks it deleted (M7). Over rated episodes
    // it waits for the server's confirm (AC4).
    const rated = ticks.some((tick) => byAiring(tick, episode) >= 0 && ratingOf(tick.id) !== null);
    write(`ep-${episode.id}`, `Couldn't save ${code(episode)}.`,
      confirmation || !rated ? { kind: "untick-from", from: asTick(episode) } : NO_CHANGE,
      (form) => untickFromHereAction(form, confirmation), { id, seasonNumber: episode.seasonNumber, tmdbEpisodeId: episode.id },
      undefined, (result) => ({ kind: "untick", ids: result.deletedTmdbEpisodeIds }),
      (result) => askUntick(result, (next) => untickFrom(episode, next)));
  }

  /** The season head's star (F6 AC5) and the tie prompt's pick (AC7, with the tie's revision). */
  function favouriteSeasonForm(season: { seasonNumber: number; tmdbSeasonId: number }, progressRevision?: number) {
    const form = new FormData();
    form.set("id", id);
    form.set("seasonNumber", String(season.seasonNumber));
    form.set("tmdbSeasonId", String(season.tmdbSeasonId));
    if (progressRevision !== undefined) form.set("progressRevision", String(progressRevision));
    return form;
  }

  function starSeason(season: Season) {
    const { seasonNumber } = season;
    const key = `fav-${seasonNumber}`;
    if (!setBusy(key, true)) return;
    setError(`season-${seasonNumber}`, null);
    startWrite(async () => {
      const result = await setFavouriteSeasonAction(favouriteSeasonForm({ seasonNumber, tmdbSeasonId: season.id })).catch(() => null);
      setBusy(key, false);
      if (result?.ok) rememberFavourites(result.entry);
      else setError(`season-${seasonNumber}`, `Couldn't save the favourite season. ${CONNECTION}`);
    });
  }

  /** Marks `key` busy; false when it already was (a second press while its save is out). */
  function setBusy(key: string, on: boolean) {
    if (on && busy.current.has(key)) return false;
    if (on) busy.current.add(key);
    else busy.current.delete(key);
    setBusyNow(new Set(busy.current));
    return true;
  }

  /** A season this page hasn't loaded has no episodes to show ticked at once, so its button stays pending until
   *  the save is in and the season's fresh ticks are read. */
  function markSeason(season: Season) {
    const { seasonNumber } = season;
    const key = `mark-${seasonNumber}`;
    if (!setBusy(key, true)) return;
    const list = listOf(seasonNumber);
    const ready = list?.state === "ready" && !list.list.unavailable ? list.list : null;
    const episodes = ready ? ready.episodes.filter(({ aired }) => aired).map(asTick) : [];
    write(`season-${seasonNumber}`, `Couldn't mark season ${seasonNumber} watched.`,
      { kind: "tick", episodes }, markSeasonWatchedAction,
      { id, seasonNumber, tmdbSeasonId: season.id },
      (ok) => void (ok && !ready ? load(seasonNumber) : Promise.resolve()).finally(() => setBusy(key, false)));
  }

  /** Ticks every aired episode of seasons 1 to N (P6). Seasons this page hasn't loaded show their ticks once the
   *  refreshed page is in, so the button stays pending until the reply; then it goes, and the tools that slide into
   *  its place ignore clicks for a moment (craft.md's double-click Ban). */
  function tickUpToSeason(season: Season) {
    const { seasonNumber } = season;
    const key = `upto-${seasonNumber}`;
    if (!setBusy(key, true)) return;
    const episodes = known.filter((one) => one.aired && one.seasonNumber <= seasonNumber).map(asTick);
    write(`season-${seasonNumber}`, `Couldn't tick up to season ${seasonNumber}.`, { kind: "tick", episodes },
      tickUpToSeasonAction, { id, seasonNumber, tmdbSeasonId: season.id },
      (ok) => {
        if (ok) ticksIgnoredUntil.current = Date.now() + SCROLL_GUARD_MS;
        setBusy(key, false);
      });
  }

  function remainingAired() {
    if (show.unavailable) return null;
    let remaining = 0;
    for (const season of show.seasons) {
      const list = listOf(season.seasonNumber);
      if (list?.state === "ready" && !list.list.unavailable) {
        remaining += list.list.episodes.filter(isUnticked).length;
      } else {
        if (season.airedCount === null) return null;
        remaining += Math.max(0, season.airedCount - tickedIn(season.seasonNumber));
      }
    }
    // An optimistic tick can still fail, leaving Watched to fill what looked like a complete show.
    if (remaining === 0 && known.some(({ aired, id }) => aired && progress.ticks.has(id) && !base.ticks.has(id))) {
      return null;
    }
    return remaining;
  }

  function pickStatus(status: Status) {
    if (status === "watched" && status !== progress.status) {
      const remaining = remainingAired();
      if (remaining !== 0) {
        setWatchedAsk({ remaining });
        return;
      }
    }
    changeStatus(status);
  }

  // Status only (C1): the server keeps the entry's current rating and take. Watched ticks the remaining aired
  // episodes this page has at once, each with a staggered pop (AC11k).
  function changeStatus(status: Status) {
    if (status === progress.status) return;
    const episodes = status === "watched"
      ? known.filter((episode) => episode.aired).map(asTick) : [];
    const optimistic: Change = { kind: "status", status, episodes };
    const unticked = episodes.filter(({ id }) => !progress.ticks.has(id));
    const step = POP_SPREAD_MS / Math.max(1, unticked.length - 1);
    if (unticked.length) setPopping(new Map(unticked.map(({ id }, index) => [id, Math.round(index * step)])));
    setError("status", null);
    const retire = beginWrite(optimistic);
    startWrite(async () => {
      const result = await setShowStatusAction(id, status).catch(() => null);
      retire();
      if (result?.ok) {
        acknowledgeStatus(result.entry, episodes);
      } else if (result?.error === "confirm-needed") {
        setAsk(confirmAsk(result));
      } else setError("status", failure("Couldn't change the status.", result));
    });
  }

  function acknowledgeStatus(entry: Saved["entry"], episodes: Tick[] = []) {
    const { status } = entry;
    const cleared = status === "watchlist";
    if (cleared) {
      setEntrySaved({});
      setResetAt((at) => Math.max(at, entry.progressRevision));
    }
    setSaved((all) => [...all, {
      change: { kind: "status", status, cleared, episodes: status === "watched" ? episodes : [] },
      entry,
    }]);
  }

  function sendConfirmed(progressRevision: number) {
    return setShowStatusAction(id, "watchlist", progressRevision);
  }

  const rating = (season: Season) => (season.id in ratings ? ratings[season.id] : season.rating);
  const tickedIn = (seasonNumber: number) => ticks.filter((tick) => tick.seasonNumber === seasonNumber).length;

  // What each row action and Tick Up to Season would change (Q34, Q35): a season this page has loaded is read
  // episode by episode; one it hasn't is unticked while its ticks fall short of its aired count (M5), or of its
  // episode count when TMDB didn't say how many aired.
  const isUnticked = (episode: Episode) => episode.aired && !progress.ticks.has(episode.id);
  const seasonUnticked = (season: Season) => {
    const list = listOf(season.seasonNumber);
    if (list?.state === "ready" && !list.list.unavailable) return list.list.episodes.some(isUnticked);
    return season.aired && tickedIn(season.seasonNumber) < (season.airedCount ?? season.episodeCount);
  };
  const untickedBefore = (seasonNumber: number) =>
    show.seasons.some((season) => season.seasonNumber < seasonNumber && seasonUnticked(season));
  const rowActions = (episode: Episode, episodes: Episode[]) => ({
    tickUpTo: episode.aired && (untickedBefore(episode.seasonNumber)
      || episodes.some((one) => one.episodeNumber <= episode.episodeNumber && isUnticked(one))),
    untickFrom: episode.aired && !!ticks.length && byAiring(ticks.at(-1)!, episode) >= 0,
  });
  // The editors stay until a Watchlist move is saved, not while it's pending or awaiting its confirm, so a draft
  // survives a cancelled move (M3).
  const rated = base.status !== "watchlist";
  const fieldsCleared = saved.some(({ change, entry }) =>
    change.kind === "status" && change.cleared && compareVersion(entry, header) > 0);
  const headerRating = "rating" in entrySaved ? entrySaved.rating ?? null : fieldsCleared ? null : header.rating;
  const headerTake = "take" in entrySaved ? entrySaved.take ?? null : fieldsCleared ? null : header.take;
  useLayoutEffect(() => {
    if (!rated && focusedRating.current?.isConnected === false && document.activeElement === document.body) {
      currentStatus.current?.focus();
    }
  }, [rated]);
  const refused = errors.status === CAUGHT_UP_ERROR;
  // The refusal leaves after 3 s (AC12).
  const refusalLeaving = useExpiring(refused ? errors : null, () => setErrors((all) => {
    if (all.status !== CAUGHT_UP_ERROR) return all;
    const rest = { ...all };
    delete rest.status;
    return rest;
  }));

  // What the table and the rating input share (one input for both views, Q2). The season read for an episode's
  // name is the same one Seasons makes when it opens.
  const openRef = useRef<(episode: EpisodeRef) => void>(() => {});
  useEffect(() => {
    openRef.current = ({ seasonNumber }) => {
      const list = listOf(seasonNumber);
      if (!list || list.state === "failed") void load(seasonNumber);
    };
  });
  const onOpen = useCallback((episode: EpisodeRef) => openRef.current(episode), []);
  const ratingControls: RatingControls = {
    showId: id,
    writable: rated && !show.unavailable && grid.source === "catalogue",
    ratingOf,
    favouriteEpisode: favourites.episode,
    nameOf: (episode) => known.find((one) => one.id === episode.id)?.name
      ?? (grid.favouriteEpisode?.tmdbEpisodeId === episode.id ? grid.favouriteEpisode.name : null) ?? null,
    onOpen,
    onRated: episodeRated,
    onFavourite: rememberFavourites,
  };

  // The label getShow derived (P4), while this page still agrees with it: Caught Up while Watched; New Episode and
  // New Season while Watching, until the next tick change.
  const ticksChanged = progress.ticks.size !== show.ticks.length
    || show.ticks.some(({ tmdbEpisodeId }) => !progress.ticks.has(tmdbEpisodeId));
  const serverLabel = show.progressLabel ? LABELS[show.progressLabel] : null;
  const label = serverLabel === "Caught Up"
    ? (progress.status === "watched" ? serverLabel : null)
    : progress.status === "watching" && !ticksChanged ? serverLabel : null;

  return (
    <ShowFrame>
      <div className="show-page" onFocus={(event) => {
        const target = event.target;
        focusedRating.current = target.closest(".show-title-area, .show-rate-form, .show-rate") ? target : null;
      }}>
        <section className="show-head" aria-labelledby="show-title">
          <div className="show-head-top">
            <Poster url={title?.posterUrl} name={title?.name} className="show-poster" />
            <div className="show-title-block">
              <HeaderRating
                rating={rated ? headerRating : undefined}
                showId={id}
                onSaved={(rating) => setEntrySaved((all) => ({ ...all, rating }))}
              >
                <div>
                  <h1 id="show-title" className="show-title">{title?.name ?? UNAVAILABLE}</h1>
                  {title && (
                    <p className="show-meta">
                      {titleMeta(title)}
                      {show.seasons.length > 0 && ` · ${plural(show.seasons.length, "season", "seasons")}`}
                    </p>
                  )}
                </div>
              </HeaderRating>
              <div className="show-status">
                <ToggleGroup
                  aria-label="Status"
                  value={[progress.status]}
                  onValueChange={(value) => { if (value[0]) pickStatus(value[0] as Status); }}
                  className="lib-segments show-segments"
                  data-refused={refused || undefined}
                  spacing={1}
                  disabled={statusSaving}
                >
                  {statuses.map(({ value, label }) => (
                    <ToggleGroupItem
                      key={value}
                      ref={value === progress.status ? currentStatus : value === "watched" ? watchedStatus : undefined}
                      value={value}
                      className={cn("lib-segment", `lib-${value}`)}
                      data-composite-item-active={value === progress.status ? "" : undefined}
                    >
                      <StatusIcon status={value} />
                      {label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                {errors.status && (
                  <p role="alert" className={cn("show-error", refused && "show-refusal")}
                    data-leaving={refusalLeaving || undefined}>
                    {errors.status}
                  </p>
                )}
              </div>
            </div>
          </div>
          {rated && (
            <HeaderTake take={headerTake} showId={id} onSaved={(take) => setEntrySaved((all) => ({ ...all, take }))} />
          )}
        </section>

        <Tabs value={view} onValueChange={(value) => setView(value as View)} className="show-main">
          <TabsList className="show-tabs" aria-label="Show view" activateOnFocus>
            <TabsTrigger value="seasons" className="show-tab">
              <List aria-hidden="true" strokeWidth={2.4} />
              Seasons
            </TabsTrigger>
            <TabsTrigger value="ratings" className="show-tab">
              <Grid3x3 aria-hidden="true" strokeWidth={2.4} />
              Ratings
            </TabsTrigger>
          </TabsList>
          <section className="show-progress" aria-labelledby="show-progress">
            <div className="show-progress-text">
              <div className="show-progress-head">
                <h2 id="show-progress" className="show-progress-title">
                  {progressText ? `Watched Up to ${progressText}` : "Not Started Yet"}
                </h2>
                <ProgressLabel label={label} />
              </div>
              <p className="show-progress-line">
                {show.unavailable || show.airedCount === null
                  ? plural(tickedCount, "episode ticked", "episodes ticked")
                  : `${tickedCount} of ${show.airedCount} aired episodes${show.specials ? " · specials not counted" : ""}`}
              </p>
            </div>
            {next && (
              <Button variant="outline" className="show-next" onClick={goNext}>
                <span className="show-next-label">Next: {code(next)} {next.name}</span>
                <ArrowDown aria-hidden="true" strokeWidth={2.4} />
              </Button>
            )}
            {!show.unavailable && show.airedCount !== null && show.airedCount > 0 && (
              <div
                className="show-track"
                role="progressbar"
                aria-label="Episodes watched"
                aria-valuemin={0}
                aria-valuemax={show.airedCount}
                aria-valuenow={tickedCount}
              >
                <i style={{ transform: `scaleX(${Math.min(1, tickedCount / show.airedCount)})` }} />
              </div>
            )}
          </section>

          <RatingContext value={ratingControls}>
          <TabsContent value="seasons" className="show-tabpanel">
          {show.unavailable ? (
            <TicksOnly ticks={ticks} />
          ) : (
            show.seasons.map((season) => (
              <SeasonCard
                key={season.id}
                season={season}
                ticked={tickedIn(season.seasonNumber)}
                list={listOf(season.seasonNumber)}
                expanded={expanded.has(season.seasonNumber)}
                isTicked={(episode) => progress.ticks.has(episode.id)}
                nextId={next?.id ?? null}
                outlinedId={outlined}
                popDelay={(episode) => popping?.get(episode.id)}
                rating={rated ? rating(season) : undefined}
                error={errors[`season-${season.seasonNumber}`]}
                rowError={(episode) => errors[`ep-${episode.id}`]}
                marking={busyNow.has(`mark-${season.seasonNumber}`)}
                upToSeason={untickedBefore(season.seasonNumber) || busyNow.has(`upto-${season.seasonNumber}`)}
                tickingUpTo={busyNow.has(`upto-${season.seasonNumber}`)}
                rowActions={rowActions}
                touch={touch}
                turning={turning === season.seasonNumber}
                onToggle={(byPointer) => toggle(season.seasonNumber, byPointer)}
                onRetry={() => void load(season.seasonNumber)}
                onTick={tickOne}
                onTickUpTo={tickUpTo}
                onUntickFrom={untickFrom}
                onTickUpToSeason={() => tickUpToSeason(season)}
                onMark={() => markSeason(season)}
                onRated={(value, seasonTie) => {
                  setRatings((all) => ({ ...all, [season.id]: value }));
                  if (seasonTie) setTie(seasonTie);
                }}
                blocked={blocked}
                showId={id}
                favourite={rated ? isFavouriteSeason(season.seasonNumber) : undefined}
                favouriteBusy={busyNow.has(`fav-${season.seasonNumber}`)}
                onFavourite={() => starSeason(season)}
              />
            ))
          )}

          {!show.unavailable && show.specials && (
            <Specials
              list={listOf(SPECIALS)}
              expanded={expanded.has(SPECIALS)}
              turning={turning === SPECIALS}
              onToggle={(byPointer) => toggle(SPECIALS, byPointer)}
              onRetry={() => void load(SPECIALS)}
            />
          )}
          </TabsContent>
          <TabsContent value="ratings" className="show-tabpanel">
            <RatingsPanel
              grid={grid}
              seasons={show.seasons}
              seasonRating={(season) => (rated ? rating(season) : null)}
              favouriteSeason={isFavouriteSeason}
              watchlist={!rated}
            />
          </TabsContent>
          </RatingContext>
        </Tabs>
      </div>

      <WatchedConfirm
        ask={watchedAsk}
        returnFocus={watchedStatus}
        onConfirm={() => changeStatus("watched")}
        onClose={() => setWatchedAsk(null)}
      />
      <WatchlistConfirm
        ask={ask}
        send={sendConfirmed}
        onSaved={acknowledgeStatus}
        onClose={() => setAsk(null)}
      />
      <UntickConfirm ask={untickAsk} onClose={() => setUntickAsk(null)} />
      <TiePrompt
        tie={tie}
        pick={(season, progressRevision) => setFavouriteSeasonAction(favouriteSeasonForm(season, progressRevision))}
        onSaved={rememberFavourites}
        onClose={() => setTie(null)}
      />
    </ShowFrame>
  );
}

type FieldResult = Awaited<ReturnType<typeof saveEntryFieldAction>> | null;

/** Why a rating or take save failed: the field's own message for bad input, else what to do. */
function fieldFailure(result: FieldResult, invalid: string) {
  if (result && !result.ok && result.error === "invalid-input") return invalid;
  const reason = result && !result.ok ? SAVE_FAILED[result.error] : undefined;
  return `Couldn't save. ${reason ?? CONNECTION}`;
}

/** Hands focus back to `target` once an editor closed by Escape, Cancel or a save has left the page, if focus left
 *  with it: focus that moved on meanwhile (the other editor, opened while a save was out) stays where it is (M3). */
function useFocusBack(open: boolean) {
  const target = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  useEffect(() => {
    if (open || !pending.current) return;
    pending.current = false;
    if (!document.activeElement || document.activeElement === document.body) target.current?.focus();
  }, [open]);
  return { target, focusBack: () => { pending.current = true; } };
}

/** The title row with the show's score ring, which is the rating editor (AC11d): click it to type a rating, Enter or
 *  Save (for keypads with no Return, M8) saves only the rating, Escape cancels, clicking away closes it without
 *  saving. "Rate" when unrated; no ring on Watchlist (`rating` undefined). Pending: the box keeps its value, locked, the spinner after 200ms; a failed save
 *  keeps it open with the value and the error. */
function HeaderRating({ rating, showId, onSaved, children }: {
  rating: number | null | undefined;
  showId: string;
  onSaved: (rating: number | null) => void;
  children: ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startSave] = useTransition();
  const showSpinner = useDelayedFlag(pending);
  const { target, focusBack } = useFocusBack(editing);
  const closed = useRef(false); // closed already, so the box's blur as it leaves does nothing
  const hintId = useId();
  const errorId = useId();

  if (editing && rating === undefined) setEditing(false);

  function open() {
    closed.current = false;
    setText(rating == null ? "" : formatRating(rating));
    setError(null);
    setTouched(false);
    setEditing(true);
  }

  function close(refocus: boolean) {
    closed.current = true;
    if (refocus) focusBack();
    setEditing(false);
  }

  function save() {
    if (pending) return;
    if (!touched) return close(true);
    const value = normalizeRatingDecimal(text);
    const parsed = parseRatingInput(value);
    if (parsed.kind === "invalid") return setError(RATING_ERROR);
    setError(null);
    startSave(async () => {
      const result = await saveEntryFieldAction(showId, "rating", value || null).catch(() => null);
      startSave(() => {
        if (!result?.ok) return setError(fieldFailure(result, RATING_ERROR));
        onSaved(parsed.kind === "valid" ? parsed.tenths : null);
        close(true);
      });
    });
  }

  return (
    <div
      className="show-title-area"
      onKeyDown={(event) => { if (editing && event.key === "Escape" && !pending) close(true); }}
      onBlur={(event) => {
        if (editing && !pending && !closed.current && !event.currentTarget.contains(event.relatedTarget)) close(false);
      }}
    >
      <div className="show-title-row">
        {children}
        {rating !== undefined && (editing ? (
          <span className="show-ring-edit">
            <Input
              aria-label="Your Rating"
              // The box opens from a click on the ring, so focus goes into it, its value selected.
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              inputMode="decimal"
              autoComplete="off"
              placeholder="8.7"
              value={text}
              readOnly={pending}
              aria-busy={pending || undefined}
              onChange={(event) => { setText(event.target.value); setTouched(true); }}
              onKeyDown={(event) => {
                if (event.key === "Enter") { event.preventDefault(); save(); }
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${hintId} ${errorId}` : hintId}
              className="show-ring-input"
            />
          </span>
        ) : rating === null ? (
          <button ref={target} type="button" className="lib-score show-ring show-ring-empty" onClick={open}>Rate</button>
        ) : (
          <button
            ref={target}
            type="button"
            className="lib-score show-ring"
            aria-label={`Your Rating, ${formatRating(rating)}. Edit Rating`}
            onClick={open}
          >
            <span>{formatRating(rating)}</span>
            <span className="show-ring-pencil" aria-hidden="true"><Pencil strokeWidth={2.4} /></span>
          </button>
        ))}
      </div>
      {editing && (
        // Under the box, so the title keeps its width.
        <div className="show-ring-foot">
          <p id={hintId} className="show-ring-hint">0.0–10.0, Enter to save, Esc to cancel</p>
          <Button
            type="button"
            size="sm"
            aria-label="Save Rating"
            disabled={pending}
            aria-busy={pending || undefined}
            // A tap keeps focus in the box (Safari doesn't focus a tapped button), so its blur doesn't close it.
            onMouseDown={(event) => event.preventDefault()}
            onClick={save}
          >
            {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
            Save
          </Button>
        </div>
      )}
      {editing && error && <p id={errorId} role="alert" className="show-error show-ring-error">{error}</p>}
    </div>
  );
}

/** The take bubble, which is the take editor (AC11d): click it for a textarea with Save and Cancel; Save sends only
 *  the take; Escape or Cancel closes it unsaved; clicking away leaves it open with the draft. "Add Your Take" when
 *  there's none. Pending: the box locked, Save busy with its label, the spinner after 200ms; a failed save keeps it open
 *  with the draft and the error. */
function HeaderTake({ take, showId, onSaved }: {
  take: string | null;
  showId: string;
  onSaved: (take: string | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startSave] = useTransition();
  const showSpinner = useDelayedFlag(pending);
  const { target, focusBack } = useFocusBack(editing);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const placeCaret = useRef(false);
  const countId = useId();
  const errorId = useId();
  const length = Array.from(text).length;
  const tooLong = "Keep it under 500 characters";

  useLayoutEffect(() => {
    const box = textarea.current;
    if (editing && box && placeCaret.current) {
      placeCaret.current = false;
      box.setSelectionRange(box.value.length, box.value.length);
    }
  }, [editing]);

  function open() {
    placeCaret.current = true;
    setText(take ?? "");
    setError(null);
    setTouched(false);
    setEditing(true);
  }

  function close() {
    focusBack();
    setEditing(false);
  }

  function save() {
    if (pending) return;
    if (!touched) return close();
    if (length > TAKE_LIMIT || text.includes("\0")) return setError(tooLong);
    setError(null);
    startSave(async () => {
      const result = await saveEntryFieldAction(showId, "take", text).catch(() => null);
      startSave(() => {
        if (!result?.ok) return setError(fieldFailure(result, tooLong));
        onSaved(text.trim() ? text : null);
        close();
      });
    });
  }

  if (!editing) {
    return take ? (
      <button ref={target} type="button" className="show-take show-take-btn" aria-label={`Your Take: ${take} Edit Take`} onClick={open}>
        <QuoteMark className="lib-quote" />
        {take}
        <span className="show-take-edit" aria-hidden="true"><Pencil strokeWidth={2.4} />Edit</span>
      </button>
    ) : (
      <button ref={target} type="button" className="show-take show-take-empty" onClick={open}>
        <QuoteMark className="lib-quote" />
        Add Your Take
      </button>
    );
  }

  return (
    // Escape cancels from anywhere in the editor, Save and Cancel included (M8).
    <div className="show-take-form" onKeyDown={(event) => { if (event.key === "Escape" && !pending) close(); }}>
      <div className="lib-take-box">
        <QuoteMark className="lib-take-quote" />
        <Textarea
          aria-label="Your Take"
          // The editor opens from a click on the take, so focus goes into it, the caret after the text.
          autoFocus
          ref={textarea}
          placeholder="What stayed with you?"
          value={text}
          readOnly={pending}
          onChange={(event) => { setText(event.target.value); setTouched(true); }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${countId} ${errorId}` : countId}
          className="lib-take-input"
        />
      </div>
      <div className="show-take-actions">
        <Button type="button" disabled={pending} aria-busy={pending || undefined} onClick={save}>
          {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
          Save
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={close}>Cancel</Button>
        <span id={countId} className="lib-counter" data-over={length > TAKE_LIMIT || undefined}>{length}/{TAKE_LIMIT}</span>
      </div>
      {error && <p id={errorId} role="alert" className="show-error">{error}</p>}
    </div>
  );
}

/** Caught Up (the calm "All Watched" look) or New Episode / New Season (the orange tint), beside the progress headline.
 *  On a state change it fades in or out (200ms); on load it's simply there (AC11i, AC11k). */
function ProgressLabel({ label }: { label: Label | null }) {
  const [shown, setShown] = useState(label);
  const [entering, setEntering] = useState(false);
  if (label && label !== shown) {
    setShown(label);
    setEntering(true);
  }
  useEffect(() => {
    if (label || !shown) return;
    const timer = setTimeout(() => setShown(null), FADE_MS);
    return () => clearTimeout(timer);
  }, [label, shown]);
  if (!shown) return null;
  const leaving = !label;
  return (
    <span
      className={cn("show-label", shown === "Caught Up" ? "show-label-calm" : "show-label-new")}
      data-enter={entering || undefined}
      data-leaving={leaving || undefined}
      aria-hidden={leaving || undefined}
    >
      {shown === "Caught Up" && <span className="show-dot"><Check aria-hidden="true" strokeWidth={3.2} /></span>}
      {shown}
    </span>
  );
}

/** TMDB down (R13, AC12): your ticks with their copied numbers, by season, the controls disabled. */
function TicksOnly({ ticks }: { ticks: Tick[] }) {
  const seasons = [...new Set(ticks.map((tick) => tick.seasonNumber))];
  return (
    <>
      <p role="status" className="show-unavailable">Episode list unavailable right now</p>
      {seasons.map((seasonNumber) => {
        const inSeason = ticks.filter((tick) => tick.seasonNumber === seasonNumber);
        return (
          <section key={seasonNumber} className="show-season" aria-labelledby={`show-ticks-${seasonNumber}`}>
            <div className="show-season-head">
              <div className="show-season-name">
                <h3 id={`show-ticks-${seasonNumber}`} className="show-season-title">Season {seasonNumber}</h3>
                <p className="show-season-summary">{plural(inSeason.length, "episode ticked", "episodes ticked")}</p>
              </div>
            </div>
            <ol className="show-eps">
              {inSeason.map((tick) => (
                <li key={tick.id} className={cn("show-ep", "show-ep-done")}>
                  <span className="show-tick-slot">
                    <input id={`show-ep-${tick.id}`} type="checkbox" className="show-tick" checked disabled readOnly />
                  </span>
                  <span className="show-ep-body">
                    <label htmlFor={`show-ep-${tick.id}`} className="show-ep-title">{code(tick)}</label>
                  </span>
                </li>
              ))}
            </ol>
          </section>
        );
      })}
    </>
  );
}
