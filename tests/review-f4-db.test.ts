import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { Pool } from "@neondatabase/serverless";
import { drizzle as neonDrizzle } from "drizzle-orm/neon-serverless";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { listLibrary, sweepTitles } from "../lib/dal";
import { entries, titles, user } from "../lib/db/schema";
import { parseLibraryQuery } from "../lib/library-query";
import { neonRelay } from "./helpers/neon-relay";

const { getDb, auth } = vi.hoisted(() => ({ getDb: vi.fn(), auth: { owner: "" } }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("../lib/auth", () => ({ getAuth: () => ({ api: {
  getSession: async () => ({ user: { id: auth.owner } }),
} }) }));
vi.mock("../lib/db", () => ({ getDb }));

const pg = new PGlite();
const db = drizzle(pg);
const owner = auth.owner = randomUUID();
const view = parseLibraryQuery({});
const connectionString = "postgresql://fixture@relay.invalid/fixture";
const schedule = vi.fn<(task: () => Promise<void>) => void>();
let pool: Pool;
let relay: Awaited<ReturnType<typeof neonRelay>>;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values({ id: owner, email: "fixture@example.test", name: "Fixture" });
  relay = await neonRelay(pg);
});
beforeEach(async () => {
  await pg.exec("TRUNCATE entries, titles CASCADE");
  pool = new Pool({ connectionString, max: 1, connectionTimeoutMillis: 250 });
  pool.on("error", () => {});
  getDb.mockReturnValue(neonDrizzle(pool));
  schedule.mockClear();
  relay.statements.length = 0;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await pool.end();
  expect(relay.errors).toEqual([]);
});
afterAll(async () => {
  await relay.close();
  await pg.close();
});

test("a rejected BEGIN returns the slot to the one-client pool", async () => {
  const acquired = vi.fn();
  pool.on("acquire", acquired);
  relay.rejectNext(/^begin\b/i, "08006");
  try {
    await expect(listLibrary(view, schedule)).rejects.toThrow();
    expect.soft(pool.totalCount - pool.idleCount).toBe(0);
    await expect(pool.query("SELECT 42 AS answer")).resolves.toMatchObject({ rows: [{ answer: 42 }] });
  } finally {
    // Clean up the leaked client on the old adapter so the red run can finish.
    if (pool.totalCount > pool.idleCount) acquired.mock.lastCall?.[0].release(true);
  }
});

test("socket loss between queries rejects the request without an uncaught error or a leaked slot", async () => {
  await db.insert(entries).values({ userId: owner, mediaType: "movie", tmdbId: 1, status: "watched" });
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<Response>();
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  vi.stubGlobal("fetch", async () => {
    started.resolve();
    return reply.promise;
  });

  const uncaught = vi.fn();
  process.setUncaughtExceptionCaptureCallback(uncaught);
  try {
    const request = listLibrary(view, schedule).catch((error: unknown) => error);
    await started.promise;
    relay.disconnect();
    await delay(50);
    reply.resolve(new Response(null, { status: 503 }));
    expect(await request).toBeInstanceOf(Error);
    expect.soft(uncaught).not.toHaveBeenCalled();
    expect(pool.totalCount - pool.idleCount).toBe(0);
    // The relay has one backend session. Simulate the server dropping that session's transaction.
    await pg.exec("ROLLBACK");
    await expect(pool.query("SELECT 42 AS answer")).resolves.toMatchObject({ rows: [{ answer: 42 }] });
  } finally {
    reply.resolve(new Response(null, { status: 503 }));
    process.setUncaughtExceptionCaptureCallback(null);
  }
});

test("the listing uses a read-only repeatable-read snapshot with local timeouts", async () => {
  await listLibrary(view, schedule);
  expect(relay.statements.map((statement) => statement.toLowerCase())).toEqual(expect.arrayContaining([
    "begin isolation level repeatable read read only",
    "set local statement_timeout = '10s'",
    "set local lock_timeout = '5s'",
    "set local idle_in_transaction_session_timeout = '10s'",
  ]));
  const { rows } = await pool.query("SHOW statement_timeout");
  expect(rows).toEqual([{ statement_timeout: "0" }]);
});

test("the runtime pool bounds connection acquisition", async () => {
  vi.stubEnv("DATABASE_URL", connectionString);
  const { getDb: getRuntimeDb } = await vi.importActual<typeof import("../lib/db")>("../lib/db");
  const runtime = getRuntimeDb();
  if (!("$client" in runtime) || !(runtime.$client instanceof Pool)) throw new Error("Missing runtime pool");
  try {
    expect(runtime.$client.options.connectionTimeoutMillis).toBe(5000);
  } finally {
    await runtime.$client.end();
  }
});

test("a fill lock timeout gives the view its stored data and lets its after task claim missing titles", async () => {
  await db.insert(entries).values([1, 2].map<typeof entries.$inferInsert>((tmdbId) => ({
    userId: owner, mediaType: "movie", tmdbId, status: "watched",
  })));
  await db.insert(titles).values({
    tmdbId: 2, mediaType: "movie", state: "ok", name: "Stored title", sortName: "stored title",
    medium: "Film", isRomaji: false, refreshedAt: new Date(), checkedAt: new Date(),
  });
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  const fetchTitle = vi.fn(async () => Response.json({
    id: 1, original_title: "New title", original_language: "en",
    genres: [], origin_country: [], translations: { translations: [] }, alternative_titles: { titles: [] },
  }));
  vi.stubGlobal("fetch", fetchTitle);
  // The relay has no independent lock owner, so it returns PostgreSQL's lock timeout code.
  relay.rejectNext(/pg_advisory_xact_lock/i, "55P03");

  const listing = await listLibrary(view, schedule);
  expect(listing.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ tmdbId: 1, title: null }),
    expect.objectContaining({ tmdbId: 2, title: expect.objectContaining({ name: "Stored title" }) }),
  ]));
  expect(fetchTitle).not.toHaveBeenCalled();
  expect(await db.select().from(titles)).toHaveLength(1);
  expect(schedule).toHaveBeenCalledOnce();

  await schedule.mock.calls[0][0]();
  expect(fetchTitle).toHaveBeenCalledOnce();
  expect(await db.select().from(titles)).toContainEqual(expect.objectContaining({
    tmdbId: 1, state: "ok", name: "New title",
  }));
});

test("a stalled claim gives way to cron expiry within the real refresh deadline", async () => {
  const cutoff = new Date(Date.now() - 151 * 86_400_000);
  await db.insert(titles).values({
    tmdbId: 120, mediaType: "movie", state: "ok", name: "Expired title", sortName: "expired title",
    medium: "Film", isRomaji: false, refreshedAt: cutoff, checkedAt: new Date(),
  });
  // Run the real abort timer on a shorter clock, with the claim held on the WebSocket.
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const clock = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => timeout(ms === 45_000 ? 200 : ms));
  const hold = relay.holdNext(/^\s*WITH due AS/i);
  const sweep = sweepTitles().catch((error: unknown) => error);
  try {
    await hold.arrived;
    const stillWaiting = Symbol("still waiting");
    const outcome = await Promise.race([sweep, delay(1000, stillWaiting)]);
    expect.soft(outcome).toBeInstanceOf(Error);
    expect.soft(relay.statements.some((statement) => /DELETE FROM titles WHERE refreshed_at/.test(statement))).toBe(true);
  } finally {
    hold.release();
    await sweep;
    clock.mockRestore();
  }
  expect(await db.select().from(titles)).toEqual([]);
});
