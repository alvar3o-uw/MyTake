import "./helpers/no-smtp";
import { createSignedInAccount } from "./helpers/session";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { getCache } from "@vercel/functions";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import * as actions from "../app/actions/entries";
import { POST } from "../app/api/auth/[...all]/route";
import * as dal from "../lib/dal";
import { entries, episodeTicks, seasonRatings, titles, searchRateLimit } from "../lib/db/schema";

const { revalidatePath } = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidatePath }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const origin = "http://127.0.0.1:3000";
const pg = new PGlite();
const db = drizzle(pg);
let owner: Headers;
let other: Headers;
let requestHeaders: Headers;
const fetchCatalog = vi.fn<typeof fetch>();

const show = { mediaType: "tv", tmdbId: 101 } as const;
const longShow = { mediaType: "tv", tmdbId: 102 } as const;
const film = { mediaType: "movie", tmdbId: 101 } as const;
const today = new Date().toISOString().slice(0, 10);
const past = "2000-01-01";
const future = "9999-12-31";

function season(seasonNumber: number, dates: (string | null)[]) {
  return {
    id: 500 + seasonNumber,
    season_number: seasonNumber,
    episodes: dates.map((air_date, index) => ({
      id: 1000 + seasonNumber * 100 + index,
      season_number: seasonNumber,
      episode_number: index + 1,
      name: `Episode ${index + 1}`,
      air_date,
    })).reverse(),
  };
}

const seasons = [season(2, [past, today, future]), season(0, [past]), season(1, [past, null, past]), season(3, [future, null])];
const longSeasons = Array.from({ length: 41 }, (_, index) =>
  season(index + 1, Array<string>(index === 40 ? 20 : 27).fill(past)));

function tmdbReply(input: Parameters<typeof fetch>[0], regularShowSeasons = seasons) {
  const url = new URL(String(input));
  const [, , mediaType, rawId, child, rawNumber] = url.pathname.split("/");
  const id = Number(rawId);
  if (mediaType === "movie" && id === film.tmdbId) {
    return Response.json({
      id, original_title: "A film", original_language: "en", genres: [], origin_country: [],
      translations: { translations: [] }, alternative_titles: { titles: [] },
    });
  }
  if (mediaType !== "tv" || (id !== show.tmdbId && id !== longShow.tmdbId)) {
    return new Response(null, { status: 404 });
  }
  const seasonList = id === show.tmdbId ? regularShowSeasons : longSeasons;
  if (child === "season") {
    const data = seasonList.find(({ season_number }) => season_number === Number(rawNumber));
    return data ? Response.json(data) : new Response(null, { status: 404 });
  }
  const appended = url.searchParams.get("append_to_response")?.split(",") ?? [];
  const details = Object.fromEntries(seasonList
    .filter(({ season_number }) => appended.includes(`season/${season_number}`))
    .map(({ season_number, episodes }) => [`season/${season_number}`, { season_number, episodes }]));
  return Response.json({
    id, original_name: "Paper Maze", original_language: "ja", first_air_date: past,
    genres: [{ id: 16 }], origin_country: ["JP"], translations: { translations: [] },
    alternative_titles: { results: [] },
    seasons: seasonList.map(({ id, season_number, episodes }) => ({
      id, season_number, episode_count: episodes.length, air_date: episodes.at(-1)?.air_date,
    })),
    ...details,
  });
}

function batches() {
  return fetchCatalog.mock.calls.map(([input]) =>
    new URL(String(input)).searchParams.get("append_to_response")?.split(",") ?? [])
    .filter((parts) => parts.some((part) => part.startsWith("season/")));
}

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  vi.stubGlobal("fetch", fetchCatalog);
  await migrate(db, { migrationsFolder: "drizzle" });
  const first = await createSignedInAccount(POST, origin, db);
  const second = await createSignedInAccount(POST, origin, db);
  owner = new Headers({ cookie: first.cookie });
  other = new Headers({ cookie: second.cookie });
});

beforeEach(async () => {
  requestHeaders = owner;
  await db.delete(entries);
  await db.delete(titles);
  await db.delete(searchRateLimit); // the accounts are shared: each case starts with its own adds
  revalidatePath.mockClear();
  fetchCatalog.mockReset().mockImplementation(async (input) => tmdbReply(input));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

function form(fields: Record<string, number | string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, String(value));
  return data;
}

async function add(status: dal.Entry["status"] = "watching", title: { mediaType: "tv" | "movie"; tmdbId: number } = show) {
  const result = await dal.addEntry({ ...title, status, rating: "8" });
  if (!result.ok) throw new Error(`Add failed: ${result.error}`);
  return result.entry;
}

function ticks(id: string) {
  return db.select().from(episodeTicks).where(eq(episodeTicks.entryId, id))
    .orderBy(episodeTicks.seasonNumber, episodeTicks.episodeNumber);
}

async function tickNumbers(id: string) {
  return (await ticks(id)).map(({ seasonNumber, episodeNumber }) => [seasonNumber, episodeNumber]);
}

function ratings(id: string) {
  return db.select().from(seasonRatings).where(eq(seasonRatings.entryId, id));
}

const first = { seasonNumber: 1, tmdbEpisodeId: 1100 };
const last = { seasonNumber: 2, tmdbEpisodeId: 1201 };

test("R1 failure writing touched fields rolls back the status and its progress", async () => {
  const entry = await add();
  const { id } = entry;
  const fields = { id, status: "watched", rating: "8.5" };
  expect.soft(await actions.saveShowEditsAction?.(form({ ...fields, rating: "8.55" }))).toEqual(invalid);
  await pg.exec(`
    CREATE FUNCTION reject_fixture_take() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture take write failed'; END $$;
    CREATE TRIGGER reject_fixture_take BEFORE UPDATE ON entries FOR EACH ROW
    WHEN (NEW.take = 'Reject this take') EXECUTE FUNCTION reject_fixture_take();
  `);
  try {
    const result = await actions.saveShowEditsAction?.(form({ ...fields, take: "Reject this take" }))
      .catch((error: unknown) => error);
    expect.soft(result).toBeInstanceOf(Error);
    expect.soft(await dal.getEntry(id)).toMatchObject(entry);
    expect.soft(await ticks(id)).toEqual([]);
    expect.soft(revalidatePath).not.toHaveBeenCalled();
  } finally {
    await pg.exec("DROP TRIGGER reject_fixture_take ON entries; DROP FUNCTION reject_fixture_take()");
  }
  expect(await actions.saveShowEditsAction?.(form({ ...fields, take: "Valid take" }))).toMatchObject({
    ok: true, entry: { status: "watched", rating: 85, take: "Valid take" },
  });
  expect(await tickNumbers(id)).toEqual(aired);
  expect(revalidatePath.mock.calls).toEqual([["/library"], [`/shows/${id}`]]);
});

test("R1 partial saves scope the show to its owner and refuse fields on Watchlist", async () => {
  const { id } = await add("watchlist");
  const fields = form({ id, take: "A take" });
  requestHeaders = other;
  expect.soft(await actions.saveShowEditsAction?.(fields)).toEqual({ ok: false, error: "entry-not-found" });
  requestHeaders = owner;
  expect.soft(await actions.saveShowEditsAction?.(fields)).toEqual({ ok: false, error: "on-watchlist" });
  expect.soft(await dal.getEntry(id)).toMatchObject({ status: "watchlist", take: null });
  expect(revalidatePath).not.toHaveBeenCalled();

  expect(await actions.saveShowEditsAction?.(form({ id, status: "watching", take: "A take" }))).toMatchObject({
    ok: true, entry: { status: "watching", take: "A take" },
  });
});
const firstSeason = { seasonNumber: 1, tmdbSeasonId: 501 };
const seasonTwo = { seasonNumber: 2, tmdbSeasonId: 502 };
const aired = [[1, 1], [1, 3], [2, 1], [2, 2]];
const invalid = { ok: false, error: "invalid-input" };
const unavailable = { ok: false, error: "title-unavailable" };
const caughtUp = { ok: false, error: "caught-up" };

async function storedEntry(id: string) {
  const [entry] = await db.select().from(entries).where(eq(entries.id, id));
  return entry;
}

test("F6 AC5 favourites toggle independently on Watching and Watched shows without creating progress", async () => {
  const { id } = await add();
  const before = Date.now();
  expect.soft(await actions.setFavouriteEpisodeAction?.(form({ id, ...first }))).toMatchObject({
    ok: true, entry: {
      favouriteEpisodeTmdbId: 1100, favouriteEpisodeSeason: 1, favouriteEpisodeNumber: 1,
      favouriteEpisodeName: "Episode 1", favouriteEpisodeVerifiedAt: expect.any(Date), progressRevision: 1,
    },
  });
  expect.soft(await dal.setFavouriteSeason?.({ id, ...seasonTwo })).toMatchObject({
    ok: true, entry: { favouriteSeasonTmdbId: 502, favouriteSeasonNumber: 2, progressRevision: 2 },
  });
  expect.soft(revalidatePath.mock.calls).toEqual([["/library"], [`/shows/${id}`]]);
  expect.soft(await ticks(id)).toEqual([]);
  expect.soft(await ratings(id)).toEqual([]);
  expect.soft(await storedEntry(id)).toMatchObject({
    favouriteEpisodeVerifiedAt: expect.any(Date), favouriteSeasonVerifiedAt: expect.any(Date),
  });
  const stored = await storedEntry(id);
  expect.soft(stored.favouriteEpisodeVerifiedAt?.getTime()).toBeGreaterThanOrEqual(before);

  await dal.setShowStatus(id, "watched");
  expect.soft(await actions.setFavouriteEpisodeAction?.(form({ id, ...last }))).toMatchObject({
    ok: true, entry: { favouriteEpisodeTmdbId: 1201, favouriteSeasonTmdbId: 502, progressRevision: 4 },
  });
  expect.soft(await actions.setFavouriteSeasonAction?.(form({ id, ...firstSeason }))).toMatchObject({
    ok: true, entry: { favouriteEpisodeTmdbId: 1201, favouriteSeasonTmdbId: 501, progressRevision: 5 },
  });
  await dal.rateEpisode({ id, ...last, rating: "0" });
  await dal.rateSeason({ id, ...firstSeason, rating: "10" });
  await dal.setFavouriteEpisode?.({ id, ...last });
  await dal.setFavouriteSeason?.({ id, ...firstSeason });
  expect.soft(await storedEntry(id)).toMatchObject({
    favouriteEpisodeTmdbId: null, favouriteEpisodeVerifiedAt: null,
    favouriteSeasonTmdbId: null, favouriteSeasonVerifiedAt: null, progressRevision: 9,
  });
  expect.soft(await ticks(id)).toContainEqual(expect.objectContaining({ tmdbEpisodeId: 1201, rating: 0 }));
  expect.soft(await ratings(id)).toMatchObject([{ tmdbSeasonId: 501, rating: 100 }]);
});

test("F6 AC5 and AC13 favourite, rating and tie writes reject foreign accounts and invalid targets", async () => {
  const { id } = await add();
  const movie = await add("watching", film);
  const watchlist = await add("watchlist", longShow);
  const notFound = { ok: false, error: "entry-not-found" };
  requestHeaders = other;
  fetchCatalog.mockClear();
  expect.soft(await dal.setFavouriteEpisode?.({ id, ...first })).toEqual(notFound);
  expect.soft(await actions.setFavouriteSeasonAction?.(form({ id, ...firstSeason, progressRevision: 0 }))).toEqual(notFound);
  expect.soft(await dal.rateSeason({ id, ...firstSeason, rating: null })).toEqual(notFound);
  expect.soft(fetchCatalog).not.toHaveBeenCalled();
  requestHeaders = owner;
  for (const entry of [movie, watchlist]) {
    const error = entry.id === movie.id ? notFound : invalid;
    expect.soft(await dal.setFavouriteEpisode?.({ id: entry.id, ...first })).toEqual(error);
    expect.soft(await dal.setFavouriteSeason?.({ id: entry.id, ...firstSeason })).toEqual(error);
  }
  for (const fields of [
    { seasonNumber: 0, tmdbEpisodeId: 1000 }, { seasonNumber: 1, tmdbEpisodeId: 1101 },
    { seasonNumber: 2, tmdbEpisodeId: 1202 }, { seasonNumber: 2, tmdbEpisodeId: 1100 },
    { seasonNumber: 1, tmdbEpisodeId: 2_147_483_648 },
  ]) expect.soft(await dal.setFavouriteEpisode?.({ id, ...fields })).toEqual(invalid);
  for (const fields of [
    { seasonNumber: 0, tmdbSeasonId: 500 }, { seasonNumber: 3, tmdbSeasonId: 503 },
    { seasonNumber: 1, tmdbSeasonId: 502 }, { ...firstSeason, progressRevision: -1 },
  ]) expect.soft(await dal.setFavouriteSeason?.({ id, progressRevision: 0, ...fields })).toEqual(invalid);
  for (const rating of ["-0.1", "10.1", "7.55"]) {
    expect.soft(await actions.rateSeasonAction(form({ id, ...firstSeason, rating }))).toEqual(invalid);
  }
  expect.soft(await dal.rateSeason({ id, ...firstSeason, tmdbSeasonId: 502, rating: null })).toEqual(invalid);
  expect.soft(await storedEntry(id)).toMatchObject({ progressRevision: 0 });
  expect.soft(await ratings(id)).toEqual([]);
  expect.soft(revalidatePath).not.toHaveBeenCalled();
});

test("F6 AC5 rechecks Watchlist status after catalogue validation", async () => {
  const { id } = await add();
  fetchCatalog.mockImplementationOnce(async (input) => {
    expect(await dal.setShowStatus(id, "watchlist", 0, 0)).toMatchObject({ ok: true });
    return tmdbReply(input);
  });
  expect.soft(await dal.setFavouriteEpisode?.({ id, ...first })).toEqual(invalid);
  expect.soft(await storedEntry(id)).toMatchObject({ status: "watchlist", favouriteEpisodeTmdbId: null, progressRevision: 0 });
});

test("F6 AC6 refreshes and expires favourite-only copies, then recovers from a fresh catalogue", async () => {
  const { id } = await add();
  const day = 86_400_000;
  const aged = new Date(Date.now() - 31 * day);
  await dal.setFavouriteEpisode?.({ id, ...first });
  await dal.setFavouriteSeason?.({ id, ...firstSeason });
  const renumbered = season(2, [past]);
  renumbered.id = firstSeason.tmdbSeasonId;
  Object.assign(renumbered.episodes[0], { id: first.tmdbEpisodeId, episode_number: 4, name: "" });
  await db.update(entries).set({
    favouriteEpisodeVerifiedAt: aged, favouriteEpisodeObservedAt: aged,
    favouriteSeasonVerifiedAt: aged, favouriteSeasonObservedAt: aged,
  }).where(eq(entries.id, id));
  await db.update(titles).set({ refreshedAt: aged, checkedAt: aged });
  fetchCatalog.mockImplementation(async (input) => tmdbReply(input, [renumbered]));
  expect.soft(await dal.sweepTitles()).toMatchObject({ refreshed: 1, failed: 0 });
  const refreshed = await storedEntry(id);
  expect.soft(refreshed).toMatchObject({
    favouriteEpisodeSeason: 2, favouriteEpisodeNumber: 4, favouriteEpisodeName: null,
    favouriteSeasonNumber: 2, progressRevision: 2,
  });
  expect.soft(refreshed.favouriteEpisodeVerifiedAt?.getTime()).toBeGreaterThan(aged.getTime());
  expect.soft(refreshed.favouriteSeasonVerifiedAt?.getTime()).toBeGreaterThan(aged.getTime());
  expect.soft(await ticks(id)).toEqual([]);
  expect.soft(await ratings(id)).toEqual([]);

  const expired = new Date(Date.now() - 150 * day - 1000);
  await db.update(entries).set({
    favouriteEpisodeVerifiedAt: expired, favouriteEpisodeObservedAt: expired,
    favouriteSeasonVerifiedAt: expired, favouriteSeasonObservedAt: expired,
  }).where(eq(entries.id, id));
  await dal.sweepTitles();
  expect.soft(await storedEntry(id)).toMatchObject({
    favouriteEpisodeTmdbId: 1100, favouriteSeasonTmdbId: 501,
    favouriteEpisodeSeason: null, favouriteEpisodeNumber: null, favouriteEpisodeName: null,
    favouriteEpisodeVerifiedAt: null, favouriteEpisodeObservedAt: expired,
    favouriteSeasonNumber: null, favouriteSeasonVerifiedAt: null, favouriteSeasonObservedAt: expired,
  });
  await dal.getShow(id);
  expect.soft(await storedEntry(id)).toMatchObject({
    favouriteEpisodeSeason: 2, favouriteEpisodeNumber: 4, favouriteSeasonNumber: 2, progressRevision: 2,
  });

  await pg.exec(await readFile(new URL("../scripts/purge-tmdb.sql", import.meta.url), "utf8"));
  expect.soft(await storedEntry(id)).toMatchObject({
    favouriteEpisodeTmdbId: 1100, favouriteSeasonTmdbId: 501,
    favouriteEpisodeSeason: null, favouriteEpisodeNumber: null, favouriteEpisodeName: null,
    favouriteEpisodeVerifiedAt: null, favouriteSeasonVerifiedAt: null, favouriteSeasonNumber: null,
    favouriteEpisodeObservedAt: expect.any(Date), favouriteSeasonObservedAt: expect.any(Date),
  });
});

test("F6 AC6 older and partial replies preserve newer copies and confirmed absences", async () => {
  const { id } = await add();
  const renamed = season(1, [past]);
  renamed.episodes[0].name = "Current name";
  fetchCatalog.mockImplementation(async (input) => tmdbReply(input, [renamed, ...seasons.filter((s) => s.season_number !== 1)]));
  // Keep the cached membership's episode count consistent with the fake catalogue.
  await getCache().delete(summaryKey);
  await dal.setFavouriteEpisode?.({ id, ...first });
  await dal.setFavouriteSeason?.({ id, ...firstSeason });
  const original = await storedEntry(id);
  const old = Date.now() - 86_400_000;
  vi.setSystemTime(old);
  try {
    renamed.episodes[0].name = "Older name";
    await dal.getShow(id);
    expect.soft(await storedEntry(id)).toMatchObject({
      favouriteEpisodeName: "Current name", favouriteEpisodeVerifiedAt: original.favouriteEpisodeVerifiedAt,
      favouriteSeasonVerifiedAt: original.favouriteSeasonVerifiedAt,
    });
  } finally {
    vi.useRealTimers();
  }

  const absent = [season(2, [past])];
  fetchCatalog.mockImplementation(async (input) => tmdbReply(input, absent));
  await dal.getShow(id);
  const missing = await storedEntry(id);
  expect.soft(missing).toMatchObject({
    favouriteEpisodeTmdbId: 1100, favouriteSeasonTmdbId: 501,
    favouriteEpisodeName: null, favouriteEpisodeVerifiedAt: null, favouriteSeasonVerifiedAt: null,
  });
  fetchCatalog.mockImplementation(async (input) => {
    const response = tmdbReply(input, [renamed, ...absent]);
    if (!new URL(String(input)).searchParams.has("append_to_response")) return response;
    const body = await response.json();
    delete body["season/2"];
    return Response.json(body);
  });
  await dal.getShow(id);
  expect.soft(await storedEntry(id)).toMatchObject({
    favouriteEpisodeVerifiedAt: null, favouriteSeasonVerifiedAt: null,
    favouriteEpisodeObservedAt: missing.favouriteEpisodeObservedAt,
    favouriteSeasonObservedAt: missing.favouriteSeasonObservedAt,
  });
  fetchCatalog.mockImplementation(async (input) => tmdbReply(input, [renamed, ...absent]));
  await dal.getShow(id);
  expect.soft(await storedEntry(id)).toMatchObject({
    favouriteEpisodeName: "Older name", favouriteEpisodeNumber: 1, favouriteSeasonNumber: 1, progressRevision: 2,
  });
});

test("F6 AC5 and AC6 an existing entry read applies the copy cutoff before the purge", async () => {
  const { id } = await add();
  await dal.setFavouriteEpisode?.({ id, ...first });
  await dal.setFavouriteSeason?.({ id, ...firstSeason });
  const now = Date.now();
  const cutoff = now - 150 * 86_400_000;
  const expired = new Date(cutoff - 1);
  await db.update(entries).set({
    favouriteEpisodeVerifiedAt: expired, favouriteEpisodeObservedAt: expired,
    favouriteSeasonVerifiedAt: new Date(cutoff), favouriteSeasonObservedAt: new Date(cutoff),
  }).where(eq(entries.id, id));
  vi.setSystemTime(now);
  try {
    expect.soft(await dal.getEntry(id)).toMatchObject({
      favouriteEpisodeTmdbId: 1100, favouriteEpisodeSeason: null, favouriteEpisodeNumber: null,
      favouriteEpisodeName: null, favouriteEpisodeVerifiedAt: null,
      favouriteSeasonTmdbId: 501, favouriteSeasonNumber: 1,
    });
    expect.soft(await storedEntry(id)).toMatchObject({
      favouriteEpisodeNumber: 1, favouriteEpisodeVerifiedAt: expired,
    });
  } finally {
    vi.useRealTimers();
  }
});

test("F6 AC7 returns only eligible top ties and the choice is revision guarded", async () => {
  const { id } = await add();
  const seasonThree = { seasonNumber: 3, tmdbSeasonId: 503 };
  fetchCatalog.mockImplementation(async (input) => tmdbReply(input, [season(3, [past, past]), ...seasons.filter((s) => s.season_number !== 3)]));
  await dal.rateSeason({ id, ...seasonThree, rating: "10" });
  await db.update(seasonRatings).set({ verifiedAt: new Date("2000-01-01") }).where(eq(seasonRatings.tmdbSeasonId, 503));
  await dal.rateSeason({ id, ...firstSeason, rating: "8" });
  const tied = { seasons: [firstSeason, seasonTwo], progressRevision: 3 };
  expect.soft(await actions.rateSeasonAction(form({ id, ...seasonTwo, rating: "8" }))).toMatchObject({
    ok: true, seasonTie: tied,
  });
  expect.soft(await storedEntry(id)).toMatchObject({ favouriteSeasonTmdbId: null, progressRevision: 3 });
  expect.soft(await dal.rateSeason({ id, ...seasonTwo, rating: "8" })).not.toHaveProperty("seasonTie");
  expect.soft(await actions.setFavouriteSeasonAction?.(form({ id, ...seasonTwo, progressRevision: tied.progressRevision })))
    .toMatchObject({ ok: true, entry: { favouriteSeasonTmdbId: 502, progressRevision: 4 } });
  expect.soft(await dal.setFavouriteSeason?.({ id, ...firstSeason, progressRevision: tied.progressRevision }))
    .toEqual({ ok: false, error: "stale-progress" });
  expect.soft(await storedEntry(id)).toMatchObject({ favouriteSeasonTmdbId: 502, progressRevision: 4 });
  await dal.rateSeason({ id, ...firstSeason, rating: "7" });
  expect.soft(await dal.rateSeason({ id, ...firstSeason, rating: "8" })).not.toHaveProperty("seasonTie");
});

test("F6 AC8 a favourite-only show requires confirmation and a favourite change makes it stale", async () => {
  const { id } = await add();
  await dal.setFavouriteEpisode?.({ id, ...first });
  const prompt = {
    ok: false, error: "confirm-needed", tickCount: 0, episodeRatingCount: 0, seasonRatingCount: 0,
    clearsRating: true, clearsFavourites: true, progressRevision: 1, headerRevision: 0,
  };
  expect.soft(await actions.setShowStatusAction(id, "watchlist")).toEqual(prompt);
  await dal.setFavouriteSeason?.({ id, ...firstSeason });
  expect.soft(await actions.setShowStatusAction(id, "watchlist", 1, 0)).toEqual({ ...prompt, progressRevision: 2 });
  expect.soft(await actions.setShowStatusAction(id, "watchlist", 2, 0)).toMatchObject({
    ok: true, entry: { status: "watchlist", favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, progressRevision: 3 },
  });
});

test("the Watchlist confirm says when the show's rating and take go too", async () => {
  const { id } = await add();
  await dal.setFavouriteEpisode?.({ id, ...first });
  const move = () => dal.setShowStatus(id, "watchlist");
  expect(await move()).toMatchObject({ ok: false, error: "confirm-needed", clearsRating: true }); // added with an 8
  expect(await move()).not.toHaveProperty("clearsTake");
  await dal.saveEntryField(id, "take", "Kept me up.");
  expect(await move()).toMatchObject({ clearsRating: true, clearsTake: true });
  await dal.saveEntryField(id, "rating", "0"); // a rating of 0.0 is still a rating
  expect(await move()).toMatchObject({ clearsRating: true, clearsTake: true });
  await dal.saveEntryField(id, "rating", null);
  expect(await move()).toMatchObject({ clearsTake: true });
  expect(await move()).not.toHaveProperty("clearsRating");
});

test("F6 AC8 a failed Watchlist move rolls back all progress and favourites", async () => {
  const { id } = await add();
  await dal.rateEpisode({ id, ...last, rating: "8" });
  await dal.rateSeason({ id, ...firstSeason, rating: "9" });
  await dal.setFavouriteEpisode?.({ id, ...first });
  await dal.setFavouriteSeason?.({ id, ...firstSeason });
  const untick = await dal.untickEpisode({ id, ...last });
  await dal.setFavouriteSeason?.({ id, ...seasonTwo });
  if (!untick.ok && untick.error === "confirm-needed") {
    expect.soft(await dal.untickEpisode({ id, ...last, confirmation: untick.confirmation })).toMatchObject({
      ok: false, error: "confirm-needed", confirmation: { progressRevision: 5 },
    });
  }
  const prompt = {
    ok: false, error: "confirm-needed", tickCount: 1, episodeRatingCount: 1, seasonRatingCount: 1,
    clearsRating: true, clearsFavourites: true, progressRevision: 5, headerRevision: 0,
  };
  expect.soft(await dal.setShowStatus(id, "watchlist")).toEqual(prompt);
  await pg.exec(`
    CREATE FUNCTION reject_watchlist_move() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture Watchlist move failed'; END $$;
    CREATE TRIGGER reject_watchlist_move BEFORE UPDATE ON entries FOR EACH ROW
    WHEN (NEW.status = 'watchlist') EXECUTE FUNCTION reject_watchlist_move();
  `);
  try {
    await expect.soft(dal.setShowStatus(id, "watchlist", 5, 0)).rejects.toThrow();
    expect.soft(await storedEntry(id)).toMatchObject({
      status: "watching", favouriteEpisodeTmdbId: 1100, favouriteSeasonTmdbId: 502, progressRevision: 5,
    });
    expect.soft(await ticks(id)).toMatchObject([{ rating: 80 }]);
    expect.soft(await ratings(id)).toMatchObject([{ rating: 90 }]);
  } finally {
    await pg.exec("DROP TRIGGER reject_watchlist_move ON entries; DROP FUNCTION reject_watchlist_move()");
  }
  expect.soft(await dal.setShowStatus(id, "watchlist", 5, 0)).toMatchObject({
    ok: true, entry: { status: "watchlist", favouriteEpisodeTmdbId: null, favouriteSeasonTmdbId: null, progressRevision: 6 },
  });
  expect.soft(await ticks(id)).toEqual([]);
  expect.soft(await ratings(id)).toEqual([]);
});

function failSecondSeason() {
  fetchCatalog.mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/season/2") || url.searchParams.get("append_to_response")?.includes("season/2")) {
      return new Response(null, { status: 503 });
    }
    return tmdbReply(input);
  });
}

const summaryKey = `mytake-show-seasons:${show.tmdbId}`;

async function addWithEvictedSummary() {
  const { id } = await add();
  await getCache().delete(summaryKey);
  fetchCatalog.mockClear();
  return id;
}

function catalogRequests() {
  return fetchCatalog.mock.calls.map(([input]) => {
    const url = new URL(String(input));
    return [url.pathname, url.searchParams.get("append_to_response")] as const;
  });
}

test.each([
  { action: "tickEpisodeAction", fields: first, saved: aired.slice(0, 1), requests: [["/3/tv/101/season/1", null]] },
  { action: "markSeasonWatchedAction", fields: seasonTwo, saved: aired.slice(2), requests: [["/3/tv/101/season/2", null]] },
  { action: "tickUpToHereAction", fields: last, saved: aired, requests: [["/3/tv/101", "season/1,season/2"]] },
] as const)("$action saves aired ticks with an empty membership cache", async ({ action, fields, saved, requests }) => {
  const id = await addWithEvictedSummary();

  expect.soft(await actions[action](form({ id, ...fields })))
    .toMatchObject({ ok: true, entry: { progressRevision: 1 } });
  expect.soft(await tickNumbers(id)).toEqual(saved);
  expect.soft(catalogRequests().slice(0, 1 + requests.length)).toEqual([["/3/tv/101", null], ...requests]);
  expect.soft(await getCache().get(summaryKey)).toContainEqual({ id: 501, seasonNumber: 1, episodeCount: 3 });
});

test("rateSeasonAction saves a rating with an empty membership cache", async () => {
  const id = await addWithEvictedSummary();

  expect.soft(await actions.rateSeasonAction(form({ id, ...seasonTwo, rating: "7.5" })))
    .toMatchObject({ ok: true, entry: { progressRevision: 1 } });
  expect.soft(await ratings(id)).toMatchObject([{ tmdbSeasonId: 502, seasonNumber: 2, rating: 75 }]);
  expect.soft(catalogRequests()).toEqual([["/3/tv/101", null], ["/3/tv/101/season/2", null]]);
});

test("S2 an empty membership cache refuses bulk ticks for a missing season before requesting episodes", async () => {
  const id = await addWithEvictedSummary();

  expect.soft(await dal.tickUpToHere({ id, ...last, seasonNumber: 40 })).toEqual(invalid);
  expect.soft(await ticks(id)).toEqual([]);
  expect.soft(catalogRequests()).toEqual([["/3/tv/101", null]]);
});

test("a progress write reports title-unavailable when TMDB cannot refill membership", async () => {
  const id = await addWithEvictedSummary();
  fetchCatalog.mockResolvedValue(new Response(null, { status: 503 }));

  expect.soft(await actions.tickEpisodeAction(form({ id, ...first }))).toEqual(unavailable);
  expect.soft(await ticks(id)).toEqual([]);
  expect.soft(catalogRequests()).toEqual([["/3/tv/101", null]]);
});

test("AC2 single tick and untick preserve the other aired ticks in season and episode order", async () => {
  const { id } = await add();
  const before = Date.now();
  expect(await actions.tickEpisodeAction(form({ id, ...last })))
    .toMatchObject({ ok: true, entry: { status: "watching", progressRevision: 1 } });
  expect(revalidatePath.mock.calls).toEqual([["/library"], [`/shows/${id}`]]);
  expect(await dal.tickEpisode({ id, ...first }))
    .toMatchObject({ ok: true, entry: { status: "watching", progressRevision: 2 } });
  const rows = await ticks(id);
  expect(rows.map(({ seasonNumber, episodeNumber, tmdbEpisodeId }) => [seasonNumber, episodeNumber, tmdbEpisodeId]))
    .toEqual([[1, 1, 1100], [2, 2, 1201]]);
  for (const row of rows) {
    const verifiedAt = row.verifiedAt?.getTime();
    expect(verifiedAt).toBeGreaterThanOrEqual(before);
    expect(verifiedAt).toBeLessThanOrEqual(Date.now());
  }
  expect(catalogRequests().map(([path]) => path).filter((path) => path.includes("/season/"))).toEqual([
    "/3/tv/101/season/2", "/3/tv/101/season/1",
  ]);

  expect(await dal.tickEpisode({ id, ...last })).toMatchObject({ ok: true, entry: { progressRevision: 2 } });
  expect(await ticks(id)).toEqual(rows);
  expect(await actions.untickEpisodeAction(form({ id, ...last })))
    .toMatchObject({ ok: true, entry: { status: "watching", progressRevision: 3 } });
  expect(await ticks(id)).toEqual([rows[0]]);
  expect(await dal.untickEpisode({ id, ...last })).toMatchObject({ ok: true, entry: { progressRevision: 3 } });
});

test("AC3 ticking a Watchlist show moves it to Watching using the status after TMDB returns", async () => {
  const { id } = await add();
  const started = Promise.withResolvers<void>();
  const response = Promise.withResolvers<Response>();
  fetchCatalog.mockImplementationOnce(() => {
    started.resolve();
    return response.promise;
  });
  const pending = dal.tickEpisode({ id, ...first });
  await Promise.race([started.promise, pending]);
  expect(await dal.updateEntry({ id, status: "watchlist", progressRevision: 0, headerRevision: 0 })).toMatchObject({ ok: true });
  response.resolve(tmdbReply(`https://api.themoviedb.org/3/tv/${show.tmdbId}/season/1`));
  expect(await pending).toMatchObject({ ok: true, entry: { status: "watching", progressRevision: 1 } });
  expect(await tickNumbers(id)).toEqual([[1, 1]]);
});

test.each([
  ["tickEpisode", last], ["markSeasonWatched", seasonTwo], ["tickUpToHere", last], ["tickUpToSeason", seasonTwo],
] as const)("L1 AC1 unticking reopens a Watched show and %s restores Watched on the final tick", async (write, fields) => {
  const { id } = await add("watched");
  expect(await dal.untickEpisode({ id, ...last }))
    .toMatchObject({ ok: true, entry: { status: "watching", progressRevision: 2 } });
  expect(await tickNumbers(id)).toEqual(aired.slice(0, -1));
  expect(await dal[write]({ id, ...fields }))
    .toMatchObject({ ok: true, entry: { status: "watched", progressRevision: 3 } });
  expect(await tickNumbers(id)).toEqual(aired);
});

test.each([
  ["tickEpisode", first], ["markSeasonWatched", firstSeason], ["tickUpToHere", first], ["tickUpToSeason", firstSeason],
] as const)("L1 AC1 %s saves through a later-season outage and preserves a started status", async (write, fields) => {
  const watched = await add("watched");
  const watching = await add("watching", longShow);
  // Keep a legacy Watched entry with gaps to exercise the fallback in both directions.
  await db.delete(episodeTicks).where(eq(episodeTicks.entryId, watched.id));
  failSecondSeason();

  expect(await dal[write]({ id: watching.id, ...fields })).toMatchObject({
    ok: true, entry: { status: "watching", progressRevision: 1 },
  });
  expect(await dal[write]({ id: watched.id, ...fields })).toMatchObject({
    ok: true, entry: { status: "watched", progressRevision: 2 },
  });
  expect(await tickNumbers(watching.id)).toContainEqual([1, 1]);
  expect(await tickNumbers(watched.id)).toContainEqual([1, 1]);
  expect(await dal.untickEpisode({ id: watched.id, ...first })).toMatchObject({
    ok: true, entry: { status: "watching", progressRevision: 3 },
  });
  expect(await tickNumbers(watched.id)).not.toContainEqual([1, 1]);
});

test("L1 AC1 a known gap reopens a Watched show when a tick actually saves", async () => {
  const watched = await add("watched");
  await db.delete(episodeTicks).where(eq(episodeTicks.entryId, watched.id));

  expect(await dal.tickEpisode({ id: watched.id, ...first })).toMatchObject({
    ok: true, entry: { status: "watching", progressRevision: 2 },
  });
});

test("L1 AC1 failed and no-op progress writes leave the status and revision alone", async () => {
  const entry = await add("watched");
  const { id } = entry;
  const saved = await ticks(id);
  failSecondSeason();

  expect(await dal.tickEpisode({ id, ...first })).toEqual({ ok: true, entry, coverage: [{ tmdbEpisodeId: 1100, tick: { tmdbEpisodeId: 1100, seasonNumber: 1, episodeNumber: 1 }, observedAt: expect.any(Date) }] });
  expect(await dal.untickEpisode({ id, seasonNumber: 1, tmdbEpisodeId: 1101 })).toEqual({ ok: true, entry, coverage: [{ tmdbEpisodeId: 1101, tick: null, observedAt: null }] });
  expect(await dal.tickEpisode({ id, ...last })).toEqual(unavailable);
  expect(await dal.getEntry(id)).toMatchObject(entry);
  expect(await ticks(id)).toEqual(saved);
});

test.each([
  ["one aired episode", "watched"], ["more aired episodes", "watching"], ["a failed season", "watching"],
] as const)("L1 AC2 a Watchlist tick with %s moves to %s", async (scenario, status) => {
  if (scenario === "one aired episode") {
    fetchCatalog.mockImplementation(async (input) => tmdbReply(input, [season(1, [past, future]), season(0, [past])]));
  }
  const { id } = await add("watchlist");
  if (scenario === "a failed season") failSecondSeason();

  expect(await dal.tickEpisode({ id, ...first })).toMatchObject({ ok: true, entry: { status, progressRevision: 1 } });
  expect(await tickNumbers(id)).toEqual([[1, 1]]);
});

test("L1 AC2 a single bulk tick can finish a Watchlist show", async () => {
  const { id } = await add("watchlist");
  expect(await dal.tickUpToHere({ id, ...last })).toMatchObject({
    ok: true, entry: { status: "watched", progressRevision: 1 },
  });
  expect(await tickNumbers(id)).toEqual(aired);
});

test("L1 AC2 marking a season with no aired regular episodes leaves the show on Watchlist", async () => {
  const entry = await add("watchlist");
  expect(await dal.markSeasonWatched({ id: entry.id, seasonNumber: 3, tmdbSeasonId: 503 }))
    .toEqual({ ok: true, entry, coverage: [] });
  expect(await ticks(entry.id)).toEqual([]);
});

test.each(["DAL", "actions"] as const)("L1 AC3 %s refuses Watching on a fully ticked show atomically", async (path) => {
  const entry = await add("watched");
  const { id } = entry;
  const savedTicks = await ticks(id);
  const edit = { id, status: "watching", rating: "9.2", take: "Must not save" };
  if (path === "DAL") {
    expect.soft(await dal.updateEntry(edit)).toEqual(caughtUp);
    expect.soft(await dal.setShowStatus(id, "watching")).toEqual(caughtUp);
  } else {
    expect.soft(await actions.updateEntryAction(form(edit))).toEqual(caughtUp);
    expect.soft(await actions.setShowStatusAction(id, "watching")).toEqual(caughtUp);
    expect.soft(revalidatePath).not.toHaveBeenCalled();
  }
  expect.soft(await dal.getEntry(id)).toMatchObject(entry);
  expect.soft(await ticks(id)).toEqual(savedTicks);
});

test("L1 AC3 Watching remains available for a film and a show with an aired gap", async () => {
  const filmEntry = await add("watched", film);
  expect(await dal.updateEntry({ id: filmEntry.id, status: "watching" }))
    .toMatchObject({ ok: true, entry: { status: "watching" } });
  const { id } = await add("watched");
  await dal.untickEpisode({ id, ...last });
  expect(await dal.updateEntry({ id, status: "watching", take: "Back next week" }))
    .toMatchObject({ ok: true, entry: { status: "watching", take: "Back next week", progressRevision: 2 } });
});

test("L1 AC3 refuses a Watching save if it cannot check existing ticks", async () => {
  const entry = await add("watched");
  failSecondSeason();

  expect(await dal.setShowStatus(entry.id, "watching")).toEqual(unavailable);
  expect(await dal.getEntry(entry.id)).toMatchObject(entry);
  expect(await tickNumbers(entry.id)).toEqual(aired);
});

test("L1 AC3 Watching checks ticks saved while the catalogue is loading", async () => {
  const { id } = await add("watched");
  await dal.untickEpisode({ id, ...last });
  // Model a Watched entry with a gap discovered before the next sweep.
  await db.update(entries).set({ status: "watched" }).where(eq(entries.id, id));
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  fetchCatalog.mockImplementationOnce(async (input) => {
    started.resolve();
    await release.promise;
    return tmdbReply(input);
  });
  const pending = dal.updateEntry({ id, status: "watching", take: "Stale edit" });
  try {
    expect(await Promise.race([pending.then(() => false), started.promise.then(() => true)])).toBe(true);
    await dal.tickEpisode({ id, ...last });
  } finally {
    release.resolve();
  }

  expect(await pending).toEqual(caughtUp);
  expect(await dal.getEntry(id)).toMatchObject({ status: "watched", take: null, progressRevision: 3 });
  expect(await tickNumbers(id)).toEqual(aired);
});

test("AC5 mark season and tick up to here take only aired regular episodes and are idempotent", async () => {
  const { id } = await add("watchlist");
  const mark = { id, seasonNumber: 1, tmdbSeasonId: 501 };
  expect(await actions.markSeasonWatchedAction(form(mark)))
    .toMatchObject({ ok: true, entry: { status: "watching", progressRevision: 1 } });
  expect(await tickNumbers(id)).toEqual(aired.slice(0, 2));
  expect(await dal.markSeasonWatched(mark)).toMatchObject({ ok: true, entry: { progressRevision: 1 } });

  const target = { id, seasonNumber: 2, tmdbEpisodeId: 1200 };
  expect(await actions.tickUpToHereAction(form(target)))
    .toMatchObject({ ok: true, entry: { status: "watching", progressRevision: 2 } });
  expect(await tickNumbers(id)).toEqual(aired.slice(0, 3));
  expect(await dal.tickUpToHere(target)).toMatchObject({ ok: true, entry: { progressRevision: 2 } });

  expect(await dal.tickEpisode({ id, seasonNumber: 2, tmdbEpisodeId: 1202 })).toEqual(invalid);
  expect(await dal.tickUpToHere({ id, seasonNumber: 1, tmdbEpisodeId: 1101 })).toEqual(invalid);
  expect(await dal.markSeasonWatched({ id, seasonNumber: 0, tmdbSeasonId: 500 })).toEqual(invalid);
  expect(await tickNumbers(id)).toEqual(aired.slice(0, 3));
});

test("L2 AC6 Untick from here removes the current TMDB range by ID and keeps unlisted ticks", async () => {
  const firstSeasonList = season(1, [past, past]);
  const laterSeasonList = season(3, Array<string>(5).fill(past));
  fetchCatalog.mockImplementation(async (input) => tmdbReply(input, [
    firstSeasonList, season(2, Array<string>(8).fill(past)), laterSeasonList,
  ]));
  const { id } = await add("watched");
  const before = await ticks(id);
  expect(before).toHaveLength(15);
  expect(before.at(-1)).toMatchObject({ seasonNumber: 3, episodeNumber: 5 });
  // TMDB drops old S2E8 and S3E5, then moves old S1E2 to S3E5.
  const currentLaterSeason = {
    ...laterSeasonList,
    episodes: laterSeasonList.episodes.map((episode) => episode.episode_number === 5
      ? { ...episode, id: 1101 } : episode),
  };
  fetchCatalog.mockImplementation(async (input) => {
    const appended = new URL(String(input)).searchParams.get("append_to_response");
    if (appended?.includes("season/1")) return new Response(null, { status: 503 });
    return tmdbReply(input, [season(1, [past]), season(2, Array<string>(7).fill(past)), currentLaterSeason]);
  });
  const input = form({ id, seasonNumber: 2, tmdbEpisodeId: 1205 });

  const result = await actions.untickFromHereAction(input);
  const deletedIds = [1101, 1205, 1206, 1300, 1301, 1302, 1303];
  expect.soft(result).toMatchObject({
    ok: true, entry: { status: "watching", progressRevision: 2 },
    deletedTmdbEpisodeIds: expect.arrayContaining(deletedIds),
  });
  if (!result.ok) throw new Error("Untick from Here failed");
  expect.soft(result.deletedTmdbEpisodeIds).toHaveLength(deletedIds.length);
  const kept = before.filter(({ tmdbEpisodeId }) => [1100, 1200, 1201, 1202, 1203, 1204, 1207, 1304].includes(tmdbEpisodeId));
  expect(await ticks(id)).toEqual(kept);
  expect(revalidatePath.mock.calls).toEqual([["/library"], [`/shows/${id}`]]);
  expect(await actions.untickFromHereAction(input)).toEqual({ ...result, deletedTmdbEpisodeIds: [] });
  expect(await ticks(id)).toEqual(kept);
});

test("L2 AC6 a failed season inside the untick range leaves all progress intact", async () => {
  const entry = await add("watched");
  const before = await ticks(entry.id);
  failSecondSeason();

  expect(await actions.untickFromHereAction(form({ id: entry.id, ...first }))).toEqual(unavailable);
  expect(await dal.getEntry(entry.id)).toMatchObject(entry);
  expect(await ticks(entry.id)).toEqual(before);
  expect(revalidatePath).not.toHaveBeenCalled();
});

test("L2 AC7 Tick up to season on an unopened show saves only aired regular episodes through that season", async () => {
  fetchCatalog.mockImplementation(async (input) => tmdbReply(input, [
    ...seasons.filter(({ season_number }) => season_number !== 3), season(3, [past, future]),
  ]));
  const { id } = await add("watchlist");

  const result = await dal.tickUpToSeason({ id, ...seasonTwo });
  expect(result).toMatchObject({ ok: true, entry: { status: "watching", progressRevision: 1 } });
  expect(await tickNumbers(id)).toEqual(aired);
  expect(await dal.tickUpToSeason({ id, ...seasonTwo })).toEqual({ ...result, coverage: [
    [1100, 1, 1], [1102, 1, 3], [1200, 2, 1], [1201, 2, 2],
  ].map(([tmdbEpisodeId, seasonNumber, episodeNumber]) => ({ tmdbEpisodeId, tick: { tmdbEpisodeId, seasonNumber, episodeNumber }, observedAt: expect.any(Date) })) });

  expect(await actions.tickUpToSeasonAction(form({ id, seasonNumber: 3, tmdbSeasonId: 503 })))
    .toMatchObject({ ok: true, entry: { status: "watched", progressRevision: 2 } });
  expect(await tickNumbers(id)).toEqual([...aired, [3, 1]]);
  expect(revalidatePath.mock.calls).toEqual([["/library"], [`/shows/${id}`]]);
});

test("L2 AC7 an empty aired range leaves an unopened show on Watchlist", async () => {
  fetchCatalog.mockImplementation(async (input) => tmdbReply(input, [
    season(0, [past]), season(1, [future]), season(2, [null]),
  ]));
  const entry = await add("watchlist");

  expect(await dal.tickUpToSeason({ id: entry.id, ...seasonTwo })).toEqual({ ok: true, entry, coverage: [] });
  expect(await ticks(entry.id)).toEqual([]);
});

test("L2 AC7 a Watchlist show starts when the selected range loads and the full catalogue fails", async () => {
  const { id } = await add("watchlist");
  failSecondSeason();

  expect(await dal.tickUpToSeason({ id, ...firstSeason }))
    .toMatchObject({ ok: true, entry: { status: "watching", progressRevision: 1 } });
  expect(await tickNumbers(id)).toEqual(aired.slice(0, 2));
});

test("R9 marking a partially ticked show Watched fills every aired tick from id-less appended seasons", async () => {
  const { id } = await add();
  expect(await dal.tickEpisode({ id, ...first })).toMatchObject({ ok: true });

  expect(await actions.updateEntryAction(form({ id, status: "watched" })))
    .toMatchObject({ ok: true, entry: { status: "watched", progressRevision: 2 } });
  expect((await ticks(id)).map(({ tmdbEpisodeId }) => tmdbEpisodeId)).toEqual([1100, 1102, 1200, 1201]);
});

test("AC6 add and edit as Watched fill aired ticks, and an already Watched edit does no TMDB work", async () => {
  const added = await actions.addEntryAction(form({ ...show, status: "watched" }));
  expect(added).toMatchObject({ ok: true, entry: { status: "watched", progressRevision: 1 } });
  if (!added.ok) throw new Error("Watched add failed");
  expect(await tickNumbers(added.entry.id)).toEqual(aired);

  const second = await add("watching", longShow);
  expect(await actions.updateEntryAction(form({ id: second.id, status: "watched", take: "Finished" })))
    .toMatchObject({ ok: true, entry: { status: "watched", take: "Finished", progressRevision: 1 } });
  const longTicks = await ticks(second.id);
  expect(longTicks).toHaveLength(1100);
  expect(longTicks.at(-1)).toMatchObject({ seasonNumber: 41, episodeNumber: 20 });
  expect(batches().map((parts) => parts.length)).toEqual([3, 20, 20, 1]);
  expect(batches().slice(1).flat()).toEqual(longSeasons.map(({ season_number }) => `season/${season_number}`));

  fetchCatalog.mockClear().mockResolvedValue(new Response(null, { status: 503 }));
  expect(await dal.updateEntry({ id: second.id, status: "watched", rating: "9.1", take: "New take" }))
    .toMatchObject({ ok: true, entry: { status: "watched", rating: 91, take: "New take", progressRevision: 1 } });
  expect(await dal.addEntry({ ...show, status: "watched" })).toMatchObject({ ok: true, entry: added.entry });
  expect(fetchCatalog).not.toHaveBeenCalled();
  expect(await ticks(second.id)).toEqual(longTicks);
});

test("AC6 a missing final appended season leaves both a failed add and a failed edit untouched", async () => {
  const edit = await add("watching", longShow);
  fetchCatalog.mockImplementation(async (input) => {
    const response = tmdbReply(input);
    if (!new URL(String(input)).searchParams.get("append_to_response")?.includes("season/41")) return response;
    const body = await response.json();
    delete body["season/41"];
    return Response.json(body);
  });
  expect(await dal.updateEntry({ id: edit.id, status: "watched", rating: "9", take: "Uncommitted" })).toEqual(unavailable);
  expect(await dal.getEntry(edit.id)).toMatchObject(edit);
  expect(await ticks(edit.id)).toEqual([]);

  requestHeaders = other;
  revalidatePath.mockClear();
  expect(await actions.addEntryAction(form({ ...longShow, status: "watched" }))).toEqual(unavailable);
  expect(await db.select().from(entries)).toEqual([edit]);
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(batches().map((parts) => parts.length)).toEqual([20, 20, 1, 20, 20, 1]);
});

test("AC6 an expired bulk deadline aborts the remaining batch and makes no edit", async () => {
  const { id } = await add("watching", longShow);
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  fetchCatalog.mockImplementation(async (input, options) => {
    if (!new URL(String(input)).searchParams.get("append_to_response")?.includes("season/41")) {
      return tmdbReply(input);
    }
    return new Promise<Response>((_, reject) => {
      options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
      deadline.abort();
    });
  });
  try {
    expect(await actions.updateEntryAction(form({ id, status: "watched" }))).toEqual(unavailable);
    expect(await dal.getEntry(id)).toMatchObject({ status: "watching", progressRevision: 0 });
    expect(await ticks(id)).toEqual([]);
  } finally {
    timeout.mockRestore();
  }
});

test("Watchlist reset requires fresh confirmation and L3 AC9 clears the submitted take", async () => {
  const { id } = await add("watched");
  await dal.rateSeason({ id, ...seasonTwo, rating: "7.5" });
  const reset = { id, status: "watchlist", take: "Reset" };
  revalidatePath.mockClear();
  const prompt = { ok: false, error: "confirm-needed", tickCount: 4, seasonRatingCount: 1, episodeRatingCount: 0, clearsRating: true, progressRevision: 2, headerRevision: 0 };
  expect(await actions.updateEntryAction(form(reset))).toEqual(prompt);
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(await dal.getEntry(id)).toMatchObject({ status: "watched", take: null, progressRevision: 2 });
  expect(await tickNumbers(id)).toEqual(aired);

  await actions.rateSeasonAction(form({ id, ...seasonTwo, rating: "8.2" }));
  expect(await dal.updateEntry({ ...reset, progressRevision: prompt.progressRevision, headerRevision: prompt.headerRevision })).toEqual({ ...prompt, progressRevision: 3 });
  expect(await ratings(id)).toMatchObject([{ rating: 82 }]);
  expect(await dal.getEntry(id)).toMatchObject({ status: "watched", take: null, progressRevision: 3 });
  expect(await tickNumbers(id)).toEqual(aired);

  const confirmed = form({ ...reset, progressRevision: 3, headerRevision: 0 });
  expect(await actions.updateEntryAction(confirmed)).toMatchObject({
    ok: true, entry: { status: "watchlist", take: null, rating: null, progressRevision: 4 },
  });
  expect(await ticks(id)).toEqual([]);
  expect(await ratings(id)).toEqual([]);
  expect(await actions.updateEntryAction(confirmed)).toMatchObject({ ok: true, entry: { progressRevision: 4 } });
});

test("AC8 season ratings store independent integer tenths and null removes the rating", async () => {
  const { id } = await add("watchlist");
  const input = { id, ...seasonTwo };
  expect(await dal.rateSeason({ ...input, rating: "7.5" })).toEqual(invalid);
  await dal.updateEntry({ id, status: "watching", rating: "8" });

  expect(await actions.rateSeasonAction(form({ ...input, rating: "7.5" })))
    .toMatchObject({ ok: true, entry: { status: "watching", rating: 80, progressRevision: 1 } });
  const row = (await ratings(id))[0];
  expect(row).toMatchObject({ entryId: id, tmdbSeasonId: 502, seasonNumber: 2, rating: 75, verifiedAt: expect.any(Date) });
  expect(await dal.rateSeason({ ...input, rating: "7.5" })).toMatchObject({ ok: true, entry: { progressRevision: 1 } });
  expect(await ratings(id)).toMatchObject([{ id: row.id, rating: 75, updatedAt: row.updatedAt }]);
  expect((await ratings(id))[0].verifiedAt!.getTime()).toBeGreaterThanOrEqual(row.verifiedAt!.getTime());

  await dal.updateEntry({ id, status: "watched", rating: "8" });
  expect(await dal.rateSeason({ ...input, rating: "0" }))
    .toMatchObject({ ok: true, entry: { status: "watched", rating: 80, progressRevision: 3 } });
  expect(await ratings(id)).toMatchObject([{ rating: 0 }]);
  expect(await dal.rateSeason({ id, seasonNumber: 0, tmdbSeasonId: 500, rating: "10" })).toEqual(invalid);
  expect(await dal.rateSeason({ id, seasonNumber: 3, tmdbSeasonId: 503, rating: "10" })).toEqual(invalid);

  expect(await dal.rateSeason({ ...input, rating: null })).toMatchObject({ ok: true, entry: { progressRevision: 4 } });
  expect(await ratings(id)).toEqual([]);
  expect(await actions.rateSeasonAction(form({ ...input, rating: "" })))
    .toMatchObject({ ok: true, entry: { progressRevision: 4 } });
});

test.each(["watching", "watched"] as const)("F6 AC1 saves integer tenths on a %s show's tick once", async (status) => {
  const entry = await add(status);
  const { id } = entry;
  const fields = { id, ...first, rating: "8.5" };
  const before = await ticks(id);
  const saved = await actions.rateEpisodeAction(form(fields));
  expect(saved).toMatchObject({ ok: true, entry: { status, rating: 80, progressRevision: entry.progressRevision + 1 } });
  const after = await ticks(id);
  expect(after).toHaveLength(status === "watching" ? 1 : before.length);
  expect(after[0]).toMatchObject({ entryId: id, userId: entry.userId, tmdbEpisodeId: 1100, rating: 85 });
  if (before.length) expect(after[0]).toEqual({ ...before[0], rating: 85 });
  expect(await dal.rateEpisode(fields)).toEqual({ ...saved, coverage: [{ tmdbEpisodeId: 1100, tick: { tmdbEpisodeId: 1100, seasonNumber: 1, episodeNumber: 1 }, observedAt: expect.any(Date) }] });
  expect(await ticks(id)).toEqual(after);
  expect(revalidatePath.mock.calls).toEqual([["/library"], [`/shows/${id}`]]);
});

test("F6 AC2 rating the last unticked aired episode completes the show in one revision", async () => {
  const { id } = await add();
  await dal.tickUpToHere({ id, seasonNumber: 2, tmdbEpisodeId: 1200 });
  expect(await dal.rateEpisode({ id, ...last, rating: "10" })).toMatchObject({
    ok: true, entry: { status: "watched", progressRevision: 2 },
  });
  expect(await tickNumbers(id)).toEqual(aired);
  expect((await ticks(id)).at(-1)).toMatchObject({ tmdbEpisodeId: 1201, rating: 100 });
});

test("F6 AC3 clearing preserves the tick and leaves unticked episodes untouched", async () => {
  const { id } = await add();
  expect(await dal.rateEpisode({ id, ...first, rating: "0" })).toMatchObject({ ok: true });
  const [rated] = await ticks(id);
  expect(rated).toMatchObject({ rating: 0 });
  expect(await actions.rateEpisodeAction(form({ id, ...first, rating: "" }))).toMatchObject({
    ok: true, entry: { status: "watching", progressRevision: 2 },
  });
  const [cleared] = await ticks(id);
  expect(cleared).toMatchObject({ id: rated.id, tickedAt: rated.tickedAt, rating: null });
  expect(await dal.rateEpisode({ id, ...first, rating: null })).toMatchObject({ ok: true, entry: { progressRevision: 2 } });
  expect(await dal.rateEpisode({ id, ...last, rating: null })).toMatchObject({ ok: true, entry: { progressRevision: 2 } });
  expect(await ticks(id)).toEqual([cleared]);
});

test("F6 AC4 single untick reports the score and asks again after another tab changes it", async () => {
  const { id } = await add("watched");
  const target = { id, ...last };
  const input = form(target);
  await dal.rateEpisode({ ...target, rating: "8.5" });
  const saved = await ticks(id);
  const confirmation = { ...target, operation: "untick" as const, progressRevision: 2, tickIds: [saved[3].id] };
  const prompt = { ok: false, error: "confirm-needed", episodeLabel: "S2E2", rating: 85, confirmation };
  expect(await actions.untickEpisodeAction(input)).toEqual(prompt);
  expect(await ticks(id)).toEqual(saved);
  expect(revalidatePath).not.toHaveBeenCalled();

  expect(await dal.rateEpisode({ ...target, rating: "0" })).toMatchObject({ ok: true, entry: { progressRevision: 3 } });
  expect(await dal.untickEpisode({ ...target, confirmation })).toEqual({
    ...prompt, rating: 0, confirmation: { ...confirmation, progressRevision: 3 },
  });
  expect((await ticks(id)).at(-1)).toMatchObject({ id: saved[3].id, rating: 0 });
  expect(await actions.untickEpisodeAction(input, { ...confirmation, progressRevision: 3 })).toMatchObject({
    ok: true, entry: { status: "watching", progressRevision: 4 },
  });
  expect(await ticks(id)).toEqual(saved.slice(0, 3));
  expect(revalidatePath.mock.calls).toEqual([["/library"], [`/shows/${id}`]]);
});

test("F6 AC4 bulk untick binds the entry, operation, anchor and full tick set even at the same count and revision", async () => {
  const { id } = await add("watched");
  const target = { id, seasonNumber: 1, tmdbEpisodeId: 1101 };
  const input = form(target);
  await dal.rateEpisode({ id, ...last, rating: "8.5" });
  const saved = await ticks(id);
  const tickIds = saved.slice(1).map(({ id }) => id).sort();
  const confirmation = { ...target, operation: "untick-from" as const, progressRevision: 2, tickIds };
  const prompt = { ok: false, error: "confirm-needed", episodeRatingCount: 1, confirmation };
  expect(await actions.untickFromHereAction(input)).toEqual(prompt);
  for (const changes of [
    { id: randomUUID() }, { operation: "untick" as const }, { tmdbEpisodeId: first.tmdbEpisodeId },
    { seasonNumber: 2 }, { tickIds: [tickIds[0], tickIds[0], tickIds[2]] },
  ]) {
    expect(await dal.untickFromHere({ ...target, confirmation: { ...confirmation, ...changes } })).toEqual(prompt);
  }
  expect(await ticks(id)).toEqual(saved);
  expect(revalidatePath).not.toHaveBeenCalled();

  // TMDB swaps S1E1 and S1E3 around the unticked anchor, with the rated tick still in range.
  const current = seasons.map((list) => list.season_number !== 1 ? list : {
    ...list, episodes: list.episodes.map((episode) => ({ ...episode, episode_number: 4 - episode.episode_number })),
  });
  fetchCatalog.mockImplementation(async (request) => tmdbReply(request, current));
  const changedIds = [saved[0].id, saved[2].id, saved[3].id].sort();
  const next = { ...confirmation, tickIds: changedIds };
  expect(await actions.untickFromHereAction(input, confirmation)).toEqual({
    ...prompt, confirmation: next,
  });
  expect(await ticks(id)).toEqual(saved);
  expect(await actions.untickFromHereAction(input, next)).toMatchObject({
    ok: true, entry: { status: "watching", progressRevision: 3 },
    deletedTmdbEpisodeIds: expect.arrayContaining([1100, 1200, 1201]),
  });
  expect((await ticks(id)).map(({ tmdbEpisodeId }) => tmdbEpisodeId)).toEqual([1102]);
});

test("F6 AC8 a Watchlist reset counts episode ratings and a rating-only change invalidates confirmation", async () => {
  const { id } = await add("watched");
  await dal.rateSeason({ id, ...seasonTwo, rating: "7.5" });
  const prompt = { ok: false, error: "confirm-needed", tickCount: 4, seasonRatingCount: 1, episodeRatingCount: 0, clearsRating: true, progressRevision: 2, headerRevision: 0 };
  expect.soft(await actions.setShowStatusAction(id, "watchlist")).toEqual(prompt);
  expect(await dal.rateEpisode({ id, ...first, rating: "0" })).toMatchObject({ ok: true });
  expect(await actions.setShowStatusAction(id, "watchlist", 2, 0)).toEqual({
    ...prompt, episodeRatingCount: 1, progressRevision: 3,
  });
  expect(await tickNumbers(id)).toEqual(aired);
  expect(await ratings(id)).toHaveLength(1);
  expect(await actions.setShowStatusAction(id, "watchlist", 3, 0)).toMatchObject({
    ok: true, entry: { status: "watchlist", rating: null, progressRevision: 4 },
  });
  expect(await ticks(id)).toEqual([]);
  expect(await ratings(id)).toEqual([]);
});

test("F6 AC1 and AC13 reject other accounts, Watchlist, movies, bad ratings and invalid episode membership", async () => {
  const { id } = await add();
  const target = { id, ...first, rating: "8.5" };
  const movie = await add("watching", film);
  requestHeaders = other;
  const notFound = { ok: false, error: "entry-not-found" };
  fetchCatalog.mockClear();
  expect(await dal.rateEpisode(target)).toEqual(notFound);
  expect(await actions.rateEpisodeAction(form({ ...target, rating: "" }))).toEqual(notFound);
  requestHeaders = owner;
  expect(await dal.rateEpisode({ ...target, id: movie.id })).toEqual(notFound);
  expect(fetchCatalog).not.toHaveBeenCalled();
  for (const change of [
    { id: "forged" }, { seasonNumber: 0, tmdbEpisodeId: 1000 }, { seasonNumber: 2, tmdbEpisodeId: 1100 },
    { tmdbEpisodeId: 0 }, { tmdbEpisodeId: 2_147_483_648 }, { tmdbEpisodeId: "1e3" },
    { tmdbEpisodeId: 1101 }, { seasonNumber: 2, tmdbEpisodeId: 1202 }, { tmdbEpisodeId: 9999 },
  ]) {
    expect(await dal.rateEpisode({ ...target, ...change })).toEqual(invalid);
    expect(await dal.rateEpisode({ ...target, ...change, rating: null })).toEqual(invalid);
  }
  for (const rating of ["-0.1", "10.1", "8.55", "8e0"]) {
    expect(await actions.rateEpisodeAction(form({ ...target, rating }))).toEqual(invalid);
  }
  expect(await dal.rateEpisode({ ...target, rating: undefined })).toEqual(invalid);
  expect(await dal.getEntry(id)).toMatchObject({ status: "watching", progressRevision: 0 });
  await dal.setShowStatus(id, "watchlist", 0, 0);
  expect(await actions.rateEpisodeAction(form(target))).toEqual(invalid);
  expect(await dal.rateEpisode({ ...target, rating: null })).toEqual(invalid);
  expect(await ticks(id)).toEqual([]);
  expect(revalidatePath).not.toHaveBeenCalled();
});

test("F6 AC13 a Watchlist reset during rating validation leaves no new tick or rating", async () => {
  const { id } = await add();
  await dal.tickEpisode({ id, ...first });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  fetchCatalog.mockImplementationOnce(async (request) => {
    started.resolve();
    await release.promise;
    return tmdbReply(request);
  });
  const pending = actions.rateEpisodeAction?.(form({ id, ...last, rating: "8.5" }));
  try {
    expect(pending).toBeDefined();
    expect(await Promise.race([pending!.then(() => false), started.promise.then(() => true)])).toBe(true);
    expect(await dal.setShowStatus(id, "watchlist", 1, 0)).toMatchObject({
      ok: true, entry: { status: "watchlist", progressRevision: 2 },
    });
  } finally {
    release.resolve();
  }
  expect(await pending).toEqual(invalid);
  expect(await dal.getEntry(id)).toMatchObject({ status: "watchlist", progressRevision: 2 });
  expect(await ticks(id)).toEqual([]);
  expect(revalidatePath).not.toHaveBeenCalled();
});

test("AC13 all writes refuse another account's entry before TMDB and reject films for episode writes", async () => {
  const showEntry = await add();
  const filmEntry = await add("watching", film);
  requestHeaders = other;
  const ownedByOther = { ok: false, error: "entry-not-found" };
  const { id } = showEntry;
  const writeActions = [
    [actions.tickEpisodeAction, first], [actions.untickEpisodeAction, first], [actions.untickFromHereAction, first],
    [actions.markSeasonWatchedAction, seasonTwo], [actions.tickUpToHereAction, first],
    [actions.tickUpToSeasonAction, seasonTwo],
    [actions.rateSeasonAction, { ...seasonTwo, rating: "10" }],
  ] as const;
  fetchCatalog.mockClear();
  revalidatePath.mockClear();
  for (const [write, fields] of writeActions) {
    expect(await write(form({ id, ...fields }))).toEqual(ownedByOther);
  }
  expect(await actions.updateEntryAction(form({ id, status: "watched" }))).toEqual(ownedByOther);
  expect(await actions.updateEntryAction(form({ id, status: "watchlist", progressRevision: 0 }))).toEqual(ownedByOther);
  requestHeaders = owner;
  for (const [write, fields] of writeActions) {
    expect(await write(form({ id: filmEntry.id, ...fields }))).toEqual(ownedByOther);
  }
  expect(fetchCatalog).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(await dal.getEntry(id)).toMatchObject(showEntry);
  expect(await ticks(id)).toEqual([]);
  expect(await ratings(id)).toEqual([]);
});

test("AC13 malformed ids, forged TMDB membership, out-of-range ratings and invalid revisions never write", async () => {
  const { id } = await add();
  for (const fields of [{ id: "forged" }, { seasonNumber: 0 }, { tmdbEpisodeId: 0 }, { tmdbEpisodeId: "1e3" },
    { tmdbEpisodeId: 2147483648 }, { tmdbEpisodeId: 999 }, { seasonNumber: 1, tmdbEpisodeId: 1200 }]) {
    expect(await actions.tickEpisodeAction(form({ id, ...first, ...fields }))).toEqual(invalid);
  }
  expect(await dal.untickEpisode({ id, ...first, tmdbEpisodeId: 1200 })).toEqual(invalid);
  expect(await actions.untickFromHereAction(form({ id, ...first, tmdbEpisodeId: 1200 }))).toEqual(invalid);
  expect(await actions.untickFromHereAction(form({ id, ...first, tmdbEpisodeId: "1e3" }))).toEqual(invalid);
  expect(await dal.tickUpToHere({ id, ...last, seasonNumber: 40 })).toEqual(invalid);
  expect(await dal.markSeasonWatched({ id, ...seasonTwo, tmdbSeasonId: 501 })).toEqual(invalid);
  expect(await actions.tickUpToSeasonAction(form({ id, ...seasonTwo, tmdbSeasonId: 501 }))).toEqual(invalid);
  expect(await actions.tickUpToSeasonAction(form({ id, ...seasonTwo, seasonNumber: 0 }))).toEqual(invalid);
  for (const fields of [{ tmdbSeasonId: -1 }, { tmdbSeasonId: 501 }, { rating: "10.1" },
    { rating: "-0.1" }, { rating: "0.01" }]) {
    expect(await dal.rateSeason({ id, ...seasonTwo, rating: "7", ...fields })).toEqual(invalid);
  }
  expect(await dal.updateEntry({ id, status: "watchlist", progressRevision: -1 })).toEqual(invalid);
  expect(await dal.getEntry(id)).toMatchObject({ status: "watching", progressRevision: 0 });
  expect(await ticks(id)).toEqual([]);
  expect(await ratings(id)).toEqual([]);
});

test("C1 status-only action keeps concurrent Watched edits and L3 AC9 clears them on confirmed Watchlist save", async () => {
  const { id } = await add();
  const started = Promise.withResolvers<void>();
  const details = Promise.withResolvers<void>();
  fetchCatalog.mockImplementationOnce((input) => {
    started.resolve();
    return details.promise.then(() => tmdbReply(input));
  });
  const pending = actions.setShowStatusAction?.(id, "watched")
    ?? actions.updateEntryAction(form({ id, status: "watched", rating: "8" }));
  await Promise.race([started.promise, pending]);
  await dal.updateEntry({ id, status: "watching", rating: "9.2", take: "Edited in another tab" });
  details.resolve();
  expect(await pending).toMatchObject({ ok: true, entry: {
    status: "watched", rating: 92, take: "Edited in another tab", progressRevision: 1,
  } });
  expect(await tickNumbers(id)).toEqual(aired);
  await dal.untickEpisode({ id, ...first });
  expect(await dal.getEntry(id)).toMatchObject({ status: "watching", progressRevision: 2 });
  await dal.rateSeason({ id, ...seasonTwo, rating: "7.5" });
  const prompt = { ok: false, error: "confirm-needed", tickCount: 3, seasonRatingCount: 1, episodeRatingCount: 0, clearsRating: true, clearsTake: true, progressRevision: 3, headerRevision: 1 };
  expect(await actions.setShowStatusAction(id, "watchlist")).toEqual(prompt);
  await dal.rateSeason({ id, ...seasonTwo, rating: "8.5" });
  expect(await actions.setShowStatusAction(id, "watchlist", 3, 1)).toEqual({ ...prompt, progressRevision: 4 });
  expect(await dal.getEntry(id)).toMatchObject({ status: "watching", rating: 92, take: "Edited in another tab" });
  expect(await actions.setShowStatusAction(id, "watchlist", 4, 1)).toMatchObject({ ok: true, entry: {
    status: "watchlist", rating: null, take: null, progressRevision: 5,
  } });
  expect(await dal.getEntry(id)).toMatchObject({ status: "watchlist", rating: null, take: null });
  expect(await ticks(id)).toEqual([]);
  expect(await ratings(id)).toEqual([]);
});

test.each(["watching", "watched"] as const)("L6 AC16 rating and take saves preserve %s show progress", async (status) => {
  const { id } = await add(status);
  if (status === "watching") await dal.tickEpisode({ id, ...first });
  await dal.updateEntry({ id, status, rating: "8", take: "Original take" });
  const before = await dal.getEntry(id);
  expect(before).toMatchObject({ status, rating: 80, take: "Original take", progressRevision: 1 });
  const beforeTicks = await ticks(id);
  expect(beforeTicks).not.toHaveLength(0);

  const rated = { ...before, rating: 0, headerRevision: before!.headerRevision + 1 };
  expect(await dal.saveEntryField(id, "rating", " 0.0 ")).toMatchObject({ ok: true, entry: { id, status, rating: 0 } });
  expect(await ticks(id)).toEqual(beforeTicks);
  expect(await dal.getEntry(id)).toEqual(rated);

  const take = " " + "x".repeat(497) + "🎬 ";
  const reviewed = { ...rated, take, headerRevision: rated.headerRevision + 1 };
  expect(await actions.saveEntryFieldAction(id, "take", take)).toMatchObject({ ok: true, entry: { id, status, take } });
  expect(await ticks(id)).toEqual(beforeTicks);
  expect(await dal.getEntry(id)).toEqual(reviewed);
  expect(revalidatePath.mock.calls).toEqual([["/library"], [`/shows/${id}`]]);
});

test.each([["blank", "", "  "], ["null", null, null]] as const)("%s field saves clear a started film's rating and take independently", async (_, rating, take) => {
  const { id, status } = await add("watched", film);
  await dal.updateEntry({ id, status, rating: "8", take: "Original take" });
  const before = await dal.getEntry(id);
  expect(before).toMatchObject({ status, rating: 80, take: "Original take" });

  expect(await actions.saveEntryFieldAction(id, "rating", rating)).toMatchObject({ ok: true, entry: { rating: null } });
  expect(await dal.getEntry(id)).toEqual({ ...before, rating: null, headerRevision: before!.headerRevision + 1 });
  expect(await actions.saveEntryFieldAction(id, "take", take)).toMatchObject({ ok: true, entry: { take: null } });
  expect(await dal.getEntry(id)).toEqual({ ...before, rating: null, take: null, headerRevision: before!.headerRevision + 2 });
  expect(revalidatePath.mock.calls).toEqual([["/library"], ["/library"]]);
});

test.each(["rating", "take"] as const)("L7 an omitted %s value is invalid and leaves the entry untouched", async (field) => {
  const { id, status } = await add("watched", film);
  await dal.updateEntry({ id, status, rating: "8", take: "Original take" });
  const before = await dal.getEntry(id);
  expect(before).toMatchObject({ rating: 80, take: "Original take" });

  // @ts-expect-error Exercise the action at runtime without its required third argument.
  expect.soft(await actions.saveEntryFieldAction(id, field)).toEqual(invalid);
  expect.soft(await dal.getEntry(id)).toEqual(before);
  expect.soft(await dal.saveEntryField(id, field, undefined)).toEqual(invalid);
  expect.soft(await dal.getEntry(id)).toEqual(before);
  expect(revalidatePath).not.toHaveBeenCalled();
});

test("L6 AC16 Watchlist refuses rating and take saves with a distinct result", async () => {
  const { id } = await add("watchlist");
  const before = await dal.getEntry(id);
  const refused = { ok: false, error: "on-watchlist" };
  expect(await dal.saveEntryField(id, "rating", "8")).toEqual(refused);
  expect(await actions.saveEntryFieldAction(id, "take", "A take")).toEqual(refused);
  expect(await dal.getEntry(id)).toEqual(before);
  expect(revalidatePath).not.toHaveBeenCalled();
});

test("L6 AC16 field saves reject invalid ratings, takes, ids and field names", async () => {
  const { id } = await add();
  const before = await dal.getEntry(id);
  for (const [field, value] of [
    ["rating", "7.55"], ["rating", "10.1"], ["rating", "-0.1"],
    ["take", "🎬".repeat(501)], ["take", "A\0take"],
  ] as const) {
    expect(await actions.saveEntryFieldAction(id, field, value)).toEqual(invalid);
  }
  expect(await dal.saveEntryField("invalid-id", "take", "A take")).toEqual(invalid);
  expect(await dal.saveEntryField(id, "status", "watched")).toEqual(invalid);
  expect(await dal.getEntry(id)).toEqual(before);
  expect(revalidatePath).not.toHaveBeenCalled();
});

test("L6 AC16 another account cannot save either field", async () => {
  const { id } = await add();
  const before = await dal.getEntry(id);
  requestHeaders = other;
  const refused = { ok: false, error: "entry-not-found" };
  expect(await dal.saveEntryField(id, "rating", "9.5")).toEqual(refused);
  expect(await actions.saveEntryFieldAction(id, "take", "A take")).toEqual(refused);
  requestHeaders = owner;
  expect(await dal.getEntry(id)).toEqual(before);
  expect(revalidatePath).not.toHaveBeenCalled();
});

test("L6 AC16 a signed-out field save requires a session", async () => {
  const { id } = await add();
  requestHeaders = new Headers();
  await expect(actions.saveEntryFieldAction(id, "rating", "9.5")).rejects.toThrow("Unauthorized");
  expect(revalidatePath).not.toHaveBeenCalled();
});

test.each(["watched", "mark-season", "tick-up-to", "rate-season"] as const)(
  "C4 %s renews copies it observes without incrementing revision for copy changes",
  async (operation) => {
    const { id } = await add("watched");
    await dal.rateSeason({ id, ...seasonTwo, rating: "7.5" });
    // An F5-era entry can already have all the ticks while still Watching.
    await db.update(entries).set({ status: "watching" }).where(eq(entries.id, id));
    const old = new Date("2000-01-01");
    await db.update(episodeTicks).set({ verifiedAt: old });
    await db.update(seasonRatings).set({ verifiedAt: old });
    const writes = {
      watched: () => dal.updateEntry({ id, status: "watched" }),
      "mark-season": () => dal.markSeasonWatched({ id, ...seasonTwo }),
      "tick-up-to": () => dal.tickUpToHere({ id, ...last }),
      "rate-season": () => dal.rateSeason({ id, ...seasonTwo, rating: "7.5" }),
    };
    expect(await writes[operation]()).toMatchObject({ ok: true, entry: {
      status: operation === "watched" ? "watched" : "watching", progressRevision: 2,
    } });
    const copies = (await ticks(id)).filter(({ seasonNumber }) => seasonNumber === 2);
    for (const copy of copies) expect.soft(copy.verifiedAt?.getTime()).toBeGreaterThan(old.getTime());
    expect.soft((await ratings(id))[0].verifiedAt?.getTime()).toBeGreaterThan(old.getTime());
  },
);

test("S2 a foreign show_id cannot tick an otherwise matching episode", async () => {
  const { id } = await add();
  fetchCatalog.mockImplementation(async (input) => {
    const response = tmdbReply(input);
    if (!new URL(String(input)).pathname.endsWith("/season/1")) return response;
    const body = await response.json();
    body.episodes.find(({ id }: { id: number }) => id === first.tmdbEpisodeId).show_id = longShow.tmdbId;
    return Response.json(body);
  });
  expect.soft(await dal.tickEpisode({ id, ...first })).toMatchObject({ ok: false });
  expect.soft(await ticks(id)).toEqual([]);
});

test("L3 an outage inside the tick range refuses the entire write", async () => {
  const entry = await add();
  await dal.tickEpisode({ id: entry.id, ...first });
  const before = await dal.getEntry(entry.id);
  const beforeTicks = await ticks(entry.id);
  failSecondSeason();

  expect(await actions.tickUpToSeasonAction(form({ id: entry.id, ...seasonTwo }))).toEqual(unavailable);
  expect(await dal.getEntry(entry.id)).toEqual(before);
  expect(await ticks(entry.id)).toEqual(beforeTicks);
  expect(revalidatePath).not.toHaveBeenCalled();
});

test("L3 an outage outside the tick range saves the ticks and leaves status Watching", async () => {
  const { id } = await add();
  failSecondSeason();

  expect(await actions.tickUpToSeasonAction(form({ id, ...firstSeason })))
    .toMatchObject({ ok: true, entry: { status: "watching", progressRevision: 1 } });
  expect(await tickNumbers(id)).toEqual([[1, 1], [1, 3]]);
});

test.each(["season", "episode"] as const)("L4 bulk tick by %s reuses the complete scoped snapshot", async (target) => {
  fetchCatalog.mockImplementation(async (input) => tmdbReply(input, [season(1, [past]), season(2, [past])]));
  const id = await addWithEvictedSummary();
  const result = target === "season"
    ? await dal.tickUpToSeason({ id, ...seasonTwo })
    : await dal.tickUpToHere({ id, seasonNumber: 2, tmdbEpisodeId: 1200 });

  expect(result).toMatchObject({ ok: true, entry: { status: "watched" } });
  expect(batches()).toEqual([["season/1", "season/2"]]);
});

test("L4 an incomplete scope fetches only the remaining seasons for completion", async () => {
  fetchCatalog.mockImplementation(async (input) => tmdbReply(input, [season(1, [past]), season(2, [past]), season(3, [future])]));
  const id = await addWithEvictedSummary();

  expect(await dal.tickUpToSeason({ id, ...seasonTwo })).toMatchObject({ ok: true, entry: { status: "watched" } });
  expect(batches()).toEqual([["season/1", "season/2"], ["season/3"]]);
});

test("R3 a status-only save advances the entry timestamp while keeping the progress revision", async () => {
  const { id, progressRevision } = await add("watchlist");
  const previous = new Date("2099-01-01T00:00:00Z");
  await db.update(entries).set({ updatedAt: previous }).where(eq(entries.id, id));
  const changed = await actions.setShowStatusAction(id, "watching");
  expect(changed).toMatchObject({ ok: true, entry: { status: "watching", progressRevision } });
  if (!changed.ok) throw new Error(changed.error);
  expect(+changed.entry.updatedAt).toBeGreaterThan(+previous);
  expect((await dal.getShow(id))?.header.updatedAt).toEqual(changed.entry.updatedAt);
});

test("N9 an episode tick changes progress without writing rating or take", async () => {
  const { id } = await add();
  await dal.updateEntry({ id, status: "watching", rating: "8", take: "Original take" });
  await pg.exec(`
    CREATE FUNCTION reject_fixture_fields() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture progress write included a rating or take'; END $$;
    CREATE TRIGGER reject_fixture_fields BEFORE UPDATE OF rating, take ON entries
    FOR EACH ROW EXECUTE FUNCTION reject_fixture_fields();
  `);
  try {
    expect(await actions.tickEpisodeAction(form({ id, ...first }))).toMatchObject({
      ok: true, entry: { rating: 80, take: "Original take", progressRevision: 1 },
    });
    expect(await tickNumbers(id)).toEqual([[1, 1]]);
  } finally {
    await pg.exec("DROP TRIGGER reject_fixture_fields ON entries; DROP FUNCTION reject_fixture_fields()");
  }
});
