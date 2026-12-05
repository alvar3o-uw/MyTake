import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { GET, POST } from "../app/api/auth/[...all]/route";
import * as auth from "../lib/auth";
import * as dal from "../lib/dal";
import { entries, searchRateLimit } from "../lib/db/schema";

const { after, sendMail } = vi.hoisted(() => {
  // Better Auth enables its IP limiter at import time in production.
  vi.stubEnv("NODE_ENV", "production");
  return {
    after: vi.fn<(task: () => Promise<void>) => void>(),
    sendMail: vi.fn<(message: { to: string; text: string }) => Promise<void>>(),
  };
});
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const origin = "http://127.0.0.1:3000";
const password = "fixture current password";
const wrongPassword = { password: "fixture wrong password" };
const pg = new PGlite();
const db = drizzle(pg);
const tasks: (() => Promise<void>)[] = [];
let address = 0;
let requestHeaders: Headers;

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(() => {
  requestHeaders = new Headers();
  after.mockReset().mockImplementation((task) => { tasks.push(task); });
  sendMail.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  tasks.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

function send(path: string, body?: object | string, cookie?: string, ip = `192.0.2.${++address}`) {
  const headers = new Headers({ origin, "x-forwarded-for": ip });
  if (cookie) headers.set("cookie", cookie);
  if (body !== undefined) headers.set("content-type", "application/json");
  const request = new Request(`${origin}/api/auth${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return body === undefined ? GET(request) : POST(request);
}

function sessionCookie(response: Response) {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith("better-auth.session_token="));
  if (!cookie) throw new Error("Fixture did not get a session cookie");
  return cookie.split(";", 1)[0];
}

async function signUp() {
  const email = `${randomUUID()}@example.test`;
  const response = await send("/sign-up/email", { email, password, name: "Fixture User" });
  expect(response.status).toBe(200);
  const { user } = await response.json();
  return { email, id: user.id as string, cookie: sessionCookie(response) };
}

async function drainAfter() {
  while (tasks.length) await Promise.all(tasks.splice(0).map((task) => task()));
}

async function issueResetToken(email: string) {
  expect((await send("/request-password-reset", { email })).status).toBe(200);
  await drainAfter();
  const message = sendMail.mock.lastCall?.[0];
  expect(message).toMatchObject({ to: email });
  const link = message?.text.match(/https?:\/\/\S+/)?.[0];
  const token = link && new URLSearchParams(new URL(link).hash.slice(1)).get("token");
  if (!token) throw new Error("Fixture mail did not get a reset token");
  return token;
}

async function signUpWithData() {
  const user = await signUp();
  await db.insert(entries).values({ userId: user.id, tmdbId: 1, mediaType: "movie", status: "watchlist" });
  await db.insert(searchRateLimit).values({ userId: user.id, operation: "search", windowStart: Date.now(), count: 1 });
  return { ...user, token: await issueResetToken(user.email) };
}

async function rowCounts(userId: string) {
  const { rows } = await pg.query(`SELECT
    (SELECT count(*)::int FROM "user" WHERE id = $1) AS users,
    (SELECT count(*)::int FROM session WHERE user_id = $1) AS sessions,
    (SELECT count(*)::int FROM account WHERE user_id = $1) AS accounts,
    (SELECT count(*)::int FROM entries WHERE user_id = $1) AS entries,
    (SELECT count(*)::int FROM search_rate_limit WHERE user_id = $1) AS rate_limits,
    (SELECT count(*)::int FROM verification WHERE value = $1) AS verifications`, [userId]);
  return rows[0];
}

const populatedAccount = { users: 1, sessions: 1, accounts: 1, entries: 1, rate_limits: 2, verifications: 1 };

test.each([
  ["missing password", {}],
  ["empty password", { password: "" }],
  ["non-string password", { password: 42 }],
  ["invalid JSON", '{"password":'],
])("delete-user rejects %s before calling Better Auth even with a fresh session", async (_label, body) => {
  const { id, cookie } = await signUpWithData();
  const handler = vi.spyOn(auth.getAuth(), "handler");
  const getAuth = vi.spyOn(auth, "getAuth");

  expect((await send("/delete-user", body, cookie)).status).toBe(400);
  expect(getAuth).not.toHaveBeenCalled();
  expect(handler).not.toHaveBeenCalled();
  expect(await rowCounts(id)).toEqual(populatedAccount);
});

test("the wrong password leaves the account and its data in place", async () => {
  const { id, cookie } = await signUpWithData();
  const response = await send("/delete-user", wrongPassword, cookie);

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "INVALID_PASSWORD" });
  expect(await rowCounts(id)).toEqual(populatedAccount);
});

test("the correct password deletes only the caller's account and data, expires sessions, and sends no mail", async () => {
  const { email, id, cookie, token } = await signUpWithData();
  const other = await signUpWithData();
  const secondSession = await send("/sign-in/email", { email, password });
  expect(secondSession.status).toBe(200);
  const secondCookie = sessionCookie(secondSession);
  await issueResetToken(email);
  expect(await rowCounts(id)).toEqual({ ...populatedAccount, sessions: 2, verifications: 2 });
  sendMail.mockClear();

  const response = await send("/delete-user", { password }, cookie);

  expect(response.status).toBe(200);
  expect(response.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^better-auth\.session_token=;.*\bMax-Age=0(?:;|$)/i));
  expect(await rowCounts(id)).toEqual({ users: 0, sessions: 0, accounts: 0, entries: 0, rate_limits: 0, verifications: 0 });
  expect(await rowCounts(other.id)).toEqual(populatedAccount);
  for (const oldCookie of [cookie, secondCookie]) {
    expect(await (await send("/get-session", undefined, oldCookie)).json()).toBeNull();
  }
  expect((await send("/sign-in/email", { email, password })).status).toBe(401);
  expect((await send("/sign-in/email", { email: other.email, password })).status).toBe(200);
  const rejectedReset = await send("/reset-password", { token, newPassword: "fixture new password" });
  expect(rejectedReset.status).toBe(400);
  expect(await rejectedReset.json()).toMatchObject({ code: "INVALID_TOKEN" });
  await drainAfter();
  expect(sendMail).not.toHaveBeenCalled();
});

test("a verification cleanup error is redacted and does not fail a committed deletion", async () => {
  const { email, id, cookie, token } = await signUpWithData();
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  await pg.exec(`
    CREATE FUNCTION fail_fixture_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'fixture cleanup detail';
    END;
    $$;
    CREATE TRIGGER fail_fixture_cleanup BEFORE DELETE ON verification FOR EACH ROW
    EXECUTE FUNCTION fail_fixture_cleanup();
  `);
  try {
    const response = await send("/delete-user", { password }, cookie);
    expect(response.status).toBe(200);
    expect(await rowCounts(id)).toEqual({ users: 0, sessions: 0, accounts: 0, entries: 0, rate_limits: 0, verifications: 1 });
    expect(errorLog).toHaveBeenCalledExactlyOnceWith(expect.any(String));
    for (const detail of [email, id, token, "fixture cleanup detail"]) {
      expect(errorLog.mock.calls[0][0]).not.toContain(detail);
    }
  } finally {
    await pg.exec("DROP TRIGGER fail_fixture_cleanup ON verification; DROP FUNCTION fail_fixture_cleanup();");
  }
});

test("delete-user allows five attempts per IP in 60 seconds", async () => {
  const { cookie } = await signUp();
  const ip = "198.51.100.1";
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  const attempts: Response[] = [];
  for (let attempt = 0; attempt < 6; attempt++) {
    attempts.push(await send("/delete-user", wrongPassword, cookie, ip));
  }
  expect(attempts.map(({ status }) => status)).toEqual([400, 400, 400, 400, 400, 429]);
  expect(attempts[5].headers.get("x-retry-after")).toBe("60");
  expect((await send("/delete-user", wrongPassword, cookie, "198.51.100.2")).status).toBe(400);
  vi.setSystemTime(start + 60_000);
  expect((await send("/delete-user", wrongPassword, cookie, ip)).status).toBe(400);
});

test("getAccount returns the signed-in email and redirects with an expired session cookie", async () => {
  const { email, cookie } = await signUp();
  requestHeaders.set("cookie", cookie);
  await expect(dal.getAccount()).resolves.toEqual({ email });

  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60 * 1000);
  await expect(dal.getAccount()).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
});

test("getAccount redirects a signed-out request to sign-in", async () => {
  await expect(dal.getAccount()).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
});
