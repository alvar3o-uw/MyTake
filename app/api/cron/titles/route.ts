import { createHash, timingSafeEqual } from "node:crypto";
import { sweepTitles } from "../../../../lib/dal";

export const maxDuration = 60;

const noStore = { "Cache-Control": "no-store" };

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization") ?? "";
  if (!secret || !timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`))) {
    return new Response("Unauthorized", { status: 401, headers: noStore });
  }

  try {
    return Response.json(await sweepTitles(), { headers: noStore });
  } catch {
    console.error("Could not run the title sweep");
    return new Response("Could not run the title sweep", { status: 500, headers: noStore });
  }
}
