import { expect, test } from "vitest";
import { needsSeasonRead } from "../app/shows/[id]/reconcile";
import { seasonFetchedAt, seasonOneRead } from "./show-fixtures";

test("reopening a season does not repeat a read already requested for the same catalogue observation", () => {
  const loaded = { state: "ready" as const, list: seasonOneRead, order: 1 };
  const previous = +seasonFetchedAt;
  const newer = previous + 1000;
  expect(needsSeasonRead(undefined, previous)).toBe(true);
  expect(needsSeasonRead(loaded, previous)).toBe(false);
  expect(needsSeasonRead(loaded, newer)).toBe(true);
  expect(needsSeasonRead(loaded, newer, newer)).toBe(false);
  // A new catalogue observation can still trigger a fresher read.
  expect(needsSeasonRead(loaded, newer + 1000, newer)).toBe(true);
  expect(needsSeasonRead({ state: "failed" }, newer)).toBe(true);
});
