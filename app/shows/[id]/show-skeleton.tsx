import { Pencil } from "lucide-react";
import { Poster, QuoteMark, StatusIcon, statuses, titleMeta, UNAVAILABLE } from "@/app/library/badges";
import type { LibraryItem } from "@/app/library/types";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatRating } from "@/lib/rating-input";
import { cn } from "@/lib/utils";
import { SHOW_POSTER_SIZES } from "./poster-sizes";
import "./show.css";

/** A season's episode rows while they load: shaped like the rows (tick, still, title, date), no pulse. */
export function SeasonRowsSkeleton({ count = 4 }: { count?: number }) {
  return (
    <ul className="show-eps" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className={cn("show-ep", "show-ep-media", "show-skeleton-row")}>
          <span className="show-tick-slot"><Skeleton className="show-skeleton-tick" /></span>
          <Skeleton className="show-still" />
          <span className="show-ep-body">
            <Skeleton className={cn("show-skeleton-line", index % 2 ? "w-1/2" : "w-2/3")} />
            <Skeleton className={cn("show-skeleton-line", "show-skeleton-meta")} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The header column as the page will show it, from the library's entry: the same markup as show-screen.tsx, so nothing
 *  moves when the page takes over. Inert: its controls belong to the page. */
function CarriedHead({ item: { title, status, rating, take } }: { item: LibraryItem }) {
  const rated = status !== "watchlist";
  return (
    <div className="show-head" aria-hidden="true" inert>
      <div className="show-head-top">
        <Poster url={title?.posterUrl} sizes={SHOW_POSTER_SIZES} name={title?.name} className="show-poster" />
        <div className="show-title-block">
          <div className="show-title-area">
            <div className="show-title-row">
              <div>
                <div className="show-title">{title?.name ?? UNAVAILABLE}</div>
                {title && <p className="show-meta">{titleMeta(title)}</p>}
              </div>
              {rated && (rating === null
                ? <button type="button" className="lib-score show-ring show-ring-empty">Rate</button>
                : <button type="button" className="lib-score show-ring">
                    <span>{formatRating(rating)}</span>
                    <span className="show-ring-pencil"><Pencil strokeWidth={2.4} /></span>
                  </button>)}
            </div>
          </div>
          <div className="show-status">
            <ToggleGroup value={[status]} className="lib-segments show-segments" spacing={1}>
              {statuses.map(({ value, label }) => (
                <ToggleGroupItem key={value} value={value} className={cn("lib-segment", `lib-${value}`)}>
                  <StatusIcon status={value} />
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </div>
      </div>
      {rated && (
        <button type="button" className={cn("show-take", take ? "show-take-btn" : "show-take-empty")}>
          <QuoteMark className="lib-quote" />
          {take || "Add Your Take"}
          {take && <span className="show-take-edit"><Pencil strokeWidth={2.4} />Edit</span>}
        </button>
      )}
    </div>
  );
}

/** The show page loading (DESIGN.md States): the header column (the entry's own details when the library's panel
 *  opened the page, else blocks) and the progress block, then two season cards, the second open with skeleton rows.
 *  Static, so nothing pulses. */
export function ShowSkeleton({ item }: { item?: LibraryItem | null }) {
  return (
    <div className="show-page" aria-busy="true">
      <span className="sr-only">Loading the show</span>
      {item ? <CarriedHead item={item} /> : (
        <div className="show-head" aria-hidden="true">
          <div className="show-head-top">
            <Skeleton className="show-poster" />
            <div className="show-title-block">
              <Skeleton className={cn("show-skeleton-line", "show-skeleton-title")} />
              <Skeleton className={cn("show-skeleton-line", "show-skeleton-meta")} />
              <Skeleton className="show-skeleton-segments" />
            </div>
          </div>
        </div>
      )}
      <div className="show-main" aria-hidden="true">
        <Skeleton className="show-skeleton-tabs" />
        <div className="show-progress">
          <div className="show-progress-text">
            {item?.progress
              ? <p className="show-progress-title">Watched Up to {item.progress}</p>
              : <Skeleton className={cn("show-skeleton-line", "show-skeleton-headline")} />}
            <Skeleton className={cn("show-skeleton-line", "show-skeleton-meta")} />
          </div>
          <span className="show-track" />
        </div>
        <div className="show-season">
          <div className="show-season-head">
            <Skeleton className={cn("show-skeleton-line", "show-skeleton-season")} />
          </div>
        </div>
        <div className="show-season">
          <div className="show-season-head">
            <Skeleton className={cn("show-skeleton-line", "show-skeleton-season")} />
          </div>
          <SeasonRowsSkeleton />
        </div>
      </div>
    </div>
  );
}
