import { sweepProgress } from "../../../../lib/dal";
import { authorized, noStore } from "../auth";
import { report } from "../report";

export const maxDuration = 90;

export async function GET(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401, headers: noStore });

  try {
    const result = await sweepProgress();
    if (result.checked === 0 && (result.failed > 0 || result.deadlineReached)) {
      await report("mytake-progress", result.failed > 0 ? "all titles failed" : "deadline reached");
    } else {
      await report("mytake-progress");
    }
    return Response.json(result, { headers: noStore });
  } catch {
    await report("mytake-progress", "job threw");
    console.error("Could not run the progress sweep");
    return new Response("Could not run the progress sweep", { status: 500, headers: noStore });
  }
}
