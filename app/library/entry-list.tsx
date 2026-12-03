"use client";

import { Plus } from "lucide-react";
import { use, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { Poster, ScoreRing, StatusChip, titleMeta } from "./badges";
import type { LibraryItem } from "./types";

export const UNAVAILABLE = "Title unavailable right now";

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

/** `byKeyboard`: opened with Enter (a click with no pointer presses), so the panel opens without motion. */
export type OpenEntry = (item: LibraryItem, byKeyboard: boolean, card: HTMLElement) => void;

function EntryCard({ item, onOpen }: { item: LibraryItem; onOpen: OpenEntry }) {
  const { title } = item;

  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen(item, event.detail === 0, event.currentTarget);
  }

  return (
    <a
      className="lib-entry"
      href={`/library?entry=${item.id}`}
      onClick={open}
      data-slot="entry-card"
    >
      <Poster url={title?.posterUrl} name={title?.name} />
      <span className="lib-body">
        <span className="lib-title">{title?.name ?? UNAVAILABLE}</span>
        <span className="lib-details">
          {title && <span className="lib-meta">{titleMeta(title)}</span>}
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
    </a>
  );
}

/** The A–Z list: poster cards from 768px, a poster wall below. */
export function EntryList({ entries, onOpen, onAdd }: {
  entries: Promise<LibraryItem[]>;
  onOpen: OpenEntry;
  onAdd: () => void;
}) {
  const items = use(entries);

  if (items.length === 0) {
    return (
      <div className="lib-empty">
        <p className="lib-empty-title">Your library is empty</p>
        <p className="lib-empty-text">
          Search for a film, show or anime, then log it with a status, a 0.0–10.0 rating and your take.
        </p>
        <Button onClick={onAdd}>
          <Plus aria-hidden="true" strokeWidth={2.75} />
          Add a title
        </Button>
      </div>
    );
  }

  return (
    <ol className="lib-library" aria-label="Your library">
      {items.map((item) => (
        <li key={item.id}>
          <EntryCard item={item} onOpen={onOpen} />
        </li>
      ))}
    </ol>
  );
}

/** Loading placeholders shaped like the cards and the wall. */
export function LibrarySkeleton() {
  return (
    <div aria-busy="true">
      <span className="sr-only">Loading your library</span>
      <ul className="lib-library" aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
          <li key={index}>
            <div className={cn("lib-entry", "lib-skeleton-entry")}>
              <Skeleton className="lib-poster" />
              <div className="lib-body">
                <Skeleton className={cn("lib-skeleton-line", "w-3/4")} />
                <Skeleton className={cn("lib-skeleton-line", "w-1/3")} />
                <Skeleton className="lib-skeleton-chip" />
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
