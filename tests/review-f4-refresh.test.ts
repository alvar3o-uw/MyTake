import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { listLibrary, sweepTitles } from "../lib/dal";
import { entries, titles, user } from "../lib/db/schema";
import { parseLibraryQuery } from "../lib/library-query";

const { auth, getDb } = vi.hoisted(() => ({ auth: { userId: "" }, getDb: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/auth", () => ({ getAuth: () => ({ api: {
  getSession: async () => ({ user: { id: auth.userId } }),
} }) }));
vi.mock("../lib/db", () => ({ getDb }));

const pg = new PGlite();
const db = drizzle(pg);
const owner = randomUUID();
const view = parseLibraryQuery({ sort: "title" });
const schedule = vi.fn<(task: () => Promise<void>) => void>();
const catalog = vi.fn<typeof fetch>();

function answer(id: number, name = "Fixture title") {
  return Response.json({
    id, original_title: name, release_date: "2026-01-01", original_language: "en",
    genres: [], origin_country: ["US"],
    translations: { translations: [] }, alternative_titles: { titles: [] },
  });
}

const stored = async (id: number) => (await db.select().from(titles).where(eq(titles.tmdbId, id)))[0];
const seed = (ids: number[]) => db.insert(entries).values(ids.map((tmdbId): typeof entries.$inferInsert => ({
  tmdbId, userId: owner, mediaType: "movie", status: "watched", take: "Synthetic review note",
}))).returning();

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values({ id: owner, email: "fixture@example.test", name: "Fixture" });
});
beforeEach(async () => {
  await pg.exec("TRUNCATE entries, titles CASCADE");
  auth.userId = owner;
  getDb.mockReset().mockReturnValue(db);
  schedule.mockClear();
  catalog.mockReset().mockImplementation(async () => answer(1));
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  vi.stubGlobal("fetch", catalog);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(() => pg.close());

test("after waits for a successful sibling and logs a failed write without bind values", async () => {
  const bind = "Private fixture bind";
  await seed([1, 2]);
  await db.insert(titles).values([1, 2].map<typeof titles.$inferInsert>((tmdbId) => ({
    mediaType: "movie", tmdbId, state: "pending",
  })));
  await pg.exec("ALTER TABLE titles ADD CONSTRAINT review_write_failure CHECK (name <> 'Private fixture bind')");
  const delayed = Promise.withResolvers<Response>();
  const siblingStarted = Promise.withResolvers<void>();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await listLibrary(view, schedule);
    catalog.mockImplementation(async (input) => {
      if (new URL(String(input)).pathname.endsWith("/1")) return answer(1, bind);
      siblingStarted.resolve();
      return delayed.promise;
    });
    const refreshing = schedule.mock.calls[0][0]();
    try {
      await siblingStarted.promise;
      const settledWhileHeld = await Promise.race([
        refreshing.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(resolve, 150, false)),
      ]);
      expect.soft(settledWhileHeld).toBe(false);
    } finally {
      delayed.resolve(answer(2));
      await refreshing;
    }
    expect.soft(log.mock.calls).toEqual([["Could not refresh title", "movie/1", "23514"]]);
    expect.soft(JSON.stringify(log.mock.calls)).not.toContain(bind);
    expect.soft(await stored(1)).toMatchObject({ state: "pending", checkedAt: expect.any(Date) });
    expect(await stored(2)).toMatchObject({ state: "ok" });
  } finally {
    await pg.exec("ALTER TABLE titles DROP CONSTRAINT review_write_failure");
  }
});

test("the cron counts each unexpected write failure and preserves the successful sibling", async () => {
  await seed([1, 2]);
  await db.insert(titles).values([1, 2].map<typeof titles.$inferInsert>((tmdbId) => ({
    mediaType: "movie", tmdbId, state: "pending",
  })));
  await pg.exec("ALTER TABLE titles ADD CONSTRAINT review_write_failure CHECK (name <> 'Rejected fixture bind')");
  vi.spyOn(console, "error").mockImplementation(() => {});
  catalog.mockResolvedValueOnce(answer(1, "Rejected fixture bind")).mockResolvedValueOnce(answer(2));
  try {
    await expect(sweepTitles()).resolves.toEqual({ refreshed: 1, gone: 0, failed: 1, deleted: 0 });
  } finally {
    await pg.exec("ALTER TABLE titles DROP CONSTRAINT review_write_failure");
  }
});
