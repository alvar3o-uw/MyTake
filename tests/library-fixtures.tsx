// Shared fixtures for the library view tests. Titles, ids and posters are made up (no TMDB data in git).
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { LibraryScreen } from "@/app/library/library-screen";
import type { LibraryItem, LibraryView, SearchResult } from "@/app/library/types";

const poster = (name: string) => `https://image.tmdb.org/t/p/w500/${name}.jpg`;

export const copperKite: LibraryItem = {
  id: "0b6c9a52-6f0e-4d7c-9a51-5d0f2f4f0a01", mediaType: "movie", tmdbId: 98124001,
  status: "watched", rating: 90, take: "Kept me up well past midnight, and I'd do it again.",
  title: { mediaType: "movie", id: 98124001, name: "Copper Kite", isRomaji: false, year: 2024, medium: "Film",
    posterUrl: poster("painted-lantern"), stillUrl: null },
};

export const paperMaze: LibraryItem = {
  id: "0b6c9a52-6f0e-4d7c-9a51-5d0f2f4f0a02", mediaType: "tv", tmdbId: 98124002,
  status: "watching", rating: null, take: null,
  title: { mediaType: "tv", id: 98124002, name: "Paper Maze", isRomaji: false, year: 2025, medium: "TV",
    posterUrl: poster("folded-street"), stillUrl: null },
};

export const quietHarbor: LibraryItem = {
  id: "0b6c9a52-6f0e-4d7c-9a51-5d0f2f4f0a03", mediaType: "tv", tmdbId: 98124003,
  status: "watchlist", rating: null, take: "Everyone says to watch it slowly.",
  title: { mediaType: "tv", id: 98124003, name: "Shizuka Minato", isRomaji: true, year: 2019, medium: "Anime",
    posterUrl: null, stillUrl: null },
};

export const unavailable: LibraryItem = {
  id: "0b6c9a52-6f0e-4d7c-9a51-5d0f2f4f0a04", mediaType: "movie", tmdbId: 98124004,
  status: "watched", rating: 80, take: "Still thinking about the last scene.", title: null,
};

export function result(item: LibraryItem, logged = false): SearchResult {
  if (!item.title) throw new Error("A search result needs a title");
  return { ...item.title, logged, entryId: logged ? item.id : null };
}

export const kiteResult = result(copperKite);
export const harborResult = result(quietHarbor, true);
export const frostGarden: SearchResult = {
  mediaType: "movie", id: 98124011, name: "Frost Garden", isRomaji: false, year: 2021, medium: "Film",
  posterUrl: poster("frost-garden"), stillUrl: null, logged: false, entryId: null,
};
export const fruitMarket: SearchResult = {
  mediaType: "tv", id: 98124012, name: "Fruit Market", isRomaji: false, year: 2018, medium: "TV",
  posterUrl: null, stillUrl: null, logged: false, entryId: null,
};

export function reply(results: SearchResult[], status = 200) {
  return Response.json(status === 200 ? { results } : { error: "Search is down, try again" }, { status });
}

/** Stubs fetch for /api/search; each call answers through `answer`. */
export function stubSearch(answer: (url: string) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => answer(String(input)));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Stubs fetch so each search call waits until the test settles it. */
export function stubPendingSearch() {
  const calls: { url: string; settle: (response: Response) => void }[] = [];
  const fetchMock = stubSearch((url) => new Promise<Response>((settle) => calls.push({ url, settle })));
  return { fetchMock, calls };
}

/** Answers a held search and lets its reply render, without moving the fake clock. */
export async function settle(call: { settle: (response: Response) => void }, response: Response) {
  await act(async () => {
    call.settle(response);
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  });
}

export function advance(ms: number) {
  return act(() => vi.advanceTimersByTimeAsync(ms));
}

export function libraryView(items: LibraryItem[] = []): Promise<LibraryView> {
  return Promise.resolve({ items, total: items.length, page: 1, pageCount: 1, linkedEntry: null });
}

export async function renderLibrary(items: LibraryItem[] | null = [copperKite, paperMaze, quietHarbor]) {
  const user = userEvent.setup({
    advanceTimers: (ms) => (vi.isFakeTimers() ? vi.advanceTimersByTime(ms) : undefined),
  });
  const library = items === null ? new Promise<LibraryView>(() => {}) : libraryView(items);
  await act(async () => {
    render(<LibraryScreen library={library} />);
  });
  return user;
}

export const addField = () => screen.getByRole("combobox", { name: /add a title/i });
