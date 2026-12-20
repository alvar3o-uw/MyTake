import "./helpers/no-smtp";
import { createSignedInAccount } from "./helpers/session";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { getCache } from "@vercel/functions";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { POST } from "../app/api/auth/[...all]/route";
import * as dal from "../lib/dal";
import { entries, episodeTicks, titles } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const origin = "http://127.0.0.1:3000";
const pg = new PGlite();
const db = drizzle(pg);
let requestHeaders: Headers;
const tmdbId = 101;
const first = { seasonNumber: 1, tmdbEpisodeId: 1100 };
const last = { seasonNumber: 2, tmdbEpisodeId: 1201 };
const past = "2000-01-01";
const seasons = [1, 2].map((seasonNumber) => ({
  id: 500 + seasonNumber,
  season_number: seasonNumber,
  episodes: [1, 2].map((episodeNumber) => ({
    id: 999 + seasonNumber * 100 + episodeNumber,
    season_number: seasonNumber,
    episode_number: episodeNumber,
    name: `Episode ${episodeNumber}`,
    air_date: past,
  })),
}));

async function fetchTmdb(input: Parameters<typeof fetch>[0]) {
  const url = new URL(String(input));
  const season = seasons.find(({ season_number }) => url.pathname === `/3/tv/${tmdbId}/season/${season_number}`);
  if (season) return Response.json(season);
  if (url.pathname !== `/3/tv/${tmdbId}`) return new Response(null, { status: 404 });
  const appended = url.searchParams.get("append_to_response")?.split(",") ?? [];
  return Response.json({
    id: tmdbId, original_name: "Paper Maze", original_language: "ja", first_air_date: past,
    genres: [], origin_country: ["JP"], translations: { translations: [] }, alternative_titles: { results: [] },
    seasons: seasons.map(({ id, season_number, episodes }) => ({
      id, season_number, episode_count: episodes.length, air_date: past,
    })),
    ...Object.fromEntries(seasons.filter(({ season_number }) => appended.includes(`season/${season_number}`))
      .map((list) => [`season/${list.season_number}`, list])),
  });
}

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  vi.stubGlobal("fetch", fetchTmdb);
  await migrate(db, { migrationsFolder: "drizzle" });
  const account = await createSignedInAccount(POST, origin, db);
  requestHeaders = new Headers({ cookie: account.cookie });
});

beforeEach(async () => {
  await db.delete(entries);
  await db.delete(titles);
  await getCache().delete(`mytake-show-seasons:${tmdbId}`);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

function ticks(id: string) {
  return db.select().from(episodeTicks).where(eq(episodeTicks.entryId, id)).orderBy(episodeTicks.tmdbEpisodeId);
}

async function askForUntick(untick: typeof dal.untickEpisode | typeof dal.untickFromHere) {
  const added = await dal.addEntry({ mediaType: "tv", tmdbId, status: "watching" });
  if (!added.ok) throw new Error(`Add failed: ${added.error}`);
  const target = { id: added.entry.id, ...first };
  expect(await dal.rateEpisode({ ...target, rating: "8.5" })).toMatchObject({
    ok: true, entry: { progressRevision: 1 },
  });
  const saved = await ticks(target.id);
  expect(saved).toMatchObject([{ tmdbEpisodeId: 1100, rating: 85 }]);
  const ask = await untick(target);
  expect(ask).toMatchObject({
    ok: false, error: "confirm-needed", confirmation: { ...target, progressRevision: 1, tickIds: [saved[0].id] },
  });
  if (ask.ok || ask.error !== "confirm-needed") throw new Error("Missing confirmation");
  return { target, confirmation: ask.confirmation };
}

test("a stale bulk confirmation cannot delete a newer tick after the rating is cleared", async () => {
  const { target, confirmation } = await askForUntick(dal.untickFromHere);
  expect(await dal.rateEpisode({ ...target, rating: null })).toMatchObject({ ok: true, entry: { progressRevision: 2 } });
  expect(await dal.tickEpisode({ id: target.id, ...last })).toMatchObject({ ok: true, entry: { progressRevision: 3 } });
  const before = await ticks(target.id);
  expect(before).toMatchObject([
    { id: confirmation.tickIds[0], tmdbEpisodeId: 1100, rating: null },
    { tmdbEpisodeId: 1201, rating: null },
  ]);

  expect.soft(await dal.untickFromHere({ ...target, confirmation })).toEqual({ ok: false, error: "stale-progress" });
  expect(await ticks(target.id)).toEqual(before);
});

test("a stale single confirmation cannot delete a replacement tick for the same episode", async () => {
  const { target, confirmation } = await askForUntick(dal.untickEpisode);
  expect(await dal.rateEpisode({ ...target, rating: null })).toMatchObject({ ok: true, entry: { progressRevision: 2 } });
  expect(await dal.untickEpisode(target)).toMatchObject({ ok: true, entry: { progressRevision: 3 } });
  expect(await ticks(target.id)).toEqual([]);
  expect(await dal.tickEpisode(target)).toMatchObject({ ok: true, entry: { progressRevision: 4 } });
  const before = await ticks(target.id);
  expect(before).toMatchObject([{ tmdbEpisodeId: 1100, rating: null }]);
  expect(before[0].id).not.toBe(confirmation.tickIds[0]);

  expect.soft(await dal.untickEpisode({ ...target, confirmation })).toEqual({ ok: false, error: "stale-progress" });
  expect(await ticks(target.id)).toEqual(before);
});

test.each([
  { id: randomUUID() }, { operation: "untick" }, { seasonNumber: 2 }, { tmdbEpisodeId: 1201 },
])("a bulk confirmation with mismatched anchor fields %j is stale even without ratings", async (changes) => {
  const { target, confirmation } = await askForUntick(dal.untickFromHere);
  expect(await dal.rateEpisode({ ...target, rating: null })).toMatchObject({ ok: true, entry: { progressRevision: 2 } });
  const before = await ticks(target.id);
  expect(before).toMatchObject([{ id: confirmation.tickIds[0], tmdbEpisodeId: 1100, rating: null }]);

  expect.soft(await dal.untickFromHere({ ...target, confirmation: { ...confirmation, ...changes } }))
    .toEqual({ ok: false, error: "stale-progress" });
  expect(await ticks(target.id)).toEqual(before);
});

test.each([dal.untickFromHere, dal.untickEpisode])("%s accepts the original confirmation after only the rating is cleared", async (untick) => {
  const { target, confirmation } = await askForUntick(untick);
  expect(await dal.rateEpisode({ ...target, rating: null })).toMatchObject({ ok: true, entry: { progressRevision: 2 } });
  expect(await ticks(target.id)).toMatchObject([{ id: confirmation.tickIds[0], tmdbEpisodeId: 1100, rating: null }]);

  expect(await untick({ ...target, confirmation })).toMatchObject({ ok: true, entry: { progressRevision: 3 } });
  expect(await ticks(target.id)).toEqual([]);
});

test.each([
  { untick: dal.untickFromHere, details: { episodeRatingCount: 1 } },
  { untick: dal.untickEpisode, details: { episodeLabel: "S1E1", rating: 90 } },
])("asks again with current ratings and revision when $untick still targets a rated tick", async ({ untick, details }) => {
  const { target, confirmation } = await askForUntick(untick);
  expect(await dal.rateEpisode({ ...target, rating: "9" })).toMatchObject({ ok: true, entry: { progressRevision: 2 } });
  const before = await ticks(target.id);
  expect(before).toMatchObject([{ id: confirmation.tickIds[0], tmdbEpisodeId: 1100, rating: 90 }]);

  expect(await untick({ ...target, confirmation })).toEqual({
    ok: false, error: "confirm-needed", ...details, confirmation: { ...confirmation, progressRevision: 2 },
  });
  expect(await ticks(target.id)).toEqual(before);
});
