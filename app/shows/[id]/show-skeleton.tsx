import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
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

/** The show page loading (DESIGN.md States): the header column and the progress block as blocks, then two season
 *  cards, the second open with skeleton rows. Static, so nothing pulses. */
export function ShowSkeleton() {
  return (
    <div className="show-page" aria-busy="true">
      <span className="sr-only">Loading the show</span>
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
      <div className="show-main" aria-hidden="true">
        <div className="show-progress">
          <Skeleton className={cn("show-skeleton-line", "show-skeleton-headline")} />
          <Skeleton className={cn("show-skeleton-line", "show-skeleton-meta")} />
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
