import { searchEntries, UnauthorizedError } from "../../../lib/dal";
import { TmdbError } from "../../../lib/tmdb";

export async function GET(request: Request) {
  try {
    const results = await searchEntries(new URL(request.url).searchParams.get("q"));
    if (results === null) {
      return Response.json({ error: "Enter 2–100 characters" }, { status: 400 });
    }
    return Response.json({ results }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof UnauthorizedError) return Response.json({ error: "Unauthorized" }, { status: 401 });
    if (error instanceof TmdbError && error.code === "unavailable") {
      return Response.json({ error: "Search is down, try again" }, { status: 503 });
    }
    throw error;
  }
}
