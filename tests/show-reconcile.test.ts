import { expect, test } from "vitest";
import { confirmWrite, emptyReconciliation, receiveRead, reconcile } from "../app/shows/[id]/reconcile";
import type { ShowView } from "@/app/shows/[id]/types";
import { seasonFetchedAt, seasonOne, seasonTwo, watching, seasonReadFields, readCoverage } from "./show-fixtures";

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

test("AC9 a held older read arriving after a Clear observed on the page cannot restore its rating", () => {
  const held = read(2, 82);
  expect(reconcile(page(2, 82), emptyReconciliation).ratingOf(first.id)).toBe(82);

  // Clear has reached the page at revision 3 while the season request was still outstanding.
  const cleared = page(3, null);
  expect(reconcile(cleared, emptyReconciliation).ratingOf(first.id)).toBeNull();
  const afterRead = receiveRead(emptyReconciliation, held);
  const result = reconcile(cleared, afterRead);
  expect(result.ratingOf(first.id)).toBeNull();
  expect(result.progress.ticks.has(first.id)).toBe(true);
});

test("AC9 a newer season observation replaces a local save for the same episode", () => {
  const show = page(1, 82);
  const saved = confirmWrite(emptyReconciliation, {
    kind: "episode-rating", episode: first, value: 74, entry: entry(2),
  });
  expect(reconcile(show, saved).ratingOf(first.id)).toBe(74);

  const afterRead = receiveRead(saved, read(3, 55));
  expect(reconcile(show, afterRead).ratingOf(first.id)).toBe(55);
});

test("a local Clear keeps the tick when a held older read arrives", () => {
  const show = page(1, 82);
  const held = read(2, 82);
  const cleared = confirmWrite(emptyReconciliation, {
    kind: "episode-rating", episode: first, value: null, entry: entry(3),
  });
  const result = reconcile(show, receiveRead(cleared, held));
  expect(result.ratingOf(first.id)).toBeNull();
  expect(result.progress.ticks.has(first.id)).toBe(true);
});

test("a verified season read corrects a bulk tick prediction at the same revision, with pending clicks replayed on top", () => {
  // The client predicted both episodes had aired; the server verified that the second has not.
  const second = seasonOne[1];
  const show = { ...watching, ticks: watching.ticks.filter(tick => tick.tmdbEpisodeId !== second.id) };
  const saved = confirmWrite(emptyReconciliation, {
    kind: "progress", change: { kind: "tick", episodes: [first, second] }, entry: entry(2),
  });
  const observed = receiveRead(saved, { ...read(2, null),
    coverage: readCoverage([first, { ...second, aired: false, ticked: false }, ...seasonOne.slice(2)]),
    episodes: [first, { ...second, aired: false, ticked: false }, ...seasonOne.slice(2)] });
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
