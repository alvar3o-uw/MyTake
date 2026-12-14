import { readFile, realpath, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { z } from "zod";
import { openDb } from "../lib/db/index.ts";
import { entries, titles } from "../lib/db/schema.ts";
import { inTransaction } from "../lib/db/transaction.ts";
import { airedTicks, allAiredEpisodesTicked, insertTicks, tickedEpisodeIds, type TickCopy } from "../lib/show-progress.ts";
import { checkTitle, getShowEpisodeLists, TmdbError } from "../lib/tmdb/index.ts";

const approval = z.object({ id: z.uuid(), progressRevision: z.number().int().nonnegative() });
const previewSchema = z.object({ cutoff: z.iso.date(), entries: z.array(approval) });
type Approval = z.infer<typeof approval>;
type Entry = typeof entries.$inferSelect;
type Db = ReturnType<typeof openDb>;

class ReconcileError extends Error {}

function verifyHost(databaseUrl: string | undefined, host: string | undefined) {
  const url = URL.parse(databaseUrl ?? "");
  if (!databaseUrl || !host || !url || !["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== host
    || [...url.searchParams.keys()].some((key) => /^host(addr)?$/i.test(key))) {
    throw new ReconcileError("DATABASE_URL must match the required --host.");
  }
  return databaseUrl;
}

async function previewPath(path: string, apply: boolean) {
  const repo = await realpath(fileURLToPath(new URL("..", import.meta.url)));
  const target = apply ? await realpath(path) : join(await realpath(dirname(path)), basename(path));
  if (target === repo || target.startsWith(repo + sep)) {
    throw new ReconcileError("The preview file must be outside the repository.");
  }
  return target;
}

async function reconciliation(
  db: Pick<Db, "select">, entry: Entry, aired: TickCopy[],
) {
  const ticked = await tickedEpisodeIds(db, entry.id);
  const copies = entry.status === "watched" && !ticked.size ? aired : [];
  const status = copies.length || allAiredEpisodesTicked(aired, ticked) ? "watched" : "watching";
  return { copies, status, changed: copies.length > 0 || status !== entry.status } as const;
}

export async function runReconcile(args: string[], {
  databaseUrl = process.env.DATABASE_URL,
  connect,
  print = console.log,
}: {
  databaseUrl?: string;
  connect?: (url: string) => Db | PgliteDatabase;
  print?: (line: string) => void;
} = {}) {
  const { values: { host, preview, apply, only } } = parseArgs({
    args, options: { host: { type: "string" }, preview: { type: "string" }, apply: { type: "string" }, only: { type: "string" } },
  });
  const approvedUrl = verifyHost(databaseUrl, host);
  if ((!preview && !apply) || (apply && (preview || !only)) || (!apply && only)) {
    throw new ReconcileError("Use --preview <file> for a dry run or --apply <file> --only <comma-separated entry IDs>.");
  }
  const path = await previewPath((apply ?? preview)!, !!apply);
  let cutoff = new Date().toISOString().slice(0, 10);
  let approved: Map<string, number> | undefined;
  if (apply) {
    const saved = previewSchema.parse(JSON.parse(await readFile(path, "utf8")));
    if (saved.cutoff > cutoff) throw new ReconcileError("The preview cutoff is in the future.");
    cutoff = saved.cutoff;
    const revisions = new Map(saved.entries.map(({ id, progressRevision }) => [id, progressRevision]));
    approved = new Map();
    for (const id of z.array(z.uuid()).nonempty().parse(only!.split(","))) {
      const revision = revisions.get(id);
      if (revision === undefined) throw new ReconcileError("Every approved entry must be in the preview.");
      approved.set(id, revision);
    }
  }

  const owned = connect ? undefined : openDb(approvedUrl, () => console.error("Database connection lost."));
  // inTransaction also supports an in-process Drizzle connection.
  const db = (owned ?? connect!(approvedUrl)) as Db;
  try {
    await reconcileEntries(db, path, cutoff, approved, print);
  } finally {
    await owned?.$client.end();
  }
}

async function reconcileEntries(
  db: Db, path: string, cutoff: string, approved: Map<string, number> | undefined, print: (line: string) => void,
) {
  const started = and(eq(entries.mediaType, "tv"), ne(entries.status, "watchlist"));
  const candidates = await db.select({ entry: entries, title: titles.name }).from(entries)
    .leftJoin(titles, and(eq(titles.mediaType, entries.mediaType), eq(titles.tmdbId, entries.tmdbId)))
    .where(and(started, approved && inArray(entries.id, [...approved.keys()])))
    .orderBy(entries.tmdbId, entries.id);

  const changes: Approval[] = [];
  let unavailable = 0;
  let applied = 0;
  for (const { entry, title } of candidates) {
    if (approved && approved.get(entry.id) !== entry.progressRevision) continue;

    let aired;
    let name;
    try {
      aired = airedTicks(await getShowEpisodeLists(entry.tmdbId), cutoff);
      name = title ?? (await checkTitle("tv", entry.tmdbId, AbortSignal.timeout(5000))).name;
    } catch (error) {
      if (!(error instanceof TmdbError)) throw error;
      unavailable++;
      continue;
    }

    const record = (current: Entry, change: Awaited<ReturnType<typeof reconciliation>>) => {
      print(`${name.replace(/\p{Cc}/gu, " ")} — ${change.copies.length} episode ticks, ${current.status} → ${change.status}`);
    };

    if (!approved) {
      const change = await reconciliation(db, entry, aired);
      if (change.changed) {
        changes.push({ id: entry.id, progressRevision: entry.progressRevision });
        record(entry, change);
      }
      continue;
    }

    const result = await inTransaction(db, async (tx) => {
      const [current] = await tx.select().from(entries).where(and(started, eq(entries.id, entry.id))).for("update");
      if (!current || current.progressRevision !== approved.get(entry.id)) return null;
      const change = await reconciliation(tx, current, aired);
      if (!change.changed) return null;
      await insertTicks(tx, current, change.copies);
      await tx.update(entries).set({
        status: change.status, sweepNewSeason: null, progressRevision: sql`${entries.progressRevision} + 1`,
      }).where(eq(entries.id, current.id));
      return { current, change };
    });
    if (result) {
      applied++;
      record(result.current, result.change);
    }
  }
  if (approved) {
    print(`Applied ${applied} changes. Skipped ${approved.size - applied}. TMDB unavailable for ${unavailable}.`);
  } else {
    await writeFile(path, JSON.stringify({ cutoff, entries: changes }) + "\n", { flag: "wx", mode: 0o600 });
    print(`Previewed ${changes.length} changes. TMDB unavailable for ${unavailable}.`);
  }
}

if (import.meta.main) {
  // Keep the CLI report to titles and counts, without the adapter's request logs.
  console.info = () => {};
  try {
    await runReconcile(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof ReconcileError ? error.message : "Could not reconcile progress.");
    process.exitCode = 1;
  }
}
