import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { GET as sweepTitles } from "../app/api/cron/titles/route";
import { getShow, listLibrary, setShowStatus, tickEpisode, updateEntry } from "../lib/dal";
import { entries, episodeTicks, titles, user } from "../lib/db/schema";
import { parseLibraryQuery } from "../lib/library-query";
import { getShowSeasonSummary } from "../lib/tmdb";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => ({ user: { id: owner } }) }));
const getTestDb = vi.fn(() => db);
vi.mock("../lib/db", () => ({ getDb: () => getTestDb() }));
vi.mock("../lib/tmdb", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/tmdb")>();
  return {
    ...actual,
    getShowCatalog: (...args: Parameters<typeof actual.getShowCatalog>) => {
      if (!cachedCatalogue || args.length > 2) return actual.getShowCatalog(...args);
      const fetchedAt = new Date(Date.now() - day);
      return Promise.resolve({
        fetchedAt,
        lists: cachedCatalogue,
        seasons: cachedCatalogue.map(({ id, seasonNumber, episodes }) => ({
          id, seasonNumber, episodeCount: episodes.length, name: "Season " + seasonNumber, airDate: past,
        })),
      });
    },
    getShowEpisodeLists: (...args: Parameters<typeof actual.getShowEpisodeLists>) =>
      args[1]?.cached && cachedCatalogue ? Promise.resolve(cachedCatalogue) : actual.getShowEpisodeLists(...args),
  };
});
let cachedCatalogue: Awaited<ReturnType<typeof import("../lib/tmdb").getShowEpisodeLists>> | undefined;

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
  cachedCatalogue = undefined;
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
    expect(await setShowStatus(id, "watchlist", 0, 0)).toMatchObject({ ok: true, entry: { status: "watchlist" } });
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
    expect(JSON.parse(await readFile(preview, "utf8"))).toMatchObject({
      cutoff: today, entries: [
        { id: fill, progressRevision: 0 }, { id: finish, progressRevision: 0 }, { id: unapproved, progressRevision: 0 },
        { id: changed, progressRevision: 0 }, { id: behind, progressRevision: 0 },
      ],
    });

    await db.update(entries).set({ progressRevision: 1 }).where(eq(entries.id, changed));
    vi.setSystemTime(new Date(tomorrow + "T00:01:00Z"));
    print.mockClear();
    const apply = [...host, "--apply", preview, "--only", [fill, finish, changed, behind].join(",")];
    await runReconcile(apply, options);
    const appliedOutput = print.mock.calls.flat().join("\n");
    for (const tmdbId of [41, 42, 45]) expect(appliedOutput).toContain("Fixture " + tmdbId);
    for (const tmdbId of [43, 44, 46]) expect(appliedOutput).not.toContain("Fixture " + tmdbId);
    expect(appliedOutput).not.toMatch(/fixture\.invalid|@|postgresql/);
    const applied = await cards();
    expect(applied.get(fill)).toMatchObject({ status: "watched", progressRevision: 1 });
    expect(applied.get(finish)).toMatchObject({ status: "watched", progressRevision: 1 });
    expect(applied.get(behind)).toMatchObject({ status: "watching", progressLabel: null, progressRevision: 1 });
    expect(applied.get(neverAired)).toMatchObject({ status: "watched", progressRevision: 0 });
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
  const id = await seed(51, { episodes: [premiere] });
  const directory = await mkdtemp(join(tmpdir(), "mytake-reconcile-"));
  const preview = join(directory, "preview.json");
  const connect = vi.fn(() => db);
  try {
    const { runReconcile } = await import("../tools/reconcile-progress");
    const host = ["--host", "fixture.invalid"];
    const options = { databaseUrl: "postgresql://fixture.invalid/mytake", connect, print: vi.fn() };
    await runReconcile([...host, "--preview", preview], options);
    connect.mockClear();
    await expect(runReconcile([...host, "--apply", preview, "--only", id], options)).rejects.toThrow(/preview/i);
    expect(connect).not.toHaveBeenCalled();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  ["watching", false], ["watching", true], ["watchlist", true],
] as const)("M1 stale cached S1 after an ended S2 finale: %s, fresh lookup fails: %s", async (status, fails) => {
  const id = await seed(61, { status: "watching", ticked: false, episodes: [premiere] });
  await getShowSeasonSummary(61);
  fixtures.set(61, { status: "Ended", episodes: [premiere, laterSeason] });
  expect(await (await sweep()).json()).toMatchObject({ checked: 1, moved: 0 });
  await db.update(entries).set({ status }).where(eq(entries.id, id));
  cachedCatalogue = [{
    id: 801, seasonNumber: 1, fetchedAt: new Date(Date.now() - day),
    episodes: [{
      id: premiere.id, seasonNumber: 1, episodeNumber: 1, name: premiere.name,
      airDate: premiere.air_date, stillUrl: null, overview: null,
    }],
  }];
  if (fails) {
    fetchTmdb.mockImplementation(async (input) => new URL(String(input)).searchParams.get("append_to_response")?.includes("season/2")
      ? new Response(null, { status: 503 }) : tmdbReply(input));
  }

  expect(await tickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: premiere.id }))
    .toMatchObject({ ok: true, entry: { status: "watching", progressRevision: 1 } });
  expect(batchesForSeason(2)).toBe(2); // Sweep and completion.
  fetchTmdb.mockImplementation(async (input) => tmdbReply(input));
  expect(await getShow(id)).toMatchObject({
    header: { status: "watching" }, nextEpisode: { id: laterSeason.id }, airedCount: 2, tickedCount: 1,
  });
});

function batchesForSeason(season: number) {
  return fetchTmdb.mock.calls.filter(([input]) => new URL(String(input)).searchParams.get("append_to_response")
    ?.split(",").includes("season/" + season)).length;
}

test("M2 the oldest routine title gets through a three-night always-due backlog", async () => {
  const ordinary = 63;
  const oldest = await seed(ordinary);
  for (let title = 64; title < 75; title++) {
    await seed(title, { next: followUp });
    unavailable.add(title);
  }
  await seed(75);
  await db.update(titles).set({ progressAttemptedAt: new Date(Date.now() - 3 * day) }).where(eq(titles.tmdbId, ordinary));
  await db.update(titles).set({ progressAttemptedAt: new Date(Date.now() - 2 * day) }).where(eq(titles.tmdbId, 75));
  fetchTmdb.mockImplementation(async (input) => {
    const title = Number(new URL(String(input)).pathname.split("/").at(-1));
    if (unavailable.has(title)) vi.setSystemTime(Date.now() + 5_000);
    return tmdbReply(input);
  });
  for (let night = 0; night < 3; night++) {
    expect((await sweep()).status).toBe(200);
    vi.setSystemTime(Date.now() + day);
  }
  expect(detailsRequests().find((id) => id === ordinary || id === 75)).toBe(ordinary);
  expect((await cards()).get(oldest)?.status).toBe("watching");
});

test("M2 a failed due title backs off before rejoining the queue", async () => {
  await seed(76, { next: followUp });
  unavailable.add(76);
  expect(await (await sweep()).json()).toMatchObject({ failed: 1 });

  vi.setSystemTime(Date.now() + day);
  fetchTmdb.mockClear();
  expect(await (await sweep()).json()).toMatchObject({ failed: 0 });
  expect(detailsRequests()).toEqual([]);

  vi.setSystemTime(Date.now() + day);
  expect(await (await sweep()).json()).toMatchObject({ failed: 1 });
  expect(detailsRequests()).toEqual([76]);
});

test("M3 a title lock timeout records a failed attempt and the next title is swept", async () => {
  const first = await seed(78, { next: followUp });
  const next = await seed(79, { next: followUp });
  await pg.exec(`
    CREATE FUNCTION fail_progress_update() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.tmdb_id = 78 AND NEW.progress_checked_at IS NOT NULL THEN
        RAISE EXCEPTION 'Fixture lock timeout' USING ERRCODE = '55P03';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER fail_progress_update BEFORE UPDATE ON titles
      FOR EACH ROW EXECUTE FUNCTION fail_progress_update();
  `);
  try {
    const run = await sweep();
    expect(run.status).toBe(200);
    expect(await run.json()).toMatchObject({ checked: 1, moved: 1, failed: 1 });
    expect(detailsRequests()).toEqual([78, 79]);
    const [copy] = await db.select().from(titles).where(eq(titles.tmdbId, 78));
    expect(copy).toMatchObject({ progressAttemptedAt: new Date(today + "T06:00:00Z"), progressCheckedAt: null });
    const library = await cards();
    expect(library.get(first)?.status).toBe("watched");
    expect(library.get(next)?.status).toBe("watching");
  } finally {
    await pg.exec("DROP TRIGGER fail_progress_update ON titles; DROP FUNCTION fail_progress_update()");
  }
});

test.each(["connection", "queue"] as const)("M3 a database %s failure still fails the route", async (failure) => {
  const transaction = db.transaction.bind(db);
  const spy = vi.spyOn(db, "transaction");
  if (failure === "connection") getTestDb.mockImplementationOnce(() => { throw new Error("Fixture connection lost"); });
  else spy.mockImplementationOnce(transaction).mockRejectedValueOnce(new Error("Fixture queue failure"));
  try {
    expect((await sweep()).status).toBe(500);
    expect(fetchTmdb).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

test("M4 a newly aired premiere sets New season despite an older gap", async () => {
  const id = await seed(62, { episodes: [episode(100, 1, 1), episode(101, 1, 2), laterSeason] });
  expect(await (await sweep()).json()).toMatchObject({ moved: 1 });
  expect((await cards()).get(id)).toMatchObject({ status: "watching", progressLabel: "New season" });
  expect(await getShow(id)).toMatchObject({ nextEpisode: { id: laterSeason.id } });
});

test("M4 an old unticked gap moves a show to Watching without a new-airing notice", async () => {
  const id = await seed(62, { episodes: [episode(100, 1, 1), episode(101, 1, 2)] });
  expect(await (await sweep()).json()).toMatchObject({ moved: 1 });
  expect((await cards()).get(id)).toMatchObject({ status: "watching", progressLabel: null });
});

test("M6 a take-only save on Watching needs no catalogue even when another season fails", async () => {
  const id = await seed(77, { status: "watching", episodes: [premiere, laterSeason] });
  fetchTmdb.mockImplementation(async (input) => new URL(String(input)).searchParams.get("append_to_response")?.includes("season/2")
    ? new Response(null, { status: 503 }) : tmdbReply(input));

  expect(await updateEntry({ id, status: "watching", take: "Take draft" }))
    .toMatchObject({ ok: true, entry: { status: "watching", take: "Take draft", progressRevision: 0 } });
  expect(fetchTmdb).not.toHaveBeenCalled();
});

test("L6 an incomplete wire-shaped appended season leaves the sweep pending until a complete reply", async () => {
  const id = await seed(81, { next: followUp });
  const summary = { id: 801, season_number: 1, name: "Season 1", episode_count: 2, air_date: past };
  const details = {
    id: 81, original_name: "Wire fixture", original_language: "en", status: "Ended",
    genres: [], origin_country: [], seasons: [summary], translations: { translations: [] },
    alternative_titles: { results: [] }, last_episode_to_air: followUp, next_episode_to_air: null,
  };
  const wireEpisodes = [premiere, followUp].map((row) => ({
    ...row, show_id: details.id, still_path: "/wire.jpg", overview: "The wire description",
  }));
  let complete = false;
  fetchTmdb.mockImplementation(async (input) => {
    const append = new URL(String(input)).searchParams.get("append_to_response");
    return Response.json(append === "season/1"
      ? { ...details, "season/1": { id: summary.id, season_number: 1, episodes: complete ? wireEpisodes : [wireEpisodes[0]] } }
      : details);
  });

  expect(await (await sweep()).json()).toMatchObject({ checked: 0, moved: 0, failed: 1 });
  const [incomplete] = await db.select().from(titles).where(eq(titles.tmdbId, details.id));
  expect(incomplete).toMatchObject({ progressCheckedAt: null, nextEpisodeNumber: 2 });
  complete = true;
  vi.setSystemTime(Date.now() + 2 * day);
  expect(await (await sweep()).json()).toMatchObject({ checked: 1, moved: 1, failed: 0 });
  const [copy] = await db.select().from(titles).where(eq(titles.tmdbId, details.id));
  expect(copy).toMatchObject({ airingStatus: "Ended", progressLastEpisode: 2, nextEpisodeNumber: null });
  expect((await cards()).get(id)).toMatchObject({ status: "watching", progressLabel: "New episode" });
});

test("L7 the reconcile CLI exits with the host error without connection settings", () => {
  const result = spawnSync(process.env.MYTAKE_TEST_NODE ?? process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--conditions=react-server", "tools/reconcile-progress.ts",
  ], { env: { NODE_ENV: "test" }, encoding: "utf8" });
  expect(result.error).toBeUndefined();
  expect(result.stderr).toMatch(/DATABASE_URL must match the required --host/);
  expect(result.status).toBe(1);
});

async function withPreview(run: (path: string, options: {
  databaseUrl: string; connect: () => typeof db; print: ReturnType<typeof vi.fn<(line: string) => void>>;
}) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "mytake-reconcile-"));
  try {
    await run(join(directory, "preview.json"), {
      databaseUrl: "postgresql://fixture:fixture-value@fixture.invalid/mytake",
      connect: vi.fn(() => db),
      print: vi.fn(),
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const reconcileHost = ["--host", "fixture.invalid"];

test("L1 the reconcile dry run prints the title, entry ID and change on one line", async () => {
  const id = await seed(82, { ticked: false, episodes: [premiere] });
  const { runReconcile } = await import("../tools/reconcile-progress");
  await withPreview(async (path, options) => {
    await runReconcile([...reconcileHost, "--preview", path], options);
    const line = options.print.mock.calls.flat().find((line) => line.includes("Fixture 82"));
    expect(line).toContain(id);
    expect(line).toContain("1 episode ticks, watched → watched");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });
});

test.each([
  ["host", "other.invalid", "", "mytake"],
  ["port", "fixture.invalid", ":5433", "mytake"],
  ["database", "fixture.invalid", "", "snapshot"],
])("S3 apply refuses a different target %s before connecting", async (_, host, port, database) => {
  const id = await seed(83, { ticked: false, episodes: [premiere] });
  const { runReconcile } = await import("../tools/reconcile-progress");
  await withPreview(async (path, options) => {
    await runReconcile([...reconcileHost, "--preview", path], options);
    expect(await readFile(path, "utf8")).not.toMatch(/fixture-value|postgresql:/);
    const connect = vi.fn(() => db);
    await expect(runReconcile(["--host", host, "--apply", path, "--only", id], {
      ...options, databaseUrl: `postgresql://different@${host}${port}/${database}`, connect,
    })).rejects.toThrow(/target.*dry run/i);
    expect(connect).not.toHaveBeenCalled();
    expect(await db.select().from(episodeTicks)).toHaveLength(0);
  });
});

test("S3 apply skips an entry whose proposed tick IDs changed and applies another approved entry", async () => {
  const id = await seed(84, { ticked: false, episodes: [premiere] });
  const unchanged = await seed(85, { ticked: false, episodes: [premiere] });
  const { runReconcile } = await import("../tools/reconcile-progress");
  await withPreview(async (path, options) => {
    await runReconcile([...reconcileHost, "--preview", path], options);
    fixtures.set(84, { status: "Returning Series", episodes: [episode(104, 1, 1)] });
    await runReconcile([...reconcileHost, "--apply", path, "--only", [id, unchanged].join(",")], {
      ...options, databaseUrl: "postgresql://another-user@fixture.invalid:5432/mytake",
    });
    expect(await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, id))).toHaveLength(0);
    expect(await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, unchanged))).toHaveLength(1);
    expect(options.print.mock.calls.flat().find((line) => line.includes(id) && /new dry run/i.test(line)))
      .toContain("Fixture 84");
  });
});

test("S3 apply asks for a new dry run when the proposed status changes without writing ticks", async () => {
  const id = await seed(86, { status: "watching", episodes: [premiere] });
  const { runReconcile } = await import("../tools/reconcile-progress");
  await withPreview(async (path, options) => {
    await runReconcile([...reconcileHost, "--preview", path], options);
    fixtures.set(86, { status: "Returning Series", episodes: [premiere, followUp] });
    await runReconcile([...reconcileHost, "--apply", path, "--only", id], options);
    expect(options.print.mock.calls.flat().find((line) => line.includes(id) && /new dry run/i.test(line)))
      .toContain("Fixture 86");
    expect((await cards()).get(id)).toMatchObject({ status: "watching", progressRevision: 0 });
  });
});

test("M1 the title copy's newer episode position invalidates a cached season that is already present", async () => {
  const finale = episode(202, 2, 2, today);
  const id = await seed(87, { status: "watching", ticked: false, episodes: [premiere, laterSeason] });
  await getShowSeasonSummary(87);
  fixtures.set(87, { status: "Ended", episodes: [premiere, laterSeason, finale] });
  await db.insert(episodeTicks).values({
    entryId: id, userId: owner, tmdbEpisodeId: laterSeason.id, seasonNumber: 2, episodeNumber: 1, verifiedAt: new Date(),
  });
  expect(await (await sweep()).json()).toMatchObject({ checked: 1 });
  cachedCatalogue = [premiere, laterSeason].map((row) => ({
    id: 800 + row.season_number, seasonNumber: row.season_number, fetchedAt: new Date(Date.now() - day),
    episodes: [{
      id: row.id, seasonNumber: row.season_number, episodeNumber: row.episode_number, name: row.name,
      airDate: row.air_date, stillUrl: null, overview: null,
    }],
  }));

  expect(await tickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: premiere.id }))
    .toMatchObject({ ok: true, entry: { status: "watching" } });
  expect(await getShow(id)).toMatchObject({
    header: { status: "watching" }, nextEpisode: { id: finale.id }, airedCount: 3, tickedCount: 2,
  });
});
