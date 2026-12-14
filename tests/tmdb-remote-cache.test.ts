import { readFileSync } from "node:fs";
import { cacheLife } from "next/cache";
import ts from "typescript";
import { afterEach, expect, test, vi } from "vitest";
import { getTitleDetails, searchTitles } from "../lib/tmdb";
import { requestTmdb } from "../lib/tmdb/request";
import manifest from "../package.json";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("../lib/tmdb/request", { spy: true });

const detail = {
  id: 98124001,
  original_title: "Le phare de papier",
  original_language: "fr",
  release_date: "2023-04-07",
  poster_path: "/paper-lighthouse.jpg",
  genres: [{ id: 18 }],
  origin_country: ["FR"],
  translations: {
    translations: [{ iso_639_1: "en", iso_3166_1: "US", data: { title: "The Paper Lighthouse" } }],
  },
  alternative_titles: { titles: [] },
};

const title = {
  mediaType: "movie",
  id: detail.id,
  name: "The Paper Lighthouse",
  isRomaji: false,
  year: 2023,
  medium: "Film",
  posterUrl: "https://image.tmdb.org/t/p/w500/paper-lighthouse.jpg",
  stillUrl: null,
};

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

test("AC4 cachedTitle declares the remote cache directive", () => {
  const text = readFileSync(new URL("../lib/tmdb/index.ts", import.meta.url), "utf8");
  const source = ts.createSourceFile("index.ts", text, ts.ScriptTarget.Latest);
  const cachedTitle = source.statements.filter(ts.isFunctionDeclaration)
    .find(statement => statement.name?.text === "cachedTitle");
  const directive = cachedTitle?.body?.statements[0];

  expect(directive).toHaveProperty("expression.kind", ts.SyntaxKind.StringLiteral);
  expect(directive).toHaveProperty("expression.text", "use cache: remote");
});

test("L3 AC8 a remote catalogue hit from before episode media keeps the episode and supplies nulls", async () => {
  const fetchedAt = new Date("2026-12-12T00:00:00Z");
  const season = { id: 310, seasonNumber: 1, name: "Season 1", episodeCount: 1, airDate: "2024-07-01" };
  const episode = { id: 311, seasonNumber: 1, episodeNumber: 1, name: "Pilot", airDate: "2024-07-01" };
  const legacy = { fetchedAt, seasons: [season], lists: [{ id: season.id, seasonNumber: 1, fetchedAt, episodes: [episode] }] };
  const cacheHit = vi.fn(async () => legacy);
  const source = readFileSync(new URL("../lib/tmdb/index.ts", import.meta.url), "utf8");
  const parsed = ts.createSourceFile("index.ts", source, ts.ScriptTarget.Latest);
  const cached = parsed.statements.filter(ts.isFunctionDeclaration)
    .find((statement) => statement.name?.text === "cachedShowCatalog");
  if (!cached?.body) throw new Error("Missing the remote catalogue boundary");
  expect(cached.body.statements[0]).toHaveProperty("expression.text", "use cache: remote");

  // Vitest does not compile Next's cache directive. Simulate a hit by replacing its function body.
  const stubbed = source.slice(0, cached.body.getStart(parsed)) + "{ return cacheHit(tmdbId); }" + source.slice(cached.body.end);
  const { outputText } = ts.transpileModule(stubbed, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const exports = {} as typeof import("../lib/tmdb");
  const requireStub = (id: string) => id === "./request" ? { requestTmdb } : {};
  new Function("require", "exports", "cacheHit", outputText)(requireStub, exports, cacheHit);
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "local-fixture");

  await expect(exports.getShowCatalog(101, false)).resolves.toEqual({
    ...legacy, lists: [{ ...legacy.lists[0], episodes: [{ ...episode, stillUrl: null, overview: null }] }],
  });
  expect(cacheHit).toHaveBeenCalledExactlyOnceWith(101);
  expect(requestTmdb).not.toHaveBeenCalled();
});

test("AC4 getTitleDetails returns a catalog title with a one-day revalidate and 30-day expiry", async () => {
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "local-fixture");
  vi.mocked(requestTmdb).mockResolvedValueOnce(detail);

  await expect(getTitleDetails("movie", detail.id)).resolves.toEqual(title);
  expect(cacheLife).toHaveBeenCalledExactlyOnceWith({ revalidate: 86400, expire: 2592000 });
});

test("AC4 searchTitles returns catalog titles when a hit needs cached details", async () => {
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "local-fixture");
  vi.mocked(requestTmdb)
    .mockResolvedValueOnce({
      results: [{
        id: detail.id,
        media_type: "movie",
        title: detail.original_title,
        original_title: detail.original_title,
        original_language: detail.original_language,
        genre_ids: [18],
      }],
    })
    .mockResolvedValueOnce(detail);

  await expect(searchTitles("phare")).resolves.toEqual([title]);
});

test("package.json pins Node to 24.x", () => {
  expect(manifest).toHaveProperty("engines.node", "24.x");
});
