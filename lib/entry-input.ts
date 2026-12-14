import { z } from "zod";
import { entries } from "./db/schema";

const rating = z.string().trim().regex(/^(?:\d+(?:\.\d)?)?$/).nullable()
  .transform((value) => {
    if (!value) return null;
    const [whole, tenth = "0"] = value.split(".");
    return Number(whole) * 10 + Number(tenth);
  })
  .pipe(z.number().int().min(0).max(100).nullable());
const entryRating = rating.optional().transform((value) => value ?? null);

const take = z.string().nullish()
  .refine((value) => value == null || (!value.includes("\0") && Array.from(value).length <= 500))
  .transform((value) => value?.trim() ? value : null);

const entryFields = z.object({
  status: z.enum(entries.status.enumValues),
  rating: entryRating,
  take,
}).transform((fields) => fields.status === "watchlist" ? { ...fields, rating: null, take: null } : fields);

export const entryKey = z.object({ id: z.uuid() });
const formInteger = z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]);
const positiveInteger = formInteger.pipe(z.number().int().min(1).max(2_147_483_647));

export const addEntryInput = z.object({
  mediaType: z.enum(entries.mediaType.enumValues),
  tmdbId: positiveInteger,
}).and(entryFields);

const entryRevision = entryKey.extend({
  progressRevision: formInteger.pipe(z.number().int().min(0).max(2_147_483_647)).optional(),
});
export const updateEntryInput = entryRevision.and(entryFields);
export const saveEntryFieldInput = z.discriminatedUnion("field", [
  entryKey.extend({ field: z.literal("rating"), value: entryRating }),
  entryKey.extend({ field: z.literal("take"), value: take }),
]);
export const showStatusInput = entryRevision.extend({ status: z.enum(entries.status.enumValues) });

const episodeKey = entryKey.extend({ seasonNumber: positiveInteger, tmdbEpisodeId: positiveInteger });
const seasonKey = entryKey.extend({ seasonNumber: positiveInteger, tmdbSeasonId: positiveInteger });
export const showProgressInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.enum(["tick", "untick", "tick-up-to", "untick-from"]), input: episodeKey }),
  z.object({ operation: z.enum(["mark-season", "tick-up-to-season"]), input: seasonKey }),
  z.object({ operation: z.literal("rate-season"), input: seasonKey.extend({ rating }) }),
]);
export type ShowProgressInput = z.output<typeof showProgressInput>;

export const searchQuery = z.string().trim().refine((query) => {
  const length = Array.from(query).length;
  return length >= 2 && length <= 100;
});
