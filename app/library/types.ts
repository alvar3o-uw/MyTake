import type { LibraryEntry, LibraryListing, LibraryListItem, SearchResult } from "@/lib/dal";

/** One library entry as the browser gets it: the user's own fields plus the TMDB title (null when unavailable), and
 *  for shows the card's progress ("S2E5", "Ep 1071"; Watching only) and the "New season" hint (Watched only). */
export type LibraryItem = Pick<LibraryEntry, "id" | "mediaType" | "tmdbId" | "status" | "rating" | "take" | "title">
  & Partial<Pick<LibraryListItem, "progress" | "progressLabel">>;
export type LibraryView = LibraryListing<LibraryItem> & { linkedEntry: LibraryItem | null };
export type { SearchResult };
