// The library's parts: the library screen uses them live, and the landing's sample uses them as read-only pictures.
import { Circle, CircleCheck, Contrast, Star } from "lucide-react";
import { formatRating, parseRatingInput } from "@/lib/rating-input";
import { cn } from "@/lib/utils";
import type { CatalogTitle } from "@/lib/tmdb";
import { ProgressLabel } from "./progress-label";
import type { LibraryItem } from "./types";

export { formatRating };

export const UNAVAILABLE = "Title unavailable right now";

export type Status = LibraryItem["status"];
export const statuses: { value: Status; label: string }[] = [
  { value: "watchlist", label: "Watchlist" },
  { value: "watching", label: "Watching" },
  { value: "watched", label: "Watched" },
];

export const RATING_ERROR = "Use 0.0 to 10.0 with one decimal";
export const CAUGHT_UP_ERROR = "Untick an episode to move back to Watching";

/** A typed rating's problem, if any: blank (no rating) or 0.0 to 10.0 with at most one decimal. */
export function ratingProblem(text: string) {
  return parseRatingInput(text).kind === "invalid" ? RATING_ERROR : undefined;
}

export function titleMeta(title: CatalogTitle) {
  return (
    <>
      {title.year === null ? title.medium : `${title.year} · ${title.medium}`}
      {title.isRomaji && <> · <span className="lib-romaji">romaji</span></>}
    </>
  );
}

/** Watchlist, Watching, Watched: empty, half and filled circles. */
export function StatusIcon({ status, className }: { status: Status; className?: string }) {
  const Icon = status === "watched" ? CircleCheck : status === "watching" ? Contrast : Circle;
  return <Icon aria-hidden="true" strokeWidth={2.5} className={cn("lib-status-icon", `lib-${status}`, className)} />;
}

export function StatusChip({ status }: { status: Status }) {
  return (
    <span className={cn("lib-chip", `lib-${status}`)}>
      <StatusIcon status={status} />
      {statuses.find(({ value }) => value === status)?.label}
    </span>
  );
}

function ScoreRing({ rating }: { rating: number | null }) {
  if (rating === null) {
    return (
      <span className={cn("lib-score", "lib-unrated")}>
        <span aria-hidden="true">–</span>
        <span className="sr-only">Not rated</span>
      </span>
    );
  }
  return (
    <span className="lib-score">
      <span className="sr-only">Rated </span>
      <span>{formatRating(rating)}</span>
    </span>
  );
}

/** The same TMDB picture at each of `widths`, for the browser to pick from by `sizes`. */
export function tmdbSrcSet(url: string, widths: number[]) {
  return widths.map((width) => `${url.replace(/\/w\d+\//, `/w${width}/`)} ${width}w`).join(", ");
}

/** The poster files a `Poster` picks from. */
export const posterSrcSet = (url: string) => tmdbSrcSet(url, [154, 185, 342, 500]);

/** `sizes` for posters in a grid two across on phones (about 44vw). The widths are set a little low so that phones pick
 *  w342, about 2x, instead of the next size up for a few pixels; 3x phones get the same. */
export const phoneGridSizes =
  "(max-width: 483px) and (min-resolution: 2.5dppx) 26vw, (max-width: 483px) 39vw, (max-width: 767px) 200px";

/** A poster from TMDB's image server, a tile with the title when there's no poster, or a blank tile. */
export function Poster({ url, sizes, name, className, loading }: {
  url: string | null | undefined;
  /** How wide the poster is shown, as in an img's `sizes`. */
  sizes: string;
  name?: string;
  className?: string;
  loading?: "lazy";
}) {
  if (url) {
    // Plain images from TMDB's image server, no Next.js optimizer (Q45: no stored copies).
    // eslint-disable-next-line @next/next/no-img-element
    return <img className={cn("lib-poster", className)} loading={loading} sizes={sizes} srcSet={posterSrcSet(url)} src={url} alt="" decoding="async" />;
  }
  return (
    <span className={cn("lib-poster", "lib-poster-tile", className)} aria-hidden="true">
      {name}
    </span>
  );
}

export function QuoteMark({ className }: { className?: string }) {
  return (
    <svg className={className} width="14" height="11" viewBox="0 0 25 20" aria-hidden="true">
      <path
        fill="currentColor"
        d="M10.5 1C5 2 .5 6.5.5 14.5a5 5 0 1 0 5-5c.3-2.5 2-4.7 5-5.9zM24.5 1c-5.5 1-10 5.5-10 13.5a5 5 0 1 0 5-5c.3-2.5 2-4.7 5-5.9z"
      />
    </svg>
  );
}

type ShowExtra = NonNullable<LibraryItem["showExtras"]>[number];

/** A show card's favourite or top-rated episode or season line (F6 AC11, in the order listLibrary gives them). */
function ShowExtraLine({ extra }: { extra: ShowExtra }) {
  if (extra.kind === "top-rated-episode") {
    return (
      <span className="lib-extra">
        <span className="sr-only">Top-rated episode </span>S{extra.seasonNumber}E{extra.episodeNumber} · <b className="lib-extra-figure">{formatRating(extra.rating)}</b>
      </span>
    );
  }
  if (extra.kind === "top-rated-season") {
    return (
      <span className="lib-extra">
        <span className="sr-only">Top-rated season </span>Season {extra.seasonNumber} · <b className="lib-extra-figure">{formatRating(extra.rating)}</b>
      </span>
    );
  }
  return (
    <span className="lib-extra">
      <Star aria-hidden="true" className="lib-extra-star" />
      {extra.kind === "favourite-episode"
        ? <><span className="sr-only">Favourite episode </span>{extra.label}</>
        : <><span className="sr-only">Favourite season </span>Season {extra.seasonNumber}</>}
    </span>
  );
}

/** An entry's words beside its poster: title, year · medium, a show's progress, its favourite or top season lines and
 *  its label (Caught Up, New Episode, New Season), status chip, score ring and the take bubble. */
export function EntryBody({ item }: {
  item: Pick<LibraryItem, "status" | "rating" | "take" | "title" | "progress" | "progressLabel" | "showExtras">;
}) {
  const { title } = item;
  return (
    <span className="lib-body">
      <span className="lib-title">{title?.name ?? UNAVAILABLE}</span>
      <span className="lib-details">
        {title && <span className="lib-meta">{titleMeta(title)}</span>}
        {item.status === "watching" && item.progress && (
          <span className="lib-progress">Watched Up to {item.progress}</span>
        )}
        {item.showExtras?.map((extra) => <ShowExtraLine key={extra.kind} extra={extra} />)}
        <ProgressLabel label={item.progressLabel ?? null} className="lib-card-label-card" />
        <span className="lib-badges">
          <StatusChip status={item.status} />
          <ScoreRing rating={item.rating} />
        </span>
      </span>
      {item.take && (
        <span className="lib-take">
          <span className="lib-take-text">
            <QuoteMark className="lib-quote" />
            {item.take}
          </span>
        </span>
      )}
    </span>
  );
}

/** A search result's row: poster, name, year · medium, and "In Library" with its status once logged. */
export function ResultContent({ title, logged, status }: {
  title: CatalogTitle | null;
  logged: boolean;
  status: Status | null;
}) {
  return (
    <>
      <Poster url={title?.posterUrl} sizes="40px" className="lib-result-poster" />
      <span className="lib-result-text">
        <span className="lib-result-name">{title?.name ?? UNAVAILABLE}</span>
        {title && <span className="lib-result-meta">{titleMeta(title)}</span>}
      </span>
      {logged && (
        <span className="lib-result-logged">
          <span>In Library</span>
          {status && <StatusChip status={status} />}
        </span>
      )}
    </>
  );
}
