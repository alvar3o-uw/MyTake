import { expect, test, vi } from "vitest";

test("the preload blocks and records unknown hosts, TMDB routes, and outside redirects", async () => {
  const originalFetch = globalThis.fetch;
  const originalSocket = globalThis.WebSocket;
  vi.stubEnv("TEST_RELAY", "127.0.0.1:3312");
  vi.resetModules();
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === "/hop") {
      return new Response(null, { status: 302, headers: { location: "https://redirected.invalid/escape" } });
    }
    return new Response("ok");
  };
  try {
    const { unexpectedHosts } = await import("../tools/test-app-preload.mjs");
    await expect(fetch("https://outside.invalid/data")).rejects.toThrow("Unexpected");
    await expect(fetch("https://api.themoviedb.org/3/unknown")).rejects.toThrow("Unexpected");
    await expect(fetch("http://127.0.0.1:3310/hop")).rejects.toThrow("Unexpected");
    expect(unexpectedHosts).toEqual([
      "outside.invalid",
      "api.themoviedb.org/3/unknown",
      "redirected.invalid",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalSocket;
    vi.unstubAllEnvs();
  }
});
