import { randomUUID } from "node:crypto";
import { cacheLife } from "next/cache";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));

const film = {
  id: 98123001,
  title: "Copper Lantern",
  original_title: "La lampe de cuivre",
  original_language: "fr",
  release_date: "2022-04-30",
  poster_path: "/copper-lantern.jpg",
};
const tv = {
  id: 98123002,
  name: "Paper Orchard",
  original_name: "紙の果樹園",
  origin_country: ["JP"],
  original_language: "ja",
  first_air_date: "2024-07-01",
  poster_path: null,
};
const filmHit = { ...film, media_type: "movie", genre_ids: [18] };
const tvHit = { ...tv, media_type: "tv", genre_ids: [16] };
const filmDetail = {
  ...film,
  genres: [{ id: 18, name: "Drama" }],
  origin_country: ["FR"],
  translations: { translations: [{ iso_639_1: "en", iso_3166_1: "US", data: { title: film.title } }] },
  alternative_titles: { titles: [] },
};
const tvDetail = {
  ...tv,
  genres: [{ id: 16, name: "Animation" }],
  translations: { translations: [{ iso_639_1: "en", iso_3166_1: "US", data: { name: tv.name } }] },
  alternative_titles: { results: [{ iso_3166_1: "JP", title: "Kami no Kajuen", type: "Romaji" }] },
};
const seasonSummary = { id: 310, season_number: 1, name: "Season 1", episode_count: 1, air_date: "2024-07-01" };
const appendedSeason = {
  _id: "6151f0ae784452002a7cd8e3", season_number: 1, name: "Season 1", air_date: "2024-07-01",
  networks: [], overview: "", poster_path: null, vote_average: 0,
  episodes: [{ id: 311, season_number: 1, episode_number: 1, name: "Pilot", air_date: "2024-07-01" }],
};
const unavailable = { code: "unavailable", message: "TMDB unavailable" };
const notFound = { code: "not-found", message: "TMDB title not found" };
const fetchStub = vi.fn<typeof fetch>();
let catalog: typeof import("../lib/tmdb");
let token: string;

function searchReply(results: unknown[]) {
  return Response.json({ page: 1, results, total_pages: 1, total_results: results.length });
}

beforeEach(async () => {
  vi.resetModules();
  fetchStub.mockReset();
  vi.stubGlobal("fetch", fetchStub);
  token = randomUUID();
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", token);
  vi.spyOn(console, "info").mockImplementation(() => {});
  catalog = await import("../lib/tmdb");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const episodeLists = [{
  id: 310, seasonNumber: 1, fetchedAt: expect.any(Date),
  episodes: [{ id: 311, seasonNumber: 1, episodeNumber: 1, name: "Pilot", airDate: "2024-07-01" }],
}];

test.each([
  {
    // Relevant fields from https://docs.rs/crate/tmdb-api/0.2.0/source/assets/tv-details-complex.json
    id: 2,
    status: "Ended", in_production: false,
    last_episode_to_air: { season_number: 1, episode_number: 6, air_date: "2002-12-14" },
    next_episode_to_air: null,
    last: { seasonNumber: 1, episodeNumber: 6, airDate: "2002-12-14" }, next: null,
  },
  {
    // The Bear capture, figure 87, with the DTO's numeric wrappers removed to match TMDB's wire format.
    // https://burjcdigital.urjc.es/server/api/core/bitstreams/4c248be2-1532-4964-bd12-ef52cf6344e4/content#page=104
    id: 136315,
    status: "Returning Series", in_production: true,
    last_episode_to_air: { season_number: 3, episode_number: 10, air_date: "2024-06-26" },
    next_episode_to_air: { season_number: 4, episode_number: 1, air_date: "2025-06-25" },
    last: { seasonNumber: 3, episodeNumber: 10, airDate: "2024-06-26" },
    next: { seasonNumber: 4, episodeNumber: 1, airDate: "2025-06-25" },
  },
])("L1 TMDB refresh parses captured airing fields for TV $id", async ({ last, next, ...airing }) => {
  fetchStub.mockResolvedValueOnce(Response.json({ ...tvDetail, ...airing }));

  await expect(catalog.fetchTitleForRefresh("tv", airing.id, new AbortController().signal)).resolves.toMatchObject({
    summary: { lastEpisodeToAir: last, nextEpisodeToAir: next, airingStatus: airing.status, inProduction: airing.in_production },
  });
  expect(fetchStub).toHaveBeenCalledTimes(1);
  expect(new URL(String(fetchStub.mock.calls[0][0])).pathname).toBe(`/3/tv/${airing.id}`);
});

test("L1 TMDB airing metadata excludes specials and accepts a regular episode without a date", async () => {
  fetchStub.mockResolvedValueOnce(Response.json({
    ...tvDetail,
    last_episode_to_air: { season_number: 0, episode_number: 1, air_date: "2026-12-01" },
    next_episode_to_air: { season_number: 1, episode_number: 2, air_date: null },
  }));

  await expect(catalog.checkTitle("tv", tv.id)).resolves.toMatchObject({
    lastEpisodeToAir: null, nextEpisodeToAir: { seasonNumber: 1, episodeNumber: 2, airDate: null },
    airingStatus: null, inProduction: null,
  });
});

test.each([
  ["getShowCatalog", { lists: episodeLists }],
  ["getShowEpisodeLists", episodeLists],
] as const)("%s uses the summary season ID for an id-less appended season", async (read, expected) => {
  fetchStub
    .mockResolvedValueOnce(Response.json({ id: tv.id, seasons: [seasonSummary] }))
    .mockResolvedValueOnce(Response.json({ id: tv.id, "season/1": appendedSeason }));

  await expect(catalog[read](tv.id)).resolves.toMatchObject(expected);
});

test.each(["season endpoint", "appended catalogue"] as const)(
  "L3 AC8 %s carries stills and overviews for every episode", async (source) => {
    // Give this fixture its own TMDB request queue, which is keyed by the clock object.
    vi.stubGlobal("performance", { now: performance.now.bind(performance) });
    const [pilot] = appendedSeason.episodes;
    const season = {
      ...appendedSeason, id: seasonSummary.id,
      episodes: [
        { ...pilot, still_path: null, overview: "" },
        { ...pilot, id: 312, episode_number: 2, air_date: null,
          still_path: "/attic.jpg", overview: "They discover what is in the attic." },
        { ...pilot, id: 313, episode_number: 3, still_path: null, overview: null },
        { ...pilot, id: 314, episode_number: 4 },
      ],
    };
    const summary = { id: season.id, seasonNumber: 1, episodeCount: season.episodes.length };
    if (source === "season endpoint") {
      fetchStub.mockResolvedValueOnce(Response.json(season));
    } else {
      fetchStub
        .mockResolvedValueOnce(Response.json({
          id: tv.id, seasons: [{ ...seasonSummary, episode_count: summary.episodeCount }],
        }))
        .mockResolvedValueOnce(Response.json({ id: tv.id, "season/1": season }));
    }

    const lists = source === "season endpoint" ? [await catalog.getSeasonEpisodes(tv.id, summary)]
      : await catalog.getShowEpisodeLists(tv.id);
    expect(lists).toMatchObject([{ episodes: [
      { id: 311, stillUrl: null, overview: null },
      { id: 312, stillUrl: "https://image.tmdb.org/t/p/w300/attic.jpg", overview: "They discover what is in the attic." },
      { id: 313, stillUrl: null, overview: null },
      { id: 314, stillUrl: null, overview: null },
    ] }]);
  },
);

test.each([
  ["missing", undefined],
  ["misnumbered", { ...appendedSeason, season_number: 2, episodes: [] }],
])("getShowEpisodeLists rejects a %s appended season", async (_label, season) => {
  fetchStub
    .mockResolvedValueOnce(Response.json({ id: tv.id, seasons: [seasonSummary] }))
    .mockResolvedValueOnce(Response.json({ id: tv.id, "season/1": season }));

  await expect(catalog.getShowEpisodeLists(tv.id)).rejects.toMatchObject(unavailable);
});

test("search keeps only films and shows, up to eight in TMDB order", async () => {
  const moreFilms = Array.from({ length: 8 }, (_, index) => ({
    ...filmHit, id: film.id + index + 10,
  }));
  fetchStub.mockResolvedValueOnce(searchReply([
    { media_type: "person", id: 98123003, name: "Pat Dune" },
    filmHit,
    { media_type: "collection", id: 98123004, name: "The Lanterns" },
    tvHit,
    ...moreFilms,
  ]));

  const results = await catalog.searchTitles("paper & copper");
  expect(results.slice(0, 2)).toEqual([
    { mediaType: "movie", id: film.id, name: film.title, isRomaji: false, year: 2022, medium: "Film",
      posterUrl: "https://image.tmdb.org/t/p/w500/copper-lantern.jpg", stillUrl: null },
    { mediaType: "tv", id: tv.id, name: tv.name, isRomaji: false, year: 2024, medium: "Anime",
      posterUrl: null, stillUrl: null },
  ]);
  expect(results.map(({ id }) => id)).toEqual([film.id, tv.id, ...moreFilms.slice(0, 6).map(({ id }) => id)]);
  expect(fetchStub).toHaveBeenCalledTimes(1);
  const url = new URL(String(fetchStub.mock.calls[0][0]));
  expect(url.origin + url.pathname).toBe("https://api.themoviedb.org/3/search/multi");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    query: "paper & copper", include_adult: "false", language: "en-US",
  });
});

test("search uses the English hit directly when its name matches the original", async () => {
  fetchStub
    .mockResolvedValueOnce(searchReply([{
      ...filmHit, original_title: film.title, original_language: "en", backdrop_path: "/lantern-courtyard.png",
    }]))
    .mockResolvedValueOnce(Response.json({ ...filmDetail, original_title: film.title, original_language: "en" }));

  const results = await catalog.searchTitles("copper");
  expect(fetchStub).toHaveBeenCalledTimes(1);
  expect(results).toMatchObject([{
    id: film.id, name: film.title, isRomaji: false, stillUrl: "https://image.tmdb.org/t/p/w1280/lantern-courtyard.png",
  }]);
});

test.each([
  ["a non-English hit with a matching name", { title: film.original_title }],
  ["an English hit with an empty name", { title: "", original_language: "en", original_title: film.title }],
] as const)("search uses details for %s", async (_label, fields) => {
  fetchStub
    .mockResolvedValueOnce(searchReply([{ ...filmHit, ...fields }]))
    .mockResolvedValueOnce(Response.json(filmDetail));

  await expect(catalog.searchTitles("copper")).resolves.toMatchObject([{ id: film.id, name: film.title }]);
  expect(fetchStub).toHaveBeenCalledTimes(2);
  expect(new URL(String(fetchStub.mock.calls[1][0])).pathname).toBe(`/3/movie/${film.id}`);
});

test.each([
  ["title fields", { id: 0 }],
  ["genre IDs", { genre_ids: ["18"] }],
  ["name", { title: null }],
  ["origin country", { origin_country: [42] }],
] as const)("search drops a hit with malformed %s after applying the eight-hit cap", async (_label, fields) => {
  const moreFilms = Array.from({ length: 6 }, (_, index) => ({ ...filmHit, id: film.id + index + 10 }));
  fetchStub.mockResolvedValueOnce(searchReply([
    filmHit, { ...filmHit, id: film.id + 20, ...fields }, tvHit, ...moreFilms,
  ]));

  const results = await catalog.searchTitles("paper & copper");
  expect(results.map(({ id }) => id)).toEqual([film.id, tv.id, ...moreFilms.slice(0, 5).map(({ id }) => id)]);
  expect(fetchStub).toHaveBeenCalledTimes(1);
});

test.each([404, 503])("search drops a hit whose details return HTTP %s", async status => {
  const badId = film.id + 20;
  fetchStub
    .mockResolvedValueOnce(searchReply([filmHit, { ...filmHit, id: badId, title: "" }, tvHit]))
    .mockResolvedValueOnce(new Response(null, { status }));

  const results = await catalog.searchTitles("paper & copper");
  expect(results.map(({ id }) => id)).toEqual([film.id, tv.id]);
  expect(fetchStub).toHaveBeenCalledTimes(2);
  expect(new URL(String(fetchStub.mock.calls[1][0])).pathname).toBe(`/3/movie/${badId}`);
});

test("search is unavailable when every film or show hit is dropped", async () => {
  fetchStub
    .mockResolvedValueOnce(searchReply([{ ...filmHit, title: null }, { ...tvHit, name: "" }]))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));

  await expect(catalog.searchTitles("paper & copper")).rejects.toMatchObject(unavailable);
  expect(fetchStub).toHaveBeenCalledTimes(2);
});

test("search returns no titles for empty results or people-only results", async () => {
  fetchStub
    .mockResolvedValueOnce(searchReply([]))
    .mockResolvedValueOnce(searchReply([{ media_type: "person", id: 98123003, name: "Pat Dune" }]));

  await expect(catalog.searchTitles("paper & copper")).resolves.toEqual([]);
  await expect(catalog.searchTitles("pat dune")).resolves.toEqual([]);
  expect(fetchStub).toHaveBeenCalledTimes(2);
});

test("search propagates programming errors from the details lookup", async () => {
  const error = new TypeError("unexpected cache failure");
  vi.mocked(cacheLife).mockImplementationOnce(() => { throw error; });
  fetchStub.mockResolvedValueOnce(searchReply([filmHit, { ...tvHit, name: "" }]));

  await expect(catalog.searchTitles("paper & copper")).rejects.toBe(error);
});

test("a search hit builds a w1280 still URL from its backdrop path", async () => {
  fetchStub.mockResolvedValueOnce(searchReply([{ ...filmHit, backdrop_path: "/lantern-courtyard.png" }]));
  await expect(catalog.searchTitles("copper")).resolves.toMatchObject([
    { stillUrl: "https://image.tmdb.org/t/p/w1280/lantern-courtyard.png" },
  ]);
});

test("a details reply builds a w1280 still URL from its backdrop path", async () => {
  fetchStub.mockResolvedValueOnce(Response.json({ ...tvDetail, backdrop_path: "/orchard-at_dusk.WEBP" }));
  await expect(catalog.getTitleDetails("tv", tv.id)).resolves.toMatchObject({
    stillUrl: "https://image.tmdb.org/t/p/w1280/orchard-at_dusk.WEBP",
  });
});

test.each([
  ["missing", undefined],
  ["null", null],
  ["empty", ""],
])("a %s backdrop path gives a null still URL", async (_label, backdrop_path) => {
  fetchStub.mockResolvedValueOnce(Response.json({ ...filmDetail, backdrop_path }));
  await expect(catalog.getTitleDetails("movie", film.id)).resolves.toMatchObject({ stillUrl: null });
});

test.each(["/scenes/lantern.jpg", "/lantern.gif", 42])(
  "a malformed backdrop path (%j) is unavailable like a malformed poster path",
  async path => {
    fetchStub
      .mockResolvedValueOnce(Response.json({ ...filmDetail, poster_path: path }))
      .mockResolvedValueOnce(Response.json({ ...filmDetail, backdrop_path: path }));
    await expect(catalog.getTitleDetails("movie", film.id)).rejects.toMatchObject(unavailable);
    await expect(catalog.getTitleDetails("movie", film.id)).rejects.toMatchObject(unavailable);
  },
);

test.each([
  ["movie", [16], ["JP"], "en", "Anime"],
  ["tv", [16], ["FR"], "ja", "Anime"],
  ["movie", [16], ["FR"], "fr", "Film"],
  ["tv", [16], ["FR"], "fr", "TV"],
  ["movie", [18], ["JP"], "ja", "Film"],
  ["tv", [18], ["JP"], "ja", "TV"],
] as const)("anime rule for %s with genres %j, origin %j and language %s", async (type, genres, countries, language, medium) => {
  const detail = type === "movie" ? filmDetail : tvDetail;
  fetchStub.mockResolvedValueOnce(Response.json({
    ...detail, genres: genres.map(id => ({ id })), origin_country: countries, original_language: language,
  }));
  await expect(catalog.getTitleDetails(type, detail.id)).resolves.toMatchObject({ mediaType: type, medium });
});

test("search checks film details when animated film hits lack the origin country", async () => {
  fetchStub
    .mockResolvedValueOnce(searchReply([{ ...filmHit, genre_ids: [16] }]))
    .mockResolvedValueOnce(Response.json({ ...filmDetail, origin_country: ["JP"], genres: [{ id: 16 }] }));

  await expect(catalog.searchTitles("copper")).resolves.toMatchObject([{ id: film.id, medium: "Anime" }]);
});

test.each([
  ["explicit English", tv.name, tvDetail.alternative_titles.results, tv.name, false],
  ["English spelled like the original", tv.original_name, tvDetail.alternative_titles.results, tv.original_name, false],
  ["empty English", "", tvDetail.alternative_titles.results, "Kami no Kajuen", true],
  ["whitespace English and an alternate romanization label", "  ", [
    { iso_3166_1: "JP", title: "Kami no Kajuen", type: "Hepburn Romanization" },
  ], "Kami no Kajuen", true],
  ["absent English and no labelled romaji", undefined, [
    { iso_3166_1: "JP", title: "Paper Garden", type: "" },
  ], tv.original_name, false],
] as const)("name rule with %s applies to details and same-name search hits", async (_label, english, alternatives, name, isRomaji) => {
  const detail = {
    ...tvDetail,
    translations: { translations: [
      { iso_639_1: "en", iso_3166_1: "GB", data: { name: "The Paper Trees" } },
      ...(english === undefined ? [] : [{ iso_639_1: "en", iso_3166_1: "US", data: { name: english } }]),
    ] },
    alternative_titles: { results: alternatives },
  };
  fetchStub
    .mockResolvedValueOnce(Response.json(detail))
    .mockResolvedValueOnce(searchReply([{ ...tvHit, name: tv.original_name }]))
    .mockResolvedValueOnce(Response.json(detail));
  await expect(catalog.getTitleDetails("tv", tv.id)).resolves.toMatchObject({ name, isRomaji });
  await expect(catalog.searchTitles("orchard")).resolves.toMatchObject([{ name, isRomaji }]);
});

test("film details use alternative_titles.titles and posters come only from poster_path", async () => {
  fetchStub
    .mockResolvedValueOnce(Response.json({
      ...filmDetail,
      translations: { translations: [] },
      alternative_titles: { titles: [{ iso_3166_1: "JP", title: "Dō no Rantan", type: "romanization" }] },
    }))
    .mockResolvedValueOnce(Response.json({ ...tvDetail, poster_path: undefined, backdrop_path: "/orchard.jpg" }));

  await expect(catalog.getTitleDetails("movie", film.id)).resolves.toMatchObject({
    name: "Dō no Rantan", isRomaji: true, posterUrl: "https://image.tmdb.org/t/p/w500/copper-lantern.jpg",
  });
  await expect(catalog.getTitleDetails("tv", tv.id)).resolves.toMatchObject({ posterUrl: null });
});

test("the read token travels only in the Authorization header and logs contain only the TMDB path", async () => {
  fetchStub.mockResolvedValueOnce(Response.json(filmDetail));
  const result = await catalog.checkTitle("movie", film.id);

  const [input, init] = fetchStub.mock.calls[0];
  const url = new URL(String(input));
  expect(url.origin + url.pathname).toBe(`https://api.themoviedb.org/3/movie/${film.id}`);
  expect(url.searchParams.get("append_to_response")).toBe("translations,alternative_titles");
  expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${token}`);
  expect(JSON.stringify([String(input), init?.body, result])).not.toContain(token);
  expect(vi.mocked(console.info)).toHaveBeenCalledOnce();
  expect(JSON.stringify(vi.mocked(console.info).mock.calls)).toContain(url.pathname);
  expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(token);
});

test.each([401, 503])("TMDB HTTP %s is unavailable and errors omit upstream text", async status => {
  fetchStub.mockResolvedValueOnce(Response.json({ status_message: token }, { status }));
  await expect(catalog.searchTitles("copper")).rejects.toMatchObject(unavailable);
});

test("a network exception is unavailable and drops the original error", async () => {
  fetchStub.mockRejectedValueOnce(new Error(token));
  await expect(catalog.checkTitle("movie", film.id)).rejects.toMatchObject({ ...unavailable, cause: undefined });
});

test("a TMDB call still waiting for its body is aborted at five seconds", async () => {
  vi.useFakeTimers();
  fetchStub.mockImplementationOnce(async (_input, init) => {
    const response = new Response();
    vi.spyOn(response, "json").mockImplementation(() => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error(token)), { once: true });
    }));
    return response;
  });
  const result = catalog.checkTitle("tv", tv.id);
  const rejected = expect(result).rejects.toMatchObject(unavailable);
  await vi.advanceTimersByTimeAsync(4999);
  expect(fetchStub.mock.calls[0][1]?.signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await rejected;
  expect(fetchStub.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

test("malformed JSON, search envelopes, title hits and details are unavailable", async () => {
  fetchStub
    .mockResolvedValueOnce(new Response("invalid {"))
    .mockResolvedValueOnce(Response.json({ results: {} }))
    .mockResolvedValueOnce(searchReply([{ media_type: "movie", id: film.id }]))
    .mockResolvedValueOnce(Response.json({ ...filmDetail, translations: { translations: null } }));
  for (let i = 0; i < 3; i++) {
    await expect(catalog.searchTitles("copper")).rejects.toMatchObject(unavailable);
  }
  await expect(catalog.getTitleDetails("movie", film.id)).rejects.toMatchObject(unavailable);
});

test("a failed cached lookup throws and the next lookup can succeed", async () => {
  fetchStub
    .mockResolvedValueOnce(Response.json({ status_message: token }, { status: 500 }))
    .mockResolvedValueOnce(Response.json(tvDetail));
  await expect(catalog.getTitleDetails("tv", tv.id)).rejects.toMatchObject(unavailable);
  await expect(catalog.getTitleDetails("tv", tv.id)).resolves.toMatchObject({ id: tv.id });
  expect(fetchStub).toHaveBeenCalledTimes(2);
});

test("a detail 404 is distinct from unavailable in the add check and cached lookup", async () => {
  fetchStub.mockImplementation(async () => Response.json({ status_code: 34 }, { status: 404 }));
  await expect(catalog.checkTitle("movie", film.id)).rejects.toMatchObject(notFound);
  await expect(catalog.getTitleDetails("tv", tv.id)).rejects.toMatchObject(notFound);
  await expect(catalog.searchTitles("copper")).rejects.toMatchObject(unavailable);
});

test("library details start at most twenty requests in any rolling second", async () => {
  vi.useFakeTimers();
  const starts: number[] = [];
  fetchStub.mockImplementation(async input => {
    starts.push(Date.now());
    const id = Number(new URL(String(input)).pathname.split("/").at(-1));
    return Response.json({ ...filmDetail, id });
  });

  const pending = Array.from({ length: 45 }, (_, index) => catalog.getTitleDetails("movie", film.id + index));
  await vi.advanceTimersByTimeAsync(999);
  expect(starts.length).toBeGreaterThan(0);
  expect(starts.length).toBeLessThanOrEqual(20);
  await vi.runAllTimersAsync();
  await Promise.all(pending);
  expect(starts).toHaveLength(45);
  for (const start of starts) {
    expect(starts.filter(time => time >= start && time < start + 1000).length).toBeLessThanOrEqual(20);
  }
});

test("the library queue wakes immediately if the rolling window elapsed while scheduling", async () => {
  vi.useFakeTimers();
  fetchStub.mockImplementation(async () => Response.json(filmDetail));
  await Promise.all(
    Array.from({ length: 20 }, () => catalog.getTitleDetails("movie", film.id)),
  );
  vi.spyOn(performance, "now").mockReturnValueOnce(999).mockReturnValue(1001);
  const timer = vi.spyOn(globalThis, "setTimeout");

  const next = catalog.getTitleDetails("movie", film.id);
  await vi.runAllTimersAsync();
  await next;

  expect(timer).toHaveBeenCalledWith(expect.any(Function), 0, expect.anything());
});

test("library details run eight at a time while search, its details, and add start immediately", async () => {
  vi.useFakeTimers();
  let active = 0;
  let peak = 0;
  fetchStub.mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/search/multi")) return searchReply([{ ...tvHit, name: tv.original_name }]);
    if (path.endsWith(`/tv/${tv.id}`)) return Response.json(tvDetail);
    if (path.endsWith(`/movie/${film.id}`)) return Response.json(filmDetail);
    const id = Number(path.split("/").at(-1));
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 200));
    active--;
    return Response.json({ ...filmDetail, id });
  });

  const pending = Array.from({ length: 10 }, (_, index) => catalog.getTitleDetails("movie", film.id + index + 1));
  await vi.advanceTimersByTimeAsync(0);
  expect(active).toBe(8);
  const started = Date.now();
  await expect(catalog.searchTitles("orchard")).resolves.toMatchObject([{ id: tv.id }]);
  await expect(catalog.checkTitle("movie", film.id)).resolves.toMatchObject({ id: film.id });
  expect(Date.now()).toBe(started);
  expect(active).toBe(8);
  await vi.runAllTimersAsync();
  await Promise.all(pending);
  expect(peak).toBe(8);
});

test.each([
  ["seconds", "2", 2000],
  ["HTTP date", "Thu, 01 Jan 1970 00:00:03 GMT", 3000],
  ["missing", null, 10000],
] as const)("429 with Retry-After %s blocks new and queued calls until the pause ends", async (_label, retryAfter, delay) => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  fetchStub.mockImplementation(async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/search/multi")) return searchReply([tvHit]);
    const id = Number(path.split("/").at(-1));
    await new Promise(resolve => setTimeout(resolve, 100));
    return Response.json({ ...filmDetail, id });
  });
  const pending = Array.from({ length: 9 }, (_, index) => catalog.getTitleDetails("movie", film.id + index));
  const queued = expect(pending[8]).rejects.toMatchObject(unavailable);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetchStub).toHaveBeenCalledTimes(8);
  fetchStub.mockResolvedValueOnce(new Response(null, {
    status: 429, headers: retryAfter === null ? undefined : { "Retry-After": retryAfter },
  }));

  await expect(catalog.searchTitles("copper")).rejects.toMatchObject(unavailable);
  const blocked = [
    expect(catalog.searchTitles("copper")).rejects.toMatchObject(unavailable),
    expect(catalog.checkTitle("movie", film.id)).rejects.toMatchObject(unavailable),
    expect(catalog.getTitleDetails("movie", film.id + 20)).rejects.toMatchObject(unavailable),
  ];
  await vi.advanceTimersByTimeAsync(delay - 1);
  await Promise.all([...pending.slice(0, 8), queued, ...blocked]);
  await expect(catalog.searchTitles("copper")).rejects.toMatchObject(unavailable);
  expect(fetchStub).toHaveBeenCalledTimes(9);

  await vi.advanceTimersByTimeAsync(1);
  await expect(catalog.searchTitles("orchard")).resolves.toMatchObject([{ id: tv.id }]);
  expect(fetchStub).toHaveBeenCalledTimes(10);
});

test("C2 a supplied appended season ID must match its summary", async () => {
  fetchStub
    .mockResolvedValueOnce(Response.json({ id: tv.id, seasons: [seasonSummary] }))
    .mockResolvedValueOnce(Response.json({ id: tv.id, "season/1": { ...appendedSeason, id: 999 } }));
  await expect(catalog.getShowEpisodeLists(tv.id)).rejects.toMatchObject(unavailable);
});
