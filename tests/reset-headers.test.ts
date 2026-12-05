import { expect, test } from "vitest";
import nextConfig from "../next.config";

test("the reset page gets no-referrer and no-store headers", async () => {
  const routes = await nextConfig.headers?.();
  const reset = routes?.find(({ source }) => source === "/reset-password");
  const headers = new Headers(reset?.headers.map(({ key, value }) => [key, value]));
  expect(headers.get("referrer-policy")).toBe("no-referrer");
  expect(headers.get("cache-control")).toBe("no-store");
});
