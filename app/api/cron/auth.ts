import { createHash, timingSafeEqual } from "node:crypto";

export const noStore = { "Cache-Control": "no-store" };

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization") ?? "";
  return !!secret && timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`));
}
