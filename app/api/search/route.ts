import { RateLimitError, RateLimitUnavailableError, searchEntries, UnauthorizedError } from "../../../lib/dal";
import { TmdbError } from "../../../lib/tmdb";

const privateNoStore = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const results = await searchEntries(new URL(request.url).searchParams.get("q"));
    if (results === null) {
      return Response.json({ error: "Enter 2–100 characters" }, { status: 400 });
    }
    return Response.json({ results }, { headers: privateNoStore });
  } catch (error) {
    if (error instanceof UnauthorizedError) return Response.json({ error: "Unauthorized" }, { status: 401 });
    if (error instanceof RateLimitError) {
      return Response.json({ error: "Too many searches, try again later" }, {
        status: 429,
        headers: { ...privateNoStore, "Retry-After": String(error.retryAfterSeconds) },
      });
    }
    const limiterUnavailable = error instanceof RateLimitUnavailableError;
    if (limiterUnavailable || (error instanceof TmdbError && error.code === "unavailable")) {
      return Response.json({ error: "Search is down, try again" }, {
        status: 503,
        headers: limiterUnavailable ? privateNoStore : undefined,
      });
    }
    throw error;
  }
}
