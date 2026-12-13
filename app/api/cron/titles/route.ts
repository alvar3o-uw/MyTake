import { createHash, timingSafeEqual } from "node:crypto";
import { sweepTitles } from "../../../../lib/dal";
import { expireTmdbCache } from "../../../../lib/tmdb";

export const maxDuration = 60;

const noStore = { "Cache-Control": "no-store" };

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization") ?? "";
  return !!secret && timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`));
}

export async function GET(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401, headers: noStore });

  try {
    return Response.json(await sweepTitles(), { headers: noStore });
  } catch {
    console.error("Could not run the title sweep");
    return new Response("Could not run the title sweep", { status: 500, headers: noStore });
  }
}

export async function POST(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401, headers: noStore });
  await expireTmdbCache();
  return new Response(null, { status: 204, headers: noStore });
}
