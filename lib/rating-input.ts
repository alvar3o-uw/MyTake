export const RATING_TEXT = /^(?:\d+(?:\.\d)?)?$/;
export const MAX_RATING_TENTHS = 100;

type RatingInput = { kind: "blank" } | { kind: "valid"; tenths: number } | { kind: "invalid" };

/** Convert nonblank text that has passed the rating grammar. */
export function ratingTextToTenths(value: string) {
  const [whole, tenth = "0"] = value.split(".");
  return Number(whole) * 10 + Number(tenth);
}

export function parseRatingInput(text: string): RatingInput {
  const value = text.trim();
  if (!value) return { kind: "blank" };
  if (!RATING_TEXT.test(value)) return { kind: "invalid" };

  const tenths = ratingTextToTenths(value);
  return tenths <= MAX_RATING_TENTHS ? { kind: "valid", tenths } : { kind: "invalid" };
}

/** The show editors accept a comma from decimal keypads (M8). */
export function normalizeRatingDecimal(text: string) {
  return text.trim().replace(",", ".");
}

/** 75 → "7.5", 80 → "8.0": ratings are whole tenths, always shown with one decimal. */
export function formatRating(tenths: number) {
  return `${Math.floor(tenths / 10)}.${tenths % 10}`;
}

/** The five rating bands (F6 contract), from tenths: under 5, 5–6.9, 7–7.9, 8–8.9, 9–10. */
export function band(rating: number) {
  return rating < 50 ? 1 : rating < 70 ? 2 : rating < 80 ? 3 : rating < 90 ? 4 : 5;
}
