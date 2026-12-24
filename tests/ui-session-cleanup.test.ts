import { spawnSync } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, test } from "vitest";
import { entries, user } from "../lib/db/schema";

const pg = new PGlite();
const db = drizzle(pg);
const own = "ui-0123456789abcdef01234567@example.test";
const other = "ui-abcdef0123456789abcdef01@example.test";

beforeAll(() => migrate(db, { migrationsFolder: "drizzle" }));
afterAll(() => pg.close());

async function addUsers(emails: string[]) {
  await db.insert(user).values(emails.map(email => ({ id: email, email, name: "Test" })));
  await db.insert(entries).values(emails.map(userId => ({
    userId, mediaType: "movie" as const, tmdbId: 1, status: "watchlist" as const,
  })));
}

test("stopping deletes only this session and its entries", async () => {
  await addUsers([own, other]);
  const { deleteAccount } = await import("../tools/ui-session-cleanup.mjs");
  await deleteAccount(db, own);
  expect(await db.select({ email: user.email }).from(user)).toEqual([{ email: other }]);
  expect(await db.select({ userId: entries.userId }).from(entries)).toEqual([{ userId: other }]);
});

test("leftovers counts exact matches and preserves other libraries", async () => {
  await db.delete(user);
  const keep = ["reader@example.org", "someone@example.test", "ui-abc@example.test", own.replace("a", "A"),
    own.replace("-", "-0"), "x" + own, own + ".com", own.replace(".test", "xtest")];
  await addUsers([...keep, own, other, "ui-000000000000000000000000@example.test"]);
  const { clearLeftovers } = await import("../tools/ui-session-cleanup.mjs");
  expect(await clearLeftovers(db)).toBe(3);
  expect((await db.select().from(user)).map(row => row.email).sort()).toEqual(keep.sort());
  expect((await db.select().from(entries)).map(row => row.userId).sort()).toEqual(keep);
  expect(await clearLeftovers(db)).toBe(0);
});

const database = "postgres://fixture@dev.example.test/test";
const host = ["--host", "dev.example.test"];
const guard = `data:text/javascript,${encodeURIComponent("globalThis.fetch = () => process.exit(42)")}`;

test.each([
  ["missing host", database, []],
  ["wrong host", database, ["--host", "example.test"]],
  ["host override", database + "?host=other.test", host],
  ["hostaddr override", database + "?HostAddr=127.0.0.1", host],
  ["explicit default seed", database, [...host, "--seed", "sample"]],
  ["proxy flags", database, [...host, "--app", "http://127.0.0.1:3000", "--port", "3100"]],
] as const)("refuses %s before connecting", (_, url, flags) => {
  const result = spawnSync(process.execPath, ["--import", guard, "tools/ui-session.mjs", "--clear-leftovers", ...flags], {
    env: { NODE_ENV: "test", DATABASE_URL: url }, encoding: "utf8", timeout: 5000,
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("--clear-leftovers");
  expect(result.stderr).not.toContain(url);
});

test.each(["SIGINT", "SIGTERM", "SIGHUP"])("proxy deletes once on %s", signal => {
  const stub = `
    let email;
    globalThis.fetch = async (url, options) => {
      if (url.pathname?.endsWith("sign-up/email")) {
        email = JSON.parse(options.body).email;
        return new Response();
      }
      if (url.pathname?.endsWith("sign-in/email")) {
        return Response.json({ user: { id: "test" } }, { headers: { "set-cookie": "better-auth.session_token=fake" } });
      }
      const { query, params } = JSON.parse(options.body);
      if (/^delete/i.test(query) && params[0] === email) {
        console.log("deleted");
        process.kill(process.pid, "SIGTERM");
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return Response.json({ fields: [{ name: "id", dataTypeID: 25 }], rows: [["test"]], rowCount: 1 });
    };
    const log = console.log;
    console.log = message => {
      log(message);
      if (message.startsWith("ui-session ready")) process.kill(process.pid, "${signal}");
    };
  `;
  const result = spawnSync(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(stub),
    "tools/ui-session.mjs", "--app", "http://127.0.0.1:3000", "--port", "3100", "--seed", "none"], {
    env: { NODE_ENV: "test", DATABASE_URL: database }, encoding: "utf8", timeout: 5000,
  });
  expect(result.stderr).toBe("");
  expect(result.stdout.split("\n")).toContain("ui-session ready: http://127.0.0.1:3100 (0 entries)");
  expect(result.stdout.match(/deleted/g)).toEqual(["deleted"]);
  expect(result.status).toBe(0);
});
