import { createSignedInAccount } from "./helpers/session";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { POST as auth } from "../app/api/auth/[...all]/route";
import { entries, mailSend, session } from "../lib/db/schema";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
vi.mock("../lib/db", () => ({ getDb: () => db }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail }) } }));

const pg = new PGlite();
const db = drizzle(pg);
const origin = "https://mytake.example.test";
const path = "/api/cron/self-test";
const secret = randomUUID();
const key = randomUUID();
const mailbox = "mailer@example.test";
const sendMail = vi.fn();
const reports: string[] = [];
const calls: string[] = [];
let requestHeaders: Headers;
let probe: Awaited<ReturnType<typeof createSignedInAccount>>;
let other: typeof probe;
let route: typeof import("../app/api/cron/self-test/route");
let unanswered = "";

function request(method = "GET", cookie = "", authorized = true) {
  requestHeaders = new Headers({ cookie });
  if (authorized) requestHeaders.set("authorization", "Bearer " + secret);
  return new Request(origin + path, { method, headers: requestHeaders });
}

beforeAll(async () => {
  for (const [name, value] of Object.entries({
    BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: randomUUID(), BETTER_AUTH_TELEMETRY: "false",
    GMAIL_USER: mailbox, GMAIL_APP_PASSWORD: randomUUID(), CRON_SECRET: secret,
  })) vi.stubEnv(name, value);
  await migrate(db, { migrationsFolder: "drizzle" });
  other = await createSignedInAccount(auth, origin, db);
  probe = await createSignedInAccount(auth, origin, db, { password: randomUUID() });
  await db.delete(session).where(eq(session.userId, probe.id));
  await db.insert(entries).values([other, probe].map(({ id }) => ({
    userId: id, mediaType: "movie" as const, tmdbId: 10, status: "watched" as const, rating: 80,
  })));
});

async function state(id: string) {
  return {
    entries: await db.select().from(entries).where(eq(entries.userId, id)),
    sessions: await db.select().from(session).where(eq(session.userId, id)),
  };
}

let original: Awaited<ReturnType<typeof state>>;
beforeEach(async () => {
  original = await state(other.id);
  await db.update(entries).set({ rating: 80, status: "watched" }).where(eq(entries.userId, probe.id));
  await db.delete(mailSend);
  vi.stubEnv("SELF_TEST_EMAIL", probe.email);
  vi.stubEnv("SELF_TEST_PASSWORD", probe.password);
  vi.stubEnv("HEALTHCHECKS_PING_KEY", key);
  sendMail.mockReset().mockResolvedValue({ accepted: [mailbox], rejected: [], response: "250 OK" });
  reports.length = calls.length = 0;
  unanswered = "";
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    calls.push(req.url);
    if (url.origin === "https://hc-ping.com") {
      reports.push(url.pathname + " " + await req.text());
      return new Response("OK");
    }
    if (url.origin !== origin) throw new Error("Unexpected host");
    if (url.pathname === unanswered) {
      return new Promise<Response>((_, reject) => {
        req.signal.addEventListener("abort", () => reject(new Error("private network detail")));
      });
    }
    requestHeaders = req.headers;
    if (url.pathname === path && req.method === "POST") return route.POST(req);
    if (url.pathname.startsWith("/api/auth/") && req.method === "POST") return auth(req);
    return new Response(null, { status: 404 });
  });
  route = await import("../app/api/cron/self-test/route");
});

afterEach(async () => {
  vi.unstubAllGlobals();
  expect(await state(other.id)).toEqual(original);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
});

async function run(signIn = "success", save = "success", email = "success") {
  const response = await route.GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    signIn: signIn === "success", save: save === "success", email: email === "success",
  });
  const expected = [signIn, save, email].map((reason, i) => {
    const slug = ["sign-in", "save", "email"][i];
    return "/" + key + "/mytake-" + slug + (reason === "success" ? "" : "/fail") + " " + reason;
  });
  expect(reports.sort()).toEqual(process.env.HEALTHCHECKS_PING_KEY ? expected.sort() : []);
  const result = await state(probe.id);
  if (signIn !== "sign-out failed") expect(result.sessions).toEqual([]);
  if (save === "success") expect(result.entries[0].rating).toEqual(expect.any(Number));
  expect(result.entries[0].rating !== 80).toBe(save === "success");
  if (email === "success") expect(sendMail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: mailbox }));
}

test("AC4 nightly sign-in changes a rating, counts one message and signs out", async () => {
  await run();
  expect(await db.$count(mailSend)).toBe(1);
  expect(calls.filter(url => url.startsWith(origin))).toEqual([
    origin + "/api/auth/sign-in/email", origin + path, origin + "/api/auth/sign-out",
  ]);
});

test("AC5 wrong password skips save and still sends email", async () => {
  vi.stubEnv("SELF_TEST_PASSWORD", randomUUID());
  await run("sign-in failed", "not tested: sign-in failed");
});

test.each(["SELF_TEST_EMAIL", "SELF_TEST_PASSWORD"])("AC5 missing %s", async name => {
  vi.stubEnv(name, "");
  await run("missing credentials", "not tested: sign-in failed");
});

test("AC5 no watched title still signs out and sends email", async () => {
  await db.update(entries).set({ status: "watching" }).where(eq(entries.userId, probe.id));
  await run("success", "save failed");
});

test("AC5 SMTP rejection still allows sign-in and save", async () => {
  sendMail.mockRejectedValueOnce(new Error("private SMTP detail"));
  await run("success", "success", "email failed");
});

test("AC5 unanswered sign-in still reports all three", async () => {
  unanswered = "/api/auth/sign-in/email";
  await run("sign-in failed", "not tested: sign-in failed");
}, 85_000);

test("AC6 both methods require the secret before any work", async () => {
  const before = await state(probe.id);
  expect((await route.GET(request("GET", "", false))).status).toBe(401);
  expect((await route.POST(request("POST", other.cookie, false))).status).toBe(401);
  expect(await state(probe.id)).toEqual(before);
  expect(calls).toEqual([]);
  expect(sendMail).not.toHaveBeenCalled();
});

test("AC6 save refuses another account's session", async () => {
  const before = await state(probe.id);
  expect((await route.POST(request("POST", other.cookie))).status).toBe(403);
  expect(await state(probe.id)).toEqual(before);
});

test("AC4 no ping key runs locally without reports", async () => {
  vi.stubEnv("HEALTHCHECKS_PING_KEY", "");
  await run();
  expect(calls.every(url => url.startsWith(origin))).toBe(true);
});

test("AC5 unanswered sign-out leaves a session and fails sign-in", async () => {
  unanswered = "/api/auth/sign-out";
  await run("sign-out failed");
  expect((await state(probe.id)).sessions).toHaveLength(1);
}, 85_000);
