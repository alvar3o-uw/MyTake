import { drainAfter, tasks } from "./helpers/after";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { GET, POST } from "../app/api/auth/[...all]/route";
import { getAccount, listLibrary, verifySession } from "../lib/dal";
import { parseLibraryQuery } from "../lib/library-query";
import { proxy } from "../proxy";

const { sendMail } = vi.hoisted(() => ({
  sendMail: vi.fn<(message: { to: string; subject: string; text: string; html: string }) => Promise<void>>(),
}));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const origin = "http://127.0.0.1:3000";
const secret = randomBytes(32).toString("hex");
const password = "fixture initial password";
const newPassword = "fixture changed password";
const confirmSubject = "Confirm your MyTake email";
const existingSubject = "You already have a MyTake account";
const cookieName = "better-auth.session_token";
const pg = new PGlite();
const logQuery = vi.fn();
const db = drizzle(pg, { logger: { logQuery } });
let requestHeaders = new Headers();
let address = 0;

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", secret);
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
  await migrate(db, { migrationsFolder: "drizzle" });
});

beforeEach(() => {
  sendMail.mockReset().mockResolvedValue(undefined);
  logQuery.mockClear();
  requestHeaders = new Headers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

function send(path: string, body?: object, cookie?: string) {
  const headers = new Headers({ origin, "x-forwarded-for": `192.0.2.${++address}` });
  if (cookie) headers.set("cookie", cookie);
  if (body) headers.set("content-type", "application/json");
  const request = new Request(`${origin}/api/auth${path}`, {
    method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body),
  });
  return body ? POST(request) : GET(request);
}

const signIn = (email: string, candidate = password) => send("/sign-in/email", { email, password: candidate });
const confirm = (token: string, cookie?: string) => send("/confirm-email", { token, password }, cookie);
const reset = (token: string) => send("/reset-password", { token, newPassword });

function requestSignUp(email: string, candidate: unknown = password) {
  return send("/sign-up/email", { email, password: candidate, name: "Fixture User" });
}

async function usersByEmail(email: string) {
  const { rows } = await pg.query<{ id: string }>('SELECT id FROM "user" WHERE email = $1', [email]);
  return rows;
}

async function signUp(email = `${randomUUID()}@example.test`) {
  const response = await requestSignUp(email);
  expect(response.status).toBe(200);
  await drainAfter();
  const [user] = await usersByEmail(email);
  return { email, id: user.id };
}

async function mailedToken(email: string, subject: string, pathname: string) {
  await drainAfter();
  expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: email, subject }));
  const [message] = sendMail.mock.lastCall!;
  const links = message.text.match(/https?:\/\/\S+/g);
  expect(links).toHaveLength(1);
  const link = new URL(links![0]);
  expect(link.origin + link.pathname + link.search).toBe(origin + pathname);
  const token = new URLSearchParams(link.hash.slice(1)).get("token");
  expect(token).toBeTruthy();
  expect(link.hash).toBe(`#token=${token}`);
  expect(message.html).toContain(`href="${link.href}"`);
  sendMail.mockClear();
  return token!;
}

const confirmToken = (email: string) => mailedToken(email, confirmSubject, "/confirm-email");

async function resetToken(email: string) {
  expect((await send("/request-password-reset", { email })).status).toBe(200);
  return mailedToken(email, "Reset your MyTake password", "/reset-password");
}

async function accountState(id: string) {
  const { rows } = await pg.query(`SELECT email_verified,
    (SELECT count(*)::int FROM session WHERE user_id = $1) AS sessions FROM "user" WHERE id = $1`, [id]);
  return rows;
}

async function legacyCookie(id: string) {
  const token = randomBytes(24).toString("hex");
  await pg.query("INSERT INTO session (id, user_id, token, expires_at, updated_at) VALUES ($1, $2, $3, $4, now())",
    [randomUUID(), id, token, new Date(Date.now() + 24 * 60 * 60 * 1000)]);
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `${cookieName}=${encodeURIComponent(`${token}.${signature}`)}`;
}

test("a new email gets one confirm email after the reply, and no session", async () => {
  const email = `${randomUUID()}@example.test`;
  const response = await requestSignUp(email);
  expect(response.status).toBe(200);
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(sendMail).not.toHaveBeenCalled();
  await confirmToken(email);
  const [{ id }] = await usersByEmail(email);
  expect(await accountState(id)).toEqual([{ email_verified: false, sessions: 0 }]);
});

test("new and existing emails get the same reply", async () => {
  const { email, id } = await signUp();
  const token = await confirmToken(email);
  const confirmed = await confirm(token);
  expect(confirmed.status).toBe(200);
  const cookie = confirmed.headers.getSetCookie()[0].split(";", 1)[0];
  const state = () => pg.query(`SELECT "user".*, account.password FROM "user"
    JOIN account ON account.user_id = "user".id WHERE "user".id = $1`, [id]).then(({ rows }) => rows);
  const before = await state();

  const existing = await requestSignUp(email, "different fixture password");
  const fresh = await requestSignUp(`${randomUUID()}@example.test`);
  expect(existing.status).toBe(fresh.status);
  expect(existing.status).toBe(200);
  const body = await existing.text();
  expect(body === await fresh.text()).toBe(true);
  expect(JSON.parse(body)).toEqual({ status: true });
  expect(existing.headers.getSetCookie()).toEqual([]);
  expect(fresh.headers.getSetCookie()).toEqual([]);
  expect(sendMail).not.toHaveBeenCalled();

  await drainAfter();
  expect(sendMail.mock.calls.filter(([message]) => message.to === email))
    .toEqual([[expect.objectContaining({ to: email, subject: existingSubject })]]);
  expect(await state()).toEqual(before);
  expect(await accountState(id)).toEqual([{ email_verified: true, sessions: 1 }]);
  const session = await send("/get-session", undefined, cookie);
  expect(await session.json()).toMatchObject({ user: { id, emailVerified: true } });
});

test("sign-up does no account work before replying", async () => {
  const existing = await signUp();
  sendMail.mockClear();
  logQuery.mockClear();
  const fresh = `${randomUUID()}@example.test`;
  for (const email of [existing.email, fresh]) {
    expect((await requestSignUp(email)).status).toBe(200);
  }
  expect(logQuery).not.toHaveBeenCalled();
  expect(await usersByEmail(fresh)).toEqual([]);
  expect(await usersByEmail(existing.email)).toEqual([{ id: existing.id }]);
  expect(sendMail).not.toHaveBeenCalled();
  expect(tasks).toHaveLength(2);
  await drainAfter();
  expect(await usersByEmail(fresh)).toHaveLength(1);
});

test("two sign-ups at once make one account", async () => {
  const email = `${randomUUID()}@example.test`;
  const [first, second] = await Promise.all([requestSignUp(email), requestSignUp(email)]);
  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(await first.text() === await second.text()).toBe(true);
  expect(tasks).toHaveLength(2);
  await drainAfter();
  const [{ id }] = await usersByEmail(email);
  const { rows } = await pg.query("SELECT id FROM account WHERE user_id = $1", [id]);
  expect(rows).toHaveLength(1);
  expect(await usersByEmail(email)).toHaveLength(1);
  expect(sendMail.mock.calls.filter(([message]) => message.subject === confirmSubject)).toHaveLength(1);
});

test("a deferred sign-up logs a losing insert without the address", async () => {
  // PGlite serializes transactions. Inject the unique-violation error a competing insert can hit.
  await pg.exec(`
    CREATE FUNCTION reject_fixture_signup() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE unique_violation USING MESSAGE = NEW.email;
    END;
    $$;
    CREATE TRIGGER reject_fixture_signup BEFORE INSERT ON "user"
    FOR EACH ROW EXECUTE FUNCTION reject_fixture_signup();
  `);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const email = `${randomUUID()}@example.test`;
  try {
    const response = await requestSignUp(email);
    expect(response.status).toBe(200);
    expect(error).not.toHaveBeenCalled();
    await drainAfter();
    expect(error.mock.calls.flat().join(" ")).toMatch(/MyTake sign-up failed/);
    expect(error.mock.calls.flat().join(" ").includes(email)).toBe(false);
    expect(await usersByEmail(email)).toEqual([]);
    expect(sendMail).not.toHaveBeenCalled();
  } finally {
    await pg.exec('DROP TRIGGER reject_fixture_signup ON "user"; DROP FUNCTION reject_fixture_signup();');
  }
});

test.each([
  { invalidEmail: true, code: "INVALID_EMAIL", candidate: password },
  { invalidEmail: false, code: "INVALID_PASSWORD", candidate: "" },
  { invalidEmail: false, code: "INVALID_PASSWORD", candidate: 123 },
  { invalidEmail: false, code: "PASSWORD_TOO_SHORT", candidate: "a".repeat(7) },
  { invalidEmail: false, code: "PASSWORD_TOO_LONG", candidate: "a".repeat(129) },
])("input errors answer at once and schedule nothing ($code)", async ({ invalidEmail, code, candidate }) => {
  const existing = await signUp();
  sendMail.mockClear();
  logQuery.mockClear();
  const fresh = `${randomUUID()}@example.test`;
  for (const email of [existing.email, fresh]) {
    const response = await requestSignUp(invalidEmail ? `invalid ${email}` : email, candidate);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code });
    expect(response.headers.getSetCookie()).toEqual([]);
  }
  expect(tasks).toHaveLength(0);
  expect(logQuery).not.toHaveBeenCalled();
  expect(sendMail).not.toHaveBeenCalled();
});

test("a 4th email in a window sends nothing, even after a failed SMTP attempt", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = Date.now();
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  sendMail.mockRejectedValueOnce(new Error("fixture SMTP failure"));
  const { email, id } = await signUp();
  expect(error).toHaveBeenCalledWith("MyTake mail delivery failed");

  vi.setSystemTime(start + 1_000);
  const unconfirmed = await signIn(email);
  expect(unconfirmed.status).toBe(401);
  const unconfirmedBody = await unconfirmed.text();
  await drainAfter();
  const duplicate = await requestSignUp(email);
  expect(duplicate.status).toBe(200);
  const duplicateBody = await duplicate.text();
  await drainAfter();
  const attempts = sendMail.mock.calls.length;

  vi.setSystemTime(start + 3_599_999);
  const limitedSignIn = await signIn(email);
  expect(limitedSignIn.status).toBe(401);
  expect(await limitedSignIn.text()).toBe(unconfirmedBody);
  await drainAfter();
  expect(sendMail).toHaveBeenCalledTimes(attempts);
  expect(sendMail.mock.calls.map(([message]) => message.subject))
    .toEqual([confirmSubject, confirmSubject, existingSubject]);

  await pg.query('UPDATE "user" SET email_verified = true WHERE id = $1', [id]);
  const limitedSignUp = await requestSignUp(email);
  expect(limitedSignUp.status).toBe(200);
  expect(await limitedSignUp.text()).toBe(duplicateBody);
  await drainAfter();
  expect(sendMail).toHaveBeenCalledTimes(3);

  vi.setSystemTime(start + 3_600_000);
  const nextWindow = await requestSignUp(email);
  expect(nextWindow.status).toBe(200);
  expect(await nextWindow.text()).toBe(duplicateBody);
  await drainAfter();
  expect(sendMail).toHaveBeenCalledTimes(4);
  expect(sendMail).toHaveBeenLastCalledWith(expect.objectContaining({ to: email, subject: existingSubject }));
});

test("a counting error prevents account email and logs no details", async () => {
  const { email } = await signUp();
  sendMail.mockClear();
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await pg.exec("ALTER TABLE search_rate_limit RENAME TO unavailable_fixture");
  try {
    expect((await signIn(email)).status).toBe(401);
    expect((await requestSignUp(email)).status).toBe(200);
    await drainAfter();
    expect(sendMail).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(2);
    const log = error.mock.calls.flat().join(" ");
    expect(log.includes(email)).toBe(false);
    expect(log.includes("search_rate_limit")).toBe(false);
    expect(log).not.toMatch(/https?:/);
  } finally {
    await pg.exec("ALTER TABLE unavailable_fixture RENAME TO search_rate_limit");
  }
});

test("unconfirmed sign-in: right password sends a link, wrong password sends nothing", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { email, id } = await signUp();
  const original = await confirmToken(email);
  for (const [address, candidate] of [[email, "wrong password"], ["missing@example.test", password]]) {
    const response = await signIn(address, candidate);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
    expect(response.headers.getSetCookie()).toEqual([]);
  }
  await drainAfter();
  expect(sendMail).not.toHaveBeenCalled();

  vi.setSystemTime(Date.now() + 1000);
  const response = await signIn(email);
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(sendMail).not.toHaveBeenCalled();
  expect(await confirmToken(email)).not.toBe(original);
  expect(await accountState(id)).toEqual([{ email_verified: false, sessions: 0 }]);
});

test("fetching the token changes nothing", async () => {
  const { email, id } = await signUp();
  const token = await confirmToken(email);
  for (const path of ["/confirm-email", "/verify-email"]) {
    const response = await send(`${path}?token=${token}`);
    expect(response.status).toBe(404);
    expect(response.headers.getSetCookie()).toEqual([]);
  }
  expect(await accountState(id)).toEqual([{ email_verified: false, sessions: 0 }]);
});

test.each(["signed out", "another account", "signed-in owner"])("a click confirms and signs in (%s)", async (visitor) => {
  const { email, id } = await signUp();
  const token = await confirmToken(email);
  const otherId = randomUUID();
  let previousCookie: string | undefined;
  if (visitor === "another account") {
    await pg.query('INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, $2, $3, true)',
      [otherId, "Other Fixture", `${otherId}@example.test`]);
    previousCookie = await legacyCookie(otherId);
  } else if (visitor === "signed-in owner") {
    previousCookie = await legacyCookie(id);
  }
  if (previousCookie) {
    const session = await send("/get-session", undefined, previousCookie);
    expect(await session.json()).toMatchObject({ user: { id: visitor === "another account" ? otherId : id } });
  }

  const response = await confirm(token, previousCookie);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "confirmed" });
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${cookieName}=`));
  expect(cookie).toContain("HttpOnly");
  const session = await send("/get-session", undefined, cookie!.split(";", 1)[0]);
  expect(await session.json()).toMatchObject({ user: { id, email, emailVerified: true }, session: { userId: id } });
  expect(await accountState(id)).toEqual([{ email_verified: true, sessions: 1 }]);
});

test("a used link signs no one in", async () => {
  const { email, id } = await signUp();
  const token = await confirmToken(email);
  expect((await confirm(token)).status).toBe(200);
  const response = await confirm(token);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "already-confirmed" });
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(await accountState(id)).toEqual([{ email_verified: true, sessions: 1 }]);
});

test("broken, expired and orphan links change nothing", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { email, id } = await signUp();
  const token = await confirmToken(email);

  async function reject(candidate: string, code: string) {
    const response = await confirm(candidate);
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code });
    expect(response.headers.getSetCookie()).toEqual([]);
  }

  const signatureStart = token.lastIndexOf(".") + 1;
  const replacement = token[signatureStart] === "A" ? "B" : "A";
  await reject(token.slice(0, signatureStart) + replacement + token.slice(signatureStart + 1), "INVALID_TOKEN");
  expect(await accountState(id)).toEqual([{ email_verified: false, sessions: 0 }]);

  const issuedAt = Date.now();
  vi.setSystemTime(issuedAt + 3_600_001);
  await reject(token, "TOKEN_EXPIRED");
  expect(await accountState(id)).toEqual([{ email_verified: false, sessions: 0 }]);

  vi.setSystemTime(issuedAt);
  await pg.query('DELETE FROM "user" WHERE id = $1', [id]);
  await reject(token, "USER_NOT_FOUND");
  expect(await accountState(id)).toEqual([]);
  const registeredAgain = await signUp(email);
  expect(registeredAgain.id).not.toBe(id);
  await reject(token, "INVALID_TOKEN");
  expect(await accountState(registeredAgain.id)).toEqual([{ email_verified: false, sessions: 0 }]);
});

test("a password reset confirms the email", async () => {
  const { email, id } = await signUp();
  const older = await confirmToken(email);
  const token = await resetToken(email);
  const rejected = await reset("invalid-reset-token");
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toMatchObject({ code: "INVALID_TOKEN" });
  expect(await accountState(id)).toEqual([{ email_verified: false, sessions: 0 }]);

  expect((await reset(token)).status).toBe(200);
  expect(await accountState(id)).toEqual([{ email_verified: true, sessions: 0 }]);
  const confirmation = await confirm(older);
  expect(confirmation.status).toBe(200);
  expect(await confirmation.json()).toEqual({ status: "already-confirmed" });
  expect(confirmation.headers.getSetCookie()).toEqual([]);
  expect(await accountState(id)).toEqual([{ email_verified: true, sessions: 0 }]);
  expect((await signIn(email, newPassword)).status).toBe(200);
});

test("a password reset succeeds if confirmation fails, and its used token cannot confirm the email", async () => {
  const { email, id } = await signUp();
  await drainAfter();
  sendMail.mockClear();
  const token = await resetToken(email);
  await pg.exec(`
    CREATE FUNCTION fail_fixture_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'fixture confirmation detail';
    END;
    $$;
    CREATE TRIGGER fail_fixture_confirmation BEFORE UPDATE OF email_verified ON "user"
    FOR EACH ROW EXECUTE FUNCTION fail_fixture_confirmation();
  `);
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const response = await reset(token);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(error).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/MyTake .*verification.*failed/));
    const [message] = error.mock.lastCall!;
    expect(message).not.toContain(email);
    expect(message).not.toContain(token);
    expect(message).not.toContain("fixture confirmation detail");
  } finally {
    await pg.exec('DROP TRIGGER fail_fixture_confirmation ON "user"; DROP FUNCTION fail_fixture_confirmation();');
  }

  const used = await reset(token);
  expect(used.status).toBe(400);
  expect(await used.json()).toMatchObject({ code: "INVALID_TOKEN" });
  expect(await accountState(id)).toEqual([{ email_verified: false, sessions: 0 }]);
  expect((await signIn(email)).status).toBe(401);
  expect((await signIn(email, newPassword)).status).toBe(401);
});

test("existing sessions keep working", async () => {
  const id = randomUUID();
  const email = `${id}@example.test`;
  await pg.query('INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, $2, $3, false)',
    [id, "Legacy Fixture", email]);
  const cookie = await legacyCookie(id);
  requestHeaders.set("cookie", cookie);
  const response = await send("/get-session", undefined, cookie);
  expect(await response.json()).toMatchObject({ user: { id, emailVerified: false } });

  for (const path of ["/library", "/account"]) {
    const page = await proxy(new NextRequest(`${origin}${path}`, { headers: requestHeaders }));
    expect(page.headers.get("x-middleware-next")).toBe("1");
  }
  await expect(verifySession()).resolves.toEqual({ userId: id });
  await expect(listLibrary(parseLibraryQuery({}))).resolves.toMatchObject({ items: [] });
  await expect(getAccount()).resolves.toEqual({ email });
});
