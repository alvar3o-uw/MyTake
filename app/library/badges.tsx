import { Circle, CircleCheck, Contrast } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CatalogTitle } from "@/lib/tmdb";
import type { LibraryItem } from "./types";

export type Status = LibraryItem["status"];
export const statuses: { value: Status; label: string }[] = [
  { value: "watchlist", label: "Watchlist" },
  { value: "watching", label: "Watching" },
  { value: "watched", label: "Watched" },
];

/** 75 → "7.5", 80 → "8.0": ratings are whole tenths, always shown with one decimal. */
export function formatRating(tenths: number) {
  return `${Math.floor(tenths / 10)}.${tenths % 10}`;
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

export function ScoreRing({ rating }: { rating: number | null }) {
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

/** A poster from TMDB's image server, a tile with the title when there's no poster, or a blank tile. */
export function Poster({ url, name, className }: { url: string | null | undefined; name?: string; className?: string }) {
  if (url) {
    // Plain images from TMDB's image server, no Next.js optimizer (Q45: no stored copies).
    // eslint-disable-next-line @next/next/no-img-element
    return <img className={cn("lib-poster", className)} src={url} alt="" decoding="async" />;
  }
  return (
    <span className={cn("lib-poster", "lib-poster-tile", className)} aria-hidden="true">
      {name}
    </span>
  );
}
