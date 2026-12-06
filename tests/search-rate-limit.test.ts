import { randomBytes } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { POST } from "../app/api/auth/[...all]/route";
import { GET } from "../app/api/search/route";
import { searchTitles } from "../lib/tmdb";
import { createSignedInAccount } from "./helpers/session";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("../lib/tmdb", { spy: true });

const origin = "http://127.0.0.1:3000";
const pg = new PGlite();
const db = drizzle(pg);
let requestHeaders: Headers;

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(() => {
  vi.mocked(searchTitles).mockReset().mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

async function signUp() {
  const { cookie } = await createSignedInAccount(POST, origin, db);
  return new Headers({ cookie });
}

function search(headers?: Headers, query = "kite") {
  const request = new Request(`${origin}/api/search?q=${encodeURIComponent(query)}`, { headers });
  requestHeaders = request.headers;
  return GET(request);
}

test("AC2 allows 30 valid searches per user in a fixed 60-second window", async () => {
  const firstUser = await signUp();
  const secondUser = await signUp();
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();

  expect((await search()).status).toBe(401);
  expect((await search(firstUser, " x ")).status).toBe(400);
  expect(searchTitles).not.toHaveBeenCalled();
  expect((await search(firstUser)).status).toBe(200);

  vi.setSystemTime(start + 30_500);
  const remaining = await Promise.all(Array.from({ length: 29 }, () => search(firstUser)));
  expect(remaining.map((response) => response.status)).toEqual(Array(29).fill(200));

  const limited = await search(firstUser);
  expect(limited.status).toBe(429);
  expect(limited.headers.get("Retry-After")).toBe("30");
  expect(limited.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await limited.json()).toEqual({ error: "Too many searches, try again later" });
  expect(searchTitles).toHaveBeenCalledTimes(30);
  expect((await search(secondUser)).status).toBe(200);

  vi.setSystemTime(start + 59_999);
  const finalMillisecond = await search(firstUser);
  expect(finalMillisecond.status).toBe(429);
  expect(finalMillisecond.headers.get("Retry-After")).toBe("1");
  expect(searchTitles).toHaveBeenCalledTimes(31);

  vi.setSystemTime(start + 60_000);
  expect((await search(firstUser)).status).toBe(200);
  expect(searchTitles).toHaveBeenCalledTimes(32);
});

test("AC3 returns 503 without calling TMDB when the limiter query fails", async () => {
  const user = await signUp();
  await pg.exec("ALTER TABLE IF EXISTS search_rate_limit RENAME TO unavailable_search_rate_limit");
  try {
    const response = await search(user);
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ error: "Search is down, try again" });
    expect(searchTitles).not.toHaveBeenCalled();
  } finally {
    await pg.exec("ALTER TABLE IF EXISTS unavailable_search_rate_limit RENAME TO search_rate_limit");
  }
});
