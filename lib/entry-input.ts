import { z } from "zod";
import { entries } from "./db/schema";

const rating = z.string().trim().regex(/^(?:\d+(?:\.\d)?)?$/).nullish()
  .transform((value) => {
    if (!value) return null;
    const [whole, tenth = "0"] = value.split(".");
    return Number(whole) * 10 + Number(tenth);
  })
  .pipe(z.number().int().min(0).max(100).nullable());

const take = z.string().nullish()
  .refine((value) => value == null || (!value.includes("\0") && Array.from(value).length <= 500))
  .transform((value) => value?.trim() ? value : null);

const entryFields = z.object({
  status: z.enum(entries.status.enumValues),
  rating,
  take,
}).transform((fields) => ({
  ...fields,
  rating: fields.status === "watchlist" ? null : fields.rating,
}));

export const entryKey = z.object({ id: z.uuid() });
export const addEntryInput = z.object({
  mediaType: z.enum(entries.mediaType.enumValues),
  tmdbId: z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(1).max(2_147_483_647)),
}).and(entryFields);

export const updateEntryInput = entryKey.and(entryFields);

export const searchQuery = z.string().trim().refine((query) => {
  const length = Array.from(query).length;
  return length >= 2 && length <= 100;
});
