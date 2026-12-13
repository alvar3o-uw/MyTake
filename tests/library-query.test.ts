import "./helpers/no-smtp";
import { createSignedInAccount } from "./helpers/session";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { addEntryAction } from "../app/actions/entries";
import { POST } from "../app/api/auth/[...all]/route";
import { addEntry, deleteEntry, entryPage, getEntry, listLibrary } from "../lib/dal";
import { entries, titles } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheTag: vi.fn(), cacheLife: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const pg = new PGlite();
const db = drizzle(pg);
const origin = "http://127.0.0.1:3000";
const fetchCatalog = vi.fn<typeof fetch>();
let requestHeaders: Headers;
let nextTmdbId = 98200000;
const day = new Date("2024-01-01T00:00:00Z");
const tomorrow = new Date("2024-01-02T00:00:00Z");

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", randomUUID());
  vi.stubGlobal("fetch", fetchCatalog);
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(() => {
  fetchCatalog.mockReset().mockRejectedValue(new Error("Unexpected TMDB request"));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

async function signIn() {
  const { id, cookie } = await createSignedInAccount(POST, origin, db);
  requestHeaders = new Headers({ cookie });
  return id;
}

type Seed = Partial<Pick<typeof entries.$inferInsert, "id" | "createdAt" | "rating" | "status">>
  & Partial<Pick<typeof titles.$inferInsert, "year" | "state">>
  & { name?: string; sortName?: string; medium?: NonNullable<typeof titles.$inferInsert.medium> };

async function seed(userId: string, rows: Seed[]) {
  const checkedAt = new Date();
  const fixture = rows.map(({
    name = "Paper Door", sortName = name.toLowerCase(), year = 2024, medium = "Film", state = "ok", ...entry
  }) => {
    const key = { mediaType: medium === "Film" ? "movie" as const : "tv" as const, tmdbId: nextTmdbId++ };
    return {
      entry: { ...key, userId, status: "watched", createdAt: day, ...entry } satisfies typeof entries.$inferInsert,
      title: state === "ok"
        ? { ...key, name, sortName, year, medium, state, isRomaji: false, refreshedAt: checkedAt, checkedAt }
        : { ...key, state, checkedAt },
    };
  });
  await db.insert(titles).values(fixture.map(({ title }) => title));
  return db.insert(entries).values(fixture.map(({ entry }) => entry)).returning();
}

function catalogFilm(tmdbId: number, name: string) {
  return Response.json({
    id: tmdbId, original_title: name, original_language: "en", release_date: "2024-01-01",
    genres: [{ id: 18 }], origin_country: ["US"],
    translations: { translations: [] }, alternative_titles: { titles: [] },
  });
}

const view = (params: Partial<{ sort: "title" | "recent" | "rating"; medium: "film" | "tv" | "anime" | null;
  status: "watching" | "watched" | "watchlist" | null; unrated: boolean; page: number }> = {}) =>
  ({ sort: "rating" as const, medium: null, status: null, unrated: false, page: 1, ...params });
const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);

test("AC1 library view makes no TMDB request for stored titles", async () => {
  const owner = await signIn();
  const [film] = await seed(owner, [{ rating: 80 }, { medium: "TV", state: "pending" }, { state: "gone" }]);
  expect(await listLibrary(view())).toMatchObject({ total: 3 });
  expect(await listLibrary(view({ sort: "title", medium: "film", status: "watched", page: 2 }))).toMatchObject({
    items: [film], total: 1, page: 1, pageCount: 1,
  });
  expect(await listLibrary(view({ sort: "recent", unrated: true }))).toMatchObject({ total: 2 });
  expect(fetchCatalog).not.toHaveBeenCalled();
});

test("AC1 listLibrary owner scoped, including count and fill", async () => {
  const other = await signIn();
  await seed(other, [{ name: "Other Owner", rating: 100 }]);
  await db.insert(entries).values({ userId: other, mediaType: "movie", tmdbId: nextTmdbId++, status: "watched" });
  const owner = await signIn();
  const [mine] = await seed(owner, [{ name: "My Title" }]);

  expect(await listLibrary(view())).toMatchObject({ items: [mine], total: 1, page: 1, pageCount: 1 });
  expect(fetchCatalog).not.toHaveBeenCalled();
});

test("AC4 sorts by rating, addition date or stored title key with deterministic ties", async () => {
  const owner = await signIn();
  const [earlyId, lateId, older, higher, zero, unrated, watchlist, pending, gone] = await seed(owner, [
    { id: "a", name: "Amber", year: 2024, createdAt: tomorrow, rating: 80 },
    { id: "b", name: "AMBER", year: 2024, createdAt: tomorrow, rating: 80 },
    { id: "c", name: "Amber", year: 2010, rating: 80 },
    { id: "d", name: "Amber", year: null, rating: 100 },
    { id: "e", name: "Birch", rating: 0 },
    { id: "f", name: "Cedar", createdAt: tomorrow },
    { id: "g", name: "Zinnia", sortName: "birchwood", status: "watchlist" },
    { id: "h", state: "pending" },
    { id: "i", state: "gone", createdAt: tomorrow },
  ]);

  expect(ids((await listLibrary(view())).items)).toEqual(ids([
    higher, lateId, earlyId, older, zero, gone, unrated, pending, watchlist,
  ]));
  expect(ids((await listLibrary(view({ sort: "recent" }))).items)).toEqual(ids([
    gone, unrated, lateId, earlyId, pending, watchlist, zero, higher, older,
  ]));
  const alphabetical = (await listLibrary(view({ sort: "title" }))).items;
  expect(ids(alphabetical)).toEqual(ids([older, earlyId, lateId, higher, zero, watchlist, unrated, pending, gone]));
  expect(alphabetical.slice(-2).map(({ title }) => title)).toEqual([null, null]);
});

test("AC4 title sorts match the previous collator on fixed Latin names and differ for Deseret and Chinese", async () => {
  await signIn();
  const latin = ["Ørebro", "CHERRY", "ångström", "éclair", "Łódź", "Æther", "Œuvre", "Straße", "Đelta", "ıbis", "Þorn"];
  const names = [...latin, "𐐀", "中文"];
  for (const name of names) {
    const tmdbId = nextTmdbId++;
    fetchCatalog.mockResolvedValueOnce(catalogFilm(tmdbId, name));
    expect(await addEntry({ mediaType: "movie", tmdbId, status: "watchlist" })).toMatchObject({ ok: true });
  }

  const collator = new Intl.Collator("en", { sensitivity: "base" });
  const before = names.toSorted(collator.compare);
  const stored = (await listLibrary(view({ sort: "title" }))).items.map(({ title }) => title?.name);
  expect(stored.slice(0, latin.length)).toEqual(latin.toSorted(collator.compare));
  expect(before.slice(-2)).toEqual(["𐐀", "中文"]);
  expect(stored.slice(-2)).toEqual(["中文", "𐐀"]);
});

test("AC5 filters intersect by usable medium, entry status and unrated", async () => {
  const owner = await signIn();
  const [watching, watched, watchlist, rated, tv, anime, gone, pending] = await seed(owner, [
    { status: "watching" }, { status: "watched" }, { status: "watchlist" }, { rating: 0 },
    { medium: "TV", status: "watching" }, { medium: "Anime", status: "watching" },
    { state: "gone", status: "watching" }, { state: "pending", status: "watching" },
  ]);
  const [untried] = await db.insert(entries).values({
    mediaType: "movie", tmdbId: nextTmdbId++, status: "watching", userId: owner,
  }).returning();
  fetchCatalog.mockResolvedValueOnce(new Response(null, { status: 404 }));

  for (const [query, matches] of [
    [view({ medium: "film", status: "watching", unrated: true }), [watching]],
    [view({ medium: "film", status: "watched", unrated: true }), [watched]],
    [view({ medium: "film", status: "watched" }), [watched, rated]],
    [view({ medium: "film", status: "watchlist" }), [watchlist]],
    [view({ medium: "film", status: "watchlist", unrated: true }), []],
    [view({ medium: "tv", unrated: true }), [tv]],
    [view({ medium: "anime", unrated: true }), [anime]],
    [view({ status: "watching", unrated: true }), [watching, tv, anime, gone, pending, untried]],
  ] as const) {
    const result = await listLibrary(query);
    expect(ids(result.items).sort(), JSON.stringify(query)).toEqual(ids([...matches]).sort());
    expect(result.total).toBe(matches.length);
  }
  expect(fetchCatalog).toHaveBeenCalledOnce();
});

test("AC6 pages have 24 ordered matches, no gaps, and clamp after a delete or with zero matches", async () => {
  const owner = await signIn();
  const [excluded, ...matches] = await seed(owner, [
    { medium: "TV", rating: 100 },
    ...Array.from({ length: 49 }, (_, rating) => ({ rating })),
  ]);
  const expected = ids(matches).reverse();
  const sorted = [];
  for (const page of [1, 2, 3, 300]) {
    const result = await listLibrary(view({ medium: "film", page }));
    expect(result).toMatchObject({ total: 49, page: Math.min(page, 3), pageCount: 3 });
    expect(result.items).toHaveLength(page < 3 ? 24 : 1);
    if (page !== 300) sorted.push(...ids(result.items));
    else expect(ids(result.items)).toEqual(expected.slice(48));
  }
  expect(sorted).toEqual(expected);
  expect(sorted).not.toContain(excluded.id);
  expect(await deleteEntry({ id: matches[0].id })).toMatchObject({ ok: true });
  const last = await listLibrary(view({ medium: "film", page: 3 }));
  expect(last).toMatchObject({ total: 48, page: 2, pageCount: 2 });
  expect(ids(last.items)).toEqual(expected.slice(24, 48));
  expect(await listLibrary(view({ status: "watching", page: 4 }))).toEqual({
    items: [], total: 0, page: 1, pageCount: 1,
  });
});

test("AC6 bad input falls back per key, including repeated values", async () => {
  const { parseLibraryQuery } = await import("../lib/library-query");
  expect(parseLibraryQuery({})).toEqual(view());
  expect(parseLibraryQuery(new URLSearchParams("sort=top&medium=movies&status=queued&unrated=true&page=-2")))
    .toEqual(view());
  for (const page of ["0", "2.5", "2e1", " 2", "Infinity", ""]) {
    expect(parseLibraryQuery({ sort: "recent", page })).toEqual(view({ sort: "recent" }));
  }
  expect(parseLibraryQuery(new URLSearchParams("sort=title&sort=title&medium=film&unrated=1&page=2&page=3")))
    .toEqual(view({ medium: "film", unrated: true }));
  expect(parseLibraryQuery({ sort: "title", medium: ["film", "tv"], status: "watched", page: "034" }))
    .toEqual(view({ sort: "title", status: "watched", page: 34 }));
});

test("AC7 serialize omits defaults and preserves keys outside the list query", async () => {
  const { serializeLibraryQuery } = await import("../lib/library-query");
  expect(serializeLibraryQuery(view())).toBe("/library");
  const old = new URLSearchParams("entry=an%26id&verified=1&x=1&x=2&sort=recent&medium=anime&status=watchlist&page=3&unrated=0");
  const url = serializeLibraryQuery(view({ sort: "title", status: "watching", unrated: true, page: 2 }), old);
  expect(url.split("?")[0]).toBe("/library");
  expect(Array.from(new URLSearchParams(url.split("?")[1]).entries()).sort()).toEqual([
    ["entry", "an&id"], ["page", "2"], ["sort", "title"], ["status", "watching"],
    ["unrated", "1"], ["verified", "1"], ["x", "1"], ["x", "2"],
  ]);
  expect(old.get("sort")).toBe("recent");
});

test("AC11 getEntry owner scoped for an id outside the page", async () => {
  const other = await signIn();
  const [foreign] = await seed(other, [{}]);
  const owner = await signIn();
  const [offPage] = await seed(owner, Array.from({ length: 25 }, (_, rating) => ({ rating })));
  const first = await listLibrary(view());
  expect(ids(first.items)).not.toContain(offPage.id);
  expect(await getEntry(offPage.id)).toMatchObject({ ...offPage, title: { name: "Paper Door" } });
  expect(await getEntry(foreign.id)).toBeNull();
  expect(await getEntry("bad-id")).toBeNull();
});

test("AC12 entryPage returns the matching rank or unfiltered rank under the same sort", async () => {
  const other = await signIn();
  const [foreign] = await seed(other, [{ rating: 100 }]);
  const owner = await signIn();
  const [target] = await seed(owner, [
    { name: "Zinnia", medium: "Anime", rating: 100, status: "watched" },
    ...Array.from({ length: 25 }, () => ({ name: "Aster" })),
  ]);

  expect(await entryPage(view({ sort: "title", page: 99 }), target.id)).toEqual({ hidden: false, page: 2 });
  expect(await entryPage(view({ sort: "title", medium: "anime" }), target.id)).toEqual({ hidden: false, page: 1 });
  expect(await entryPage(view({ sort: "title", unrated: true }), target.id)).toEqual({ hidden: true, page: 2 });
  expect(await entryPage(view({ medium: "film" }), target.id)).toEqual({ hidden: true, page: 1 });
  expect(await entryPage(view(), foreign.id)).toBeNull();
  expect(await entryPage(view(), randomUUID())).toBeNull();
});

test("AC12 add action returns placement in the submitted view", async () => {
  const owner = await signIn();
  await seed(owner, Array.from({ length: 24 }, () => ({ name: "Aster", rating: 90 })));
  const tmdbId = nextTmdbId++;
  fetchCatalog.mockResolvedValueOnce(catalogFilm(tmdbId, "Zinnia"));
  const form = new FormData();
  form.set("mediaType", "movie");
  form.set("tmdbId", String(tmdbId));
  form.set("status", "watched");
  form.set("rating", "10");

  expect(await addEntryAction(form, { sort: "title", medium: "film" })).toMatchObject({
    ok: true, placement: { hidden: false, page: 2 },
  });
  expect(await addEntryAction(form, { sort: "title", status: "watchlist" })).toMatchObject({
    ok: true, placement: { hidden: true, page: 2 },
  });
  expect(fetchCatalog).toHaveBeenCalledOnce();
});
