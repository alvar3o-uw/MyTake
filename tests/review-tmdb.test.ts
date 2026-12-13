import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { getTitleDetails, searchTitles } from "../lib/tmdb";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));

const film = {
  id: 99175001,
  media_type: "movie",
  title: "Folding Beacon",
  original_title: "Folding Beacon",
  original_language: "en",
  genre_ids: [18],
};
const show = {
  id: 99175002,
  media_type: "tv",
  name: "Garden Semaphore",
  original_name: "Garden Semaphore",
  original_language: "en",
  genre_ids: [18],
};
const fetchStub = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchStub.mockReset();
  vi.stubGlobal("fetch", fetchStub);
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test.each([
  ["a row without media_type", { id: 99175003 }, film],
  ["a non-object row", "fixture", show],
  ["a row with a non-string media_type", { media_type: 42 }, film],
])("search drops %s and returns the valid sibling", async (_label, malformed, kept) => {
  fetchStub.mockResolvedValueOnce(Response.json({ results: [malformed, kept] }));
  await expect(searchTitles("fixture")).resolves.toMatchObject([{ id: kept.id }]);
});

test("search is unavailable when the response contains only malformed rows", async () => {
  fetchStub.mockResolvedValueOnce(Response.json({ results: [null, {}, { media_type: 42 }] }));
  await expect(searchTitles("fixture")).rejects.toMatchObject({ code: "unavailable" });
});

test("search counts only movie and TV rows toward the eight-hit cap and keeps their order", async () => {
  const films = Array.from({ length: 8 }, (_, index) => ({ ...film, id: film.id + 10 + index }));
  fetchStub.mockResolvedValueOnce(Response.json({
    results: [{ media_type: "person" }, null, {}, show, ...films],
  }));

  expect((await searchTitles("fixture")).map(({ id }) => id)).toEqual([
    show.id, ...films.slice(0, 7).map(({ id }) => id),
  ]);
});

test.each([
  ["a missing type", { title: "Fixture title" }],
  ["a non-object value", ["fixture"]],
  ["a missing title", { type: "Romaji" }],
])("details skip an alternative with %s and use the next romaji title", async (_label, invalid) => {
  fetchStub.mockResolvedValueOnce(Response.json({
    ...film,
    genres: [{ id: 18 }],
    origin_country: ["JP"],
    original_language: "ja",
    translations: { translations: [] },
    alternative_titles: { titles: [invalid, { type: "Romaji", title: "Akari no Michi" }] },
  }));
  await expect(getTitleDetails("movie", film.id)).resolves.toMatchObject({
    name: "Akari no Michi", isRomaji: true,
  });
});
