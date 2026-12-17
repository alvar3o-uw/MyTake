import { drainAfter, tasks } from "./helpers/after";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { buffer } from "node:stream/consumers";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import * as route from "../app/api/auth/[...all]/route";
import { createSignedInAccount } from "./helpers/session";

const { sendMail } = vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("TEST", "false");
  return { sendMail: vi.fn<(message: { to: string; subject: string; text: string; html: string }) => Promise<void>>() };
});
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const pg = new PGlite();
const db = drizzle(pg);
const password = "fixture starting password";
const newPassword = "fixture replacement password";
const changedSubject = "Your MyTake password was changed";
const otherDevices = "We signed you out on your other devices.";
const body = { currentPassword: password, newPassword };
const methods = ["GET", "POST", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE"] as const;
const origin = "https://mytake.example.test";
let address = 0;
let loopback: string;

// Exercise the app's method exports over HTTP. The public origin simulates TLS termination.
const server = createServer(async (incoming, outgoing) => {
  try {
    const method = methods.find((candidate) => candidate === incoming.method);
    if (!method) return outgoing.writeHead(405).end();
    const request = new Request(new URL(incoming.url!, origin), {
      method,
      headers: incoming.headers as HeadersInit,
      body: method === "GET" || method === "HEAD" ? undefined : new Uint8Array(await buffer(incoming)),
    });
    const response = await route[method](request);
    for (const [key, value] of response.headers) {
      if (key !== "set-cookie") outgoing.setHeader(key, value);
    }
    const cookies = response.headers.getSetCookie();
    if (cookies.length) outgoing.setHeader("set-cookie", cookies);
    outgoing.writeHead(response.status).end(Buffer.from(await response.arrayBuffer()));
  } catch {
    outgoing.destroy();
  }
});

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
  await migrate(db, { migrationsFolder: "drizzle" });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  loopback = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => sendMail.mockReset().mockResolvedValue(undefined));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (server.listening) {
    server.close();
    await once(server, "close");
  }
  await pg.close();
  vi.unstubAllEnvs();
});

function send(path: string, payload?: object, {
  cookie, ip = `192.0.2.${++address}`, from = origin, method = payload ? "POST" : "GET",
}: { cookie?: string; ip?: string; from?: string; method?: typeof methods[number] } = {}) {
  const headers = new Headers({ origin: from, "x-forwarded-for": ip });
  if (cookie) headers.set("cookie", cookie);
  if (payload) headers.set("content-type", "application/json");
  return fetch(`${loopback}/api/auth${path}`, {
    method, headers, body: payload && JSON.stringify(payload), redirect: "manual",
  });
}

function sessionCookie(response: Response) {
  const cookies = response.headers.getSetCookie().filter(
    (value) => value.startsWith("__Secure-better-auth.session_token="),
  );
  expect(cookies).toEqual([expect.stringMatching(/^[^=]+=[^;]+;.*\bHttpOnly\b.*\bSecure\b/)]);
  return cookies[0].split(";", 1)[0];
}

const signIn = (email: string, candidate = password) => send("/sign-in/email", { email, password: candidate });
const change = (cookie: string | undefined, payload = body, ip?: string) =>
  send("/change-password", payload, { cookie, ip });
const getSession = async (cookie: string) => (await send("/get-session", undefined, { cookie })).json();

async function signUp() {
  const fixture = await createSignedInAccount(
    async (request) => fetch(new URL(new URL(request.url).pathname, loopback), {
      method: request.method, headers: request.headers, body: await request.text(),
    }),
    origin, db, { password, headers: { "x-forwarded-for": `192.0.2.${++address}` } },
  );
  sendMail.mockClear();
  return fixture;
}

async function twoSessions() {
  const fixture = await signUp();
  const second = await signIn(fixture.email);
  expect(second.status).toBe(200);
  return { ...fixture, secondCookie: sessionCookie(second) };
}

async function expectOldCredentials(fixture: Awaited<ReturnType<typeof twoSessions>>) {
  for (const cookie of [fixture.cookie, fixture.secondCookie]) {
    expect(await getSession(cookie)).toMatchObject({ user: { id: fixture.id } });
  }
  expect((await signIn(fixture.email, newPassword)).status).toBe(401);
  expect((await signIn(fixture.email)).status).toBe(200);
  expect(tasks).toHaveLength(0);
  expect(sendMail).not.toHaveBeenCalled();
}

test.each([true, false, undefined])("AC1–AC2 rotate sessions and queue one notice with revokeOtherSessions=%s",
  async (revokeOtherSessions) => {
    const fixture = await twoSessions();
    const other = await signUp();
    const response = await send("/change-password", { ...body, revokeOtherSessions }, { cookie: fixture.cookie });
    expect(response.status).toBe(200);
    const freshCookie = sessionCookie(response);
    expect(freshCookie).not.toBe(fixture.cookie);
    const { token } = await response.json();
    expect(await getSession(freshCookie)).toMatchObject({ user: { id: fixture.id }, session: { token } });
    expect(await getSession(fixture.cookie)).toBeNull();
    expect(await getSession(fixture.secondCookie)).toBeNull();
    expect(await getSession(other.cookie)).toMatchObject({ user: { id: other.id } });
    expect((await signIn(fixture.email)).status).toBe(401);
    expect((await signIn(fixture.email, newPassword)).status).toBe(200);
    expect(tasks).toHaveLength(1);
    expect(sendMail).not.toHaveBeenCalled();
    await drainAfter();
    expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      to: fixture.email, subject: changedSubject, text: expect.stringContaining(otherDevices),
    }));
  },
);

test.each([
  ["AC3 wrong current password", { ...body, currentPassword: "fixture wrong password" }, "INVALID_PASSWORD"],
  ["AC4 short new password", { ...body, newPassword: "short" }, "PASSWORD_TOO_SHORT"],
  ["AC4 long new password", { ...body, newPassword: "a".repeat(129) }, "PASSWORD_TOO_LONG"],
  ["AC4 long current password", { ...body, currentPassword: "a".repeat(129) }, "PASSWORD_TOO_LONG"],
])("%s leaves credentials and sessions working and queues no notice", async (_label, payload, code) => {
  const fixture = await twoSessions();
  const response = await change(fixture.cookie, payload);
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code });
  expect(response.headers.getSetCookie()).toEqual([]);
  await expectOldCredentials(fixture);
});

test("AC5 allows five attempts per address in 60 seconds", async () => {
  const fixture = await twoSessions();
  const wrong = { ...body, currentPassword: "fixture wrong password" };
  const ip = "198.51.100.1";
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  const responses: Response[] = [];
  for (let attempt = 0; attempt < 6; attempt++) responses.push(await change(fixture.cookie, wrong, ip));
  expect(responses.map(({ status }) => status)).toEqual([400, 400, 400, 400, 400, 429]);
  expect(responses[5].headers.get("x-retry-after")).toBe("60");
  expect((await change(fixture.cookie, wrong, "198.51.100.2")).status).toBe(400);
  vi.setSystemTime(start + 60_000);
  expect((await change(fixture.cookie, wrong, ip)).status).toBe(400);
  await expectOldCredentials(fixture);
});

test("AC3 a rejected change leaves even a session due for refresh untouched", async () => {
  const fixture = await twoSessions();
  const readSession = async () =>
    (await send("/get-session?disableRefresh=true", undefined, { cookie: fixture.cookie })).json();
  const original = await readSession();
  expect(original).toMatchObject({ user: { id: fixture.id } });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60 * 1000);

  const response = await change(fixture.cookie, { ...body, currentPassword: "fixture wrong password" });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "INVALID_PASSWORD" });
  expect(await readSession()).toEqual(original);
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(tasks).toHaveLength(0);
});

test("AC6 refuses signed-out requests and keeps submitted passwords out of logs", async () => {
  const fixture = await twoSessions();
  const logs = (["debug", "info", "log", "warn", "error"] as const)
    .map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  const response = await change(undefined);
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
  expect(response.headers.getSetCookie()).toEqual([]);
  for (const log of logs) {
    expect(log.mock.calls.flat().join(" ")).not.toContain(password);
    expect(log.mock.calls.flat().join(" ")).not.toContain(newPassword);
  }
  await expectOldCredentials(fixture);
});

test("AC6 refuses a database-expired session cookie", async () => {
  const fixture = await twoSessions();
  await pg.query("UPDATE session SET expires_at = now() - interval '1 day' WHERE token = $1", [fixture.token]);
  const response = await change(fixture.cookie);
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
  expect(await getSession(fixture.secondCookie)).toMatchObject({ user: { id: fixture.id } });
  expect((await signIn(fixture.email, newPassword)).status).toBe(401);
  expect((await signIn(fixture.email)).status).toBe(200);
  expect(tasks).toHaveLength(0);
});

test("AC6 refuses an untrusted origin before mutating anything", async () => {
  const fixture = await twoSessions();
  const response = await send("/change-password", body, { cookie: fixture.cookie, from: "https://untrusted.example.test" });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: "INVALID_ORIGIN" });
  await expectOldCredentials(fixture);
});

test("AC6 returns 404 for other methods and disabled routes", async () => {
  const fixture = await twoSessions();
  for (const method of methods.filter((method) => method !== "POST")) {
    expect((await send("/change-password", undefined, { cookie: fixture.cookie, method })).status, method).toBe(404);
  }
  for (const path of ["/revoke-other-sessions", "/change-email", "/update-user", "/list-sessions",
    "/delete-user/callback", "/verify-email", "/send-verification-email", "/callback/fixture", "/reset-password/fixture"]) {
    expect((await send(path, {}, { cookie: fixture.cookie })).status, path).toBe(404);
  }
  await expectOldCredentials(fixture);
});

test("overlapping changes sharing a current password yield one winner and one notice", async () => {
  const fixture = await twoSessions();
  const attempts = [
    { cookie: fixture.cookie, payload: body },
    { cookie: fixture.secondCookie, payload: { ...body, newPassword: "fixture competing replacement" } },
  ];
  const replies = await Promise.all(attempts.map(({ cookie, payload }) => change(cookie, payload)));
  expect(replies.map(({ status }) => status).sort()).toEqual([200, 400]);
  const winner = replies.findIndex(({ status }) => status === 200);
  const rejected = replies[1 - winner];
  expect(await rejected.json()).toMatchObject({ code: "INVALID_PASSWORD" });
  expect(rejected.headers.getSetCookie()).toEqual([]);
  expect(await getSession(sessionCookie(replies[winner]))).toMatchObject({ user: { id: fixture.id } });
  for (const { cookie } of attempts) expect(await getSession(cookie)).toBeNull();
  expect((await signIn(fixture.email, attempts[winner].payload.newPassword)).status).toBe(200);
  expect((await signIn(fixture.email, attempts[1 - winner].payload.newPassword)).status).toBe(401);
  expect(tasks).toHaveLength(1);
  await drainAfter();
  expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: fixture.email, subject: changedSubject }));
});

test("a cleanup failure rolls back the password and session changes and queues no notice", async () => {
  const fixture = await twoSessions();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await pg.exec(`
    CREATE FUNCTION fail_session_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'fixture cleanup detail';
    END;
    $$;
    CREATE TRIGGER fail_session_cleanup BEFORE DELETE ON session FOR EACH ROW
    EXECUTE FUNCTION fail_session_cleanup();
  `);
  try {
    const response = await change(fixture.cookie);
    expect(response.status).toBe(500);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(log).toHaveBeenCalled();
    expect(log.mock.calls.flat().join(" ")).not.toMatch(/fixture cleanup detail|fixture starting password|fixture replacement password/);
    await expectOldCredentials(fixture);
  } finally {
    await pg.exec("DROP TRIGGER fail_session_cleanup ON session; DROP FUNCTION fail_session_cleanup();");
  }
});

test("an SMTP failure after the reply leaves the committed change in place", async () => {
  const fixture = await twoSessions();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  sendMail.mockRejectedValueOnce(new Error("fixture SMTP unavailable"));
  const response = await change(fixture.cookie);
  expect(response.status).toBe(200);
  const cookie = sessionCookie(response);
  expect(sendMail).not.toHaveBeenCalled();
  await drainAfter();
  expect(sendMail).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith("MyTake mail delivery failed");
  expect(await getSession(cookie)).toMatchObject({ user: { id: fixture.id } });
  expect(await getSession(fixture.secondCookie)).toBeNull();
  expect((await signIn(fixture.email)).status).toBe(401);
  expect((await signIn(fixture.email, newPassword)).status).toBe(200);
});

test("AC8 reset still signs out everywhere and delete accepts the reset password", async () => {
  const fixture = await twoSessions();
  const changed = await change(fixture.cookie);
  expect(changed.status).toBe(200);
  const fresh = sessionCookie(changed);
  const second = sessionCookie(await signIn(fixture.email, newPassword));
  await drainAfter();
  sendMail.mockClear();

  expect((await send("/request-password-reset", { email: fixture.email })).status).toBe(200);
  await drainAfter();
  const link = sendMail.mock.lastCall?.[0].text.match(/https?:\/\/\S+/)?.[0];
  expect(link).toBeDefined();
  const token = new URLSearchParams(new URL(link!).hash.slice(1)).get("token");
  const resetPassword = "fixture reset password";
  expect((await send("/reset-password", { token, newPassword: resetPassword })).status).toBe(200);
  expect(await getSession(fresh)).toBeNull();
  expect(await getSession(second)).toBeNull();
  await drainAfter();
  expect(sendMail.mock.lastCall?.[0]).toMatchObject({
    to: fixture.email, subject: changedSubject, text: expect.stringContaining("We signed you out everywhere."),
  });

  const signedIn = await signIn(fixture.email, resetPassword);
  expect(signedIn.status).toBe(200);
  const cookie = sessionCookie(signedIn);
  expect((await send("/delete-user", { password: resetPassword }, { cookie })).status).toBe(200);
  expect(await getSession(cookie)).toBeNull();
  expect((await signIn(fixture.email, resetPassword)).status).toBe(401);
});
