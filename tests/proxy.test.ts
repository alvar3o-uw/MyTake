import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { POST } from "../app/api/auth/[...all]/route";
import * as auth from "../lib/auth";
import nextConfig from "../next.config";

vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));

const origin = "http://localhost:3000";
const publicPages = ["/", "/sign-in", "/sign-up"];
const pg = new PGlite();
const db = drizzle(pg);
const getAuth = vi.spyOn(auth, "getAuth");

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(() => getAuth.mockClear());
afterEach(() => vi.useRealTimers());

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

async function signUp() {
  const response = await POST(new Request(`${origin}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ name: "Test User", email: `${randomUUID()}@example.com`, password: "sample8!" }),
  }));
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith("better-auth.session_token="));
  if (!cookie) throw new Error("Sign-up did not set a session cookie");
  return cookie.split(";", 1)[0];
}

async function requestPage(path: string, cookie?: string) {
  const { proxy } = await import("../proxy");
  return proxy(new NextRequest(new URL(path, origin), { headers: cookie ? { cookie } : undefined }));
}

test.each(["/library", "/account"])("redirects signed-out %s to sign-in without a session lookup", async (path) => {
  const response = await requestPage(path);
  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toBe(`${origin}/sign-in`);
  expect(getAuth).not.toHaveBeenCalled();
});

test.each(["/library", "/account"])("passes %s with a session cookie through without a session lookup", async (path) => {
  const response = await requestPage(path, "better-auth.session_token=stale");
  expect(response.headers.get("x-middleware-next")).toBe("1");
  expect(getAuth).not.toHaveBeenCalled();
});

test.each(publicPages)("passes signed-out %s through without a session lookup", async (path) => {
  const response = await requestPage(path, "theme=dark");
  expect(response.headers.get("x-middleware-next")).toBe("1");
  expect(getAuth).not.toHaveBeenCalled();
});

test.each(publicPages)("redirects %s to the library with a valid session", async (path) => {
  const response = await requestPage(path, await signUp());
  expect(response.status).toBe(307);
  expect(response.headers.get("location")).toBe(`${origin}/library`);
});

test("passes sign-in through with an invalid cookie", async () => {
  const response = await requestPage("/sign-in", "better-auth.session_token=invalid");
  expect(response.headers.get("x-middleware-next")).toBe("1");
});

test("passes sign-in through with an expired session", async () => {
  const cookie = await signUp();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60 * 1000);

  const response = await requestPage("/sign-in", cookie);
  expect(response.headers.get("x-middleware-next")).toBe("1");
});

test("matches only the five pages and excludes about, API routes, and static files", async () => {
  const { config } = await import("../proxy");
  const matched = [...publicPages, "/library", "/account"];
  const excluded = ["/about", "/api/auth/get-session", "/_next/static/chunk.js", "/favicon.ico", "/library/nested"];

  expect([...matched, ...excluded].filter((url) => unstable_doesMiddlewareMatch({ config, url, nextConfig })))
    .toEqual(matched);
});
