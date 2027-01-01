import { Check, ChevronDown, Ellipsis } from "lucide-react";
import {
  useEffect, useId, useLayoutEffect, useRef, useState, useTransition,
  type CSSProperties, type FormEvent, type MouseEvent, type ReactNode, type Ref,
} from "react";
import { flushSync } from "react-dom";
import { rateSeasonAction } from "@/app/actions/entries";
import { demoLookupMessage } from "@/app/_site/demo";
import type { SeasonRatingObservation } from "@/lib/dal";
import { RATING_ERROR } from "@/app/library/badges";
import { useDelayedFlag } from "@/app/library/hooks";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { formatRating, normalizeRatingDecimal, parseRatingInput } from "@/lib/rating-input";
import { cn } from "@/lib/utils";
import { FavStar } from "./fav-star";
import type { SeasonTie } from "./prompts";
import type { ProgressEntry } from "./reconcile";
import { RatingInput, RowFigure, useRatings } from "./ratings";
import { SeasonRowsSkeleton } from "./show-skeleton";
import type { ShowView } from "./types";

export type Season = ShowView["seasons"][number];
export type SeasonList = NonNullable<ShowView["openSeason"]> & Pick<ShowView, "lookupLimit">;
export type Episode = SeasonList["episodes"][number];
export type Click = { detail: number };
export type Loaded = { state: "loading" } | { state: "failed" }
  | { state: "ready"; list: SeasonList; order: number };

export const code = ({ seasonNumber, episodeNumber }: Pick<Episode, "seasonNumber" | "episodeNumber">) =>
  `S${seasonNumber}E${episodeNumber}`;

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const formatDate = (date: string) => dateFormat.format(new Date(`${date}T00:00:00Z`));

export function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

export const NO_EPISODES = "Episode list unavailable right now";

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
            : list.list.lookupLimit?.message ?? NO_EPISODES}
        </p>
        <Button variant="outline" size="sm" onClick={onRetry}>Try Again</Button>
      </div>
    );
  }
  return children(list.list);
}

export function SeasonCard({
  season, ticked, list, expanded, isTicked, nextId, outlinedId, popDelay, rating, error, rowError, marking, upToSeason, tickingUpTo, rowActions,
  touch, turning, onToggle, onRetry, onTick, onTickUpTo, onUntickFrom, onTickUpToSeason, onMark, onRated, blocked,
  showId, favourite, favouriteBusy, onFavourite,
}: {
  season: Season;
  ticked: number;
  list: Loaded | undefined;
  expanded: boolean;
  isTicked: (episode: Episode) => boolean;
  nextId: number | null;
  /** "Next"'s row, outlined for a moment (AC11e). */
  outlinedId: number | null;
  /** An episode's delay in Watched's staggered pop (ms), while it pops (AC11k). */
  popDelay: (episode: Episode) => number | undefined;
  /** The season's rating, or undefined on Watchlist. */
  rating: number | null | undefined;
  error: string | undefined;
  rowError: (episode: Episode) => string | undefined;
  /** "Mark Season Watched" is saving. */
  marking: boolean;
  /** An earlier season has an unticked aired episode, so "Tick Up to Season" would change something (Q35), or its
   *  save is out. */
  upToSeason: boolean;
  /** "Tick Up to Season" is saving. */
  tickingUpTo: boolean;
  /** Which row actions would change something for an episode of this season (Q34). */
  rowActions: (episode: Episode, episodes: Episode[]) => Actions;
  /** No hover (touch) or a narrow screen: row actions go in a "⋯" menu. */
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
  onRated: (observation: SeasonRatingObservation, tie: SeasonTie | undefined, entry: ProgressEntry) => void;
  /** A pointer click to ignore: the page just moved under it. */
  blocked: (event: Click) => boolean;
  showId: string;
  /** Whether it's the show's favourite season; undefined where it can't be starred (Watchlist). */
  favourite: boolean | undefined;
  /** The star's save is out. */
  favouriteBusy: boolean;
  onFavourite: () => void;
}) {
  const headingId = useId();
  const listId = useId();
  const rateId = useId();
  const [ratingEditing, setRatingEditing] = useState(false);
  const rateButton = useRef<HTMLButtonElement>(null);
  const { seasonNumber, episodeCount, airedCount, airDate } = season;
  const year = airDate?.slice(0, 4);
  const loadedList = list?.state === "ready" && !list.list.unavailable ? list.list : null;
  const airedLoaded = loadedList?.episodes.filter((episode) => episode.aired);
  const aired = airedLoaded ? airedLoaded.length > 0 : season.aired;
  const canRate = aired && rating !== undefined;
  if (ratingEditing && !canRate) setRatingEditing(false);
  const unaired = (airedLoaded?.length ?? airedCount) === 0;
  const tickable = airedCount ?? episodeCount;
  const complete = airedLoaded
    ? aired && airedLoaded.every(isTicked)
    : tickable > 0 && ticked >= tickable;
  const expandable = episodeCount > 0;
  const listed = episodeCount === 0 ? "no episodes listed" : plural(episodeCount, "episode listed", "episodes listed");
  const summary = aired
    ? `${ticked} of ${episodeCount} watched${year ? ` · ${year}` : ""}`
    : unaired ? `Not aired yet · ${listed}` : listed;

  // A header button's save can take the button away ("Mark Season Watched" gives way to "All Watched"): when the focus
  // it had goes with it, focus moves to what took its place.
  const tools = useRef<HTMLDivElement>(null);
  const pressed = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!pressed.current || pressed.current.isConnected) return;
    pressed.current = null;
    if (document.activeElement !== document.body) return;
    tools.current?.querySelector<HTMLElement>(".show-all-watched, .show-mark")?.focus({ preventScroll: true });
  });
  const press = (button: HTMLElement) => { pressed.current = document.activeElement === button ? button : null; };

  function closeRating() {
    setRatingEditing(false);
    rateButton.current?.focus();
  }

  return (
    <section
      className={cn("show-season", unaired && "show-season-unaired")}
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
          <div ref={tools} className="show-season-tools">
            {upToSeason && (
              <Button
                variant="outline"
                className="show-mark show-upto-season"
                aria-busy={tickingUpTo || undefined}
                onClick={(event) => {
                  if (blocked(event) || tickingUpTo) return;
                  press(event.currentTarget);
                  onTickUpToSeason();
                }}
              >
                <PendingDot pending={tickingUpTo} />
                <span>Tick Up to Season <span className="sr-only">{seasonNumber}</span></span>
              </Button>
            )}
            {canRate && (
              <RateButton
                ref={rateButton}
                seasonNumber={seasonNumber}
                rating={rating}
                open={ratingEditing}
                controls={rateId}
                onClick={() => setRatingEditing((open) => !open)}
              />
            )}
            {canRate && favourite !== undefined && (
              <Button
                variant="outline"
                className="show-season-fav"
                aria-pressed={favourite}
                aria-busy={favouriteBusy || undefined}
                onClick={() => { if (!favouriteBusy) onFavourite(); }}
              >
                <FavStar on={favourite} />
                <span className="sr-only">Favourite Season {seasonNumber}</span>
              </Button>
            )}
            {complete && !marking ? (
              <span className="show-all-watched" tabIndex={-1}>
                <span className="show-dot"><Check aria-hidden="true" strokeWidth={3.2} /></span>
                All Watched
              </span>
            ) : (!upToSeason || marking) && (
              <Button
                variant="outline"
                className="show-mark"
                aria-busy={marking || undefined}
                onClick={(event) => {
                  if (blocked(event) || marking) return;
                  press(event.currentTarget);
                  onMark();
                }}
              >
                <PendingDot pending={marking} />
                <span>Mark Season <span className="sr-only">{seasonNumber}</span> Watched</span>
              </Button>
            )}
          </div>
        ) : unaired && <p className="show-season-note-inline">Nothing to tick yet</p>}
        {expandable && (
          <ChevronDown
            aria-hidden="true"
            className="show-chevron"
            data-open={expanded || undefined}
            data-instant={turning ? undefined : ""}
          />
        )}
      </div>
      {canRate && ratingEditing && (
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
                    outlined={episode.id === outlinedId}
                    pop={popDelay(episode)}
                    error={rowError(episode)}
                    actions={rowActions(episode, episodes)}
                    touch={touch}
                    onTick={() => onTick(episode)}
                    onTickUpTo={() => onTickUpTo(episode)}
                    onUntickFrom={() => onUntickFrom(episode)}
                    blocked={blocked}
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

/** The empty dot of "Mark Season Watched" and "Tick Up to Season"; while its save is out, a spinner in its place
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
function EpisodeRow({
  episode, ticked, next, outlined, pop, error, actions, touch, onTick, onTickUpTo, onUntickFrom, blocked,
}: {
  episode: Episode;
  ticked: boolean;
  next: boolean;
  outlined: boolean;
  /** Its delay in Watched's pop (ms), while it pops. */
  pop: number | undefined;
  error: string | undefined;
  actions: Actions;
  touch: boolean;
  onTick: () => void;
  onTickUpTo: () => void;
  onUntickFrom: () => void;
  blocked: (event: Click) => boolean;
}) {
  const inputId = `show-ep-${episode.id}`;
  const label = code(episode);
  const row = useRef<HTMLLIElement>(null);
  // The rating (F6): a rated row shows its figure beside the date, an unrated aired one "Rate" among its actions; both
  // open the shared rating input. After a save the trigger that opened it may have left, so focus goes to the one there.
  const ratings = useRatings();
  const rating = ratings.ratingOf(episode.id);
  const rateable = ratings.writable && episode.aired;
  const rate = rateable && rating === null;
  const ratingTrigger = () => row.current?.querySelector<HTMLElement>(".show-ep-rating, .show-ep-rate, .show-ep-more") ?? null;
  // A save or Clear swaps the figure and "Rate", and the trigger that left takes its popover (and focus) with it: once
  // the change is on the page, focus goes to the row's rating control that's there now, if focus fell to the page.
  const ratingSaved = useRef(false);
  useEffect(() => {
    if (!ratingSaved.current) return;
    ratingSaved.current = false;
    if (!document.activeElement || document.activeElement === document.body) ratingTrigger()?.focus();
  });
  const onRatingSaved = () => { ratingSaved.current = true; };
  const more = useRef<HTMLButtonElement>(null);
  const [rateOpen, setRateOpen] = useState(false);
  const rateFromMenu = useRef(false);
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
    if (blocked(event)) return;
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
      data-outlined={outlined || undefined}
      data-pop={pop === undefined ? undefined : ""}
      style={pop ? { "--show-pop-delay": `${pop}ms` } as CSSProperties : undefined}
      onPointerLeave={() => setQuiet(false)}
    >
      {/* The tick's 44px target: a click beside the circle ticks it too (the input itself takes the keyboard). */}
      <span
        className="show-tick-slot"
        onClick={(event) => {
          if (event.target === event.currentTarget && !blocked(event)) event.currentTarget.querySelector("input")?.click();
        }}
      >
        <input
          id={inputId}
          type="checkbox"
          className="show-tick"
          checked={ticked}
          disabled={!episode.aired}
          // React's change for a checkbox comes from its click, so the guard reads that click.
          onChange={(event) => { if (!blocked(event.nativeEvent as UIEvent)) onTick(); }}
        />
      </span>
      <Still key={episode.stillUrl} url={episode.stillUrl} episodeNumber={episode.episodeNumber} />
      <span className="show-ep-body">
        <label htmlFor={inputId} className="show-ep-title" onClick={(event) => { if (blocked(event)) event.preventDefault(); }}>
          <span className="show-ep-code">{label}</span> · {episode.name}
        </label>
        <span className="show-ep-date-line">
          <span className="show-ep-date">
            {episode.airDate === null
              ? "Air date not announced"
              : episode.aired ? formatDate(episode.airDate) : `Airs ${formatDate(episode.airDate)}`}
          </span>
          {next && <span className="show-tag">Next</span>}
          {rateable && rating !== null && <RowFigure episode={episode} rating={rating} finalFocus={ratingTrigger} onSaved={onRatingSaved} />}
        </span>
      </span>
      {episode.overview && <Description key={episode.overview} text={episode.overview} label={label} />}
      <span className="show-ep-actions" data-touch={touch || undefined}>
        {touch ? (
          (actions.tickUpTo || actions.untickFrom || rate) && (
            <DropdownMenu onOpenChangeComplete={(open) => {
              // "Rate" opens the rating input once the menu has closed, over the "⋯" it came from.
              if (open || !rateFromMenu.current) return;
              rateFromMenu.current = false;
              setRateOpen(true);
            }}>
              <DropdownMenuTrigger ref={more} className="show-ep-more" aria-label={`${label} Actions`}>
                <Ellipsis aria-hidden="true" strokeWidth={2.6} />
              </DropdownMenuTrigger>
              {/* Over its own "⋯" (bottom right on bottom right), so the item picked leaves only "⋯" under the finger. */}
              <DropdownMenuContent className="show-ep-menu" side="top" align="end" sideOffset={-44}>
                {actions.tickUpTo && (
                  <DropdownMenuItem className="show-ep-menu-item" onClick={(event) => { if (!blocked(event)) onTickUpTo(); }}>
                    Tick Up to Here
                  </DropdownMenuItem>
                )}
                {actions.untickFrom && (
                  <DropdownMenuItem className="show-ep-menu-item" onClick={(event) => { if (!blocked(event)) onUntickFrom(); }}>
                    Untick from Here
                  </DropdownMenuItem>
                )}
                {rate && (
                  <DropdownMenuItem className="show-ep-menu-item" onClick={() => { rateFromMenu.current = true; }}>
                    Rate
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )
        ) : (
          <>
            {actions.tickUpTo && (
              <button type="button" className="show-upto" aria-label={`Tick Up to Here, ${label}`} onClick={press(onTickUpTo)}>
                Tick Up to Here
              </button>
            )}
            {actions.untickFrom && (
              <button type="button" className="show-upto" aria-label={`Untick from Here, ${label}`} onClick={press(onUntickFrom)}>
                Untick from Here
              </button>
            )}
            {rate && (
              <RatingInput
                episode={episode}
                finalFocus={ratingTrigger}
                onSaved={onRatingSaved}
                trigger={<button type="button" className="show-upto show-ep-rate" aria-label={`Rate ${label}`}>Rate</button>}
              />
            )}
          </>
        )}
      </span>
      {touch && rateable && (
        <RatingInput episode={episode} open={rateOpen} onOpenChange={setRateOpen} anchor={more} finalFocus={ratingTrigger}
          onSaved={onRatingSaved} />
      )}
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

/** More and Less (DESIGN.md, Show page effects 6): `--mt-state` and `--mt-ease`. */
const GROWTH = { duration: 250, easing: "cubic-bezier(0.2, 0, 0, 1)" };

/** The description, cut to 2 lines; "More" / "Less" only when it's cut at this width. A pointer grows it open and
 *  shrinks it back in place (its full text stays until it has shrunk); the keyboard and reduced motion do it at once. */
function Description({ text, label }: { text: string; label: string }) {
  const id = useId();
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [shrinking, setShrinking] = useState(false);
  const [cut, setCut] = useState(false);
  const startHeight = useRef<number | null>(null); // where the next grow or shrink starts; null: no motion
  const full = open || shrinking;
  const toggle = (event: Click) => {
    const element = paragraph.current;
    const moves = event.detail > 0 && typeof element?.animate === "function"
      && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    startHeight.current = moves ? element.getBoundingClientRect().height : null; // mid-motion: from where it is now
    setShrinking(open && moves);
    setOpen(!open);
  };
  useLayoutEffect(() => {
    const element = paragraph.current;
    const from = startHeight.current;
    startHeight.current = null;
    if (!element || from === null) return;
    const natural = element.getBoundingClientRect().height;
    const to = open ? natural : Math.min(natural, 2 * parseFloat(getComputedStyle(element).lineHeight));
    const animation = element.animate([{ height: `${from}px` }, { height: `${to}px` }], GROWTH);
    // Cut the text in the frame the shrink ends, or its full height would flash back.
    const finish = () => flushSync(() => setShrinking(false));
    animation.addEventListener("finish", finish);
    return () => {
      animation.removeEventListener("finish", finish);
      animation.cancel();
    };
  }, [open]);
  useLayoutEffect(() => {
    const element = paragraph.current;
    if (!element) return;
    // Folded, the clamp cuts what doesn't fit. Open, the full text is measured against 2 lines, so "Less" goes when a
    // wider layout fits it. Folding measures again, since the box may keep its size then.
    const measure = () => setCut(element.hasAttribute("data-open")
      ? !(element.scrollHeight <= 2 * parseFloat(getComputedStyle(element).lineHeight) + 1)
      : element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [full]);
  return (
    <div className="show-ep-about">
      <p id={id} ref={paragraph} className="show-ep-desc" data-open={full || undefined}>{text}</p>
      {cut && (
        <button
          type="button"
          className="show-desc-toggle"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${open ? "Less" : "More"}, ${label}`}
          onClick={toggle}
        >
          {open ? "Less" : "More"}
        </button>
      )}
    </div>
  );
}

/** "Rate Season" in the season's tools: opens the rating editor in its own row under the head. */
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
        <span>Rate Season <span className="sr-only">{seasonNumber}</span></span>
      ) : (
        <span>Season <span className="sr-only">{seasonNumber} Rating</span> <b className="show-rate-value">{formatRating(rating)}</b></span>
      )}
    </Button>
  );
}

/** The season rating editor (S-3): its own row under the season head, a visible "Season Rating" label with the range
 *  (0.0–10.0), a typed box, pending while it saves, then the saved rating. */
function SeasonRating({ id, season, rating, showId, onRated, onClose }: {
  id: string;
  season: Season;
  rating: number | null;
  showId: string;
  onRated: (observation: SeasonRatingObservation, tie: SeasonTie | undefined, entry: ProgressEntry) => void;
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
    const value = normalizeRatingDecimal(text);
    const parsed = parseRatingInput(value);
    if (parsed.kind === "invalid") return setError(RATING_ERROR);
    const form = new FormData();
    form.set("id", showId);
    form.set("seasonNumber", String(n));
    form.set("tmdbSeasonId", String(season.id));
    form.set("rating", value);
    setError(null);
    startSave(async () => {
      const result = await rateSeasonAction(form).catch(() => null);
      startSave(() => {
        if (!result?.ok) return setError(demoLookupMessage(result) ?? "Couldn't save the rating. Check your connection and try again.");
        onRated(result.seasonRating, result.seasonTie, result.entry);
        onClose();
      });
    });
  }

  return (
    <form
      id={id}
      className="show-rate-form"
      onSubmit={save}
      onKeyDown={(event) => { if (event.key === "Escape" && !pending) onClose(); }}
      noValidate
    >
      <div className="show-rate-labels">
        <label htmlFor={inputId} className="show-rate-label">Season{" "}<span className="sr-only">{n}</span> Rating</label>
        <span id={hintId} className="show-rate-hint">0.0–10.0</span>
      </div>
      <div className="show-rate-controls">
        <Input
          id={inputId}
          // The editor opens from a click on "Rate Season", so focus goes into it.
          autoFocus
          inputMode="decimal"
          autoComplete="off"
          placeholder="8.7"
          value={text}
          readOnly={pending}
          onChange={(event) => setText(event.target.value)}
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

/** Specials, apart: listed but never ticked, rated or counted (R11); each row with its still and description, read-only. */
export function Specials({ list, expanded, turning, onToggle, onRetry }: {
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
                  <li key={episode.id} className="show-ep show-ep-media show-ep-special">
                    <Still key={episode.stillUrl} url={episode.stillUrl} episodeNumber={episode.episodeNumber} />
                    <span className="show-ep-body">
                      <span className="show-ep-title">{`${code(episode)} · ${episode.name}`}</span>
                      <span className="show-ep-date">
                        {episode.airDate === null ? "Air date not announced" : formatDate(episode.airDate)}
                      </span>
                    </span>
                    {episode.overview && <Description key={episode.overview} text={episode.overview} label={code(episode)} />}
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
