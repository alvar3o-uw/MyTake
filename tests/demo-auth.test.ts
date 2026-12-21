import { tasks } from "./helpers/after";
import { createHmac, randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { saveEntryFieldAction } from "../app/actions/entries";
import { GET, POST } from "../app/api/auth/[...all]/route";
import { GET as search } from "../app/api/search/route";
import fixture from "../fixtures/demo-library.json";
import { saveEntryField, UnauthorizedError, verifySession } from "../lib/dal";
import { account, entries, episodeTicks, session, seasonRatings, user } from "../lib/db/schema";
import { readSession } from "../lib/session";
import { proxy } from "../proxy";
import { createSignedInAccount } from "./helpers/session";

const { checkBotId, getDb, sendMail } = vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "production");
  return { checkBotId: vi.fn(), getDb: vi.fn(), sendMail: vi.fn() };
});

vi.mock("botid/server", () => ({ checkBotId }));
vi.mock("server-only", () => ({}));
vi.mock("react/jsx-dev-runtime", async () => {
  const { jsx, Fragment } = await import("react/jsx-runtime");
  return { jsxDEV: jsx, Fragment };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(),
  redirect: (path: string) => { throw new Error(`Redirect to ${path}`); },
}));
vi.mock("../lib/db", () => ({ getDb }));
vi.mock("@/lib/dal", () => import("../lib/dal"));
vi.mock("@/lib/library-query", () => import("../lib/library-query"));
vi.mock("../app/library/library-screen", () => ({ LibraryScreen: () => null }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const origin = "https://mytake.example.test";
const secret = randomBytes(32).toString("hex");
const start = Date.parse("2026-12-17T12:00:00Z");
const hour = 3_600_000;
const deadline = new Date(start + 24 * hour);
const pg = new PGlite();
const logQuery = vi.fn<(query: string, params: unknown[]) => void>();
const db = drizzle(pg, { logger: { logQuery } });
let requestHeaders: Headers;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "drizzle" });
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", secret);
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "fixture password");
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "fixture token");
});

beforeEach(async () => {
  await pg.exec('TRUNCATE "user", rate_limit CASCADE');
  await pg.exec("DO $$ BEGIN IF to_regclass('demo_admission') IS NOT NULL THEN TRUNCATE demo_admission; END IF; END $$");
  vi.stubEnv("DEMO_ENABLED", "true");
  vi.stubEnv("VERCEL", "1");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  requestHeaders = new Headers();
  getDb.mockClear().mockReturnValue(db);
  logQuery.mockClear();
  checkBotId.mockReset().mockResolvedValue({ isBot: false });
  sendMail.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

function demoRequest(headers?: Record<string, string>) {
  return new Request(`${origin}/api/auth/demo`, {
    method: "POST",
    headers: { origin, "x-vercel-forwarded-for": "192.0.2.21", "x-forwarded-for": "192.0.2.22", ...headers },
  });
}

function currentSession(cookie: string) {
  return GET(new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }));
}

async function startedDemo(headers?: Record<string, string>) {
  const response = await POST(demoRequest(headers));
  expect(response.status).toBe(200);
  const setCookie = response.headers.getSetCookie().find((value) => value.startsWith("__Secure-better-auth.session_token="));
  if (!setCookie) throw new Error("Demo response did not set its session cookie");
  return { response, cookie: setCookie.split(";", 1)[0], setCookie };
}

async function rowCounts() {
  const { rows } = await pg.query(`SELECT
    (SELECT count(*)::int FROM "user") AS users,
    (SELECT count(*)::int FROM session) AS sessions,
    (SELECT count(*)::int FROM entries) AS entries,
    (SELECT count(*)::int FROM episode_ticks) AS ticks,
    (SELECT count(*)::int FROM season_ratings) AS seasons,
    (SELECT count(*)::int FROM demo_admission) AS admissions`);
  return rows[0];
}

test("AC1 starts a private demo with the complete fixture, a capped cookie and no mail or TMDB", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected outbound request"));
  const { response, cookie, setCookie } = await startedDemo();
  await expect(response.json()).resolves.toEqual({ redirectTo: "/library" });
  expect(setCookie).toMatch(/; Max-Age=86400(?:;|$)/i);
  expect(setCookie).toMatch(/; HttpOnly(?:;|$)/i);
  const [demo] = await db.select().from(user);
  expect(demo).toMatchObject({ demoExpiresAt: deadline, email: `demo-${demo.id}@demo.invalid`, emailVerified: true });
  expect(await db.select().from(account)).toEqual([]);
  await expect(db.select().from(session)).resolves.toMatchObject([{ userId: demo.id, expiresAt: deadline }]);
  const stored = await db.select().from(entries);
  const ticks = await db.select().from(episodeTicks);
  const ratings = await db.select().from(seasonRatings);
  expect(stored).toHaveLength(fixture.entries.length);
  for (const item of fixture.entries) {
    const { mediaType, tmdbId, status, rating, take, sweepNewSeason, favouriteEpisode, favouriteSeason } = item;
    const row = stored.find((entry) => entry.mediaType === mediaType && entry.tmdbId === tmdbId);
    const observedAt = new Date("2026-12-17T17:36:28Z");
    expect(row).toMatchObject({
      userId: demo.id, status, rating, take, sweepNewSeason,
      favouriteEpisodeTmdbId: favouriteEpisode?.tmdbEpisodeId ?? null,
      favouriteEpisodeSeason: favouriteEpisode?.seasonNumber ?? null,
      favouriteEpisodeNumber: favouriteEpisode?.episodeNumber ?? null,
      favouriteEpisodeVerifiedAt: favouriteEpisode ? observedAt : null,
      favouriteEpisodeObservedAt: favouriteEpisode ? observedAt : null,
      favouriteSeasonTmdbId: favouriteSeason?.tmdbSeasonId ?? null,
      favouriteSeasonNumber: favouriteSeason?.seasonNumber ?? null,
      favouriteSeasonVerifiedAt: favouriteSeason ? observedAt : null,
      favouriteSeasonObservedAt: favouriteSeason ? observedAt : null,
    });
    const entryTicks = ticks.filter(({ entryId }) => entryId === row?.id);
    const entryRatings = ratings.filter(({ entryId }) => entryId === row?.id);
    expect(entryTicks).toHaveLength(item.ticks.length);
    expect(entryRatings).toHaveLength(item.seasonRatings.length);
    expect(entryTicks).toEqual(expect.arrayContaining(item.ticks.map((tick) =>
      expect.objectContaining({ ...tick, userId: demo.id, verifiedAt: observedAt }))));
    expect(entryRatings).toEqual(expect.arrayContaining(item.seasonRatings.map((season) =>
      expect.objectContaining({ ...season, userId: demo.id, verifiedAt: observedAt }))));
  }
  const ledger = await pg.query("SELECT ip_digest FROM demo_admission");
  expect(ledger.rows).toEqual([{ ip_digest: createHmac("sha256", secret).update("192.0.2.21").digest("hex") }]);
  const repeated = await POST(demoRequest({ cookie }));
  await expect(repeated.json()).resolves.toEqual({ redirectTo: "/library" });
  expect(repeated.headers.getSetCookie()).toEqual([]);
  expect(await rowCounts()).toMatchObject({ users: 1, sessions: 1, admissions: 1 });
  expect(tasks).toHaveLength(0);
  expect(sendMail).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test.each(["bot", "cross-origin", "missing origin"])("AC2 rejects %s before accessing the database", async (kind) => {
  const request = demoRequest();
  if (kind === "bot") checkBotId.mockResolvedValue({ isBot: true });
  if (kind === "cross-origin") request.headers.set("origin", "https://other.example.test");
  if (kind === "missing origin") request.headers.delete("origin");
  expect((await POST(request)).status).toBe(403);
  expect(checkBotId).toHaveBeenCalledTimes(kind === "bot" ? 1 : 0);
  expect(getDb).not.toHaveBeenCalled();
  expect(logQuery).not.toHaveBeenCalled();
});

test("AC3 parallel starts fill the last live slot and leave expired users alone", async () => {
  await pg.query(`INSERT INTO "user" (id, name, email, demo_expires_at)
    SELECT 'fixture-' || n, 'Fixture', n || '@demo.invalid', case when n = 30 then $1::timestamp else $2::timestamp end
    FROM generate_series(1, 30) AS n`, [new Date(start).toISOString(), deadline.toISOString()]);
  const results = await Promise.all([POST(demoRequest()), POST(demoRequest())]);
  expect(results.map(({ status }) => status).sort()).toEqual([200, 503]);
  await expect(results.find(({ status }) => status === 503)!.json())
    .resolves.toEqual({ message: "Demo is busy, try again later" });
  expect(await rowCounts()).toMatchObject({ users: 31, sessions: 1, admissions: 1 });
  expect(logQuery.mock.calls.filter(([sql]) => sql.includes("pg_advisory_xact_lock"))).toHaveLength(2);
});

test("AC4 parallel starts enforce the per-IP rolling window using the Vercel address", async () => {
  const results = await Promise.all(Array.from({ length: 4 }, (_, i) =>
    POST(demoRequest({ "x-forwarded-for": `192.0.2.${100 + i}` }))));
  expect(results.map(({ status }) => status).sort()).toEqual([200, 200, 200, 429]);
  expect(results.find(({ status }) => status === 429)!.headers.get("Retry-After")).toBe("3600");
  expect(await rowCounts()).toMatchObject({ users: 3, sessions: 3, admissions: 3 });
  vi.setSystemTime(start + hour - 1);
  expect((await POST(demoRequest())).headers.get("Retry-After")).toBe("1");
  vi.setSystemTime(start + hour);
  await startedDemo();
});

test("AC4 parallel starts enforce the overall cap across IPs, including the non-Vercel fallback", async () => {
  vi.stubEnv("VERCEL", undefined);
  const results = await Promise.all(Array.from({ length: 11 }, (_, i) => {
    const request = demoRequest({ "x-forwarded-for": `192.0.2.${100 + i}` });
    request.headers.delete("x-vercel-forwarded-for");
    return POST(request);
  }));
  expect(results.map(({ status }) => status).sort()).toEqual([...Array(10).fill(200), 429]);
  expect(results.find(({ status }) => status === 429)!.headers.get("Retry-After")).toBe("3600");
  expect(await rowCounts()).toMatchObject({ users: 10, sessions: 10, admissions: 10 });
});

test("AC5 rolls back a failure after entries and ticks were inserted", async () => {
  await pg.exec("ALTER TABLE season_ratings ADD CONSTRAINT reject_demo_seed CHECK (false) NOT VALID");
  try {
    const response = await POST(demoRequest());
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ message: "Couldn't start the demo, try again" });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(logQuery.mock.calls.map(([sql]) => sql)).toEqual(expect.arrayContaining([
      expect.stringMatching(/^insert into "entries"/), expect.stringMatching(/^insert into "episode_ticks"/),
    ]));
    expect(await rowCounts()).toEqual({ users: 0, sessions: 0, entries: 0, ticks: 0, seasons: 0, admissions: 0 });
  } finally {
    await pg.exec("ALTER TABLE season_ratings DROP CONSTRAINT reject_demo_seed");
  }
  await startedDemo();
});

test("AC6 live demo reads perform no session updates and the saved cookie stops working at the cutoff", async () => {
  const { cookie } = await startedDemo();
  requestHeaders = new Headers({ cookie });
  const [entry] = await db.select().from(entries);
  logQuery.mockClear();
  vi.setSystemTime(deadline.getTime() - 1);
  for (let i = 0; i < 2; i++) {
    const response = await currentSession(cookie);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ session: { expiresAt: deadline.toISOString() } });
    expect(response.headers.getSetCookie()).toEqual([]);
    await expect(readSession({ headers: requestHeaders })).resolves.toMatchObject({ session: { expiresAt: deadline } });
  }
  expect(logQuery.mock.calls.some(([sql]) => /^update "session"/.test(sql))).toBe(false);

  vi.setSystemTime(deadline);
  const expired = await currentSession(cookie);
  expect(expired.status).toBe(200);
  await expect(expired.json()).resolves.toBeNull();
  await expect(readSession({ headers: requestHeaders })).resolves.toBeNull();
  await expect(verifySession()).rejects.toThrow("Redirect to /sign-in");
  await expect(saveEntryField(entry.id, "take", "Late change")).rejects.toBeInstanceOf(UnauthorizedError);
  await expect(saveEntryFieldAction(entry.id, "take", "Late change")).rejects.toThrow("Unauthorized");
  expect(await db.select().from(entries)).toContainEqual(entry);
  expect((await search(new Request(`${origin}/api/search?q=sample`, { headers: requestHeaders }))).status).toBe(401);
});

test("AC6 real sessions still refresh and starting a demo preserves a signed-in account", async () => {
  const real = await createSignedInAccount(POST, origin, db);
  const repeated = await POST(demoRequest({ cookie: real.cookie }));
  expect(repeated.status).toBe(200);
  await expect(repeated.json()).resolves.toEqual({ redirectTo: "/library" });
  expect(repeated.headers.getSetCookie()).toEqual([]);
  expect(await rowCounts()).toMatchObject({ users: 1, sessions: 1, admissions: 0 });

  vi.setSystemTime(start + 2 * 24 * hour);
  logQuery.mockClear();
  const refreshed = await currentSession(real.cookie);
  expect(refreshed.status).toBe(200);
  await expect(refreshed.json()).resolves.toMatchObject({ user: { id: real.id } });
  expect(refreshed.headers.getSetCookie()).toHaveLength(1);
  expect(logQuery.mock.calls.some(([sql]) => /^update "session"/.test(sql))).toBe(true);
});

test("AC17 turning the demo off blocks starts before BotID or DB and hides live demo sessions", async () => {
  const { cookie } = await startedDemo();
  vi.stubEnv("DEMO_ENABLED", undefined);
  checkBotId.mockClear();
  getDb.mockClear();
  logQuery.mockClear();
  expect((await POST(demoRequest())).status).toBe(404);
  expect(checkBotId).not.toHaveBeenCalled();
  expect(getDb).not.toHaveBeenCalled();
  expect(logQuery).not.toHaveBeenCalled();

  const paused = await currentSession(cookie);
  expect(paused.status).toBe(200);
  await expect(paused.json()).resolves.toBeNull();
  await expect(readSession({ headers: new Headers({ cookie }) })).resolves.toBeNull();
  expect(await rowCounts()).toMatchObject({ users: 1, sessions: 1, admissions: 1 });
});

test("AC1 a deferred database failure at commit leaves no cookie or admission", async () => {
  await pg.exec(`
    CREATE FUNCTION reject_demo_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Demo commit failed'; END;
    $$;
    CREATE CONSTRAINT TRIGGER reject_demo_commit AFTER INSERT ON session
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_demo_commit();
  `);
  try {
    const response = await POST(demoRequest());
    expect(response.status).toBe(500);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await rowCounts()).toEqual({ users: 0, sessions: 0, entries: 0, ticks: 0, seasons: 0, admissions: 0 });
  } finally {
    await pg.exec("DROP TRIGGER reject_demo_commit ON session; DROP FUNCTION reject_demo_commit()");
  }
});

test("AC6 the library page redirects with an expired demo cookie", async () => {
  const { cookie } = await startedDemo();
  requestHeaders = new Headers({ cookie });
  vi.setSystemTime(deadline);
  vi.spyOn(await import("next/server"), "connection").mockResolvedValue(undefined);
  const { default: LibraryPage } = await import("../app/library/page");
  const onError = vi.fn();
  const stream = await renderToReadableStream(
    createElement(LibraryPage, { searchParams: Promise.resolve({}) }), { onError },
  );
  await stream.allReady;
  expect(onError).toHaveBeenCalledWith(new Error("Redirect to /sign-in"), expect.anything());
});

test("AC6 the proxy lets a show action answer for an expired demo cookie", async () => {
  const { cookie } = await startedDemo();
  const [entry] = await db.select().from(entries);
  vi.setSystemTime(deadline);
  const show = `${origin}/shows/${entry.id}`;
  const headers = { cookie };
  const page = await proxy(new NextRequest(show, { headers }));
  expect(page.headers.get("location")).toBe(`${origin}/sign-in`);
  const action = await proxy(new NextRequest(show, { method: "POST", headers }));
  expect(action.headers.get("x-middleware-next")).toBe("1");
});

test.each([
  ["crosses the deadline", () => vi.setSystemTime(deadline)],
  ["is in flight when the demo is paused", () => vi.stubEnv("DEMO_ENABLED", undefined)],
] as const)("AC6 a server action that %s cannot commit its edit", async (_description, stopDemo) => {
  const { cookie } = await startedDemo();
  requestHeaders = new Headers({ cookie });
  const [entry] = await db.select().from(entries);
  vi.setSystemTime(deadline.getTime() - 1);
  logQuery.mockImplementation((query) => {
    if (query.startsWith('update "entries"')) stopDemo();
  });
  try {
    await expect(saveEntryFieldAction(entry.id, "take", "Late change")).rejects.toThrow("Unauthorized");
    expect((await db.select().from(entries)).find(({ id }) => id === entry.id)?.take).toBe(entry.take);
  } finally {
    logQuery.mockImplementation(() => {});
  }
});
