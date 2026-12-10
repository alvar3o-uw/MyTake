import { DrizzleQueryError } from "drizzle-orm";

export function databaseErrorCode(error: unknown) {
  const cause = error instanceof DrizzleQueryError ? error.cause : error;
  if (cause instanceof Error && "code" in cause && typeof cause.code === "string" && /^[0-9A-Z]{5}$/.test(cause.code)) {
    return cause.code;
  }
}
