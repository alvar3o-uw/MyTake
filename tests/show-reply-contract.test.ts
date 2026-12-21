import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { getCache } from "@vercel/functions";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import * as dal from "../lib/dal";
import { entries, titles, user } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => ({ user: { id: viewer } }) }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const pg = new PGlite();
const logQuery = vi.fn<(query: string) => void>();
const db = drizzle(pg, { logger: { logQuery } });
const owner = randomUUID();
const other = randomUUID();
let viewer = owner;
const tmdbId = 603;
const past = "2001-01-01";
const fetchTmdb = vi.fn<typeof fetch>();
const summaryKey = `mytake-show-seasons:${tmdbId}`;

function episode(id: number, season: number, number: number, date: string | null = past) {
  return { id, season_number: season, episode_number: number, air_date: date, name: `Episode ${id}` };
}

function season(number: number, episodes: ReturnType<typeof episode>[], date: string | null = past, id = 700 + number) {
  return { id, season_number: number, episode_count: episodes.length, episodes, air_date: date, name: `Season ${number}` };
}

function catalog(seasons: ReturnType<typeof season>[], failedSeason?: number) {
  fetchTmdb.mockImplementation(async (input) => {
    const url = new URL(String(input));
    const match = url.pathname.match(/^\/3\/tv\/603\/season\/(\d+)$/);
    if (match) {
      const number = Number(match[1]);
      const list = seasons.find(({ season_number }) => season_number === number);
      return list && number !== failedSeason ? Response.json(list) : new Response(null, { status: 503 });
    }
    if (url.pathname !== "/3/tv/603") throw new Error(`Unexpected mock URL ${url.pathname}`);
    const appended = url.searchParams.get("append_to_response")?.split(",") ?? [];
    return Response.json({
      id: tmdbId, original_name: "Signal", original_language: "ja", first_air_date: past,
      genres: [{ id: 16 }], origin_country: ["JP"], poster_path: "/signal.jpg",
      translations: { translations: [] }, alternative_titles: { results: [] },
      seasons: seasons.map((list) => ({ ...list, episodes: undefined })),
      ...Object.fromEntries(seasons.flatMap(({ season_number, episodes, air_date, name }) => {
        const key = `season/${season_number}`;
        return appended.includes(key) && season_number !== failedSeason
          ? [[key, { season_number, episodes, air_date, name }]] : [];
      })),
    });
  });
}

async function entry(fields: Partial<typeof entries.$inferInsert> = {}) {
  const [row] = await db.insert(entries).values({
    userId: owner, mediaType: "tv", tmdbId, status: "watching", rating: 85, take: "Private take", ...fields,
  }).returning();
  return row.id;
}

function outage() {
  fetchTmdb.mockResolvedValue(new Response(null, { status: 503 }));
}

function title(fields: Partial<typeof titles.$inferInsert> = {}): typeof titles.$inferInsert {
  return {
    mediaType: "tv", tmdbId, state: "ok", medium: "Anime", name: "Signal", sortName: "signal", isRomaji: false,
    posterPath: "/signal.jpg", year: 2001, refreshedAt: new Date(), checkedAt: new Date(), lastAiredSeason: 2, seasonCount: 2,
    ...fields,
  };
}

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchTmdb);
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "local-fixture");
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values([
    { id: owner, name: "Owner", email: "owner@example.test" },
    { id: other, name: "Other", email: "other@example.test" },
  ]);
});

beforeEach(async () => {
  viewer = owner;
  fetchTmdb.mockReset();
  outage();
  await getCache().delete(summaryKey);
  await db.delete(entries);
  await db.delete(titles);
  await db.insert(titles).values(title());
});

afterEach(() => vi.useRealTimers());
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});


test("header saves from two tabs increment only the header revision when fields change", async () => {
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1), episode(12, 1, 2)])]);
  const initial = (await dal.getShow(id))!.header;
  const first = await dal.saveEntryField(id, "rating", "8.4");
  expect(first).toMatchObject({ ok: true, entry: { headerRevision: 1, rating: 84, progressRevision: 0, updatedAt: initial.updatedAt } });
  const second = await dal.saveEntryField(id, "take", "Second tab");
  expect(second).toMatchObject({ ok: true, entry: { headerRevision: 2, rating: 84, take: "Second tab", progressRevision: 0, updatedAt: initial.updatedAt } });
  expect(await dal.saveEntryField(id, "take", "Second tab")).toMatchObject({ ok: true, entry: { headerRevision: 2, updatedAt: initial.updatedAt } });
  expect(await dal.tickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11 })).toMatchObject({ ok: true, entry: { headerRevision: 2, progressRevision: 1 } });
  const rated = await dal.rateEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11, rating: "8.2" });
  expect(rated).toMatchObject({ ok: true, entry: { headerRevision: 2, progressRevision: 2 } });
  const ask = await dal.untickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11 });
  if (ask.ok || ask.error !== "confirm-needed") throw new Error("Expected confirmation");
  expect(await dal.saveEntryField(id, "rating", "7.3")).toMatchObject({ ok: true, entry: { headerRevision: 3, progressRevision: 2 } });
  expect(await dal.untickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11, confirmation: ask.confirmation }))
    .toMatchObject({ ok: true, entry: { headerRevision: 3, progressRevision: 3 } });
  expect(await dal.setShowStatus(id, "watchlist")).toMatchObject({ ok: true, entry: { headerRevision: 4, progressRevision: 3, rating: null, take: null } });
  expect(await dal.setShowStatus(id, "watchlist")).toMatchObject({ ok: true, entry: { headerRevision: 4, progressRevision: 3 } });
});

test("usable and unavailable season reads convey the locked reset revision, timestamp and status", async () => {
  const id = await entry();
  catalog([season(1, [episode(11, 1, 1)]), season(2, [episode(21, 2, 1)])]);
  await dal.rateEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 11, rating: "8.2" });
  const reset = await dal.setShowStatus(id, "watchlist", 1);
  if (!reset.ok) throw new Error("Expected reset");
  expect(await dal.getShowSeason(id, 1)).toMatchObject({ progressRevision: 2, status: "watchlist",
    updatedAt: reset.entry.updatedAt, watchlistAt: reset.entry.updatedAt, unavailable: false,
    episodes: [{ id: 11, ticked: false, rating: null }] });
  await getCache().delete(summaryKey);
  outage();
  expect(await dal.getShowSeason(id, 2)).toMatchObject({ unavailable: true, episodes: [], progressRevision: 2,
    status: "watchlist", updatedAt: reset.entry.updatedAt, watchlistAt: reset.entry.updatedAt });
  const restart = await dal.setShowStatus(id, "watching");
  if (!restart.ok) throw new Error("Expected restart");
  expect(await dal.getShowSeason(id, 2)).toMatchObject({ status: "watching", progressRevision: 2, updatedAt: restart.entry.updatedAt });
});
