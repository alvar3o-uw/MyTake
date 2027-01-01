import { drainAfter } from "./helpers/after";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { hashPassword } from "better-auth/crypto";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { POST } from "../app/api/auth/[...all]/route";

const sendMail = vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("TEST", "false");
  return vi.fn<(message: { text: string }) => Promise<void>>();
});
vi.mock("server-only", () => ({}));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const pg = new PGlite();
const db = drizzle(pg);
const origin = "http://127.0.0.1:3000";
const password = " fixture password ";
let address = 0;

beforeAll(async () => {
  vi.stubEnv("BETTER_AUTH_URL", origin);
  vi.stubEnv("BETTER_AUTH_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("BETTER_AUTH_TELEMETRY", "false");
  vi.stubEnv("GMAIL_USER", "mailer@example.test");
  vi.stubEnv("GMAIL_APP_PASSWORD", "unused fixture");
  await migrate(db, { migrationsFolder: "drizzle" });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

function send(path: string, body: object, ip = `192.0.2.${++address}`) {
  return POST(new Request(`${origin}/api/auth/${path}`, {
    method: "POST",
    headers: { origin, "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  }));
}

async function mailedToken(path: string, body: object) {
  sendMail.mockClear();
  expect((await send(path, body)).status).toBe(200);
  await drainAfter();
  const token = sendMail.mock.lastCall?.[0].text.match(/#token=([^\s]+)/)?.[1];
  expect(token).toBeTruthy();
  return token!;
}

async function signUp() {
  const email = `${randomUUID()}@example.test`;
  const token = await mailedToken("sign-up/email", { email, password, name: "Fixture User" });
  return { email, token };
}

async function expectPending(email: string) {
  const { rows } = await pg.query(`SELECT email_verified,
    (SELECT count(*)::int FROM session WHERE user_id = "user".id) AS sessions
    FROM "user" WHERE email = $1`, [email]);
  expect(rows).toEqual([{ email_verified: false, sessions: 0 }]);
}

test("only the exact password confirms and signs in with the same link", async () => {
  const { email, token } = await signUp();
  const wrong = await send("confirm-email", { token, password: password.trim() });
  expect(wrong.status).toBe(400);
  expect(await wrong.json()).toMatchObject({ code: "INVALID_PASSWORD" });
  expect(wrong.headers.getSetCookie()).toEqual([]);
  await expectPending(email);

  const response = await send("confirm-email", { token, password });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "confirmed" });
  expect(response.headers.getSetCookie()).toContainEqual(expect.stringMatching(/^better-auth\.session_token=.+/));
  expect((await send("sign-in/email", { email, password })).status).toBe(200);

  for (const candidate of [password, "different"]) {
    const repeat = await send("confirm-email", { token, password: candidate });
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ status: "already-confirmed" });
    expect(repeat.headers.getSetCookie()).toEqual([]);
  }
});

test.each([undefined, "", 123])("confirmation requires a non-empty password (%s)", async (candidate) => {
  const { email, token } = await signUp();
  const response = await send("confirm-email", { token, password: candidate });
  expect(response.status).toBe(400);
  expect(response.headers.getSetCookie()).toEqual([]);
  await expectPending(email);
});

test.each(["missing credential", "long password"])("confirmation refuses a %s", async (reason) => {
  const { email, token } = await signUp();
  if (reason === "missing credential") {
    await pg.query('DELETE FROM account WHERE user_id = (SELECT id FROM "user" WHERE email = $1)', [email]);
  }
  const candidate = reason === "long password" ? "a".repeat(129) : password;
  if (reason === "long password") { // the right password, and still refused for its length
    await pg.query('UPDATE account SET password = $2 WHERE user_id = (SELECT id FROM "user" WHERE email = $1)',
      [email, await hashPassword(candidate)]);
  }
  const response = await send("confirm-email", { token, password: candidate });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "INVALID_PASSWORD" });
  expect(response.headers.getSetCookie()).toEqual([]);
  await expectPending(email);
});

test("after reset only the new password signs in and the older link gives no session", async () => {
  const { email, token } = await signUp();
  const signIn = (candidate: string) => send("sign-in/email", { email, password: candidate });
  expect((await signIn(password)).status).toBe(403);
  await drainAfter();
  const reset = await mailedToken("request-password-reset", { email });
  const newPassword = "changed fixture password";
  expect((await send("confirm-email", { token, password: newPassword })).status).toBe(400);
  await expectPending(email);
  expect((await send("reset-password", { token: reset, newPassword })).status).toBe(200);
  const older = await send("confirm-email", { token, password });
  expect(older.status).toBe(200);
  expect(await older.json()).toEqual({ status: "already-confirmed" });
  expect(older.headers.getSetCookie()).toEqual([]);
  expect((await signIn(password)).status).toBe(401);
  expect((await signIn(newPassword)).status).toBe(200);
});

test("a sixth confirmation from one address in a minute is limited", async () => {
  const { email, token } = await signUp();
  const confirm = (candidate: string) => send("confirm-email", { token, password: candidate }, "198.51.100.1");
  const attempts = [];
  for (let i = 0; i < 5; i++) attempts.push((await confirm("different")).status);
  expect((await confirm(password)).status).toBe(429);
  expect(attempts).toEqual([400, 400, 400, 400, 400]);
  await expectPending(email);
});
