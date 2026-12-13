import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { getEntry, listLibrary } from "../lib/dal";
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

test("the same view retries a lookup cut off at 2.5s and stores its valid answer", async () => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  await seed([1]);
  const started = Promise.withResolvers<AbortSignal>();
  catalog.mockImplementationOnce(async (_input, init) => new Promise((resolve, reject) => {
    const signal = init!.signal!;
    const timer = setTimeout(() => resolve(answer(1, "Valid after three seconds")), 3000);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
    started.resolve(signal);
  })).mockResolvedValueOnce(answer(1, "Valid after three seconds"));

  const loading = listLibrary(view, schedule);
  const wireSignal = await started.promise;
  await vi.advanceTimersByTimeAsync(2500);
  expect((await loading).items[0].title).toBeNull();
  expect.soft(wireSignal.aborted).toBe(true);
  expect.soft(await stored(1)).toMatchObject({ state: "pending", checkedAt: null });
  await vi.advanceTimersByTimeAsync(500);

  await schedule.mock.calls[0][0]();
  expect.soft(catalog).toHaveBeenCalledTimes(2);
  expect(await stored(1)).toMatchObject({ state: "ok", name: "Valid after three seconds" });
});

test("a TMDB failure within the display budget keeps the backoff stamp", async () => {
  await seed([1]);
  catalog.mockResolvedValueOnce(new Response(null, { status: 503 }));
  const loading = await listLibrary(view, schedule);
  expect(loading.items[0].title).toBeNull();
  await schedule.mock.calls[0][0]();
  expect(catalog).toHaveBeenCalledOnce();
  expect(await stored(1)).toMatchObject({ state: "pending", checkedAt: expect.any(Date) });
});

test.each(["pending", "ok"] as const)("a good cold lookup handles a competing %s row", async (state) => {
  const [entry] = await seed([1]);
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<Response>();
  catalog.mockImplementationOnce(() => {
    started.resolve();
    return reply.promise;
  });
  const opening = getEntry(entry.id);
  try {
    await started.promise;
    await db.insert(titles).values({
      tmdbId: 1, mediaType: "movie", state,
      ...(state === "ok" ? {
        name: "Competing title", sortName: "competing title", medium: "Film", isRomaji: false,
        refreshedAt: new Date(), checkedAt: new Date(),
      } : {}),
    });
  } finally {
    reply.resolve(answer(1, "Cold title"));
  }
  const name = state === "ok" ? "Competing title" : "Cold title";
  expect(await opening).toMatchObject({ title: { name } });
  expect(await stored(1)).toMatchObject({ state: "ok", name });
});
