"use client";

import { ArrowDown, Check, ChevronDown, Ellipsis } from "lucide-react";
import Link from "next/link";
import {
  useEffect, useId, useLayoutEffect, useMemo, useOptimistic, useRef, useState, useTransition, type FormEvent,
  type MouseEvent, type ReactNode, type Ref,
} from "react";
import {
  loadShowSeasonAction, markSeasonWatchedAction, rateSeasonAction, setShowStatusAction, tickEpisodeAction,
  tickUpToHereAction, tickUpToSeasonAction, untickEpisodeAction, untickFromHereAction,
} from "@/app/actions/entries";
import {
  CAUGHT_UP_ERROR, formatRating, Poster, QuoteMark, ratingProblem, ScoreRing, StatusIcon, statuses, titleMeta, UNAVAILABLE,
  type Status,
} from "@/app/library/badges";
import { useDelayedFlag, useNoHover } from "@/app/library/hooks";
import { WatchlistConfirm, type ConfirmAsk } from "@/app/library/watchlist-confirm";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { ShowFrame } from "./frame";
import { SeasonRowsSkeleton } from "./show-skeleton";
import type { ShowView } from "./types";

type Season = ShowView["seasons"][number];
type SeasonList = NonNullable<ShowView["openSeason"]>;
type Episode = SeasonList["episodes"][number];
type Tick = { id: number; seasonNumber: number; episodeNumber: number };
type Write = typeof tickEpisodeAction;
type WriteResult = Awaited<ReturnType<Write>>;

/** What the page shows of your progress: the ticks (by TMDB episode id) and the status, with any change this tab
 *  made on top until the refreshed page has it. */
type Progress = { ticks: Map<number, Tick>; status: Status };
type Change =
  | { kind: "tick"; episodes: Tick[] }
  | { kind: "untick"; episode: Tick }
  | { kind: "untick-from"; from: Tick }
  | { kind: "status"; status: Status; cleared?: boolean };

/** A change this tab saved, with the progress revision the server gave it. */
type Saved = { change: Change; revision: number };

/** A season's episodes, as far as this page has them, with the progress revision they were read at. */
type Loaded = { state: "loading" } | { state: "failed" } | { state: "ready"; list: SeasonList; revision: number };

// After "Next" scrolls the page, clicks on the ticks are ignored this long, so a double click can't tick the row now
// under the pointer (craft.md's double-click Ban).
const SCROLL_GUARD_MS = 400;
const SPECIALS = 0;

const SAVE_FAILED: Record<string, string> = {
  "title-unavailable": "TMDB isn't answering, try again in a minute.",
  "entry-not-found": "This show is no longer in your library.",
  "title-not-found": "TMDB no longer has this show.",
  "invalid-input": "Reload the page and try again.",
};
const CONNECTION = "Check your connection and try again.";

function failure(prefix: string, result: WriteResult | Awaited<ReturnType<typeof setShowStatusAction>> | null) {
  if (result && !result.ok && result.error === "caught-up") return CAUGHT_UP_ERROR;
  const reason = result && !result.ok ? SAVE_FAILED[result.error] : undefined;
  return `${prefix} ${reason ?? CONNECTION}`;
}

function apply(progress: Progress, change: Change): Progress {
  if (change.kind === "status") {
    return { status: change.status, ticks: change.cleared ? new Map() : progress.ticks };
  }
  const ticks = new Map(progress.ticks);
  if (change.kind === "untick" || change.kind === "untick-from") {
    let removed = false;
    for (const [id, tick] of progress.ticks) {
      const gone = change.kind === "untick" ? id === change.episode.id : byAiring(tick, change.from) >= 0;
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

/** A season's list read fresh from the server: its tick state replaces the page's for that season. */
function merge(progress: Progress, list: SeasonList): Progress {
  const ticks = new Map(progress.ticks);
  for (const [id, tick] of progress.ticks) if (tick.seasonNumber === list.seasonNumber) ticks.delete(id);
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
const code = ({ seasonNumber, episodeNumber }: Pick<Tick, "seasonNumber" | "episodeNumber">) =>
  `S${seasonNumber}E${episodeNumber}`;
const asTick = ({ id, seasonNumber, episodeNumber }: Episode): Tick => ({ id, seasonNumber, episodeNumber });

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const formatDate = (date: string) => dateFormat.format(new Date(`${date}T00:00:00Z`));

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

/** The show page (F5): your place in a show. Tick what you've watched, see where you are and what's next. */
export function ShowScreen({ show }: { show: ShowView }) {
  const { header } = show;
  const id = header.id;
  const title = header.title;
  const [, startWrite] = useTransition();
  // A status save locks the status buttons until its reply is in, as the library panel does: a quick second press
  // would race the first (Alvaro's preview, Dec 13).
  const [statusSaving, startStatus] = useTransition();

  // What this tab saved wins until the refreshed page arrives; from then on the server's page wins.
  const [saved, setSaved] = useState<Saved[]>([]);
  const [ratings, setRatings] = useState<Record<number, number | null>>({});
  const [seen, setSeen] = useState(show);
  const [loaded, setLoaded] = useState<Record<number, Loaded>>({});
  if (show !== seen) {
    // The page opens the next episode's season. When the refreshed page opens another one, the season it opened
    // before keeps its list here, so a season still expanded never waits on a list that isn't coming (AC13).
    const left = seen.openSeason;
    if (left && left.seasonNumber !== show.openSeason?.seasonNumber) {
      const kept: Loaded = { state: "ready", list: left, revision: seen.header.progressRevision };
      setLoaded((all) => (all[left.seasonNumber]?.state === "ready" ? all : { ...all, [left.seasonNumber]: kept }));
    }
    setSeen(show);
    setSaved([]);
    setRatings({});
  }

  // The page's ticks, then, in revision order, this tab's saves and any season read since that is newer than the
  // page (another tab's change); pending saves go on top (useOptimistic), so a checkbox never shows a stale state.
  const pageRevision = header.progressRevision;
  const base = useMemo(() => {
    const steps = [
      ...saved.map(({ change, revision }) => ({ revision, run: (now: Progress) => apply(now, change) })),
      ...Object.values(loaded).flatMap((one) =>
        one.state === "ready" && !one.list.unavailable && one.list.seasonNumber !== SPECIALS && one.revision > pageRevision
          ? [{ revision: one.revision, run: (now: Progress) => merge(now, one.list) }]
          : []),
    ];
    // A stable sort: at the same revision, this tab's save comes before a season read after it.
    return steps.sort((a, b) => a.revision - b.revision).reduce((now, step) => step.run(now), fromServer(show));
  }, [show, saved, loaded, pageRevision]);
  const [progress, change] = useOptimistic(base, apply);

  const [expanded, setExpanded] = useState<Set<number>>(
    () => new Set(show.openSeason ? [show.openSeason.seasonNumber] : []),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
  // "Mark season watched" and "Tick Up to Season" saving, by season ("mark-2", "upto-2"): one save per action (C11),
  // the button pending meanwhile (S-5).
  const busy = useRef(new Set<string>());
  const [busyNow, setBusyNow] = useState<ReadonlySet<string>>(new Set());
  const touch = useNoHover();
  // The season whose fold a pointer click just changed: only its chevron turns (no motion from the keyboard).
  const [turning, setTurning] = useState<number | null>(null);
  const focusTarget = useRef<number | null>(null); // "Next"'s episode, until its row is on the page
  const ticksIgnoredUntil = useRef(0);

  const listOf = (seasonNumber: number): Loaded | undefined =>
    show.openSeason?.seasonNumber === seasonNumber
      ? { state: "ready", list: show.openSeason, revision: pageRevision }
      : loaded[seasonNumber];

  // Every episode this page has, in airing order (regular seasons only).
  const known = useMemo(() => {
    const lists = [show.openSeason, ...Object.values(loaded).map((one) => (one.state === "ready" ? one.list : null))];
    const episodes = new Map<number, Episode>();
    for (const list of lists) {
      if (!list || list.seasonNumber === SPECIALS) continue;
      for (const episode of list.episodes) episodes.set(episode.id, episode);
    }
    return [...episodes.values()].sort(byAiring);
  }, [show.openSeason, loaded]);

  const ticks = [...progress.ticks.values()].sort(byAiring);
  const latest = show.unavailable ? null : ticks.at(-1) ?? null;
  const oneSeason = show.seasons.length === 1;
  const progressText = show.unavailable
    ? show.progress
    : latest && (oneSeason ? `Ep ${latest.episodeNumber}` : code(latest));
  const tickedCount = show.unavailable ? show.tickedCount : progress.ticks.size;
  const after = (episode: Tick) => !latest || byAiring(episode, latest) > 0;
  const next = show.unavailable ? null
    : known.find((episode) => episode.aired && !progress.ticks.has(episode.id) && after(episode))
      ?? (show.nextEpisode && !progress.ticks.has(show.nextEpisode.id) && after(show.nextEpisode) ? show.nextEpisode : null);

  // "Next" (and a season opened for it) focuses its row's tick once the row is on the page.
  useEffect(() => {
    if (focusTarget.current === null) return;
    const tick = document.getElementById(`show-ep-${focusTarget.current}`);
    if (!tick) return;
    focusTarget.current = null;
    tick.closest("li")?.scrollIntoView({ block: "center" });
    tick.focus({ preventScroll: true });
  });

  function setError(key: string, message: string | null) {
    setErrors((all) => {
      const rest = { ...all };
      delete rest[key];
      return message ? { ...rest, [key]: message } : rest;
    });
  }

  async function load(seasonNumber: number) {
    setLoaded((all) => (all[seasonNumber]?.state === "ready" ? all : { ...all, [seasonNumber]: { state: "loading" } }));
    const list = await loadShowSeasonAction(id, seasonNumber).catch(() => null);
    setLoaded((all) => {
      const current = all[seasonNumber];
      if (current?.state === "ready" && (!list || current.revision > list.progressRevision)) return all; // keep the newer
      return { ...all, [seasonNumber]: list ? { state: "ready", list, revision: list.progressRevision } : { state: "failed" } };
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
    setTurning(null);
    open(next.seasonNumber); // re-renders, so the effect above finds the row (now, or once its season loads)
  }

  /** Optimistic: the change shows at once and rolls back, with an error line under `key`, if the save fails.
   *  `done` runs once the reply is in. */
  function write(
    key: string, prefix: string, optimistic: Change, action: Write, fields: Record<string, string | number>,
    done?: (ok: boolean) => void,
  ) {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.set(name, String(value));
    setError(key, null);
    startWrite(async () => {
      change(optimistic);
      const result = await action(form).catch(() => null);
      startWrite(() => {
        if (result?.ok) {
          const revision = result.entry.progressRevision;
          setSaved((all) => [...all, { change: optimistic, revision },
            { change: { kind: "status", status: result.entry.status }, revision }]);
        } else setError(key, failure(prefix, result));
      });
      done?.(!!result?.ok);
    });
  }

  const ignoreClick = (event: MouseEvent) => {
    if (Date.now() < ticksIgnoredUntil.current) event.preventDefault();
  };

  function tickOne(episode: Episode) {
    const key = `ep-${episode.id}`;
    const prefix = `Couldn't save ${code(episode)}.`;
    const fields = { id, seasonNumber: episode.seasonNumber, tmdbEpisodeId: episode.id };
    if (progress.ticks.has(episode.id)) {
      write(key, prefix, { kind: "untick", episode: asTick(episode) }, untickEpisodeAction, fields);
    } else {
      write(key, prefix, { kind: "tick", episodes: [asTick(episode)] }, tickEpisodeAction, fields);
    }
  }

  function tickUpTo(episode: Episode) {
    const before = known.filter((one) => one.aired && byAiring(one, episode) <= 0).map(asTick);
    write(`ep-${episode.id}`, `Couldn't save ${code(episode)}.`, { kind: "tick", episodes: before }, tickUpToHereAction,
      { id, seasonNumber: episode.seasonNumber, tmdbEpisodeId: episode.id });
  }

  function untickFrom(episode: Episode) {
    write(`ep-${episode.id}`, `Couldn't save ${code(episode)}.`, { kind: "untick-from", from: asTick(episode) },
      untickFromHereAction, { id, seasonNumber: episode.seasonNumber, tmdbEpisodeId: episode.id });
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

  // Status only (C1): the server keeps the entry's current rating and take.
  function changeStatus(status: Status) {
    if (status === progress.status) return;
    const optimistic: Change = { kind: "status", status };
    setError("status", null);
    startStatus(async () => {
      change(optimistic);
      const result = await setShowStatusAction(id, status).catch(() => null);
      startStatus(() => {
        if (result?.ok) {
          const { status: now, progressRevision: revision } = result.entry;
          setSaved((all) => [...all, { change: { kind: "status", status: now, cleared: status === "watchlist" }, revision }]);
        } else if (result?.error === "confirm-needed") {
          const { tickCount, seasonRatingCount, progressRevision } = result;
          setAsk({ tickCount, seasonRatingCount, progressRevision });
        } else setError("status", failure("Couldn't change the status.", result));
      });
    });
  }

  function sendConfirmed(progressRevision: number) {
    return setShowStatusAction(id, "watchlist", progressRevision);
  }

  const rating = (season: Season) => (season.id in ratings ? ratings[season.id] : season.rating);
  const tickedIn = (seasonNumber: number) => ticks.filter((tick) => tick.seasonNumber === seasonNumber).length;

  // What each row action and Tick Up to Season would change (Q34, Q35): a season this page has loaded is read
  // episode by episode; one it hasn't is unticked while its ticks fall short of its episode count.
  const isUnticked = (episode: Episode) => episode.aired && !progress.ticks.has(episode.id);
  const seasonUnticked = (season: Season) => {
    const list = listOf(season.seasonNumber);
    if (list?.state === "ready" && !list.list.unavailable) return list.list.episodes.some(isUnticked);
    return season.aired && tickedIn(season.seasonNumber) < season.episodeCount;
  };
  const untickedBefore = (seasonNumber: number) =>
    show.seasons.some((season) => season.seasonNumber < seasonNumber && seasonUnticked(season));
  const rowActions = (episode: Episode, episodes: Episode[]) => ({
    tickUpTo: episode.aired && (untickedBefore(episode.seasonNumber)
      || episodes.some((one) => one.episodeNumber <= episode.episodeNumber && isUnticked(one))),
    untickFrom: episode.aired && !!ticks.length && byAiring(ticks.at(-1)!, episode) >= 0,
  });
  const rated = progress.status !== "watchlist";
  const headerRating = progress.status === "watchlist" ? null : header.rating;

  return (
    <ShowFrame>
      <div className="show-page">
        <section className="show-head" aria-labelledby="show-title">
          <div className="show-head-top">
            <Poster url={title?.posterUrl} name={title?.name} className="show-poster" />
            <div className="show-title-block">
              <div className="show-title-row">
                <div>
                  <h1 id="show-title" className="show-title">{title?.name ?? UNAVAILABLE}</h1>
                  {title && (
                    <p className="show-meta">
                      {titleMeta(title)}
                      {show.seasons.length > 0 && ` · ${plural(show.seasons.length, "season", "seasons")}`}
                    </p>
                  )}
                </div>
                <ScoreRing rating={headerRating} />
              </div>
              <div className="show-status">
                <ToggleGroup
                  aria-label="Status"
                  value={[progress.status]}
                  onValueChange={(value) => { if (value[0]) changeStatus(value[0] as Status); }}
                  className="lib-segments show-segments"
                  spacing={1}
                  disabled={statusSaving}
                >
                  {statuses.map(({ value, label }) => (
                    <ToggleGroupItem
                      key={value}
                      value={value}
                      className={cn("lib-segment", `lib-${value}`)}
                      data-composite-item-active={value === progress.status ? "" : undefined}
                    >
                      <StatusIcon status={value} />
                      {label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                {errors.status && <p role="alert" className="show-error">{errors.status}</p>}
              </div>
            </div>
          </div>
          {header.take && (
            <p className="show-take">
              <QuoteMark className="lib-quote" />
              {header.take}
            </p>
          )}
          <Link className={cn(buttonVariants({ variant: "outline" }), "show-edit")} href={`/library?entry=${id}`}>
            Edit rating and take
          </Link>
        </section>

        <div className="show-main">
          <section className="show-progress" aria-labelledby="show-progress">
            <div className="show-progress-text">
              <h2 id="show-progress" className="show-progress-title">
                {progressText ? `Watched up to ${progressText}` : "Not started yet"}
              </h2>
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
                rating={rated && season.aired ? rating(season) : undefined}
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
                onRated={(value) => setRatings((all) => ({ ...all, [season.id]: value }))}
                ignoreClick={ignoreClick}
                showId={id}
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
        </div>
      </div>

      <WatchlistConfirm
        ask={ask}
        send={sendConfirmed}
        onSaved={(entry) => setSaved((all) => [...all,
          { change: { kind: "status", status: entry.status, cleared: true }, revision: entry.progressRevision }])}
        onClose={() => setAsk(null)}
      />
    </ShowFrame>
  );
}

/** A season's list area: skeleton rows while it loads, the failure with Try again, or the rows. */
function SeasonBody({ list, onRetry, children }: {
  list: Loaded | undefined;
  onRetry: () => void;
  children: (list: SeasonList) => ReactNode;
}) {
  if (!list || list.state === "loading") return <SeasonRowsSkeleton count={3} />;
  if (list.state === "failed" || list.list.unavailable) {
    return (
      <div className="show-season-note">
        <p role="alert">
          {list.state === "failed"
            ? "Couldn't load this season. Check your connection and try again."
            : "Episode list unavailable right now"}
        </p>
        <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>
      </div>
    );
  }
  return children(list.list);
}

function SeasonCard({
  season, ticked, list, expanded, isTicked, nextId, rating, error, rowError, marking, upToSeason, tickingUpTo, rowActions,
  touch, turning, onToggle, onRetry, onTick, onTickUpTo, onUntickFrom, onTickUpToSeason, onMark, onRated, ignoreClick,
  showId,
}: {
  season: Season;
  ticked: number;
  list: Loaded | undefined;
  expanded: boolean;
  isTicked: (episode: Episode) => boolean;
  nextId: number | null;
  /** The season's rating, or undefined when it can't be rated (Watchlist, or nothing aired yet). */
  rating: number | null | undefined;
  error: string | undefined;
  rowError: (episode: Episode) => string | undefined;
  /** "Mark season watched" is saving. */
  marking: boolean;
  /** An earlier season has an unticked aired episode, so "Tick Up to Season" would change something (Q35), or its
   *  save is out. */
  upToSeason: boolean;
  /** "Tick Up to Season" is saving. */
  tickingUpTo: boolean;
  /** Which row actions would change something for an episode of this season (Q34). */
  rowActions: (episode: Episode, episodes: Episode[]) => Actions;
  /** No hover (touch): row actions go in a "⋯" menu. */
  touch: boolean;
  /** A pointer click just changed the fold, so the chevron turns; from the keyboard it doesn't move. */
  turning: boolean;
  onToggle: (byPointer: boolean) => void;
  onRetry: () => void;
  onTick: (episode: Episode) => void;
  onTickUpTo: (episode: Episode) => void;
  onUntickFrom: (episode: Episode) => void;
  onTickUpToSeason: () => void;
  onMark: () => void;
  onRated: (rating: number | null) => void;
  ignoreClick: (event: MouseEvent) => void;
  showId: string;
}) {
  const headingId = useId();
  const listId = useId();
  const rateId = useId();
  const [ratingEditing, setRatingEditing] = useState(false);
  const rateButton = useRef<HTMLButtonElement>(null);
  const { seasonNumber, episodeCount, airDate, aired } = season;
  const year = airDate?.slice(0, 4);
  const loadedList = list?.state === "ready" ? list.list : null;
  const airedLoaded = loadedList?.episodes.filter((episode) => episode.aired);
  const complete = airedLoaded
    ? airedLoaded.length > 0 && airedLoaded.every(isTicked)
    : episodeCount > 0 && ticked >= episodeCount;
  const expandable = episodeCount > 0;
  const summary = aired
    ? `${ticked} of ${episodeCount} watched${year ? ` · ${year}` : ""}`
    : `Not aired yet · ${episodeCount === 0 ? "no episodes listed" : plural(episodeCount, "episode listed", "episodes listed")}`;

  function closeRating() {
    setRatingEditing(false);
    rateButton.current?.focus();
  }

  return (
    <section
      className={cn("show-season", !aired && "show-season-unaired")}
      aria-labelledby={headingId}
      aria-busy={expanded && (!list || list.state === "loading") ? true : undefined}
    >
      <div className={cn("show-season-head", expandable && "show-season-head-toggle")}>
        <div className="show-season-name">
          <h3 id={headingId} className="show-season-title">
            {expandable ? (
              <button
                type="button"
                className="show-season-toggle"
                aria-expanded={expanded}
                aria-controls={listId}
                // A click with no pointer press is Enter or Space.
                onClick={(event) => onToggle(event.detail > 0)}
              >
                {season.name || `Season ${seasonNumber}`}
              </button>
            ) : (
              season.name || `Season ${seasonNumber}`
            )}
          </h3>
          <p className="show-season-summary">{summary}</p>
        </div>
        {aired ? (
          <div className="show-season-tools">
            {upToSeason && (
              <Button
                variant="outline"
                className="show-mark show-upto-season"
                aria-busy={tickingUpTo || undefined}
                onClick={(event) => { ignoreClick(event); if (!event.defaultPrevented && !tickingUpTo) onTickUpToSeason(); }}
              >
                <PendingDot pending={tickingUpTo} />
                <span>Tick Up to Season <span className="sr-only">{seasonNumber}</span></span>
              </Button>
            )}
            {rating !== undefined && (
              <RateButton
                ref={rateButton}
                seasonNumber={seasonNumber}
                rating={rating}
                open={ratingEditing}
                controls={rateId}
                onClick={() => setRatingEditing((open) => !open)}
              />
            )}
            {complete ? (
              <span className="show-all-watched">
                <span className="show-dot"><Check aria-hidden="true" strokeWidth={3.2} /></span>
                All watched
              </span>
            ) : (
              <Button
                variant="outline"
                className="show-mark"
                aria-busy={marking || undefined}
                onClick={(event) => { ignoreClick(event); if (!event.defaultPrevented && !marking) onMark(); }}
              >
                <PendingDot pending={marking} />
                <span>Mark season <span className="sr-only">{seasonNumber}</span> watched</span>
              </Button>
            )}
          </div>
        ) : (
          <p className="show-season-note-inline">Nothing to tick yet</p>
        )}
        {expandable && (
          <ChevronDown
            aria-hidden="true"
            className="show-chevron"
            data-open={expanded || undefined}
            data-instant={turning ? undefined : ""}
          />
        )}
      </div>
      {rating !== undefined && ratingEditing && (
        <SeasonRating id={rateId} season={season} rating={rating} showId={showId} onRated={onRated} onClose={closeRating} />
      )}
      {error && <p role="alert" className="show-error show-season-error">{error}</p>}
      {expandable && expanded && (
        <div id={listId}>
          <SeasonBody list={list} onRetry={onRetry}>
            {({ episodes }) => (
              <ol className="show-eps">
                {episodes.map((episode) => (
                  <EpisodeRow
                    key={episode.id}
                    episode={episode}
                    ticked={isTicked(episode)}
                    next={episode.id === nextId}
                    error={rowError(episode)}
                    actions={rowActions(episode, episodes)}
                    touch={touch}
                    onTick={() => onTick(episode)}
                    onTickUpTo={() => onTickUpTo(episode)}
                    onUntickFrom={() => onUntickFrom(episode)}
                    ignoreClick={ignoreClick}
                  />
                ))}
              </ol>
            )}
          </SeasonBody>
        </div>
      )}
    </section>
  );
}

/** The empty dot of "Mark season watched" and "Tick Up to Season"; while its save is out, a spinner in its place
 *  (after the spinner delay), so the label never moves. */
function PendingDot({ pending }: { pending: boolean }) {
  const showSpinner = useDelayedFlag(pending);
  return showSpinner
    ? <Spinner aria-hidden="true" role="presentation" aria-label={undefined} className="show-mark-spinner" />
    : <span className="show-dot" aria-hidden="true" />;
}

type Actions = { tickUpTo: boolean; untickFrom: boolean };

/** Each row keeps its place when ticked (S-4): tick, still, "S2E5 · Name" (wrapping in full) with the date line (the
 *  "Next" tag on it, its height kept on every row), the description, then the row actions, each only when it would
 *  change something (Q34). On a fine pointer they fade in on hover or focus within the row, in a column as wide as
 *  the longest, so nothing moves when they swap; once a pointer lands one, they stay hidden until it leaves, so the
 *  action that replaces it never sits under the pointer (craft.md's double-click Ban). On touch, a "⋯" menu. */
function EpisodeRow({ episode, ticked, next, error, actions, touch, onTick, onTickUpTo, onUntickFrom, ignoreClick }: {
  episode: Episode;
  ticked: boolean;
  next: boolean;
  error: string | undefined;
  actions: Actions;
  touch: boolean;
  onTick: () => void;
  onTickUpTo: () => void;
  onUntickFrom: () => void;
  ignoreClick: (event: MouseEvent) => void;
}) {
  const inputId = `show-ep-${episode.id}`;
  const label = code(episode);
  const row = useRef<HTMLLIElement>(null);
  const [quiet, setQuiet] = useState(false);
  // An action pressed from the keyboard that goes away with its own change hands focus to the row's tick.
  const refocus = useRef(false);
  useEffect(() => {
    const element = row.current;
    if (!refocus.current || !element || element.contains(document.activeElement)) return;
    refocus.current = false;
    if (!document.activeElement || document.activeElement === document.body) {
      element.querySelector<HTMLInputElement>("input.show-tick")?.focus();
    }
  });

  const press = (run: () => void) => (event: MouseEvent) => {
    ignoreClick(event);
    if (event.defaultPrevented) return;
    // A click with no pointer press is Enter or Space.
    if (event.detail > 0) setQuiet(true);
    else refocus.current = true;
    run();
  };

  return (
    <li
      ref={row}
      className={cn("show-ep", "show-ep-media", ticked && "show-ep-done", next && "show-ep-next",
        !episode.aired && "show-ep-unaired")}
      data-quiet={quiet || undefined}
      onPointerLeave={() => setQuiet(false)}
    >
      {/* The tick's 44px target: a click beside the circle ticks it too (the input itself takes the keyboard). */}
      <span
        className="show-tick-slot"
        onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.querySelector("input")?.click(); }}
      >
        <input
          id={inputId}
          type="checkbox"
          className="show-tick"
          checked={ticked}
          disabled={!episode.aired}
          onClick={ignoreClick}
          onChange={onTick}
        />
      </span>
      <Still key={episode.stillUrl} url={episode.stillUrl} episodeNumber={episode.episodeNumber} />
      <span className="show-ep-body">
        <label htmlFor={inputId} className="show-ep-title">
          <span className="show-ep-code">{label}</span> · {episode.name}
        </label>
        <span className="show-ep-date-line">
          <span className="show-ep-date">
            {episode.airDate === null
              ? "Air date not announced"
              : episode.aired ? formatDate(episode.airDate) : `Airs ${formatDate(episode.airDate)}`}
          </span>
          {next && <span className="show-tag">Next</span>}
        </span>
      </span>
      {episode.overview && <Description key={episode.overview} text={episode.overview} label={label} />}
      <span className="show-ep-actions" data-touch={touch || undefined}>
        {touch ? (
          (actions.tickUpTo || actions.untickFrom) && (
            <DropdownMenu>
              <DropdownMenuTrigger className="show-ep-more" aria-label={`${label} Actions`}>
                <Ellipsis aria-hidden="true" strokeWidth={2.6} />
              </DropdownMenuTrigger>
              {/* Over its own "⋯" (bottom right on bottom right), so the item picked leaves only "⋯" under the finger. */}
              <DropdownMenuContent className="show-ep-menu" side="top" align="end" sideOffset={-44}>
                {actions.tickUpTo && (
                  <DropdownMenuItem className="show-ep-menu-item" onClick={onTickUpTo}>Tick Up to Here</DropdownMenuItem>
                )}
                {actions.untickFrom && (
                  <DropdownMenuItem className="show-ep-menu-item" onClick={onUntickFrom}>Untick from Here</DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )
        ) : (
          <>
            {actions.tickUpTo && (
              <button type="button" className="show-upto" onClick={press(onTickUpTo)}>
                Tick Up to Here<span className="sr-only">, {label}</span>
              </button>
            )}
            {actions.untickFrom && (
              <button type="button" className="show-upto" onClick={press(onUntickFrom)}>
                Untick from Here<span className="sr-only">, {label}</span>
              </button>
            )}
          </>
        )}
      </span>
      {error && <p role="alert" className="show-error show-ep-error">{error}</p>}
    </li>
  );
}

/** The episode's TMDB still (decorative: the row's name says which episode), or a tile with its number when there is
 *  none or it fails to load. */
function Still({ url, episodeNumber }: { url: string | null; episodeNumber: number }) {
  const [failed, setFailed] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  // An error before hydration has no listener yet: a still that already failed shows the tile too.
  useEffect(() => {
    const element = image.current;
    if (element?.complete && element.currentSrc && element.naturalWidth === 0) setFailed(true);
  }, []);
  if (!url || failed) return <span className="show-still show-still-tile" aria-hidden="true">E{episodeNumber}</span>;
  // Plain images from TMDB's image server, no Next.js optimizer (Q45: no stored copies), as the posters.
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={image} className="show-still" src={url} alt="" decoding="async" loading="lazy" onError={() => setFailed(true)} />;
}

/** The description, cut to 2 lines; "More" / "Less" only when it's cut at this width, opening it in place. */
function Description({ text, label }: { text: string; label: string }) {
  const id = useId();
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const element = paragraph.current;
    if (!element) return;
    // Measured while folded only: open, the text shows in full, and "Less" stays.
    const measure = () => { if (!element.hasAttribute("data-open")) setCut(element.scrollHeight > element.clientHeight + 1); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="show-ep-about">
      <p id={id} ref={paragraph} className="show-ep-desc" data-open={open || undefined}>{text}</p>
      {cut && (
        <button
          type="button"
          className="show-desc-toggle"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((now) => !now)}
        >
          {open ? "Less" : "More"}<span className="sr-only">, {label}</span>
        </button>
      )}
    </div>
  );
}

/** "Rate season" in the season's tools: opens the rating editor in its own row under the head. */
function RateButton({ ref, seasonNumber, rating, open, controls, onClick }: {
  ref: Ref<HTMLButtonElement>;
  seasonNumber: number;
  rating: number | null;
  open: boolean;
  controls: string;
  onClick: () => void;
}) {
  return (
    <Button
      ref={ref}
      variant="outline"
      className={cn("show-rate", rating !== null && "show-rate-set")}
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      onClick={onClick}
    >
      {rating === null ? (
        <span>Rate season <span className="sr-only">{seasonNumber}</span></span>
      ) : (
        <span>Season <span className="sr-only">{seasonNumber} rating</span> <b className="show-rate-value">{formatRating(rating)}</b></span>
      )}
    </Button>
  );
}

/** The season rating editor (S-3): its own row under the season head, a visible "Season rating" label with the range
 *  (0.0–10.0), a typed box, pending while it saves, then the saved rating. */
function SeasonRating({ id, season, rating, showId, onRated, onClose }: {
  id: string;
  season: Season;
  rating: number | null;
  showId: string;
  onRated: (rating: number | null) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(() => (rating === null ? "" : formatRating(rating)));
  const [error, setError] = useState<string | null>(null);
  const [pending, startSave] = useTransition();
  const showSpinner = useDelayedFlag(pending);
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const n = season.seasonNumber;

  function save(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const problem = ratingProblem(text);
    if (problem) return setError(problem);
    const value = text.trim();
    const form = new FormData();
    form.set("id", showId);
    form.set("seasonNumber", String(n));
    form.set("tmdbSeasonId", String(season.id));
    form.set("rating", value);
    setError(null);
    startSave(async () => {
      const result = await rateSeasonAction(form).catch(() => null);
      startSave(() => {
        if (!result?.ok) return setError("Couldn't save the rating. Check your connection and try again.");
        const [whole, tenth = "0"] = value.split(".");
        onRated(value ? Number(whole) * 10 + Number(tenth) : null);
        onClose();
      });
    });
  }

  return (
    <form id={id} className="show-rate-form" onSubmit={save} noValidate>
      <div className="show-rate-labels">
        <label htmlFor={inputId} className="show-rate-label">Season{" "}<span className="sr-only">{n}</span> rating</label>
        <span id={hintId} className="show-rate-hint">0.0–10.0</span>
      </div>
      <div className="show-rate-controls">
        <Input
          id={inputId}
          // The editor opens from a click on "Rate season", so focus goes into it.
          autoFocus
          inputMode="decimal"
          autoComplete="off"
          placeholder="8.7"
          value={text}
          readOnly={pending}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Escape" && !pending) onClose(); }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${hintId} ${errorId}` : hintId}
          className="show-rate-input"
        />
        <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
          {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
          Save
        </Button>
        <Button type="button" variant="outline" disabled={pending} onClick={onClose}>Cancel</Button>
      </div>
      {error && <p id={errorId} role="alert" className="show-error show-rate-error">{error}</p>}
    </form>
  );
}

/** Specials, apart: listed but never ticked, rated or counted (R11). */
function Specials({ list, expanded, turning, onToggle, onRetry }: {
  list: Loaded | undefined;
  expanded: boolean;
  turning: boolean;
  onToggle: (byPointer: boolean) => void;
  onRetry: () => void;
}) {
  const listId = useId();
  return (
    <section className="show-apart" aria-labelledby="show-specials">
      <div className="show-apart-head">
        <h2 id="show-specials" className="show-apart-title">
          <button
            type="button"
            className="show-season-toggle"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={(event) => onToggle(event.detail > 0)}
          >
            Specials
          </button>
        </h2>
        <ChevronDown
          aria-hidden="true"
          className="show-chevron"
          data-open={expanded || undefined}
          data-instant={turning ? undefined : ""}
        />
      </div>
      <p className="show-apart-text">Extras outside the seasons. They don&apos;t count toward your progress.</p>
      {expanded && (
        <div id={listId} className="show-season" aria-busy={!list || list.state === "loading" ? true : undefined}>
          <SeasonBody list={list} onRetry={onRetry}>
            {({ episodes }) => (
              <ol className="show-eps">
                {episodes.map((episode) => (
                  <li key={episode.id} className={cn("show-ep", "show-ep-special")}>
                    <span className="show-ep-body">
                      <span className="show-ep-title">{`${code(episode)} · ${episode.name}`}</span>
                      <span className="show-ep-date">
                        {episode.airDate === null ? "Air date not announced" : formatDate(episode.airDate)}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </SeasonBody>
        </div>
      )}
    </section>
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
