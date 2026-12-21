import "server-only";

import { getIP } from "better-auth/api";
import { and, desc, eq, gt, inArray, lt, lte, sql } from "drizzle-orm";
import { z } from "zod";
import fixture from "../fixtures/demo-library.json";
import { getDb } from "./db";
import { demoAdmission, demoSearch, entries, episodeTicks, seasonRatings, user, verification } from "./db/schema";
import { inTransaction } from "./db/transaction";
import { isDemoEmail, isDemoEnabled } from "./demo-path";

const HOUR_MS = 3_600_000;
const DEMO_TTL_MS = 24 * HOUR_MS;
const ADMISSION_LOCK = 0x44454d4f;
const CATALOGUE_LOCK = 0x44454d53;
export const DEMO_LIVE_LIMIT = 30;
export const DEMO_START_LIMIT = 10;
export const DEMO_IP_START_LIMIT = 3;
export const DEMO_SEARCH_LIMIT = 300;
export const DEMO_LOOKUP_LIMIT = 120;
export const DEMO_SWEEP_BATCH_SIZE = 500;
type DemoTransaction = Parameters<Parameters<typeof inTransaction>[1]>[0];

export { isDemoEmail, isDemoEnabled };


export function demoCanAct(expiresAt: Date | null | undefined) {
  return !expiresAt || (isDemoEnabled() && expiresAt.getTime() > Date.now());
}

export function demoClientIp(headers: Headers) {
  return getIP(headers, process.env.VERCEL === "1"
    ? { advanced: { ipAddress: { ipAddressHeaders: ["x-vercel-forwarded-for"] } } }
    : {});
}

export async function admitDemo(tx: DemoTransaction, ipDigest: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(${ADMISSION_LOCK}::bigint)`);
  const now = new Date();
  if (await tx.$count(user, gt(user.demoExpiresAt, now)) >= DEMO_LIVE_LIMIT) {
    return { status: 503, message: "Demo is busy, try again later" } as const;
  }

  // The lock and overall limit bound this result set to at most one hour's admissions.
  const recent = await tx.select({ startedAt: demoAdmission.startedAt, ipDigest: demoAdmission.ipDigest })
    .from(demoAdmission)
    .where(gt(demoAdmission.startedAt, new Date(now.getTime() - HOUR_MS)))
    .orderBy(demoAdmission.startedAt);
  const fromIp = recent.filter((start) => start.ipDigest === ipDigest);
  const overallRetry = recent.at(-DEMO_START_LIMIT)?.startedAt.getTime() ?? -Infinity;
  const ipRetry = fromIp.at(-DEMO_IP_START_LIMIT)?.startedAt.getTime() ?? -Infinity;
  const retryAfter = Math.ceil((Math.max(overallRetry, ipRetry) + HOUR_MS - now.getTime()) / 1000);
  if (retryAfter > 0) return { status: 429, message: "Too many demo starts, try again later", retryAfter } as const;

  const id = crypto.randomUUID();
  const demoExpiresAt = new Date(now.getTime() + DEMO_TTL_MS);
  const [demo] = await tx.insert(user).values({
    id, name: "Demo", email: `demo-${id}@demo.invalid`, emailVerified: true,
    createdAt: now, updatedAt: now, demoExpiresAt,
  }).returning();
  await tx.insert(demoAdmission).values({ ipDigest, startedAt: now });
  await seedLibrary(tx, id, now);
  return { status: 200, demo } as const;
}

async function seedLibrary(tx: DemoTransaction, userId: string, now: Date) {
  if (!z.iso.datetime().safeParse(fixture.observedAt).success) {
    throw new Error("Invalid or missing demo fixture observedAt timestamp");
  }
  const observedAt = new Date(fixture.observedAt);
  const rows = fixture.entries.map((item) => ({ item, entryId: crypto.randomUUID() }));
  await tx.insert(entries).values(rows.map(({ entryId, item }): typeof entries.$inferInsert => {
    const { mediaType, tmdbId, status, rating, take, sweepNewSeason, favouriteEpisode, favouriteSeason } = item;
    return {
      id: entryId, userId, mediaType: mediaType as "movie" | "tv", tmdbId,
      status: status as typeof entries.$inferInsert.status, rating, take, sweepNewSeason,
      createdAt: now, updatedAt: now,
      favouriteEpisodeTmdbId: favouriteEpisode?.tmdbEpisodeId,
      favouriteEpisodeSeason: favouriteEpisode?.seasonNumber,
      favouriteEpisodeNumber: favouriteEpisode?.episodeNumber,
      favouriteEpisodeVerifiedAt: favouriteEpisode ? observedAt : null,
      favouriteEpisodeObservedAt: favouriteEpisode ? observedAt : null,
      favouriteSeasonTmdbId: favouriteSeason?.tmdbSeasonId,
      favouriteSeasonNumber: favouriteSeason?.seasonNumber,
      favouriteSeasonVerifiedAt: favouriteSeason ? observedAt : null,
      favouriteSeasonObservedAt: favouriteSeason ? observedAt : null,
    };
  }));
  const ticks = rows.flatMap(({ item, entryId }) =>
    item.ticks.map((tick) => ({ ...tick, entryId, userId, tickedAt: now, verifiedAt: observedAt })));
  const ratings = rows.flatMap(({ item, entryId }) =>
    item.seasonRatings.map((rating) => ({ ...rating, entryId, userId, updatedAt: now, verifiedAt: observedAt })));
  if (ticks.length) await tx.insert(episodeTicks).values(ticks);
  if (ratings.length) await tx.insert(seasonRatings).values(ratings);
}

export async function readDemoDeadline(tx: ReturnType<typeof getDb>, userId: string) {
  const [row] = await tx.select({ demoExpiresAt: user.demoExpiresAt }).from(user).where(eq(user.id, userId));
  return row?.demoExpiresAt;
}

function reserveDemoCatalogue(operation: typeof demoSearch.$inferSelect.operation) {
  const limit = operation === "search" ? DEMO_SEARCH_LIMIT : DEMO_LOOKUP_LIMIT;
  return inTransaction(getDb(), async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${CATALOGUE_LOCK}::bigint)`);
    const now = Date.now();
    const match = eq(demoSearch.operation, operation);
    await tx.delete(demoSearch).where(and(match, lte(demoSearch.searchedAt, new Date(now - HOUR_MS))));
    const [oldestAtLimit] = await tx.select({ searchedAt: demoSearch.searchedAt }).from(demoSearch)
      .where(match).orderBy(desc(demoSearch.searchedAt)).offset(limit - 1).limit(1);
    if (oldestAtLimit) return Math.ceil((oldestAtLimit.searchedAt.getTime() + HOUR_MS - now) / 1000);

    await tx.insert(demoSearch).values({ operation, searchedAt: new Date(now) });
    return 0;
  });
}

export function reserveDemoSearch() {
  return reserveDemoCatalogue("search");
}

export function reserveDemoLookup() {
  return reserveDemoCatalogue("lookup");
}

export function sweepDemos() {
  const db = getDb();
  const now = new Date();
  return inTransaction(db, async (tx) => {
    const expired = tx.select({ id: user.id }).from(user).where(lte(user.demoExpiresAt, now))
      .orderBy(user.demoExpiresAt, user.id).limit(DEMO_SWEEP_BATCH_SIZE).for("update", { skipLocked: true });
    const deleted = await tx.delete(user).where(inArray(user.id, expired)).returning({ id: user.id });
    if (deleted.length) {
      await tx.delete(verification).where(inArray(verification.value, deleted.map(({ id }) => id)));
    }
    const pruned = await tx.delete(demoAdmission).where(lt(demoAdmission.startedAt, new Date(now.getTime() - DEMO_TTL_MS)))
      .returning({ id: demoAdmission.id });
    return { deleted: deleted.length, pruned: pruned.length };
  });
}
