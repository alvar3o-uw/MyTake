import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Metadata } from "next";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import * as page from "../app/shows/[id]/page";
import * as dal from "../lib/dal";
import { entries, titles, user } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("../lib/session", () => ({ readSession: async () => viewer ? { user: { id: viewer } } : null }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("@/lib/dal", () => import("../lib/dal"));
vi.mock("../app/shows/[id]/frame", () => ({ ShowFrame: () => null }));
vi.mock("../app/shows/[id]/show-screen", () => ({ ShowScreen: () => null }));
vi.mock("../app/shows/[id]/show-skeleton", () => ({ ShowSkeleton: () => null }));

const pg = new PGlite();
const logQuery = vi.fn<(query: string) => void>();
const db = drizzle(pg, { logger: { logQuery } });
const fetchTmdb = vi.fn<typeof fetch>();
const owner = randomUUID();
const other = randomUUID();
let viewer: string | null = owner;
const own = randomUUID();
const foreign = randomUUID();
const film = randomUUID();
const expired = randomUUID();
const missing = randomUUID();
const unknown = randomUUID();
const name = "Frieren: Beyond Journey's End";

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchTmdb);
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", "local-fixture");
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(user).values([
    { id: owner, name: "Owner", email: "owner@example.test" },
    { id: other, name: "Other", email: "other@example.test" },
  ]);
  await db.insert(entries).values([
    { id: own, userId: owner, mediaType: "tv", tmdbId: 1, status: "watching" },
    { id: foreign, userId: other, mediaType: "tv", tmdbId: 2, status: "watching" },
    { id: film, userId: owner, mediaType: "movie", tmdbId: 3, status: "watched" },
    { id: expired, userId: owner, mediaType: "tv", tmdbId: 4, status: "watching" },
    { id: missing, userId: owner, mediaType: "tv", tmdbId: 5, status: "watching" },
  ]);
  const now = new Date();
  const copy = { state: "ok", isRomaji: false, refreshedAt: now, checkedAt: now } as const;
  await db.insert(titles).values([
    { ...copy, mediaType: "tv", tmdbId: 1, medium: "Anime", name, sortName: name.toLowerCase() },
    { ...copy, mediaType: "tv", tmdbId: 2, medium: "TV", name: "Private Show", sortName: "private show" },
    { ...copy, mediaType: "movie", tmdbId: 3, medium: "Film", name: "Film", sortName: "film" },
    { ...copy, mediaType: "tv", tmdbId: 4, medium: "TV", name: "Expired Show", sortName: "expired show",
      refreshedAt: new Date(Date.now() - 151 * 86_400_000) },
  ]);
});

beforeEach(() => {
  viewer = owner;
  logQuery.mockClear();
  fetchTmdb.mockClear();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await pg.close();
});

const deniedIds = [foreign, film, unknown, expired, missing, "bad-id"];

test("the owner gets the stored display name in one read without locking or fetching TMDB", async () => {
  expect(await dal.getShowTitle(own)).toBe(name);
  expect(logQuery).toHaveBeenCalledTimes(1);
  expect(logQuery.mock.calls[0][0]).toMatch(/^select\b/i);
  expect(logQuery.mock.calls[0][0]).not.toMatch(/for update/i);
  expect(fetchTmdb).not.toHaveBeenCalled();
});

test("a private, non-show, unknown, expired, missing or malformed entry has no title", async () => {
  for (const id of deniedIds) {
    logQuery.mockClear();
    expect(await dal.getShowTitle(id)).toBeNull();
    expect(logQuery).toHaveBeenCalledTimes(id === "bad-id" ? 0 : 1);
    if (id !== "bad-id") expect(logQuery.mock.calls[0][0]).toMatch(/^select\b/i);
  }
  viewer = null;
  logQuery.mockClear();
  expect(await dal.getShowTitle(own)).toBeNull();
  expect(logQuery).not.toHaveBeenCalled();
  expect(fetchTmdb).not.toHaveBeenCalled();
});

async function metadataFor(id: string): Promise<Metadata> {
  // Read the static metadata when present, or the request-time metadata when exported.
  const route: { metadata?: Metadata; generateMetadata?: (props: { params: Promise<{ id: string }> }) => Promise<Metadata> } = page;
  return route.generateMetadata ? route.generateMetadata({ params: Promise.resolve({ id }) }) : route.metadata!;
}

test("show metadata uses the owner's display name and the same fallback for every unavailable title", async () => {
  expect(await metadataFor(own)).toEqual({ title: "Frieren: Beyond Journey's End · MyTake" });
  for (const id of deniedIds) {
    expect(await metadataFor(id)).toEqual({ title: "Show · MyTake" });
  }
  viewer = null;
  expect(await metadataFor(own)).toEqual({ title: "Show · MyTake" });
  expect(fetchTmdb).not.toHaveBeenCalled();
});

test("a database error while reading the title falls back to the generic tab title", async () => {
  const select = vi.spyOn(db, "select").mockImplementationOnce(() => { throw new Error("Database unavailable"); });
  try {
    expect(await metadataFor(own)).toEqual({ title: "Show · MyTake" });
    expect(select).toHaveBeenCalledTimes(1);
  } finally {
    select.mockRestore();
  }
});
