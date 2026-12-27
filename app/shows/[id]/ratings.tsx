"use client";

import { Star } from "lucide-react";
import {
  createContext, use, useEffect, useId, useLayoutEffect, useRef, useState, useTransition, type ReactElement,
  type RefObject,
} from "react";
import { demoLookupMessage, useDemoEnded } from "@/app/_site/demo";
import { rateEpisodeAction, setFavouriteEpisodeAction } from "@/app/actions/entries";
import { RATING_ERROR } from "@/app/library/badges";
import { useDelayedFlag } from "@/app/library/hooks";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { band, formatRating, normalizeRatingDecimal, parseRatingInput } from "@/lib/rating-input";
import { cn } from "@/lib/utils";
import { FavStar } from "./fav-star";
import { code, plural, type Season } from "./season-list";
import type { ShowView } from "./types";

type Grid = ShowView["ratingsGrid"];
type Column = Grid["columns"][number];
type Cell = Column["cells"][number];
type RateResult = Awaited<ReturnType<typeof rateEpisodeAction>>;
export type SavedEntry = Extract<RateResult, { ok: true }>["entry"];
export type FavouriteEntry = SavedEntry & { favouriteEpisodeTmdbId?: number | null; favouriteSeasonTmdbId?: number | null };
export type EpisodeRef = { id: number; seasonNumber: number; episodeNumber: number };

/** What the rating input and the table read and write, from the show page (one source for both views, AC15). */
export type RatingControls = {
  showId: string;
  /** Watching or Watched with the episode list in: cells and rows can be rated and starred. */
  writable: boolean;
  ratingOf: (id: number) => number | null;
  favouriteEpisode: number | null;
  nameOf: (episode: EpisodeRef) => string | null;
  /** The input opened: the page may read the episode's season for its name. */
  onOpen: (episode: EpisodeRef) => void;
  beginRating: (episode: EpisodeRef, rating: number | null) => (result: Extract<RateResult, { ok: true }> | null) => void;
  onFavourite: (entry: FavouriteEntry) => void;
};
export const RatingContext = createContext<RatingControls | null>(null);

export function useRatings() {
  const controls = use(RatingContext);
  if (!controls) throw new Error("RatingContext missing");
  return controls;
}

const CANT_SAVE = "Couldn't save. Check your connection and try again.";
const STALE_PAGE = "Couldn't save. Reload the page and try again.";

function ratingFailure(result: { ok: false; error: string; retryAfter?: number } | null) {
  return demoLookupMessage(result) ?? (result?.error === "invalid-input" ? STALE_PAGE : CANT_SAVE);
}

/** "S1E4, 7.9", "S2E6, not rated", "S2E4, 9.6, favourite episode". */
function cellName(episode: EpisodeRef, rating: number | null, favourite: boolean) {
  return `${code(episode)}, ${rating === null ? "not rated" : formatRating(rating)}${favourite ? ", favourite episode" : ""}`;
}

/** The shared rating input (Q2): from a table cell or an episode row, a popover anchored to its trigger with
 *  "S2E6 · Attila", the typed box (Enter saves, Escape closes), Save, the Favourite Episode star and Clear (rated
 *  only). Focus goes into the box and back to the trigger. A save is pending (the box locked with its value, the
 *  spinner after 200ms, the old figure kept), then closes; a failure keeps it open with the fix. */
export function RatingInput({ episode, trigger, open: shownOpen, onOpenChange, anchor, finalFocus, onSaved, popupRef }: {
  episode: EpisodeRef;
  trigger?: ReactElement;
  /** Opened from elsewhere (the row's "⋯" menu), anchored to `anchor`. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  anchor?: RefObject<HTMLElement | null>;
  /** Where focus goes on close when the trigger itself left with the change. */
  finalFocus?: () => HTMLElement | null;
  /** A save or Clear is in: its trigger may leave with the change (a row's figure and Rate swap), taking the popover. */
  onSaved?: () => void;
  /** The cell editor uses the popup to see whether it owned focus before removal. */
  popupRef?: RefObject<HTMLDivElement | null>;
}) {
  const controls = useRatings();
  const rating = controls.ratingOf(episode.id);
  const favourite = controls.favouriteEpisode === episode.id;
  const [ownOpen, setOwnOpen] = useState(false);
  const ended = useDemoEnded();
  const open = (shownOpen ?? ownOpen) && !ended;
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startSave] = useTransition();
  // Which button sent the request in flight: it alone shows busy with its spinner (Save or Clear).
  const [sent, setSent] = useState<"save" | "clear">("save");
  const [starring, startStar] = useTransition();
  const showSpinner = useDelayedFlag(pending);
  const box = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const errorId = useId();
  const name = controls.nameOf(episode);
  const label = code(episode);

  // Each opening starts from the saved rating (opened by its trigger or from the row's menu).
  const [seenOpen, setSeenOpen] = useState(open);
  if (open !== seenOpen) {
    setSeenOpen(open);
    if (open) {
      setText(rating === null ? "" : formatRating(rating));
      setTouched(false);
      setError(null);
    }
  }
  const { onOpen } = controls;
  const { id, seasonNumber, episodeNumber } = episode;
  useEffect(() => {
    if (open) onOpen({ id, seasonNumber, episodeNumber });
  }, [open, onOpen, id, seasonNumber, episodeNumber]);

  function setOpen(next: boolean) {
    if (!next && pending) return; // the box stays locked until the save is in
    setOwnOpen(next);
    onOpenChange?.(next);
  }

  function send(value: string, from: "save" | "clear") {
    const parsed = parseRatingInput(value);
    if (parsed.kind === "invalid") return setError(RATING_ERROR);
    setError(null);
    setSent(from);
    const form = new FormData();
    form.set("id", controls.showId);
    form.set("seasonNumber", String(episode.seasonNumber));
    form.set("tmdbEpisodeId", String(episode.id));
    form.set("rating", value);
    const finish = controls.beginRating(episode, parsed.kind === "valid" ? parsed.tenths : null);
    startSave(async () => {
      const result = await rateEpisodeAction(form).catch(() => null);
      finish(result?.ok ? result : null);
      startSave(() => {
        if (!result?.ok) return setError(ratingFailure(result));
        onSaved?.();
        setOwnOpen(false);
        onOpenChange?.(false);
      });
    });
  }

  function save() {
    if (pending) return;
    const value = normalizeRatingDecimal(text);
    if (!touched || (value === "" && rating === null)) return setOpen(false);
    send(value, "save");
  }

  function star() {
    if (starring) return;
    const form = new FormData();
    form.set("id", controls.showId);
    form.set("seasonNumber", String(episode.seasonNumber));
    form.set("tmdbEpisodeId", String(episode.id));
    setError(null);
    startStar(async () => {
      const result = await setFavouriteEpisodeAction(form).catch(() => null);
      startStar(() => {
        if (!result?.ok) return setError(ratingFailure(result));
        controls.onFavourite(result.entry);
      });
    });
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {trigger && <PopoverTrigger render={trigger} />}
      <PopoverContent
        ref={popupRef}
        className="show-rate-pop"
        side="bottom"
        align="center"
        sideOffset={8}
        anchor={anchor}
        initialFocus={box}
        finalFocus={finalFocus ? () => finalFocus() ?? true : undefined}
      >
        <div className="show-rate-pop-head">
          <PopoverTitle className="show-rate-pop-title">{name ? `${label} · ${name}` : label}</PopoverTitle>
          <span id={hintId} className="show-rate-hint">0.0–10.0</span>
        </div>
        <div className="show-rate-pop-row">
          <Input
            ref={box}
            aria-label={`${label} Rating`}
            inputMode="decimal"
            autoComplete="off"
            placeholder="8.7"
            value={text}
            readOnly={pending}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => { setText(event.target.value); setTouched(true); }}
            onKeyDown={(event) => {
              if (event.key === "Enter") { event.preventDefault(); save(); }
            }}
            aria-invalid={error === RATING_ERROR ? true : undefined}
            aria-describedby={error ? `${hintId} ${errorId}` : hintId}
            className="show-rate-input"
          />
          <Button type="button" disabled={pending} aria-busy={(pending && sent === "save") || undefined} onClick={save}>
            {showSpinner && sent === "save" && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
            Save
          </Button>
        </div>
        <div className="show-rate-pop-row">
          <Button
            type="button"
            variant="outline"
            className="show-fav"
            aria-pressed={favourite}
            aria-busy={starring || undefined}
            disabled={pending}
            onClick={star}
          >
            <FavStar on={favourite} />
            Favourite Episode
          </Button>
          {rating !== null && (
            <Button
              type="button"
              variant="outline"
              className="show-rate-clear"
              disabled={pending}
              aria-busy={(pending && sent === "clear") || undefined}
              onClick={() => send("", "clear")}
            >
              {showSpinner && sent === "clear" && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
              Clear
            </Button>
          )}
        </div>
        {error && <p id={errorId} role="alert" className="show-error show-rate-pop-error">{error}</p>}
      </PopoverContent>
    </Popover>
  );
}

/** A rated episode's figure in its band colour, on its Seasons row beside the date (it opens the rating input). */
export function RowFigure({ episode, rating, finalFocus, onSaved }: {
  episode: EpisodeRef;
  rating: number;
  finalFocus: () => HTMLElement | null;
  onSaved: () => void;
}) {
  return (
    <RatingInput
      episode={episode}
      finalFocus={finalFocus}
      onSaved={onSaved}
      trigger={(
        <button
          type="button"
          className="show-ep-rating"
          data-band={band(rating)}
          aria-label={`${code(episode)} Rating, ${formatRating(rating)}. Edit Rating`}
        >
          {formatRating(rating)}
        </button>
      )}
    />
  );
}

/** A Ratings cell's editor. Leaving the page while holding focus, it names its episode in `removedRef` for the panel to refocus;
 *  a late save from it can't touch another editor's focus (AC16). */
function CellEditor({ episode, removedRef, trigger }: {
  episode: EpisodeRef;
  removedRef: RefObject<number | null>;
  trigger: ReactElement;
}) {
  const open = useRef(false);
  const popup = useRef<HTMLDivElement>(null);
  const { id } = episode;
  useLayoutEffect(() => {
    // Shown again with the editor still open (Next hides pages without unmounting them): nothing was removed.
    if (open.current) removedRef.current = null;
    return () => {
      const focused = document.activeElement;
      // Keyboard focus can still be on the trigger while the popup's initial focus is being placed.
      // Read the current popup at cleanup: it can open after this effect first runs.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      if (open.current && (popup.current?.contains(focused) || focused?.getAttribute("data-episode") === String(id))) {
        removedRef.current = id;
      }
    };
  }, [id, removedRef]);
  return <RatingInput episode={episode} trigger={trigger} popupRef={popup} onOpenChange={(next) => { open.current = next; }} />;
}

/** The Ratings tab (F6 AC9, AC10, AC14): seasons as columns, episodes as rows, each rated cell's figure in its band,
 *  a dash for aired unrated, a dim empty slot for unaired; then the legend. Read-only on Watchlist and while the
 *  episode list is unavailable (your ratings by their copied numbers). */
export function RatingsPanel({ grid, seasons, seasonRating, favouriteSeason, watchlist }: {
  grid: Grid;
  seasons: Season[];
  seasonRating: (season: Season) => number | null;
  favouriteSeason: (seasonNumber: number) => boolean;
  watchlist: boolean;
}) {
  const controls = useRatings();
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  // The episode whose open cell editor this render removed: a refresh that remounts its cell drops focus to the page
  // (AC4), so focus follows the episode to its new cell, or goes to the Ratings tab when the episode is gone. Used once,
  // even when focus has already moved elsewhere (AC16).
  const removedRef = useRef<number | null>(null);
  useEffect(() => {
    const id = removedRef.current;
    removedRef.current = null;
    if (id === null || (document.activeElement && document.activeElement !== document.body)) return;
    const tabpanel = panel.current?.closest('[role="tabpanel"]');
    const cell = panel.current?.querySelector<HTMLElement>(`[data-episode="${id}"]`);
    (cell ?? (tabpanel && document.querySelector<HTMLElement>(`[aria-controls="${tabpanel.id}"]`)))?.focus();
  });
  const { columns } = grid;
  const copies = grid.source === "copies";
  const position = (column: Column, cell: Cell) => cell.episodeNumber - column.firstEpisodeNumber + 1;
  const rows = Math.max(0, ...columns.flatMap((column) => column.cells.map((cell) => position(column, cell))));
  // Rows are by position once any column starts past E1 (a season over 25 episodes, or numbering that continues from
  // the season before); then every column says which episodes it holds.
  const wrapped = columns.some((column) => column.firstEpisodeNumber > 1);
  const seasonStart = (seasonNumber: number) => Math.min(...columns
    .filter((one) => one.seasonNumber === seasonNumber).map((one) => one.firstEpisodeNumber));
  const aired = columns.flatMap((column) => column.cells.filter((cell) => cell.state !== "unaired"));
  const ratedCount = aired.filter((cell) => controls.ratingOf(cell.tmdbEpisodeId) !== null).length;
  const countLine = copies
    ? plural(ratedCount, "episode rated", "episodes rated")
    : `${ratedCount} of ${aired.length} aired episodes rated`;
  const note = copies ? "Ratings are read-only while the episode list is unavailable."
    : watchlist ? "Start Watching to rate episodes." : null;
  const writable = controls.writable;

  function header(column: Column) {
    const last = Math.max(column.firstEpisodeNumber, ...column.cells.map((cell) => cell.episodeNumber));
    const ranged = wrapped && !column.unavailable;
    // The season's line and star go on its first column, wherever its numbering starts.
    const first = column.firstEpisodeNumber === seasonStart(column.seasonNumber);
    const season = seasons.find((one) => one.seasonNumber === column.seasonNumber);
    const rating = season ? seasonRating(season) : null;
    const starred = first && favouriteSeason(column.seasonNumber)
      && (!copies || grid.favouriteSeason?.seasonNumber === column.seasonNumber);
    return (
      <th key={`${column.seasonNumber}-${column.firstEpisodeNumber}`} scope="col" className="show-rt-season">
        <span className="show-rt-season-label">
          S{column.seasonNumber}{ranged && ` · ${column.firstEpisodeNumber}–${last}`}
          {starred && <><Star aria-hidden="true" className="show-rt-star" /><span className="sr-only">, favourite season</span></>}
        </span>
        {column.unavailable ? (
          <span className="show-rt-season-rating show-rt-none">List unavailable</span>
        ) : first && !copies && (rating === null
          ? <span className="show-rt-season-rating show-rt-none">Not rated</span>
          : <span className="show-rt-season-rating">Season <b>{formatRating(rating)}</b></span>)}
      </th>
    );
  }

  function body(column: Column, row: number) {
    const cell = column.cells.find((one) => position(column, one) === row);
    const key = `${column.seasonNumber}-${column.firstEpisodeNumber}`;
    if (!cell || cell.state === "unaired") return <td key={key}><span className="show-cell show-cell-none" /></td>;
    const episode = { id: cell.tmdbEpisodeId, seasonNumber: column.seasonNumber, episodeNumber: cell.episodeNumber };
    const rating = controls.ratingOf(cell.tmdbEpisodeId);
    const copy = grid.favouriteEpisode;
    const favourite = controls.favouriteEpisode === cell.tmdbEpisodeId && (!copies
      || (copy?.tmdbEpisodeId === episode.id && copy.seasonNumber === episode.seasonNumber
        && copy.episodeNumber === episode.episodeNumber));
    const name = cellName(episode, rating, favourite);
    const look = {
      className: cn("show-cell", rating === null && "show-cell-unrated"),
      "data-band": rating === null ? undefined : band(rating),
    };
    const content = (
      <>
        {rating === null ? "–" : formatRating(rating)}
        {favourite && <Star aria-hidden="true" className="show-cell-star" />}
      </>
    );
    if (!writable) return <td key={key} aria-label={name}><span {...look}>{content}</span></td>;
    // Keyed by the episode too: a refresh that moves another episode into this cell remounts its editor, so an open
    // draft closes instead of saving for the new episode.
    return (
      <td key={`${key}-${cell.tmdbEpisodeId}`}>
        <CellEditor
          episode={episode}
          removedRef={removedRef}
          trigger={<button type="button" {...look} aria-label={name} data-episode={episode.id}>{content}</button>}
        />
      </td>
    );
  }

  return (
    <section ref={panel} className="show-ratings" aria-labelledby={titleId}>
      <div>
        <h2 id={titleId} className="show-ratings-title">Episode Ratings</h2>
        <p className="show-ratings-line">{countLine}</p>
      </div>
      {note && <p className="show-ratings-note">{note}</p>}
      {columns.length === 0 ? (
        <p className="show-ratings-empty">{copies ? "No episode ratings saved yet." : "Nothing has aired to rate yet."}</p>
      ) : (
        // A read-only table has no controls, so the scroller itself takes focus for the keyboard to scroll it.
        <div className="show-rt-scroll" tabIndex={writable ? undefined : 0} role={writable ? undefined : "group"}
          aria-labelledby={writable ? undefined : titleId}>
          <table className="show-rt" aria-labelledby={titleId}>
            <thead>
              <tr>
                <th scope="col" className="show-rt-corner">Ep</th>
                {columns.map(header)}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }, (_, index) => index + 1).map((row) => (
                <tr key={row}>
                  <th scope="row" className="show-rt-ep">{wrapped ? row : `E${row}`}</th>
                  {columns.map((column) => body(column, row))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ul className="show-rt-legend" aria-label="Rating bands">
        {["Under 5", "5–6.9", "7–7.9", "8–8.9", "9–10"].map((label, index) => (
          <li key={label}><span className="show-rt-swatch" data-band={index + 1} aria-hidden="true" />{label}</li>
        ))}
        <li><Star aria-hidden="true" className="show-rt-star" />Favourite</li>
      </ul>
    </section>
  );
}
