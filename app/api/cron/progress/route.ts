import { sweepProgress } from "../../../../lib/dal";
import { authorized, noStore } from "../auth";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401, headers: noStore });

  try {
    return Response.json(await sweepProgress(), { headers: noStore });
  } catch {
    console.error("Could not run the progress sweep");
    return new Response("Could not run the progress sweep", { status: 500, headers: noStore });
  }
}
