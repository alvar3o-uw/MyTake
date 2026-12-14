import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { GET as sweepTitles } from "../app/api/cron/titles/route";
import { getShow, listLibrary, setShowStatus, tickEpisode } from "../lib/dal";
import { entries, episodeTicks, titles, user } from "../lib/db/schema";
import { parseLibraryQuery } from "../lib/library-query";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => ({ user: { id: owner } }) }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const pg = new PGlite();
const db = drizzle(pg);
const owner = randomUUID();
const secret = randomUUID();
const today = "2026-12-13";
const tomorrow = "2026-12-14";
const past = "2026-12-12";
const day = 86_400_000;
const realPerformance = performance;
const fetchTmdb = vi.fn<typeof fetch>();
const unavailable = new Set<number>();

function episode(id: number, season_number: number, episode_number: number, air_date: string | null = past) {
  return { id, season_number, episode_number, air_date, name: "Episode " + id };
}

const premiere = episode(101, 1, 1);
const followUp = episode(102, 1, 2, today);
const laterSeason = episode(201, 2, 1, today);
const fixtures = new Map<number, { status: string; episodes: ReturnType<typeof episode>[] }>();

function tmdbReply(input: Parameters<typeof fetch>[0]) {
  const url = new URL(String(input));
  const [, , mediaType, idText, , season] = url.pathname.split("/");
  const id = Number(idText);
  const fixture = fixtures.get(id);
  if (!fixture || mediaType !== "tv") throw new Error("Unexpected TMDB fixture " + url.pathname);
  if (unavailable.has(id)) return new Response(null, { status: 503 });
  const { status, episodes } = fixture;
  const seasons = [...new Set(episodes.map((row) => row.season_number))].map((season_number) => {
    const rows = episodes.filter((row) => row.season_number === season_number);
    return { id: 800 + season_number, name: "Season " + season_number, season_number,
      air_date: rows[0].air_date, episode_count: rows.length, episodes: rows };
  });
  if (season) return Response.json(seasons.find(({ season_number }) => season_number === Number(season)));
  const appended = url.searchParams.get("append_to_response")?.split(",") ?? [];
  const utc = new Date().toISOString().slice(0, 10);
  const aired = episodes.filter((row) => row.season_number > 0 && row.air_date && row.air_date <= utc);
  return Response.json({
    id, original_name: "Fixture " + id, original_language: "en", status,
    genres: [], origin_country: [], seasons, last_episode_to_air: aired.at(-1),
    translations: { translations: [] }, alternative_titles: { results: [] },
    next_episode_to_air: episodes.find((row) => row.season_number > 0 && row.air_date && row.air_date > utc),
    ...Object.fromEntries(seasons.filter((row) => appended.includes("season/" + row.season_number))
      .map((row) => ["season/" + row.season_number, row])),
  });
}

async function seed(tmdbId: number, options: {
  status?: typeof entries.$inferInsert.status;
  mediaType?: typeof entries.$inferInsert.mediaType;
  ticked?: boolean;
  oldTitle?: boolean;
  next?: typeof premiere;
  airing?: string;
  episodes?: typeof premiere[];
} = {}) {
  const { status = "watched", mediaType = "tv", ticked = true, oldTitle = false,
    next, airing = "Returning Series", episodes = [premiere, followUp] } = options;
  fixtures.set(tmdbId, { status: airing, episodes });
  const refreshedAt = new Date(Date.now() - (oldTitle ? 8 : 0) * day);
  await db.insert(titles).values({
    tmdbId, mediaType, state: "ok", name: "Fixture " + tmdbId, sortName: "fixture " + tmdbId,
    medium: mediaType === "tv" ? "TV" : "Film", isRomaji: false, refreshedAt, checkedAt: refreshedAt,
    ...(mediaType === "tv" && {
      airingStatus: oldTitle ? "Returning Series" : airing,
      lastAiredEpisodeSeason: 1, lastAiredEpisodeNumber: 1, lastAiredEpisodeAirDate: past,
      nextEpisodeSeason: next?.season_number, nextEpisodeNumber: next?.episode_number, nextEpisodeAirDate: next?.air_date,
    }),
  });
  const [entry] = await db.insert(entries).values({ userId: owner, tmdbId, mediaType, status }).returning();
  if (ticked && mediaType === "tv") {
    await db.insert(episodeTicks).values({
      entryId: entry.id, userId: owner, tmdbEpisodeId: premiere.id, seasonNumber: 1, episodeNumber: 1,
      verifiedAt: refreshedAt,
    });
  }
  return entry.id;
}

function cronRequest(route: string, authorization = "Bearer " + secret) {
  return new Request("http://localhost/api/cron/" + route, { headers: { authorization } });
}

async function sweep(authorization?: string) {
  const { GET } = await import("../app/api/cron/progress/route");
  return GET(cronRequest("progress", authorization));
}

async function cards() {
  const { items } = await listLibrary(parseLibraryQuery({}), () => {});
  return new Map(items.map((item) => [item.id, item]));
}

const detailsRequests = () => fetchTmdb.mock.calls.flatMap(([input]) => {
  const url = new URL(String(input));
  return url.searchParams.get("append_to_response") === "translations,alternative_titles"
    ? [Number(url.pathname.split("/").at(-1))] : [];
});

beforeAll(async () => {
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "fixture-token");
  vi.stubEnv("CRON_SECRET", secret);
  vi.stubGlobal("fetch", fetchTmdb);
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values({ id: owner, name: "Fixture", email: "progress@example.test" });
});

beforeEach(async () => {
  await pg.exec("TRUNCATE entries, titles CASCADE");
  fixtures.clear();
  unavailable.clear();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("performance", { now: () => realPerformance.now() });
  vi.setSystemTime(new Date(today + "T06:00:00Z"));
  fetchTmdb.mockReset().mockImplementation(async (input) => tmdbReply(input));
});

afterEach(() => {
  vi.useRealTimers();
  vi.stubGlobal("performance", realPerformance);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

test("AC4 progress cron rejects a wrong secret before contacting TMDB", async () => {
  const id = await seed(1);
  expect((await sweep("Bearer wrong")).status).toBe(401);
  expect(fetchTmdb).not.toHaveBeenCalled();
  expect((await cards()).get(id)?.status).toBe("watched");
});

test("AC4 the nightly route flips behind shows, protects other entries, and clears the label on a tick change", async () => {
  const same = await seed(1, { episodes: [premiere, followUp, episode(103, 1, 3, today)] });
  const later = await seed(2, { episodes: [premiere, laterSeason] });
  const caughtUp = await seed(3, { episodes: [premiere, episode(1, 0, 1), episode(103, 1, 2, "2027-01-01")] });
  const empty = await seed(4, { ticked: false });
  const failed = await seed(5);
  unavailable.add(5);
  const failedSeason = await seed(6);
  const film = await seed(7, { mediaType: "movie" });
  const watchlist = await seed(8, { status: "watchlist", ticked: false });
  const watching = await seed(9, { status: "watching" });
  fetchTmdb.mockImplementation(async (input) => String(input).includes("/tv/6?append_to_response=season")
    ? new Response(null, { status: 503 }) : tmdbReply(input));

  const response = await sweep();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(detailsRequests()).toEqual(expect.arrayContaining([1, 2, 3, 5, 6, 9]));
  expect(detailsRequests()).not.toContain(8);

  const first = await cards();
  expect(first.get(same)).toMatchObject({ status: "watching", progressLabel: "New episode", progressRevision: 1 });
  expect(first.get(later)).toMatchObject({ status: "watching", progressLabel: "New season", progressRevision: 1 });
  expect(await getShow(later)).toMatchObject({ progressLabel: "New season" });
  for (const id of [caughtUp, empty, failed, failedSeason, film]) {
    expect(first.get(id)).toMatchObject({ status: "watched", progressRevision: 0 });
  }
  expect(first.get(watchlist)?.status).toBe("watchlist");
  expect(first.get(watching)).toMatchObject({ status: "watching", progressLabel: null, progressRevision: 0 });

  vi.setSystemTime(Date.now() + day);
  expect((await sweep()).status).toBe(200);
  const second = await cards();
  for (const id of [same, later]) expect(second.get(id)).toEqual(first.get(id));

  expect(await tickEpisode({ id: same, seasonNumber: 1, tmdbEpisodeId: premiere.id })).toMatchObject({ ok: true });
  expect((await cards()).get(same)?.progressLabel).toBe("New episode");
  expect(await tickEpisode({ id: same, seasonNumber: 1, tmdbEpisodeId: followUp.id })).toMatchObject({ ok: true });
  expect((await cards()).get(same)).toMatchObject({ status: "watching", progressLabel: null });
  expect(await getShow(same)).toMatchObject({ progressLabel: null });
});

test("AC4 the route rechecks status when the entry moves to Watchlist during refresh", async () => {
  const id = await seed(11);
  const saved = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  fetchTmdb.mockImplementationOnce(async (input) => {
    started.resolve();
    await saved.promise;
    return tmdbReply(input);
  });

  const run = sweep();
  await Promise.race([started.promise, run]);
  try {
    expect(await setShowStatus(id, "watchlist", 0)).toMatchObject({ ok: true, entry: { status: "watchlist" } });
  } finally {
    saved.resolve();
  }
  expect((await run).status).toBe(200);
  expect((await cards()).get(id)).toMatchObject({ status: "watchlist", progressLabel: null });
});

test.each([false, true])("AC4 checks an unticked finale even when the titles cron ran first: %s", async (titlesFirst) => {
  const id = await seed(12, { oldTitle: true, airing: "Ended" });
  fixtures.set(12, { status: "Returning Series", episodes: [premiere] });
  expect((await sweep()).status).toBe(200);
  expect((await cards()).get(id)?.status).toBe("watched");
  vi.setSystemTime(Date.now() + 8 * day);
  fixtures.set(12, { status: "Ended", episodes: [premiere, followUp] });
  if (titlesFirst) {
    expect((await sweepTitles(cronRequest("titles"))).status).toBe(200);
    const [copy] = await db.select().from(titles).where(eq(titles.tmdbId, 12));
    expect(copy).toMatchObject({ airingStatus: "Ended", lastAiredEpisodeNumber: 2 });
    vi.setSystemTime(Date.now() + 3_600_000);
  }
  expect((await sweep()).status).toBe(200);
  expect((await cards()).get(id)).toMatchObject({ status: "watching", progressLabel: "New episode" });
});

test("AC4 due shows come first, the 50 s deadline leaves interrupted work for the next night", async () => {
  const ordinary = await seed(20, { episodes: [premiere] });
  const first = await seed(21, { next: followUp });
  const interrupted = await seed(22, { next: followUp });
  const waiting = await seed(23, { next: followUp });
  fetchTmdb.mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/3/tv/22") vi.setSystemTime(Date.now() + 50_000);
    return tmdbReply(input);
  });
  expect((await sweep()).status).toBe(200);
  expect(detailsRequests()).toEqual([21, 22]);
  const partial = await cards();
  expect(partial.get(first)?.status).toBe("watching");
  for (const id of [ordinary, interrupted, waiting]) expect(partial.get(id)?.status).toBe("watched");

  vi.setSystemTime(Date.now() + day);
  fetchTmdb.mockClear().mockImplementation(async (input) => tmdbReply(input));
  expect((await sweep()).status).toBe(200);
  expect(detailsRequests().slice(0, 2)).toEqual([22, 23]);
  const completed = await cards();
  for (const id of [first, interrupted, waiting]) expect(completed.get(id)?.status).toBe("watching");
  expect(completed.get(ordinary)?.status).toBe("watched");
});

test.each([
  ["Returning Series", "Caught up"],
  ["Ended", null],
  ["Canceled", null],
] as const)("AC5 %s gets the same progress label on the library and show", async (airing, progressLabel) => {
  const id = await seed(31, { airing, episodes: [premiere] });
  expect((await cards()).get(id)).toMatchObject({ status: "watched", progressLabel });
  expect(await getShow(id)).toMatchObject({ progressLabel });
});

test("AC10 the reconcile entry point previews changes and applies only reviewed, current revisions at the preview cutoff", async () => {
  const fill = await seed(41, { ticked: false, episodes: [
    premiere, followUp, episode(1, 0, 1), episode(103, 1, 3, tomorrow), episode(104, 1, 4, null),
  ] });
  const finish = await seed(42, { status: "watching", episodes: [premiere, episode(103, 1, 2, tomorrow)] });
  const unapproved = await seed(43, { ticked: false });
  const changed = await seed(44, { status: "watching", episodes: [premiere] });
  const behind = await seed(45);
  const neverAired = await seed(46, { ticked: false, episodes: [episode(101, 1, 1, "2027-01-01")] });
  const directory = await mkdtemp(join(tmpdir(), "mytake-reconcile-"));
  const preview = join(directory, "preview.json");
  const host = ["--host", "fixture.invalid"];
  const print = vi.fn();
  const connect = vi.fn(() => db);
  try {
    const { runReconcile } = await import("../tools/reconcile-progress");
    const options = { databaseUrl: "postgresql://fixture@fixture.invalid/mytake", connect, print };
    const args = [...host, "--preview", preview];
    await expect(runReconcile(args, { ...options, databaseUrl: "postgresql://other.invalid/mytake" })).rejects.toThrow(/host/i);
    await expect(runReconcile(args, { ...options, databaseUrl: "postgresql://fixture.invalid/mytake?host=other.invalid" }))
      .rejects.toThrow(/host/i);
    expect(connect).not.toHaveBeenCalled();
    expect(fetchTmdb).not.toHaveBeenCalled();

    const before = await db.select().from(entries);
    await runReconcile(args, options);
    const dryOutput = print.mock.calls.flat().join("\n");
    expect(dryOutput).toContain("Fixture 41");
    expect(dryOutput).toContain("Fixture 42");
    expect(await db.select().from(entries)).toEqual(before);
    expect(await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, fill))).toEqual([]);
    expect(JSON.parse(await readFile(preview, "utf8"))).toEqual({
      cutoff: today, entries: expect.arrayContaining([
        { id: fill, progressRevision: 0 }, { id: finish, progressRevision: 0 }, { id: unapproved, progressRevision: 0 },
        { id: changed, progressRevision: 0 }, { id: behind, progressRevision: 0 }, { id: neverAired, progressRevision: 0 },
      ]),
    });

    await db.update(entries).set({ progressRevision: 1 }).where(eq(entries.id, changed));
    vi.setSystemTime(new Date(tomorrow + "T00:01:00Z"));
    print.mockClear();
    const apply = [...host, "--apply", preview, "--only", [fill, finish, changed, behind, neverAired].join(",")];
    await runReconcile(apply, options);
    const appliedOutput = print.mock.calls.flat().join("\n");
    for (const tmdbId of [41, 42, 45, 46]) expect(appliedOutput).toContain("Fixture " + tmdbId);
    for (const tmdbId of [43, 44]) expect(appliedOutput).not.toContain("Fixture " + tmdbId);
    expect(appliedOutput).not.toMatch(/fixture\.invalid|@|postgresql/);
    const applied = await cards();
    expect(applied.get(fill)).toMatchObject({ status: "watched", progressRevision: 1 });
    expect(applied.get(finish)).toMatchObject({ status: "watched", progressRevision: 1 });
    expect(applied.get(behind)).toMatchObject({ status: "watching", progressLabel: null, progressRevision: 1 });
    expect(applied.get(neverAired)).toMatchObject({ status: "watching", progressRevision: 1 });
    expect(applied.get(unapproved)).toMatchObject({ status: "watched", progressRevision: 0 });
    expect(applied.get(changed)).toMatchObject({ status: "watching", progressRevision: 1 });
    expect((await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, fill))
      .orderBy(episodeTicks.tmdbEpisodeId)).map(({ tmdbEpisodeId }) => tmdbEpisodeId)).toEqual([101, 102]);

    await runReconcile(apply, options);
    expect(await cards()).toEqual(applied);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("AC10 apply rejects approval for an entry absent from the preview", async () => {
  const id = await seed(51, { ticked: false });
  const directory = await mkdtemp(join(tmpdir(), "mytake-reconcile-"));
  const preview = join(directory, "preview.json");
  const connect = vi.fn(() => db);
  try {
    await writeFile(preview, JSON.stringify({ cutoff: today, entries: [] }));
    const { runReconcile } = await import("../tools/reconcile-progress");
    await expect(runReconcile(["--host", "fixture.invalid", "--apply", preview, "--only", id], {
      databaseUrl: "postgresql://fixture.invalid/mytake", connect, print: vi.fn(),
    })).rejects.toThrow(/preview/i);
    expect(connect).not.toHaveBeenCalled();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
