import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { expect, test } from "vitest";
import nextConfig from "../next.config";

test.each([
  "/", "/library", "/shows/example", "/api/auth/demo", "/reset-password", "/confirm-email", "/unknown/nested/path",
])("the response for %s prohibits framing", async (path) => {
  const response = await unstable_getResponseFromNextConfig({
    nextConfig,
    url: `https://mytake.example.test${path}`,
  });
  expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  expect(response.headers.get("x-frame-options")).toBe("DENY");
  if (path === "/reset-password" || path === "/confirm-email") {
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
});
