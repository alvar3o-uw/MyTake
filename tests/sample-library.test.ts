import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LibraryItem } from "../app/library/types";
import sampleLibrary from "../fixtures/sample-library.json";
import * as dal from "../lib/dal";

const { getDb, headers } = vi.hoisted(() => ({
  getDb: vi.fn(() => { throw new Error("Sample entries accessed the database"); }),
  headers: vi.fn(async () => new Headers()),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("next/headers", () => ({ headers }));
vi.mock("../lib/db", () => ({ getDb }));

const titles = new Map<number, { name: string; year: number }>([
  [94605, { name: "Ámber Pond", year: 2024 }],
  [1429, { name: "Moss Lantern", year: 2018 }],
  [693134, { name: "amber pond", year: 2007 }],
  [209867, { name: "Willow Stop", year: 2019 }],
  [76341, { name: "Pebble Roof", year: 2021 }],
  [26867, { name: "birch house", year: 2023 }],
  [666277, { name: "Copper Kite", year: 2025 }],
  [976893, { name: "A Lost Kite", year: 2022 }],
  [95396, { name: "Glass Silo", year: 2024 }],
  [126308, { name: "Tin Gate", year: 2020 }],
  [129, { name: "Paper Pier", year: 2008 }],
  [136315, { name: "Fern Map", year: 2026 }],
]);

function tmdbReply(input: Parameters<typeof fetch>[0]) {
  const [, , mediaType, rawId] = new URL(String(input)).pathname.split("/");
  const id = Number(rawId);
  const title = titles.get(id);
  if (!title) return new Response(null, { status: 404 });

  const film = mediaType === "movie";
  return Response.json({
    id,
    [film ? "original_title" : "original_name"]: `Draft ${title.name}`,
    [film ? "release_date" : "first_air_date"]: `${title.year}-02-01`,
    original_language: "en",
    poster_path: "/paper-poster.jpg",
    backdrop_path: "/painted-still.jpg",
    genres: [{ id: 18 }],
    origin_country: ["US"],
    translations: { translations: [{ iso_639_1: "en", iso_3166_1: "US", data: { [film ? "title" : "name"]: title.name } }] },
    alternative_titles: { [film ? "titles" : "results"]: [] },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input) => tmdbReply(input)));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("returns all 12 fixture entries with sample IDs and catalog titles without a session or database", async () => {
  const items: LibraryItem[] = await dal.listSampleEntries();
  expect(items).toHaveLength(12);
  expect(items).toEqual(expect.arrayContaining(sampleLibrary.entries.map((entry) => ({
    ...entry,
    id: `sample-${entry.mediaType}-${entry.tmdbId}`,
    title: {
      ...titles.get(entry.tmdbId),
      id: entry.tmdbId,
      mediaType: entry.mediaType,
      isRomaji: false,
      medium: entry.mediaType === "movie" ? "Film" : "TV",
      posterUrl: "https://image.tmdb.org/t/p/w500/paper-poster.jpg",
      stillUrl: "https://image.tmdb.org/t/p/w1280/painted-still.jpg",
    },
  }))));
  expect(headers).not.toHaveBeenCalled();
  expect(getDb).not.toHaveBeenCalled();
});

test("sorts by name ignoring case and accents, breaks ties by year, and puts one failed TMDB title last", async () => {
  vi.mocked(fetch).mockImplementation(async (input) =>
    new URL(String(input)).pathname === "/3/movie/976893"
      ? new Response(null, { status: 502 })
      : tmdbReply(input));

  const items = await dal.listSampleEntries();
  expect(items.map(({ tmdbId }) => tmdbId)).toEqual([
    693134, 94605, 26867, 666277, 136315, 95396, 1429, 129, 76341, 126308, 209867, 976893,
  ]);
  expect(items.filter(({ title }) => title === null).map(({ id }) => id)).toEqual(["sample-movie-976893"]);
});
