import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { expect, test } from "vitest";
import { neonRelay } from "./helpers/neon-relay";

test("AC1 raw show statuses and AC15 warm-cache purge on a production build", async () => {
  const pg = await PGlite.create();
  const relay = await neonRelay(pg);
  const host = "127.0.0.1";
  const output: string[] = [];
  const scratch = mkdtempSync(join(tmpdir(), "show-route-"));
  const calls = join(scratch, "tmdb.log");
  const outage = join(scratch, "outage");
  writeFileSync(calls, "");
  const callCount = () => readFileSync(calls, "utf8").split("\n").length - 1;
  let server: ReturnType<typeof spawn> | undefined;
  let closed: Promise<unknown> | undefined;
  try {
    await migrate(drizzle(pg), { migrationsFolder: "drizzle" });
    const secret = randomBytes(32).toString("hex");
    const token = randomUUID();
    const signature = createHmac("sha256", secret).update(token).digest("base64");
    const cookie = `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    const otherToken = randomUUID();
    const otherSignature = createHmac("sha256", secret).update(otherToken).digest("base64");
    const otherCookie = `better-auth.session_token=${encodeURIComponent(`${otherToken}.${otherSignature}`)}`;
    const cronSecret = randomUUID();
    const owner = randomUUID();
    const other = randomUUID();
    const own = randomUUID();
    const foreign = randomUUID();
    const sameTitle = randomUUID();
    const movie = randomUUID();
    await pg.query(`INSERT INTO "user" (id, name, email, email_verified)
      VALUES ($1, 'Owner', 'owner@example.test', true), ($2, 'Other', 'other@example.test', true)`, [owner, other]);
    await pg.query(`INSERT INTO "session" (id, token, user_id, expires_at, updated_at)
      VALUES ($1, $2, $3, now() + interval '1 day', now()),
             ($4, $5, $6, now() + interval '1 day', now())`, [randomUUID(), token, owner, randomUUID(), otherToken, other]);
    await pg.query(`INSERT INTO entries (id, user_id, media_type, tmdb_id, status, take)
      VALUES ($1, $2, 'tv', 301, 'watching', 'Owner-only take'),
             ($3, $4, 'tv', 302, 'watched', 'Another user private take'),
             ($5, $2, 'movie', 303, 'watched', 'Private film take'),
             ($6, $4, 'tv', 301, 'watching', 'Second account take')`, [own, owner, foreign, other, movie, sameTitle]);
    await pg.exec(`INSERT INTO titles (media_type, tmdb_id, state, name, sort_name, is_romaji, medium, refreshed_at, checked_at)
      VALUES ('tv', 301, 'ok', 'Local Show', 'local show', false, 'TV', now(), now())`);
    await pg.query(`INSERT INTO episode_ticks (id, entry_id, user_id, tmdb_episode_id, season_number, episode_number, verified_at)
      VALUES ($1, $2, $3, 501, 1, 1, now() - interval '1 day')`, [randomUUID(), own, owner]);

    const listener = createServer().listen(0, host);
    await once(listener, "listening");
    const { port } = listener.address() as AddressInfo;
    const released = once(listener, "close");
    listener.close();
    await released;
    const origin = `http://${host}:${port}`;
    const ws = neonConfig.wsProxy;
    if (typeof ws !== "function") throw new Error("Missing loopback DB relay");
    const preload = `
      import { appendFileSync, existsSync } from "node:fs";
      const Socket = globalThis.WebSocket;
      globalThis.WebSocket = class extends Socket {
        constructor(url, ...args) {
          if (new URL(url).hostname !== "shows-probe.invalid") throw new Error("Unexpected database host");
          super(${JSON.stringify(`ws://${ws("shows-probe.invalid", 5432)}`)}, ...args);
        }
      };
      const originalFetch = globalThis.fetch;
      globalThis.fetch = async (input, ...rest) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin === ${JSON.stringify(origin)}) return originalFetch(input, ...rest);
        console.log("Show test fetch", url.pathname);
        appendFileSync(${JSON.stringify(calls)}, url.pathname + "\\n");
        if (url.hostname !== "api.themoviedb.org" || !url.pathname.startsWith("/3/tv/301")) {
          throw new Error("Unexpected outbound fetch");
        }
        if (existsSync(${JSON.stringify(outage)})) return new Response(null, { status: 503 });
        const summary = { id: 401, season_number: 1, name: "Season 1", air_date: "2001-01-01", episode_count: 1 };
        const season = { season_number: summary.season_number, episodes: [
          { id: 501, season_number: 1, episode_number: 1, name: "Pilot", air_date: summary.air_date },
        ] };
        if (url.pathname.endsWith("/season/1")) return Response.json({ ...summary, ...season });
        return Response.json({ id: 301, seasons: [summary], "season/1": season });
      };
    `;
    server = spawn(process.execPath, [
      "--import", `data:text/javascript,${encodeURIComponent(preload)}`,
      "node_modules/next/dist/bin/next", "start", "--hostname", host, "--port", String(port),
    ], { env: {
      PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, NODE_ENV: "production",
      DATABASE_URL: "postgresql://fixture@shows-probe.invalid/fixture",
      BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: secret, BETTER_AUTH_TELEMETRY: "false",
      NEXT_TELEMETRY_DISABLED: "1", TMDB_READ_ACCESS_TOKEN: "local-fixture", CRON_SECRET: cronSecret,
    } });
    closed = once(server, "close");
    server.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    server.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    for (let attempt = 0; ; attempt++) {
      expect(attempt < 80 && server.exitCode === null, output.join("")).toBe(true);
      if (await fetch(`${origin}/about`, { signal: AbortSignal.timeout(500) }).then((response) => response.ok, () => false)) break;
      await delay(100);
    }

    const request = (id: string, sessionCookie = cookie) => fetch(`${origin}/shows/${id}`, {
      headers: sessionCookie ? { cookie: sessionCookie } : {}, redirect: "manual", signal: AbortSignal.timeout(8000),
    });
    async function denied(id: string, sessionCookie: string) {
      const before = callCount();
      const response = await request(id, sessionCookie);
      expect(await response.text()).not.toMatch(/Private film take|Another user private take|Owner-only take|Local Show|Second account take/);
      expect(callCount(), `outbound requests while denying ${id}`).toBe(before);
      return response.status;
    }
    const statuses: number[] = [];
    for (const id of [foreign, movie, randomUUID(), "bad-id"]) {
      statuses.push(await denied(id, cookie));
    }
    expect(await denied(sameTitle, cookie)).toBe(404);
    const beforeAnonymous = callCount();
    const anonymous = await request(own, "");
    await anonymous.text();
    expect(callCount()).toBe(beforeAnonymous);
    const signedIn = await request(own);
    const body = await signedIn.text();
    console.log(`Production /shows denied=${statuses.join(",")} signed-out=${anonymous.status} owner=${signedIn.status}`);
    expect(statuses).toEqual([404, 404, 404, 404]);
    expect(anonymous.status).toBe(307);
    expect(new URL(anonymous.headers.get("location")!, origin).pathname).toBe("/sign-in");
    expect(signedIn.status, output.join("")).toBe(200);
    // The owner's page (slice 5) shows the show and the owner's own take and episodes.
    expect(body).toMatch(/<h1[^>]*>Local Show<\/h1>/);
    expect(body).toMatch(/Owner-only take/);
    expect(body).toMatch(/Pilot/);
    const warmCalls = callCount();
    expect(await (await request(own)).text()).toMatch(/Pilot/);
    expect(callCount()).toBe(warmCalls);
    for (const id of [own, movie, randomUUID(), "bad-id"]) {
      expect(await denied(id, otherCookie)).toBe(404);
    }
    expect(output.join("")).not.toMatch(/Show test fetch (?!\/3\/tv\/301\b)/);

    // AC15 purge sequence, with an already warm production Next cache.
    writeFileSync(outage, "");
    const expire = await fetch(`${origin}/api/cron/titles`, {
      method: "POST", headers: { authorization: `Bearer ${cronSecret}` },
    });
    expect.soft(expire.status, "S1 cache invalidation").toBe(204);
    await pg.exec(readFileSync("scripts/purge-tmdb.sql", "utf8"));
    expect.soft(await (await request(own)).text(), "S1 purged show").not.toMatch(/Pilot/);
    expect.soft((await pg.query("SELECT tmdb_episode_id, season_number, verified_at FROM episode_ticks")).rows,
      "S1 a warm cache cannot restore the copy").toEqual([
      { tmdb_episode_id: 501, season_number: null, verified_at: null },
    ]);
    expect(relay.errors).toEqual([]);
  } finally {
    server?.kill();
    await closed;
    await relay.close();
    await pg.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 25_000);
