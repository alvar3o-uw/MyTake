import { fork } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { neonConfig, Pool } from "@neondatabase/serverless";
import { createEmailVerificationToken } from "better-auth/api";
import { hashPassword } from "better-auth/crypto";
import { drizzle as neon } from "drizzle-orm/neon-serverless";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { z } from "zod";
import { account, entries, session, titles, user } from "../lib/db/schema.ts";
import { neonRelay } from "../tests/helpers/neon-relay.ts";
import { catalogue } from "./test-catalogue.mjs";

const { values } = parseArgs({ options: {
  port: { type: "string", default: "3310" },
  "control-port": { type: "string", default: "3311" },
} });
const portNumber = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(65535));
const port = portNumber.parse(values.port);
const controlPort = portNumber.parse(values["control-port"]);
if (port === controlPort) throw new Error("Choose distinct ports");
const host = "127.0.0.1";
const origin = `http://${host}:${port}`;
const secret = randomBytes(32).toString("hex");
const connectionString = "postgresql://fixture@fixture.invalid/fixture";
const unexpectedHosts = [];

const input = z.strictObject({
  entries: z.array(z.strictObject({
    mediaType: z.enum(["movie", "tv"]),
    tmdbId: z.int(),
    status: z.enum(["watchlist", "watching", "watched"]),
    rating: z.int().min(0).max(100).nullable().optional(),
  }).refine(entry => catalogue.some(item => item.mediaType === entry.mediaType && item.tmdbId === entry.tmdbId)
    && (entry.status !== "watchlist" || entry.rating == null))).default([])
    .refine(rows => new Set(rows.map(row => row.tmdbId)).size === rows.length),
});

const pg = await PGlite.create();
const relay = await neonRelay(pg);
const pool = new Pool({ connectionString });
pool.on("error", error => relay.errors.push(error));
const db = neon(pool);

async function createAccount(demo, library) {
  const id = randomUUID();
  const email = demo ? `demo-${id}@demo.invalid` : `${id}@example.test`;
  const password = demo ? undefined : randomBytes(16).toString("hex");
  const hash = password && await hashPassword(password);
  const token = randomUUID();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await db.transaction(async tx => {
    await tx.insert(user).values({
      id, name: demo ? "Demo" : "Tester", email, emailVerified: true, demoExpiresAt: demo ? expiresAt : null,
    });
    if (hash) await tx.insert(account).values({
      id: randomUUID(), providerId: "credential", accountId: id, userId: id, password: hash,
    });
    if (library.length) await tx.insert(entries).values(library.map(entry => ({ ...entry, userId: id })));
    await tx.insert(session).values({ id: randomUUID(), token, userId: id, expiresAt, ipAddress: "" });
  });
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  const cookie = { name: "better-auth.session_token", value: encodeURIComponent(`${token}.${signature}`) };
  return demo ? { cookie } : { email, password, cookie };
}

/** An account that has signed up but not confirmed its email, with the link its email would carry. */
async function createUnconfirmed() {
  const id = randomUUID();
  const email = `${id}@example.test`;
  const password = randomBytes(16).toString("hex");
  const hash = await hashPassword(password);
  await db.transaction(async tx => {
    await tx.insert(user).values({ id, name: "Tester", email, emailVerified: false });
    await tx.insert(account).values({
      id: randomUUID(), providerId: "credential", accountId: id, userId: id, password: hash,
    });
  });
  const token = await createEmailVerificationToken(secret, email, undefined, 3600, { userId: id });
  return { email, password, link: `/confirm-email#token=${token}` };
}

const control = createServer(async (req, res) => {
  function reply(status, data) {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(data));
  }
  if (req.method === "GET" && req.url === "/problems") {
    return reply(200, { unexpectedHosts, relayErrors: relay.errors.map(error => error.name) });
  }
  const demo = req.url === "/demos";
  const unconfirmed = req.url === "/unconfirmed-accounts";
  if (req.method !== "POST" || (!demo && !unconfirmed && req.url !== "/accounts")) return reply(404, {});
  let body = "";
  try {
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    const data = JSON.parse(body || "{}");
    if (demo || unconfirmed) z.strictObject({}).parse(data);
    if (unconfirmed) return reply(200, await createUnconfirmed());
    const { entries } = input.parse(demo ? { entries: [
      { mediaType: "movie", tmdbId: 980001, status: "watched", rating: 85 },
      { mediaType: "tv", tmdbId: 980003, status: "watching" },
    ] } : data);
    reply(200, await createAccount(demo, entries));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) return reply(400, {});
    reply(500, {});
  }
});

const stop = Promise.withResolvers();
let stopping = false;
function shutdown() {
  stopping = true;
  stop.resolve();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
let child;
let closed;
try {
  const local = drizzle(pg);
  await migrate(local, { migrationsFolder: "drizzle" });
  await local.insert(titles).values(catalogue.map(({ mediaType, tmdbId, name, medium, counts }) => ({
    mediaType, tmdbId, name, medium, state: "ok", sortName: name.toLowerCase(), isRomaji: false,
    year: 2022, seasonCount: counts?.length, lastAiredSeason: counts?.length,
    refreshedAt: new Date(), checkedAt: new Date(),
  })));
  control.listen(controlPort, host);
  await once(control, "listening");
  child = fork("node_modules/next/dist/bin/next", ["start", "--hostname", host, "--port", String(port)], {
    execArgv: ["--import", "./tools/test-app-preload.mjs"],
    silent: true,
    env: {
      PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, NODE_ENV: "production",
      TEST_RELAY: neonConfig.wsProxy("fixture.invalid"), DATABASE_URL: connectionString,
      BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: secret, BETTER_AUTH_TELEMETRY: "false",
      NEXT_TELEMETRY_DISABLED: "1", DEMO_ENABLED: "true", VERCEL: "",
      TMDB_READ_ACCESS_TOKEN: "fixture", GMAIL_USER: "", GMAIL_APP_PASSWORD: "",
      CRON_SECRET: "", HEALTHCHECKS_PING_KEY: "", SELF_TEST_EMAIL: "", SELF_TEST_PASSWORD: "",
    },
  });
  child.stdout.resume();
  child.stderr.resume();
  child.on("message", message => {
    if (message.unexpectedHost) unexpectedHosts.push(message.unexpectedHost);
  });
  closed = once(child, "close");
  child.once("exit", () => {
    if (!stopping) process.exitCode = 1;
    shutdown();
  });
  for (let attempt = 0; !stopping; attempt++) {
    if (attempt >= 100) throw new Error("App startup timed out");
    const response = await fetch(origin + "/about", { signal: AbortSignal.timeout(500) }).catch(() => null);
    if (response?.ok && !stopping) {
      await response.text();
      console.log(`Ready ${origin} control http://${host}:${controlPort}`);
      await stop.promise;
      break;
    }
    await delay(100);
  }
} finally {
  control.close();
  control.closeAllConnections();
  if (child) {
    child.kill("SIGTERM");
    await closed;
  }
  await pool.end();
  await relay.close();
  await pg.close();
}
