import { sweepTitles } from "../../../../lib/dal";
import { expireTmdbCache } from "../../../../lib/tmdb";

import { authorized, noStore } from "../auth";
import { report } from "../report";

export const maxDuration = 90;

export async function GET(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401, headers: noStore });

  try {
    const result = await sweepTitles();
    const failed = result.failed > 0 && result.refreshed + result.gone === 0;
    await report("mytake-titles", failed ? "all titles failed" : "success");
    return Response.json(result, { headers: noStore });
  } catch {
    await report("mytake-titles", "job threw");
    console.error("Could not run the title sweep");
    return new Response("Could not run the title sweep", { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401, headers: noStore });
  await expireTmdbCache();
  return new Response(null, { status: 204, headers: noStore });
}
