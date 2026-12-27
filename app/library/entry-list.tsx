"use client";

import { Plus } from "lucide-react";
import { unstable_rethrow } from "next/navigation";
import { Component, use, useTransition, type MouseEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { serializeLibraryQuery, type LibraryQuery } from "@/lib/library-query";
import { cn } from "@/lib/utils";
import { EntryBody, phoneGridSizes, Poster } from "./badges";
import { LibraryPager, plainClick } from "./controls";
import { useDelayedFlag } from "./hooks";
import type { LibraryItem, LibraryView } from "./types";

/** `byKeyboard`: opened with Enter (a click with no pointer presses), so the panel opens without motion. */
export type OpenEntry = (item: LibraryItem, byKeyboard: boolean, card: HTMLElement) => void;

/** Filters that narrow the list (the sort and the page don't). */
export const filtered = ({ medium, status, unrated }: LibraryQuery) => medium !== null || status !== null || unrated;

/** Posters near the top of the page load at once; the rest load as they come near. */
const firstPosters = 6;

function EntryCard({ item, href, lazy, onOpen }: { item: LibraryItem; href: string; lazy: boolean; onOpen: OpenEntry }) {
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
      data-entry={item.id}
    >
      <Poster url={title?.posterUrl} sizes={`${phoneGridSizes}, 132px`} name={title?.name} loading={lazy ? "lazy" : undefined} />
      <EntryBody item={item} />
    </a>
  );
}

/** The current page: poster cards from 768px, a poster wall below, then the pager. `query` is the view `library`
 *  answers; `present` gives each row's card as this tab last saved it, or none if a save or delete here took it off
 *  the page, until the refreshed page arrives. */
export function EntryList({ library, query, urlKeys, present, listStart, onOpen, onAdd, onClear, onJump }: {
  library: Promise<LibraryView>;
  query: LibraryQuery;
  /** The URL's other keys, which card and page links keep. */
  urlKeys: URLSearchParams;
  present: (row: LibraryItem, pageCount: number) => LibraryItem | null;
  /** Marks what stands at the list's start (the list, or an empty message), where focus goes after a jump. */
  listStart: (node: HTMLElement | null) => void;
  onOpen: OpenEntry;
  onAdd: () => void;
  onClear: () => void;
  onJump: (href: string) => void;
}) {
  const { items, total, page, pageCount } = use(library);

  if (total === 0 && filtered(query)) {
    return (
      <div className="lib-empty">
        <p ref={listStart} tabIndex={-1} className="lib-empty-title">No titles match these filters</p>
        <Button onClick={onClear}>Clear Filters</Button>
      </div>
    );
  }

  if (total === 0) {
    return (
      <div className="lib-empty">
        <p ref={listStart} tabIndex={-1} className="lib-empty-title">Your library is empty</p>
        <p className="lib-empty-text">
          Search for a film, show or anime, then log it with a status, a 0.0–10.0 rating and your take.
        </p>
        <Button onClick={onAdd}>
          <Plus aria-hidden="true" strokeWidth={2.75} />
          Add a Title
        </Button>
      </div>
    );
  }

  // The list (or an empty message) takes focus after a page jump or a retry, so it's focusable but not a Tab stop.
  return (
    <>
      <ol ref={listStart} tabIndex={-1} className="lib-library" aria-label="Your library">
        {items.flatMap((row) => present(row, pageCount) ?? []).map((item, index) => (
          <li key={item.id}>
            <EntryCard
              item={item}
              href={serializeLibraryQuery(query, new URLSearchParams([...urlKeys, ["entry", item.id]]))}
              lazy={index >= firstPosters}
              onOpen={onOpen}
            />
          </li>
        ))}
      </ol>
      <LibraryPager
        page={page}
        pageCount={pageCount}
        href={(target) => serializeLibraryQuery({ ...query, page: target }, urlKeys)}
        onJump={onJump}
      />
    </>
  );
}

type BoundaryProps = { library: Promise<LibraryView>; onRetry: () => void; children: ReactNode };

/** The list area's error boundary: a page that can't be read shows "Couldn't load your library…" and Try again in
 *  the list's place, while the top bar, the head and the controls stay. Like Next's `catchError`, but that one clears
 *  only on a new pathname and every view here is /library, so this one clears when a new page is handed in (a retry,
 *  or another filter, sort or page). Next's own redirect and not-found errors pass through. */
export class ListBoundary extends Component<BoundaryProps, { failed: boolean; library: Promise<LibraryView> }> {
  state = { failed: false, library: this.props.library };

  static getDerivedStateFromError(error: unknown) {
    unstable_rethrow(error);
    return { failed: true };
  }

  static getDerivedStateFromProps(props: BoundaryProps, state: { library: Promise<LibraryView> }) {
    return props.library === state.library ? null : { failed: false, library: props.library };
  }

  render() {
    return this.state.failed ? <LoadFailed onRetry={this.props.onRetry} /> : this.props.children;
  }
}

/** Try again re-reads the requested view: busy (its label kept) until that page is in or fails again. */
function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const [retrying, startRetry] = useTransition();
  const showSpinner = useDelayedFlag(retrying);
  return (
    <div className="lib-empty">
      <p role="alert" className={cn("lib-empty-text", "lib-load-failed")}>
        Couldn&apos;t load your library. Check your connection and try again.
      </p>
      <Button onClick={() => startRetry(onRetry)} disabled={retrying} aria-busy={retrying || undefined}>
        {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
        Try Again
      </Button>
    </div>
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
