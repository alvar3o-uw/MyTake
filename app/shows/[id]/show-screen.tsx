"use client";

import { ArrowDown, Check, ChevronDown } from "lucide-react";
import Link from "next/link";
import {
  useEffect, useId, useMemo, useOptimistic, useRef, useState, useTransition, type FormEvent, type MouseEvent,
  type ReactNode,
} from "react";
import {
  loadShowSeasonAction, markSeasonWatchedAction, rateSeasonAction, tickEpisodeAction, tickUpToHereAction,
  untickEpisodeAction, updateEntryAction,
} from "@/app/actions/entries";
import {
  formatRating, Poster, QuoteMark, ratingProblem, ScoreRing, StatusIcon, statuses, titleMeta, UNAVAILABLE, type Status,
} from "@/app/library/badges";
import { useDelayedFlag } from "@/app/library/hooks";
import { WatchlistConfirm, type ConfirmAsk } from "@/app/library/watchlist-confirm";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { ShowFrame } from "./frame";
import { SeasonRowsSkeleton, ShowSkeleton } from "./show-skeleton";
import type { ShowView } from "./types";

export { ShowSkeleton };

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
  | { kind: "status"; status: Status; cleared?: boolean };

/** A season's episodes, as far as this page has them. */
type Loaded = { state: "loading" } | { state: "failed" } | { state: "ready"; list: SeasonList };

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

function failure(prefix: string, result: WriteResult | Awaited<ReturnType<typeof updateEntryAction>> | null) {
  const reason = result && !result.ok ? SAVE_FAILED[result.error] : undefined;
  return `${prefix} ${reason ?? CONNECTION}`;
}

function apply(progress: Progress, change: Change): Progress {
  if (change.kind === "status") {
    return { status: change.status, ticks: change.cleared ? new Map() : progress.ticks };
  }
  const ticks = new Map(progress.ticks);
  if (change.kind === "untick") {
    const removed = ticks.delete(change.episode.id);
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

  // What this tab saved wins until the refreshed page arrives; from then on the server's page wins.
  const [saved, setSaved] = useState<Change[]>([]);
  const [ratings, setRatings] = useState<Record<number, number | null>>({});
  const [seen, setSeen] = useState(show);
  if (show !== seen) {
    setSeen(show);
    setSaved([]);
    setRatings({});
  }
  const base = useMemo(() => saved.reduce(apply, fromServer(show)), [show, saved]);
  const [progress, change] = useOptimistic(base, apply);

  const [loaded, setLoaded] = useState<Record<number, Loaded>>({});
  const [expanded, setExpanded] = useState<Set<number>>(
    () => new Set(show.openSeason ? [show.openSeason.seasonNumber] : []),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [ask, setAsk] = useState<ConfirmAsk | null>(null);
  const focusTarget = useRef<number | null>(null); // "Next"'s episode, until its row is on the page
  const ticksIgnoredUntil = useRef(0);

  const listOf = (seasonNumber: number): Loaded | undefined =>
    show.openSeason?.seasonNumber === seasonNumber
      ? { state: "ready", list: show.openSeason }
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
  const serverLatest = show.ticks.at(-1)?.seasonNumber ?? 0;
  const newSeason = show.newSeason && progress.status === "watched" && (latest?.seasonNumber ?? 0) <= serverLatest;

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
    setLoaded((all) => ({ ...all, [seasonNumber]: { state: "loading" } }));
    const list = await loadShowSeasonAction(id, seasonNumber).catch(() => null);
    setLoaded((all) => ({ ...all, [seasonNumber]: list ? { state: "ready", list } : { state: "failed" } }));
  }

  function open(seasonNumber: number) {
    setExpanded((all) => new Set(all).add(seasonNumber));
    const current = listOf(seasonNumber);
    if (!current || current.state === "failed") void load(seasonNumber);
  }

  function toggle(seasonNumber: number) {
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
    open(next.seasonNumber); // re-renders, so the effect above finds the row (now, or once its season loads)
  }

  /** Optimistic: the change shows at once and rolls back, with an error line under `key`, if the save fails. */
  function write(key: string, prefix: string, optimistic: Change, action: Write, fields: Record<string, string | number>) {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.set(name, String(value));
    setError(key, null);
    startWrite(async () => {
      change(optimistic);
      const result = await action(form).catch(() => null);
      startWrite(() => {
        if (result?.ok) setSaved((all) => [...all, optimistic, { kind: "status", status: result.entry.status }]);
        else setError(key, failure(prefix, result));
      });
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

  function markSeason(season: Season) {
    const list = listOf(season.seasonNumber);
    const episodes = list?.state === "ready" ? list.list.episodes.filter(({ aired }) => aired).map(asTick) : [];
    write(`season-${season.seasonNumber}`, `Couldn't mark season ${season.seasonNumber} watched.`,
      { kind: "tick", episodes }, markSeasonWatchedAction,
      { id, seasonNumber: season.seasonNumber, tmdbSeasonId: season.id });
  }

  function statusFields(status: Status) {
    const form = new FormData();
    form.set("id", id);
    form.set("status", status);
    if (status !== "watchlist") form.set("rating", header.rating === null ? "" : formatRating(header.rating));
    form.set("take", header.take ?? "");
    return form;
  }

  function changeStatus(status: Status) {
    if (status === progress.status) return;
    const optimistic: Change = { kind: "status", status };
    setError("status", null);
    startWrite(async () => {
      change(optimistic);
      const result = await updateEntryAction(statusFields(status)).catch(() => null);
      startWrite(() => {
        if (result?.ok) setSaved((all) => [...all, { kind: "status", status: result.entry.status, cleared: status === "watchlist" }]);
        else if (result?.error === "confirm-needed") {
          const { tickCount, seasonRatingCount, progressRevision } = result;
          setAsk({ tickCount, seasonRatingCount, progressRevision });
        } else setError("status", failure("Couldn't change the status.", result));
      });
    });
  }

  function sendConfirmed(progressRevision: number) {
    const form = statusFields("watchlist");
    form.set("progressRevision", String(progressRevision));
    return updateEntryAction(form);
  }

  const rating = (season: Season) => (season.id in ratings ? ratings[season.id] : season.rating);
  const tickedIn = (seasonNumber: number) => ticks.filter((tick) => tick.seasonNumber === seasonNumber).length;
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
            {newSeason && <span className="show-tag">New season</span>}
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
                onToggle={() => toggle(season.seasonNumber)}
                onRetry={() => void load(season.seasonNumber)}
                onTick={tickOne}
                onTickUpTo={tickUpTo}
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
              onToggle={() => toggle(SPECIALS)}
              onRetry={() => void load(SPECIALS)}
            />
          )}
        </div>
      </div>

      <WatchlistConfirm
        ask={ask}
        send={sendConfirmed}
        onSaved={(entry) => setSaved((all) => [...all, { kind: "status", status: entry.status, cleared: true }])}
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
  season, ticked, list, expanded, isTicked, nextId, rating, error, rowError, onToggle, onRetry, onTick, onTickUpTo,
  onMark, onRated, ignoreClick, showId,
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
  onToggle: () => void;
  onRetry: () => void;
  onTick: (episode: Episode) => void;
  onTickUpTo: (episode: Episode) => void;
  onMark: () => void;
  onRated: (rating: number | null) => void;
  ignoreClick: (event: MouseEvent) => void;
  showId: string;
}) {
  const headingId = useId();
  const listId = useId();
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
              <button type="button" className="show-season-toggle" aria-expanded={expanded} aria-controls={listId} onClick={onToggle}>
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
            {rating !== undefined && (
              <SeasonRating season={season} rating={rating} showId={showId} onRated={onRated} />
            )}
            {complete ? (
              <span className="show-all-watched">
                <span className="show-dot"><Check aria-hidden="true" strokeWidth={3.2} /></span>
                All watched
              </span>
            ) : (
              <Button variant="outline" className="show-mark" onClick={(event) => { ignoreClick(event); if (!event.defaultPrevented) onMark(); }}>
                <span className="show-dot" aria-hidden="true" />
                <span>Mark season <span className="sr-only">{seasonNumber}</span> watched</span>
              </Button>
            )}
          </div>
        ) : (
          <p className="show-season-note-inline">Nothing to tick yet</p>
        )}
        {expandable && <ChevronDown aria-hidden="true" className="show-chevron" data-open={expanded || undefined} />}
      </div>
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
                    onTick={() => onTick(episode)}
                    onTickUpTo={() => onTickUpTo(episode)}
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

function EpisodeRow({ episode, ticked, next, error, onTick, onTickUpTo, ignoreClick }: {
  episode: Episode;
  ticked: boolean;
  next: boolean;
  error: string | undefined;
  onTick: () => void;
  onTickUpTo: () => void;
  ignoreClick: (event: MouseEvent) => void;
}) {
  const inputId = `show-ep-${episode.id}`;
  const label = code(episode);
  return (
    <li className={cn("show-ep", ticked && "show-ep-done", next && "show-ep-next", !episode.aired && "show-ep-unaired")}>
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
      <span className="show-ep-body">
        <label htmlFor={inputId} className="show-ep-title">
          <span className="show-ep-code">{label}</span> · {episode.name}
        </label>
        <span className="show-ep-date">
          {episode.airDate === null
            ? "Air date not announced"
            : episode.aired ? formatDate(episode.airDate) : `Airs ${formatDate(episode.airDate)}`}
        </span>
      </span>
      {next && <span className="show-tag">Next</span>}
      {episode.aired && (
        <button
          type="button"
          className="show-upto"
          // Hidden, not removed, once ticked: the row never changes shape under the pointer.
          style={ticked ? { visibility: "hidden" } : undefined}
          onClick={(event) => { ignoreClick(event); if (!event.defaultPrevented) onTickUpTo(); }}
        >
          <span className="show-upto-verb">Tick</span> up to here<span className="sr-only">, {label}</span>
        </button>
      )}
      {error && <p role="alert" className="show-error show-ep-error">{error}</p>}
    </li>
  );
}

/** "Rate season": a typed 0.0–10.0 box opening in place; pending while it saves, then the saved rating. */
function SeasonRating({ season, rating, showId, onRated }: {
  season: Season;
  rating: number | null;
  showId: string;
  onRated: (rating: number | null) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startSave] = useTransition();
  const showSpinner = useDelayedFlag(pending);
  const errorId = useId();
  const n = season.seasonNumber;

  function begin() {
    setText(rating === null ? "" : formatRating(rating));
    setError(null);
    setEditing(true);
  }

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
        setEditing(false);
      });
    });
  }

  if (!editing) {
    return (
      <Button variant="outline" className={cn("show-rate", rating !== null && "show-rate-set")} onClick={begin}>
        {rating === null ? (
          <span>Rate season <span className="sr-only">{n}</span></span>
        ) : (
          <span>Season <span className="sr-only">{n} rating</span> <b className="show-rate-value">{formatRating(rating)}</b></span>
        )}
      </Button>
    );
  }

  return (
    <form className="show-rate-form" onSubmit={save} noValidate>
      <Input
        // The box opens from a click on "Rate season", so focus goes into it.
        autoFocus
        aria-label={`Season ${n} rating`}
        inputMode="decimal"
        autoComplete="off"
        placeholder="8.7"
        value={text}
        readOnly={pending}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape" && !pending) setEditing(false); }}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className="show-rate-input"
      />
      <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
        {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
        Save
      </Button>
      <Button type="button" variant="outline" disabled={pending} onClick={() => setEditing(false)}>Cancel</Button>
      {error && <p id={errorId} role="alert" className="show-error show-rate-error">{error}</p>}
    </form>
  );
}

/** Specials, apart: listed but never ticked, rated or counted (R11). */
function Specials({ list, expanded, onToggle, onRetry }: {
  list: Loaded | undefined;
  expanded: boolean;
  onToggle: () => void;
  onRetry: () => void;
}) {
  const listId = useId();
  return (
    <section className="show-apart" aria-labelledby="show-specials">
      <div className="show-apart-head">
        <h2 id="show-specials" className="show-apart-title">
          <button type="button" className="show-season-toggle" aria-expanded={expanded} aria-controls={listId} onClick={onToggle}>
            Specials
          </button>
        </h2>
        <ChevronDown aria-hidden="true" className="show-chevron" data-open={expanded || undefined} />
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
