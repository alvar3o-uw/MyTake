import { createHash } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@neondatabase/serverless";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { z } from "zod";
import { openDb } from "../lib/db/index.ts";
import { entries, titles } from "../lib/db/schema.ts";
import { inTransaction } from "../lib/db/transaction.ts";
import { airedTicks, allAiredEpisodesTicked, insertTicks, tickedEpisodeIds, type TickCopy } from "../lib/show-progress.ts";
import { checkTitle, getShowEpisodeLists, TmdbError } from "../lib/tmdb/index.ts";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const approval = z.object({
  id: z.uuid(), progressRevision: z.number().int().nonnegative(),
  status: z.enum(["watched", "watching"]), tickDigest: digest,
});
const previewSchema = z.object({ cutoff: z.iso.date(), target: digest, entries: z.array(approval) });
type Approval = z.infer<typeof approval>;
type Entry = typeof entries.$inferSelect;
type Db = ReturnType<typeof openDb>;

class ReconcileError extends Error {}

function verifiedTarget(databaseUrl: string | undefined, host: string | undefined) {
  const url = URL.parse(databaseUrl ?? "");
  if (!databaseUrl || !host || !url || !["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== host
    || [...url.searchParams.keys()].some((key) => /^host(addr)?$/i.test(key))) {
    throw new ReconcileError("DATABASE_URL must match the required --host.");
  }
  // Resolve the same defaults and URL parsing as the pool, without opening a connection.
  const target = new Client({ connectionString: databaseUrl });
  if (target.host !== host.toLowerCase()) {
    throw new ReconcileError("DATABASE_URL must match the required --host.");
  }
  return { databaseUrl, target: fingerprint([target.host, target.port, target.database]) };
}

function fingerprint(values: unknown[]) {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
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
  const complete = copies.length > 0 || allAiredEpisodesTicked(aired, ticked)
    || (aired.length === 0 && entry.status === "watched");
  const status = complete ? "watched" : "watching";
  const tickDigest = fingerprint(copies.map(({ tmdbEpisodeId }) => tmdbEpisodeId).sort((a, b) => a - b));
  return { copies, status, tickDigest, changed: copies.length > 0 || status !== entry.status } as const;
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
  const { databaseUrl: approvedUrl, target } = verifiedTarget(databaseUrl, host);
  if ((!preview && !apply) || (apply && (preview || !only)) || (!apply && only)) {
    throw new ReconcileError("Use --preview <file> for a dry run or --apply <file> --only <comma-separated entry IDs>.");
  }
  const path = await previewPath((apply ?? preview)!, !!apply);
  let cutoff = new Date().toISOString().slice(0, 10);
  let approved: Map<string, Approval> | undefined;
  if (apply) {
    const preview = previewSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    if (!preview.success) throw new ReconcileError("The preview format is invalid. Run a new dry run.");
    const saved = preview.data;
    if (saved.target !== target) throw new ReconcileError("The preview is for a different database target. Run a new dry run.");
    if (saved.cutoff > cutoff) throw new ReconcileError("The preview cutoff is in the future.");
    cutoff = saved.cutoff;
    const byId = new Map(saved.entries.map((entry) => [entry.id, entry]));
    approved = new Map();
    for (const id of z.array(z.uuid()).nonempty().parse(only!.split(","))) {
      const entry = byId.get(id);
      if (!entry) throw new ReconcileError("Every approved entry must be in the preview.");
      approved.set(id, entry);
    }
  }

  const owned = connect ? undefined : openDb(approvedUrl, () => console.error("Database connection lost."));
  // inTransaction also supports an in-process Drizzle connection.
  const db = (owned ?? connect!(approvedUrl)) as Db;
  try {
    await reconcileEntries(db, path, cutoff, target, approved, print);
  } finally {
    await owned?.$client.end();
  }
}

async function reconcileEntries(
  db: Db, path: string, cutoff: string, target: string, approved: Map<string, Approval> | undefined,
  print: (line: string) => void,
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
    const reviewed = approved?.get(entry.id);
    if (approved && (!reviewed || reviewed.progressRevision !== entry.progressRevision)) continue;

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

    const label = `${name.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")} [${entry.id}]`;
    const record = (current: Entry, change: Awaited<ReturnType<typeof reconciliation>>) => {
      print(`${label} — ${change.copies.length} episode ticks, ${current.status} → ${change.status}`);
    };

    if (!reviewed) {
      const change = await reconciliation(db, entry, aired);
      if (change.changed) {
        changes.push({
          id: entry.id, progressRevision: entry.progressRevision,
          status: change.status, tickDigest: change.tickDigest,
        });
        record(entry, change);
      }
      continue;
    }

    const result = await inTransaction(db, async (tx) => {
      const [current] = await tx.select().from(entries).where(and(started, eq(entries.id, entry.id))).for("update");
      if (!current || current.progressRevision !== reviewed.progressRevision) return null;
      const change = await reconciliation(tx, current, aired);
      if (reviewed.status !== change.status || reviewed.tickDigest !== change.tickDigest) {
        return "changed" as const;
      }
      if (!change.changed) return null;
      await insertTicks(tx, current, change.copies);
      await tx.update(entries).set({
        status: change.status, sweepNewSeason: null, progressRevision: sql`${entries.progressRevision} + 1`,
      }).where(eq(entries.id, current.id));
      return { current, change };
    });
    if (result === "changed") {
      print(`${label} — proposed progress changed. Run a new dry run.`);
    } else if (result) {
      applied++;
      record(result.current, result.change);
    }
  }
  if (approved) {
    print(`Applied ${applied} changes. Skipped ${approved.size - applied}. TMDB unavailable for ${unavailable}.`);
  } else {
    await writeFile(path, JSON.stringify({ cutoff, target, entries: changes }) + "\n", { flag: "wx", mode: 0o600 });
    print(`Previewed ${changes.length} changes. TMDB unavailable for ${unavailable}.`);
  }
}

if (process.argv[1] && await realpath(process.argv[1]).catch(() => null) === fileURLToPath(import.meta.url)) {
  // Keep the CLI report to titles and counts, without the adapter's request logs.
  console.info = () => {};
  try {
    await runReconcile(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof ReconcileError ? error.message : "Could not reconcile progress.");
    process.exitCode = 1;
  }
}
