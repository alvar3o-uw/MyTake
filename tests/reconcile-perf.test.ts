import { expect, test } from "vitest";
import { confirmWrite, emptyReconciliation, receivePage, receiveRead, reconcile } from "../app/shows/[id]/reconcile";
import { rated, ratedEntry, seasonOneRead } from "./show-fixtures";

test("an equal-revision page indexes its columns in a single pass", () => {
  let visits = 0;
  const columns = rated.ratingsGrid.columns.map(column => ({
    ...column,
    get seasonNumber() {
      visits++;
      return column.seasonNumber;
    },
  }));
  const page = { ...rated, ratingsGrid: { ...rated.ratingsGrid, columns } };
  const initial = receivePage(emptyReconciliation, page);
  visits = 0;
  const state = receivePage(initial, page);
  expect(reconcile(page, state).ratingOf(1201)).toBe(96);
  expect(visits).toBeLessThanOrEqual(columns.length);
});

test("learning a reset drops older observations and late replies cannot restore them", () => {
  const reset = ratedEntry({ status: "watchlist", progressRevision: 2, headerRevision: 1, rating: null, take: null });
  const initial = receivePage(emptyReconciliation, rated);
  const state = confirmWrite(initial, { kind: "progress", change: { kind: "status", status: "watchlist", cleared: true }, entry: reset, coverage: [] });
  expect(state.confirmed.ticks.size).toBe(0);
  expect(state.confirmed.episodeRatings.size).toBe(0);
  expect(state.confirmed.seasonRatings.size).toBe(0);
  const late = receiveRead(receivePage(state, rated), seasonOneRead);
  expect(late.confirmed.ticks.size).toBe(0);
  expect(late.confirmed.episodeRatings.size).toBe(0);
  expect(late.confirmed.seasonRatings.size).toBe(0);
  expect(reconcile(rated, late).ratingOf(1201)).toBeNull();

  const newRead = { ...seasonOneRead, progressRevision: 3 };
  const current = receiveRead(late, newRead);
  expect(reconcile(rated, current).ratingOf(1101)).toBe(82);
  expect(reconcile(rated, current).base.ticks.has(1101)).toBe(true);
  expect(reconcile(rated, current).seasonRating(rated.seasons[0])).toBe(88);
});
