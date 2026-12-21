import { z } from "zod";
import { entries } from "./db/schema";
import { MAX_RATING_TENTHS, RATING_TEXT, ratingTextToTenths } from "./rating-input";

const rating = z.string().trim().regex(RATING_TEXT).nullable()
  .transform((value) => value ? ratingTextToTenths(value) : null)
  .pipe(z.number().int().min(0).max(MAX_RATING_TENTHS).nullable());

const take = z.string().nullable()
  .refine((value) => value === null || (!value.includes("\0") && Array.from(value).length <= 500))
  .transform((value) => value?.trim() ? value : null);

const entryFields = z.object({
  status: z.enum(entries.status.enumValues),
  rating: rating.default(null),
  take: take.default(null),
}).transform((fields) => fields.status === "watchlist" ? { ...fields, rating: null, take: null } : fields);

export const entryKey = z.object({ id: z.uuid() });
const formInteger = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]);
const positiveInteger = formInteger.pipe(z.number().int().min(1).max(2_147_483_647));

export const addEntryInput = z.object({
  mediaType: z.enum(entries.mediaType.enumValues),
  tmdbId: positiveInteger,
}).and(entryFields);

const progressRevision = formInteger.pipe(z.number().int().min(0).max(2_147_483_647));
const entryRevision = entryKey.extend({ progressRevision: progressRevision.optional(), headerRevision: progressRevision.optional() });
export const updateEntryInput = entryRevision.and(entryFields);
export const saveEntryFieldInput = z.discriminatedUnion("field", [
  entryKey.extend({ field: z.literal("rating"), value: rating }),
  entryKey.extend({ field: z.literal("take"), value: take }),
]);
export const showStatusInput = entryRevision.extend({ status: z.enum(entries.status.enumValues) });

export const saveShowEditsInput = entryKey.extend({
  status: z.enum(["watching", "watched"]).optional(),
  rating: rating.optional(),
  take: take.optional(),
}).refine(({ status, rating, take }) => status !== undefined || rating !== undefined || take !== undefined);

const episodeKey = entryKey.extend({ seasonNumber: positiveInteger, tmdbEpisodeId: positiveInteger });
const seasonKey = entryKey.extend({ seasonNumber: positiveInteger, tmdbSeasonId: positiveInteger });
const untickOperation = z.enum(["untick", "untick-from"]);
const untickConfirmation = episodeKey.extend({
  operation: untickOperation,
  progressRevision,
  tickIds: z.array(z.string().min(1)),
});
export type UntickConfirmation = z.output<typeof untickConfirmation>;

export const showProgressInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.enum(["tick", "tick-up-to"]), input: episodeKey }),
  z.object({ operation: untickOperation, input: episodeKey.extend({ confirmation: untickConfirmation.optional() }) }),
  z.object({ operation: z.enum(["mark-season", "tick-up-to-season"]), input: seasonKey }),
  z.object({ operation: z.literal("rate-season"), input: seasonKey.extend({ rating }) }),
  z.object({ operation: z.literal("rate-episode"), input: episodeKey.extend({ rating }) }),
  z.object({ operation: z.literal("favourite-episode"), input: episodeKey }),
  z.object({ operation: z.literal("favourite-season"), input: seasonKey.extend({ progressRevision: progressRevision.optional() }) }),
]);
export type ShowProgressInput = z.output<typeof showProgressInput>;

export const searchQuery = z.string().trim().refine((query) => {
  const length = Array.from(query).length;
  return length >= 2 && length <= 100;
});
