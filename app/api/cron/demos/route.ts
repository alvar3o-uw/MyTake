import { sweepDemos } from "../../../../lib/demo";
import { authorized, noStore } from "../auth";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401, headers: noStore });

  try {
    return Response.json(await sweepDemos(), { headers: noStore });
  } catch {
    console.error("Could not run the demo sweep");
    return new Response("Could not run the demo sweep", { status: 500, headers: noStore });
  }
}
