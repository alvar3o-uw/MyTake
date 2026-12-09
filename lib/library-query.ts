import { z } from "zod";

const libraryQuery = z.object({
  sort: z.enum(["rating", "title", "recent"]).catch("rating"),
  medium: z.enum(["film", "tv", "anime"]).nullable().catch(null),
  status: z.enum(["watchlist", "watching", "watched"]).nullable().catch(null),
  unrated: z.literal("1").transform((): boolean => true).catch(false),
  page: z.string().regex(/^\d+$/).transform((value) => Math.min(Number(value), Number.MAX_SAFE_INTEGER))
    .pipe(z.number().int().positive()).catch(1),
});

export type LibraryQuery = z.infer<typeof libraryQuery>;
export type LibrarySearchParams = Partial<Record<keyof LibraryQuery | "entry" | "verified", string | string[]>>;

const keys = libraryQuery.keyof().options;
const defaults = libraryQuery.parse({});

export function parseLibraryQuery(input: unknown): LibraryQuery {
  const values = input instanceof URLSearchParams
    ? Object.fromEntries(keys.map((key) => {
      const values = input.getAll(key);
      return [key, values.length === 1 ? values[0] : undefined];
    }))
    : input;
  const parsed = libraryQuery.safeParse(values);
  return parsed.success ? parsed.data : { ...defaults };
}

export function serializeLibraryQuery(query: LibraryQuery, existing?: URLSearchParams): string {
  const params = new URLSearchParams(existing);
  for (const key of keys) {
    if (query[key] === defaults[key]) params.delete(key);
    else params.set(key, key === "unrated" ? "1" : String(query[key]));
  }
  const search = params.toString();
  return search ? `/library?${search}` : "/library";
}
