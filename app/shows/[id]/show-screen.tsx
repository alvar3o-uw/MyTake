"use client";

import { ArrowDown, Grid3x3, List, Pencil } from "lucide-react";
import {
  useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useTransition, type ReactNode,
} from "react";
import { demoLookupMessage } from "@/app/_site/demo";
import {
  loadShowSeasonAction, markSeasonWatchedAction, saveEntryFieldAction, setFavouriteSeasonAction, setShowStatusAction,
  tickEpisodeAction, tickUpToHereAction, tickUpToSeasonAction, untickEpisodeAction, untickFromHereAction,
} from "@/app/actions/entries";
import {
  CAUGHT_UP_ERROR, Poster, QuoteMark, RATING_ERROR, StatusIcon, statuses, titleMeta,
  UNAVAILABLE, type Status,
} from "@/app/library/badges";
import { useDelayedFlag, useExpiring, useRowMenu } from "@/app/library/hooks";
import { ProgressLabel } from "@/app/library/progress-label";
import {
  confirmAsk, WatchedConfirm, WatchlistConfirm, type ConfirmAsk, type WatchedAsk,
} from "@/app/library/status-confirm";
import { Glide } from "@/components/glide";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { TickObservation } from "@/lib/dal";
import type { UntickConfirmation } from "@/lib/entry-input";
import { formatRating, normalizeRatingDecimal, parseRatingInput } from "@/lib/rating-input";
import { cn } from "@/lib/utils";
import { carriedShow } from "../carried";
import { ShowFrame } from "./frame";
import { SHOW_POSTER_SIZES } from "./poster-sizes";
import { TiePrompt, UntickConfirm, type SeasonTie, type UntickAsk } from "./prompts";
import {
  RatingContext, RatingsPanel, type EpisodeRef, type RatingControls,
} from "./ratings";
import {
  code, NO_EPISODES, plural, SeasonCard, Specials, type Click, type Episode, type Loaded, type Season, type SeasonList,
} from "./season-list";
import {
  asTick, byAiring, catalogueEpisodes, confirmWrite, emptyReconciliation, fetchedAt, needsSeasonRead, receivePage, receiveRead, reconcile,
  recoverRatingsGrid, retirePending,
  SPECIALS, type Change, type Confirmation, type ProgressEntry, type Reconciliation, type Tick,
} from "./reconcile";
import type { ShowView } from "./types";

type WriteResult = Awaited<ReturnType<typeof tickEpisodeAction | typeof untickEpisodeAction | typeof untickFromHereAction>>;
type WriteSuccess = Extract<WriteResult, { ok: true }>;
type WriteFailure = Extract<WriteResult, { ok: false }>;

type Catalogue = {
  order: number;
  lists: Record<number, Loaded>;
  requests: Record<number, { token: symbol; order: number; catalogueAt: number }>;
};

// After "Next" scrolls the page or "Tick Up to Season" moves the tools, pointer clicks on the ticks and actions are
// ignored this long, so a double click can't change the row now under the pointer (craft.md's double-click Ban); the
// keyboard is never ignored.
const SCROLL_GUARD_MS = 400;
// "Next" outlines its row this long, then the outline fades (AC11e).
const OUTLINE_MS = 1500;
// Watched's pop (AC11k): each tick pops for 200ms, the last starting 100ms after the first, so 300ms in all; the rows
// keep the attribute a little longer, then lose it, so a season folded and opened later doesn't pop again.
const POP_SPREAD_MS = 100;
const POP_CLEAR_MS = 400;
const TAKE_LIMIT = 500;

const SAVE_FAILED: Record<string, string> = {
  "title-unavailable": "TMDB isn't answering, try again in a minute.",
  "entry-not-found": "This show is no longer in your library.",
  "title-not-found": "TMDB no longer has this show.",
  "invalid-input": "Reload the page and try again.",
  "stale-progress": "Reload the page and try again.",
  "on-watchlist": "This show is on your Watchlist now. Reload the page.",
};
const CONNECTION = "Check your connection and try again.";

// A rated episode's untick waits for the server's confirm (AC4) instead of showing at once.
const NO_CHANGE: Change = { kind: "tick", episodes: [] };
type View = "seasons" | "ratings";

const scrollGuardUntil = () => Date.now() + SCROLL_GUARD_MS;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function failure(prefix: string, result: WriteResult | Awaited<ReturnType<typeof setShowStatusAction>> | null) {
  const limited = demoLookupMessage(result);
  if (limited) return limited;
  if (result && !result.ok && result.error === "caught-up") return CAUGHT_UP_ERROR;
  const reason = result && !result.ok ? SAVE_FAILED[result.error] : undefined;
  return `${prefix} ${reason ?? CONNECTION}`;
}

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
  const order = catalogue.order + 1;
  if (!list) return { ...catalogue, order };
  return receiveSeason({ ...catalogue, order }, list.seasonNumber, order, list);
}

/** An episode moved in TMDB belongs to its freshest observed list, including while both seasons are open. */
function seasonRows(lists: Catalogue["lists"], state: Reconciliation, accepted: ReturnType<typeof catalogueEpisodes>, baseTicks: ReadonlyMap<number, Tick>, ratingOf: (id: number) => number | null): Catalogue["lists"] {
  const seen = new Set<number>();
  const ordered = Object.entries(lists).sort(([, a], [, b]) => {
    if (a.state !== "ready") return b.state === "ready" ? 1 : 0;
    return b.state === "ready" ? compareCatalogue(b, a) : -1;
  });
  return Object.fromEntries(ordered.map(([number, loaded]) => {
    if (loaded.state !== "ready" || loaded.list.unavailable) return [number, loaded];
    const group = state.catalogueColumns.get(+number);
    const at = fetchedAt(loaded.list);
    if (+number !== SPECIALS && !group && at <= state.completeAt && !state.completeSeasons.has(+number)) {
      return [number, { ...loaded, list: { ...loaded.list, episodes: [] } }];
    }
    const oldRows = new Map(loaded.list.episodes.map(episode => [episode.id, episode]));
    const rows = group?.episodes && group.at > at ? group.episodes.map(episode => ({
      stillUrl: null, overview: null, ...oldRows.get(episode.id), ...episode, seasonNumber: +number,
      ticked: baseTicks.get(episode.id)?.seasonNumber === +number && baseTicks.get(episode.id)?.episodeNumber === episode.episodeNumber,
      rating: ratingOf(episode.id),
    })) : loaded.list.episodes;
    const episodes = rows.filter(episode => {
      const current = accepted.get(episode.id);
      if (group && group.at >= at && (!current || current.seasonNumber !== +number || current.episodeNumber !== episode.episodeNumber)) return false;
      if (current && current.at >= at && current.seasonNumber !== +number) return false;
      if (seen.has(episode.id)) return false;
      seen.add(episode.id);
      return true;
    });
    return [number, { ...loaded, list: { ...loaded.list, episodes } }];
  }));
}

/** The show page (F5): your place in a show. Tick what you've watched, see where you are and what's next. */
export function ShowScreen({ show: incoming }: { show: ShowView }) {
  const { header } = incoming;
  const id = header.id;
  const title = header.title;
  const [, startWrite] = useTransition();
  const [view, setView] = useState<View>("seasons");
  // Opened from the library's panel: the loading state had the header, so only the rest fades in, once.
  const [late, setLate] = useState(() => carriedShow()?.item.id === id);
  // Keep the latest tie's revision even after dismissal so a late observation cannot reopen an older prompt.
  const [tie, setTie] = useState<(SeasonTie & { dismissed?: boolean }) | null>(null);
  const [untickAsk, setUntickAsk] = useState<UntickAsk | null>(null);
  const [seen, setSeen] = useState(incoming);
  const [data, setData] = useState(() => ({
    reconciliation: receivePage(emptyReconciliation, incoming),
    catalogue: withOpenSeason({ order: 0, lists: {}, requests: {} }, incoming),
  }));
  if (incoming !== seen) {
    setSeen(incoming);
    setData((all) => ({
      reconciliation: receivePage({ ...all.reconciliation, catalogueOrder: all.catalogue.order }, incoming),
      catalogue: withOpenSeason(all.catalogue, incoming),
    }));
  }
  const updateReconciliation = (update: (state: Reconciliation) => Reconciliation) =>
    setData((all) => ({ ...all, reconciliation: update(all.reconciliation) }));
  const confirm = (write: Confirmation) => updateReconciliation((all) => confirmWrite(all, write));
  const { catalogue, reconciliation } = data;
  const { page: progressPage, cataloguePage, seasonCount, revision, base, progress, ratingOf, seasonRating, favourites, headerRating, headerTake, statusSaving } = useMemo(
    () => reconcile(incoming, reconciliation), [incoming, reconciliation],
  );
  const accepted = useMemo(() => catalogueEpisodes(reconciliation), [reconciliation]);
  const loaded = useMemo(() => seasonRows(catalogue.lists, reconciliation, accepted, base.ticks, ratingOf),
    [catalogue.lists, reconciliation, accepted, base.ticks, ratingOf]);
  const show = incoming.unavailable && progressPage.unavailable ? progressPage : cataloguePage;
  const grid = useMemo(
    () => recoverRatingsGrid(show.ratingsGrid, reconciliation),
    [show.ratingsGrid, reconciliation],
  );
  const seasonIdOf = (seasonNumber: number) => show.seasons.find((season) => season.seasonNumber === seasonNumber)?.id
    ?? (grid.favouriteSeason?.seasonNumber === seasonNumber ? grid.favouriteSeason.tmdbSeasonId : undefined);
  const isFavouriteSeason = (seasonNumber: number) =>
    favourites.season !== null && seasonIdOf(seasonNumber) === favourites.season;

  function rememberFavourites(entry: ProgressEntry) {
    confirm({ kind: "favourites", entry });
  }

  function beginEpisodeRating(episode: EpisodeRef, value: number | null): ReturnType<RatingControls["beginRating"]> {
    const retire = beginWrite(NO_CHANGE);
    return (result) => {
      const write = result && { kind: "episode-rating" as const, episode, value, entry: result.entry, coverage: result.coverage };
      retire(write ? NO_CHANGE : undefined, result?.coverage);
      if (write) confirm(write);
    };
  }

  const [expanded, setExpanded] = useState<Set<number>>(
    () => new Set(show.openSeason ? [show.openSeason.seasonNumber] : []),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [refusal, setRefusal] = useState<symbol | null>(null);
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
  const latest = ticks.at(-1) ?? null;
  const oneSeason = seasonCount === 1;
  const progressText = latest && (oneSeason ? `Ep ${latest.episodeNumber}` : code(latest));
  const tickedCount = progress.ticks.size;
  const seasons = show.seasons.map(season => {
    const group = reconciliation.catalogueColumns.get(season.seasonNumber);
    if (!group) return season;
    const members = [...accepted.values()].filter(episode => episode.seasonNumber === season.seasonNumber);
    const airedCount = members.filter(episode => episode.aired).length;
    return { ...season, aired: airedCount > 0, airedCount, episodeCount: members.length };
  });
  const complete = !show.unavailable && seasonCount === seasons.length && seasons.every(season => season.airedCount !== null);
  const total = complete ? seasons.reduce((sum, season) => sum + season.airedCount!, 0) : null;
  const airedCount = total !== null && total >= tickedCount ? total : null;
  const after = (episode: Tick) => !latest || byAiring(episode, latest) > 0;
  const pageNext = show.nextEpisode;
  const nextList = pageNext && listOf(pageNext.seasonNumber);
  const canUsePageNext = pageNext && !reconciliation.catalogueColumns.has(pageNext.seasonNumber) && (nextList?.state !== "ready" || nextList.list.unavailable)
    && !accepted.has(pageNext.id) && !known.some(({ id }) => id === pageNext.id);
  const available = new Map<number, Tick & { name: string; aired: boolean }>(known.map(episode => [episode.id, episode]));
  for (const episode of accepted.values()) {
    const previous = available.get(episode.id);
    // The accepted season membership and airing flag govern the candidate, even for a folded season.
    available.set(episode.id, { ...previous, ...episode, name: episode.name ?? previous?.name ?? (pageNext?.id === episode.id ? pageNext.name : "") });
  }
  const next = show.unavailable ? null : [...available.values(), ...(canUsePageNext ? [{ ...pageNext, aired: true }] : [])]
    .filter(episode => episode.aired && !progress.ticks.has(episode.id) && after(episode))
    .sort(byAiring)[0] ?? null;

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
    ticksIgnoredUntil.current = scrollGuardUntil();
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
    if (key === "status") setRefusal(message === CAUGHT_UP_ERROR ? Symbol() : null);
    setErrors((all) => {
      const rest = { ...all };
      delete rest[key];
      return message ? { ...rest, [key]: message } : rest;
    });
  }

  async function load(seasonNumber: number) {
    const token = Symbol();
    setData((all) => {
      const { catalogue } = all;
      const order = catalogue.order + 1;
      const catalogueAt = all.reconciliation.catalogueColumns.get(seasonNumber)?.at ?? 0;
      const current = catalogue.lists[seasonNumber];
      const lists: Catalogue["lists"] = current?.state === "ready" && !current.list.unavailable
        ? catalogue.lists : { ...catalogue.lists, [seasonNumber]: { state: "loading" } };
      return {
        ...all,
        catalogue: { order, lists, requests: { ...catalogue.requests, [seasonNumber]: { token, order, catalogueAt } } },
      };
    });
    const list = await loadShowSeasonAction(id, seasonNumber).catch(() => null);
    setData((all) => {
      const { catalogue, reconciliation } = all;
      const request = catalogue.requests[seasonNumber];
      if (request?.token !== token) return list ? { ...all, reconciliation: receiveRead(reconciliation, list, 0) } : all;
      const requests = { ...catalogue.requests };
      delete requests[seasonNumber];
      return {
        catalogue: receiveSeason({ ...catalogue, requests }, seasonNumber, request.order, list),
        reconciliation: list ? receiveRead(reconciliation, list, request.order) : reconciliation,
      };
    });
  }

  function open(seasonNumber: number) {
    setExpanded((all) => new Set(all).add(seasonNumber));
    const at = reconciliation.catalogueColumns.get(seasonNumber)?.at ?? 0;
    if (needsSeasonRead(listOf(seasonNumber), at, catalogue.requests[seasonNumber]?.catalogueAt)) void load(seasonNumber);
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
    ticksIgnoredUntil.current = scrollGuardUntil();
    focusTarget.current = next.id;
    setView("seasons");
    setOutlined(next.id);
    setTurning(null);
    open(next.seasonNumber); // re-renders, so the effect above finds the row (now, or once its season loads)
  }

  function beginWrite(change: Change) {
    const token = Symbol();
    updateReconciliation((all) => ({ ...all, pending: new Map(all.pending).set(token, change) }));
    return (acknowledged?: Change, coverage?: TickObservation[]) => updateReconciliation((all) => retirePending(all, token, acknowledged, coverage));
  }

  /** A reply swaps just this write's guess for the server's result or rolls it back. */
  function write<Success extends WriteSuccess>(
    key: string, prefix: string, optimistic: Change,
    action: (form: FormData) => Promise<Success | WriteFailure>, fields: Record<string, string | number>,
    done?: (ok: boolean) => void, unticking = false,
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
        const change: Change = unticking ? { kind: "untick", ids: [] } : NO_CHANGE;
        retire(change, result.coverage);
        confirm({ kind: "progress", change, entry: result.entry, coverage: result.coverage });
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

  function isTickedAt(episode: Episode) {
    const tick = progress.ticks.get(episode.id);
    return tick !== undefined && byAiring(tick, episode) === 0;
  }

  function tickOne(episode: Episode) {
    if (isTickedAt(episode)) return untick(episode);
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
      undefined, true, (result) => askUntick(result, (next) => untick(episode, next)));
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
      undefined, true,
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
      else setError(`season-${seasonNumber}`, demoLookupMessage(result) ?? `Couldn't save the favourite season. ${CONNECTION}`);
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
        if (ok) ticksIgnoredUntil.current = scrollGuardUntil();
        setBusy(key, false);
      });
  }

  function remainingAired() {
    if (airedCount === null) return null;
    const remaining = seasons.reduce((sum, season) => {
      if (!reconciliation.catalogueColumns.has(season.seasonNumber)) return sum + Math.max(0, season.airedCount! - tickedIn(season.seasonNumber));
      return sum + [...accepted.values()].filter(episode => episode.seasonNumber === season.seasonNumber && episode.aired && !progress.ticks.has(episode.id)).length;
    }, 0);
    // An optimistic tick can still fail, leaving Watched to fill what looked like a complete show.
    if (remaining === 0 && known.some(({ aired, id }) => aired && progress.ticks.has(id) && !base.ticks.has(id))) return null;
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
      if (result?.ok) {
        const write = statusConfirmation(result.entry, result.coverage);
        retire(write.change, result.coverage);
        confirm(write);
      } else if (result?.error === "confirm-needed") {
        retire();
        setAsk(confirmAsk(result));
      } else {
        retire();
        setError("status", failure("Couldn't change the status.", result));
      }
    });
  }

  function statusConfirmation(entry: ProgressEntry, coverage: TickObservation[] = []): Extract<Confirmation, { kind: "progress" }> {
    const { status } = entry;
    return {
      kind: "progress", entry, coverage,
      change: { kind: "status", status, cleared: status === "watchlist" },
    };
  }

  async function sendConfirmed(progressRevision: number, headerRevision: number) {
    const retire = beginWrite(NO_CHANGE);
    try {
      const result = await setShowStatusAction(id, "watchlist", progressRevision, headerRevision);
      retire(result.ok ? statusConfirmation(result.entry).change : undefined);
      return result;
    } catch (error) {
      retire();
      throw error;
    }
  }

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
    seasons.some((season) => season.seasonNumber < seasonNumber && seasonUnticked(season));
  const rowActions = (episode: Episode, episodes: Episode[]) => ({
    tickUpTo: episode.aired && (untickedBefore(episode.seasonNumber)
      || episodes.some((one) => one.episodeNumber <= episode.episodeNumber && isUnticked(one))),
    untickFrom: episode.aired && !!ticks.length && byAiring(ticks.at(-1)!, episode) >= 0,
  });
  // The editors stay until a Watchlist move is saved, not while it's pending or awaiting its confirm, so a draft
  // survives a cancelled move (M3).
  const rated = base.status !== "watchlist";
  useLayoutEffect(() => {
    if (!rated && focusedRating.current?.isConnected === false && document.activeElement === document.body) {
      currentStatus.current?.focus();
    }
  }, [rated]);
  const refused = errors.status === CAUGHT_UP_ERROR;
  // The refusal leaves after 3 s (AC12).
  const refusalLeaving = useExpiring(refused ? refusal : null, () => setErrors((all) => {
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
      if (needsSeasonRead(listOf(seasonNumber), 0, catalogue.requests[seasonNumber]?.catalogueAt)) void load(seasonNumber);
    };
  });
  const onOpen = useCallback((episode: EpisodeRef) => openRef.current(episode), []);
  const ratingControls: RatingControls = {
    showId: id,
    writable: rated && !show.unavailable && grid.source === "catalogue",
    ratingOf,
    favouriteEpisode: favourites.episode,
    nameOf: (episode) => accepted.get(episode.id)?.name ?? known.find((one) => one.id === episode.id)?.name
      ?? (grid.favouriteEpisode?.tmdbEpisodeId === episode.id ? grid.favouriteEpisode.name : null) ?? null,
    onOpen,
    beginRating: beginEpisodeRating,
    onFavourite: rememberFavourites,
  };

  // The label getShow derived (P4), while this page still agrees with it: Caught Up while Watched; New Episode and
  // New Season while Watching, until the next tick change.
  const ticksChanged = progress.ticks.size !== progressPage.ticks.length
    || progressPage.ticks.some(({ tmdbEpisodeId }) => !progress.ticks.has(tmdbEpisodeId));
  const serverLabel = progressPage.progressLabel;
  const label = serverLabel === "Caught up"
    ? (progress.status === "watched" ? serverLabel : null)
    : progress.status === "watching" && !ticksChanged ? serverLabel : null;

  const countText = !show.unavailable && seasonCount !== null && seasonCount > 0
    && ` · ${plural(seasonCount, "season", "seasons")}`;

  return (
    <ShowFrame>
      <div className="show-page" data-late={late || undefined} onAnimationEnd={(event) => {
        if (event.animationName === "show-late") setLate(false);
      }} onFocus={(event) => {
        const target = event.target;
        focusedRating.current = target.closest(".show-title-area, .show-rate-form, .show-rate") ? target : null;
      }}>
        <section className="show-head" aria-labelledby="show-title">
          <div className="show-head-top">
            <Poster url={title?.posterUrl} sizes={SHOW_POSTER_SIZES} name={title?.name} className="show-poster" />
            <div className="show-title-block">
              <HeaderRating
                rating={rated ? headerRating : undefined}
                showId={id}
                onSaved={(entry) => confirm({ kind: "header-rating", value: entry.rating, entry })}
              >
                <div>
                  <h1 id="show-title" className="show-title">{title?.name ?? UNAVAILABLE}</h1>
                  {title && (
                    <p className="show-meta">
                      {titleMeta(title)}
                      {countText && (late ? <span className="show-season-count">{countText}</span> : countText)}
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
                  <Glide pick={progress.status} />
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
            <HeaderTake take={headerTake} showId={id} onSaved={(entry) => confirm({ kind: "header-take", value: entry.take, entry })} />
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
            <Glide pick={view} />
          </TabsList>
          <section className="show-progress" aria-labelledby="show-progress">
            <div className="show-progress-text">
              <div className="show-progress-head">
                <h2 id="show-progress" className="show-progress-title">
                  {progressText ? `Watched Up to ${progressText}` : "Not Started Yet"}
                </h2>
                <ProgressLabel label={label} className="show-label" />
              </div>
              <p className="show-progress-line">
                {airedCount === null
                  ? plural(tickedCount, "episode ticked", "episodes ticked")
                  : `${tickedCount} of ${airedCount} aired episodes${show.specials ? " · specials not counted" : ""}`}
              </p>
            </div>
            {next && (
              <Button variant="outline" className="show-next" onClick={goNext}>
                <span className="show-next-label">Next: {code(next)} {next.name}</span>
                <ArrowDown aria-hidden="true" strokeWidth={2.4} />
              </Button>
            )}
            {airedCount !== null && airedCount > 0 && (
              <div
                className="show-track"
                role="progressbar"
                aria-label="Episodes watched"
                aria-valuemin={0}
                aria-valuemax={airedCount}
                aria-valuenow={tickedCount}
              >
                <i style={{ transform: `scaleX(${Math.min(1, tickedCount / airedCount)})` }} />
              </div>
            )}
          </section>

          <RatingContext value={ratingControls}>
          <TabsContent value="seasons" className="show-tabpanel">
          {show.unavailable ? (
            <TicksOnly ticks={ticks} note={show.lookupLimit?.message} />
          ) : (
            seasons.map((season) => (
              <SeasonCard
                key={season.id}
                season={season}
                ticked={tickedIn(season.seasonNumber)}
                list={listOf(season.seasonNumber)}
                expanded={expanded.has(season.seasonNumber)}
                isTicked={isTickedAt}
                nextId={next?.id ?? null}
                outlinedId={outlined}
                popDelay={(episode) => popping?.get(episode.id)}
                rating={rated ? seasonRating(season) : undefined}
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
                onRated={(observation, seasonTie, entry) => {
                  confirm({ kind: "season-rating", id: observation.id, value: observation.rating, entry, observation });
                  if (seasonTie) setTie((current) => current && current.progressRevision >= seasonTie.progressRevision
                    ? current : seasonTie);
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
              seasonRating={(season) => (rated ? seasonRating(season) : null)}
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
        onSaved={(entry) => confirm(statusConfirmation(entry))}
        onClose={() => setAsk(null)}
      />
      <UntickConfirm ask={untickAsk} onClose={() => setUntickAsk(null)} />
      <TiePrompt
        tie={tie && !tie.dismissed && tie.progressRevision >= revision ? tie : null}
        pick={(season, progressRevision) => setFavouriteSeasonAction(favouriteSeasonForm(season, progressRevision))}
        onSaved={rememberFavourites}
        onFailed={(result) => setError("status", failure("Couldn't save the favourite season.", result))}
        onClose={(closedRevision) => setTie((current) => current?.progressRevision === closedRevision
          ? { ...current, dismissed: true } : current)}
      />
    </ShowFrame>
  );
}

type FieldResult = Awaited<ReturnType<typeof saveEntryFieldAction>> | null;

/** Why a rating or take save failed: the field's own message for bad input, else what to do. */
function fieldFailure(result: FieldResult, invalid: string) {
  const limited = demoLookupMessage(result);
  if (limited) return limited;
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
  onSaved: (entry: ProgressEntry) => void;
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
        onSaved(result.entry);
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
  onSaved: (entry: ProgressEntry) => void;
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
        onSaved(result.entry);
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

/** TMDB down (R13, AC12), or the demo out of lookups (`note` says so): your ticks with their copied numbers, by season, the controls disabled. */
function TicksOnly({ ticks, note = NO_EPISODES }: { ticks: Tick[]; note?: string }) {
  const seasons = [...new Set(ticks.map((tick) => tick.seasonNumber))];
  return (
    <>
      <p role="status" className="show-unavailable">{note}</p>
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
