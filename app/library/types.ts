import type { LibraryEntry, SearchResult } from "@/lib/dal";

/** One library entry as the browser gets it: the user's own fields plus the TMDB title (null when unavailable). */
export type LibraryItem = Pick<LibraryEntry, "id" | "mediaType" | "tmdbId" | "status" | "rating" | "take" | "title">;
export type { SearchResult };
