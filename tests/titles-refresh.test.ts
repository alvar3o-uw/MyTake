import "./helpers/no-smtp";
import { createSignedInAccount } from "./helpers/session";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { POST } from "../app/api/auth/[...all]/route";
import { addEntry, entryPage, getEntry, listLibrary, sweepTitles } from "../lib/dal";
import { entries, titles } from "../lib/db/schema";
import { parseLibraryQuery } from "../lib/library-query";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("../lib/db", () => ({ getDb }));

const pg = new PGlite();
const db = drizzle(pg);
const origin = "http://127.0.0.1:3000";
const fetchCatalog = vi.fn<typeof fetch>();
const day = 86_400_000;
const view = parseLibraryQuery({ sort: "title" });
const schedule = vi.fn<((task: () => Promise<void>) => void)>();
let requestHeaders: Headers;
let owner: Awaited<ReturnType<typeof createSignedInAccount>>;
let other: typeof owner;

function dates(days: number) {
  return new Date(Date.now() - days * day);
}

function saved(tmdbId: number, name: string, age: number, checkAge = age): typeof titles.$inferInsert {
  return {
    mediaType: "movie", tmdbId, state: "ok", name, sortName: name.toLowerCase(), isRomaji: false,
    medium: "Film", year: 2024, posterPath: "/fixture.jpg", refreshedAt: dates(age), checkedAt: dates(checkAge),
  };
}

async function log(ids: number[], userId = owner.id) {
  return db.insert(entries).values(ids.map((tmdbId): typeof entries.$inferInsert => ({
    tmdbId, userId, mediaType: "movie", status: "watchlist",
  }))).returning();
}

function idOf(input: Parameters<typeof fetch>[0]) {
  return Number(new URL(String(input)).pathname.split("/").at(-1));
}

function reply(id: number, name = `Catalog ${id}`) {
  return Response.json({
    id, original_title: name, original_language: "en", release_date: "2025-01-01",
    genres: [{ id: 18 }], origin_country: ["US"],
    translations: { translations: [] }, alternative_titles: { titles: [] },
  });
}

async function task(index = 0) {
  expect(schedule.mock.calls[index]).toHaveLength(1);
  await schedule.mock.calls[index][0]();
}

const stored = async (id: number) => (await db.select().from(titles).where(eq(titles.tmdbId, id)))[0];

async function seedPending(ids: number[], userId = owner.id, checkedAt: Date | null = null) {
  await log(ids, userId);
  await db.insert(titles).values(ids.map((tmdbId): typeof titles.$inferInsert => ({
    mediaType: "movie", tmdbId, state: "pending", checkedAt,
  })));
}

const fetchedIds = () => fetchCatalog.mock.calls.map(([input]) => idOf(input));

beforeAll(async () => {
  getDb.mockReturnValue(db);
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  vi.stubGlobal("fetch", fetchCatalog);
  await migrate(db, { migrationsFolder: "drizzle" });
  owner = await createSignedInAccount(POST, origin, db);
  other = await createSignedInAccount(POST, origin, db);
});

beforeEach(async () => {
  await pg.exec("TRUNCATE entries, titles CASCADE");
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  requestHeaders = new Headers({ cookie: owner.cookie });
  schedule.mockClear();
  fetchCatalog.mockReset().mockImplementation(async (input) => reply(idOf(input)));
});

afterEach(() => vi.useRealTimers());

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

const emptyAiring = {
  lastAiredEpisodeSeason: null, lastAiredEpisodeNumber: null, lastAiredEpisodeAirDate: null,
  nextEpisodeSeason: null, nextEpisodeNumber: null, nextEpisodeAirDate: null, airingStatus: null, inProduction: null,
};

test.each(["add", "missing-title fill", "refresh"] as const)("L1 %s stores airing metadata and the season summary on TV titles only", async (path) => {
  const tv = { mediaType: "tv", tmdbId: 1, status: "watchlist" } as const;
  const film = { ...tv, mediaType: "movie" } as const;
  const current = dates(0).toISOString().slice(0, 10);
  const future = dates(-1).toISOString().slice(0, 10);
  const seasons = [
    { season_number: 0, air_date: current, episode_count: 5 },
    { season_number: 2, air_date: current, episode_count: 3 },
    { season_number: 3, air_date: future, episode_count: 4 },
    { season_number: 4, episode_count: 5 },
    { season_number: 5, air_date: current, episode_count: 0 },
    { season_number: 1, air_date: "2025-01-01", episode_count: 6 },
  ];
  fetchCatalog.mockImplementation(async (input) => new URL(String(input)).pathname === "/3/tv/1"
    ? Response.json({
      id: 1, original_name: "Fixture show", original_language: "en",
      genres: [], origin_country: [], seasons,
      last_episode_to_air: { season_number: 2, episode_number: 3, air_date: current },
      next_episode_to_air: { season_number: 3, episode_number: 1, air_date: future },
      status: "Returning Series", in_production: true,
      translations: { translations: [] }, alternative_titles: { results: [] },
    })
    : reply(1));

  if (path === "add") {
    await db.insert(titles).values({ ...saved(1, "Old show", 0), mediaType: "tv", medium: "TV" });
    expect(await addEntry(tv)).toMatchObject({ ok: true });
    expect(await addEntry(film)).toMatchObject({ ok: true });
  } else {
    const [entry] = await db.insert(entries).values([tv, film].map((row) => ({ ...row, userId: owner.id }))).returning();
    if (path === "missing-title fill") {
      await getEntry(entry.id);
      await listLibrary(view, schedule);
    } else {
      await db.insert(titles).values([
        saved(1, "Old film", 31),
        { ...saved(1, "Old show", 31), mediaType: "tv", medium: "TV" },
      ]);
      expect(await sweepTitles()).toMatchObject({ refreshed: 2, failed: 0 });
    }
  }

  const calls = fetchCatalog.mock.calls.map(([input]) => new URL(String(input)));
  expect(calls.map(({ pathname }) => pathname).sort()).toEqual(["/3/movie/1", "/3/tv/1"]);
  expect(calls.every(({ searchParams }) => searchParams.get("append_to_response") === "translations,alternative_titles"))
    .toBe(true);
  expect(await db.select().from(titles).orderBy(titles.mediaType)).toMatchObject([
    { mediaType: "movie", lastAiredSeason: null, seasonCount: null, ...emptyAiring },
    {
      mediaType: "tv", lastAiredSeason: 2, seasonCount: 5,
      lastAiredEpisodeSeason: 2, lastAiredEpisodeNumber: 3, lastAiredEpisodeAirDate: current,
      nextEpisodeSeason: 3, nextEpisodeNumber: 1, nextEpisodeAirDate: future,
      airingStatus: "Returning Series", inProduction: true,
    },
  ]);
});

test("L1 title refresh clears a no-longer-scheduled episode and clears airing metadata on a 404", async () => {
  const tv = { mediaType: "tv", tmdbId: 1, status: "watchlist" } as const;
  fetchCatalog.mockResolvedValueOnce(Response.json({
    id: 1, original_name: "Fixture show", original_language: "en", genres: [], origin_country: [],
    translations: { translations: [] }, alternative_titles: { results: [] },
    last_episode_to_air: { season_number: 2, episode_number: 3, air_date: "2025-01-01" },
    next_episode_to_air: { season_number: 3, episode_number: 1, air_date: "2026-12-20" },
    status: "Returning Series", in_production: true,
  }));
  expect(await addEntry(tv)).toMatchObject({ ok: true });
  expect.soft(await stored(1)).toMatchObject({ nextEpisodeSeason: 3 });

  await db.update(titles).set({ refreshedAt: dates(8), checkedAt: dates(8) });
  fetchCatalog.mockResolvedValueOnce(Response.json({
    id: 1, original_name: "Fixture show", original_language: "en", genres: [], origin_country: [],
    translations: { translations: [] }, alternative_titles: { results: [] },
    last_episode_to_air: { season_number: 2, episode_number: 3, air_date: "2025-01-01" },
    next_episode_to_air: null, status: "Ended", in_production: false,
  }));
  expect(await sweepTitles()).toMatchObject({ refreshed: 1 });
  expect.soft(await stored(1)).toMatchObject({
    ...emptyAiring, lastAiredEpisodeSeason: 2, lastAiredEpisodeNumber: 3, lastAiredEpisodeAirDate: "2025-01-01",
    airingStatus: "Ended", inProduction: false,
  });

  await db.update(titles).set({ refreshedAt: dates(8), checkedAt: dates(8) });
  fetchCatalog.mockResolvedValueOnce(new Response(null, { status: 404 }));
  expect(await sweepTitles()).toMatchObject({ gone: 1 });
  expect.soft(await stored(1)).toMatchObject({ state: "gone", ...emptyAiring });
});

test("TV titles are due after 7 days and films after 30, including gone copies", async () => {
  await log([1, 2, 3, 4]);
  await db.insert(entries).values([5, 6, 7, 8].map((tmdbId): typeof entries.$inferInsert => ({
    userId: owner.id, mediaType: "tv", tmdbId, status: "watchlist",
  })));
  await db.insert(titles).values([
    saved(1, "Due film", 30 + 1 / day),
    saved(2, "Current film", 30),
    { mediaType: "movie", tmdbId: 3, state: "gone", checkedAt: dates(30 + 1 / day) },
    { mediaType: "movie", tmdbId: 4, state: "gone", checkedAt: dates(30) },
    { ...saved(5, "Due show", 7 + 1 / day), mediaType: "tv", medium: "TV" },
    { ...saved(6, "Current show", 7), mediaType: "tv", medium: "TV" },
    { mediaType: "tv", tmdbId: 7, state: "gone", checkedAt: dates(7 + 1 / day) },
    { mediaType: "tv", tmdbId: 8, state: "gone", checkedAt: dates(7) },
  ]);
  fetchCatalog.mockResolvedValue(new Response(null, { status: 404 }));

  await sweepTitles();

  expect(fetchedIds().sort((a, b) => a - b)).toEqual([1, 3, 5, 7]);
});

test("AC13 schedules a batch and its follow-up after the reply, in oldest-check order, across owners and with unused titles deleted", async () => {
  await log([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  await log([23], other.id);
  await db.insert(titles).values([
    saved(10, "Old film", 31, 45),
    { mediaType: "movie", tmdbId: 11, state: "pending" },
    { mediaType: "movie", tmdbId: 12, state: "gone", checkedAt: dates(39) },
    { mediaType: "movie", tmdbId: 13, state: "pending", checkedAt: dates(35) },
    ...[14, 15, 16, 17].map((id) => saved(id, `Old ${id}`, 31, 51 - id)),
    saved(18, "Recent title", 29),
    saved(19, "Old title checked recently", 31, 0),
    { mediaType: "movie", tmdbId: 20, state: "gone", checkedAt: dates(29) },
    saved(22, "Unused title", 52),
    saved(23, "Other owner's title", 47),
  ]);
  const stamp = new Date();

  const first = await listLibrary(view, schedule);
  expect(first.items.find(({ tmdbId }) => tmdbId === 10)?.title?.name).toBe("Old film");
  expect(first.items.find(({ tmdbId }) => tmdbId === 11)?.title).toBeNull();
  expect(first.items.find(({ tmdbId }) => tmdbId === 12)?.title).toBeNull();
  expect(fetchCatalog).not.toHaveBeenCalled();
  expect(await stored(22)).toMatchObject({ name: "Unused title" });
  expect(schedule).toHaveBeenCalledOnce();

  await task();
  expect(fetchCatalog.mock.calls.map(([input]) => idOf(input))).toEqual([11, 13, 23, 10, 12, 14, 15, 16, 17]);
  expect(await stored(22)).toBeUndefined();
  expect(await stored(10)).toMatchObject({ name: "Catalog 10", checkedAt: stamp, refreshedAt: stamp });
  const second = await listLibrary(view, schedule);
  expect(second.items.find(({ tmdbId }) => tmdbId === 12)?.title?.name).toBe("Catalog 12");
});

test("AC13 keeps old data after a 429, leases the failure, and retries it behind older checks", async () => {
  await log([1, 2]);
  const first = saved(1, "Keep me", 40);
  await db.insert(titles).values([first, saved(2, "Second", 39)]);
  fetchCatalog.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "1" } }));
  const stamp = new Date();

  await listLibrary(view, schedule);
  await task();
  expect(await stored(1)).toMatchObject({ ...first, checkedAt: stamp });
  expect(await listLibrary(view, schedule)).toMatchObject({ items: expect.arrayContaining([
    expect.objectContaining({ tmdbId: 1, title: expect.objectContaining({ name: "Keep me" }) }),
  ]) });
  await vi.advanceTimersByTimeAsync(1500);
  await task(1);
  expect(fetchCatalog.mock.calls.map(([input]) => idOf(input))).toEqual([1, 2]);

  await log([3]);
  await db.insert(titles).values(saved(3, "An older check", 35));
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  await listLibrary(view, schedule);
  await task(2);
  expect(fetchCatalog.mock.calls.map(([input]) => idOf(input))).toEqual([1, 2, 3, 1]);
  expect(await stored(1)).toMatchObject({ name: "Catalog 1" });
});

test("AC13 overlapping runs claim different batches while the first batch is waiting on TMDB", async () => {
  const ids = Array.from({ length: 16 }, (_, index) => index + 1);
  await log(ids);
  await db.insert(titles).values(ids.map((id) => saved(id, `Old ${id}`, 60 - id)));
  await listLibrary(view, schedule);
  await listLibrary(view, schedule);
  expect(schedule).toHaveBeenCalledTimes(2);

  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  fetchCatalog.mockImplementation(async (input) => {
    const id = idOf(input);
    if (id === 8) {
      started.resolve();
      await release.promise;
    }
    return reply(id);
  });

  const first = task();
  try {
    await started.promise;
    await task(1);
    expect(fetchCatalog.mock.calls.map(([input]) => idOf(input))).toEqual(ids);
    expect(await stored(8)).toMatchObject({ name: "Old 8" });
    expect(await stored(16)).toMatchObject({ name: "Catalog 16" });
  } finally {
    release.resolve();
    await first;
  }
  expect(await stored(8)).toMatchObject({ name: "Catalog 8" });
});

test("AC13 fills a lookup left over from the display budget after the reply without a second view", async () => {
  const ids = Array.from({ length: 9 }, (_, index) => index + 1);
  await log(ids);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const attempted = new Set<number>();
  fetchCatalog.mockImplementation(async (input) => {
    const id = idOf(input);
    attempted.add(id);
    started.resolve();
    await release.promise;
    return reply(id);
  });

  const listing = listLibrary(view, schedule);
  await started.promise;
  await vi.advanceTimersByTimeAsync(2500);
  expect((await listing).items.every(({ title }) => title === null)).toBe(true);
  expect(fetchCatalog).toHaveBeenCalledTimes(8);
  const untried = ids.find((id) => !attempted.has(id))!;
  const tried = [...attempted][0];
  expect(await stored(untried)).toMatchObject({ state: "pending", checkedAt: null });
  expect(await stored(tried)).toMatchObject({ state: "pending", checkedAt: null });

  release.resolve();
  await task();
  expect(fetchCatalog).toHaveBeenCalledTimes(17);
  expect(fetchedIds().slice(8).sort((a, b) => a - b)).toEqual(ids);
  expect(await stored(untried)).toMatchObject({ state: "ok", name: `Catalog ${untried}` });
  expect(await stored(tried)).toMatchObject({ state: "ok", name: `Catalog ${tried}` });
});

test("AC13 fills all 30 pending titles after one view", async () => {
  const ids = Array.from({ length: 30 }, (_, i) => i + 1);
  await seedPending(ids);

  const listing = await listLibrary(view, schedule);
  expect(listing.items.every(({ title }) => title === null)).toBe(true);
  expect(schedule).toHaveBeenCalledOnce();
  expect(fetchCatalog).not.toHaveBeenCalled();

  const complete = vi.fn();
  const refreshing = task().then(complete);
  await vi.waitFor(() => expect(complete).toHaveBeenCalledOnce(), { timeout: 3000 });
  await refreshing;
  expect(fetchedIds()).toEqual(ids);
  expect(await db.select().from(titles).orderBy(titles.tmdbId)).toMatchObject(
    ids.map((tmdbId) => ({ tmdbId, state: "ok" })),
  );
});

test("AC13 claims the viewer's pending titles before older pending titles of another owner", async () => {
  const others = Array.from({ length: 8 }, (_, i) => i + 1);
  await seedPending(others, other.id);
  await seedPending([9, 10], owner.id, dates(1));

  await listLibrary(view, schedule);
  await task();
  expect(fetchedIds()).toEqual([9, 10, ...others]);
});

test("AC13 aborts the refresh at 45 seconds and leaves the remaining titles pending", async () => {
  const ids = Array.from({ length: 24 }, (_, i) => i + 1);
  await seedPending(ids);
  await listLibrary(view, schedule);

  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
  const started = Date.now();
  const signals: AbortSignal[] = [];
  fetchCatalog.mockImplementation(async (input, init) => {
    const id = idOf(input);
    if (id === 9) vi.setSystemTime(started + 44_999);
    if (id === 10) {
      vi.setSystemTime(started + 45_000);
      controller.abort();
    }
    if (id > 8) signals.push(init!.signal!);
    return id <= 8 ? reply(id) : new Response(null, { status: 503 });
  });

  try {
    await task();
    expect(timeout).toHaveBeenCalledExactlyOnceWith(45_000);
    expect(fetchedIds()).toEqual(ids.slice(0, 10));
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    expect(await db.select().from(titles).orderBy(titles.tmdbId)).toMatchObject([
      ...ids.slice(0, 8).map((tmdbId) => ({ tmdbId, state: "ok" })),
      ...ids.slice(8, 16).map((tmdbId) => ({ tmdbId, state: "pending", checkedAt: expect.any(Date) })),
      ...ids.slice(16).map((tmdbId) => ({ tmdbId, state: "pending", checkedAt: null })),
    ]);
  } finally {
    timeout.mockRestore();
  }
});

test("AC13 refreshes exactly one batch when the viewer has no pending titles", async () => {
  const others = Array.from({ length: 16 }, (_, i) => i + 1);
  await seedPending(others, other.id);
  await log([17]);
  await db.insert(titles).values(saved(17, "Already usable", 0));

  const listing = await listLibrary(view, schedule);
  expect(listing.items).toMatchObject([{ title: { name: "Already usable" } }]);
  expect(fetchCatalog).not.toHaveBeenCalled();
  expect(schedule).toHaveBeenCalledOnce();
  await task();
  expect(fetchedIds()).toEqual(others.slice(0, 8));
  expect(await stored(9)).toMatchObject({ state: "pending", checkedAt: null });
});

test("AC13 tries each pending row once when TMDB is unavailable", async () => {
  const ids = Array.from({ length: 17 }, (_, i) => i + 1);
  await seedPending(ids);
  fetchCatalog.mockImplementation(async () => new Response(null, { status: 503 }));
  await listLibrary(view, schedule);

  await task();
  expect(fetchedIds()).toEqual(ids);
  expect(await db.select().from(titles).orderBy(titles.tmdbId)).toMatchObject(
    ids.map((tmdbId) => ({ tmdbId, state: "pending", checkedAt: expect.any(Date) })),
  );
});

test("AC13 overlapping library refreshes fill all the viewer's pending titles once", async () => {
  const ids = Array.from({ length: 20 }, (_, i) => i + 1);
  await seedPending(ids);
  await listLibrary(view, schedule);
  await listLibrary(view, schedule);

  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  fetchCatalog.mockImplementation(async (input) => {
    const id = idOf(input);
    if (id === 8) {
      started.resolve();
      await release.promise;
    }
    return reply(id);
  });

  const first = task();
  try {
    await started.promise;
    await task(1);
  } finally {
    release.resolve();
    await first;
  }
  expect(fetchedIds()).toEqual(ids);
  expect(await db.select().from(titles).orderBy(titles.tmdbId)).toMatchObject(
    ids.map((tmdbId) => ({ tmdbId, state: "ok" })),
  );
});

test("AC2 overlapping cold views share the first fill and both see its titles", async () => {
  const ids = [1, 2, 3];
  await log(ids);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  fetchCatalog.mockImplementation(async (input) => {
    started.resolve();
    await release.promise;
    return reply(idOf(input));
  });

  const first = listLibrary(view, schedule);
  await started.promise;
  const select = vi.spyOn(db, "select");
  const second = listLibrary(view, schedule);
  try {
    await vi.waitFor(() => expect(select).toHaveBeenCalled());
  } finally {
    release.resolve();
    select.mockRestore();
  }
  const [firstView, secondView] = await Promise.all([first, second]);
  expect(fetchedIds().sort((a, b) => a - b)).toEqual(ids);
  expect(secondView).toEqual(firstView);
  expect(firstView.items.map(({ title }) => title?.name)).toEqual(ids.map((id) => `Catalog ${id}`));
});

test("AC13 a TMDB 404 clears the stored copy and the entry becomes unavailable", async () => {
  const [entry] = await log([1]);
  await db.insert(titles).values(saved(1, "Old title", 40));
  fetchCatalog.mockResolvedValueOnce(new Response(null, { status: 404 }));
  const stamp = new Date();

  await listLibrary(view, schedule);
  await task();
  expect(await stored(1)).toMatchObject({
    state: "gone", checkedAt: stamp, refreshedAt: null, name: null, sortName: null,
    medium: null, year: null, isRomaji: null, posterPath: null,
  });
  expect(await getEntry(entry.id)).toMatchObject({ title: null });
});

test("AC13 an add during refresh wins even when the JS clock gives both writes the same timestamp", async () => {
  await log([1]);
  await db.insert(titles).values(saved(1, "Old title", 40));
  await listLibrary(view, schedule);
  expect(schedule).toHaveBeenCalledOnce();

  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  fetchCatalog.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return reply(1, "Late refresh");
  });
  const refreshing = task();
  try {
    await started.promise;
    requestHeaders = new Headers({ cookie: other.cookie });
    fetchCatalog.mockResolvedValueOnce(reply(1, "Fresh add"));
    expect(await addEntry({ mediaType: "movie", tmdbId: 1, status: "watchlist" })).toMatchObject({ ok: true });
  } finally {
    release.resolve();
    await refreshing;
  }
  expect(await stored(1)).toMatchObject({ name: "Fresh add" });
  expect(await listLibrary(view, schedule)).toMatchObject({ items: [{ title: { name: "Fresh add" } }] });
});

test("AC13 hides expired copies from title reads, A–Z order and medium filters at the 150-day cutoff", async () => {
  const [expired, boundary] = await log([1, 2]);
  await db.insert(titles).values([
    { ...saved(1, "A expired", 150), refreshedAt: new Date(Date.now() - 150 * day - 1) },
    saved(2, "Z still usable", 150),
  ]);

  expect(await listLibrary(view, schedule)).toMatchObject({
    items: [{ id: boundary.id, title: { name: "Z still usable" } }, { id: expired.id, title: null }],
  });
  expect(await getEntry(expired.id)).toMatchObject({ title: null });
  const film = { ...view, medium: "film" } as const;
  expect(await listLibrary(film, schedule)).toMatchObject({ total: 1, items: [{ id: boundary.id }] });
  expect(await entryPage(film, expired.id)).toEqual({ hidden: true, page: 1 });
  expect(await entryPage(film, boundary.id)).toEqual({ hidden: false, page: 1 });
  expect(fetchCatalog).not.toHaveBeenCalled();
  expect(await stored(1)).toMatchObject({ name: "A expired" });
});

test("AC13 logs a fixed message when the scheduled refresh fails unexpectedly", async () => {
  const logError = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await listLibrary(view, schedule);
    getDb.mockImplementationOnce(() => { throw new Error("private database fixture"); });
    await task();
    expect(logError.mock.calls).toEqual([["Could not refresh library titles"]]);
    expect(fetchCatalog).not.toHaveBeenCalled();
  } finally {
    logError.mockRestore();
  }
});
