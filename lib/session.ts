import "server-only";

import { APIError } from "better-auth/api";
import { DrizzleQueryError } from "drizzle-orm";
import { getAuth } from "./auth";
import { databaseErrorCode } from "./db/errors";

type SessionRequest = Parameters<ReturnType<typeof getAuth>["api"]["getSession"]>[0];

export async function readSession(request: SessionRequest) {
  try {
    return await getAuth().api.getSession(request);
  } catch (error) {
    const queryError = error instanceof APIError ? error.cause : error;
    if (!(queryError instanceof DrizzleQueryError)) throw error;

    const safeError = new Error("Database query failed");
    safeError.name = "DrizzleQueryError";
    const code = databaseErrorCode(queryError);
    if (code) Object.assign(safeError, { code });

    if (!(error instanceof APIError)) throw safeError;
    // Better Call mirrors the cause on the error body.
    error.cause = safeError;
    if (error.body?.cause === queryError) error.body.cause = safeError;
    throw error;
  }
}
