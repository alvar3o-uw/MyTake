import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { neonRelay } from "../tests/helpers/neon-relay.ts";

// Run from the repo root with a fresh `npm run build`.
const token = randomUUID();
const secret = randomBytes(32).toString("hex");
const fixtureNote = "Session log probe library entry";
const signature = createHmac("sha256", secret).update(token).digest("base64");
const cookie = `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
const sessionLookup = /from "session"/i;
const output = { stdout: [], stderr: [] };

const pg = await PGlite.create();
const relay = await neonRelay(pg);
let server;
let closed;
try {
  await migrate(drizzle(pg), { migrationsFolder: "drizzle" });
  const user = randomUUID();
  await pg.query('INSERT INTO "user" (id, name, email, email_verified) VALUES ($1, $2, $3, TRUE)',
    [user, "Session log fixture", "session-probe@example.test"]);
  await pg.query(`INSERT INTO "session" (id, token, user_id, expires_at, updated_at)
    VALUES ($1, $2, $3, now() + interval '7 days', now())`, [randomUUID(), token, user]);
  await pg.exec(`INSERT INTO titles (media_type, tmdb_id, state, name, sort_name, is_romaji, medium, refreshed_at, checked_at)
    VALUES ('movie', 1, 'ok', 'Session Fixture', 'session fixture', false, 'Film', now(), now())`);
  await pg.query(`INSERT INTO entries (id, user_id, media_type, tmdb_id, status, take)
    VALUES ($1, $2, 'movie', 1, 'watched', $3)`, [randomUUID(), user, fixtureNote]);

  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const preload = `
    const Socket = globalThis.WebSocket;
    globalThis.WebSocket = class extends Socket {
      constructor(url, ...args) {
        if (new URL(url).hostname !== "session-probe.invalid") throw new Error("Unexpected database host");
        super(${JSON.stringify(`ws://${neonConfig.wsProxy("session-probe.invalid")}`)}, ...args);
      }
    };
  `;
  server = spawn(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(preload)}`,
    "node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port),
  ], { env: {
    PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, NODE_ENV: "production",
    DATABASE_URL: "postgresql://fixture@session-probe.invalid/fixture",
    BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: secret, BETTER_AUTH_TELEMETRY: "false",
    NEXT_TELEMETRY_DISABLED: "1",
  } });
  closed = once(server, "close");
  for (const [name, chunks] of Object.entries(output)) server[name].on("data", (chunk) => chunks.push(chunk));
  for (let attempt = 0; ; attempt++) {
    assert.ok(attempt < 80 && server.exitCode === null, "next start did not become ready");
    if (await fetch(`${origin}/about`, { signal: AbortSignal.timeout(500) }).then((res) => res.ok, () => false)) break;
    await delay(100);
  }

  const request = () => fetch(`${origin}/library`, {
    headers: { cookie }, redirect: "manual", signal: AbortSignal.timeout(8000),
  });
  const normal = await request();
  const normalBody = await normal.text();
  const normalEntry = normalBody.includes(fixtureNote);
  console.log(`Signed-in /library status=${normal.status} fixtureEntry=${normalEntry}`);
  assert.ok(normal.status === 200 && normalEntry, "Signed-in library did not render its fixture entry");

  const before = relay.statements.length;
  relay.rejectNext(sessionLookup, "08006");
  const failed = await request();
  const failedBody = await failed.text();
  const queried = relay.statements.slice(before).some((statement) => sessionLookup.test(statement));
  const tokenInResponse = [failedBody, ...Array.from(failed.headers.values())].some((value) => value.includes(token));
  console.log(`Failed /library status=${failed.status} sessionLookup=${queried} tokenInResponse=${tokenInResponse}`);
  assert.ok(queried && !failedBody.includes(fixtureNote), "Injected session failure did not interrupt the library render");
  assert.equal(tokenInResponse, false);
  assert.equal(relay.errors.length, 0);
} finally {
  if (server) {
    server.kill("SIGTERM");
    await closed;
  }
  await relay.close();
  await pg.close();
}

const serverLogs = Object.fromEntries(Object.entries(output).map(([name, chunks]) => [name, Buffer.concat(chunks)]));
const matches = Object.entries(serverLogs).map(([name, input]) => {
  const { status, stdout } = spawnSync("grep", ["-aFn", "--", token], { input, encoding: "utf8" });
  assert.ok(status === 0 || status === 1, "grep failed to scan server output");
  const lines = stdout.trimEnd().split("\n").filter(Boolean);
  console.log(`grep ${name} tokenHits=${lines.length}`);
  for (const line of lines) console.log(line.replaceAll(token, "[redacted]").replaceAll(signature, "[redacted]"));
  return lines.length;
});
assert.ok(Object.values(serverLogs).some((log) => log.includes("08006")), "Server output did not confirm the injected SQLSTATE");
assert.equal(matches.reduce((total, count) => total + count, 0), 0, "Synthetic session token reached server output");
