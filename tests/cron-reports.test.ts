import { randomUUID } from "node:crypto";
import { format } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { GET as titles } from "../app/api/cron/titles/route";
import { GET as progress } from "../app/api/cron/progress/route";
import { GET as demos } from "../app/api/cron/demos/route";
import { entries, titles as catalog, user } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("../lib/db", () => ({ getDb }));

const pg = new PGlite();
const db = drizzle(pg);
const key = randomUUID();
const secret = randomUUID();
const owner = randomUUID();
const titleJob = { name: "titles", get: titles, empty: { refreshed: 0, gone: 0, failed: 0, deleted: 0 }, error: "Could not run the title sweep" };
const progressJob = { name: "progress", get: progress, empty: { checked: 0, moved: 0, failed: 0, deadlineReached: false }, error: "Could not run the progress sweep" };
const demoJob = { name: "demos", get: demos, empty: { deleted: 0, pruned: 0 }, error: "Could not run the demo sweep" };
const jobs = [titleJob, progressJob, demoJob];
type Job = typeof jobs[number];
const reports: Request[] = [];
const ping = vi.fn<(request: Request) => Promise<Response>>();
const logs: string[] = [];

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values({ id: owner, name: "Fixture", email: "fixture@example.test" });
});

beforeEach(async () => {
  await pg.exec("TRUNCATE entries, titles CASCADE");
  getDb.mockReturnValue(db);
  vi.stubEnv("CRON_SECRET", secret);
  vi.stubEnv("HEALTHCHECKS_PING_KEY", key);
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  reports.length = logs.length = 0;
  for (const level of ["error", "warn", "log", "info", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => { logs.push(format(...args)); });
  }
  ping.mockImplementation(async () => new Response("OK"));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === "https://api.themoviedb.org") {
      const id = Number(url.pathname.split("/").at(-1));
      if (id === 1) return new Response(null, { status: 503 });
      if (id === 2) return new Response(null, { status: 404 });
      return Response.json({
        id, original_title: "Fixture", original_language: "en", genres: [], origin_country: [],
        translations: { translations: [] }, alternative_titles: { titles: [] },
      });
    }
    reports.push(request);
    return ping(request);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(async () => { await pg.close(); });

function run(job: Job, authorization = `Bearer ${secret}`) {
  return job.get(new Request(`http://localhost/api/cron/${job.name}`, { headers: { authorization } }));
}

async function expectReport(job: Job, reason = "success", attempts = 1) {
  expect(reports).toHaveLength(attempts);
  for (const report of reports) {
    const suffix = reason === "success" ? "" : "/fail";
    expect(report.url).toBe(`https://hc-ping.com/${key}/mytake-${job.name}${suffix}`);
    expect(report.method).toBe("POST");
    expect(await report.text()).toBe(reason);
  }
}

test.each(jobs)("$name reports success for an empty sweep", async (job) => {
  const response = await run(job);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(job.empty);
  await expectReport(job);
});

test("demos reports only after expired users are deleted", async () => {
  await db.insert(user).values({ id: randomUUID(), name: "Demo", email: "demo@example.test", demoExpiresAt: new Date(0) });
  const counts: number[] = [];
  ping.mockImplementation(async () => {
    counts.push((await db.select().from(user)).length);
    return new Response("OK");
  });
  expect(await (await run(demoJob)).json()).toEqual({ deleted: 1, pruned: 0 });
  expect(counts).toEqual([1]);
  await expectReport(demoJob);
});

test.each(jobs)("$name reports a thrown error", async (job) => {
  getDb.mockImplementation(() => { throw new Error("Database unavailable at https://example.test/private"); });
  const response = await run(job);
  expect(response.status).toBe(500);
  expect(await response.text()).toBe(job.error);
  await expectReport(job, "job threw");
});

test.each([titleJob, progressJob])("$name reports every title failed", async (job) => {
  if (job.name === "titles") await db.insert(catalog).values({ mediaType: "movie", tmdbId: 1, state: "pending" });
  await db.insert(entries).values({
    userId: owner, mediaType: job.name === "titles" ? "movie" : "tv", tmdbId: 1, status: "watched",
  });
  const response = await run(job);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ...job.empty, failed: 1 });
  await expectReport(job, "all titles failed");
});

test.each(["gone", "refreshed"])("titles succeeds with a failure and one %s", async (outcome) => {
  const ids = [1, outcome === "gone" ? 2 : 3];
  await db.insert(catalog).values(ids.map((tmdbId) => ({ mediaType: "movie" as const, tmdbId, state: "pending" as const })));
  await db.insert(entries).values(ids.map((tmdbId): typeof entries.$inferInsert => ({
    userId: owner, mediaType: "movie", tmdbId, status: "watchlist",
  })));
  expect(await (await run(titleJob)).json()).toEqual({ ...titleJob.empty, failed: 1, [outcome]: 1 });
  await expectReport(titleJob);
});

test("progress reports deadline before any checks", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  getDb.mockImplementationOnce(() => {
    vi.setSystemTime(Date.now() + 50_000);
    return db;
  });
  expect(await (await run(progressJob)).json()).toEqual({ ...progressJob.empty, deadlineReached: true });
  await expectReport(progressJob, "deadline reached");
});

test.each(jobs)("$name reports only authorized requests", async (job) => {
  expect((await run(job, "Bearer wrong")).status).toBe(401);
  expect(reports).toHaveLength(0);
  await run(job);
  await expectReport(job);
});

test.each(jobs)("$name reports only with a key", async (job) => {
  vi.stubEnv("HEALTHCHECKS_PING_KEY", undefined);
  expect(await (await run(job)).json()).toEqual(job.empty);
  expect(reports).toHaveLength(0);
  vi.stubEnv("HEALTHCHECKS_PING_KEY", key);
  await run(job);
  await expectReport(job);
});

test.each([404, 429, 500, "rejected", "timeout"])("ping %s preserves the response", async (failure) => {
  const durations: number[] = [];
  ping.mockImplementation(async (request) => {
    if (typeof failure === "number") return new Response(null, { status: failure });
    if (failure === "rejected") throw new TypeError(`Failed to fetch ${request.url}`);
    const start = Date.now();
    return new Promise<Response>((_, reject) => {
      request.signal.addEventListener("abort", () => {
        durations.push(Date.now() - start);
        reject(request.signal.reason);
      });
    });
  });
  const response = await run(demoJob);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ deleted: 0, pruned: 0 });
  expect(format(response.headers, logs)).not.toContain(key);
  await expectReport(demoJob, "success", 2);
  expect(logs).toEqual(["Could not deliver Healthchecks report for mytake-demos"]);
  if (failure === "timeout") {
    expect(durations).toHaveLength(2);
    for (const duration of durations) expect(duration).toBeCloseTo(5000, -3);
  }
}, 12_000);
