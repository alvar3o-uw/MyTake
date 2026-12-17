import "./helpers/no-smtp";
import { drainAfter } from "./helpers/after";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { GET, POST } from "../app/api/auth/[...all]/route";
import { verifySession } from "../lib/dal";
import { createSignedInAccount } from "./helpers/session";

vi.hoisted(() => {
  // Better Auth reads this at import time to enable the production rate limit.
  vi.stubEnv("NODE_ENV", "production");
});
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));

const origin = "http://127.0.0.1:3000";
const password = "sample8!";
const invalidCredentials = { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" };
const pg = new PGlite();
const db = drizzle(pg);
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
  address++;
  requestHeaders = new Headers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

function credentials() {
  return { email: `${randomUUID()}@example.com`, password };
}

function send(path: string, body?: object, cookie?: string) {
  const headers = new Headers({ origin, "x-forwarded-for": `192.0.2.${address}` });
  if (cookie) headers.set("cookie", cookie);
  if (body) headers.set("content-type", "application/json");
  const request = new Request(`${origin}/api/auth${path}`, {
    method: body ? "POST" : "GET",
    headers,
    body: body && JSON.stringify(body),
  });
  return body ? POST(request) : GET(request);
}

function sessionCookie(response: Response) {
  return response.headers.getSetCookie().find((cookie) => cookie.startsWith("better-auth.session_token="));
}

async function signUp() {
  const login = credentials();
  const response = await send("/sign-up/email", { ...login, name: "Test User" });
  expect(response.status).toBe(200);
  await drainAfter();
  return { ...login, response };
}

function signedInAccount() {
  return createSignedInAccount(POST, origin, db, {
    ...credentials(),
    headers: { "x-forwarded-for": `192.0.2.${address}` },
  });
}

test("sign-up with an eight-character password creates an unconfirmed user without a session", async () => {
  const { email, response } = await signUp();
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(await response.json()).toEqual({ status: true });
  expect((await pg.query('SELECT email_verified FROM "user" WHERE email = $1', [email])).rows)
    .toEqual([{ email_verified: false }]);
  expect(await (await send("/get-session")).json()).toBeNull();
});

test("sign-up stores a password hash for the credential account", async () => {
  const { email } = await signUp();
  const { rows } = await pg.query<{ password: string }>(
    `SELECT account.password FROM account JOIN "user" ON account.user_id = "user".id
     WHERE "user".email = $1 AND account.provider_id = 'credential'`,
    [email],
  );
  expect(rows).toHaveLength(1);
  expect(Boolean(rows[0].password)).toBe(true);
  expect(rows[0].password === password).toBe(false);
});

test("duplicate email returns a sessionless success and preserves the account even with different casing", async () => {
  const { email, id } = await signedInAccount();
  const account = () => pg.query(`SELECT "user".*, account.password FROM "user" JOIN account
    ON account.user_id = "user".id WHERE lower(email) = $1`, [email]);
  const before = await account();
  expect(before.rows).toMatchObject([{ id }]);
  const logs = (["debug", "info", "warn", "error"] as const)
    .map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  const response = await send("/sign-up/email", { email: email.toUpperCase(), password: "duplicate password", name: "Duplicate" });
  expect(response.status).toBe(200);
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(await response.json()).toEqual({ status: true });
  await drainAfter();
  expect((await account()).rows).toEqual(before.rows);
  expect(logs.flatMap((log) => log.mock.calls).flat().join(" ").toLowerCase()).not.toContain(email);
});

test("sign-up refuses a seven-character password", async () => {
  const { email } = credentials();
  const response = await send("/sign-up/email", { email, password: password.slice(1), name: "Test User" });
  expect(response.status).toBe(400);
  expect((await response.json()).code).toBe("PASSWORD_TOO_SHORT");
  expect(Boolean(sessionCookie(response))).toBe(false);
});

test("the correct password signs in and the session cookie is HttpOnly", async () => {
  const { email } = await signedInAccount();
  const response = await send("/sign-in/email", { email, password });
  expect(response.status).toBe(200);
  const signedInCookie = sessionCookie(response);
  if (!signedInCookie) throw new Error("Sign-in did not set a session cookie");
  expect(signedInCookie.split("; ").slice(1)).toContain("HttpOnly");
  const session = await send("/get-session", undefined, signedInCookie.split(";", 1)[0]);
  expect((await session.json()).user.email).toBe(email);
});

test("wrong password and unknown email return the same error and no session", async () => {
  const { email } = await signedInAccount();
  for (const login of [{ email, password: "incorrect" }, credentials()]) {
    const response = await send("/sign-in/email", login);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(invalidCredentials);
    expect(Boolean(sessionCookie(response))).toBe(false);
  }
});

test("sign-out invalidates the session even if the old cookie is sent again", async () => {
  const { cookie } = await signedInAccount();
  expect((await send("/sign-out", {}, cookie)).status).toBe(200);
  const response = await send("/get-session", undefined, cookie);
  expect(response.status).toBe(200);
  expect((await response.json()) === null).toBe(true);
});

test("the fourth quick sign-in from one address is rate limited", async () => {
  const { email } = await signUp();
  vi.useFakeTimers({ toFake: ["Date"] });
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await send("/sign-in/email", { email, password: "incorrect" });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual(invalidCredentials);
  }
  const response = await send("/sign-in/email", { email, password: "incorrect" });
  expect(response.status).toBe(429);
  expect(response.headers.get("x-retry-after")).toBe("10");
  expect(Boolean(sessionCookie(response))).toBe(false);
});

test("verifySession redirects a request without a session to sign-in", async () => {
  await expect(verifySession()).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
});

test("verifySession returns a valid user ID and redirects an expired session to sign-in", async () => {
  const { cookie } = await signedInAccount();
  requestHeaders.set("cookie", cookie);
  const { user } = await (await send("/get-session", undefined, cookie)).json();
  await expect(verifySession()).resolves.toEqual({ userId: user.id });

  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60 * 1000);
  await expect(verifySession()).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
});

test.each(["/change-email", "/revoke-other-sessions", "/update-user", "/delete-user/callback", "/verify-email", "/send-verification-email"])(
  "the unused %s endpoint returns 404 even when signed in",
  async (path) => {
    const { cookie } = await signedInAccount();
    const response = await send(path, {}, cookie);
    expect(response.status).toBe(404);
  },
);

test.each(["/request-password-reset", "/reset-password", "/reset-password/fixture-token", "/delete-user", "/confirm-email", "/verify-email", "/send-verification-email"])(
  "the GET %s endpoint returns 404",
  async (path) => {
    expect((await send(path)).status).toBe(404);
  },
);

test.each([
  ["/request-password-reset", { email: "invalid" }],
  ["/reset-password", { token: "invalid", newPassword: password }],
  ["/confirm-email", {}],
  ["/confirm-email", { token: "" }],
  ["/confirm-email", { token: 123 }],
])("POST %s is available for Better Auth validation", async (path, body) => {
  expect((await send(path, body)).status).toBe(400);
});

test("the browser client signs up with the email's local part and signs in after confirmation", async () => {
  const login = credentials();
  let cookie: string | undefined;
  const paths: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const { pathname } = new URL(input, origin);
    paths.push(pathname);
    const response = await send(pathname.slice("/api/auth".length), JSON.parse(String(init.body ?? "{}")), cookie);
    cookie = sessionCookie(response)?.split(";", 1)[0];
    return response;
  });

  const client = await import("../lib/auth-client");
  const signedUp = await client.signUp(login);
  expect(signedUp.error).toBeNull();
  expect(signedUp.data).toEqual({ status: true });
  expect(cookie).toBeUndefined();
  await drainAfter();
  const { rows } = await pg.query('UPDATE "user" SET email_verified = true WHERE email = $1 RETURNING name', [login.email]);
  expect(rows).toEqual([{ name: login.email.split("@", 1)[0] }]);

  const signedIn = await client.signIn(login);
  expect(signedIn.error).toBeNull();
  expect(signedIn.data?.user.email).toBe(login.email);
  expect(Boolean(cookie)).toBe(true);

  const signedOut = await client.signOut();
  expect(signedOut.error).toBeNull();
  expect(paths).toEqual(["/api/auth/sign-up/email", "/api/auth/sign-in/email", "/api/auth/sign-out"]);
});
