import "./helpers/no-smtp";
import { createSignedInAccount } from "./helpers/session";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { POST } from "../app/api/auth/[...all]/route";
import * as dal from "../lib/dal";
import { entries } from "../lib/db/schema";
import { parseLibraryQuery } from "../lib/library-query";

const { revalidatePath } = vi.hoisted(() => ({ revalidatePath: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidatePath }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const origin = "http://127.0.0.1:3000";
const pg = new PGlite();
const db = drizzle(pg);
const token = randomUUID();
let requestHeaders: Headers;

const copper = { mediaType: "movie", tmdbId: 98124001, status: "watchlist" } as const;
const orchard = { mediaType: "tv", tmdbId: 98124001, status: "watchlist" } as const;
const green = { ...copper, tmdbId: 98124002 };
const amber = { ...copper, tmdbId: 98124003 };
const olderAmber = { ...copper, tmdbId: 98124004 };

function film(id: number, title: string, year: number) {
  return {
    id, title, original_title: `Draft ${title}`, original_language: "en",
    release_date: `${year}-02-01`, poster_path: "/painted-lantern.jpg",
    genre_ids: [18], genres: [{ id: 18 }], origin_country: ["US"],
    translations: { translations: [{ iso_639_1: "en", iso_3166_1: "US", data: { title } }] },
    alternative_titles: { titles: [] },
  };
}

const copperReply = film(copper.tmdbId, "Copper Kite", 2024);
const orchardReply = {
  id: orchard.tmdbId, name: "Paper Maze", original_name: "Draft Paper Maze", original_language: "en",
  first_air_date: "2025-02-01", poster_path: null,
  genre_ids: [18], genres: [{ id: 18 }], origin_country: ["US"],
  translations: { translations: [{ iso_639_1: "en", iso_3166_1: "US", data: { name: "Paper Maze" } }] },
  alternative_titles: { results: [] },
};
const detailReplies = new Map<string, object>([
  [`/3/movie/${copper.tmdbId}`, copperReply],
  [`/3/tv/${orchard.tmdbId}`, orchardReply],
  [`/3/movie/${green.tmdbId}`, film(green.tmdbId, "birch house", 2021)],
  [`/3/movie/${amber.tmdbId}`, film(amber.tmdbId, "Ámber Pond", 2020)],
  [`/3/movie/${olderAmber.tmdbId}`, film(olderAmber.tmdbId, "amber pond", 2007)],
]);
const searchReplies = [
  { ...copperReply, media_type: "movie" },
  { ...orchardReply, media_type: "tv" },
];

function tmdbReply(input: Parameters<typeof fetch>[0]) {
  const { pathname } = new URL(String(input));
  if (pathname === "/3/search/multi") return Response.json({ results: searchReplies });
  const detail = detailReplies.get(pathname);
  return detail ? Response.json(detail) : new Response(null, { status: 404 });
}

const fetchCatalog = vi.fn<typeof fetch>();

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", token);
  vi.stubGlobal("fetch", fetchCatalog);
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(() => {
  requestHeaders = new Headers();
  fetchCatalog.mockReset().mockImplementation(async (input) => tmdbReply(input));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

async function signUp() {
  const { id, cookie } = await createSignedInAccount(POST, origin, db);
  requestHeaders = new Headers({ cookie });
  return { userId: id, headers: requestHeaders };
}

function form(fields: Record<string, string | number>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, String(value));
  return data;
}

async function search(query?: string) {
  const { GET } = await import("../app/api/search/route");
  const url = new URL("/api/search", origin);
  if (query !== undefined) url.searchParams.set("q", query);
  return GET(new Request(url, { headers: requestHeaders }));
}

async function added(input: unknown) {
  const result = await dal.addEntry(input);
  if (!result.ok) throw new Error(`Add failed: ${result.error}`);
  return result.entry;
}

async function listed() {
  return (await dal.listLibrary(parseLibraryQuery({ sort: "title" }))).items;
}

test("01 adds then lists a persisted entry", async () => {
  await signUp();
  const entry = await added({ ...copper, status: "watching", rating: "7.5", take: "Good ending." });
  expect(entry).toMatchObject({ ...copper, status: "watching", rating: 75, take: "Good ending." });
  const item = { ...entry, title: { id: copper.tmdbId, name: "Copper Kite", year: 2024, medium: "Film" } };
  expect(await listed()).toMatchObject([item]);
  expect(await dal.getEntry(entry.id)).toMatchObject(item);
});

test("02 sorts A–Z ignoring case and accents, then by year, with unavailable titles last", async () => {
  const { userId } = await signUp();
  const latest = await added(amber);
  const birch = await added(green);
  const [unavailable] = await db.insert(entries).values({ ...copper, userId }).returning();
  const earliest = await added(olderAmber);
  fetchCatalog.mockImplementation(async (input) => String(input).includes(`/movie/${copper.tmdbId}?`)
    ? new Response(null, { status: 502 }) : tmdbReply(input));
  expect((await listed()).map(({ id }) => id)).toEqual([
    earliest.id, latest.id, birch.id, unavailable.id,
  ]);
});

test("03 validates rating text, keeps zero distinct from blank and clears Watchlist ratings", async () => {
  await signUp();
  const { addEntryAction, updateEntryAction } = await import("../app/actions/entries");
  const result = await addEntryAction(form({ ...copper, status: "watching", rating: "7.5" }));
  expect(result).toMatchObject({ ok: true, entry: { rating: 75 } });
  if (!result.ok) throw new Error("Rating test setup failed");
  const { id } = result.entry;
  for (const [rating, expected] of [["10", 100], ["10.0", 100], ["0", 0], ["0.0", 0], ["", null]] as const) {
    expect(await updateEntryAction(form({ id, status: "watched", rating })))
      .toMatchObject({ ok: true, entry: { rating: expected } });
  }
  for (const rating of ["10.1", "7.55", "-0.1", "abc"]) {
    expect(await updateEntryAction(form({ id, status: "watched", rating })))
      .toEqual({ ok: false, error: "invalid-input" });
  }
  expect(await addEntryAction(form({ ...orchard, rating: "8" })))
    .toMatchObject({ ok: true, entry: { rating: null } });
  expect(await updateEntryAction(form({ id, status: "watching", rating: "8" })))
    .toMatchObject({ ok: true, entry: { rating: 80 } });
  const ask = await updateEntryAction(form({ id, status: "watchlist", rating: "8" }));
  expect(ask).toMatchObject({ ok: false, error: "confirm-needed", clearsRating: true });
  if (ask.ok || ask.error !== "confirm-needed") throw new Error("Expected confirmation");
  expect(await updateEntryAction(form({ id, status: "watchlist", rating: "8", progressRevision: ask.progressRevision, headerRevision: ask.headerRevision })))
    .toMatchObject({ ok: true, entry: { rating: null } });
  expect(await dal.getEntry(id)).toMatchObject({ status: "watchlist", rating: null });
});

test("04 limits takes to 500 Unicode code points and stores blank takes as null", async () => {
  await signUp();
  const take = "x".repeat(499) + "🎬";
  const { addEntryAction, updateEntryAction } = await import("../app/actions/entries");
  const result = await addEntryAction(form({ ...copper, status: "watching", take }));
  expect(result).toMatchObject({ ok: true, entry: { take } });
  if (!result.ok) throw new Error("Take test setup failed");
  expect(await addEntryAction(form({ ...orchard, take: take + "🎬" })))
    .toEqual({ ok: false, error: "invalid-input" });
  expect(await updateEntryAction(form({ id: result.entry.id, status: "watching", take: "  " })))
    .toMatchObject({ ok: true, entry: { take: null } });
});

test("L3 AC9 the library add and edit discard Watchlist takes and ratings", async () => {
  await signUp();
  const { addEntryAction, updateEntryAction } = await import("../app/actions/entries");
  const watchlist = { status: "watchlist", rating: null, take: null };
  expect.soft(await addEntryAction(form({ ...orchard, rating: "8", take: "Draft for later" })))
    .toMatchObject({ ok: true, entry: watchlist });

  const saved = await added({ ...copper, status: "watching", rating: "7.5", take: "Existing take" });
  expect(saved).toMatchObject({ status: "watching", rating: 75, take: "Existing take" });
  expect(await updateEntryAction(form({ id: saved.id, status: "watchlist", rating: "8", take: "Edited take" })))
    .toMatchObject({ ok: false, error: "confirm-needed", clearsRating: true, clearsTake: true });
  expect.soft(await updateEntryAction(form({ id: saved.id, status: "watchlist", rating: "8", take: "Edited take", progressRevision: saved.progressRevision, headerRevision: saved.headerRevision })))
    .toMatchObject({ ok: true, entry: watchlist });
  expect(await dal.getEntry(saved.id)).toMatchObject(watchlist);
});

test("05 an invalid save leaves the old values intact", async () => {
  await signUp();
  const entry = await added({ ...copper, status: "watching", rating: "6", take: "Original" });
  const { updateEntryAction } = await import("../app/actions/entries");
  const patches: Record<string, string>[] = [
    { status: "archived" }, { status: "watched", rating: "11" }, { status: "watched", take: "a".repeat(501) },
  ];
  for (const patch of patches) {
    expect(await updateEntryAction(form({ id: entry.id, ...patch })))
      .toEqual({ ok: false, error: "invalid-input" });
    expect(await dal.getEntry(entry.id)).toMatchObject(entry);
  }
});

test("06 rejects forged selections and unavailable title checks without saving", async () => {
  await signUp();
  const { addEntryAction } = await import("../app/actions/entries");
  for (const patch of [{ mediaType: "anime" }, { tmdbId: 0 }, { tmdbId: 2147483648 }, { tmdbId: "1e3" }]) {
    expect(await addEntryAction(form({ ...copper, ...patch }))).toEqual({ ok: false, error: "invalid-input" });
  }
  expect(fetchCatalog).not.toHaveBeenCalled();
  expect(await addEntryAction(form({ ...green, mediaType: "tv" })))
    .toEqual({ ok: false, error: "title-not-found" });
  fetchCatalog.mockResolvedValueOnce(new Response(null, { status: 502 }));
  expect(await addEntryAction(form(copper))).toEqual({ ok: false, error: "title-unavailable" });
  expect(await listed()).toEqual([]);
});

test("07 returns the existing row for a duplicate, including when two adds race", async () => {
  await signUp();
  const first = await added(copper);
  fetchCatalog.mockClear();
  expect(await added({ ...copper, status: "watched", rating: "9" })).toEqual(first);
  expect(fetchCatalog).not.toHaveBeenCalled();

  const { promise, resolve } = Promise.withResolvers<void>();
  let arrivals = 0;
  const raceReply: typeof fetch = async (input) => {
    if (++arrivals === 2) resolve();
    await promise;
    return tmdbReply(input);
  };
  fetchCatalog.mockImplementationOnce(raceReply).mockImplementationOnce(raceReply);
  const [a, b] = await Promise.all([
    added(orchard), added({ ...orchard, status: "watching", take: "Second request" }),
  ]);
  expect(a).toEqual(b);
  expect(await listed()).toMatchObject([first, a]);
});

test("08 keeps a movie and show with the same TMDB number as separate entries", async () => {
  await signUp();
  const movie = await added(copper);
  const show = await added(orchard);
  expect(movie.id).not.toBe(show.id);
  expect(await listed()).toMatchObject([movie, show]);
});

test("09 updates only the requested entry and preserves its selected title", async () => {
  await signUp();
  const first = await added(copper);
  const second = await added(orchard);
  const { updateEntryAction } = await import("../app/actions/entries");
  const update = { id: first.id, status: "watched", rating: "8", take: "Second viewing" };
  const changed = { ...copper, id: first.id, status: "watched", rating: 80, take: update.take };
  expect(await updateEntryAction(form({ ...orchard, ...update }))).toMatchObject({ ok: true, entry: changed });
  expect(await listed()).toMatchObject([changed, second]);
});

test("10 deletes only the requested entry", async () => {
  await signUp();
  const first = await added(copper);
  const second = await added(orchard);
  const { deleteEntryAction } = await import("../app/actions/entries");
  expect(await deleteEntryAction(form({ id: first.id }))).toMatchObject({ ok: true });
  expect(await listed()).toMatchObject([second]);
  expect(await dal.getEntry(first.id)).toBeNull();
});

test("11 isolates accounts for DAL reads, updates and deletions by id", async () => {
  const owner = await signUp();
  const entry = await added(copper);
  await signUp();
  expect(await listed()).toEqual([]);
  expect(await dal.getEntry(entry.id)).toBeNull();
  expect(await dal.updateEntry({ id: entry.id, status: "watched" }))
    .toEqual({ ok: false, error: "entry-not-found" });
  expect(await dal.deleteEntry({ id: entry.id })).toEqual({ ok: false, error: "entry-not-found" });
  requestHeaders = owner.headers;
  expect(await listed()).toMatchObject([entry]);
});

test("12 refuses signed-out DAL and action calls before catalog access", async () => {
  const { addEntryAction, updateEntryAction, deleteEntryAction } = await import("../app/actions/entries");
  const id = randomUUID();
  const update = { id, status: "watchlist" };
  const calls = [
    () => listed(), () => dal.getEntry(id), () => dal.searchEntries("kite"), () => dal.addEntry(copper),
    () => dal.updateEntry(update), () => dal.deleteEntry({ id }),
    () => addEntryAction(form(copper)), () => updateEntryAction(form(update)), () => deleteEntryAction(form({ id })),
  ];
  for (const call of calls) await expect(call()).rejects.toThrow("Unauthorized");
  expect(fetchCatalog).not.toHaveBeenCalled();
});

test("13 server actions use the session's user despite an injected user or entry id", async () => {
  const owner = await signUp();
  const entry = await added(copper);
  const other = await signUp();
  const { addEntryAction, updateEntryAction, deleteEntryAction } = await import("../app/actions/entries");
  const forged = { id: entry.id, userId: owner.userId, user_id: owner.userId };
  const result = await addEntryAction(form({ ...copper, ...forged }));
  expect(result).toMatchObject({ ok: true, entry: { userId: other.userId } });
  if (!result.ok) throw new Error("Action isolation test setup failed");
  expect(result.entry.id).not.toBe(entry.id);
  expect(await updateEntryAction(form({ ...forged, status: "watched", rating: "8" })))
    .toEqual({ ok: false, error: "entry-not-found" });
  expect(await deleteEntryAction(form(forged))).toEqual({ ok: false, error: "entry-not-found" });
  expect(await listed()).toMatchObject([result.entry]);
  requestHeaders = owner.headers;
  expect(await listed()).toMatchObject([entry]);
});

test("14 marks logged search results with only the current account's entry ids", async () => {
  await signUp();
  await added(orchard);
  await signUp();
  const entry = await added(copper);
  const response = await search("  kites  ");
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body.includes(token)).toBe(false);
  expect(JSON.parse(body)).toMatchObject({ results: [
    { id: copper.tmdbId, mediaType: "movie", name: "Copper Kite", logged: true, entryId: entry.id },
    { id: orchard.tmdbId, mediaType: "tv", name: "Paper Maze", logged: false, entryId: null },
  ] });
  const [url] = fetchCatalog.mock.calls.at(-1)!;
  expect(new URL(String(url)).searchParams.get("query")).toBe("kites");
});

test("15 returns 401 JSON for signed-out searches without contacting TMDB", async () => {
  for (const query of ["kites", "a"]) {
    const response = await search(query);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  }
  expect(fetchCatalog).not.toHaveBeenCalled();
});

test("16 refuses missing or out-of-range queries without contacting TMDB", async () => {
  await signUp();
  for (const query of [undefined, "  ", " a ", "q".repeat(101)]) {
    const response = await search(query);
    expect(response.status).toBe(400);
  }
  expect(fetchCatalog).not.toHaveBeenCalled();
  for (const query of [" xy ", ` ${"q".repeat(100)} `]) {
    expect((await search(query)).status).toBe(200);
  }
});

test("17 returns a safe 503 when TMDB search fails", async () => {
  await signUp();
  fetchCatalog.mockRejectedValueOnce(new Error(token));
  const response = await search("kites");
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Search is down, try again" });
});

test("18 keeps a stored title and saved fields when TMDB is unavailable", async () => {
  await signUp();
  const entry = await added({ ...copper, status: "watched", rating: "7.8", take: "Worth watching" });
  fetchCatalog.mockClear().mockResolvedValue(new Response(null, { status: 502 }));
  expect(await listed()).toMatchObject([{ ...entry, title: { name: "Copper Kite" } }]);
  expect(await dal.getEntry(entry.id)).toMatchObject({ ...entry, title: { name: "Copper Kite" } });
  expect(fetchCatalog).not.toHaveBeenCalled();
});

test("19 signs up through Better Auth, searches, adds to Watchlist and lists again", async () => {
  await signUp();
  expect(await listed()).toEqual([]);
  const response = await search("copper");
  expect(response.status).toBe(200);
  const { results } = await response.json();
  const [title] = results;
  expect(title).toMatchObject({ name: "Copper Kite", logged: false });
  const { addEntryAction } = await import("../app/actions/entries");
  const result = await addEntryAction(form({ mediaType: title.mediaType, tmdbId: title.id, status: "watchlist" }));
  expect(result).toMatchObject({ ok: true, entry: { status: "watchlist", rating: null, take: null } });
  if (!result.ok) throw new Error("Watchlist add failed");
  expect(await listed()).toMatchObject([{ ...result.entry, title: { name: "Copper Kite" } }]);
  const logged = await search("copper");
  expect(await logged.json()).toMatchObject({ results: [{ entryId: result.entry.id, logged: true }, { logged: false }] });
});

test("20 successful adds, updates and deletes refresh /library; refused ones don't", async () => {
  await signUp();
  const { addEntryAction, updateEntryAction, deleteEntryAction } = await import("../app/actions/entries");
  revalidatePath.mockClear();

  const result = await addEntryAction(form(copper));
  if (!result.ok) throw new Error("Add failed");
  const { id } = result.entry;
  expect(revalidatePath).toHaveBeenLastCalledWith("/library");
  expect(await updateEntryAction(form({ id, status: "watched", rating: "8" }))).toMatchObject({ ok: true });
  expect(await deleteEntryAction(form({ id }))).toMatchObject({ ok: true });
  expect(revalidatePath.mock.calls).toEqual([["/library"], ["/library"], ["/library"]]);

  revalidatePath.mockClear();
  expect(await addEntryAction(form({ ...copper, rating: "11" }))).toMatchObject({ ok: false });
  expect(await updateEntryAction(form({ id, status: "watched" }))).toMatchObject({ ok: false });
  expect(await deleteEntryAction(form({ id }))).toMatchObject({ ok: false });
  expect(revalidatePath).not.toHaveBeenCalled();
});
