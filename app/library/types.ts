import type { LibraryEntry, LibraryListing, LibraryListItem, SearchResult } from "@/lib/dal";

/** One library entry as the browser gets it: the user's own fields plus the TMDB title (null when unavailable), and
 *  for shows the card's progress ("S2E5", "Ep 1071"; Watching only), the "New season" hint (Watched only) and the
 *  favourite or top season lines (F6 AC11). */
export type LibraryItem = Pick<LibraryEntry, "id" | "mediaType" | "tmdbId" | "status" | "rating" | "take" | "title">
  & Partial<Pick<LibraryListItem, "progress" | "progressLabel" | "showExtras">>;
export type LibraryView = LibraryListing<LibraryItem> & { linkedEntry: LibraryItem | null };
export type { SearchResult };
