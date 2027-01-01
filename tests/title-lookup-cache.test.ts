import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { getCache } from "@vercel/functions";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import * as dal from "../lib/dal";
import { entries, titles, user } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => ({ user: viewer }) }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const pg = new PGlite();
const db = drizzle(pg);
const regular = { id: randomUUID(), demoExpiresAt: null };
const demo = { id: randomUUID(), demoExpiresAt: new Date(Date.now() + 3600000) };
let viewer: typeof regular | typeof demo = regular;

beforeAll(async () => {
  vi.stubEnv("DEMO_ENABLED", "true");
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "local-fixture");
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values([regular, demo].map(owner => ({
    ...owner, name: owner.id, email: owner.id + "@example.test",
  })));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

async function show(tmdbId: number) {
  const season = { id: 701, season_number: 1, episode_count: 1, name: "Arrival", air_date: "2001-01-01" };
  const episodes = [{ id: 801, season_number: 1, episode_number: 1, name: "Pilot", air_date: "2001-01-01" }];
  const requests = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    const list = { ...season, episodes };
    if (url.pathname === `/3/tv/${tmdbId}/season/1`) return Response.json(list);
    expect(url.pathname).toBe(`/3/tv/${tmdbId}`);
    return Response.json({ id: tmdbId, seasons: [season], "season/1": list });
  });
  vi.stubGlobal("fetch", requests);
  await db.insert(titles).values({
    mediaType: "tv", tmdbId, state: "ok", medium: "Anime", name: "Signal", sortName: "signal", isRomaji: false,
    posterPath: "/signal.jpg", year: 2001, refreshedAt: new Date(), checkedAt: new Date(), lastAiredSeason: 1, seasonCount: 1,
  });
  const rows = await db.insert(entries).values([regular, demo].map(owner => ({
    userId: owner.id, mediaType: "tv" as const, tmdbId, status: "watching" as const,
  }))).returning();
  return { regularId: rows[0].id, demoId: rows[1].id, requests };
}

test("demo show reads reuse season labels, dates and observation time from regular reads", async () => {
  const { regularId, demoId, requests } = await show(603);
  const expected = [{ name: "Arrival", airDate: "2001-01-01" }];
  viewer = regular;
  const start = Date.now();
  expect((await dal.getShow(regularId))?.seasons).toMatchObject(expected);
  expect(requests).toHaveBeenCalledTimes(2);
  viewer = demo;
  const page = await dal.getShow(demoId);
  expect(page?.seasons).toMatchObject(expected);
  expect(page?.catalogueAt?.getTime()).toBeGreaterThanOrEqual(start);
  expect((await dal.getShowSeason(demoId, 1))?.episodes).toMatchObject([{ name: "Pilot" }]);
  expect(requests).toHaveBeenCalledTimes(2);
});

test("demo show reads keep the shared season membership array", async () => {
  const { demoId, requests } = await show(604);
  viewer = demo;
  expect((await dal.getShow(demoId))?.seasons).toMatchObject([{ name: "Arrival" }]);
  expect(requests).toHaveBeenCalledTimes(2);
  expect(await getCache().get("mytake-show-seasons:604")).toEqual([{ id: 701, seasonNumber: 1, episodeCount: 1 }]);
});
