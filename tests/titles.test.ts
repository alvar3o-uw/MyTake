import "./helpers/no-smtp";
import { createSignedInAccount } from "./helpers/session";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { POST } from "../app/api/auth/[...all]/route";
import { addEntry, getEntry, listLibrary } from "../lib/dal";
import { entries } from "../lib/db/schema";
import { parseLibraryQuery } from "../lib/library-query";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const pg = new PGlite();
const db = drizzle(pg);
const origin = "http://127.0.0.1:3000";
const fetchCatalog = vi.fn<typeof fetch>();
let requestHeaders: Headers;

const film = { mediaType: "movie", tmdbId: 98125001, status: "watchlist" } as const;
const show = { ...film, mediaType: "tv" } as const;
const gone = { ...film, tmdbId: 98125002 };
const failed = { ...film, tmdbId: 98125003 };
const romaji = "Łō Ø Æ Œ ß Đ ı Þ";

function filmReply(id: number = film.tmdbId) {
  return Response.json({
    id, original_title: "Paper Beacon", original_language: "en", release_date: "2024-01-01",
    poster_path: "/paper-beacon.jpg", genres: [{ id: 18 }], origin_country: ["US"],
    translations: { translations: [] }, alternative_titles: { titles: [] },
  });
}

function showReply(name = romaji, id: number = show.tmdbId) {
  return Response.json({
    id, original_name: "Paper Animation", original_language: "ja", first_air_date: "2025-01-01",
    poster_path: "/paper-show.webp", genres: [{ id: 16 }], origin_country: ["JP"],
    translations: { translations: [] }, alternative_titles: { results: [{ title: name, type: "Romaji" }] },
  });
}

async function signIn() {
  const { id, cookie } = await createSignedInAccount(POST, origin, db);
  requestHeaders = new Headers({ cookie });
  return id;
}

async function listed() {
  return (await listLibrary(parseLibraryQuery({ sort: "title" }))).items;
}

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  vi.stubGlobal("fetch", fetchCatalog);
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(() => {
  fetchCatalog.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

test("AC2 fills missing titles and shares them across owners and read paths", async () => {
  const other = await signIn();
  const [otherFilm, otherUntried] = await db.insert(entries).values([
    { ...film, userId: other }, { ...film, tmdbId: 98125010, userId: other },
  ]).returning();
  const otherHeaders = requestHeaders;
  const owner = await signIn();
  await db.insert(entries).values([{ ...film, userId: owner }, { ...show, userId: owner }]);
  fetchCatalog.mockImplementation(async (input) => String(input).includes("/movie/") ? filmReply() : showReply());

  expect(await listed()).toMatchObject([
    { ...show, userId: owner, title: { name: romaji, isRomaji: true, year: 2025, medium: "Anime" } },
    { ...film, userId: owner, title: { name: "Paper Beacon", posterUrl: "https://image.tmdb.org/t/p/w500/paper-beacon.jpg" } },
  ]);
  expect(fetchCatalog).toHaveBeenCalledTimes(2);
  expect(await getEntry(otherFilm.id)).toBeNull();
  requestHeaders = otherHeaders;
  expect(await getEntry(otherFilm.id)).toMatchObject({ ...otherFilm, title: { name: "Paper Beacon" } });
  expect(fetchCatalog).toHaveBeenCalledTimes(2);

  fetchCatalog.mockResolvedValueOnce(filmReply(otherUntried.tmdbId));
  expect(await getEntry(otherUntried.id)).toMatchObject({ ...otherUntried, title: { name: "Paper Beacon" } });
  await listed();
  expect(fetchCatalog).toHaveBeenCalledTimes(3);
});

test("AC2 makes one attempt per key and sorts unavailable titles last", async () => {
  const userId = await signIn();
  const ready = { ...film, tmdbId: 98125004 };
  const seeded = await db.insert(entries).values([gone, failed, ready].map((entry) => ({ ...entry, userId }))).returning();
  fetchCatalog.mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith(`/${ready.tmdbId}`)) return filmReply(ready.tmdbId);
    return new Response(null, { status: path.endsWith(`/${gone.tmdbId}`) ? 404 : 502 });
  });

  const first = await listed();
  expect(first[0]).toMatchObject({ ...seeded[2], title: { name: "Paper Beacon" } });
  expect(first.slice(1)).toEqual(expect.arrayContaining(seeded.slice(0, 2).map((entry) => ({
    ...entry, title: null, progress: null, progressLabel: null,
  }))));
  expect(fetchCatalog).toHaveBeenCalledTimes(3);
  expect(await listed()).toEqual(first);
  expect(await getEntry(seeded[0].id)).toMatchObject({ title: null });
  expect(await getEntry(seeded[1].id)).toMatchObject({ title: null });
  expect(fetchCatalog).toHaveBeenCalledTimes(3);
  const { rows } = await pg.query(`
    SELECT tmdb_id, state, name, checked_at IS NOT NULL AS checked, refreshed_at IS NOT NULL AS refreshed
    FROM titles WHERE tmdb_id IN ($1, $2, $3) AND media_type = 'movie' ORDER BY tmdb_id
  `, [ready.tmdbId, gone.tmdbId, failed.tmdbId]);
  expect(rows).toEqual([
    { tmdb_id: gone.tmdbId, state: "gone", name: null, checked: true, refreshed: false },
    { tmdb_id: failed.tmdbId, state: "pending", name: null, checked: true, refreshed: false },
    { tmdb_id: ready.tmdbId, state: "ok", name: "Paper Beacon", checked: true, refreshed: true },
  ]);
});

test("AC2 budget leaves the rest as pending rows", async () => {
  const userId = await signIn();
  const tmdbIds = Array.from({ length: 10 }, (_, index) => 98125100 + index);
  await db.insert(entries).values(tmdbIds.map((tmdbId) => ({ ...film, tmdbId, userId })));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const started = Promise.withResolvers<void>();
  const attempted = new Set<number>();
  fetchCatalog.mockImplementation(async (input) => {
    const id = Number(new URL(String(input)).pathname.split("/").at(-1));
    attempted.add(id);
    started.resolve();
    await new Promise((resolve) => setTimeout(resolve, 3500));
    return filmReply(id);
  });

  const listing = listed();
  await started.promise;
  await vi.advanceTimersByTimeAsync(2500);
  expect(await listing).toMatchObject(tmdbIds.map(() => ({ title: null })));
  expect(attempted.size).toBeGreaterThan(0);
  expect(attempted.size).toBeLessThan(tmdbIds.length);
  const { rows } = await pg.query(`
    SELECT tmdb_id, state, checked_at IS NOT NULL AS checked, refreshed_at
    FROM titles WHERE tmdb_id BETWEEN $1 AND $2 ORDER BY tmdb_id
  `, [tmdbIds[0], tmdbIds.at(-1)]);
  expect(rows).toEqual(tmdbIds.map((tmdb_id) => ({
    tmdb_id, state: "pending", checked: false, refreshed_at: null,
  })));
  const count = fetchCatalog.mock.calls.length;
  await vi.advanceTimersByTimeAsync(2000);
  expect(await listed()).toMatchObject(tmdbIds.map(() => ({ title: null })));
  expect(fetchCatalog).toHaveBeenCalledTimes(count);
});

test("AC3 add stores the title from its single check and updates the shared copy on a later add", async () => {
  const input = { ...show, tmdbId: 98125011 };
  await signIn();
  fetchCatalog.mockResolvedValueOnce(showReply(romaji, input.tmdbId));
  expect(await addEntry(input)).toMatchObject({ ok: true, entry: input });
  expect(fetchCatalog).toHaveBeenCalledOnce();
  const { rows } = await pg.query(`
    SELECT *, checked_at = refreshed_at AS stamped FROM titles WHERE media_type = 'tv' AND tmdb_id = $1
  `, [input.tmdbId]);
  expect(rows).toMatchObject([{
    state: "ok", name: romaji, sort_name: "lo o ae oe ss d i th", is_romaji: true,
    year: 2025, medium: "Anime", poster_path: "/paper-show.webp", stamped: true,
    refreshed_at: expect.any(Date), checked_at: expect.any(Date),
  }]);

  await signIn();
  fetchCatalog.mockResolvedValueOnce(showReply("Paper Lantern", input.tmdbId));
  expect(await addEntry(input)).toMatchObject({ ok: true, entry: input });
  expect(await listed()).toMatchObject([{ title: { name: "Paper Lantern" } }]);
  expect(fetchCatalog).toHaveBeenCalledTimes(2);
});

test("AC3 a rejected entry insert rolls back the title write", async () => {
  const userId = await signIn();
  const input = { ...film, tmdbId: 98125200 };
  await pg.exec(`ALTER TABLE entries ADD CONSTRAINT reject_fixture_entry CHECK (tmdb_id <> 98125200)`);
  fetchCatalog.mockResolvedValueOnce(filmReply(input.tmdbId));
  try {
    await expect(addEntry(input)).rejects.toMatchObject({ cause: { constraint: "reject_fixture_entry" } });
    expect(fetchCatalog).toHaveBeenCalledOnce();
    expect((await pg.query("SELECT id FROM entries WHERE user_id = $1", [userId])).rows).toEqual([]);
    expect((await pg.query("SELECT tmdb_id FROM titles WHERE tmdb_id = $1", [input.tmdbId])).rows).toEqual([]);
  } finally {
    await pg.exec("ALTER TABLE entries DROP CONSTRAINT reject_fixture_entry");
  }
});

test("the PGlite migration allows TRUNCATE titles without changing entries", async () => {
  await signIn();
  fetchCatalog.mockResolvedValueOnce(filmReply());
  expect(await addEntry(film)).toMatchObject({ ok: true });
  const before = await db.select().from(entries);
  await pg.exec("TRUNCATE titles");
  expect(await db.select().from(entries)).toEqual(before);
  expect((await pg.query("SELECT * FROM titles")).rows).toEqual([]);
});
