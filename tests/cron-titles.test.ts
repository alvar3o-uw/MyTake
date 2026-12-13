import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { entries, titles, user } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("../lib/db", () => ({ getDb }));

const pg = new PGlite();
const db = drizzle(pg);
const fetchCatalog = vi.fn<typeof fetch>();
const secret = randomUUID();
const owner = randomUUID();
const day = 86_400_000;

async function request(authorization?: string) {
  const { GET } = await import("../app/api/cron/titles/route");
  const headers = authorization === undefined ? undefined : { authorization };
  return GET(new Request("http://localhost/api/cron/titles", { headers }));
}

async function log(ids: number[]) {
  await db.insert(entries).values(ids.map((tmdbId): typeof entries.$inferInsert => ({
    userId: owner, mediaType: "movie", tmdbId, status: "watchlist",
  })));
}

function expired(tmdbId: number, checkedAt: Date): typeof titles.$inferInsert {
  return {
    tmdbId, mediaType: "movie", state: "ok", name: "Expired", sortName: "expired",
    medium: "Film", isRomaji: false, refreshedAt: new Date(Date.now() - 151 * day), checkedAt,
  };
}

function pending(tmdbId: number): typeof titles.$inferInsert {
  return { mediaType: "movie", tmdbId, state: "pending" };
}

beforeAll(async () => {
  getDb.mockReturnValue(db);
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  vi.stubGlobal("fetch", fetchCatalog);
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values({ id: owner, name: "Fixture", email: "fixture@example.test" });
});

beforeEach(async () => {
  await pg.exec("TRUNCATE entries, titles CASCADE");
  vi.stubEnv("CRON_SECRET", secret);
  vi.useFakeTimers({ toFake: ["Date", "performance"] });
  getDb.mockClear();
  fetchCatalog.mockReset().mockImplementation(async (input) => {
    const id = Number(new URL(String(input)).pathname.split("/").at(-1));
    if (id === 10 || id === 11) return new Response(null, { status: 503 });
    if (id === 9) return new Response(null, { status: 404 });
    return Response.json({
      id, original_title: `Catalog ${id}`, original_language: "en",
      genres: [], origin_country: [],
      translations: { translations: [] }, alternative_titles: { titles: [] },
    });
  });
});

afterEach(() => vi.useRealTimers());

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

test.each([
  ["missing header", secret, undefined],
  ["wrong secret", secret, "Bearer wrong"],
  ["wrong scheme", secret, `Basic ${secret}`],
  ["unset secret", undefined, `Bearer ${secret}`],
  ["empty secret", "", `Bearer ${secret}`],
] as const)("AC13 cron rejects %s before touching Postgres or TMDB", async (_case, value, header) => {
  vi.stubEnv("CRON_SECRET", value);
  expect((await request(header)).status).toBe(401);
  expect(getDb).not.toHaveBeenCalled();
  expect(fetchCatalog).not.toHaveBeenCalled();
});

test("AC13 cron refreshes multiple batches and sweeps expired copies despite TMDB failure, with no library view", async () => {
  const ids = Array.from({ length: 8 }, (_, index) => index + 1);
  const stamp = new Date();
  await log([...ids, 9, 10, 11, 12]);
  await db.insert(titles).values([
    ...ids.map(pending),
    pending(9), pending(10),
    expired(11, new Date(Date.now() - 60 * day)),
    expired(12, stamp),
    pending(13),
  ]);

  const response = await request(`Bearer ${secret}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ refreshed: 8, gone: 1, failed: 2, deleted: 3 });
  expect(fetchCatalog).toHaveBeenCalledTimes(11);
  expect(await db.select().from(titles).orderBy(titles.tmdbId)).toMatchObject([
    ...ids.map((tmdbId) => ({ tmdbId, state: "ok", name: `Catalog ${tmdbId}`, refreshedAt: stamp })),
    { tmdbId: 9, state: "gone", checkedAt: stamp },
    { tmdbId: 10, state: "pending", checkedAt: stamp },
  ]);
});

test("AC13 cron stops claiming at its time cap and still sweeps expired copies", async () => {
  const ids = Array.from({ length: 9 }, (_, index) => index + 1);
  await log([...ids, 12]);
  await db.insert(titles).values([...ids.map(pending), expired(12, new Date())]);
  fetchCatalog.mockImplementationOnce(async () => {
    vi.setSystemTime(Date.now() + 55_000);
    return new Response(null, { status: 503 });
  });

  const response = await request(`Bearer ${secret}`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ refreshed: 7, gone: 0, failed: 1, deleted: 1 });
  expect(fetchCatalog).toHaveBeenCalledTimes(8);
  expect(await db.select().from(titles).orderBy(titles.tmdbId)).toMatchObject([
    { tmdbId: 1, state: "pending", checkedAt: expect.any(Date) },
    ...ids.slice(1, -1).map((tmdbId) => ({ tmdbId, state: "ok" })),
    { tmdbId: 9, state: "pending", checkedAt: null },
  ]);
});
