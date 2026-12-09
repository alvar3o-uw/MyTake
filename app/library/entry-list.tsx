"use client";

import { Plus } from "lucide-react";
import { use, type MouseEvent, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { serializeLibraryQuery, type LibraryQuery } from "@/lib/library-query";
import { cn } from "@/lib/utils";
import { EntryBody, Poster } from "./badges";
import { LibraryPager, plainClick } from "./controls";
import type { LibraryItem, LibraryView } from "./types";

/** `byKeyboard`: opened with Enter (a click with no pointer presses), so the panel opens without motion. */
export type OpenEntry = (item: LibraryItem, byKeyboard: boolean, card: HTMLElement) => void;

/** Filters that narrow the list (the sort and the page don't). */
export const filtered = ({ medium, status, unrated }: LibraryQuery) => medium !== null || status !== null || unrated;

function EntryCard({ item, href, onOpen }: { item: LibraryItem; href: string; onOpen: OpenEntry }) {
  const { title } = item;

  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (!plainClick(event)) return;
    event.preventDefault();
    onOpen(item, event.detail === 0, event.currentTarget);
  }

  return (
    <a
      className="lib-entry"
      href={href}
      onClick={open}
      data-slot="entry-card"
    >
      <Poster url={title?.posterUrl} name={title?.name} />
      <EntryBody item={item} />
    </a>
  );
}

/** The current page: poster cards from 768px, a poster wall below, then the pager. `query` is the view `library`
 *  answers; `belongs` drops a card this tab's save or delete took off the page until the refreshed page arrives. */
export function EntryList({ library, query, belongs, listRef, onOpen, onAdd, onClear, onJump }: {
  library: Promise<LibraryView>;
  query: LibraryQuery;
  belongs: (item: LibraryItem, pageCount: number) => boolean;
  listRef: RefObject<HTMLOListElement | null>;
  onOpen: OpenEntry;
  onAdd: () => void;
  onClear: () => void;
  onJump: (href: string) => void;
}) {
  const { items, total, page, pageCount } = use(library);

  if (total === 0 && filtered(query)) {
    return (
      <div className="lib-empty">
        <p className="lib-empty-title">No titles match these filters</p>
        <Button onClick={onClear}>Clear filters</Button>
      </div>
    );
  }

  if (total === 0) {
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

  // The list takes focus after a page jump (the screen moves it), so it's focusable but not a Tab stop.
  return (
    <>
      <ol ref={listRef} tabIndex={-1} className="lib-library" aria-label="Your library">
        {items.filter((item) => belongs(item, pageCount)).map((item) => (
          <li key={item.id}>
            <EntryCard
              item={item}
              href={serializeLibraryQuery(query, new URLSearchParams({ entry: item.id }))}
              onOpen={onOpen}
            />
          </li>
        ))}
      </ol>
      <LibraryPager
        page={page}
        pageCount={pageCount}
        href={(target) => serializeLibraryQuery({ ...query, page: target })}
        onJump={onJump}
      />
    </>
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
