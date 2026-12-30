import { PGlite } from "@electric-sql/pglite";
import { Pool } from "@neondatabase/serverless";
import { afterAll, beforeAll, expect, test } from "vitest";
import { neonRelay } from "./helpers/neon-relay";

const pg = new PGlite();
const pool = new Pool({ connectionString: "postgresql://fixture@relay.invalid/fixture" });
let relay: Awaited<ReturnType<typeof neonRelay>>;

beforeAll(async () => {
  await pg.exec("CREATE TABLE notes (id int)");
  relay = await neonRelay(pg);
});

afterAll(async () => {
  await pool.end();
  await relay.close();
  await pg.close();
});

test("parallel transactions see only committed rows and preserve each other's writes", async () => {
  const [first, second] = await Promise.all([pool.connect(), pool.connect()]);
  try {
    await first.query("BEGIN");
    await first.query("INSERT INTO notes VALUES (1)");
    const other = second.query("BEGIN");
    const before = await first.query("SELECT id FROM notes");
    await first.query("ROLLBACK");
    await other;
    await second.query("INSERT INTO notes VALUES (2)");
    const during = await second.query("SELECT id FROM notes");
    await second.query("COMMIT");
    expect(before.rows).toEqual([{ id: 1 }]);
    expect(during.rows).toEqual([{ id: 2 }]);
    expect((await first.query("SELECT id FROM notes")).rows).toEqual([{ id: 2 }]);
  } finally {
    first.release(true);
    second.release(true);
  }
});

test("concurrent writers cannot read each other's uncommitted inserts", async () => {
  async function write(id: number) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO notes VALUES ($1)", [id]);
      return (await client.query("SELECT id FROM notes WHERE id >= 10")).rows;
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }
  expect(await Promise.all([write(10), write(11)])).toEqual([[{ id: 10 }], [{ id: 11 }]]);
});

test("disconnect rolls back before the next connection reads", async () => {
  const owner = await pool.connect();
  await owner.query("BEGIN");
  await owner.query("INSERT INTO notes VALUES (3)");
  const waiting = pool.query("SELECT id FROM notes WHERE id = 3");
  owner.release(true);
  expect((await waiting).rows).toEqual([]);
});
