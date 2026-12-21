import { expect, test } from "vitest";
import { confirmWrite, emptyReconciliation, receivePage, receiveRead, reconcile } from "../app/shows/[id]/reconcile";
import type { ShowView } from "@/app/shows/[id]/types";
import { seasonFetchedAt, seasonOne, seasonTwo, watching, seasonReadFields, readCoverage, tickCoverage, pageCoverage } from "./show-fixtures";

const first = seasonOne[0];
const entry = (progressRevision: number) => ({ ...watching.header, progressRevision, favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null });
const page = (progressRevision: number, rating: number | null): ShowView => ({
  ...watching,
  header: entry(progressRevision),
  ratingsGrid: {
    ...watching.ratingsGrid,
    columns: [{
      seasonNumber: 1, firstEpisodeNumber: 1, unavailable: false,
      cells: [{
        tmdbEpisodeId: first.id, episodeNumber: first.episodeNumber,
        ...(rating === null ? { state: "unrated", rating } : { state: "rated", rating }),
      }],
    }],
  },
});
const read = (progressRevision: number, rating: number | null) => ({ ...seasonReadFields,
  seasonNumber: 1, fetchedAt: seasonFetchedAt, unavailable: false, progressRevision,
  episodes: [{ ...first, rating }, ...seasonOne.slice(1)], coverage: readCoverage(seasonOne),
});

test.each([false, true])("AC9 a Clear observed on the page supersedes an older read (Clear first: %s)", clearFirst => {
  const held = read(2, 82);
  expect(reconcile(page(2, 82), receivePage(emptyReconciliation, page(2, 82))).ratingOf(first.id)).toBe(82);

  // Clear has reached the page at revision 3 while the season request was still outstanding.
  const cleared = page(3, null);
  expect(reconcile(cleared, receivePage(emptyReconciliation, cleared)).ratingOf(first.id)).toBeNull();
  const afterRead = clearFirst ? receiveRead(receivePage(emptyReconciliation, cleared), held)
    : receivePage(receiveRead(emptyReconciliation, held), cleared);
  const result = reconcile(cleared, afterRead);
  expect(result.ratingOf(first.id)).toBeNull();
  expect(result.progress.ticks.has(first.id)).toBe(true);
});

test.each([false, true])("AC9 a newer season observation wins over a local save (read first: %s)", readFirst => {
  const show = page(1, 82);
  const saved = confirmWrite(receivePage(emptyReconciliation, show), {
    kind: "episode-rating", episode: first, value: 74, entry: entry(2), coverage: tickCoverage([first]),
  });
  expect(reconcile(show, saved).ratingOf(first.id)).toBe(74);

  const afterRead = readFirst ? confirmWrite(receiveRead(receivePage(emptyReconciliation, show), read(3, 55)), {
    kind: "episode-rating", episode: first, value: 74, entry: entry(2), coverage: tickCoverage([first]),
  }) : receiveRead(saved, read(3, 55));
  expect(reconcile(show, afterRead).ratingOf(first.id)).toBe(55);
});

test("a local Clear keeps the tick when a held older read arrives", () => {
  const show = page(1, 82);
  const held = read(2, 82);
  const cleared = confirmWrite(receivePage(emptyReconciliation, show), {
    kind: "episode-rating", episode: first, value: null, entry: entry(3), coverage: [],
  });
  const result = reconcile(show, receiveRead(cleared, held));
  expect(result.ratingOf(first.id)).toBeNull();
  expect(result.progress.ticks.has(first.id)).toBe(true);
});

test.each([false, true])("a fresher season read corrects a confirmed bulk tick at the same revision, with pending clicks replayed on top (read first: %s)", readFirst => {
  // Both episodes were ticked by the bulk write. The later catalogue postpones the second.
  const second = seasonOne[1];
  const show = { ...watching, coverage: pageCoverage(watching.ticks.filter(tick => tick.tmdbEpisodeId !== second.id)), ticks: watching.ticks.filter(tick => tick.tmdbEpisodeId !== second.id) };
  const write = { kind: "progress" as const, change: { kind: "tick" as const, episodes: [first, second] }, entry: entry(2), coverage: tickCoverage([first, second]) };
  const later = new Date(+seasonFetchedAt + 1000);
  const observation = { ...read(2, null), fetchedAt: later,
    coverage: readCoverage([first, { ...second, aired: false, ticked: true }, ...seasonOne.slice(2)], later),
    episodes: [first, { ...second, aired: false, ticked: true }, ...seasonOne.slice(2)] };
  const initial = receivePage(emptyReconciliation, show);
  const observed = readFirst ? confirmWrite(receiveRead(initial, observation), write) : receiveRead(confirmWrite(initial, write), observation);
  const next = seasonTwo[2];
  const result = reconcile(show, {
    ...observed,
    pending: new Map([[Symbol(), { kind: "tick", episodes: [next] }]]),
  });
  expect(result.base.ticks.has(first.id)).toBe(true);
  expect(result.base.ticks.has(second.id)).toBe(false);
  expect(result.base.ticks.has(next.id)).toBe(false);
  expect(result.progress.ticks.has(first.id)).toBe(true);
  expect(result.progress.ticks.has(next.id)).toBe(true);
  expect(result.progress.status).toBe("watching");
});
