import { after, drainAfter } from "./helpers/after";
import { createSignedInAccount } from "./helpers/session";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, expectTypeOf, test, vi } from "vitest";
import { GET as sessionRoute, POST } from "../app/api/auth/[...all]/route";
import { GET as searchRoute } from "../app/api/search/route";
import { GET as titlesRoute } from "../app/api/cron/titles/route";
import fixture from "../fixtures/demo-library.json";
import * as dal from "../lib/dal";
import { account, demoAdmission, entries, episodeTicks, searchRateLimit, seasonRatings, session, titles, user, verification } from "../lib/db/schema";
import { admitDemo, reserveDemoSearch, sweepDemos } from "../lib/demo";
import { parseLibraryQuery } from "../lib/library-query";
import { checkTitle, searchTitles } from "../lib/tmdb";

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("botid/server", () => ({ checkBotId: async () => ({ isBot: false }) }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock("next/cache", () => ({ cacheLife: vi.fn(), cacheTag: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("../lib/tmdb", { spy: true });

const pg = new PGlite();
const db = drizzle(pg);
const origin = "http://127.0.0.1:3000";
const cronSecret = randomUUID();
const fetchCatalog = vi.fn<typeof fetch>();
const start = Date.parse("2026-12-17T12:00:00Z");
const hour = 3_600_000;
const day = 24 * hour;
let requestHeaders: Headers;

function auth(path: string, body?: object, cookie = "") {
  return POST(new Request(`${origin}/api/auth/${path}`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json", "x-vercel-forwarded-for": "192.0.2.21", "x-forwarded-for": "192.0.2.22" },
    body: body && JSON.stringify(body),
  }));
}

async function demo() {
  const response = await auth("demo");
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie()[0].split(";", 1)[0];
  const active = await sessionRoute(new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }));
  const { user } = await active.json() as { user: { id: string; email: string } };
  return { ...user, cookie };
}

function actAs({ cookie }: { cookie: string }) {
  requestHeaders = new Headers({ cookie });
}

function cron(path: string, secret?: string) {
  const headers = secret ? { authorization: `Bearer ${secret}` } : undefined;
  return new Request(`${origin}/api/cron/${path}`, { headers });
}

beforeAll(async () => {
  for (const [name, value] of Object.entries({
    BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), BETTER_AUTH_TELEMETRY: "false",
    DEMO_ENABLED: "true", VERCEL: "1", CRON_SECRET: cronSecret,
    GMAIL_USER: "mailer@example.test", GMAIL_APP_PASSWORD: "fixture password", TMDB_READ_ACCESS_TOKEN: "fixture token",
  })) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", fetchCatalog);
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(async () => {
  await pg.exec('TRUNCATE "user", rate_limit, demo_admission, demo_search, mail_send, titles, verification CASCADE');
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  sendMail.mockClear();
  vi.mocked(checkTitle).mockClear();
  vi.mocked(searchTitles).mockReset().mockResolvedValue([]);
  fetchCatalog.mockReset().mockImplementation(async (input) => {
    const url = new URL(String(input));
    const [, , , rawId, child, season] = url.pathname.split("/");
    const seasonBody = (number: number) => ({
      id: 500 + number, season_number: number,
      episodes: [1, 2].map(episode => ({
        id: 1000 + 10 * number + episode, name: `Episode ${episode}`, air_date: "2000-01-01",
        season_number: number, episode_number: episode,
      })),
    });
    if (child === "season") return Response.json(seasonBody(Number(season)));
    return Response.json({
      id: Number(rawId), original_title: "Demo film", original_name: "Demo show", original_language: "en",
      genres: [], origin_country: [], translations: { translations: [] }, alternative_titles: { titles: [], results: [] },
      status: "Ended", number_of_seasons: 2, last_episode_to_air: { season_number: 2, episode_number: 2, air_date: "2000-01-01" },
      seasons: [1, 2].map(number => ({ id: 500 + number, season_number: number, episode_count: 2, air_date: "2000-01-01" })),
      ...Object.fromEntries([1, 2].filter(number => url.searchParams.get("append_to_response")?.split(",").includes(`season/${number}`))
        .map(number => [`season/${number}`, seasonBody(number)])),
    });
  });
});

afterEach(() => vi.useRealTimers());
afterAll(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await pg.close();
});

test("AC7 authenticated cron sweeps at most 500 expired demos per run and their rows", async () => {
  const expired = await demo();
  const live = await demo();
  const real = await createSignedInAccount(POST, origin, db);
  await db.update(user).set({ demoExpiresAt: new Date(start - hour) }).where(eq(user.id, expired.id));
  const backlog = Array.from({ length: 500 }, (_, i) => ({
    id: `expired-${i}`, email: `expired-${i}@demo.invalid`, name: "Expired", demoExpiresAt: new Date(start),
  }));
  await db.insert(user).values(backlog);
  // Copy the fixture's child rows onto 40 backlog users, including one in the second batch.
  await pg.exec(`
    CREATE TEMP TABLE populated_backlog AS
      SELECT id FROM "user" WHERE id LIKE 'expired-%' ORDER BY id DESC LIMIT 40;
    INSERT INTO entries (id, user_id, media_type, tmdb_id, status)
      SELECT b.id || ':' || e.id, b.id, e.media_type, e.tmdb_id, e.status
      FROM populated_backlog b CROSS JOIN entries e WHERE e.user_id = '${expired.id}';
    INSERT INTO episode_ticks (id, entry_id, user_id, tmdb_episode_id, season_number, episode_number, verified_at, rating)
      SELECT b.id || ':' || t.id, b.id || ':' || t.entry_id, b.id, t.tmdb_episode_id,
        t.season_number, t.episode_number, t.verified_at, t.rating
      FROM populated_backlog b CROSS JOIN episode_ticks t WHERE t.user_id = '${expired.id}';
    INSERT INTO season_ratings (id, entry_id, user_id, tmdb_season_id, season_number, verified_at, rating)
      SELECT b.id || ':' || r.id, b.id || ':' || r.entry_id, b.id, r.tmdb_season_id,
        r.season_number, r.verified_at, r.rating
      FROM populated_backlog b CROSS JOIN season_ratings r WHERE r.user_id = '${expired.id}';
    DROP TABLE populated_backlog;
  `);
  const fixtureTicks = fixture.entries.reduce((sum, entry) => sum + entry.ticks.length, 0);
  const fixtureRatings = fixture.entries.reduce((sum, entry) => sum + entry.seasonRatings.length, 0);
  expect(await db.$count(episodeTicks)).toBe(42 * fixtureTicks);
  expect(await db.$count(seasonRatings)).toBe(42 * fixtureRatings);
  await db.insert(demoAdmission).values([
    { ipDigest: "old", startedAt: new Date(start - day - 1) },
    { ipDigest: "at cutoff", startedAt: new Date(start - day) },
  ]);
  await db.insert(searchRateLimit).values({ userId: expired.id, operation: "search", count: 1, windowStart: start });
  await db.insert(account).values({ id: "test-credential", accountId: expired.id, providerId: "credential", userId: expired.id });
  await db.insert(verification).values([expired, live, real].map(({ id }) => ({
    id, identifier: id, value: id, expiresAt: new Date(start + hour),
  })));
  const { GET } = await import("../app/api/cron/demos/route");

  expect((await GET(cron("demos"))).status).toBe(401);
  expect(await db.$count(user)).toBe(503);
  async function sweepWithinBudget() {
    const startedAt = performance.now();
    const response = await GET(cron("demos", cronSecret));
    expect(performance.now() - startedAt).toBeLessThan(10_000);
    return response;
  }
  const first = await sweepWithinBudget();
  expect(first.status).toBe(200);
  expect(await first.json()).toEqual({ deleted: 500, pruned: 1 });
  expect(await db.$count(user)).toBe(3);
  expect(await db.$count(user, eq(user.id, expired.id))).toBe(0);
  for (const table of [account, entries, episodeTicks, searchRateLimit, seasonRatings, session]) {
    expect(await db.$count(table, eq(table.userId, expired.id))).toBe(0);
  }
  expect(await db.$count(verification, eq(verification.value, expired.id))).toBe(0);

  expect(await db.$count(episodeTicks)).toBe(2 * fixtureTicks);
  expect(await db.$count(seasonRatings)).toBe(2 * fixtureRatings);
  const second = await sweepWithinBudget();
  expect(await second.json()).toEqual({ deleted: 1, pruned: 0 });
  expect((await db.select({ id: user.id }).from(user)).map(({ id }) => id).sort()).toEqual([real.id, live.id].sort());
  expect(await db.$count(verification)).toBe(2);
  expect(await db.$count(session)).toBe(2);
  expect(await db.$count(entries, eq(entries.userId, live.id))).toBe(fixture.entries.length);
  expect(await db.$count(episodeTicks)).toBe(fixtureTicks);
  expect(await db.$count(seasonRatings)).toBe(fixtureRatings);
  expect(await db.$count(demoAdmission)).toBe(3);
  const { rows } = await pg.query<{ indexdef: string }>(`
    SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('episode_ticks', 'season_ratings')
  `);
  expect(rows.map(({ indexdef }) => indexdef)).toEqual(expect.arrayContaining([
    expect.stringMatching(/ON public\.episode_ticks USING btree \(user_id\)$/),
    expect.stringMatching(/ON public\.season_ratings USING btree \(user_id\)$/),
  ]));
}, 15_000);

test("AC8 auth refuses demo account changes and reserved addresses before queueing work or creating tokens", async () => {
  const active = await demo();
  const password = "sample8!";
  for (const email of [active.email, "new@DEMO.INVALID"]) {
    for (const [path, body] of [
      ["sign-up/email", { name: "Test", password, email }],
      ["request-password-reset", { email }],
      ["sign-in/email", { email, password }],
    ] as const) {
      const response = await auth(path, body);
      expect.soft([403, ...(path === "sign-in/email" ? [] : [200])]).toContain(response.status);
      if (response.status === 200) expect.soft(await response.json()).toMatchObject({ status: true });
      expect.soft(response.headers.getSetCookie()).toEqual([]);
    }
  }
  expect.soft((await auth("change-password", { currentPassword: password, newPassword: "another8!" }, active.cookie)).status).toBe(403);
  expect.soft((await auth("delete-user", { password }, active.cookie)).status).toBe(403);
  expect.soft(after).not.toHaveBeenCalled();
  await drainAfter();
  expect.soft(await db.$count(verification)).toBe(0);
  expect.soft(await db.$count(account)).toBe(0);
  expect.soft(await db.$count(user)).toBe(1);
  expect.soft(sendMail).not.toHaveBeenCalled();
});

async function seedResetToken(userId: string) {
  const token = randomUUID();
  await db.insert(verification).values({
    id: randomUUID(), identifier: createHash("sha256").update(`reset-password:${token}`).digest("base64url"),
    value: userId, expiresAt: new Date(start + hour),
  });
  return token;
}

test("AC9 no demo auth flow schedules or sends mail, including a previously issued reset token", async () => {
  const active = await demo();
  const token = await seedResetToken(active.id);
  const password = "sample8!";
  for (const [path, body] of [
    ["sign-up/email", { email: active.email, password, name: "Test" }],
    ["sign-in/email", { email: active.email, password }],
    ["request-password-reset", { email: active.email }],
    ["reset-password", { token, newPassword: password }],
    ["change-password", { currentPassword: password, newPassword: "another8!" }],
    ["delete-user", { password }],
  ] as const) {
    const response = await auth(path, body, active.cookie);
    if (path === "reset-password") expect.soft(response.status).toBe(403);
    expect.soft(after, path).not.toHaveBeenCalled();
    await drainAfter();
    expect.soft(sendMail, path).not.toHaveBeenCalled();
    after.mockClear();
    sendMail.mockClear();
  }
  expect(await db.$count(account)).toBe(0);

  // Reach the existing-account mail callback through a non-reserved address.
  const email = "marked-demo@example.test";
  await db.update(user).set({ email }).where(eq(user.id, active.id));
  expect((await auth("sign-up/email", { email, password, name: "Test" })).status).toBe(200);
  expect(after).toHaveBeenCalledTimes(1);
  await drainAfter();
  expect(after).toHaveBeenCalledTimes(1);
  expect(sendMail).not.toHaveBeenCalled();

  const real = await createSignedInAccount(POST, origin, db);
  const newPassword = "another8!";
  const reset = await auth("reset-password", { token: await seedResetToken(real.id), newPassword });
  expect(reset.status).toBe(200);
  expect(await reset.json()).toMatchObject({ status: true });
  expect((await auth("sign-in/email", { email: real.email, password: newPassword })).status).toBe(200);
});

const movie = (tmdbId: number) => ({ mediaType: "movie", status: "watchlist", tmdbId });
const capped = { ok: false, error: "demo-add-limit", message: "The demo includes 30 adds, and you've used them all." };

test("AC10 the lifetime cap survives deletion and concurrent adds and stops before TMDB", async () => {
  actAs(await demo());
  const first = await dal.addEntry(movie(60001));
  if (!first.ok) throw new Error("First add failed");
  expect(await dal.deleteEntry({ id: first.entry.id })).toMatchObject({ ok: true });
  for (let i = 0; i < 28; i++) expect(await dal.addEntry(movie(61000 + i))).toMatchObject({ ok: true });

  const bothLookups = Promise.withResolvers<void>();
  const { checkTitle: actualCheck } = await vi.importActual<typeof import("../lib/tmdb")>("../lib/tmdb");
  let lookups = 0;
  async function concurrentCheck(...args: Parameters<typeof checkTitle>) {
    if (++lookups === 2) bothLookups.resolve();
    await bothLookups.promise;
    return actualCheck(...args);
  }
  vi.mocked(checkTitle).mockImplementationOnce(concurrentCheck).mockImplementationOnce(concurrentCheck);
  const results = await Promise.all([dal.addEntry(movie(62001)), dal.addEntry(movie(62002))]);
  expect.soft(results.filter(result => result.ok)).toHaveLength(1);
  expect.soft(results.filter(result => !result.ok)).toEqual([capped]);
  expect.soft(await db.$count(entries)).toBe(fixture.entries.length + 29);

  vi.mocked(checkTitle).mockClear();
  expect.soft(await dal.addEntry(movie(62003))).toEqual(capped);
  expect.soft(checkTitle).not.toHaveBeenCalled();
  expect.soft(await db.$count(titles)).toBe(30);

  actAs(await createSignedInAccount(POST, origin, db));
  for (let i = 0; i < 31; i++) {
    if (i === 30) vi.setSystemTime(Date.now() + 60_000);
    expect(await dal.addEntry(movie(63000 + i))).toMatchObject({ ok: true });
  }
});

test("failed adds spend the shared demo lookup budget before reaching the catalogue", async () => {
  const first = await demo();
  const second = await demo();
  const real = await createSignedInAccount(POST, origin, db);
  fetchCatalog.mockImplementation(async () => new Response(null, { status: 404 }));
  actAs(first);
  const missing = { ok: false, error: "title-not-found" };
  for (let i = 0; i < 120; i++) expect(await dal.addEntry(movie(80000 + i))).toEqual(missing);
  const limited = {
    ok: false, error: "rate-limited", status: 429, retryAfter: 3600, message: "Too many title lookups, try again later",
  };
  expect.soft(await dal.addEntry(movie(80120))).toEqual(limited);
  actAs(second);
  expect.soft(await dal.addEntry(movie(80121))).toEqual(limited);
  expect.soft(checkTitle).toHaveBeenCalledTimes(120);
  expect.soft(fetchCatalog).toHaveBeenCalledTimes(120);
  expect.soft(await dal.getDemoStatus()).toMatchObject({ addsLeft: 30 });
  expect((await searchRoute(new Request(`${origin}/api/search?q=kite`))).status).toBe(200);

  actAs(real);
  expect(await dal.addEntry(movie(80122))).toEqual(missing);
  vi.setSystemTime(start + hour);
  actAs(first);
  expect(await dal.addEntry(movie(80123))).toEqual(missing);
});

test("demo limits cannot be overridden by callers", () => {
  expectTypeOf(admitDemo).parameters.toEqualTypeOf<[tx: Parameters<typeof admitDemo>[0], ipDigest: string]>();
  expectTypeOf(reserveDemoSearch).parameters.toEqualTypeOf<[]>();
  expectTypeOf(sweepDemos).parameters.toEqualTypeOf<[]>();
  expectTypeOf(dal.addEntry).parameters.toEqualTypeOf<[input: unknown]>();
});

test("AC11 demo search keeps 30/min per user and shares 300/h across demos only", async () => {
  const first = await demo();
  const second = await demo();
  const real = await createSignedInAccount(POST, origin, db);
  function searches(owner: { cookie: string }, count: number) {
    actAs(owner);
    return Promise.all(Array.from({ length: count }, () => searchRoute(new Request(`${origin}/api/search?q=kite`))));
  }
  const allOk = async (owner: { cookie: string }, count: number) => {
    expect((await searches(owner, count)).map(({ status }) => status)).toEqual(Array(count).fill(200));
  };
  await allOk(first, 30);
  const [personal] = await searches(first, 1);
  expect(personal.status).toBe(429);
  expect(personal.headers.get("retry-after")).toBe("60");
  for (let minute = 1; minute <= 8; minute++) {
    vi.setSystemTime(start + minute * 60_000);
    await allOk(minute % 2 ? second : first, 30);
  }
  vi.setSystemTime(start + 9 * 60_000);
  await allOk(second, 29);
  const results = (await Promise.all([searches(first, 1), searches(second, 1)])).flat();
  expect.soft(results.map(({ status }) => status).sort()).toEqual([200, 429]);
  expect.soft(results.find(({ status }) => status === 429)?.headers.get("retry-after")).toBe("3060");
  expect.soft(searchTitles).toHaveBeenCalledTimes(300);
  await allOk(real, 1);
  vi.setSystemTime(start + hour);
  await allOk(first, 1);
});

test("AC12 two demos can edit the same show and see only their own changes", async () => {
  const first = await demo();
  const second = await demo();
  async function edit(owner: typeof first, number: number, rating: string, status: "watching" | "watched") {
    actAs(owner);
    const added = await dal.addEntry({ mediaType: "tv", tmdbId: 71001, status: "watchlist" });
    if (!added.ok) throw new Error("Show add failed");
    const { id } = added.entry;
    const episode = { id, seasonNumber: number, tmdbEpisodeId: 1000 + 10 * number + 1 };
    const season = { id, seasonNumber: number, tmdbSeasonId: 500 + number };
    expect(await dal.setShowStatus(id, "watching")).toMatchObject({ ok: true });
    expect(await dal.saveEntryField(id, "rating", rating)).toMatchObject({ ok: true });
    expect(await dal.saveEntryField(id, "take", `Take ${number}`)).toMatchObject({ ok: true });
    expect(await dal.tickEpisode(episode)).toMatchObject({ ok: true });
    expect(await dal.rateEpisode({ ...episode, rating })).toMatchObject({ ok: true });
    expect(await dal.rateSeason({ ...season, rating })).toMatchObject({ ok: true });
    expect(await dal.setFavouriteEpisode(episode)).toMatchObject({ ok: true });
    expect(await dal.setFavouriteSeason(season)).toMatchObject({ ok: true });
    if (status === "watched") expect(await dal.setShowStatus(id, status)).toMatchObject({ ok: true });
    return id;
  }
  const firstId = await edit(first, 1, "7", "watching");
  const secondId = await edit(second, 2, "9", "watched");
  for (const { owner, id, other, number, rating, status } of [
    { owner: first, id: firstId, other: secondId, number: 1, rating: 70, status: "watching" },
    { owner: second, id: secondId, other: firstId, number: 2, rating: 90, status: "watched" },
  ]) {
    actAs(owner);
    expect(await dal.getShow(other)).toBeNull();
    expect(await dal.saveEntryField(other, "take", "Other user's take")).toEqual({ ok: false, error: "entry-not-found" });
    const show = await dal.getShow(id);
    expect(show?.ticks).toHaveLength(status === "watched" ? 4 : 1);
    expect(show).toMatchObject({
      header: { status, rating, take: `Take ${number}` },
      ticks: expect.arrayContaining([expect.objectContaining({ seasonNumber: number, tmdbEpisodeId: 1000 + 10 * number + 1 })]),
      seasons: expect.arrayContaining([expect.objectContaining({ seasonNumber: number, rating })]),
      ratingsGrid: {
        favouriteEpisode: { tmdbEpisodeId: 1000 + 10 * number + 1 },
        favouriteSeason: { tmdbSeasonId: 500 + number },
      },
    });
    expect(await dal.getShowSeason(id, number)).toMatchObject({
      episodes: [expect.objectContaining({ ticked: true, rating }), expect.objectContaining({ ticked: status === "watched", rating: null })],
    });
  }
});

test("fixture titles refresh with no demo or entry references and still expire after 150 days", async () => {
  const keys = fixture.entries.map(({ mediaType, tmdbId }) => ({ mediaType: mediaType as "tv" | "movie", tmdbId }));
  await db.insert(titles).values(keys.map(key => ({ ...key, state: "pending" as const })));
  const response = await titlesRoute(cron("titles", cronSecret));
  expect(await response.json()).toEqual({ refreshed: keys.length, failed: 0, gone: 0, deleted: 0 });
  expect(await db.$count(user)).toBe(0);
  fetchCatalog.mockClear();
  actAs(await demo());
  const library = await dal.listLibrary(parseLibraryQuery({}));
  await drainAfter();
  expect(library.total).toBe(keys.length);
  expect(library.items.every(item => item.title !== null)).toBe(true);
  expect(fetchCatalog).not.toHaveBeenCalled();

  await db.delete(user);
  vi.setSystemTime(start + 151 * day);
  fetchCatalog.mockResolvedValue(new Response(null, { status: 503 }));
  const overdue = await titlesRoute(cron("titles", cronSecret));
  expect(await overdue.json()).toEqual({ refreshed: 0, failed: keys.length, gone: 0, deleted: keys.length });
  expect(await db.$count(titles)).toBe(0);
}, 15_000);
