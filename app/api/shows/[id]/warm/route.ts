import { UnauthorizedError, warmShow } from "../../../../../lib/dal";

const headers = { "Cache-Control": "private, no-store" };

/** Sent when the pointer or finger reaches "Open Show": loads the show's episode lists into the shared TMDB cache, so
 *  the page finds them there. It answers with nothing. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    return new Response(null, { status: await warmShow((await params).id) ? 204 : 404, headers });
  } catch (error) {
    if (error instanceof UnauthorizedError) return new Response(null, { status: 401, headers });
    throw error;
  }
}
