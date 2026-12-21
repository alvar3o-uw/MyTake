import { drainAfter } from "./helpers/after";
import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { GET, POST } from "../app/api/auth/[...all]/route";
import * as dal from "../lib/dal";
import { demoSearch, entries, episodeTicks, seasonRatings } from "../lib/db/schema";
import { createSignedInAccount } from "./helpers/session";
import { getShowCatalog } from "../lib/tmdb";

const { sendMail } = vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("TEST", "false");
  return { sendMail: vi.fn<(message: { to: string; subject: string; text: string }) => Promise<void>>() };
});
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));
vi.mock("botid/server", () => ({ checkBotId: async () => ({ isBot: false }) }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("next/cache", () => ({ cacheLife: vi.fn(), cacheTag: vi.fn() }));

const pg = new PGlite();
const db = drizzle(pg);
const origin = "https://mytake.example.test";
const password = "fixture starting password";
const changedPassword = "fixture changed password";
const linkPassword = "fixture reset password";
const fetchCatalog = vi.fn<typeof fetch>();
let requestHeaders: Headers;
let address = 0;

beforeAll(async () => {
  for (const [name, value] of Object.entries({
    BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), BETTER_AUTH_TELEMETRY: "false",
    DEMO_ENABLED: "true", GMAIL_USER: "mailer@example.test", GMAIL_APP_PASSWORD: "fixture mail password",
    TMDB_READ_ACCESS_TOKEN: "fixture catalogue token", VERCEL: "1",
  })) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", fetchCatalog);
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(async () => {
  await pg.exec('TRUNCATE "user", rate_limit, demo_admission, demo_search, mail_send, titles, verification CASCADE');
  sendMail.mockReset().mockResolvedValue(undefined);
  fetchCatalog.mockReset().mockImplementation(async (input) => {
    const url = new URL(String(input));
    const [, , mediaType, id, , seasonNumber] = url.pathname.split("/");
    if (url.hostname !== "api.themoviedb.org") throw new Error("Unexpected fixture request");
    if (mediaType === "movie") return new Response(null, { status: 404 });
    const seasons = [1, 2].map((number) => ({
      id: 500 + number, season_number: number, episode_count: 2, air_date: "2000-01-01",
      episodes: [1, 2].map((episode) => ({
        id: 1000 + 10 * number + episode, season_number: number, episode_number: episode,
        name: "Episode " + episode, air_date: "2000-01-01",
      })),
    }));
    if (seasonNumber) return Response.json(seasons.find((season) => season.season_number === Number(seasonNumber)));
    return Response.json({
      id: Number(id), original_name: "Fixture show", original_language: "en", genres: [], origin_country: [],
      translations: { translations: [] }, alternative_titles: { results: [] }, status: "Ended",
      number_of_seasons: 2, last_episode_to_air: { season_number: 2, episode_number: 2, air_date: "2000-01-01" },
      seasons, ...Object.fromEntries(seasons.filter((season) =>
        url.searchParams.get("append_to_response")?.split(",").includes("season/" + season.season_number))
        .map((season) => ["season/" + season.season_number, season])),
    });
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

function clientIp() {
  const ip = "192.0.2." + ++address;
  return { "x-forwarded-for": ip, "x-vercel-forwarded-for": ip };
}

function send(path: string, body?: object, cookie?: string) {
  const headers = new Headers({ origin, ...clientIp() });
  if (cookie) headers.set("cookie", cookie);
  if (body) headers.set("content-type", "application/json");
  const request = new Request(origin + "/api/auth/" + path, {
    method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body),
  });
  return body ? POST(request) : GET(request);
}

function sessionCookie(response: Response) {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith("__Secure-better-auth.session_token="));
  expect(cookie).toBeDefined();
  return cookie!.split(";", 1)[0];
}

const realAccount = () => createSignedInAccount(POST, origin, db, { password, headers: clientIp() });
const signIn = (email: string, candidate: string) => send("sign-in/email", { email, password: candidate });
const reset = (token: string) => send("reset-password", { token, newPassword: linkPassword });

async function requestReset(email: string) {
  expect((await send("request-password-reset", { email })).status).toBe(200);
  await drainAfter();
  const message = sendMail.mock.lastCall?.[0];
  expect(message).toMatchObject({ to: email, subject: "Reset your MyTake password" });
  const link = message!.text.match(/https?:\/\/\S+/)?.[0];
  const token = new URLSearchParams(new URL(link!).hash.slice(1)).get("token");
  expect(token).toBeTruthy();
  return token!;
}

test("changing a password invalidates every earlier reset link for that account only", async () => {
  const owner = await realAccount();
  const other = await realAccount();
  const first = await requestReset(owner.email);
  const second = await requestReset(owner.email);
  const otherToken = await requestReset(other.email);
  expect(first).not.toBe(second);

  const change = await send("change-password", { currentPassword: password, newPassword: changedPassword }, owner.cookie);
  expect(change.status).toBe(200);
  const replacement = sessionCookie(change);
  expect(replacement).not.toBe(owner.cookie);
  await drainAfter();

  for (const token of [first, second]) {
    const response = await reset(token);
    expect.soft(response.status, "a reset link issued before Change Password must be rejected").toBe(400);
    expect.soft(await response.json()).toMatchObject({ code: "INVALID_TOKEN" });
  }
  expect.soft(await (await send("get-session", undefined, replacement)).json()).toMatchObject({ user: { id: owner.id } });
  expect.soft((await signIn(owner.email, changedPassword)).status).toBe(200);
  expect.soft((await signIn(owner.email, linkPassword)).status).toBe(401);
  expect((await reset(otherToken)).status).toBe(200);
  expect((await signIn(other.email, linkPassword)).status).toBe(200);
});

async function demoCookie() {
  const response = await send("demo", {});
  expect(response.status).toBe(200);
  return sessionCookie(response);
}

async function addShow(cookie: string, tmdbId: number) {
  requestHeaders = new Headers({ cookie });
  const added = await dal.addEntry({ mediaType: "tv", tmdbId, status: "watching" });
  if (!added.ok) throw new Error("Fixture add failed: " + added.error);
  return added.entry.id;
}

const lookupCount = () => db.$count(demoSearch, eq(demoSearch.operation, "lookup"));
const uncachedFetches = () => fetchCatalog.mock.calls.filter(([, options]) => options?.cache === "no-store");

async function exhaustBudget() {
  const remaining = 120 - await lookupCount();
  for (let index = 0; index < remaining; index++) {
    expect(await dal.addEntry({ mediaType: "movie", tmdbId: 82000 + index, status: "watchlist" }))
      .toMatchObject({ ok: false, error: "title-not-found" });
  }
  expect(await dal.addEntry({ mediaType: "movie", tmdbId: 83000, status: "watchlist" }))
    .toMatchObject({ ok: false, error: "rate-limited", status: 429 });
  expect(await lookupCount()).toBe(120);
  fetchCatalog.mockClear();
}

test("exhausted shared lookup budget prevents uncached demo progress writes and catalogue fetches", async () => {
  const id = await addShow(await demoCookie(), 71002);
  await exhaustBudget();
  const episode = { id, seasonNumber: 1, tmdbEpisodeId: 1011 };
  const season = { id, seasonNumber: 1, tmdbSeasonId: 501 };
  const match = eq(entries.id, id);
  const [before] = await db.select().from(entries).where(match);
  const replies = [];
  for (let index = 0; index < 3; index++) replies.push(await dal.setFavouriteEpisode(episode));
  expect.soft(uncachedFetches(), "uncached fetches after exhausting the demo lookup budget").toHaveLength(0);
  expect.soft(await db.select().from(entries).where(match)).toEqual([before]);

  replies.push(await dal.setFavouriteSeason(season), await dal.rateSeason({ ...season, rating: "8" }));
  replies.push(await dal.rateEpisode({ ...episode, rating: "8" }), await dal.tickEpisode(episode), await dal.untickEpisode(episode));
  replies.push(await dal.tickUpToHere(episode), await dal.untickFromHere(episode));
  replies.push(await dal.markSeasonWatched(season), await dal.tickUpToSeason(season));
  replies.push(await dal.setShowStatus(id, "watched"));
  for (const result of replies) {
    expect.soft(result).toMatchObject({
      ok: false, error: "rate-limited", status: 429, retryAfter: expect.any(Number),
      message: "Too many title lookups, try again later",
    });
    expect.soft("retryAfter" in result ? result.retryAfter : 0).toBeGreaterThan(0);
  }
  expect.soft(fetchCatalog).not.toHaveBeenCalled();
  expect.soft(await db.select().from(entries).where(match)).toEqual([before]);
  expect.soft(await db.$count(episodeTicks, eq(episodeTicks.entryId, id))).toBe(0);
  expect.soft(await db.$count(seasonRatings, eq(seasonRatings.entryId, id))).toBe(0);
  expect(await lookupCount()).toBe(120);
  expect(await dal.saveEntryField(id, "take", "Still editable")).toMatchObject({ ok: true });
  expect(await lookupCount()).toBe(120);
}, 25_000);

test("demo favourites, ratings and ticks use the cached catalogue without spending lookups", async () => {
  const id = await addShow(await demoCookie(), 71007);
  await getShowCatalog(71007);
  const episode = { id, seasonNumber: 1, tmdbEpisodeId: 1011 };
  const second = { id, seasonNumber: 1, tmdbEpisodeId: 1012 };
  fetchCatalog.mockClear();

  expect(await dal.setFavouriteEpisode(episode)).toMatchObject({ ok: true });
  expect.soft(fetchCatalog).not.toHaveBeenCalled();
  expect.soft(await lookupCount()).toBe(1);
  expect(await db.select().from(entries).where(eq(entries.id, id))).toMatchObject([{ favouriteEpisodeTmdbId: 1011 }]);

  expect(await dal.rateEpisode({ ...episode, rating: "8" })).toMatchObject({ ok: true });
  expect.soft(fetchCatalog).not.toHaveBeenCalled();
  expect.soft(await lookupCount()).toBe(1);
  expect(await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, id)))
    .toMatchObject([{ tmdbEpisodeId: 1011, rating: 80 }]);

  expect(await dal.tickEpisode(second)).toMatchObject({ ok: true });
  expect.soft(fetchCatalog).not.toHaveBeenCalled();
  expect.soft(await lookupCount()).toBe(1);
  expect(await db.$count(episodeTicks, eq(episodeTicks.entryId, id))).toBe(2);
  expect(await db.$count(episodeTicks, eq(episodeTicks.tmdbEpisodeId, 1012))).toBe(1);

  const before = await db.select().from(entries).where(eq(entries.id, id));
  expect(await dal.rateEpisode({ ...episode, tmdbEpisodeId: 9999, rating: "8" }))
    .toEqual({ ok: false, error: "invalid-input" });
  expect.soft(fetchCatalog).not.toHaveBeenCalled();
  expect.soft(await lookupCount()).toBe(1);
  expect(await db.select().from(entries).where(eq(entries.id, id))).toEqual(before);
  expect(await db.$count(episodeTicks, eq(episodeTicks.entryId, id))).toBe(2);
});

test("demo progress and status writes save from the catalogue even with no lookups left", async () => {
  const id = await addShow(await demoCookie(), 71008);
  await getShowCatalog(71008);
  await exhaustBudget();
  const episode = { id, seasonNumber: 1, tmdbEpisodeId: 1011 };
  const second = { id, seasonNumber: 1, tmdbEpisodeId: 1012 };
  const season = { id, seasonNumber: 1, tmdbSeasonId: 501 };

  expect.soft(await dal.rateEpisode({ ...episode, rating: "8" })).toMatchObject({ ok: true });
  expect.soft(await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, id)))
    .toMatchObject([{ tmdbEpisodeId: 1011, rating: 80 }]);
  expect.soft(await dal.setFavouriteSeason(season)).toMatchObject({ ok: true });
  expect.soft(await dal.rateSeason({ ...season, rating: "9" })).toMatchObject({ ok: true });
  expect.soft(await dal.rateSeason({ ...season, tmdbSeasonId: 9999, rating: "9" }))
    .toEqual({ ok: false, error: "invalid-input" });
  expect.soft(await dal.tickUpToHere(second)).toMatchObject({ ok: true });
  expect.soft(await dal.untickEpisode(second)).toMatchObject({ ok: true });
  expect.soft(await dal.tickUpToSeason(season)).toMatchObject({ ok: true });
  expect.soft(await dal.untickFromHere(second)).toMatchObject({ ok: true, deletedTmdbEpisodeIds: [1012] });
  expect.soft(await dal.markSeasonWatched(season)).toMatchObject({ ok: true });
  expect.soft(await dal.setShowStatus(id, "watched")).toMatchObject({ ok: true, entry: { status: "watched" } });
  expect.soft(await db.$count(episodeTicks, eq(episodeTicks.entryId, id))).toBe(4);
  expect.soft(await db.select().from(seasonRatings).where(eq(seasonRatings.entryId, id)))
    .toMatchObject([{ tmdbSeasonId: 501, rating: 90 }]);
  expect.soft(await db.select().from(entries).where(eq(entries.id, id)))
    .toMatchObject([{ status: "watched", favouriteSeasonTmdbId: 501 }]);
  expect.soft(fetchCatalog).not.toHaveBeenCalled();
  expect(await lookupCount()).toBe(120);
}, 25_000);

test("a demo favourite reserves one lookup on a season cache miss and saves", async () => {
  const id = await addShow(await demoCookie(), 71003);
  expect(await lookupCount()).toBe(1);
  fetchCatalog.mockClear();
  expect(await dal.setFavouriteEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 1011 })).toMatchObject({ ok: true });
  expect(uncachedFetches()).toHaveLength(1);
  expect(new URL(String(uncachedFetches()[0][0])).pathname).toBe("/3/tv/71003/season/1");
  expect(await lookupCount()).toBe(2);
  expect(await db.select().from(entries).where(eq(entries.id, id))).toMatchObject([{ favouriteEpisodeTmdbId: 1011 }]);
  fetchCatalog.mockClear();
  expect(await dal.rateEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 1011, rating: "8" })).toMatchObject({ ok: true });
  expect(uncachedFetches()).toHaveLength(1);
  expect(new URL(String(uncachedFetches()[0][0])).searchParams.get("append_to_response")).toBe("season/2");
  expect(await lookupCount()).toBe(3);
  expect(await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, id)))
    .toMatchObject([{ tmdbEpisodeId: 1011, rating: 80 }]);
});

test("demo progress charges each batch request and refuses a write if the next batch exceeds the budget", async () => {
  const id = await addShow(await demoCookie(), 71006);
  const season = { id, seasonNumber: 1, tmdbSeasonId: 501 };
  fetchCatalog.mockClear();
  expect(await dal.tickUpToSeason(season)).toMatchObject({ ok: true });
  // The add cached membership. Only the two missing season batches need requests.
  expect(uncachedFetches()).toHaveLength(2);
  expect(await lookupCount()).toBe(3);
  expect(await db.$count(episodeTicks, eq(episodeTicks.entryId, id))).toBe(2);

  // Leave just one lookup for a write on another uncached show.
  const otherId = await addShow(await demoCookie(), 71009);
  const remaining = 119 - await lookupCount();
  for (let index = 0; index < remaining; index++) {
    expect(await dal.addEntry({ mediaType: "movie", tmdbId: 84000 + index, status: "watchlist" }))
      .toMatchObject({ ok: false, error: "title-not-found" });
  }
  fetchCatalog.mockClear();
  const [before] = await db.select().from(entries).where(eq(entries.id, otherId));
  const ticksBefore = await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, otherId));
  expect(await dal.tickUpToSeason({ ...season, id: otherId })).toMatchObject({ ok: false, error: "rate-limited", status: 429 });
  expect(uncachedFetches()).toHaveLength(1);
  expect(await lookupCount()).toBe(120);
  expect(await db.select().from(entries).where(eq(entries.id, otherId))).toEqual([before]);
  expect(await db.select().from(episodeTicks).where(eq(episodeTicks.entryId, otherId))).toEqual(ticksBefore);
}, 25_000);

test("a real user's progress works even when the demo lookup budget is exhausted", async () => {
  await addShow(await demoCookie(), 71004);
  await exhaustBudget();
  const account = await realAccount();
  const id = await addShow(account.cookie, 71005);
  await getShowCatalog(71005);
  fetchCatalog.mockClear();
  expect(await dal.setFavouriteEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 1011 })).toMatchObject({ ok: true });
  expect(uncachedFetches()).toHaveLength(1);
  expect(await db.select().from(entries).where(eq(entries.id, id))).toMatchObject([{ favouriteEpisodeTmdbId: 1011 }]);
  expect(await lookupCount()).toBe(120);
}, 25_000);
