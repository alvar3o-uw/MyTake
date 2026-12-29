import { sweepDemos } from "../../../../lib/demo";
import { authorized, noStore } from "../auth";
import { report } from "../report";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401, headers: noStore });

  try {
    const result = await sweepDemos();
    await report("mytake-demos");
    return Response.json(result, { headers: noStore });
  } catch {
    await report("mytake-demos", "job threw");
    console.error("Could not run the demo sweep");
    return new Response("Could not run the demo sweep", { status: 500, headers: noStore });
  }
}
