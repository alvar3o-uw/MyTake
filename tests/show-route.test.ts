import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { expect, test } from "vitest";
import { neonRelay } from "./helpers/neon-relay";

test("AC1 next start returns raw 404 for denied shows, a sign-in redirect, and 200 for the owner", async () => {
  const pg = await PGlite.create();
  const relay = await neonRelay(pg);
  const host = "127.0.0.1";
  const output: string[] = [];
  let server: ReturnType<typeof spawn> | undefined;
  let closed: Promise<unknown> | undefined;
  try {
    await migrate(drizzle(pg), { migrationsFolder: "drizzle" });
    const secret = randomBytes(32).toString("hex");
    const token = randomUUID();
    const signature = createHmac("sha256", secret).update(token).digest("base64");
    const cookie = `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    const owner = randomUUID();
    const other = randomUUID();
    const own = randomUUID();
    const foreign = randomUUID();
    const movie = randomUUID();
    await pg.query(`INSERT INTO "user" (id, name, email, email_verified)
      VALUES ($1, 'Owner', 'owner@example.test', true), ($2, 'Other', 'other@example.test', true)`, [owner, other]);
    await pg.query(`INSERT INTO "session" (id, token, user_id, expires_at, updated_at)
      VALUES ($1, $2, $3, now() + interval '1 day', now())`, [randomUUID(), token, owner]);
    await pg.query(`INSERT INTO entries (id, user_id, media_type, tmdb_id, status, take)
      VALUES ($1, $2, 'tv', 301, 'watching', 'Owner-only take'),
             ($3, $4, 'tv', 302, 'watched', 'Another user private take'),
             ($5, $2, 'movie', 303, 'watched', 'Private film take')`, [own, owner, foreign, other, movie]);
    await pg.exec(`INSERT INTO titles (media_type, tmdb_id, state, name, sort_name, is_romaji, medium, refreshed_at, checked_at)
      VALUES ('tv', 301, 'ok', 'Local Show', 'local show', false, 'TV', now(), now())`);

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
        if (url.hostname !== "api.themoviedb.org" || !url.pathname.startsWith("/3/tv/301")) {
          throw new Error("Unexpected outbound fetch");
        }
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
      NEXT_TELEMETRY_DISABLED: "1", TMDB_READ_ACCESS_TOKEN: "local-fixture",
    } });
    closed = once(server, "close");
    server.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    server.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    for (let attempt = 0; ; attempt++) {
      expect(attempt < 80 && server.exitCode === null, output.join("")).toBe(true);
      if (await fetch(`${origin}/about`, { signal: AbortSignal.timeout(500) }).then((response) => response.ok, () => false)) break;
      await delay(100);
    }

    const request = (id: string, signedIn = true) => fetch(`${origin}/shows/${id}`, {
      headers: signedIn ? { cookie } : {}, redirect: "manual", signal: AbortSignal.timeout(8000),
    });
    const statuses: number[] = [];
    for (const id of [foreign, movie, randomUUID(), "bad-id"]) {
      const response = await request(id);
      statuses.push(response.status);
      expect(await response.text()).not.toMatch(/Private film take|Another user private take|Owner-only take|Local Show/);
    }
    const anonymous = await request(own, false);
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
    expect(output.join("")).not.toMatch(/Show test fetch (?!\/3\/tv\/301\b)/);
    expect(relay.errors).toEqual([]);
  } finally {
    server?.kill();
    await closed;
    await relay.close();
    await pg.close();
  }
}, 25_000);
