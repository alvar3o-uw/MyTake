import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { GET, POST } from "../app/api/auth/[...all]/route";

const { after, getDb, sendMail } = vi.hoisted(() => {
  // Better Auth enables its IP limiter at import time in production.
  vi.stubEnv("NODE_ENV", "production");
  return {
    after: vi.fn<(task: () => Promise<void>) => void>(),
    getDb: vi.fn(() => db),
    sendMail: vi.fn<(message: { to: string; subject: string; text: string; html: string }) => Promise<void>>(),
  };
});
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after }));
vi.mock("../lib/db", () => ({ getDb }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const origin = "http://127.0.0.1:3000";
const password = "fixture initial password";
const newPassword = "fixture changed password";
const resetSubject = "Reset your MyTake password";
const changedSubject = "Your MyTake password was changed";
const pg = new PGlite();
const logQuery = vi.fn();
const db = drizzle(pg, { logger: { logQuery } });
const tasks: (() => Promise<void>)[] = [];
let address = 0;

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(() => {
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
  after.mockReset().mockImplementation((task) => { tasks.push(task); });
  sendMail.mockReset().mockResolvedValue(undefined);
  getDb.mockClear();
  logQuery.mockClear();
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

function send(path: string, body?: object, cookie?: string, ip = `192.0.2.${++address}`) {
  const headers = new Headers({ origin, "x-forwarded-for": ip });
  if (cookie) headers.set("cookie", cookie);
  if (body) headers.set("content-type", "application/json");
  const request = new Request(`${origin}/api/auth${path}`, {
    method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body),
  });
  return body ? POST(request) : GET(request);
}

async function drainAfter() {
  while (tasks.length) await Promise.all(tasks.splice(0).map((task) => task()));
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

const requestReset = (email: string, ip?: string) => send("/request-password-reset", { email }, undefined, ip);
const reset = (token: string, candidate = newPassword) => send("/reset-password", { token, newPassword: candidate });
const signIn = (email: string, candidate = password) => send("/sign-in/email", { email, password: candidate });

function tokenFrom(text: string) {
  const link = text.match(/https?:\/\/\S+/)?.[0];
  if (!link) throw new Error("Fixture mail is missing the reset URL");
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token");
  if (!token) throw new Error("Fixture mail is missing the fragment token");
  return token;
}

async function issueToken(email: string) {
  const response = await requestReset(email);
  expect(response.status).toBe(200);
  await drainAfter();
  const message = sendMail.mock.lastCall?.[0];
  expect(message).toMatchObject({ to: email, subject: resetSubject });
  return tokenFrom(message!.text);
}

test.each(["GMAIL_USER", "GMAIL_APP_PASSWORD"])("returns 503 before database work when %s is absent in production", async (missing) => {
  vi.stubEnv(missing, undefined);
  expect((await requestReset("fixture@example.test")).status).toBe(503);
  expect(getDb).not.toHaveBeenCalled();
  expect(logQuery).not.toHaveBeenCalled();
  expect(after).not.toHaveBeenCalled();
  expect(sendMail).not.toHaveBeenCalled();
});

test("known and unknown addresses get the same reply before account lookup, token writes, or mail", async () => {
  const { email, id } = await signUp();
  logQuery.mockClear();

  const known = await requestReset(email);
  const unknown = await requestReset("unknown@example.test");
  expect([known.status, unknown.status]).toEqual([200, 200]);
  expect(await known.text()).toBe(await unknown.text());
  const accountQueries = logQuery.mock.calls.filter(([query]) => /"(?:user|account|verification)"/.test(query));
  expect(accountQueries).toEqual([]);
  expect(sendMail).not.toHaveBeenCalled();

  await drainAfter();
  expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: email, subject: resetSubject }));
  const [message] = sendMail.mock.lastCall!;
  const token = tokenFrom(message.text);
  expect(message.text).toContain(`${origin}/reset-password#token=${token}`);
  const { rows } = await pg.query<{ identifier: string; lifetime: number }>(
    "SELECT identifier, extract(epoch FROM expires_at - created_at)::integer AS lifetime FROM verification WHERE value = $1", [id],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0].lifetime).toBe(3600);
  expect(rows[0].identifier).not.toContain(token);
});

test("four requests from different IPs share three mail attempts, including an SMTP failure, and renew after an hour", async () => {
  const { email } = await signUp();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  sendMail.mockRejectedValueOnce(new Error("Fixture SMTP failure"));
  const start = Date.now();
  const responses = await Promise.all(Array.from({ length: 4 }, () => requestReset(email)));
  expect(responses.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
  expect(new Set(await Promise.all(responses.map((response) => response.text()))).size).toBe(1);
  expect(sendMail).not.toHaveBeenCalled();
  await drainAfter();
  expect(sendMail).toHaveBeenCalledTimes(3);

  vi.setSystemTime(start + 3_599_999);
  expect((await requestReset(email)).status).toBe(200);
  await drainAfter();
  expect(sendMail).toHaveBeenCalledTimes(3);

  vi.setSystemTime(start + 3_600_000);
  expect((await requestReset(email)).status).toBe(200);
  await drainAfter();
  expect(sendMail).toHaveBeenCalledTimes(4);
});

test("one IP gets ten requests per minute and 429 for both known and unknown addresses on flood", async () => {
  const { email } = await signUp();
  const ip = "198.51.100.1";
  vi.useFakeTimers({ toFake: ["Date"] });
  for (let attempt = 0; attempt < 10; attempt++) {
    expect((await requestReset(attempt % 2 ? email : "unknown@example.test", ip)).status).toBe(200);
  }
  for (const target of [email, "unknown@example.test"]) {
    const response = await requestReset(target, ip);
    expect(response.status).toBe(429);
    expect(response.headers.get("x-retry-after")).toBe("60");
  }
  await drainAfter();
  expect(sendMail).toHaveBeenCalledTimes(3);
  vi.setSystemTime(Date.now() + 60_001);
  expect((await requestReset("unknown@example.test", ip)).status).toBe(200);
});

test("reset consumes the token, deletes siblings, revokes all sessions, and queues exactly one change notice", async () => {
  const { email, id, cookie } = await signUp();
  const other = await signUp();
  const secondCookie = sessionCookie(await signIn(email));
  const token = await issueToken(email);
  const sibling = await issueToken(email);
  await issueToken(other.email);
  sendMail.mockClear();
  vi.useFakeTimers({ toFake: ["Date"] });
  const changedAt = new Date();
  const response = await reset(token);
  expect(response.status).toBe(200);
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(sendMail).not.toHaveBeenCalled();

  const { rows } = await pg.query("SELECT value FROM verification WHERE value IN ($1, $2)", [id, other.id]);
  expect(rows).toEqual([{ value: other.id }]);
  for (const oldCookie of [cookie, secondCookie]) {
    expect(await (await send("/get-session", undefined, oldCookie)).json()).toBeNull();
  }
  expect((await signIn(email)).status).toBe(401);
  expect((await signIn(email, newPassword)).status).toBe(200);

  for (const invalid of [token, sibling]) {
    const rejected = await reset(invalid, "fixture rejected password");
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ code: "INVALID_TOKEN" });
  }
  expect((await signIn(email, newPassword)).status).toBe(200);
  await drainAfter();
  expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: email, subject: changedSubject }));
  const notice = sendMail.mock.lastCall![0].text;
  expect(notice).toContain(changedAt.toISOString());
  expect(notice.toLowerCase()).toContain("we signed you out everywhere");
  expect(notice.toLowerCase()).toContain("if this wasn't you, reset your password and reply to this email");
});

test("expired and invalid tokens leave the password unchanged and queue no change notice", async () => {
  const { email } = await signUp();
  vi.useFakeTimers({ toFake: ["Date"] });
  const token = await issueToken(email);
  sendMail.mockClear();
  vi.setSystemTime(Date.now() + 3_600_001);
  for (const invalid of [token, "unknown-fixture-token"]) {
    const response = await reset(invalid);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "INVALID_TOKEN" });
  }
  expect((await signIn(email)).status).toBe(200);
  expect((await signIn(email, newPassword)).status).toBe(401);
  await drainAfter();
  expect(sendMail).not.toHaveBeenCalled();
});

test("a sibling cleanup error stays redacted and preserves the committed reset and queued mail", async () => {
  const { email, id, cookie } = await signUp();
  const sibling = await issueToken(email);
  await pg.query("UPDATE verification SET created_at = '2000-01-01' WHERE value = $1", [id]);
  const usableToken = await issueToken(email);
  sendMail.mockClear();
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  await pg.exec(`
    CREATE FUNCTION fail_fixture_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'fixture cleanup detail';
    END;
    $$;
    CREATE TRIGGER fail_fixture_cleanup BEFORE DELETE ON verification FOR EACH ROW
    WHEN (OLD.created_at = timestamp '2000-01-01') EXECUTE FUNCTION fail_fixture_cleanup();
  `);
  try {
    const response = await reset(usableToken);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await (await send("/get-session", undefined, cookie)).json()).toBeNull();
    expect((await signIn(email, newPassword)).status).toBe(200);
    expect(sendMail).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledExactlyOnceWith(expect.any(String));
    for (const detail of [email, usableToken, sibling, "fixture cleanup detail"]) {
      expect(errorLog.mock.calls[0][0]).not.toContain(detail);
    }
    await drainAfter();
    expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: email, subject: changedSubject }));
  } finally {
    await pg.exec("DROP TRIGGER fail_fixture_cleanup ON verification; DROP FUNCTION fail_fixture_cleanup();");
  }
});
