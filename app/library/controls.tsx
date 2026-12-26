"use client";

import { CircleDashed } from "lucide-react";
import { useId, type MouseEvent } from "react";
import { Glide } from "@/components/glide";
import {
  Pagination, PaginationContent, PaginationEllipsis, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious,
} from "@/components/ui/pagination";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { LibraryQuery } from "@/lib/library-query";
import { cn } from "@/lib/utils";
import { statuses } from "./badges";
import { useWide } from "./hooks";

type Sort = LibraryQuery["sort"];

const sortNames: Record<Sort, string> = { rating: "Your Rating", title: "Title A–Z", recent: "Recently Added" };
const sortItems = Object.entries(sortNames).map(([value, label]) => ({ value: value as Sort, label }));

/** The head's count line: every match (not just this page's) and the sort, "24 titles · Your rating". */
export function headText(total: number, sort: Sort) {
  return `${total} ${total === 1 ? "title" : "titles"} · ${sortNames[sort]}`;
}

/** A plain left click, which the screen follows itself; any other click opens the link as the browser does. */
export function plainClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

const mediums = [
  { value: "all", label: "All" },
  { value: "film", label: "Film" },
  { value: "tv", label: "TV" },
  { value: "anime", label: "Anime" },
] as const;
const statusFilters = [{ value: "all", label: "All" }, ...statuses] as const;

/** One choice per group, "All" for none (the entry panel's segments, restyled as filters). */
function Segments<T extends string>({ label, options, value, onPick }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onPick: (value: T) => void;
}) {
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      onValueChange={(next) => { if (next[0]) onPick(next[0] as T); }}
      className="lib-filter"
      spacing={1}
    >
      {options.map((option) => (
        <ToggleGroupItem
          key={option.value}
          value={option.value}
          className="lib-filter-item"
          // Base UI's composite starts its Tab stop on the item marked active (as the panel's status group does).
          data-composite-item-active={option.value === value ? "" : undefined}
        >
          {option.label}
        </ToggleGroupItem>
      ))}
      <Glide pick={value} />
    </ToggleGroup>
  );
}

/** The row under "Library": medium, status, Unrated (Watching and Watched with no rating) and Sort. A change goes
 *  back to page 1. `held`: kept in place but unseen and unreachable, until the first page is in. */
export function LibraryControls({ query, onChange, held = false }: {
  query: LibraryQuery;
  onChange: (next: LibraryQuery) => void;
  held?: boolean;
}) {
  const sortId = useId();
  const change = (patch: Partial<LibraryQuery>) => onChange({ ...query, ...patch, page: 1 });

  return (
    <div className={cn("lib-controls", held && "lib-controls-held")} inert={held}>
      <Segments
        label="Medium"
        options={mediums}
        value={query.medium ?? "all"}
        onPick={(medium) => change({ medium: medium === "all" ? null : medium })}
      />
      <Segments
        label="Status"
        options={statusFilters}
        value={query.status ?? "all"}
        onPick={(status) => change({ status: status === "all" ? null : status })}
      />
      <Toggle className="lib-filter-toggle" pressed={query.unrated} onPressedChange={(unrated) => change({ unrated })}>
        <CircleDashed aria-hidden="true" strokeWidth={2.5} />
        Unrated
      </Toggle>
      <div className="lib-sort">
        <label htmlFor={sortId} className="lib-sort-label">Sort</label>
        <Select items={sortItems} value={query.sort} onValueChange={(sort) => { if (sort) change({ sort }); }}>
          <SelectTrigger id={sortId} className="lib-sort-trigger">
            <SelectValue />
          </SelectTrigger>
          {/* Drops below the trigger (not over it) and appears without motion: it opens from the keyboard too. */}
          <SelectContent className="lib-sort-popup" align="start" sideOffset={8} alignItemWithTrigger={false}>
            {sortItems.map((item) => (
              <SelectItem key={item.value} value={item.value} className="lib-sort-option">{item.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

/** Page numbers to show: the first and the last, this page and `siblings` on each side, the rest folded into gaps,
 *  always 2 × siblings + 5 slots once there are more pages than that (MUI's usePagination rule, one boundary page). */
function pageItems(page: number, count: number, siblings: number): (number | "gap")[] {
  const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
  const start = Math.max(Math.min(page - siblings, count - siblings * 2 - 2), 3);
  const end = Math.min(Math.max(page + siblings, siblings * 2 + 3), count - 2);
  return [
    1,
    ...(start > 3 ? ["gap" as const] : count > 3 ? [2] : []),
    ...range(start, end),
    ...(end < count - 2 ? ["gap" as const] : count > 2 ? [count - 1] : []),
    ...(count > 1 ? [count] : []),
  ];
}

/** Phones: no pages beside this one, and if that still lists all five pages between Previous and Next (seven 44px
 *  links, too wide), the first, this one and the last with gaps between, so the row stays one line at 375px. */
function phonePageItems(page: number, count: number): (number | "gap")[] {
  const items = pageItems(page, count, 0);
  const links = items.filter((item) => item !== "gap").length + Number(page > 1) + Number(page < count);
  if (links <= 6) return items;
  const pages = [...new Set([1, page, count])];
  return pages.flatMap((n, i) => (i > 0 && n - pages[i - 1] > 1 ? ["gap" as const, n] : [n]));
}

/** Previous, the numbered pages and Next, as real links; the screen follows a plain click itself (`onJump`). One
 *  page shows nothing. */
export function LibraryPager({ page, pageCount, href, onJump }: {
  page: number;
  pageCount: number;
  href: (page: number) => string;
  onJump: (href: string) => void;
}) {
  const wide = useWide();
  if (pageCount < 2) return null;

  const to = (target: number) => {
    const url = href(target);
    return {
      href: url,
      onClick(event: MouseEvent<HTMLAnchorElement>) {
        if (!plainClick(event)) return;
        event.preventDefault();
        onJump(url);
      },
    };
  };

  return (
    <Pagination aria-label="Pages" className="lib-pager">
      <PaginationContent className="lib-pager-list">
        {page > 1 && (
          <PaginationItem>
            <PaginationPrevious className="lib-page lib-page-step" {...to(page - 1)} />
          </PaginationItem>
        )}
        {(wide ? pageItems(page, pageCount, 1) : phonePageItems(page, pageCount)).map((item, index) => (
          <PaginationItem key={item === "gap" ? `gap-${index}` : item}>
            {item === "gap" ? (
              <PaginationEllipsis className="lib-page-gap" />
            ) : (
              <PaginationLink className="lib-page" isActive={item === page} aria-label={`Page ${item}`} {...to(item)}>
                {item}
              </PaginationLink>
            )}
          </PaginationItem>
        ))}
        {page < pageCount && (
          <PaginationItem>
            <PaginationNext className="lib-page lib-page-step" {...to(page + 1)} />
          </PaginationItem>
        )}
      </PaginationContent>
    </Pagination>
  );
}
